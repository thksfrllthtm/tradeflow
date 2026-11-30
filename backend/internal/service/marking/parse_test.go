package marking

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/xuri/excelize/v2"
)

// buildBook — xlsx из строк (первая — заголовок) на первом листе (Sheet1).
func buildBook(t *testing.T, rows [][]any) []byte {
	t.Helper()
	book := excelize.NewFile()
	defer book.Close()
	sheet := book.GetSheetName(0)
	for r, row := range rows {
		cell, _ := excelize.CoordinatesToCellName(1, r+1)
		if err := book.SetSheetRow(sheet, cell, &row); err != nil {
			t.Fatal(err)
		}
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

func parseRows(t *testing.T, rows [][]any, learned map[string]string) *Result {
	t.Helper()
	data := buildBook(t, rows)
	result, err := Parse(bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "", learned)
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	return result
}

func TestParseSizesText(t *testing.T) {
	cases := []struct {
		text, next string
		labels     []string
		counts     []int
	}{
		{"36-40 (12221)", "", []string{"36", "37", "38", "39", "40"}, []int{1, 2, 2, 2, 1}},
		{"34-35 (33)", "", []string{"34", "35"}, []int{3, 3}},
		{"36-37-38-39-40（ 1-2-3-2-2）", "", []string{"36", "37", "38", "39", "40"}, []int{1, 2, 3, 2, 2}},
		{"36,37,38,39,40,41 (1,2,2,2,2,1)", "", []string{"36", "37", "38", "39", "40", "41"}, []int{1, 2, 2, 2, 2, 1}},
		{"36，37，38 (1，2，2)", "", []string{"36", "37", "38"}, []int{1, 2, 2}},
		{"36-40 (1,2,2,2,1)", "", []string{"36", "37", "38", "39", "40"}, []int{1, 2, 2, 2, 1}},
		{"40-41,42-43,44-45 (4,4,4)", "", []string{"40-41", "42-43", "44-45"}, []int{4, 4, 4}},
		{"40-41 (4)", "", []string{"40-41"}, []int{4}},
		{"36 37 38 39 40", "1 2 3 2 2", []string{"36", "37", "38", "39", "40"}, []int{1, 2, 3, 2, 2}},
		{"39-2, 40-2, 41-4, 42-4, 43-2, 44-2", "", []string{"39", "40", "41", "42", "43", "44"}, []int{2, 2, 4, 4, 2, 2}},
		{"39-2,40-12", "", []string{"39", "40"}, []int{2, 12}},
		// Размеры есть, количеств нет или они не сходятся с размерами.
		{"36-40 (1222)", "", []string{"36", "37", "38", "39", "40"}, nil},
		{"36-40", "", []string{"36", "37", "38", "39", "40"}, nil},
		{"36 37 38", "", []string{"36", "37", "38"}, nil},
		// Не размеры.
		{"", "", nil, nil},
		{"по заказу", "", nil, nil},
		{"S-M-L (1-2-3)", "", nil, nil},
	}
	for _, tc := range cases {
		t.Run(tc.text, func(t *testing.T) {
			labels, counts, _ := parseSizesText(tc.text, tc.next)
			if !slices.Equal(labels, tc.labels) || !slices.Equal(counts, tc.counts) {
				t.Errorf("получено %v %v, ожидалось %v %v", labels, counts, tc.labels, tc.counts)
			}
		})
	}
}

// want — значение|статус|подстрока заметки (заметка необязательна).
func TestCountCells(t *testing.T) {
	cases := []struct {
		name, sizes, boxes, perBox, total string
		want                              map[string]string
	}{
		{"на одну коробку × коробок", "36-39 (2222)", "2", "8", "16", map[string]string{
			"sizes": "36-4, 37-4, 38-4, 39-4|fixed|умножено на 2", "totalPairs": "16|ok", "pairsPerBox": "8|ok", "boxes": "2|ok",
		}},
		{"сумма равна итого", "36-40 (12221)", "", "", "8", map[string]string{
			"sizes": "36-1, 37-2, 38-2, 39-2, 40-1|ok", "totalPairs": "8|ok",
		}},
		{"не сходится с итого", "36-40 (22222)", "", "", "25", map[string]string{
			"sizes": "36-2, 37-2, 38-2, 39-2, 40-2|ask|по размерам 10 пар, а итого 25", "totalPairs": "25|ok",
		}},
		{"коробки × пары ≠ итого", "36-40 (22222)", "2", "8", "10", map[string]string{
			"sizes": "36-2, 37-2, 38-2, 39-2, 40-2|ok", "totalPairs": "10|ask|коробок 2 × пар в коробке 8 = 16, а итого 10",
		}},
		{"только диапазон", "36-40", "", "", "10", map[string]string{
			"sizes": "|ask|в файле нет количества по размерам", "totalPairs": "10|ok",
		}},
		{"цифр меньше, чем размеров", "36-40 (1222)", "", "", "7", map[string]string{
			"sizes": "|ask|в файле нет количества по размерам",
		}},
		{"итого из коробок × пар", "36-39 (2222)", "2", "8", "", map[string]string{
			"sizes": "36-4, 37-4, 38-4, 39-4|fixed|умножено на 2", "totalPairs": "16|fixed|коробок × пар в коробке",
		}},
		{"итого по размерам", "36-40 (22222)", "", "", "", map[string]string{
			"sizes": "36-2, 37-2, 38-2, 39-2, 40-2|ok", "totalPairs": "10|fixed|посчитано по размерам",
		}},
		{"пар в коробке из итого ÷ коробок", "36-39 (2222)", "2", "", "16", map[string]string{
			"sizes": "36-4, 37-4, 38-4, 39-4|fixed", "pairsPerBox": "8|fixed|итого ÷ коробок", "totalPairs": "16|ok",
		}},
		// Сдвоенные размеры сайт принимает как есть («40-41-4»): статус — по арифметике, как у обычных.
		{"сдвоенные размеры", "40-41,42-43,44-45 (4,4,4)", "1", "", "12", map[string]string{
			"sizes": "40-41-4, 42-43-4, 44-45-4|ok", "totalPairs": "12|ok",
		}},
		{"сдвоенные на одну коробку × коробок", "40-41,42-43 (4,4)", "2", "", "16", map[string]string{
			"sizes": "40-41-8, 42-43-8|fixed|умножено на 2", "totalPairs": "16|ok",
		}},
		{"сдвоенные не сходятся с итого", "40-41,42-43 (4,4)", "", "", "10", map[string]string{
			"sizes": "40-41-4, 42-43-4|ask|по размерам 8 пар, а итого 10", "totalPairs": "10|ok",
		}},
		// Итога и пар в коробке нет: на одну ли коробку размеры — не известно, умноженный ряд — на проверку.
		{"коробок 3 без итога", "36-39 (2222)", "3", "", "", map[string]string{
			"sizes": "36-6, 37-6, 38-6, 39-6|ask|проверьте", "totalPairs": "24|fixed|посчитано по размерам",
			"pairsPerBox": "8|fixed|итого ÷ коробок", "boxes": "3|ok",
		}},
		{"коробка 1 без итога", "36-39 (2222)", "1", "", "", map[string]string{
			"sizes": "36-2, 37-2, 38-2, 39-2|fixed", "totalPairs": "8|fixed", "pairsPerBox": "8|fixed", "boxes": "1|ok",
		}},
		{"коробки «10 кор.»", "36-39 (2222)", "10 кор.", "", "", map[string]string{
			"boxes": "|ask|не удалось прочитать число", "sizes": "36-2, 37-2, 38-2, 39-2|ok", "totalPairs": "8|fixed",
		}},
		{"коробки «1,200»", "36-39 (2222)", "1,200", "", "8", map[string]string{
			"boxes": "|ask|не удалось прочитать число", "sizes": "36-2, 37-2, 38-2, 39-2|ok", "totalPairs": "8|ok",
		}},
		{"нечитаемое итого не пересчитывается", "36-39 (2222)", "2", "8", "16 пар", map[string]string{
			"totalPairs": "|ask|не удалось прочитать число", "boxes": "2|ok", "pairsPerBox": "8|ok",
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			labels, counts, _ := parseSizesText(tc.sizes, "")
			var sizes []sizeQty
			for i, qty := range counts {
				sizes = append(sizes, sizeQty{labels[i], qty})
			}
			cells := map[string]Cell{}
			cells["sizes"], cells["boxes"], cells["pairsPerBox"], cells["totalPairs"] = countCells(sizes, tc.sizes, tc.boxes, tc.perBox, tc.total)
			if cells["sizes"].Source != tc.sizes {
				t.Errorf("источник размеров %q", cells["sizes"].Source)
			}
			for field, want := range tc.want {
				checkCell(t, field, cells[field], want)
			}
			if strings.Contains(cells["sizes"].Note, "сдвоен") || (tc.name == "сдвоенные размеры" && cells["sizes"].Note != "") {
				t.Errorf("заметка размеров %q", cells["sizes"].Note)
			}
		})
	}
}

// Причина вопроса: boxes — у итого при коробок × пар ≠ итого, sizes — у размеров, не сошедшихся с итого или умноженных
// без итога; прочие вопросы и ячейки без вопроса — без причины. Пустая строка в want — причины нет.
func TestCountCellsReason(t *testing.T) {
	cases := []struct {
		name, sizes, boxes, perBox, total string
		want                              map[string]string
	}{
		{"коробки × пары ≠ итого", "36-40 (22222)", "2", "8", "10", map[string]string{
			"totalPairs": ReasonBoxes, "sizes": "", "boxes": "", "pairsPerBox": "",
		}},
		{"размеры не сходятся с итого", "36-40 (22222)", "", "", "25", map[string]string{
			"sizes": ReasonSizes, "totalPairs": "",
		}},
		{"нет итога, коробок 3", "36-39 (2222)", "3", "", "", map[string]string{
			"sizes": ReasonSizes, "totalPairs": "", "pairsPerBox": "",
		}},
		{"размеры равны итого", "36-40 (12221)", "", "", "8", map[string]string{
			"sizes": "", "totalPairs": "",
		}},
		{"на одну коробку × коробок", "36-39 (2222)", "2", "8", "16", map[string]string{
			"sizes": "", "totalPairs": "",
		}},
		{"нечитаемые коробки", "36-39 (2222)", "10 кор.", "", "8", map[string]string{
			"boxes": "", "sizes": "", "totalPairs": "",
		}},
		{"нечитаемое итого", "36-39 (2222)", "2", "8", "16 пар", map[string]string{
			"totalPairs": "",
		}},
		{"нет количества по размерам", "36-40", "", "", "10", map[string]string{
			"sizes": "",
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			labels, counts, _ := parseSizesText(tc.sizes, "")
			var sizes []sizeQty
			for i, qty := range counts {
				sizes = append(sizes, sizeQty{labels[i], qty})
			}
			cells := map[string]Cell{}
			cells["sizes"], cells["boxes"], cells["pairsPerBox"], cells["totalPairs"] = countCells(sizes, tc.sizes, tc.boxes, tc.perBox, tc.total)
			for field, want := range tc.want {
				if cells[field].Reason != want {
					t.Errorf("%s: причина %q, ожидалась %q (%+v)", field, cells[field].Reason, want, cells[field])
				}
			}
		})
	}
}

// By «расчёт» — только у посчитанного из коробок и пар в коробке (frontend пересчитывает такие ячейки при правке
// коробок); итого по размерам, нечитаемое число и значения из файла — без by. want — статус|by[|часть заметки].
func TestCountCellsBy(t *testing.T) {
	cases := []struct {
		name, sizes, boxes, perBox, total string
		want                              map[string]string
	}{
		{"итого = коробок × пар", "36-39 (2222)", "2", "8", "", map[string]string{
			"totalPairs": "fixed|расчёт|посчитано: коробок × пар в коробке", "boxes": "ok|", "pairsPerBox": "ok|", "sizes": "fixed|",
		}},
		{"пар в коробке = итого ÷ коробок", "36-39 (2222)", "2", "", "16", map[string]string{
			"pairsPerBox": "fixed|расчёт|посчитано: итого ÷ коробок", "totalPairs": "ok|", "boxes": "ok|",
		}},
		{"итого по размерам без коробок", "36-40 (22222)", "", "", "", map[string]string{
			"totalPairs": "fixed||посчитано по размерам", "sizes": "ok|",
		}},
		{"итого по размерам: на одну коробку × коробок", "36-39 (2222)", "3", "", "", map[string]string{
			"totalPairs": "fixed||посчитано по размерам", "pairsPerBox": "fixed|расчёт|посчитано: итого ÷ коробок", "sizes": "ask|",
		}},
		{"нечитаемое итого не пересчитывается", "36-39 (2222)", "2", "8", "16 пар", map[string]string{
			"totalPairs": "ask||не удалось прочитать число", "boxes": "ok|", "pairsPerBox": "ok|",
		}},
		{"всё из файла", "36-39 (2222)", "2", "8", "16", map[string]string{
			"totalPairs": "ok|", "boxes": "ok|", "pairsPerBox": "ok|", "sizes": "fixed|",
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			labels, counts, _ := parseSizesText(tc.sizes, "")
			var sizes []sizeQty
			for i, qty := range counts {
				sizes = append(sizes, sizeQty{labels[i], qty})
			}
			cells := map[string]Cell{}
			cells["sizes"], cells["boxes"], cells["pairsPerBox"], cells["totalPairs"] = countCells(sizes, tc.sizes, tc.boxes, tc.perBox, tc.total)
			for field, want := range tc.want {
				parts := strings.Split(want, "|")
				cell := cells[field]
				if cell.Status != parts[0] || cell.By != parts[1] {
					t.Errorf("%s: %s/by %q, ожидалось %s/by %q (%+v)", field, cell.Status, cell.By, parts[0], parts[1], cell)
				}
				if len(parts) > 2 && cell.Note != parts[2] {
					t.Errorf("%s: заметка %q, ожидалась %q", field, cell.Note, parts[2])
				}
			}
		})
	}
}

// Причина вопроса переживает круг JSON → Cell → JSON; пустая в JSON не выводится.
func TestCellReasonJSON(t *testing.T) {
	raw := `{"sourceRow":4,"cells":{"totalPairs":{"source":"10","value":"10","status":"ask","note":"коробок 2 × пар в коробке 8 = 16, а итого 10","reason":"boxes"},` +
		`"brand":{"source":"BONAVI","value":"BONAVI","status":"ok"}}}`
	var row Row
	if err := json.Unmarshal([]byte(raw), &row); err != nil {
		t.Fatal(err)
	}
	if row.Cells["totalPairs"].Reason != ReasonBoxes || row.Cells["brand"].Reason != "" {
		t.Fatalf("после разбора JSON: %+v", row.Cells)
	}
	out, err := json.Marshal(row)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(out), `"reason"`) != 1 || !strings.Contains(string(out), `"reason":"boxes"`) {
		t.Errorf("JSON %s", out)
	}
	var again Row
	if err := json.Unmarshal(out, &again); err != nil {
		t.Fatal(err)
	}
	if again.Cells["totalPairs"].Reason != ReasonBoxes {
		t.Errorf("после круга: %+v", again.Cells["totalPairs"])
	}
}

// Нечитаемое число — вопрос с исходным текстом; пустая ячейка — без вопроса и заметки.
func TestCountCell(t *testing.T) {
	cases := []struct {
		source, value, status, note string
		n                           int
	}{
		{"10 кор.", "", StatusAsk, "не удалось прочитать число", 0},
		{"1,200", "", StatusAsk, "не удалось прочитать число", 0},
		{"2.5", "", StatusAsk, "не удалось прочитать число", 0},
		{"", "", StatusOK, "", 0},
		{"  ", "", StatusOK, "", 0},
		{"1 200", "1200", StatusOK, "", 1200},
		{" 12 ", "12", StatusOK, "", 12},
	}
	for _, tc := range cases {
		t.Run(tc.source, func(t *testing.T) {
			cell, n := countCell(tc.source)
			if cell.Source != tc.source || cell.Value != tc.value || cell.Status != tc.status || cell.Note != tc.note || n != tc.n {
				t.Errorf("%+v %d, ожидалось %q/%s/%q %d", cell, n, tc.value, tc.status, tc.note, tc.n)
			}
		})
	}
}

// unclear — количества цифрой на размер и среди них 0.
func TestParseSizesTextUnclear(t *testing.T) {
	cases := []struct {
		text    string
		counts  []int
		unclear bool
	}{
		{"35-36 (10)", []int{1, 0}, true},
		{"36-40 (12021)", []int{1, 2, 0, 2, 1}, true},
		{"36-40 (12221)", []int{1, 2, 2, 2, 1}, false},
		{"40-41 (4)", []int{4}, false},
		{"36,37 (1,0)", []int{1, 0}, false}, // через запятую — однозначно
		{"39-2, 40-41", []int{2, 41}, true}, // «40-41» — 41 пара или сдвоенный размер
	}
	for _, tc := range cases {
		t.Run(tc.text, func(t *testing.T) {
			_, counts, unclear := parseSizesText(tc.text, "")
			if !slices.Equal(counts, tc.counts) || unclear != tc.unclear {
				t.Errorf("%v %v, ожидалось %v %v", counts, unclear, tc.counts, tc.unclear)
			}
		})
	}
	result := parseRows(t, [][]any{
		{"Артикул", "Размер"},
		{"U1", "35-36 (10)"},
	}, nil)
	checkCell(t, "U1/sizes", findRow(t, result, "U1").Cells["sizes"], "35-1|ask|не ясно, что значат цифры в скобках")
}

// Количества к размерам текстом берутся из соседнего справа столбца, только если у него нет заголовка.
func TestParseSizesNextColumn(t *testing.T) {
	cases := []struct {
		name, nextHeader, want string
	}{
		{"без заголовка", "", "36-1, 37-2, 38-3|ok"},
		{"с заголовком", "Примечание", "|ask|в файле нет количества по размерам"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			result := parseRows(t, [][]any{
				{"Артикул", "Наименование", "Размер", tc.nextHeader, "Пар"},
				{"N1", "Туфли женские", "36 37 38", "1 2 3", 6},
			}, nil)
			checkCell(t, "N1/sizes", findRow(t, result, "N1").Cells["sizes"], tc.want)
		})
	}
}

// checkCell — want: значение|статус|подстрока заметки (необязательно).
func checkCell(t *testing.T, field string, cell Cell, want string) {
	t.Helper()
	parts := strings.Split(want, "|")
	if cell.Value != parts[0] || cell.Status != parts[1] {
		t.Errorf("%s: %q/%s, ожидалось %q/%s (%+v)", field, cell.Value, cell.Status, parts[0], parts[1], cell)
	}
	if len(parts) > 2 && !strings.Contains(cell.Note, parts[2]) {
		t.Errorf("%s: заметка %q, ожидалась с %q", field, cell.Note, parts[2])
	}
}

// Размеры текстом и в паре ячеек, строка «Итого» не данные, составной материал и неизвестная марка — не pending.
func TestParseBuiltBook(t *testing.T) {
	header := []any{"Артикул", "Марка", "Наименование", "Пол", "Цвет", "Материал верха", "Материал подкладки",
		"Материал подошвы", "Размер", "", "Кол-во коробок", "Пар в 1 коробке", "Общее кол-во пар"}
	result := parseRows(t, [][]any{
		header,
		{"A1", "BONAVI", "Кроссовки летние женские", "Ж", "чёрный", "Нат.кожа", "текстиль", "ПУ", "36-40 (12221)", "", 1, 8, 8},
		{"A2", "BONAVI", "Туфли", "жен.", "СИНИЙ", "кожа", "Экокожа", "тэп", "36 37 38 39 40", "1 2 3 2 2", "", "", 10},
		{"A3", "Неизвестная марка", "Ботинки мужские", "Мужское", "коричиневый", "кожа-текстиль", "Экокожа", "эва+тпр", "36-39 (2222)", "", 2, 8, 16},
		{"Итого", "", "", "", "", "", "", "", "", "", 3, "", 34},
	}, nil)
	if result.Sheet != "Sheet1" || len(result.Rows) != 3 {
		t.Fatalf("лист %q, строк %d", result.Sheet, len(result.Rows))
	}
	want := map[string]map[string]string{
		"A1": {"brand": "BONAVI|ok", "kind": "Кроссовки|fixed", "usage": "Летняя обувь|fixed", "gender": "Женский|fixed",
			"child": "Нет|fixed", "color": "Черный|fixed", "upper": "Натуральная кожа|fixed", "lining": "Текстиль|fixed",
			"sole": "Полиуретан|fixed", "sizes": "36-1, 37-2, 38-2, 39-2, 40-1|ok", "boxes": "1|ok", "pairsPerBox": "8|ok",
			"totalPairs": "8|ok"},
		"A2": {"kind": "Туфли|ok", "gender": "Женский|fixed", "color": "Синий|fixed", "upper": "|ask|какая кожа",
			"lining": "|pending", "sole": "Термопластичный эластомер|fixed", "usage": "|pending",
			"sizes": "36-1, 37-2, 38-3, 39-2, 40-2|ok", "totalPairs": "10|ok"},
		"A3": {"brand": "|ask|марки нет в списке", "kind": "Ботинки|fixed", "gender": "Мужской|fixed", "color": "Коричневый|fixed",
			"upper": "|ask|составной", "sole": "|ask|составной", "sizes": "36-4, 37-4, 38-4, 39-4|fixed", "totalPairs": "16|ok"},
	}
	for article, fields := range want {
		row := findRow(t, result, article)
		if len(row.Cells) != len(fieldOrder) {
			t.Errorf("%s: %d ячеек", article, len(row.Cells))
		}
		for field, w := range fields {
			checkCell(t, article+"/"+field, row.Cells[field], w)
		}
	}
	if row := findRow(t, result, "A3"); !slices.Equal(row.Cells["sole"].Options, []string{"Комбинированный", "Термопластичный эластомер"}) {
		t.Errorf("варианты подошвы %v", row.Cells["sole"].Options)
	}
	var pending []string
	for _, p := range result.Pending() {
		pending = append(pending, p.Field+":"+p.Source)
	}
	// «Экокожа» в двух строках — одно значение; марка, составные материалы и «кожа» сюда не попадают.
	if !slices.Equal(pending, []string{"usage:Туфли", "lining:Экокожа", "usage:Ботинки мужские"}) {
		t.Errorf("Pending: %v", pending)
	}
}

func TestParseSizeColumns(t *testing.T) {
	result := parseRows(t, [][]any{
		{"Артикул", "Наименование", 36, 37, 38, 39, 40, "Пар"},
		{"B1", "Туфли женские", 1, 2, 2, 2, 1, 8},
		{"B2", "Туфли женские", "", 4, 4, "", "", 8},
	}, nil)
	checkCell(t, "B1", findRow(t, result, "B1").Cells["sizes"], "36-1, 37-2, 38-2, 39-2, 40-1|ok")
	checkCell(t, "B2", findRow(t, result, "B2").Cells["sizes"], "37-4, 38-4|ok")

	paired := parseRows(t, [][]any{
		{"Артикул", "36-37", "38-39", "40-41", "Пар"},
		{"C1", 2, 2, 2, 6},
	}, nil)
	checkCell(t, "C1", findRow(t, paired, "C1").Cells["sizes"], "36-37-2, 38-39-2, 40-41-2|ok")
}

func TestParseErrors(t *testing.T) {
	noArticle := buildBook(t, [][]any{{"Наименование", "Цвет"}, {"Туфли", "черный"}})
	book := buildBook(t, [][]any{{"Артикул"}, {"A1"}})
	wideRow := func(columns int) []any {
		row := []any{"Артикул"}
		for len(row) < columns {
			row = append(row, "x")
		}
		return row
	}
	wide := buildBook(t, [][]any{wideRow(201), {"A1"}})
	cases := []struct {
		name, fileName, sheet string
		data                  []byte
		field                 string
	}{
		{"нет артикула", "заказ.xlsx", "", noArticle, "file"},
		{"нет листа", "заказ.xlsx", "Нет такого", book, "sheet"},
		{"не Excel", "заказ.xlsx", "", []byte("не excel"), "file"},
		{"не xls", "заказ.xls", "", []byte("не excel"), "file"},
		{"больше 200 столбцов", "заказ.xlsx", "", wide, "file"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := Parse(bytes.NewReader(tc.data), int64(len(tc.data)), tc.fileName, tc.sheet, nil)
			var validation *service.ValidationError
			if !errors.As(err, &validation) || validation.Field != tc.field {
				t.Fatalf("ошибка %v, ожидалась проверка поля %s", err, tc.field)
			}
		})
	}
	// Ровно 200 столбцов — ещё можно.
	edge := buildBook(t, [][]any{wideRow(200), {"A1"}})
	if _, err := Parse(bytes.NewReader(edge), int64(len(edge)), "заказ.xlsx", "", nil); err != nil {
		t.Errorf("200 столбцов: %v", err)
	}
}

func TestExport(t *testing.T) {
	rows := []Row{
		{Cells: map[string]Cell{"brand": {Value: "BONAVI", Status: StatusOK}, "article": {Value: "A1", Status: StatusOK},
			"upper": {Status: StatusAsk, Options: []string{"Кожа"}}, "totalPairs": {Value: "16", Status: StatusFixed}}},
		{Cells: map[string]Cell{"article": {Value: "A2", Status: StatusOK}, "sizes": {Value: "36-1, 37-2", Status: StatusOK}}},
	}
	buffer, err := Export(rows)
	if err != nil {
		t.Fatal(err)
	}
	book, err := excelize.OpenReader(buffer)
	if err != nil {
		t.Fatal(err)
	}
	defer book.Close()
	got, err := book.GetRows(book.GetSheetName(0))
	if err != nil {
		t.Fatal(err)
	}
	wantHeader := []string{"Торговая марка", "Артикул", "Цвет", "Вид обуви", "Продукция для детей/подростков",
		"Назначение (мужская/женская/детская)", "Назначение обуви при применении", "Материал верха", "Материал подкладки",
		"Материал подошвы", "Высота каблука", "Размерный ряд", "Количество коробок", "Количество пар в одной коробке", "Итого пар"}
	if len(got) != 3 || !slices.Equal(got[0], wantHeader) {
		t.Fatalf("строки %q", got)
	}
	sheet := book.GetSheetName(0)
	for cell, want := range map[string]string{"A2": "BONAVI", "B2": "A1", "H2": "", "O2": "16", "B3": "A2", "L3": "36-1, 37-2", "A3": ""} {
		if value, _ := book.GetCellValue(sheet, cell); value != want {
			t.Errorf("%s = %q, ожидалось %q", cell, value, want)
		}
	}
	fill := func(cell string) []string {
		id, err := book.GetCellStyle(sheet, cell)
		if err != nil {
			t.Fatal(err)
		}
		style, err := book.GetStyle(id)
		if err != nil {
			t.Fatal(err)
		}
		return style.Fill.Color
	}
	if color := fill("H2"); !slices.Equal(color, []string{"FFFF00"}) {
		t.Errorf("ask-ячейка без жёлтой заливки: %v", color)
	}
	if color := fill("A2"); len(color) != 0 {
		t.Errorf("ok-ячейка залита: %v", color)
	}

	if _, err := Export(make([]Row, MaxRows)); err != nil {
		t.Errorf("ровно %d строк: %v", MaxRows, err)
	}
	var validation *service.ValidationError
	if _, err := Export(make([]Row, MaxRows+1)); !errors.As(err, &validation) {
		t.Errorf("больше %d строк: %v", MaxRows, err)
	}
}

// Наша выгрузка, загруженная обратно: размеры и количества те же, без умножения на коробки.
func TestExportRoundTrip(t *testing.T) {
	values := map[string]string{"brand": "PROVOKATOR", "article": "181-20U", "color": "Черный", "kind": "Полуботинки",
		"child": "Нет", "gender": "Мужской", "usage": "Повседневная обувь", "upper": "Кожа", "lining": "Искусственная кожа",
		"sole": "Термопластичный эластомер", "heel": "", "sizes": "39-2, 40-2, 41-4, 42-4, 43-2, 44-2",
		"boxes": "2", "pairsPerBox": "8", "totalPairs": "16"}
	cells := map[string]Cell{}
	for key, value := range values {
		cells[key] = Cell{Value: value, Status: StatusOK}
	}
	buffer, err := Export([]Row{{Cells: cells}})
	if err != nil {
		t.Fatal(err)
	}
	data := buffer.Bytes()
	result, err := Parse(bytes.NewReader(data), int64(len(data)), "маркировки.xlsx", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	row := findRow(t, result, "181-20U")
	for _, key := range []string{"sizes", "boxes", "pairsPerBox", "totalPairs"} {
		if got, value := row.Cells[key], values[key]; got.Value != value || got.Status != StatusOK {
			t.Errorf("%s = %q %s (%s), ожидалось %q", key, got.Value, got.Status, got.Note, value)
		}
	}
}

// TestRealFiles — необязательный прогон полных файлов поставщиков без ИИ: MARKING_REAL_DIR=каталог go test -run TestRealFiles -v.
func TestRealFiles(t *testing.T) {
	dir := os.Getenv("MARKING_REAL_DIR")
	if dir == "" {
		t.Skip("MARKING_REAL_DIR не задан")
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		name := entry.Name()
		if ext := strings.ToLower(filepath.Ext(name)); entry.IsDir() || (ext != ".xlsx" && ext != ".xls") {
			continue
		}
		t.Run(name, func(t *testing.T) {
			data, err := os.ReadFile(filepath.Join(dir, name))
			if err != nil {
				t.Fatal(err)
			}
			result, err := Parse(bytes.NewReader(data), int64(len(data)), name, "", nil)
			if err != nil {
				var validation *service.ValidationError
				if errors.As(err, &validation) && validation.Message == "Не нашёл в файле столбец с артикулом" {
					t.Logf("без артикулов: %v", err)
					return
				}
				t.Fatalf("Parse: %v", err)
			}
			statuses := map[string]int{}
			type question struct{ field, source, note string }
			counts := map[question]int{}
			var order []question
			for _, row := range result.Rows {
				for _, field := range fieldOrder {
					cell := row.Cells[field.Key]
					statuses[cell.Status]++
					if cell.Status != StatusPending && cell.Status != StatusAsk {
						continue
					}
					q := question{field.Key, cell.Source, cell.Status}
					if cell.Note != "" {
						q.note = cell.Status + ": " + cell.Note
					}
					if counts[q] == 0 {
						order = append(order, q)
					}
					counts[q]++
				}
			}
			t.Logf("лист %q, строк %d, ok %d, fixed %d, ask %d, pending %d", result.Sheet, len(result.Rows),
				statuses[StatusOK], statuses[StatusFixed], statuses[StatusAsk], statuses[StatusPending])
			sort.SliceStable(order, func(i, j int) bool { return counts[order[i]] > counts[order[j]] })
			for i, q := range order {
				if i == 40 {
					t.Logf("… ещё %d", len(order)-40)
					break
				}
				t.Logf("%s: «%s» ×%d (%s)", q.field, q.source, counts[q], q.note)
			}
			if len(result.Rows) == 0 {
				t.Errorf("лист %q без строк данных", result.Sheet)
			}
		})
	}
}
