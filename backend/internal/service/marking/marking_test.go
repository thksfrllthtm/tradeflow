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
	cases := []struct {
		file, sheet, wantSheet, article string
		want                            map[string]string
	}{
		{"volkova.xlsx", "", "Обработка", "12F2-2-1105", volkova},
		{"volkova.xlsx", "1", "1", "12F2-2-1105", volkova},
		{"provokator.xls", "", "Обработка", "181-20U", map[string]string{
			"kind": "|ask|Полуботинки;Лоферы", "gender": "Мужской|fixed", "child": "Нет|fixed", "brand": "PROVOKATOR|ok",
			"upper": "|ask|Кожа;Натуральная кожа", "lining": "|pending", "sole": "Термопластичный эластомер|fixed",
			"color": "Черный|ok", "sizes": "39-2, 40-2, 41-4, 42-4, 43-2, 44-2|ok", "totalPairs": "16|ok",
		}},
		{"provokator.xls", "样板文件", "样板文件", "181-20U", provokatorSizes},
		{"specification.xlsx", "", "Лист_1", "AA084-021", map[string]string{
			"kind": "Кроссовки|fixed", "usage": "Летняя обувь|fixed", "gender": "Женский|fixed", "brand": "BADEN|ok",
			"upper": "Текстиль|ok", "lining": "Без подкладки|fixed", "sole": "Поливинилхлорид|fixed", "color": "Серый|fixed",
			"heel": "4,5|ok", "sizes": "36-2, 37-4, 38-4, 39-4, 40-4, 41-2|fixed", "boxes": "2|ok", "pairsPerBox": "10|ok",
			"totalPairs": "20|ok",
		}},
		{"sales-zh.xlsx", "", "Обработка", "A09-21-6188-2", map[string]string{
			"color": "Серый|fixed", "upper": "|ask|Комбинированный;Микрофибра", "lining": "|pending", "sole": "Резина|fixed",
			"sizes": "36-1, 37-2, 38-3, 39-2, 40-2|ok", "totalPairs": "10|ok", "pairsPerBox": "10|fixed",
			"brand": "|ask", "kind": "|ask", "gender": "|ask", "child": "|ask", "usage": "|ask",
		}},
	}
	for _, tc := range cases {
		t.Run(tc.file+"/"+tc.sheet, func(t *testing.T) {
			result := parseFile(t, tc.file, tc.sheet)
			if result.Sheet != tc.wantSheet {
				t.Fatalf("лист %q, ожидался %q", result.Sheet, tc.wantSheet)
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
	index := slices.IndexFunc(pending, func(p Pending) bool { return p.Field == "lining" && p.Source == "Экокожа" })
	if index < 0 {
		t.Fatalf("нет pending для подкладки «Экокожа»: %+v", pending)
	}
	if pending[index].Context["name"] != "Полуботинки(лоферы)" {
		t.Errorf("контекст: %+v", pending[index].Context)
	}
	result.Apply("lining", "экокожа", Cell{Value: "Искусственная кожа", Status: StatusAI, By: "test"})
	if cell := findRow(t, result, "181-22U").Cells["lining"]; cell.Value != "Искусственная кожа" || cell.Source != "Экокожа" {
		t.Errorf("после Apply подкладка %+v", cell)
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
