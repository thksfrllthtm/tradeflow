package marking

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// ruleRow — строка с входными ячейками правила: материал верха, вид, пол, детская, размеры.
func ruleRow(upper, kind, gender, child, sizes string) Row {
	cells := map[string]Cell{}
	for key, value := range map[string]string{"upper": upper, "kind": kind, "gender": gender, "child": child, "sizes": sizes} {
		cells[key] = Cell{Value: value, Status: StatusOK}
	}
	return Row{SourceRow: 1, Cells: cells}
}

func byRule(value string) Cell {
	return Cell{Value: value, Status: StatusOK, By: ByRule, From: fromRule}
}

var waiting = Cell{Status: StatusOK, From: fromRule}

// askRule — вопрос правила: значение и (если не "") точная заметка.
func askRule(value, note string) Cell {
	return Cell{Value: value, Status: StatusAsk, Note: note, From: fromRule}
}

// checkRuleCells — ячейки правила строки как ожидалось; у вопроса без заданной заметки заметка должна быть.
func checkRuleCells(t *testing.T, row Row, want map[string]Cell) {
	t.Helper()
	for key, expected := range want {
		got := row.Cells[key]
		if got.Value != expected.Value || got.Status != expected.Status || got.By != expected.By || got.From != expected.From ||
			expected.Note != "" && got.Note != expected.Note || got.Status == StatusAsk && got.Note == "" {
			t.Errorf("%s: %+v, ожидалось %+v", key, got, expected)
		}
	}
}

const (
	women36to41 = "36-2, 37-2, 38-1, 39-1, 40-1, 41-1"
	men40to45   = "40-1, 41-1, 42-1, 43-1, 44-1, 45-1"
)

func TestApplyRulesCodes(t *testing.T) {
	for _, tc := range []struct {
		name string
		row  Row
		want map[string]Cell
	}{
		// Группа 1: кожа, ботинки и подобные.
		{"кожа ботинки женские", ruleRow("Кожа", "Ботинки", "Женский", "Нет", women36to41), map[string]Cell{
			"kpved": byRule("15.20.13"), "gpc": byRule("10001076"), "tnved": byRule("36–37: 6403911100; 38–41: 6403911800")}},
		{"нат. кожа кроссовки мужские", ruleRow("Натуральная кожа", "Кроссовки", "Мужской", "Нет", men40to45), map[string]Cell{
			"tnved": byRule("40–45: 6403911600")}},
		{"кожа ботинки маленькие", ruleRow("Кожа", "Ботинки", "Женский", "Нет", "35-1, 36-1, 37-1"), map[string]Cell{
			"tnved": byRule("35–37: 6403911100")}},
		// Группа 2: кожаные сапоги, мужского кода нет.
		{"замша сапоги женские", ruleRow("Замша", "Сапоги", "Женский", "Нет", women36to41), map[string]Cell{
			"kpved": byRule("15.20.13"), "gpc": byRule("10001076"), "tnved": byRule("36–37: 6403919100; 38–41: 6403919800")}},
		{"кожа сапоги мужские", ruleRow("Кожа", "Сапоги", "Мужской", "Нет", men40to45), map[string]Cell{
			"kpved": byRule("15.20.13"), "tnved": askRule("40–45: ?", "Для размеров 40–45 кода в правиле нет: впишите вместо «?»")}},
		{"кожа сапоги мужские маленькие", ruleRow("Кожа", "Сапоги", "Мужской", "Нет", "36-1, 37-1"), map[string]Cell{
			"tnved": byRule("36–37: 6403919100")}},
		// Группа 3: кожа, туфли и открытая обувь.
		{"нубук туфли женские", ruleRow("Нубук", "Туфли", "Женский", "Нет", women36to41), map[string]Cell{
			"kpved": byRule("15.20.13"), "gpc": byRule("10001077"), "tnved": byRule("36–37: 6403999100; 38–41: 6403999800")}},
		{"велюр мокасины мужские", ruleRow("Велюр", "Мокасины", "Мужской", "Нет", men40to45), map[string]Cell{
			"tnved": byRule("40–45: 6403999600")}},
		// Группа 4: искусственная кожа, ботинки.
		{"иск. кожа ботинки женские", ruleRow("Искусственная кожа", "Ботинки", "Женский", "Нет", women36to41), map[string]Cell{
			"kpved": byRule("15.20.12"), "gpc": byRule("10001076"), "tnved": byRule("36–37: 6402999100; 38–41: 6402999800")}},
		// Группа 5: полиуретан, сандалии.
		{"полиуретан сандалии мужские", ruleRow("Полиуретан", "Сандалии", "Мужской", "Нет", men40to45), map[string]Cell{
			"kpved": byRule("15.20.12"), "gpc": byRule("10001077"), "tnved": byRule("40–45: 6402999600")}},
		// Группы 6, 7: текстиль — один код на все размеры.
		{"текстиль кеды женские", ruleRow("Текстиль", "Кеды", "Женский", "Нет", women36to41), map[string]Cell{
			"kpved": byRule("15.20.14"), "gpc": byRule("10001076"), "tnved": byRule("36–41: 6404199000")}},
		{"текстиль балетки мужские", ruleRow("Текстиль", "Балетки", "Мужской", "Нет", men40to45), map[string]Cell{
			"kpved": byRule("15.20.14"), "gpc": byRule("10001077"), "tnved": byRule("40–45: 6404199000")}},
		// Детская: большой код известен, только если он не зависит от пола.
		{"детские кожаные 36-39", ruleRow("Кожа", "Ботинки", "Детский", "Да", "36-1, 37-1, 38-1, 39-1"), map[string]Cell{
			"tnved": askRule("36–37: 6403911100; 38–39: ?", "Для размеров 38–39 кода в правиле нет: впишите вместо «?»")}},
		{"детские текстильные 30-39", ruleRow("Текстиль", "Ботинки", "Детский", "Да", "30-1, 31-1, 32-1, 33-1, 34-1, 35-1, 36-1, 37-1, 38-1, 39-1"), map[string]Cell{
			"tnved": byRule("30–39: 6404199000")}},
		// Сдвоенные размеры.
		{"сдвоенные", ruleRow("Искусственная кожа", "Ботинки", "Женский", "Нет", "36-37-2, 38-39-2, 40-41-2"), map[string]Cell{
			"tnved": byRule("36/37: 6402999100; 38/39–40/41: 6402999800")}},
		{"сдвоенный через границу", ruleRow("Искусственная кожа", "Ботинки", "Женский", "Нет", "37-38-2"), map[string]Cell{
			"tnved": askRule("37/38: ?", "")}},
		{"дробный размер", ruleRow("Кожа", "Ботинки", "Женский", "Нет", "37.5-1, 38-1"), map[string]Cell{
			"tnved": askRule("37.5: ?; 38: 6403911800", "")}},
		// Не «размер-количество» — вопрос, а не молчаливый код.
		{"диапазон без количеств", ruleRow("Кожа", "Ботинки", "Женский", "Нет", "36-41"), map[string]Cell{
			"tnved": askRule("36-41: ?", "Размеры «36-41» не разобраны: нужен вид «36-2, 37-2» (размер-количество); впишите коды вместо «?»")}},
		{"сдвоенный без количества", ruleRow("Кожа", "Ботинки", "Женский", "Нет", "37-38"), map[string]Cell{
			"tnved": askRule("37-38: ?", "")}},
		{"дробный через запятую", ruleRow("Кожа", "Ботинки", "Женский", "Нет", "37,5-2, 38-2"), map[string]Cell{
			"tnved": askRule("37: ?; 5-2: ?; 38: 6403911800", "Размеры «37», «5-2» не разобраны: нужен вид «36-2, 37-2» (размер-количество); впишите коды вместо «?»")}},
		{"нулевое количество", ruleRow("Кожа", "Ботинки", "Женский", "Нет", "36-0, 37-1"), map[string]Cell{
			"tnved": askRule("36-0: ?; 37: 6403911100", "")}},
		{"текст", ruleRow("Кожа", "Ботинки", "Женский", "Нет", "36-37 (2,2)"), map[string]Cell{"tnved": askRule("36-37 (2: ?; 2): ?", "")}},
		{"количество как размер без итого", ruleRow("Кожа", "Ботинки", "Женский", "Нет", "38-40, 39-40"), map[string]Cell{
			"tnved": askRule("38-40: ?; 39-40: ?", "")}},
		{"код без количества и непонятный размер без пола", ruleRow("Кожа", "Ботинки", "", "", "38-1, 36-41"), map[string]Cell{
			"tnved": askRule("", "Размеры «36-41» не разобраны: нужен вид «36-2, 37-2» (размер-количество); впишите коды вместо «?»")}},
		// Тире и пробелы приводятся к «-», запятая без пробела — разделитель.
		{"пробелы вокруг дефиса", ruleRow("Кожа", "Ботинки", "Женский", "Нет", "36 - 2, 37 - 2"), map[string]Cell{
			"tnved": byRule("36–37: 6403911100")}},
		{"длинное тире", ruleRow("Кожа", "Ботинки", "Женский", "Нет", "36–2, 38—1"), map[string]Cell{
			"tnved": byRule("36: 6403911100; 38: 6403911800")}},
		{"без пробела после запятой", ruleRow("Кожа", "Ботинки", "Женский", "Нет", "36-2,37-2"), map[string]Cell{
			"tnved": byRule("36–37: 6403911100")}},
		{"сдвоенный с количеством", ruleRow("Кожа", "Ботинки", "Женский", "Нет", "40-41-4"), map[string]Cell{
			"tnved": byRule("40/41: 6403911800")}},
		// Пол не указан: большой код ждёт пола, маленький и текстиль считаются.
		{"без пола большие", ruleRow("Кожа", "Ботинки", "", "", "38-1, 39-1"), map[string]Cell{
			"kpved": byRule("15.20.13"), "tnved": waiting}},
		{"без пола маленькие", ruleRow("Кожа", "Ботинки", "", "", "36-1"), map[string]Cell{"tnved": byRule("36: 6403911100")}},
		{"без пола текстиль", ruleRow("Текстиль", "Кеды", "", "", "38-1"), map[string]Cell{"tnved": byRule("38: 6404199000")}},
		// Сочетания вне правила и пустые входы.
		{"замша челси", ruleRow("Замша", "Челси", "Женский", "Нет", women36to41), map[string]Cell{
			"kpved": askRule("", "В правиле нет сочетания «Замша» + «Челси»: укажите вручную"), "gpc": askRule("", ""), "tnved": askRule("", "")}},
		{"резина ботинки", ruleRow("Резина", "Ботинки", "Женский", "Нет", women36to41), map[string]Cell{
			"kpved": askRule("", ""), "gpc": askRule("", ""), "tnved": askRule("", "")}},
		{"пустой материал", ruleRow("", "Ботинки", "Женский", "Нет", women36to41), map[string]Cell{
			"kpved": waiting, "gpc": waiting, "tnved": waiting}},
		{"пустые размеры", ruleRow("Кожа", "Ботинки", "Женский", "Нет", ""), map[string]Cell{
			"kpved": byRule("15.20.13"), "tnved": waiting}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rows := []Row{tc.row}
			ApplyRules(rows, defaultRules())
			checkRuleCells(t, rows[0], tc.want)
		})
	}
}

// Количество больше размера («36-41», «38-40») — пары, если количества сходятся с итого пар или с парами в коробке
// (в ячейке ряд одной коробки).
func TestApplyRulesSizesConfirmedByTotal(t *testing.T) {
	for _, tc := range []struct{ sizes, perBox, total string }{
		{"36-41", "", "41"}, {"38-40, 39-40", "", "80"}, {"38-40, 39-40", "", "80,00"}, {"36-41", "41", "82"},
	} {
		row := ruleRow("Кожа", "Ботинки", "Женский", "Нет", tc.sizes)
		row.Cells["totalPairs"] = Cell{Value: tc.total, Status: StatusOK}
		row.Cells["pairsPerBox"] = Cell{Value: tc.perBox, Status: StatusOK}
		rows := []Row{row}
		ApplyRules(rows, defaultRules())
		if got := rows[0].Cells["tnved"]; got.Status != StatusOK || got.By != ByRule || strings.Contains(got.Value, "?") {
			t.Errorf("%s при итого %s: %+v", tc.sizes, tc.total, got)
		}
	}
}

func TestApplyRulesProfiles(t *testing.T) {
	for _, tc := range []struct {
		child string
		want  map[string]Cell
	}{
		{"Нет", map[string]Cell{
			"document": byRule("Декларация ЕАЭС № BY/112 11.01. ТР017 122.01 32853, 10.07.2026 – 13.07.2028"),
			"producer": byRule("温州市鹿城区嘉昇电子商务商行|Wenzhou Lucheng District Jiasheng E-commerce Firm")}},
		{"Да", map[string]Cell{
			"document": askRule("", "Документ для детской обуви в правиле не задан: укажите вручную"),
			"producer": byRule("台州凌豪鞋业有限公司|Taizhou Linghao Shoes Co., Ltd.")}},
		{"", map[string]Cell{"document": waiting, "producer": waiting}},
		{"Может быть", map[string]Cell{"document": askRule("", ""), "producer": askRule("", "")}},
	} {
		t.Run(tc.child, func(t *testing.T) {
			rows := []Row{ruleRow("Кожа", "Ботинки", "Женский", tc.child, women36to41)}
			ApplyRules(rows, defaultRules())
			checkRuleCells(t, rows[0], tc.want)
		})
	}
}

func TestRuleDocumentDates(t *testing.T) {
	for _, tc := range []struct {
		document RuleDocument
		want     string
	}{
		{RuleDocument{Kind: "Сертификат", Number: "№ 1"}, "Сертификат № 1"},
		{RuleDocument{Kind: "Сертификат", Number: "№ 1", From: "2026-01-02"}, "Сертификат № 1, с 02.01.2026"},
		{RuleDocument{Kind: "Сертификат", Number: "№ 1", To: "2027-01-02"}, "Сертификат № 1, до 02.01.2027"},
	} {
		rules := defaultRules()
		rules.Adult.Document = tc.document
		rows := []Row{ruleRow("Кожа", "Ботинки", "Женский", "Нет", "")}
		ApplyRules(rows, rules)
		if got := rows[0].Cells["document"]; !reflect.DeepEqual(got, byRule(tc.want)) {
			t.Errorf("%+v: %+v", tc.document, got)
		}
	}
}

// Добавленные документы: в строку правило ставит первый, остальные — в значениях для выбора; пустые выбрасываются.
func TestRulesMoreDocuments(t *testing.T) {
	rules := defaultRules()
	second := RuleProfile{RuleDocument{Kind: "Сертификат", Number: " № 2", To: "2027-01-02"}, RuleProducer{Name: "Завод 2", Address: "Адрес 2", TaxID: "2"}}
	rules.AdultMore, rules.ChildMore = []RuleProfile{{}, second}, []RuleProfile{{Document: RuleDocument{Number: " "}}}
	if err := rules.validate(); err != nil || len(rules.AdultMore) != 1 || len(rules.ChildMore) != 0 {
		t.Fatalf("%v: %+v %+v", err, rules.AdultMore, rules.ChildMore)
	}
	rows, want := []Row{ruleRow("Кожа", "Ботинки", "Женский", "Нет", "")}, []Row{ruleRow("Кожа", "Ботинки", "Женский", "Нет", "")}
	ApplyRules(rows, rules)
	ApplyRules(want, defaultRules())
	if !reflect.DeepEqual(rows, want) {
		t.Errorf("в строке не первый документ: %+v", rows[0].Cells)
	}
	values := rules.values()
	if !reflect.DeepEqual(values.AdultMore, []RuleProfileValues{{Document: "Сертификат № 2, до 02.01.2027", Producer: "Завод 2"}}) || values.ChildMore != nil {
		t.Errorf("значения: %+v %+v", values.AdultMore, values.ChildMore)
	}
	// Реквизиты добавленного производителя нужны «Скопировать для сайта».
	if got := rules.producers(); len(got) != 3 || got[2] != second.Producer {
		t.Errorf("производители: %+v", got)
	}
}

// Ручная правка человека не затирается; пустая ручная правка возвращает авторасчёт; повтор ничего не меняет.
func TestApplyRulesHumanAndIdempotent(t *testing.T) {
	row := ruleRow("Кожа", "Ботинки", "Женский", "Нет", women36to41)
	row.Cells["kpved"] = Cell{Value: "мой код", Status: StatusOK, By: ByHuman}
	row.Cells["gpc"] = Cell{Value: " ", Status: StatusOK, By: ByHuman}
	row.Cells["tnved"] = Cell{Value: "старое", Status: StatusAsk, Note: "старое"}
	row.Cells["circulationMark"] = Cell{Value: "Да", Status: StatusOK, By: ByHuman}
	row.Cells["conformityMark"] = Cell{Value: "", Status: StatusOK, By: ByHuman}
	rows := []Row{row, ruleRow("Кожа", "Сапоги", "Мужской", "Да", men40to45), {SourceRow: 3}}
	ApplyRules(rows, defaultRules())
	checkRuleCells(t, rows[0], map[string]Cell{
		"kpved": {Value: "мой код", Status: StatusOK, By: ByHuman}, "gpc": byRule("10001076"),
		"tnved":           byRule("36–37: 6403911100; 38–41: 6403911800"),
		"circulationMark": {Value: "Да", Status: StatusOK, By: ByHuman}, "conformityMark": byRule("Нет")})
	// Знаки обращения и соответствия — «Нет» в любой строке, даже без материала и вида.
	checkRuleCells(t, rows[2], map[string]Cell{"circulationMark": byRule("Нет"), "conformityMark": byRule("Нет")})
	if rows[2].Cells == nil || !reflect.DeepEqual(rows[2].Cells["kpved"], waiting) {
		t.Errorf("строка без ячеек: %+v", rows[2].Cells)
	}
	before := []map[string]Cell{}
	for _, row := range rows {
		cells := map[string]Cell{}
		for key, cell := range row.Cells {
			cells[key] = cell
		}
		before = append(before, cells)
	}
	ApplyRules(rows, defaultRules())
	for i, row := range rows {
		if !reflect.DeepEqual(row.Cells, before[i]) {
			t.Errorf("строка %d после повтора: %+v, было %+v", i, row.Cells, before[i])
		}
	}
}

// Значения встроенного правила — ровно из списков сайта.
func TestDefaultRulesInOptions(t *testing.T) {
	rules := defaultRules()
	if len(rules.Groups) != 7 {
		t.Fatalf("групп %d", len(rules.Groups))
	}
	for i, group := range rules.Groups {
		for _, upper := range group.Upper {
			if !slices.Contains(Options("upper"), upper) {
				t.Errorf("группа %d: материала «%s» нет в списке сайта", i+1, upper)
			}
		}
		for _, kind := range group.Kinds {
			if !slices.Contains(Options("kind"), kind) {
				t.Errorf("группа %d: вида «%s» нет в списке сайта", i+1, kind)
			}
		}
	}
}

func TestRulesValidate(t *testing.T) {
	for _, tc := range []struct {
		name    string
		change  func(*Rules)
		message string // часть сообщения; "" — правило верное
	}{
		{"встроенное", func(*Rules) {}, ""},
		{"пробелы обрезаются", func(r *Rules) { r.Groups[0].KPVED = " 15.20.13 "; r.Groups[0].Upper[0] = "Кожа " }, ""},
		{"неизвестный материал", func(r *Rules) { r.Groups[1].Upper = []string{"Картон"} }, "Строка 2 правила: материала верха «Картон»"},
		{"неизвестный вид", func(r *Rules) { r.Groups[0].Kinds = append(r.Groups[0].Kinds, "Лапти") }, "вида обуви «Лапти»"},
		{"пустой список", func(r *Rules) { r.Groups[0].Kinds = nil }, "Строка 1 правила"},
		{"дубль пары", func(r *Rules) { r.Groups[6].Kinds = append(r.Groups[6].Kinds, "Кеды") }, "«Текстиль» + «Кеды» уже есть в строке 6"},
		{"плохой ТН ВЭД", func(r *Rules) { r.Groups[2].Women = "64039998" }, "Строка 3 правила: код ТН ВЭД «64039998»"},
		{"нет кодов", func(r *Rules) { r.Groups[0].Small, r.Groups[0].Women, r.Groups[0].Men = "", "", "" }, "Строка 1 правила"},
		{"плохой КП ВЭД", func(r *Rules) { r.Groups[0].KPVED = "15.2.13" }, "«15.2.13»"},
		{"плохой GPC", func(r *Rules) { r.Groups[0].GPC = "1000107" }, "«1000107»"},
		{"вид документа", func(r *Rules) { r.Adult.Document.Kind = "Справка" }, "«Справка»"},
		{"номер без вида", func(r *Rules) { r.Child.Document.Number = "№ 1" }, "детской"},
		{"плохая дата", func(r *Rules) { r.Adult.Document.To = "13.07.2028" }, "«13.07.2028»"},
		{"длинный адрес", func(r *Rules) { r.Child.Producer.Address = strings.Repeat("а", 501) }, "500"},
		{"добавленный документ", func(r *Rules) { r.AdultMore = []RuleProfile{{}, r.Adult} }, ""},
		{"добавленный: номер без вида", func(r *Rules) { r.ChildMore = []RuleProfile{{}, {Document: RuleDocument{Number: "№ 1"}}} }, "Документ 3 для детской обуви"},
		{"много документов", func(r *Rules) { r.AdultMore = make([]RuleProfile, 21) }, "взрослой обуви больше 21"},
		{"много групп", func(r *Rules) { r.Groups = slices.Repeat(r.Groups[:1], 101) }, "100"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rules := defaultRules()
			tc.change(&rules)
			err := rules.validate()
			var validation *service.ValidationError
			switch {
			case tc.message == "" && err != nil:
				t.Errorf("ошибка %v", err)
			case tc.message != "" && (!errors.As(err, &validation) || validation.Field != "rules" || !strings.Contains(validation.Message, tc.message)):
				t.Errorf("ошибка %v, ожидалась с «%s»", err, tc.message)
			}
		})
	}
	rules := defaultRules()
	rules.Groups[0].KPVED, rules.Groups[0].Upper[0] = " 15.20.13 ", " Кожа"
	if err := rules.validate(); err != nil || rules.Groups[0].KPVED != "15.20.13" || rules.Groups[0].Upper[0] != "Кожа" {
		t.Errorf("пробелы не обрезаны: %v %+v", err, rules.Groups[0])
	}
}

// MarkMarkingRulesApplied — как условный UPDATE репозитория: отметка правила только на том же листе.
func (r *kindFiles) MarkMarkingRulesApplied(_ context.Context, id int64, sheet string) error {
	if id != r.file.ID {
		return repository.ErrNotFound
	}
	if sheet != r.file.Sheet {
		return repository.ErrMarkingSheetChanged
	}
	now := time.Now()
	r.file.RulesAppliedAt = &now
	return nil
}

// sheetRaceFiles — лист файла меняют между чтением файла и отметкой правила.
type sheetRaceFiles struct{ *kindFiles }

func (r sheetRaceFiles) MarkMarkingRulesApplied(ctx context.Context, id int64, sheet string) error {
	r.file.Sheet = "Второй"
	return r.kindFiles.MarkMarkingRulesApplied(ctx, id, sheet)
}

// afterMarkFiles — после отметки правила, до записи таблицы сервисом, файл меняют (change): правка из другой вкладки.
type afterMarkFiles struct {
	*kindFiles
	change func(*repository.MarkingFile)
}

func (r afterMarkFiles) MarkMarkingRulesApplied(ctx context.Context, id int64, sheet string) error {
	if err := r.kindFiles.MarkMarkingRulesApplied(ctx, id, sheet); err != nil {
		return err
	}
	r.change(&r.file)
	return nil
}

// buttonRows — две строки заказа с наименованиями names: кожаные женские ботинки 36-1, 38-1 с ручным КП ВЭД (правило
// считает их без вопросов) и кожаные валенки (сочетания в правиле нет — три вопроса правила).
func buttonRows(names ...string) []Row {
	kpved := Cell{Value: "мой код", Status: StatusOK, By: ByHuman}
	boots := shoeRow(2, map[string]Cell{"upper": okCell("Кожа", "Кожа"), "kind": okCell("Ботинки", "Ботинки"),
		"sizes": okCell("", "36-1, 38-1"), "totalPairs": okCell("2", "2"), "kpved": kpved, "name": {Value: names[0], Status: StatusOK}})
	valenki := shoeRow(3, map[string]Cell{"upper": okCell("Кожа", "Кожа"), "kind": okCell("Валенки", "Валенки"),
		"usage": okCell("", "Зимняя обувь"), "name": {Value: names[1], Status: StatusOK}})
	return []Row{boots, valenki}
}

// «Заполнить по правилу» на уровне сервиса. До отметки: столбцы правила пустые ok без подписи и вопросов, ручная правка
// человека остаётся, знаки — «Нет», вопросов правила нет в счётчике ask. Пустое наименование хоть в одной строке —
// ошибка поля name с числом пустых строк (пробелы — пусто), отметки нет и ничего не записано. Наименования заполнены —
// отметка, правило посчитано и сохранено со счётчиками; повтор — не ошибка и без записи; после отметки сохранение
// пересчитывает правило.
func TestApplyFileRules(t *testing.T) {
	ctx := context.Background()
	svc, files := kindService(t, buttonRows("", ""), nil, sonnet(nil), &fakeModel{name: "second"})
	human := Cell{Value: "мой код", Status: StatusOK, By: ByHuman}
	empty := Cell{Status: StatusOK}
	no := Cell{Value: "Нет", Status: StatusOK, By: ByRule}

	view, err := svc.File(ctx, 1)
	if err != nil {
		t.Fatal(err)
	}
	if view.RulesApplied || len(view.Rows) != 2 {
		t.Fatalf("rulesApplied %v, строк %d", view.RulesApplied, len(view.Rows))
	}
	before := map[int]map[string]Cell{
		2: {"document": empty, "producer": empty, "kpved": human, "tnved": empty, "gpc": empty, "circulationMark": no, "conformityMark": no},
		3: {"document": empty, "producer": empty, "kpved": empty, "tnved": empty, "gpc": empty, "circulationMark": no, "conformityMark": no},
	}
	for _, row := range view.Rows {
		for key, want := range before[row.SourceRow] {
			if got := row.Cells[key]; got.Value != want.Value || got.Status != want.Status || got.By != want.By || got.Note != "" || got.Options != nil {
				t.Errorf("до отметки, строка %d, %s: %+v, ожидалось %+v", row.SourceRow, key, got, want)
			}
		}
	}
	if _, _, err := svc.SaveFile(ctx, 1, "Sheet1", buttonRows("", ""), nil, false); err != nil {
		t.Fatal(err)
	}
	if files.file.AskCount != 0 || files.file.ReadyCount != 2 || files.file.RulesAppliedAt != nil {
		t.Errorf("до отметки: ask %d, ready %d, отметка %v", files.file.AskCount, files.file.ReadyCount, files.file.RulesAppliedAt)
	}

	saves := files.saves
	for _, tc := range []struct {
		names []string
		want  string
	}{
		{[]string{"", ""}, "Впишите наименование: пустых строк — 2"},
		{[]string{"Ботинки", "  "}, "Впишите наименование: пустых строк — 1"},
	} {
		if _, _, err := svc.SaveFile(ctx, 1, "Sheet1", buttonRows(tc.names...), nil, false); err != nil {
			t.Fatal(err)
		}
		saves++
		_, err := svc.ApplyFileRules(ctx, 1)
		var validation *service.ValidationError
		if !errors.As(err, &validation) || validation.Field != "name" || validation.Message != tc.want {
			t.Errorf("наименования %q: ошибка %v, ожидалось %q", tc.names, err, tc.want)
		}
		if files.file.RulesAppliedAt != nil || files.saves != saves {
			t.Errorf("наименования %q: отметка %v, сохранений %d", tc.names, files.file.RulesAppliedAt, files.saves)
		}
	}

	if _, _, err := svc.SaveFile(ctx, 1, "Sheet1", buttonRows("Ботинки", "Валенки"), nil, false); err != nil {
		t.Fatal(err)
	}
	saves++
	view, err = svc.ApplyFileRules(ctx, 1)
	if err != nil {
		t.Fatal(err)
	}
	if !view.RulesApplied || files.file.RulesAppliedAt == nil || files.saves != saves+1 {
		t.Fatalf("после отметки: rulesApplied %v, отметка %v, сохранений %d", view.RulesApplied, files.file.RulesAppliedAt, files.saves)
	}
	// Валенки: КП ВЭД, ТН ВЭД и GPC — вопросы правила, теперь в счётчике.
	if files.file.AskCount != 3 || files.file.ReadyCount != 1 {
		t.Errorf("после отметки: ask %d, ready %d", files.file.AskCount, files.file.ReadyCount)
	}
	stored, err := fileRows(files.file)
	if err != nil {
		t.Fatal(err)
	}
	note := "В правиле нет сочетания «Кожа» + «Валенки»: укажите вручную"
	for where, rows := range map[string][]Row{"ответ": view.Rows, "в базе": stored} {
		checkRuleCells(t, rows[0], map[string]Cell{"kpved": human, "tnved": byRule("36: 6403911100; 38: 6403911800"), "gpc": byRule("10001076")})
		checkRuleCells(t, rows[1], map[string]Cell{"kpved": askRule("", note), "tnved": askRule("", note), "gpc": askRule("", note)})
		if rows[0].Cells["document"].By != ByRule || rows[0].Cells["document"].Value == "" {
			t.Errorf("%s: документ %+v", where, rows[0].Cells["document"])
		}
	}

	saves = files.saves
	if view, err := svc.ApplyFileRules(ctx, 1); err != nil || !view.RulesApplied || files.saves != saves {
		t.Errorf("повтор: %v, сохранений %d", err, files.saves-saves)
	}

	// После отметки сохранение пересчитывает правило: другой размерный ряд — другой ТН ВЭД.
	rows := buttonRows("Ботинки", "Валенки")
	rows[0].Cells["sizes"] = okCell("", "36-2")
	saved, _, err := svc.SaveFile(ctx, 1, "Sheet1", rows, nil, false)
	if err != nil {
		t.Fatal(err)
	}
	checkRuleCells(t, saved[0], map[string]Cell{"tnved": byRule("36: 6403911100"), "kpved": human})
}

// Лист сменили между чтением файла и отметкой — ConflictError, отметки нет, таблица не записана.
func TestApplyFileRulesSheetChanged(t *testing.T) {
	_, files := kindService(t, buttonRows("Ботинки", "Валенки"), nil, sonnet(nil), &fakeModel{name: "second"})
	svc := NewService(&memoryRepository{}, sheetRaceFiles{files}, nil, slotSource(sonnet(nil), &fakeModel{name: "second"}, nil))
	_, err := svc.ApplyFileRules(context.Background(), 1)
	var conflict *ConflictError
	if !errors.As(err, &conflict) || files.file.RulesAppliedAt != nil || files.saves != 0 {
		t.Errorf("ошибка %v, отметка %v, сохранений %d", err, files.file.RulesAppliedAt, files.saves)
	}
}

// Правка, сохранённая между чтением файла и записью таблицы, не теряется: сохраняется перечитанная таблица с правилом.
// Лист сменили после отметки — ConflictError, таблица не записана.
func TestApplyFileRulesKeepsEdits(t *testing.T) {
	t.Run("правка", func(t *testing.T) {
		_, files := kindService(t, buttonRows("Ботинки", "Валенки"), nil, sonnet(nil), &fakeModel{name: "second"})
		edited := buttonRows("Ботинки", "Сапоги")
		edited[0].Cells["sizes"] = okCell("", "36-2")
		race := afterMarkFiles{files, func(file *repository.MarkingFile) { file.TableRows, _ = json.Marshal(edited) }}
		svc := NewService(&memoryRepository{}, race, nil, slotSource(sonnet(nil), &fakeModel{name: "second"}, nil))
		view, err := svc.ApplyFileRules(context.Background(), 1)
		if err != nil {
			t.Fatal(err)
		}
		stored, err := fileRows(files.file)
		if err != nil {
			t.Fatal(err)
		}
		for where, rows := range map[string][]Row{"ответ": view.Rows, "в базе": stored} {
			if got := rows[1].Cells["name"].Value; got != "Сапоги" {
				t.Errorf("%s: наименование %q, правка затёрта", where, got)
			}
			checkRuleCells(t, rows[0], map[string]Cell{"tnved": byRule("36: 6403911100")})
		}
		if files.saves != 1 || files.file.RulesAppliedAt == nil {
			t.Errorf("сохранений %d, отметка %v", files.saves, files.file.RulesAppliedAt)
		}
	})

	t.Run("сменили лист", func(t *testing.T) {
		_, files := kindService(t, buttonRows("Ботинки", "Валенки"), nil, sonnet(nil), &fakeModel{name: "second"})
		race := afterMarkFiles{files, func(file *repository.MarkingFile) { file.Sheet = "Второй" }}
		svc := NewService(&memoryRepository{}, race, nil, slotSource(sonnet(nil), &fakeModel{name: "second"}, nil))
		_, err := svc.ApplyFileRules(context.Background(), 1)
		var conflict *ConflictError
		if !errors.As(err, &conflict) || files.saves != 0 {
			t.Errorf("ошибка %v, сохранений %d", err, files.saves)
		}
	})
}

// Документ правила по тексту ячейки: первый и добавленные, взрослой и детской обуви; пустой текст (документ не задан)
// и вписанный вручную — nil.
func TestRulesDocumentByText(t *testing.T) {
	adult := RuleDocument{Kind: "Декларация", Number: "№ 1", From: "2026-01-02", To: "2027-01-02"}
	adultMore := RuleDocument{Kind: "Сертификат", Number: "№ 2", To: "2027-01-02"}
	childMore := RuleDocument{Kind: "Сертификат", Number: "№ 3"}
	rules := Rules{Adult: RuleProfile{Document: adult}, AdultMore: []RuleProfile{{Document: adultMore}}, ChildMore: []RuleProfile{{Document: childMore}}}
	for text, want := range map[string]*RuleDocument{
		"Декларация № 1, 02.01.2026 – 02.01.2027": &adult,
		"Сертификат № 2, до 02.01.2027":           &adultMore,
		"Сертификат № 3":                          &childMore,
		"":                                        nil,
		"Декларация № 1":                          nil,
		"Сертификат вручную":                      nil,
	} {
		if got := rules.documentByText(text); !reflect.DeepEqual(got, want) {
			t.Errorf("%q: %+v, ждали %+v", text, got, want)
		}
	}
}
