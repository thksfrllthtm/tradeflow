package legalacts

// Недельная проверка актов (кнопка «Проверить сейчас» или внешний вызов по расписанию): каждый акт базы
// скачивается заново; текст изменился (sha256) — новая редакция pending с разбором и сравнением с действующей
// (строки перечня и абзацы текста). Активирует её только администратор. Отдельно — поиск новых изменяющих
// решений ЕЭК: сводная редакция на adilet бывает не обновлена (ТР ЕАЭС 047: перенос срока Решением № 62 от
// 20.05.2026 в сводный текст не попал), такие решения показываются администратору.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

const (
	checkParallel   = 4
	checkTimeout    = 40 * time.Minute
	diffLimit       = 200
	scanMisses      = 15  // подряд несуществующих номеров — серия кончилась
	scanLimit       = 400 // номеров за один запуск на серию
	rowsDropPercent = 30
)

// CheckReport — итог проверки для администратора.
type CheckReport struct {
	Changed     []CheckChange  `json:"changed"`
	Failed      []CheckFailure `json:"failed"`
	APIProblems []CheckFailure `json:"apiProblems"`
	// Amendments — изменяющие решения, которые сводная редакция ещё не учла (найденные и раньше).
	Amendments []repository.LegalActAmendment `json:"amendments"`
	ScanErrors []string                       `json:"scanErrors,omitempty"`
	// Expiring — меры с расчётной конечной датой (запрет «на шесть месяцев»), которая истекает в ближайшие
	// estimatedGrace или уже истекла: приказ о продлении — новый акт, его нужно найти и добавить в реестр.
	Expiring []CheckFailure `json:"expiring"`
}

type CheckChange struct {
	RegistryID string `json:"registryId"`
	Code       string `json:"code"`
	RevisionID int64  `json:"revisionId"`
	Attention  string `json:"attention,omitempty"`
}

type CheckFailure struct {
	RegistryID string `json:"registryId"`
	Code       string `json:"code"`
	Error      string `json:"error"`
}

// Updater — проверка актов на сервере.
type Updater struct {
	repo   *repository.Repository
	source Source
	// now — для тестов; nil — time.Now.
	now func() time.Time
}

func NewUpdater(repo *repository.Repository) *Updater { return &Updater{repo: repo} }

// StartCheck — проверка в фоне; уже идёт — repository.ErrCheckRunning.
func (u *Updater) StartCheck(ctx context.Context, trigger string, userID *int64) (repository.LegalActsCheck, error) {
	check, err := u.repo.StartLegalActsCheck(ctx, trigger, userID)
	if err != nil {
		return check, err
	}
	go u.run(check)
	return check, nil
}

// RunCheck — проверка сразу, с ожиданием итога (cmd/legal-acts-collect -check).
func (u *Updater) RunCheck(ctx context.Context, trigger string) (repository.LegalActsCheck, error) {
	check, err := u.repo.StartLegalActsCheck(ctx, trigger, nil)
	if err != nil {
		return check, err
	}
	return u.run(check), nil
}

func (u *Updater) run(check repository.LegalActsCheck) repository.LegalActsCheck {
	ctx, cancel := context.WithTimeout(context.Background(), checkTimeout)
	defer cancel()
	report, err := u.Check(ctx, &check)
	check.Status = "done"
	if err != nil {
		check.Status = "failed"
		report.Failed = append(report.Failed, CheckFailure{Error: err.Error()})
	}
	data, _ := json.Marshal(report)
	check.Report = repository.JSON(data)
	if err := u.repo.FinishLegalActsCheck(context.Background(), check); err != nil {
		log.Printf("legal acts check %d: %v", check.ID, err)
	}
	return check
}

// Check — все акты базы: новые редакции (pending) и изменяющие решения новее сводной редакции.
func (u *Updater) Check(ctx context.Context, check *repository.LegalActsCheck) (CheckReport, error) {
	report := CheckReport{Changed: []CheckChange{}, Failed: []CheckFailure{}, APIProblems: []CheckFailure{}, Amendments: []repository.LegalActAmendment{}}
	acts, err := u.repo.LegalActs(ctx)
	if err != nil {
		return report, fmt.Errorf("акты: %w", err)
	}
	codes, err := u.repo.NomenclatureCodes(ctx)
	if err != nil {
		return report, fmt.Errorf("номенклатура: %w", err)
	}
	approved, err := u.repo.ApprovedSuggestions(ctx)
	if err != nil {
		return report, fmt.Errorf("подтверждённые коды: %w", err)
	}
	known := nomenclature{prefixes: nomenclaturePrefixes(codes), codes: codes, approved: approved}
	var mu sync.Mutex
	var wg sync.WaitGroup
	slots := make(chan struct{}, checkParallel)
	for _, act := range acts {
		wg.Add(1)
		go func() {
			defer wg.Done()
			slots <- struct{}{}
			defer func() { <-slots }()
			change, failure, problem := u.checkAct(ctx, act, known)
			mu.Lock()
			defer mu.Unlock()
			check.Checked++
			switch {
			case failure != nil:
				check.Failed++
				report.Failed = append(report.Failed, *failure)
			case change != nil:
				check.Changed++
				report.Changed = append(report.Changed, *change)
			}
			if problem != nil {
				report.APIProblems = append(report.APIProblems, *problem)
			}
		}()
	}
	wg.Wait()
	report.Expiring = expiringActs(acts, u.today())
	report.ScanErrors = u.scanAmendments(ctx, acts)
	if report.Amendments, err = u.repo.OpenAmendments(ctx); err != nil {
		report.ScanErrors = append(report.ScanErrors, "изменяющие решения: "+err.Error())
	}
	return report, nil
}

// checkAct — один акт: текст не изменился — ничего; изменился — редакция pending с разбором и сравнением.
func (u *Updater) checkAct(ctx context.Context, act repository.LegalAct, known nomenclature) (*CheckChange, *CheckFailure, *CheckFailure) {
	failure := func(err error) *CheckFailure {
		return &CheckFailure{RegistryID: act.RegistryID, Code: act.AdiletCode, Error: err.Error()}
	}
	revision, err := u.source.FetchRetry(ctx, act.AdiletCode)
	if err != nil {
		return nil, failure(err), nil
	}
	var problem *CheckFailure
	if revision.APIProblem != "" {
		problem = &CheckFailure{RegistryID: act.RegistryID, Code: act.AdiletCode, Error: revision.APIProblem}
	}
	latest, err := u.repo.LatestLegalActRevision(ctx, act.ID)
	if err == nil && latest.SHA256 == revision.SHA256 {
		return nil, nil, problem
	}
	if err != nil && !errors.Is(err, repository.ErrNotFound) {
		return nil, failure(err), problem
	}
	entry := registryAct(act)
	var rows []repository.MeasureItem
	report := ParseReport{}
	if entry.Kind == "list" && act.Role == "main" {
		var items []Item
		items, report = Parse(revision.Content, entry.Options())
		rows = measureItems(items, entry, known, &report)
	}
	var oldRows []repository.MeasureItem
	oldText := ""
	if act.ActiveRevisionID != nil {
		if oldRows, err = u.repo.RevisionItems(ctx, *act.ActiveRevisionID); err != nil {
			return nil, failure(err), problem
		}
		content, err := u.repo.LegalActRevisionContent(ctx, *act.ActiveRevisionID)
		if err != nil {
			return nil, failure(err), problem
		}
		oldText = PlainText([]byte(content))
	}
	diff := diffRevisions(oldRows, rows, oldText, PlainText(revision.Content))
	attention := attentionFor(oldRows, rows, report)
	reportJSON, _ := json.Marshal(report)
	diffJSON, _ := json.Marshal(diff)
	id, created, err := u.repo.SaveLegalActRevision(ctx, repository.LegalActRevision{
		ActID: act.ID, RevisionDate: datePointer(revision.RevisionDate), Source: revision.Source, SourceURL: revision.SourceURL,
		SHA256: revision.SHA256, Content: string(revision.Content), ParseReport: repository.JSON(reportJSON), APIProblem: revision.APIProblem,
		Diff: repository.JSON(diffJSON), Attention: attention,
	}, rows, false, false)
	if err != nil {
		return nil, failure(err), problem
	}
	if !created {
		return nil, nil, problem
	}
	return &CheckChange{RegistryID: act.RegistryID, Code: act.AdiletCode, RevisionID: id, Attention: attention}, nil, problem
}

// RevisionDiff — новая редакция против действующей.
type RevisionDiff struct {
	AddedRows   []DiffRow `json:"addedRows"`
	RemovedRows []DiffRow `json:"removedRows"`
	ChangedRows []DiffRow `json:"changedRows"`
	Counts      struct {
		Added, Removed, Changed, AddedLines, RemovedLines, OldRows, NewRows int
	} `json:"counts"`
	AddedLines   []string `json:"addedLines"`
	RemovedLines []string `json:"removedLines"`
}

// DiffRow — строка перечня в сравнении (Before — прежние документ и наименование у изменённой).
type DiffRow struct {
	Code        string `json:"code"`
	Section     string `json:"section"`
	Text        string `json:"text"`
	RequiredDoc string `json:"requiredDoc"`
	ValidFrom   string `json:"validFrom,omitempty"`
	Before      string `json:"before,omitempty"`
}

func diffRevisions(oldRows, newRows []repository.MeasureItem, oldText, newText string) RevisionDiff {
	diff := RevisionDiff{AddedRows: []DiffRow{}, RemovedRows: []DiffRow{}, ChangedRows: []DiffRow{}, AddedLines: []string{}, RemovedLines: []string{}}
	diff.Counts.OldRows, diff.Counts.NewRows = len(oldRows), len(newRows)
	key := func(row repository.MeasureItem) string {
		return fmt.Sprintf("%s|%s|%v|%v", row.CodePrefix, row.SectionRef, row.IsPartial, row.IsExclusion)
	}
	signature := func(row repository.MeasureItem) string {
		return row.RequiredDoc + "|" + row.ItemText + "|" + dayText(row.ValidFrom) + "|" + dayText(row.ValidTo)
	}
	old := map[string][]repository.MeasureItem{}
	for _, row := range oldRows {
		old[key(row)] = append(old[key(row)], row)
	}
	seen := map[string]int{}
	for _, row := range newRows {
		k := key(row)
		index := seen[k]
		seen[k]++
		if index >= len(old[k]) {
			diff.Counts.Added++
			if len(diff.AddedRows) < diffLimit {
				diff.AddedRows = append(diff.AddedRows, diffRow(row, ""))
			}
			continue
		}
		before := old[k][index]
		if signature(before) != signature(row) {
			diff.Counts.Changed++
			if len(diff.ChangedRows) < diffLimit {
				diff.ChangedRows = append(diff.ChangedRows, diffRow(row, truncateRunes(before.RequiredDoc+" · "+before.ItemText+" · с "+dayText(before.ValidFrom), 300)))
			}
		}
	}
	for k, rows := range old {
		for index := seen[k]; index < len(rows); index++ {
			diff.Counts.Removed++
			if len(diff.RemovedRows) < diffLimit {
				diff.RemovedRows = append(diff.RemovedRows, diffRow(rows[index], ""))
			}
		}
	}
	oldLines, newLines := lineSet(oldText), lineSet(newText)
	for _, line := range strings.Split(newText, "\n") {
		if line = squash(line); line != "" && !oldLines[line] {
			diff.Counts.AddedLines++
			oldLines[line] = true // одинаковые абзацы — один раз
			if len(diff.AddedLines) < diffLimit {
				diff.AddedLines = append(diff.AddedLines, truncateRunes(line, 500))
			}
		}
	}
	for _, line := range strings.Split(oldText, "\n") {
		if line = squash(line); line != "" && !newLines[line] {
			diff.Counts.RemovedLines++
			newLines[line] = true
			if len(diff.RemovedLines) < diffLimit {
				diff.RemovedLines = append(diff.RemovedLines, truncateRunes(line, 500))
			}
		}
	}
	return diff
}

func diffRow(row repository.MeasureItem, before string) DiffRow {
	return DiffRow{Code: row.CodePrefix, Section: row.SectionRef, Text: truncateRunes(row.ItemText, 300), RequiredDoc: row.RequiredDoc, ValidFrom: dayText(row.ValidFrom), Before: before}
}

func lineSet(text string) map[string]bool {
	lines := map[string]bool{}
	for _, line := range strings.Split(text, "\n") {
		if line = squash(line); line != "" {
			lines[line] = true
		}
	}
	return lines
}

func dayText(value *time.Time) string {
	if value == nil {
		return ""
	}
	return value.Format("2006-01-02")
}

// attentionFor — почему проверить редакцию особенно внимательно: строк меньше больше чем на 30 %, много новых
// кодов не из номенклатуры, разбор с нераспознанными фрагментами.
func attentionFor(oldRows, newRows []repository.MeasureItem, report ParseReport) string {
	var reasons []string
	if len(oldRows) > 0 && len(newRows)*100 < len(oldRows)*(100-rowsDropPercent) {
		reasons = append(reasons, fmt.Sprintf("строк стало меньше на %d%% (было %d, стало %d)", 100-len(newRows)*100/len(oldRows), len(oldRows), len(newRows)))
	}
	oldReview, newReview := 0, 0
	for _, row := range oldRows {
		if row.NeedsReview {
			oldReview++
		}
	}
	for _, row := range newRows {
		if row.NeedsReview {
			newReview++
		}
	}
	if newReview > oldReview+max(5, len(newRows)/10) {
		reasons = append(reasons, fmt.Sprintf("кодов не из номенклатуры стало %d (было %d)", newReview, oldReview))
	}
	if !report.Clean() {
		reasons = append(reasons, fmt.Sprintf("разбор требует проверки: нераспознанных фрагментов %d", report.Unrecognized))
	}
	return strings.Join(reasons, "; ")
}

var (
	// amendedDecision — «… в Решение Совета Евразийской экономической комиссии от 5 декабря 2018 г. № 98»,
	// «… в Решение Комиссии Таможенного союза от 28 мая 2010 г. № 299».
	amendedDecision = regexp.MustCompile(`(?i)решени[еяюи]\s+(?:(коллегии|совета)\s+евразийской\s+экономической\s+комиссии|комиссии\s+таможенного\s+союза)\s+от\s+\d{1,2}\s+\S+\s+(\d{4})\s*(?:г\.|года)?\s*№\s*(\d+)`)
	adiletDecision  = regexp.MustCompile(`^H(\d{2})(EK|EV|T)(\d{6,7})$`)
	officialDate    = regexp.MustCompile(russianDate)
)

// decisionKey — «EV/2018/98» по коду adilet решения ЕЭК или КТС ("" — не решение).
func decisionKey(code string) string {
	match := adiletDecision.FindStringSubmatch(code)
	if match == nil {
		return ""
	}
	number, _ := strconv.Atoi(match[3])
	return match[2] + "/20" + match[1] + "/" + strconv.Itoa(number)
}

// amendedKeys — какие решения изменяет акт по названию («О внесении изменения в Решение Совета … № 98»).
func amendedKeys(title string) []string {
	lower := strings.ToLower(title)
	if !strings.Contains(lower, "внесении изменени") {
		return nil
	}
	var keys []string
	for _, match := range amendedDecision.FindAllStringSubmatch(title, -1) {
		organ := "T"
		switch strings.ToLower(match[1]) {
		case "коллегии":
			organ = "EK"
		case "совета":
			organ = "EV"
		}
		number, _ := strconv.Atoi(match[3])
		keys = append(keys, organ+"/"+match[2]+"/"+strconv.Itoa(number))
	}
	return keys
}

// scanAmendments — новые решения Коллегии и Совета ЕЭК текущего года (с последнего просмотренного номера):
// изменяющие акт базы и принятые позже его сводной редакции — сохраняются (legal_act_amendments).
func (u *Updater) scanAmendments(ctx context.Context, acts []repository.LegalAct) []string {
	var scanErrors []string
	byKey := map[string]repository.LegalAct{}
	for _, act := range acts {
		if key := decisionKey(act.AdiletCode); key != "" && act.ActiveRevisionID != nil {
			byKey[key] = act
		}
	}
	year := u.today().Year() % 100
	for _, organ := range []string{"EK", "EV"} {
		series := fmt.Sprintf("H%02d%s", year, organ)
		last, err := u.repo.ScanNumber(ctx, series)
		if err != nil {
			scanErrors = append(scanErrors, series+": "+err.Error())
			continue
		}
		misses, highest := 0, last
		for number := last + 1; number <= last+scanLimit && misses < scanMisses && ctx.Err() == nil; number++ {
			code := fmt.Sprintf("%s%06d", series, number)
			document, err := u.source.decisionTitle(ctx, code)
			if errors.Is(err, ErrNotFound) {
				misses++
				continue
			}
			if err != nil {
				scanErrors = append(scanErrors, code+": "+err.Error())
				break
			}
			misses, highest = 0, number
			for _, key := range amendedKeys(document.TitleRU) {
				act, ok := byKey[key]
				if !ok {
					continue
				}
				revision, err := u.repo.LegalActRevisionByID(ctx, *act.ActiveRevisionID)
				if err != nil {
					continue
				}
				date := officialDate.FindStringSubmatch(document.OfficialName)
				var amendedOn time.Time
				if date != nil {
					amendedOn, _ = russianDay(date[1], date[2], date[3])
				}
				if revision.RevisionDate != nil && !amendedOn.IsZero() && !amendedOn.After(*revision.RevisionDate) {
					continue
				}
				if err := u.repo.SaveAmendment(ctx, code, act.ID, truncateRunes(document.OfficialName+" "+document.TitleRU, 400), datePointer(amendedOn)); err != nil {
					scanErrors = append(scanErrors, code+": "+err.Error())
				}
			}
		}
		if highest > last {
			if err := u.repo.SetScanNumber(ctx, series, highest); err != nil {
				scanErrors = append(scanErrors, series+": "+err.Error())
			}
		}
	}
	return scanErrors
}

type decisionDocument struct {
	OfficialName string `json:"official_name"`
	TitleRU      string `json:"title_ru"`
}

// decisionTitle — название решения по коду adilet (by-ngr); ErrNotFound — номера нет.
func (s Source) decisionTitle(ctx context.Context, code string) (decisionDocument, error) {
	base := s.AdiletAPI
	if base == "" {
		base = AdiletAPI
	}
	var data struct {
		Document decisionDocument `json:"document"`
	}
	if err := s.getJSON(ctx, base+"by-ngr/"+url.PathEscape(code), &data); err != nil {
		return decisionDocument{}, err
	}
	return data.Document, nil
}

func (u *Updater) today() time.Time {
	if u.now != nil {
		return u.now()
	}
	return time.Now()
}

// expiringActs — акты с расчётной конечной датой не позже чем через estimatedGrace (или уже прошедшей, но в
// пределах estimatedGrace после неё — дальше мера выпадает из поиска сама).
func expiringActs(acts []repository.LegalAct, today time.Time) []CheckFailure {
	expiring := []CheckFailure{}
	for _, act := range acts {
		if !act.ValidToEstimated || act.ValidTo == nil || act.Role != "main" {
			continue
		}
		if today.Add(estimatedGrace).Before(*act.ValidTo) || today.After(act.ValidTo.Add(estimatedGrace)) {
			continue
		}
		expiring = append(expiring, CheckFailure{RegistryID: act.RegistryID, Code: act.AdiletCode,
			Error: "срок по расчёту — " + act.ValidTo.Format("02.01.2006") + ": проверьте, нет ли приказа о продлении"})
	}
	return expiring
}
