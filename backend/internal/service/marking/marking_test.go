package marking

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

func parseFile(t *testing.T, name, sheet string) *Result {
	t.Helper()
	file, err := os.Open(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		t.Fatal(err)
	}
	result, err := Parse(file, info.Size(), name, sheet)
	if err != nil {
		t.Fatalf("Parse(%s, %q): %v", name, sheet, err)
	}
	return result
}

func findRow(t *testing.T, result *Result, article string) Row {
	t.Helper()
	for _, row := range result.Rows {
		if row.Cells["article"].Value == article {
			return row
		}
	}
	t.Fatalf("строка %s не найдена на листе %q", article, result.Sheet)
	return Row{}
}

// want — значение|статус, для ask с вариантами — значение|ask|вариант1;вариант2.
func TestParseExamples(t *testing.T) {
	volkova := map[string]string{
		"kind": "Туфли|ok", "gender": "Женский|fixed", "child": "Нет|fixed", "brand": "BONAVI|ok", "color": "Серый|fixed",
		"upper": "|ask|Кожа;Натуральная кожа", "sole": "Полиуретан|fixed", "sizes": "36-2, 37-4, 38-4, 39-4, 40-2|fixed",
		"boxes": "2|ok", "pairsPerBox": "8|ok", "totalPairs": "16|ok",
	}
	provokatorSizes := map[string]string{"sizes": "39-2, 40-2, 41-4, 42-4, 43-2, 44-2|ok", "totalPairs": "16|ok"}
	brunoSheets := []string{"TDSheet", "TDSheet · L999", "TDSheet · LS7721"}
	cases := []struct {
		file, sheet, wantSheet, article string
		want                            map[string]string
		sheets                          []string // nil — список листов не проверяется
	}{
		{"volkova.xlsx", "", "Обработка", "12F2-2-1105", volkova, nil},
		{"volkova.xlsx", "1", "1", "12F2-2-1105", volkova, nil},
		{"provokator.xls", "", "Обработка", "181-20U", map[string]string{
			"kind": "|ask|Полуботинки;Лоферы", "gender": "Мужской|fixed", "child": "Нет|fixed", "brand": "PROVOKATOR|ok",
			"upper": "|ask|Кожа;Натуральная кожа", "lining": "Искусственная кожа|fixed", "sole": "Термопластичный эластомер|fixed",
			"color": "Черный|ok", "sizes": "39-2, 40-2, 41-4, 42-4, 43-2, 44-2|ok", "totalPairs": "16|ok",
		}, nil},
		{"provokator.xls", "样板文件", "样板文件", "181-20U", provokatorSizes, nil},
		{"specification.xlsx", "", "Лист_1", "AA084-021", map[string]string{
			"kind": "Кроссовки|fixed", "usage": "Летняя обувь|fixed", "gender": "Женский|fixed", "brand": "BADEN|ok",
			"upper": "Текстиль|ok", "lining": "Без подкладки|fixed", "sole": "Поливинилхлорид|fixed", "color": "Серый|fixed",
			"heel": "4,5|ok", "sizes": "36-2, 37-4, 38-4, 39-4, 40-4, 41-2|fixed", "boxes": "2|ok", "pairsPerBox": "10|ok",
			"totalPairs": "20|ok",
		}, nil},
		{"sales-zh.xlsx", "", "Обработка", "A09-21-6188-2", map[string]string{
			"color": "Серый|fixed", "upper": "|ask|Комбинированный;Микрофибра", "lining": "|pending", "sole": "Резина|fixed",
			"sizes": "36-1, 37-2, 38-3, 39-2, 40-2|ok", "totalPairs": "10|ok", "pairsPerBox": "10|fixed",
			"brand": "|ask", "kind": "|ask", "gender": "|ask", "child": "|ask", "usage": "|ask",
		}, nil},
		// Урезанные копии реальных файлов (лист TDSheet, шапка и несколько строк, без картинок и данных покупателя).
		// TOFA: «Размеры» 36-41 + «Размерная сетка» 112211 на коробку, «Пар в коробе» 8.00, «Количество» — итого.
		{"tofa.xlsx", "", "TDSheet", "604739-8", map[string]string{
			"brand": "TOFA|ok", "kind": "Туфли|ok", "gender": "Женский|fixed", "usage": "Весенне-осенняя обувь|fixed",
			"upper": "Натуральная кожа|fixed", "lining": "Текстиль|fixed", "sole": "Полиуретан|fixed",
			"sizes": "36-2, 37-2, 38-4, 39-4, 40-2, 41-2|fixed", "boxes": "2|fixed", "pairsPerBox": "8|ok", "totalPairs": "16|ok",
		}, []string{"TDSheet"}},
		{"tofa.xlsx", "", "TDSheet", "612943-5", map[string]string{
			"sizes": "36-3, 37-3, 38-6, 39-6, 40-3, 41-3, 42-3, 43-3|fixed", "boxes": "3|fixed", "pairsPerBox": "10|ok",
			"totalPairs": "30|ok", "sole": "Поливинилхлорид|fixed",
		}, nil},
		// MADELLA: размеры на три строки ниже шапки, «Кол-во пар в месте / мест / всего».
		{"madella.xlsx", "", "TDSheet", "UBU-71205-1B-RU", map[string]string{
			"brand": "MADELLA|ok", "kind": "Кеды|ok", "gender": "Женский|fixed", "lining": "Без подкладки|ok",
			"sizes": "36-2, 37-4, 38-4, 39-2, 40-2, 41-2|fixed", "boxes": "2|ok", "pairsPerBox": "8|ok", "totalPairs": "16|ok",
		}, nil},
		{"madella.xlsx", "", "TDSheet", "UZG-71266-1B-RP", map[string]string{
			"sizes": "36-3, 37-6, 38-6, 39-3, 40-3, 41-3|fixed", "boxes": "3|ok", "pairsPerBox": "8|ok", "totalPairs": "24|ok",
			"lining": "Искусственная кожа|fixed",
		}, nil},
		// GIOVANNI BRUNO: двухстрочная шапка, клиенты L999 и LS7721, марка в «Код товара», вторая Lining — подошва.
		{"bruno.xlsx", "", "TDSheet", "G72601-3-1118", map[string]string{
			"brand": "GIOVANNI BRUNO|ok", "color": "Черный|fixed", "sole": "Резина|fixed", "pairsPerBox": "12|ok",
			"boxes": "2|ask", "totalPairs": "24|ask", "sizes": "39-4, 40-4, 41-4, 42-4, 43-4, 44-2, 45-2|fixed",
		}, brunoSheets},
		{"bruno.xlsx", "TDSheet · L999", "TDSheet · L999", "G72601-3-1118", map[string]string{
			"sizes": "39-4, 40-4, 41-4, 42-4, 43-4, 44-2, 45-2|fixed", "boxes": "2|ok", "pairsPerBox": "12|ok", "totalPairs": "24|ok",
		}, brunoSheets},
		{"bruno.xlsx", "TDSheet · LS7721", "TDSheet · LS7721", "G72601-3-1118", map[string]string{
			"sizes": "39-2, 40-2, 41-2, 42-2, 43-2, 44-1, 45-1|ok", "boxes": "1|ok", "pairsPerBox": "12|ok", "totalPairs": "12|ok",
		}, brunoSheets},
		{"bruno.xlsx", "TDSheet · L999", "TDSheet · L999", "H7105-252-1118", map[string]string{"sole": "Полимер|fixed"}, nil},
		// BONAVI из 1С: «Ростовка» «36-40 (12221)» на коробку, «Количество» «24.00».
		{"bonavi.xlsx", "", "TDSheet", "16-TZE19-10-301A", map[string]string{
			"color": "Черный|ok", "gender": "Женский|fixed", "child": "Нет|fixed", "upper": "|ask|Кожа;Натуральная кожа",
			"lining": "Микрофибра|fixed", "sole": "Резина|fixed",
			"sizes": "36-3, 37-6, 38-6, 39-6, 40-3|fixed", "boxes": "3|fixed", "pairsPerBox": "8|fixed", "totalPairs": "24|ok",
		}, []string{"TDSheet"}},
		{"bonavi.xlsx", "", "TDSheet", "16-KZY10-24-309", map[string]string{
			"sizes": "36-4, 37-4, 38-8, 39-8, 40-4, 41-4|fixed", "boxes": "4|fixed", "pairsPerBox": "8|fixed", "totalPairs": "32|ok",
		}, nil},
		// Два размера «34-35 (33)» и итого 12: на коробку ли размеры — не ясно, вопрос.
		{"bonavi.xlsx", "", "TDSheet", "22V24-3-301BXS", map[string]string{
			"sizes": "34-6, 35-6|ask", "boxes": "2|ask", "pairsPerBox": "6|ask", "totalPairs": "12|ok",
		}, nil},
	}
	for _, tc := range cases {
		t.Run(tc.file+"/"+tc.sheet+"/"+tc.article, func(t *testing.T) {
			result := parseFile(t, tc.file, tc.sheet)
			if result.Sheet != tc.wantSheet {
				t.Fatalf("лист %q, ожидался %q", result.Sheet, tc.wantSheet)
			}
			if tc.sheets != nil && !slices.Equal(result.Sheets, tc.sheets) {
				t.Errorf("листы %v, ожидались %v", result.Sheets, tc.sheets)
			}
			for _, row := range result.Rows {
				if len(row.Cells) != len(fieldOrder) {
					t.Fatalf("строка %d: %d ячеек", row.SourceRow, len(row.Cells))
				}
				if article := row.Cells["article"].Value; article == "款号" || article == "" {
					t.Fatalf("строка %d не данные: артикул %q", row.SourceRow, article)
				}
			}
			row := findRow(t, result, tc.article)
			for field, want := range tc.want {
				parts := strings.Split(want, "|")
				cell := row.Cells[field]
				if cell.Value != parts[0] || cell.Status != parts[1] {
					t.Errorf("%s: %q/%s, ожидалось %q/%s (%+v)", field, cell.Value, cell.Status, parts[0], parts[1], cell)
				}
				if len(parts) > 2 && !slices.Equal(cell.Options, strings.Split(parts[2], ";")) {
					t.Errorf("%s: варианты %v, ожидались %s", field, cell.Options, parts[2])
				}
			}
		})
	}
}

// Apply меняет только pending: решённое словарём, человеком или уже спрошенное с тем же источником
// не трогается.
func TestApplyOnlyPending(t *testing.T) {
	before := []Cell{
		{Source: "Экокожа", Status: StatusPending},
		{Source: " ЭКОКОЖА ", Value: "Кожа", Status: StatusFixed},
		{Source: "Экокожа", Value: "Кожа", Status: StatusFixed, By: ByHuman},
		{Source: "экокожа", Value: "Искусственная кожа", Status: StatusOK},
		{Source: "Экокожа", Status: StatusAsk, Options: []string{"Кожа"}, Note: "в файле не указано, какая кожа"},
		{Source: "Экокожа", Value: "Текстиль", Status: StatusAI, By: "first"},
		{Source: "Сетка", Status: StatusPending},
	}
	result := &Result{}
	for i, cell := range before {
		result.Rows = append(result.Rows, Row{SourceRow: i + 2, Cells: map[string]Cell{"lining": cell}})
	}
	result.Apply("lining", "экокожа", Cell{Value: "Синтетическая кожа", Status: StatusAI, By: "test"})
	want := slices.Clone(before)
	want[0] = Cell{Source: "Экокожа", Value: "Синтетическая кожа", Status: StatusAI, By: "test"}
	for i, row := range result.Rows {
		got := row.Cells["lining"]
		if got.Source != want[i].Source || got.Value != want[i].Value || got.Status != want[i].Status || got.By != want[i].By ||
			got.Note != want[i].Note || !slices.Equal(got.Options, want[i].Options) {
			t.Errorf("строка %d: %+v, ожидалось %+v", i, got, want[i])
		}
	}
}

func TestPendingApplyAsk(t *testing.T) {
	result := parseFile(t, "provokator.xls", "")
	pending := result.Pending()
	index := slices.IndexFunc(pending, func(p Pending) bool { return p.Field == "usage" && p.Source == "Полуботинки(кеды)" })
	if index < 0 {
		t.Fatalf("нет pending для назначения «Полуботинки(кеды)»: %+v", pending)
	}
	if pending[index].Context["name"] != "Полуботинки(кеды)" {
		t.Errorf("контекст: %+v", pending[index].Context)
	}
	result.Apply("usage", "полуботинки(кеды)", Cell{Value: "Повседневная обувь", Status: StatusAI, By: "test"})
	if cell := findRow(t, result, "181-490U").Cells["usage"]; cell.Value != "Повседневная обувь" || cell.Source != "Полуботинки(кеды)" {
		t.Errorf("после Apply назначение %+v", cell)
	}
	usage := findRow(t, result, "181-20U").Cells["usage"]
	result.AskPending("ИИ выключен")
	if cell := findRow(t, result, "181-20U").Cells["usage"]; usage.Status != StatusPending || cell.Status != StatusAsk || cell.Note != "ИИ выключен" {
		t.Errorf("после AskPending назначение %+v", cell)
	}
	if len(result.Pending()) != 0 {
		t.Errorf("остались pending: %+v", result.Pending())
	}
}

// Проверено программой: только после проверки; строка с вопросом или в замечании — нет; строка изменилась после
// проверки (или её нет в отпечатках) — нет; отпечатков нет (проверка до них) — по вопросам и замечаниям. В отпечаток
// входят только значения: статус, подсказка, пустая ячейка вместо отсутствующей его не меняют.
func TestCheckedCount(t *testing.T) {
	row := func(sourceRow int, color, status string) Row {
		return Row{SourceRow: sourceRow, Cells: map[string]Cell{"brand": {Value: "BONAVI", Status: StatusOK}, "color": {Value: color, Status: status}}}
	}
	rows := []Row{row(2, "Чёрный", StatusOK), row(3, "Белый", StatusOK), row(4, "", StatusAsk), row(5, "Синий", StatusOK)}
	prints := rowPrints(rows, nil)
	remarks := []Remark{{Rows: []int{3}, Field: "color"}}
	if got := checkedCount(rows, false, prints, nil, false); got != 0 {
		t.Errorf("без проверки: %d", got)
	}
	if got := checkedCount(rows, true, prints, remarks, false); got != 2 {
		t.Errorf("после проверки: %d", got)
	}
	edited := []Row{row(2, "Красный", StatusOK), row(3, "Белый", StatusOK), row(4, "", StatusAsk), row(5, "Синий", StatusFixed), row(6, "Синий", StatusOK)}
	edited[3].Cells["color"] = Cell{Value: "Синий", Status: StatusFixed, Note: "подсказка", By: ByHuman}
	edited[3].Cells["heel"] = Cell{Status: StatusOK}
	if got := checkedCount(edited, true, prints, remarks, false); got != 1 {
		t.Errorf("строка 2 изменена, строки 6 нет в отпечатках: %d", got)
	}
	if got := checkedCount(edited, true, nil, remarks, false); got != 3 {
		t.Errorf("проверка до отпечатков: %d", got)
	}
	if rowPrint(row(2, "Чёрный", StatusOK)) == rowPrint(row(2, "Чёрны", StatusOK)) {
		t.Error("разные значения — один отпечаток")
	}
}

// Отпечаток строки: ячейки правила (ByRule) не входят, ручная правка такой ячейки — входит; пустая ячейка = нет
// ячейки; статус, подсказка, варианты не входят. Проверенная строка остаётся проверенной, если отпечаток тот же.
func TestRowPrintRuleCells(t *testing.T) {
	base := func() Row {
		return Row{SourceRow: 2, Cells: map[string]Cell{
			"brand":    {Value: "BONAVI", Status: StatusOK},
			"tnved":    {Value: "36: 6403911100", Status: StatusOK, By: ByRule},
			"document": {Value: "Декларация № 1", Status: StatusOK, By: ByRule},
		}}
	}
	checked := base()
	prints := rowPrints([]Row{checked}, nil)
	for _, tc := range []struct {
		name string
		edit func(cells map[string]Cell)
		same bool
	}{
		{"правило дало другой ТН ВЭД", func(c map[string]Cell) { c["tnved"] = Cell{Value: "36: 6403911800", Status: StatusOK, By: ByRule} }, true},
		{"правило дало другой документ", func(c map[string]Cell) {
			c["document"] = Cell{Value: "Сертификат № 2", Status: StatusOK, By: ByRule}
		}, true},
		{"ячейка правила опустела", func(c map[string]Cell) { c["tnved"] = Cell{Status: StatusOK} }, true},
		{"человек вписал свой ТН ВЭД", func(c map[string]Cell) { c["tnved"] = Cell{Value: "36: 6403911800", Status: StatusOK, By: ByHuman} }, false},
		{"человек вписал то же значение", func(c map[string]Cell) { c["tnved"] = Cell{Value: "36: 6403911100", Status: StatusOK, By: ByHuman} }, false},
		{"пустая ячейка вместо отсутствующей", func(c map[string]Cell) { c["color"] = Cell{Status: StatusOK} }, true},
		{"статус, подсказка, варианты", func(c map[string]Cell) {
			c["brand"] = Cell{Value: "BONAVI", Status: StatusFixed, Note: "подсказка", Source: "bonavi", Options: []string{"BONAVI", "Bonavi"}}
		}, true},
		{"значение поля сайта", func(c map[string]Cell) { c["brand"] = Cell{Value: "BONAV", Status: StatusOK} }, false},
	} {
		row := base()
		tc.edit(row.Cells)
		if got := rowPrint(row) == rowPrint(checked); got != tc.same {
			t.Errorf("%s: отпечаток тот же — %v, ожидалось %v", tc.name, got, tc.same)
		}
		want := 0
		if tc.same {
			want = 1
		}
		if got := checkedCount([]Row{row}, true, prints, nil, false); got != want {
			t.Errorf("%s: проверено %d, ожидалось %d", tc.name, got, want)
		}
	}
	// Порядок ключей map: те же ячейки, вставленные в другом порядке, — один отпечаток (много раз — map обходится
	// случайно).
	keys := []string{"brand", "color", "sizes", "article", "upper", "kind"}
	want := ""
	for i := range 20 {
		row := Row{SourceRow: 2, Cells: map[string]Cell{}}
		for j := range keys {
			key := keys[(i+j)%len(keys)]
			row.Cells[key] = Cell{Value: key + "-значение", Status: StatusOK}
		}
		if got := rowPrint(row); want == "" {
			want = got
		} else if got != want {
			t.Fatalf("порядок %d: %s, ожидалось %s", i, got, want)
		}
	}
	// Поле и значение разделены: «ab»+«c» и «a»+«bc» — разные отпечатки.
	if rowPrint(Row{Cells: map[string]Cell{"ab": {Value: "c"}}}) == rowPrint(Row{Cells: map[string]Cell{"a": {Value: "bc"}}}) {
		t.Error("склейка поля и значения")
	}
}

// Границы счётчика проверенных строк.
func TestCheckedCountBounds(t *testing.T) {
	row := func(sourceRow int, status string) Row {
		return Row{SourceRow: sourceRow, Cells: map[string]Cell{"brand": {Value: "BONAVI", Status: StatusOK}, "color": {Value: "Чёрный", Status: status}}}
	}
	rows := []Row{row(2, StatusOK), row(3, StatusAsk), row(4, StatusFixed), row(5, StatusAI), row(6, StatusOK)}
	all := rowPrints(rows, nil)
	partial := rowPrints(rows[:2], nil)
	for _, tc := range []struct {
		name    string
		checked bool
		prints  map[string]string
		remarks []Remark
		want    int
	}{
		{"не проверяли", false, all, nil, 0},
		{"не проверяли, старый заказ", false, nil, nil, 0},
		{"старый заказ без отпечатков: без вопросов и замечаний", true, nil, []Remark{{Rows: []int{4}}}, 3},
		{"пустые отпечатки — ни одна строка не проверена", true, map[string]string{}, nil, 0},
		{"строк нет в отпечатках", true, partial, nil, 1},
		{"замечание к нескольким строкам", true, all, []Remark{{Rows: []int{2, 5, 6}}}, 1},
		{"замечание к строке с вопросом и к несуществующей", true, all, []Remark{{Rows: []int{3, 99}}}, 4},
		{"несколько замечаний", true, all, []Remark{{Rows: []int{2}}, {Rows: []int{4}}, {Rows: []int{2}}}, 2},
		{"замечание без строк", true, all, []Remark{{Field: "color"}}, 4},
	} {
		if got := checkedCount(rows, tc.checked, tc.prints, tc.remarks, false); got != tc.want {
			t.Errorf("%s: %d, ожидалось %d", tc.name, got, tc.want)
		}
	}
	if got := checkedCount(nil, true, nil, nil, false); got != 0 {
		t.Errorf("пустая таблица: %d", got)
	}
}

// Для клиента (без полей правила и «Наименования»): вопрос и замечание в столбце правила или в «Наименовании» строку
// не держат, в поле сайта — держат.
func TestCheckedCountWithoutRuleFields(t *testing.T) {
	rows := []Row{
		{SourceRow: 2, Cells: map[string]Cell{"brand": {Value: "BONAVI", Status: StatusOK}, "tnved": {Status: StatusAsk}}},
		{SourceRow: 3, Cells: map[string]Cell{"brand": {Value: "BONAVI", Status: StatusOK}, "color": {Status: StatusAsk}}},
		{SourceRow: 4, Cells: map[string]Cell{"brand": {Value: "BONAVI", Status: StatusOK}}},
		{SourceRow: 5, Cells: map[string]Cell{"brand": {Value: "BONAVI", Status: StatusOK}}},
		{SourceRow: 6, Cells: map[string]Cell{"brand": {Value: "BONAVI", Status: StatusOK}, "name": {Status: StatusAsk}}},
		{SourceRow: 7, Cells: map[string]Cell{"brand": {Value: "BONAVI", Status: StatusOK}}},
	}
	prints := rowPrints(rows, nil)
	remarks := []Remark{{Rows: []int{4}, Field: "kpved"}, {Rows: []int{5}, Field: "color"}, {Rows: []int{7}, Field: "name"}}
	if got := checkedCount(rows, true, prints, remarks, false); got != 0 {
		t.Errorf("со столбцами правила: %d", got)
	}
	if got := checkedCount(rows, true, prints, remarks, true); got != 4 {
		t.Errorf("без столбцов правила: %d", got)
	}
	if rowAsks(rows[4], false) != 1 || rowAsks(rows[4], true) != 0 {
		t.Errorf("вопрос в «Наименовании»: %d / %d", rowAsks(rows[4], false), rowAsks(rows[4], true))
	}
}

// «Наименование» не входит ни в rowPrint, ни в sitePrint: вписанное (или изменённое) импортером не делает проверку
// устаревшей и не снимает «проверено» со строки; правка другого поля сайта — снимает.
func TestPrintsIgnoreName(t *testing.T) {
	rows := func() []Row {
		return []Row{{SourceRow: 2, Cells: map[string]Cell{"brand": {Value: "BONAVI", Status: StatusOK},
			"color": {Value: "Черный", Status: StatusOK}, "name": {Status: StatusOK}}}}
	}
	checked := rows()
	prints := rowPrints(checked, nil)
	for _, tc := range []struct {
		name string
		edit func(cells map[string]Cell)
		same bool
	}{
		{"импортер вписал наименование", func(c map[string]Cell) {
			c["name"] = Cell{Value: "Ботинки женские", Status: StatusFixed, By: ByHuman}
		}, true},
		{"наименование вписано без автора", func(c map[string]Cell) { c["name"] = Cell{Value: "Ботинки", Status: StatusOK} }, true},
		{"контроль: цвет", func(c map[string]Cell) { c["color"] = Cell{Value: "Красный", Status: StatusOK} }, false},
	} {
		edited := rows()
		tc.edit(edited[0].Cells)
		if got := rowPrint(edited[0]) == rowPrint(checked[0]); got != tc.same {
			t.Errorf("%s: rowPrint тот же — %v, ожидалось %v", tc.name, got, tc.same)
		}
		if got := sitePrint(edited[0]) == sitePrint(checked[0]); got != tc.same {
			t.Errorf("%s: sitePrint тот же — %v, ожидалось %v", tc.name, got, tc.same)
		}
		if got := stale(edited, prints); got == tc.same {
			t.Errorf("%s: устарела %v, ожидалось %v", tc.name, got, !tc.same)
		}
		want := 0
		if tc.same {
			want = 1
		}
		if got := checkedCount(edited, true, prints, nil, false); got != want {
			t.Errorf("%s: проверено %d, ожидалось %d", tc.name, got, want)
		}
	}
	// Наименование поменяли с одного на другое — отпечаток тот же.
	a, b := rows(), rows()
	a[0].Cells["name"] = Cell{Value: "Ботинки женские", Status: StatusOK}
	b[0].Cells["name"] = Cell{Value: "Сапоги", Status: StatusOK}
	if rowPrint(a[0]) != rowPrint(b[0]) || sitePrint(a[0]) != sitePrint(b[0]) {
		t.Error("разные наименования — разные отпечатки")
	}
}

// ClientView: без полей правила и «Наименования» в списке полей, в ячейках строк и в замечаниях проверки; знаки «Нет»
// и остальные поля сайта остаются.
func TestClientView(t *testing.T) {
	view := &FileView{Result: &Result{Fields: Fields(), Rows: []Row{{SourceRow: 2, Cells: map[string]Cell{
		"brand": {Value: "BONAVI"}, "gpc": {Value: "10001076"}, "document": {Value: "Декларация"}, "conformityMark": {Value: "Нет"},
		"name": {Value: "Ботинки женские", Status: StatusFixed, By: ByHuman}}}}}, Rule: defaultRules().values(),
		Check: &CheckResponse{Remarks: []Remark{{Rows: []int{2}, Field: "tnved"}, {Rows: []int{2}, Field: "color"}, {Rows: []int{2}, Field: "name"}}}}
	ClientView(view, repository.RoleClient)
	if len(view.Fields) != len(fieldOrder)+len(markFields)-1 || slices.ContainsFunc(view.Fields, func(f Field) bool { return f.Rule || f.Key == "name" }) {
		t.Errorf("поля %+v", view.Fields)
	}
	for _, key := range []string{"brand", "article", "color", "sizes", "conformityMark"} {
		if !slices.ContainsFunc(view.Fields, func(f Field) bool { return f.Key == key }) {
			t.Errorf("нет поля сайта %q", key)
		}
	}
	if cells := view.Rows[0].Cells; len(cells) != 2 || cells["brand"].Value != "BONAVI" || cells["conformityMark"].Value != "Нет" {
		t.Errorf("ячейки %+v", cells)
	}
	if len(view.Check.Remarks) != 1 || view.Check.Remarks[0].Field != "color" {
		t.Errorf("замечания %+v", view.Check.Remarks)
	}
	for _, role := range []string{repository.RoleClient, repository.RoleSupplier, repository.RoleCargo} {
		other := &FileView{Result: &Result{}, Rule: defaultRules().values()} // без проверки — не падает
		if ClientView(other, role); other.Rule != nil {
			t.Errorf("%s: значения правила %+v", role, other.Rule)
		}
	}
}

// remarkFiles — файл в памяти, запись которого сохраняет и замечания (withRemarks) и запоминает, были ли они в записи.
type remarkFiles struct {
	*kindFiles
	withRemarks bool
}

func (r *remarkFiles) SaveMarkingTable(ctx context.Context, in *repository.MarkingFile, withRemarks, unsent bool) error {
	if err := r.kindFiles.SaveMarkingTable(ctx, in, withRemarks, unsent); err != nil {
		return err
	}
	r.withRemarks = withRemarks
	if withRemarks {
		r.file.Remarks, r.file.RemarkCount = in.Remarks, in.RemarkCount
	}
	return nil
}

// Удалённые строки при сохранении уходят из замечаний: номер строки убирается, замечание без оставшихся строк —
// целиком (и из remark_count), без remarks список записывается, только если что-то убрано; замечание без строк
// остаётся. Клиент: сохранённое замечание по скрытому от него полю на удалённой строке тоже исчезает.
func TestSaveFileDeletedRowsRemarks(t *testing.T) {
	color := Remark{Rows: []int{1, 2}, Field: "color", Text: "цвет"}
	kind := Remark{Rows: []int{3}, Field: "kind", Text: "вид"}
	tnved := Remark{Rows: []int{3}, Field: "tnved", Text: "код"}
	name := Remark{Rows: []int{1}, Field: "name", Text: "наименование"}
	brand := Remark{Rows: []int{}, Field: "brand", Text: "бренд"}
	cases := []struct {
		name    string
		stored  []Remark
		keep    []int // строки сохраняемой таблицы
		remarks *[]Remark
		client  bool
		want    []Remark // nil — замечания не записываются
	}{
		{"удалена строка 3", []Remark{color, kind}, []int{1, 2}, nil, false, []Remark{color}},
		{"удалена строка 2", []Remark{color, kind}, []int{1, 3}, nil, false, []Remark{{Rows: []int{1}, Field: "color", Text: "цвет"}, kind}},
		{"ничего не удалено", []Remark{color, kind}, []int{1, 2, 3}, nil, false, nil},
		{"клиент, скрытое поле на удалённой строке", []Remark{color, tnved, name}, []int{1, 2}, &[]Remark{color}, true, []Remark{color, name}},
		{"замечание без строк остаётся", []Remark{kind, brand}, []int{1, 2}, nil, false, []Remark{brand}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, kinds := kindService(t, []Row{shoeRow(1, nil), shoeRow(2, nil), shoeRow(3, nil)}, nil, sonnet(nil), &fakeModel{name: "second"})
			encoded, err := json.Marshal(tc.stored)
			if err != nil {
				t.Fatal(err)
			}
			kinds.file.Remarks, kinds.file.RemarkCount = encoded, len(tc.stored)
			files := &remarkFiles{kindFiles: kinds}
			svc := NewService(&memoryRepository{}, files, nil, slotSource(sonnet(nil), &fakeModel{name: "second"}, nil))
			rows := []Row{}
			for _, n := range tc.keep {
				rows = append(rows, shoeRow(n, nil))
			}
			if _, _, err := svc.SaveFile(context.Background(), 1, "Sheet1", rows, tc.remarks, tc.client); err != nil {
				t.Fatal(err)
			}
			if tc.want == nil {
				if files.withRemarks || string(files.file.Remarks) != string(encoded) || files.file.RemarkCount != len(tc.stored) {
					t.Errorf("замечания перезаписаны: %v, %s, %d", files.withRemarks, files.file.Remarks, files.file.RemarkCount)
				}
				return
			}
			var got []Remark
			if err := json.Unmarshal(files.file.Remarks, &got); err != nil {
				t.Fatal(err)
			}
			if !files.withRemarks || !reflect.DeepEqual(got, tc.want) || files.file.RemarkCount != len(tc.want) {
				t.Errorf("замечания %+v (%d, записаны %v), ожидалось %+v", got, files.file.RemarkCount, files.withRemarks, tc.want)
			}
		})
	}
}

// Строки, сохранённые до появления «Наименования»: при открытии получают пустую ok-ячейку, при сохранении без неё
// проходят проверку; остальные поля сайта по-прежнему обязательны.
func TestNameFieldOldRows(t *testing.T) {
	table, err := json.Marshal([]Row{shoeRow(2, nil)})
	if err != nil {
		t.Fatal(err)
	}
	rows, err := fileRows(repository.MarkingFile{TableRows: table})
	if err != nil || len(rows) != 1 {
		t.Fatalf("fileRows: %v %+v", err, rows)
	}
	if name, ok := rows[0].Cells["name"]; !ok || name.Value != "" || name.Source != "" || name.Status != StatusOK {
		t.Errorf("наименование %+v (есть %v), ожидалась пустая ok-ячейка", name, ok)
	}
	if rows[0].Cells["article"].Value != "S1" {
		t.Errorf("артикул %+v", rows[0].Cells["article"])
	}

	withoutArticle := shoeRow(2, nil)
	delete(withoutArticle.Cells, "article")
	cases := []struct {
		name string
		row  Row
		want string // подстрока ошибки, "" — без ошибки
	}{
		{"без наименования", shoeRow(2, nil), ""},
		{"наименование вписано", shoeRow(2, map[string]Cell{"name": {Value: "Кроссовки женские", Status: StatusFixed}}), ""},
		{"без артикула", withoutArticle, "нет поля «Артикул»"},
	}
	for _, tc := range cases {
		err := validateRows([]Row{tc.row})
		if tc.want == "" && err != nil || tc.want != "" && (err == nil || !strings.Contains(err.Error(), tc.want)) {
			t.Errorf("%s: %v, ожидалось %q", tc.name, err, tc.want)
		}
	}
}

// Старость проверки (stale): правка поля сайта в строке без замечаний — проверка устарела; значение вернули — нет;
// в строке из замечаний («*») правки разрешены; ячейки правила, в том числе ручная правка, — не поля сайта (а rowPrint,
// по которому считается checked_rows, ручную правку по-прежнему видит). Проверка до отпечатков «s…» — не старая.
func TestStale(t *testing.T) {
	rows := func() []Row {
		return []Row{
			{SourceRow: 2, Cells: map[string]Cell{"brand": {Value: "BONAVI", Status: StatusOK}, "color": {Value: "Черный", Status: StatusOK},
				"tnved": {Value: "36: 6403911100", Status: StatusOK, By: ByRule}}},
			{SourceRow: 3, Cells: map[string]Cell{"brand": {Value: "BONAVI", Status: StatusOK}, "color": {Value: "Белый", Status: StatusOK}}},
		}
	}
	checked := rows()
	remarks := []Remark{{Rows: []int{3}, Field: "color", Text: "цвет?"}}
	prints := rowPrints(checked, remarks)
	if len(prints) != 4 || prints["2"] != rowPrint(checked[0]) || prints["s2"] != sitePrint(checked[0]) || prints["3"] != rowPrint(checked[1]) ||
		prints["s3"] != "*" {
		t.Fatalf("отпечатки %v", prints)
	}
	if stale(checked, prints) {
		t.Error("без правок — устарела")
	}
	for _, tc := range []struct {
		name      string
		edit      func(rows []Row) []Row
		stale     bool
		samePrint bool // rowPrint строки 2 тот же
	}{
		{"цвет строки без замечаний", func(r []Row) []Row { r[0].Cells["color"] = Cell{Value: "Красный", Status: StatusOK}; return r }, true, false},
		{"новое поле сайта в строке без замечаний", func(r []Row) []Row { r[0].Cells["heel"] = Cell{Value: "5 см", Status: StatusOK}; return r }, true, false},
		{"значение вернули (вручную, тем же текстом)", func(r []Row) []Row {
			r[0].Cells["color"] = Cell{Value: "Черный", Status: StatusFixed, By: ByHuman}
			return r
		}, false, true},
		{"статус и подсказка", func(r []Row) []Row {
			r[0].Cells["brand"] = Cell{Value: "BONAVI", Status: StatusFixed, Note: "?"}
			return r
		}, false, true},
		{"пустая ячейка вместо отсутствующей", func(r []Row) []Row { r[0].Cells["heel"] = Cell{Status: StatusOK}; return r }, false, true},
		{"строка из замечаний", func(r []Row) []Row { r[1].Cells["color"] = Cell{Value: "Синий", Status: StatusOK}; return r }, false, true},
		{"правило дало другой ТН ВЭД", func(r []Row) []Row {
			r[0].Cells["tnved"] = Cell{Value: "36: 6403911800", Status: StatusOK, By: ByRule}
			return r
		}, false, true},
		{"человек вписал ТН ВЭД", func(r []Row) []Row {
			r[0].Cells["tnved"] = Cell{Value: "36: 6403999999", Status: StatusOK, By: ByHuman}
			return r
		}, false, false},
		{"человек вписал КП ВЭД", func(r []Row) []Row {
			r[0].Cells["kpved"] = Cell{Value: "15.20", Status: StatusOK, By: ByHuman}
			return r
		}, false, false},
		// Новый номер строки не обходит проверку: строки не было при проверке — устарела.
		{"строки нет в отпечатках", func(r []Row) []Row {
			return append(r, Row{SourceRow: 4, Cells: map[string]Cell{"brand": {Value: "Другая", Status: StatusOK}}})
		}, true, true},
		{"строке сменили номер", func(r []Row) []Row { r[1].SourceRow = 1004; return r }, true, true},
	} {
		edited := tc.edit(rows())
		if got := stale(edited, prints); got != tc.stale {
			t.Errorf("%s: устарела %v, ожидалось %v", tc.name, got, tc.stale)
		}
		if got := rowPrint(edited[0]) == prints["2"]; got != tc.samePrint {
			t.Errorf("%s: rowPrint тот же — %v, ожидалось %v", tc.name, got, tc.samePrint)
		}
	}

	// Старая проверка: только ключи строк (без «s…») или отпечатков нет — правка поля сайта проверку не старит.
	edited := rows()
	edited[0].Cells["color"] = Cell{Value: "Красный", Status: StatusOK}
	old := map[string]string{"2": prints["2"], "3": prints["3"]}
	if stale(edited, old) || stale(edited, nil) {
		t.Error("проверка до отпечатков «s…» — устарела")
	}
	// Пустой набор — не то же, что его нет: отпечатки единственной строки убрали (dropPrints), её надо проверить.
	if !stale(checked, map[string]string{}) || stale(nil, map[string]string{}) {
		t.Error("пустой набор отпечатков: строки не изменены или таблица без строк устарела")
	}
	// Отпечаток сайта без «*»: та же строка — не старая.
	if all := rowPrints(checked, nil); all["s3"] != sitePrint(checked[1]) || stale(checked, all) || !stale(edited, all) {
		t.Errorf("отпечатки без замечаний %v", all)
	}
}

// Ключи «s…» в checked_rows счётчик проверенных строк не сбивают: считаются строки таблицы, а не ключи.
func TestCheckedCountWithSitePrints(t *testing.T) {
	row := func(sourceRow int, color string) Row {
		return Row{SourceRow: sourceRow, Cells: map[string]Cell{"brand": {Value: "BONAVI", Status: StatusOK}, "color": {Value: color, Status: StatusOK}}}
	}
	rows := []Row{row(2, "Черный"), row(3, "Белый"), row(4, "Синий")}
	remarks := []Remark{{Rows: []int{3}, Field: "color"}}
	prints := rowPrints(rows, remarks)
	if got := checkedCount(rows, true, prints, remarks, false); got != 2 {
		t.Errorf("с замечанием к строке 3: %d, ожидалось 2", got)
	}
	// Замечание разобрали, строку 3 не меняли — проверена (отпечаток строки, а не «*»).
	if got := checkedCount(rows, true, prints, nil, false); got != 3 {
		t.Errorf("замечание разобрано: %d, ожидалось 3", got)
	}
	// Строку 3 поправили по замечанию — уже не проверена, хотя проверка не устарела.
	fixed := []Row{rows[0], row(3, "Синий"), rows[2]}
	if got := checkedCount(fixed, true, prints, nil, false); got != 2 || stale(fixed, prints) {
		t.Errorf("строка 3 поправлена: проверено %d, устарела %v", got, stale(fixed, prints))
	}
}
