package legalacts

import (
	"os"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"
)

func parseFixture(t *testing.T, name string, options ParseOptions) ([]Item, ParseReport) {
	t.Helper()
	content, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	items, report := Parse(content, options)
	if report.BadQuotes != 0 {
		t.Errorf("%s: %d quotes not in act text", name, report.BadQuotes)
	}
	return items, report
}

// find — строки с кодом (точное совпадение code_prefix).
func find(items []Item, prefix string) []Item {
	var found []Item
	for _, item := range items {
		if item.CodePrefix == prefix {
			found = append(found, item)
		}
	}
	return found
}

func one(t *testing.T, items []Item, prefix string) Item {
	t.Helper()
	found := find(items, prefix)
	if len(found) != 1 {
		t.Fatalf("%s: want 1 item, got %d", prefix, len(found))
	}
	return found[0]
}

func TestParseCodes(t *testing.T) {
	type ref = codeRef
	for _, item := range []struct {
		text   string
		groups bool
		want   []ref
	}{
		{"из 8418 69 000 8", false, []ref{{"8418690008", true, false}}},
		// Несколько кодов в одной строке и «из» только у своего кода (строки ячейки раздельны).
		{"9401 31 000 0 9401 39 000 0", false, []ref{{"9401310000", false, false}, {"9401390000", false, false}}},
		{"из 8467\n8424 20 000 0", false, []ref{{"8467", true, false}, {"8424200000", false, false}}},
		// Группы с диапазоном через запятые.
		{"из групп 32, 34–36, 39", false, []ref{{"32", true, false}, {"34", true, false}, {"35", true, false}, {"36", true, false}, {"39", true, false}}},
		{"02-05, 33", true, []ref{{"02", true, false}, {"03", true, false}, {"04", true, false}, {"05", true, false}, {"33", true, false}}},
		{"из гр. 20", false, []ref{{"20", true, false}}},
		// «кроме» в скобках, код разорван переводом строки.
		{"1211 (кроме 1211\n30 000 0, 1211 40\n000 0)", false, []ref{{"1211", false, false}, {"1211300000", false, true}, {"1211400000", false, true}}},
		{"из 4403 (кроме 4403 11 000, 4403 12 000)", false, []ref{{"4403", true, false}, {"440311000", false, true}, {"440312000", false, true}}},
		// Диапазоны длинных кодов: разные позиции — позиции, одна позиция — общее начало (шире — partial).
		{"из 2901–2942 00 000 0", false, func() []ref {
			var refs []ref
			for code := 2901; code <= 2942; code++ {
				refs = append(refs, ref{prefix: strconv.Itoa(code), partial: true})
			}
			return refs
		}()},
		{"из 2008 20 510 0 – 2008 20 900 0", false, []ref{{"200820", true, false}}},
		{"7113 11000 0", false, []ref{{"7113110000", false, false}}},
		// Позиция не начинается с «00»; код вразрядку.
		{"7806 0010 00", false, []ref{{"7806001000", false, false}}},
		// Числа с единицами измерения — не коды.
		{"8414 80 (площадь 1000 см2, мощность 5 Вт)", false, []ref{{"841480", false, false}}},
		{"из 9 0 2 0 0 0 000 0", false, []ref{{"9020000000", true, false}}},
	} {
		got, unrecognized := parseCodes(item.text, item.groups)
		if !reflect.DeepEqual(got, item.want) || len(unrecognized) != 0 {
			t.Errorf("%q: got %+v (unrecognized %q), want %+v", item.text, got, unrecognized, item.want)
		}
	}
	// Опечатка в акте (7 цифр) и число с разделителем тысяч — не коды.
	for _, text := range []string{"7222 30 0", "диаметром до 1 500"} {
		if got, unrecognized := parseCodes(text, false); len(got) != 0 || len(unrecognized) != 1 {
			t.Errorf("%q: %+v %q", text, got, unrecognized)
		}
	}
}

// Перечень к ТР ТС 010/2011 (Решение Коллегии ЕЭК № 6): позиция с несколькими кодами «из», документ, пункт.
func TestParseTRList(t *testing.T) {
	items, report := parseFixture(t, "tr010_H18EK000006.html", ParseOptions{MeasureType: "cs"})
	item := one(t, items, "8418690008")
	if !item.Partial || item.RequiredDoc != "СС" || item.Section != "п. 6" || !strings.HasPrefix(item.Text, "6. Машины для животноводства") {
		t.Errorf("8418 69 000 8: %+v", item)
	}
	if !strings.Contains(item.Quote, "из 8418 69 000 8") || !strings.Contains(item.Quote, "сертификат соответствия") {
		t.Errorf("quote: %s", item.Quote)
	}
	// «из 8467 / 8424 20 000 0» в одной ячейке п. 7: у второго кода нет «из» (код есть ещё и в п. 32).
	tools := find(items, "8424200000")
	if len(tools) != 2 || tools[0].Partial || tools[0].Section != "п. 7" || tools[1].Section != "п. 32" {
		t.Errorf("8424 20 000 0: %+v", tools)
	}
	if report.Unrecognized != 0 || report.Items < 300 {
		t.Errorf("report: %+v", report)
	}
}

// Перечень к ТР ТС 004/2011: документ стоит у пункта «1. Электрические аппараты…», подпункты — без документа.
func TestParseInheritedDocument(t *testing.T) {
	items, _ := parseFixture(t, "tr004_H13EK000091.html", ParseOptions{MeasureType: "cs"})
	fridge := one(t, items, "8418102001")
	if fridge.RequiredDoc != "СС" || !strings.Contains(fridge.Text, "1. Электрические аппараты и приборы бытового назначения") ||
		!strings.Contains(fridge.Text, "1) для приготовления и хранения пищи") || !strings.Contains(fridge.Text, "холодильники") {
		t.Errorf("холодильник: %+v", fridge)
	}
}

// Перечень к ТР ЕАЭС 048/2019: наименование объединено с колонкой кода (colspan) — коды и документ сдвинуты.
func TestParseShiftedColumns(t *testing.T) {
	items, report := parseFixture(t, "tr048_H22EK000023.html", ParseOptions{MeasureType: "cs"})
	tv := one(t, items, "8528730000")
	if tv.RequiredDoc != "ДС" || !strings.HasPrefix(tv.Text, "3. Телевизоры") || strings.Contains(tv.Text, "8528") {
		t.Errorf("телевизор: %+v", tv)
	}
	if report.Unrecognized != 0 {
		t.Errorf("unrecognized: %v", report.Samples)
	}
}

// ТР ТС 035/2014: заголовок и строки — разные таблицы; ТР ЕАЭС 038/2016: строки выпали из таблицы в абзац.
func TestParseSplitTables(t *testing.T) {
	items, _ := parseFixture(t, "tr035_H16EK000066.html", ParseOptions{MeasureType: "cs"})
	if cigars := one(t, items, "2402100000"); cigars.RequiredDoc != "ДС" || !strings.Contains(cigars.Text, "Сигары") {
		t.Errorf("сигары: %+v", cigars)
	}
	items, _ = parseFixture(t, "tr038_H19EK000003.html", ParseOptions{MeasureType: "cs"})
	for _, code := range []string{"9508210000", "9508400000"} {
		if ride := one(t, items, code); !strings.Contains(ride.Text, "аттракционы") {
			t.Errorf("%s: %+v", code, ride)
		}
	}
}

// Маркировка (приказ № 199-НҚ): дата введения по каждой позиции, у пива — по виду тары, у масел — две даты.
func TestParseMarkingDates(t *testing.T) {
	items, report := parseFixture(t, "marking_G26TI000199_fragment.html", ParseOptions{MeasureType: "marking"})
	day := func(value string) time.Time { parsed, _ := time.Parse("2006-01-02", value); return parsed }
	if cigarettes := one(t, items, "2402209000"); !cigarettes.ValidFrom.Equal(day("2020-10-01")) || cigarettes.RequiredDoc != "маркировка" {
		t.Errorf("сигареты: %+v", cigarettes)
	}
	beer := find(items, "2202910000")
	want := map[string]string{"разлитых в кеги": "2026-02-01", "разлитых в бутылки": "2026-09-01", "разлитых в банки": "2027-01-01"}
	if len(beer) != 3 {
		t.Fatalf("безалкогольное пиво: %d строк", len(beer))
	}
	for _, item := range beer {
		matched := false
		for condition, date := range want {
			if strings.HasSuffix(item.Text, "— "+condition) && item.ValidFrom.Equal(day(date)) {
				matched = true
			}
		}
		if !matched {
			t.Errorf("пиво: %s с %s", item.Text, item.ValidFrom.Format("2006-01-02"))
		}
	}
	// Кеги более 10 л — одна дата, без условия в наименовании.
	if keg := one(t, items, "2203001000"); !keg.ValidFrom.Equal(day("2026-02-01")) || strings.Contains(keg.Text, " — ") {
		t.Errorf("пиво в кегах: %+v", keg)
	}
	oil := find(items, "2710198200")
	if len(oil) != 2 || !oil[0].ValidFrom.Equal(day("2026-02-01")) || !oil[1].ValidFrom.Equal(day("2026-09-01")) {
		t.Errorf("моторные масла: %+v", oil)
	}
	if razor := one(t, items, "8212"); !razor.Partial || !razor.ValidFrom.Equal(day("2027-12-01")) {
		t.Errorf("бритвы: %+v", razor)
	}
	if report.NoDate != 0 {
		t.Errorf("rows without date: %d", report.NoDate)
	}
}

// Решение Коллегии ЕЭК № 30: заголовок раздела с переносом, раздел только о вывозе не разбирается.
func TestParseNontariffSections(t *testing.T) {
	items, report := parseFixture(t, "eec30_H15EK000030_fragment.html", ParseOptions{MeasureType: "license"})
	seal := one(t, items, "4301807095")
	if seal.RequiredDoc != "запрет ввоза" || !strings.Contains(seal.Section, "гренландского тюленя, запрещенные к ввозу") || !seal.Partial {
		t.Errorf("тюлень: %+v", seal)
	}
	for _, item := range items {
		if strings.HasPrefix(item.Section, "1.9.") {
			t.Errorf("раздел 1.9 (только вывоз) разобран: %+v", item)
		}
	}
	poison := 0
	for _, item := range items {
		if strings.HasPrefix(item.Section, "2.13.") {
			poison++
			if item.RequiredDoc != "лицензия/разрешение" {
				t.Errorf("яды: %+v", item)
			}
		}
	}
	if poison == 0 || report.ExportOnly == 0 {
		t.Errorf("ядовитых веществ %d, разделов о вывозе %d", poison, report.ExportOnly)
	}
}

// КТС № 299: раздел I — группы в тексте (санэпиднадзор), раздел II — таблица (СГР) и примечание к 3403.
func TestParseSanitaryLists(t *testing.T) {
	items, report := parseFixture(t, "kts299_H10T0000299_sections.html",
		ParseOptions{MeasureType: "sanitary", From: "Раздел I. ПЕРЕЧЕНЬ", To: "Раздел III. ПЕРЕЧЕНЬ"})
	cosmetics := false
	for _, item := range find(items, "33") {
		if item.RequiredDoc == "санэпиднадзор" && item.Partial && strings.HasPrefix(item.Text, "4. Парфюмерно-косметические средства") {
			cosmetics = true
		}
	}
	if !cosmetics {
		t.Error("раздел I: группа 33 (парфюмерия) не найдена")
	}
	lubricant := one(t, items, "3403")
	if lubricant.RequiredDoc != "СГР" || !strings.Contains(lubricant.Text, "подлежат исключительно средства, предназначенные для масляной или жировой обработки") {
		t.Errorf("3403: %+v", lubricant)
	}
	if report.Unrecognized != 0 || report.Notes == 0 {
		t.Errorf("report: %+v", report)
	}
}

// КТС № 318: «кроме» снимает коды внутри позиции.
func TestParseExclusions(t *testing.T) {
	items, _ := parseFixture(t, "kts318_H10T0000318_fragment.html", ParseOptions{MeasureType: "phyto"})
	if plants := one(t, items, "1211"); plants.Exclusion || plants.RequiredDoc != "фитосанитарный контроль" {
		t.Errorf("1211: %+v", plants)
	}
	for _, code := range []string{"1211300000", "1211400000", "440311000", "0712901100"} {
		if !one(t, items, code).Exclusion {
			t.Errorf("%s must be an exclusion", code)
		}
	}
}

// Приказы о запретах: коды в тексте.
func TestParseBanText(t *testing.T) {
	items, _ := parseFixture(t, "ban_wheat_V2600039292.html", ParseOptions{MeasureType: "ban", TextCodes: true})
	if wheat := one(t, items, "1001"); wheat.RequiredDoc != "запрет ввоза" || !strings.Contains(wheat.Quote, "пшеницы") {
		t.Errorf("пшеница: %+v", wheat)
	}
	items, _ = parseFixture(t, "ban_apples_V2600039803.html", ParseOptions{MeasureType: "ban", TextCodes: true})
	if apples := one(t, items, "080810"); !strings.Contains(apples.Quote, "яблок") {
		t.Errorf("яблоки: %+v", apples)
	}
}
