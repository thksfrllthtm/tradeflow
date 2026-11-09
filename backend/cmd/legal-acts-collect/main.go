// legal-acts-collect — сбор актов из реестра docs/acts/acts_registry.json: по каждому коду adilet (основному и
// extra_codes) скачивает сводную редакцию (API adilet, при сбое — zakon.uchet.kz), сверяет дату и номер с
// названием в реестре, кладёт текст в <out>/<код>/<дата редакции>.html и пишет JSON-отчёт.
// -parse — без сети разобрать скачанные перечни и показать отчёт. -store — записать акты, редакции и строки
// перечней в базу (DATABASE_URL); -activate — первая редакция акта сразу действующая (начальная загрузка).
//
//	go run ./cmd/legal-acts-collect -registry ../docs/acts/acts_registry.json -out ../data/acts -report collection.json
//	DATABASE_URL=… go run ./cmd/legal-acts-collect -store
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/legalacts"
)

type row struct {
	ID           string `json:"id"`
	Code         string `json:"code"`
	Role         string `json:"role"`
	Group        string `json:"group"`
	Kind         string `json:"kind"`
	Status       string `json:"status"`
	Source       string `json:"source,omitempty"`
	SourceURL    string `json:"source_url,omitempty"`
	OfficialName string `json:"official_name,omitempty"`
	Title        string `json:"title,omitempty"`
	ActStatus    string `json:"act_status,omitempty"`
	RevisionDate string `json:"revision_date,omitempty"`
	File         string `json:"file,omitempty"`
	SHA256       string `json:"sha256,omitempty"`
	Bytes        int    `json:"bytes,omitempty"`
	Check        string `json:"check,omitempty"`
	APIProblem   string `json:"api_problem,omitempty"`
	Note         string `json:"note,omitempty"`
}

func main() {
	registryPath := flag.String("registry", "../docs/acts/acts_registry.json", "реестр актов")
	out := flag.String("out", envOr("LEGAL_ACTS_DIR", "../data/acts"), "куда класть тексты актов")
	reportPath := flag.String("report", "", "JSON-отчёт (пусто — в stdout)")
	parallel := flag.Int("parallel", 4, "запросов одновременно")
	parseOnly := flag.Bool("parse", false, "без сети: разобрать скачанные перечни (kind=list) и показать отчёт")
	samples := flag.Int("samples", 3, "примеров строк на акт в режиме -parse")
	only := flag.String("only", "", "в режиме -parse — только эта запись реестра")
	store := flag.Bool("store", false, "записать акты, редакции и строки перечней в базу (DATABASE_URL)")
	activate := flag.Bool("activate", false, "с -store: первая редакция акта сразу действующая (начальная загрузка)")
	reparse := flag.Bool("reparse", false, "с -store: у редакций с тем же текстом заменить строки (изменился парсер)")
	checkNow := flag.Bool("check", false, "проверка обновлений актов в базе, как кнопка «Проверить сейчас» (DATABASE_URL)")
	lookup := flag.String("lookup", "", "коды через запятую: позиции действующих перечней в базе на сегодня (DATABASE_URL)")
	flag.Parse()
	if *checkNow {
		repo, err := repository.Open(os.Getenv("DATABASE_URL"))
		if err != nil {
			log.Fatalf("база: %v", err)
		}
		check, err := legalacts.NewUpdater(repo).RunCheck(context.Background(), "manual")
		if err != nil {
			log.Fatal(err)
		}
		fmt.Printf("проверка %d: %s, проверено %d, изменилось %d, не скачалось %d\n%s\n", check.ID, check.Status, check.Checked, check.Changed, check.Failed, check.Report)
		return
	}
	if *lookup != "" {
		lookupCodes(*lookup)
		return
	}

	reg, err := legalacts.LoadRegistry(*registryPath)
	if err != nil {
		log.Fatal(err)
	}
	if *parseOnly {
		parseLocal(reg, *out, *only, *samples)
		return
	}
	if *store {
		storeAll(reg, legalacts.SyncOptions{Activate: *activate, Reparse: *reparse, Parallel: *parallel})
		return
	}
	var rows []row
	for _, act := range reg.Acts {
		base := row{ID: act.ID, Group: act.Group, Kind: act.Kind}
		if act.AdiletCode == "" {
			base.Status, base.Note = "not_found", "в реестре нет кода adilet"
			rows = append(rows, base)
			continue
		}
		main := base
		main.Code, main.Role = act.AdiletCode, "main"
		rows = append(rows, main)
		for _, code := range act.ExtraCodes {
			extra := base
			extra.Code, extra.Role = code, "extra"
			rows = append(rows, extra)
		}
	}
	titles := map[string]string{}
	for _, act := range reg.Acts {
		titles[act.ID] = act.Title
	}

	source := legalacts.Source{}
	ctx := context.Background()
	slots := make(chan struct{}, *parallel)
	var wg sync.WaitGroup
	for index := range rows {
		if rows[index].Code == "" {
			continue
		}
		wg.Add(1)
		go func(item *row) {
			defer wg.Done()
			slots <- struct{}{}
			defer func() { <-slots }()
			collect(ctx, source, item, titles[item.ID], *out)
			log.Printf("%-28s %-12s %s %s", item.ID, item.Code, item.Status, item.Note)
		}(&rows[index])
	}
	wg.Wait()

	report, _ := json.MarshalIndent(rows, "", "  ")
	if *reportPath == "" {
		fmt.Println(string(report))
		return
	}
	if err := os.WriteFile(*reportPath, report, 0o644); err != nil {
		log.Fatal(err)
	}
}

// collect — один код: скачать, сверить с реестром, сохранить файл.
func collect(ctx context.Context, source legalacts.Source, item *row, registryTitle, out string) {
	revision, err := source.FetchRetry(ctx, item.Code)
	if errors.Is(err, legalacts.ErrNotFound) {
		item.Status, item.Note = "not_found", "кода нет ни в API adilet, ни на zakon.uchet.kz"
		return
	}
	if err != nil {
		item.Status, item.Note = "needs_review", "не скачан: "+err.Error()
		return
	}
	item.Source, item.SourceURL, item.OfficialName, item.Title = revision.Source, revision.SourceURL, revision.OfficialName, revision.Title
	item.ActStatus, item.SHA256, item.Bytes, item.APIProblem = revision.ActStatus, revision.SHA256, len(revision.Content), revision.APIProblem
	notes := []string{}
	date := "undated"
	if revision.RevisionDate.IsZero() {
		notes = append(notes, "дата редакции не указана")
	} else {
		date = revision.RevisionDate.Format("2006-01-02")
		item.RevisionDate = date
	}
	switch revision.ActStatus {
	case "yts":
		notes = append(notes, "в adilet — утратил силу")
	case "err":
		notes = append(notes, "в adilet статус err — проверить текст")
	}
	if revision.APIProblem != "" {
		notes = append(notes, "текст с zakon.uchet.kz: API adilet — "+revision.APIProblem)
	}
	if revision.OfficialName != "" {
		check := legalacts.CheckTitle(registryTitle, revision.OfficialName)
		item.Check = fmt.Sprintf("дата %s, номер %s (adilet: %s)", mark(check.Date), mark(check.Number), check.Official)
		if !check.OK() {
			notes = append(notes, "дата или номер не совпали с реестром")
		}
	} else {
		notes = append(notes, "у zakon.uchet.kz нет official_name — сверить вручную")
	}
	item.File = filepath.ToSlash(filepath.Join(item.Code, date+".html"))
	path := filepath.Join(out, item.Code, date+".html")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		notes = append(notes, "файл не записан: "+err.Error())
	} else if err := os.WriteFile(path, revision.Content, 0o644); err != nil {
		notes = append(notes, "файл не записан: "+err.Error())
	}
	item.Note = strings.Join(notes, "; ")
	item.Status = "ok"
	if len(notes) > 0 {
		item.Status = "needs_review"
	}
}

func mark(ok bool) string {
	if ok {
		return "✓"
	}
	return "✗"
}

func envOr(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

// parseLocal — разбор скачанных перечней: отчёт по каждому акту и примеры строк (для проверки парсера).
func parseLocal(reg legalacts.Registry, out, only string, samples int) {
	for _, act := range reg.Acts {
		if act.Kind != "list" || act.AdiletCode == "" || (only != "" && act.ID != only) {
			continue
		}
		path, err := latestFile(filepath.Join(out, act.AdiletCode))
		if err != nil {
			log.Printf("%-22s нет файла: %v", act.ID, err)
			continue
		}
		content, err := os.ReadFile(path)
		if err != nil {
			log.Printf("%-22s %v", act.ID, err)
			continue
		}
		items, report := legalacts.Parse(content, act.Options())
		data, _ := json.Marshal(report)
		fmt.Printf("%-22s %s\n", act.ID, data)
		step := max(1, len(items)/max(1, samples))
		for index := 0; index < len(items) && index/step < samples; index += step {
			item := items[index]
			fmt.Printf("    %s%s%s | %s | %s | %s | from %s\n", item.CodePrefix, flagText(item.Partial, " из"), flagText(item.Exclusion, " КРОМЕ"),
				truncate(item.Text, 140), item.RequiredDoc, item.Section, day(item.ValidFrom))
		}
	}
}

func latestFile(dir string) (string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) == 0 {
		return "", fmt.Errorf("пустая папка %s", dir)
	}
	return filepath.Join(dir, entries[len(entries)-1].Name()), nil
}

func flagText(on bool, text string) string {
	if on {
		return text
	}
	return ""
}

func truncate(value string, limit int) string {
	runes := []rune(value)
	if len(runes) <= limit {
		return value
	}
	return string(runes[:limit]) + "…"
}

func day(value time.Time) string {
	if value.IsZero() {
		return "-"
	}
	return value.Format("2006-01-02")
}

// storeAll — реестр в базу и итог по каждому документу.
func storeAll(reg legalacts.Registry, options legalacts.SyncOptions) {
	repo, err := repository.Open(os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Fatalf("база: %v", err)
	}
	results, err := legalacts.Sync(context.Background(), repo, legalacts.Source{}, reg, options, func(result legalacts.SyncResult) {
		report := ""
		if result.Report != nil {
			data, _ := json.Marshal(result.Report)
			report = string(data)
		}
		log.Printf("%-22s %-12s %-5s %-9s строк %4d %s %s", result.RegistryID, result.Code, result.Role, result.Status, result.Items, result.Note, report)
	})
	if err != nil {
		log.Fatal(err)
	}
	counts := map[string]int{}
	for _, result := range results {
		counts[result.Status]++
	}
	log.Printf("итог: %v", counts)
}

// lookupCodes — что нашлось в локальной базе по каждому коду (проверка поиска).
func lookupCodes(codes string) {
	repo, err := repository.Open(os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Fatalf("база: %v", err)
	}
	for _, code := range strings.Split(codes, ",") {
		matches, err := legalacts.Lookup(context.Background(), repo, code, time.Now())
		if err != nil {
			log.Fatal(err)
		}
		fmt.Printf("\n=== %s: %d позиций\n", strings.TrimSpace(code), len(matches))
		for _, match := range matches {
			dates := ""
			if match.ValidFrom != nil {
				dates += " с " + match.ValidFrom.Format("02.01.2006")
			}
			if match.ValidTo != nil {
				dates += " по " + match.ValidTo.Format("02.01.2006")
			}
			extra := ""
			if match.Deeper {
				extra += " [глубже кода]"
			}
			if match.IsPartial {
				extra += " [из]"
			}
			if len(match.Except) > 0 {
				extra += " [кроме " + strings.Join(match.Except, ", ") + "]"
			}
			if match.Issuer != nil {
				extra += " орган: " + match.Issuer.Issuer
			}
			fmt.Printf("  %-18s %-10s %-11s %-22s%s%s | %s | %s\n", match.RegistryID, match.CodePrefix, match.Status, truncate(match.RequiredDoc, 22), dates, extra,
				truncate(match.ItemText, 110), truncate(match.SectionRef, 50))
		}
	}
}
