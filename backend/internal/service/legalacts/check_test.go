package legalacts

import (
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

func row(code, section, doc, text string) repository.MeasureItem {
	return repository.MeasureItem{CodePrefix: code, SectionRef: section, RequiredDoc: doc, ItemText: text}
}

// Сравнение редакций: добавленные, удалённые и изменённые строки перечня, новые и исчезнувшие абзацы.
func TestDiffRevisions(t *testing.T) {
	old := []repository.MeasureItem{row("8418", "п. 1", "СС", "Холодильники"), row("8450", "п. 2", "СС", "Стиральные машины"), row("8516", "п. 3", "ДС", "Чайники")}
	changed := row("8450", "п. 2", "ДС", "Стиральные машины")
	from := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
	changed.ValidFrom = &from
	updated := []repository.MeasureItem{row("8418", "п. 1", "СС", "Холодильники"), changed, row("8509", "п. 4", "ДС", "Блендеры")}
	diff := diffRevisions(old, updated, "Перечень\n1. Холодильники\n3. Чайники", "Перечень\n1. Холодильники\n4. Блендеры")
	if diff.Counts.Added != 1 || diff.AddedRows[0].Code != "8509" || diff.Counts.Removed != 1 || diff.RemovedRows[0].Code != "8516" ||
		diff.Counts.Changed != 1 || diff.ChangedRows[0].RequiredDoc != "ДС" || !strings.HasPrefix(diff.ChangedRows[0].Before, "СС · Стиральные машины") {
		t.Errorf("rows: %+v", diff)
	}
	if !reflect.DeepEqual(diff.AddedLines, []string{"4. Блендеры"}) || !reflect.DeepEqual(diff.RemovedLines, []string{"3. Чайники"}) {
		t.Errorf("lines: %v / %v", diff.AddedLines, diff.RemovedLines)
	}
}

// Внимательно: строк меньше больше чем на 30 %, много новых кодов не из номенклатуры, грязный разбор.
func TestAttentionFor(t *testing.T) {
	old := make([]repository.MeasureItem, 10)
	if got := attentionFor(old, make([]repository.MeasureItem, 8), ParseReport{}); got != "" {
		t.Errorf("-20%%: %q", got)
	}
	if got := attentionFor(old, make([]repository.MeasureItem, 6), ParseReport{}); !strings.Contains(got, "меньше на 40%") {
		t.Errorf("-40%%: %q", got)
	}
	review := make([]repository.MeasureItem, 10)
	for index := range review[:7] {
		review[index].NeedsReview = true
	}
	if got := attentionFor(old, review, ParseReport{Rows: 10, Unrecognized: 9}); !strings.Contains(got, "кодов не из номенклатуры стало 7") || !strings.Contains(got, "нераспознанных фрагментов 9") {
		t.Errorf("review: %q", got)
	}
}

// Изменяющие решения: ключ акта по коду adilet и по названию изменяющего решения.
func TestAmendedKeys(t *testing.T) {
	if got := decisionKey("H18EV000098"); got != "EV/2018/98" {
		t.Errorf("EV: %s", got)
	}
	if got := decisionKey("H10T0000299"); got != "T/2010/299" {
		t.Errorf("T: %s", got)
	}
	if decisionKey("V2000020907") != "" {
		t.Error("приказ РК — не решение ЕЭК")
	}
	title := "О внесении изменения в Решение Совета Евразийской экономической комиссии от 5 декабря 2018 г. № 98"
	if got := amendedKeys(title); !reflect.DeepEqual(got, []string{"EV/2018/98"}) {
		t.Errorf("047: %v", got)
	}
	if got := amendedKeys("О внесении изменений в Решение Комиссии Таможенного союза от 28 мая 2010 г. № 299"); !reflect.DeepEqual(got, []string{"T/2010/299"}) {
		t.Errorf("299: %v", got)
	}
	if amendedKeys("О техническом регламенте Евразийского экономического союза") != nil {
		t.Error("не изменяющее решение")
	}
}

// Расчётный срок: предупреждение за 14 дней до него и 14 дней после, раньше и позже — нет.
func TestExpiringActs(t *testing.T) {
	end := time.Date(2027, 1, 26, 0, 0, 0, 0, time.UTC)
	acts := []repository.LegalAct{{RegistryID: "kz-ban-wheat-273", AdiletCode: "V2600039292", Role: "main", ValidTo: &end, ValidToEstimated: true},
		{RegistryID: "kz-ban-apples-326", Role: "main", ValidTo: &end}}
	for date, want := range map[string]int{"2027-01-05": 0, "2027-01-15": 1, "2027-02-05": 1, "2027-02-15": 0} {
		today, _ := time.Parse("2006-01-02", date)
		if got := expiringActs(acts, today); len(got) != want {
			t.Errorf("%s: %d предупреждений, want %d", date, len(got), want)
		}
	}
}
