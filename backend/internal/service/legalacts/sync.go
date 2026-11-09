package legalacts

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// SyncResult — итог по одному документу реестра.
type SyncResult struct {
	RegistryID, Code, Role string
	// Status — saved (новая редакция), same (текст не менялся), not_found, failed.
	Status  string
	Note    string
	Items   int
	Report  *ParseReport
	Created bool
}

// SyncOptions — Activate: первая редакция акта сразу действующая, если разбор чистый (начальная загрузка);
// иначе редакция ждёт одобрения администратора. Reparse: у редакций с тем же текстом заменить строки
// (изменился парсер). Parallel — запросов одновременно.
type SyncOptions struct {
	Activate, Reparse bool
	Parallel          int
}

// Sync — документы реестра в базу: скачать редакцию, перечень (kind=list, основной документ) разобрать в
// строки, коды сверить с номенклатурой, сохранить новую редакцию.
func Sync(ctx context.Context, repo *repository.Repository, source Source, registry Registry, options SyncOptions, progress func(SyncResult)) ([]SyncResult, error) {
	codes, err := repo.NomenclatureCodes(ctx)
	if err != nil {
		return nil, fmt.Errorf("номенклатура: %w", err)
	}
	approved, err := repo.ApprovedSuggestions(ctx)
	if err != nil {
		return nil, fmt.Errorf("подтверждённые коды: %w", err)
	}
	known := nomenclature{prefixes: nomenclaturePrefixes(codes), codes: codes, approved: approved}
	type job struct {
		act  RegistryAct
		code string
		role string
	}
	var jobs []job
	for _, act := range registry.Acts {
		if act.AdiletCode == "" {
			continue
		}
		jobs = append(jobs, job{act, act.AdiletCode, "main"})
		for _, code := range act.ExtraCodes {
			jobs = append(jobs, job{act, code, "extra"})
		}
	}
	results := make([]SyncResult, len(jobs))
	slots := make(chan struct{}, max(1, options.Parallel))
	var wg sync.WaitGroup
	var mu sync.Mutex
	for index, item := range jobs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			slots <- struct{}{}
			defer func() { <-slots }()
			result := syncOne(ctx, repo, source, item.act, item.code, item.role, known, options)
			results[index] = result
			if progress != nil {
				mu.Lock()
				progress(result)
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	return results, nil
}

func syncOne(ctx context.Context, repo *repository.Repository, source Source, act RegistryAct, code, role string, known nomenclature, options SyncOptions) SyncResult {
	result := SyncResult{RegistryID: act.ID, Code: code, Role: role}
	revision, err := source.FetchRetry(ctx, code)
	if errors.Is(err, ErrNotFound) {
		result.Status, result.Note = "not_found", "кода нет ни в API adilet, ни на zakon.uchet.kz"
		return result
	}
	if err != nil {
		result.Status, result.Note = "failed", err.Error()
		return result
	}
	validFrom, _ := parseDay(act.ValidFrom)
	validTo, _ := parseDay(act.ValidTo)
	scope := act.Scope
	if scope == "" {
		scope = "import"
	}
	actID, err := repo.SaveLegalAct(ctx, repository.LegalAct{
		RegistryID: act.ID, AdiletCode: code, Role: role, Kind: act.Kind, ActGroup: act.Group, Scope: scope,
		Title: act.Title, OfficialName: revision.OfficialName, MeasureType: act.MeasureType,
		ValidFrom: datePointer(validFrom), ValidTo: datePointer(validTo), ValidToEstimated: act.ValidToEstimated,
		ParseOptions: act.parseOptionsJSON(),
	})
	if err != nil {
		result.Status, result.Note = "failed", "акт: "+err.Error()
		return result
	}
	var rows []repository.MeasureItem
	report := ParseReport{}
	activate := options.Activate
	if act.Kind == "list" && role == "main" {
		var items []Item
		items, report = Parse(revision.Content, act.Options())
		rows = measureItems(items, act, known, &report)
		result.Report = &report
		// Разбор с заметным числом нераспознанных фрагментов не становится действующим сам — его смотрит человек.
		if activate && !report.Clean() {
			activate = false
			result.Note = "не активирован: разбор требует проверки"
		}
	}
	reportJSON, _ := json.Marshal(report)
	_, created, err := repo.SaveLegalActRevision(ctx, repository.LegalActRevision{
		ActID: actID, RevisionDate: datePointer(revision.RevisionDate), Source: revision.Source, SourceURL: revision.SourceURL,
		SHA256: revision.SHA256, Content: string(revision.Content), ParseReport: repository.JSON(reportJSON), APIProblem: revision.APIProblem,
	}, rows, activate, options.Reparse)
	if err != nil {
		result.Status, result.Note = "failed", "редакция: "+err.Error()
		return result
	}
	result.Items, result.Created = len(rows), created
	result.Status = "same"
	if created {
		result.Status = "saved"
	}
	if revision.APIProblem != "" {
		result.Note = strings.TrimSpace(result.Note + " API adilet: " + revision.APIProblem)
	}
	return result
}

// nomenclature — текущая номенклатура: все начала кодов и коды по порядку.
type nomenclature struct {
	prefixes map[string]bool
	codes    []string
	// approved — коды прошлой редакции, для которых администратор уже выбрал новый код.
	approved map[string]repository.TextArray
}

// measureItems — строки для базы: срок акта (запреты, не вступившие перечни) у строк без своей даты введения,
// коды, которых нет в текущей номенклатуре (прошлая редакция ТН ВЭД), — needs_review без переназначения, с
// предложенными новыми кодами (suggestCodes), которые применяет администратор.
func measureItems(items []Item, act RegistryAct, known nomenclature, report *ParseReport) []repository.MeasureItem {
	validFrom, _ := parseDay(act.ValidFrom)
	validTo, _ := parseDay(act.ValidTo)
	rows := make([]repository.MeasureItem, 0, len(items))
	for _, item := range items {
		from := item.ValidFrom
		if from.IsZero() {
			from = validFrom
		}
		row := repository.MeasureItem{
			CodePrefix: item.CodePrefix, IsPartial: item.Partial, IsExclusion: item.Exclusion, ItemText: item.Text,
			DocText: item.Doc, RequiredDoc: item.RequiredDoc, SectionRef: item.Section, SourceQuote: item.Quote,
			ValidFrom: datePointer(from), ValidTo: datePointer(validTo), ValidToEstimated: act.ValidToEstimated,
		}
		if newCodes, ok := known.approved[item.CodePrefix]; ok && !known.prefixes[item.CodePrefix] {
			row.SuggestedCodes, row.SuggestionStatus = newCodes, "approved"
			row.ReviewNote = "код прошлой редакции заменён администратором на " + strings.Join(newCodes, ", ")
		} else if !known.prefixes[item.CodePrefix] {
			row.NeedsReview, row.ReviewNote = true, "кода нет в текущей номенклатуре ТН ВЭД (прошлая редакция?) — сверить, не переназначать"
			if codes, source := suggestCodes(item.CodePrefix, known.codes); len(codes) > 0 {
				row.SuggestedCodes, row.SuggestionSource, row.SuggestionStatus = codes, source, "proposed"
				report.Suggested++
			}
			report.NotInNomenclature++
			if len(report.NotInNomenclatureSamples) < maxSamples {
				report.NotInNomenclatureSamples = append(report.NotInNomenclatureSamples, item.CodePrefix)
			}
		}
		rows = append(rows, row)
	}
	return rows
}

// nomenclaturePrefixes — все начала кодов номенклатуры (2, 4, 6, 8, 9, 10 знаков).
func nomenclaturePrefixes(codes []string) map[string]bool {
	prefixes := map[string]bool{}
	for _, code := range codes {
		for _, length := range []int{2, 4, 6, 8, 9, 10} {
			if len(code) >= length {
				prefixes[code[:length]] = true
			}
		}
	}
	return prefixes
}

// FetchRetry — сайты иногда отвечают 5xx на первый запрос: ещё две попытки с паузой.
func (s Source) FetchRetry(ctx context.Context, code string) (Revision, error) {
	var lastErr error
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return Revision{}, ctx.Err()
			case <-time.After(time.Duration(attempt*5) * time.Second):
			}
		}
		revision, err := s.Fetch(ctx, code)
		if err == nil || errors.Is(err, ErrNotFound) {
			return revision, err
		}
		lastErr = err
	}
	return Revision{}, lastErr
}

func datePointer(value time.Time) *time.Time {
	if value.IsZero() {
		return nil
	}
	return &value
}

// parseOptions — как разбирать перечень: хранится у акта (legal_acts.parse_options), чтобы проверка на сервере
// обходилась без файла реестра.
type parseOptions struct {
	MeasureType string `json:"measure_type,omitempty"`
	ParseFrom   string `json:"parse_from,omitempty"`
	ParseTo     string `json:"parse_to,omitempty"`
	TextCodes   bool   `json:"text_codes,omitempty"`
}

func (a RegistryAct) parseOptionsJSON() repository.JSON {
	data, _ := json.Marshal(parseOptions{MeasureType: a.MeasureType, ParseFrom: a.ParseFrom, ParseTo: a.ParseTo, TextCodes: a.TextCodes})
	return repository.JSON(data)
}

// registryAct — запись реестра, восстановленная из акта в базе (для проверки на сервере).
func registryAct(act repository.LegalAct) RegistryAct {
	var options parseOptions
	_ = json.Unmarshal(act.ParseOptions, &options)
	day := func(value *time.Time) string {
		if value == nil {
			return ""
		}
		return value.Format("2006-01-02")
	}
	return RegistryAct{
		ID: act.RegistryID, Group: act.ActGroup, Kind: act.Kind, Title: act.Title, AdiletCode: act.AdiletCode, Scope: act.Scope,
		MeasureType: firstNonEmptyString(options.MeasureType, act.MeasureType), ParseFrom: options.ParseFrom, ParseTo: options.ParseTo,
		TextCodes: options.TextCodes, ValidFrom: day(act.ValidFrom), ValidTo: day(act.ValidTo), ValidToEstimated: act.ValidToEstimated,
	}
}

func firstNonEmptyString(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}
