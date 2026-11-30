package marking

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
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
	result, err := Parse(file, info.Size(), name, sheet, nil)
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

// Apply меняет только pending: решённое словарём, прошлым решением, человеком или уже спрошенное с тем же источником
// не трогается.
func TestApplyOnlyPending(t *testing.T) {
	before := []Cell{
		{Source: "Экокожа", Status: StatusPending},
		{Source: " ЭКОКОЖА ", Value: "Кожа", Status: StatusFixed, Note: "по прошлому решению", By: ByLearned},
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
	if _, err := Export(result.Rows); err != nil {
		t.Fatal(err)
	}
}
