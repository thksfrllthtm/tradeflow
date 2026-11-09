package tnvedagent

// Сравнение источников «Документов для ввоза» (TNVED_DOCUMENTS_SOURCE=both): сотрудник видит ответ по справке
// tnved.info, а в фоне то же считается по локальной базе актов. Дешёвое сравнение (какие акты и сколько
// позиций нашёл каждый источник, без ИИ) — на каждый запуск; полное (второй прогон под-агентов по локальной
// базе, меры и статусы) — по TNVED_DOCUMENTS_COMPARE_FULL или выборке TNVED_DOCUMENTS_COMPARE_FULL_SAMPLE.

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"math/rand/v2"
	"regexp"
	"strings"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/legalacts"
	"github.com/shopspring/decimal"
)

const documentsCompareTimeout = 15 * time.Minute

var (
	actKeyNumber = regexp.MustCompile(`№\s*(\d+)`)
	actKeyYear   = regexp.MustCompile(`\d{1,2}\.\d{2}\.((?:19|20)\d{2})|\b((?:19|20)\d{2})\s*(?:года|г\.)`)
)

// actKey — один и тот же акт у двух источников: номер и год принятия («Решение КТС №299 от 28.05.2010» и
// «Решение Комиссии таможенного союза от 28 мая 2010 года № 299.» — «299/2010»); без номера — адрес.
func actKey(text, address string) string {
	number := actKeyNumber.FindStringSubmatch(text)
	if number == nil {
		return strings.TrimSpace(address)
	}
	key := number[1]
	if year := actKeyYear.FindStringSubmatch(text); year != nil {
		key += "/" + year[1] + year[2]
	}
	return key
}

// actComparison — акт в сравнении: у какого источника есть и сколько позиций с кодом.
type actComparison struct {
	Key            string `json:"key"`
	TNVEDTitle     string `json:"tnvedTitle,omitempty"`
	LocalTitle     string `json:"localTitle,omitempty"`
	TNVEDPositions int    `json:"tnvedPositions"`
	LocalPositions int    `json:"localPositions"`
	// Side — both, tnved (только справка или общая база), local (только локальная база).
	Side string `json:"side"`
}

func compareActs(tnved []documentsTask, local []localAct) []actComparison {
	var acts []actComparison
	index := map[string]int{}
	add := func(task documentsTask, isLocal bool) {
		key := actKey(task.title+" "+task.body, task.url)
		position, ok := index[key]
		if !ok {
			position = len(acts)
			index[key] = position
			acts = append(acts, actComparison{Key: key})
		}
		act := &acts[position]
		if isLocal {
			act.LocalTitle, act.LocalPositions = task.title, act.LocalPositions+len(task.positions)
		} else {
			act.TNVEDTitle, act.TNVEDPositions = task.title, act.TNVEDPositions+len(task.positions)
		}
	}
	for _, task := range tnved {
		add(task, false)
	}
	for _, act := range local {
		add(act.task, true)
	}
	for position := range acts {
		act := &acts[position]
		switch {
		case act.TNVEDTitle != "" && act.LocalTitle != "":
			act.Side = "both"
		case act.LocalTitle != "":
			act.Side = "local"
		default:
			act.Side = "tnved"
		}
	}
	return acts
}

// measureDifference — мера (акт + вид документа) у двух источников.
type measureDifference struct {
	Key          string `json:"key"`
	Kind         string `json:"kind"`
	TNVEDMeasure string `json:"tnvedMeasure,omitempty"`
	TNVEDApplies string `json:"tnvedApplies,omitempty"`
	TNVEDBasis   string `json:"tnvedBasis,omitempty"`
	LocalMeasure string `json:"localMeasure,omitempty"`
	LocalApplies string `json:"localApplies,omitempty"`
	LocalBasis   string `json:"localBasis,omitempty"`
	// Type — same, needs_tnved_only («нужно» только у справки), needs_local_only, maybe (разные «возможно»),
	// known — известное различие: регламент без таможенного перечня (у локальной базы «для рынка» или нет меры).
	Type string `json:"type"`
}

var appliesRank = map[string]int{"no": 1, "market": 2, "maybe": 2, "yes": 3}

// compareMeasures — меры двух ответов по ключу «акт + вид документа» (у акта несколько записей — лучшая
// оценка): «нужно» у одного при «не относится» или отсутствии у другого — главное расхождение.
func compareMeasures(tnved, local []AgentDocument) []measureDifference {
	var differences []measureDifference
	index := map[string]int{}
	add := func(document AgentDocument, isLocal bool) {
		key := actKey(document.Act, document.URL) + "|" + document.Kind
		if document.Kind == documentKindConditional {
			key = documentKindConditional
		}
		position, ok := index[key]
		if !ok {
			position = len(differences)
			index[key] = position
			differences = append(differences, measureDifference{Key: key, Kind: document.Kind})
		}
		difference := &differences[position]
		measure, applies, basis := &difference.TNVEDMeasure, &difference.TNVEDApplies, &difference.TNVEDBasis
		if isLocal {
			measure, applies, basis = &difference.LocalMeasure, &difference.LocalApplies, &difference.LocalBasis
		}
		if appliesRank[document.Applies] > appliesRank[*applies] {
			*measure, *applies, *basis = document.Measure, document.Applies, document.Basis
		}
	}
	for _, document := range tnved {
		add(document, false)
	}
	for _, document := range local {
		add(document, true)
	}
	for position := range differences {
		difference := &differences[position]
		tnvedApplies, localApplies := orNo(difference.TNVEDApplies), orNo(difference.LocalApplies)
		switch {
		case tnvedApplies == localApplies:
			difference.Type = "same"
		// Регламент без таможенного перечня: справка ставит «нужно», локальная база — «для рынка» или не
		// находит (на таможне документ не подтверждается) — известное различие, не расхождение по «нужно».
		case tnvedApplies == "yes" && (localApplies == "market" || (localApplies == "no" && legalacts.MarketRegulationIn(difference.TNVEDMeasure))):
			difference.Type = "known"
		case tnvedApplies == "yes" && localApplies == "no":
			difference.Type = "needs_tnved_only"
		case localApplies == "yes" && tnvedApplies == "no":
			difference.Type = "needs_local_only"
		default:
			difference.Type = "maybe"
		}
	}
	return differences
}

// orNo — меры нет в ответе: для сравнения то же, что «не относится».
func orNo(applies string) string {
	if applies == "" {
		return "no"
	}
	return applies
}

// compareFull — полный прогон по локальной базе: всегда (TNVED_DOCUMENTS_COMPARE_FULL) или по выборке.
func (s *TNVEDAgentService) compareFull() bool {
	return s.compareAll || (s.compareSample > 0 && rand.Float64() < s.compareSample)
}

// compareDocuments — сравнение источников в фоне после ответа сотруднику: ответ по локальной базе сохраняется
// с source=local, ответ сотруднику не меняется.
func (s *TNVEDAgentService) compareDocuments(session repository.TNVEDAgentSession, tnvedTasks []documentsTask, main *AgentResult, mainDocumentID int64, photo string) {
	ctx, cancel := context.WithTimeout(context.Background(), documentsCompareTimeout)
	defer cancel()
	code := session.DocumentsCode
	row := repository.DocumentsComparison{Code: code, SessionID: &session.ID}
	if mainDocumentID > 0 {
		row.TNVEDDocumentID = &mainDocumentID
	}
	defer func() {
		if _, err := s.repository.SaveDocumentsComparison(context.Background(), row); err != nil {
			log.Printf("documents compare %s: %v", code, err)
		}
	}()
	local, err := s.localDocuments(ctx, code, strings.TrimSpace(sessionProduct(session)+" "+photo))
	if err != nil {
		row.Error = err.Error()
		return
	}
	acts := compareActs(tnvedTasks, local)
	for _, act := range acts {
		switch act.Side {
		case "tnved":
			row.ActsTNVEDOnly++
		case "local":
			row.ActsLocalOnly++
		}
	}
	row.Acts = mustJSON(acts)
	if !s.compareFull() {
		return
	}
	row.FullRun = true
	model := s.documentsModelOrDefault()
	cost := decimal.Zero
	run := &documentsRun{
		model: model, data: s.data, search: s.search, code: code, product: sessionProduct(session), photo: photo,
		emit:   func(string, any) {},
		onStep: func(step agentUsage) { cost = cost.Add(model.Cost(step)) },
		local:  func(context.Context, string, string) ([]localAct, error) { return local, nil },
	}
	outcome := run.execute(ctx)
	row.LocalCostUSD = cost
	if outcome.result == nil {
		row.Error = "прогон по локальной базе не дал итога"
		if outcome.err != nil {
			row.Error += ": " + outcome.err.Error()
		}
		return
	}
	documents, _ := json.Marshal(outcome.result.Documents)
	sessionID, userID := session.ID, session.UserID
	if id, err := s.repository.SaveCodeDocuments(ctx, repository.CodeDocuments{
		Code: code, Product: firstNonEmpty(sessionProduct(session), "—"), Description: outcome.result.Description,
		Documents: repository.JSON(documents), SessionID: &sessionID, UserID: &userID, Source: "local", CreatedAt: time.Now().UTC(),
	}); err == nil {
		row.LocalDocumentID = &id
	}
	if main == nil {
		row.Error = "ответа по справке нет — меры не сравнить"
		return
	}
	differences := compareMeasures(main.Documents, outcome.result.Documents)
	for _, difference := range differences {
		switch difference.Type {
		case "same":
			row.Matched++
		case "needs_tnved_only":
			row.NeedsTNVEDOnly++
		case "needs_local_only":
			row.NeedsLocalOnly++
		case "known":
			row.KnownDiff++
		default:
			row.MaybeDiff++
		}
	}
	row.Differences = mustJSON(differences)
}

func mustJSON(value any) repository.JSON {
	data, err := json.Marshal(value)
	if err != nil {
		return repository.JSON("[]")
	}
	return repository.JSON(data)
}

// DocumentsComparisonsPage — вкладка «Сравнение» базы документов: последние сравнения и сводка.
type DocumentsComparisonsPage struct {
	Summary   repository.DocumentsComparisonSummary `json:"summary"`
	Readiness repository.MigrationReadiness         `json:"readiness"`
	Items     []repository.DocumentsComparison      `json:"items"`
}

const documentsComparisonsLimit = 300

func (s *TNVEDAgentService) DocumentsComparisons(ctx context.Context) (DocumentsComparisonsPage, error) {
	items, summary, err := s.repository.DocumentsComparisons(ctx, documentsComparisonsLimit)
	if items == nil {
		items = []repository.DocumentsComparison{}
	}
	if err != nil {
		return DocumentsComparisonsPage{}, err
	}
	readiness, err := s.repository.MigrationReadiness(ctx)
	return DocumentsComparisonsPage{Summary: summary, Readiness: readiness, Items: items}, err
}

// DocumentsComparisonView — сравнение с отметками разбора по ключам мер.
type DocumentsComparisonView struct {
	repository.DocumentsComparison
	Reviews map[string]string `json:"reviews"`
}

// ErrNotNeedsDifference — разбирать можно только расхождение «нужно у справки, нет у локальной базы».
var ErrNotNeedsDifference = errors.New("difference is not needs_tnved_only")

// ReviewComparisonDifference — администратор отметил, кто ошибся в расхождении «нужно у справки, нет у локальной
// базы»: local_wrong или tnved_wrong.
func (s *TNVEDAgentService) ReviewComparisonDifference(ctx context.Context, id int64, key, verdict string, userID int64) error {
	row, err := s.repository.DocumentsComparisonByID(ctx, id)
	if err != nil {
		return err
	}
	var differences []measureDifference
	_ = json.Unmarshal(row.Differences, &differences)
	for _, difference := range differences {
		if difference.Key == key && difference.Type == "needs_tnved_only" {
			return s.repository.SaveComparisonReview(ctx, id, key, verdict, userID)
		}
	}
	return ErrNotNeedsDifference
}

// DocumentsComparison — одно сравнение с актами, мерами обоих источников и отметками разбора (ErrNotFound — нет
// такого).
func (s *TNVEDAgentService) DocumentsComparison(ctx context.Context, id int64) (DocumentsComparisonView, error) {
	row, err := s.repository.DocumentsComparisonByID(ctx, id)
	if err != nil {
		return DocumentsComparisonView{}, err
	}
	reviews, err := s.repository.ComparisonReviews(ctx, id)
	return DocumentsComparisonView{DocumentsComparison: row, Reviews: reviews}, err
}
