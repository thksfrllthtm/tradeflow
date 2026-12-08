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

func parseRows(t *testing.T, rows [][]any) *Result {
	t.Helper()
	data := buildBook(t, rows)
	result, err := Parse(bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "")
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
		// Количества в той же ячейке через пробел или «/».
		{"36-41 222211", "", []string{"36", "37", "38", "39", "40", "41"}, []int{2, 2, 2, 2, 1, 1}},
		{"35-40 122221", "", []string{"35", "36", "37", "38", "39", "40"}, []int{1, 2, 2, 2, 2, 1}},
		{"32-37/111111", "", []string{"32", "33", "34", "35", "36", "37"}, []int{1, 1, 1, 1, 1, 1}},
		{"35-40/222222", "", []string{"35", "36", "37", "38", "39", "40"}, []int{2, 2, 2, 2, 2, 2}},
		{"42-43 42", "", []string{"42", "43"}, []int{4, 2}},
		// Размеры через дефис, количества в соседнем столбце (Farinni) или во втором столбце размеров (TOFA).
		{"36-37-38-39-40", "1 2 2 2 1", []string{"36", "37", "38", "39", "40"}, []int{1, 2, 2, 2, 1}},
		{"34-35-36", "3 3 2", []string{"34", "35", "36"}, []int{3, 3, 2}},
		{"36-41", "112211", []string{"36", "37", "38", "39", "40", "41"}, []int{1, 1, 2, 2, 1, 1}},
		// Соседний столбец — количества, только если размеров не меньше трёх и количеств столько же.
		{"36-37", "12", []string{"36", "37"}, nil},
		{"36 37", "1 2", []string{"36", "37"}, nil},
		{"38", "8", []string{"38"}, nil},
		{"36-37-38", "1 2", []string{"36", "37", "38"}, nil},
		{"36-37-38", "12", []string{"36", "37", "38"}, nil},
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
			"sizes": "36-2, 37-2, 38-2, 39-2|ok", "totalPairs": "16|ok", "pairsPerBox": "8|ok", "boxes": "2|ok",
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
			"sizes": "36-2, 37-2, 38-2, 39-2|ok", "totalPairs": "16|fixed|коробок × пар в коробке",
		}},
		{"итого по размерам", "36-40 (22222)", "", "", "", map[string]string{
			"sizes": "36-2, 37-2, 38-2, 39-2, 40-2|ok", "totalPairs": "10|fixed|посчитано по размерам",
		}},
		{"пар в коробке из итого ÷ коробок", "36-39 (2222)", "2", "", "16", map[string]string{
			"sizes": "36-2, 37-2, 38-2, 39-2|ok", "pairsPerBox": "8|fixed|итого ÷ коробок", "totalPairs": "16|ok",
		}},
		// Сдвоенные размеры сайт принимает как есть («40-41-4»): статус — по арифметике, как у обычных.
		{"сдвоенные размеры", "40-41,42-43,44-45 (4,4,4)", "1", "", "12", map[string]string{
			"sizes": "40-41-4, 42-43-4, 44-45-4|ok", "totalPairs": "12|ok",
		}},
		{"сдвоенные на одну коробку × коробок", "40-41,42-43 (4,4)", "2", "", "16", map[string]string{
			"sizes": "40-41-4, 42-43-4|ok", "totalPairs": "16|ok",
		}},
		{"сдвоенные не сходятся с итого", "40-41,42-43 (4,4)", "", "", "10", map[string]string{
			"sizes": "40-41-4, 42-43-4|ask|по размерам 8 пар, а итого 10", "totalPairs": "10|ok",
		}},
		// Итога и пар в коробке нет: на одну ли коробку размеры — не известно, ряд одной коробки — на проверку.
		{"коробок 3 без итога", "36-39 (2222)", "3", "", "", map[string]string{
			"sizes": "36-2, 37-2, 38-2, 39-2|ask|проверьте", "totalPairs": "24|fixed|посчитано по размерам",
			"pairsPerBox": "8|fixed|итого ÷ коробок", "boxes": "3|ok",
		}},
		{"коробка 1 без итога", "36-39 (2222)", "1", "", "", map[string]string{
			"sizes": "36-2, 37-2, 38-2, 39-2|ok", "totalPairs": "8|fixed", "pairsPerBox": "8|fixed", "boxes": "1|ok",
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
		// Коробок нет: TOFA — сетка на коробку, «Пар в коробе» 8, «Количество» 16.
		{"коробки из итого ÷ пар в коробке", "36-41 (112211)", "", "8", "16", map[string]string{
			"sizes": "36-1, 37-1, 38-2, 39-2, 40-1, 41-1|ok",
			"boxes": "2|fixed|посчитано: итого ÷ пар в коробке", "pairsPerBox": "8|ok", "totalPairs": "16|ok",
		}},
		// BONAVI из 1С: «Ростовка» на коробку, «Количество» 24.00, ни коробок, ни пар в коробке.
		{"размеры на коробку, итого кратно", "36-40 (12221)", "", "", "24.00", map[string]string{
			"sizes": "36-1, 37-2, 38-2, 39-2, 40-1|ok", "boxes": "3|fixed|итого ÷ пар в коробке",
			"pairsPerBox": "8|fixed", "totalPairs": "24|ok",
		}},
		{"пар в коробке не равно размерам", "36-40 (12221)", "", "10", "20", map[string]string{
			"sizes": "36-1, 37-2, 38-2, 39-2, 40-1|ask|по размерам 8 пар, а итого 20", "boxes": "|ok",
		}},
		{"нечитаемые коробки не считаются", "36-40 (12221)", "10 кор.", "", "24", map[string]string{
			"sizes": "36-1, 37-2, 38-2, 39-2, 40-1|ask|по размерам 8 пар, а итого 24", "boxes": "|ask|не удалось прочитать число",
		}},
		// Размеров меньше трёх, пар в коробке нет: «38 — 1, итого 8» — не обязательно 8 коробок по паре. Вопрос.
		{"один размер, итого кратно", "38 (1)", "", "", "8", map[string]string{
			"sizes": "38-1|ask|проверьте", "boxes": "8|ask|проверьте", "pairsPerBox": "1|ask|проверьте", "totalPairs": "8|ok",
		}},
		{"два размера, итого кратно", "34-35 (33)", "", "", "12", map[string]string{
			"sizes": "34-3, 35-3|ask|проверьте", "boxes": "2|ask", "pairsPerBox": "6|ask", "totalPairs": "12|ok",
		}},
		// Пар в коробке из файла равно сумме размеров — коробки считаются и при одном размере.
		{"один размер, пар в коробке из файла", "38 (8)", "", "8", "16", map[string]string{
			"sizes": "38-8|ok", "boxes": "2|fixed", "pairsPerBox": "8|ok", "totalPairs": "16|ok",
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

// Причина вопроса: boxes — у итого при коробок × пар ≠ итого, sizes — у размеров, не сошедшихся с итого или посчитанных как на
// одну коробку без итога; прочие вопросы и ячейки без вопроса — без причины. Пустая строка в want — причины нет.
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
		{"один размер, итого кратно", "38 (1)", "", "", "8", map[string]string{
			"sizes": ReasonSizes, "boxes": "", "pairsPerBox": "", "totalPairs": "",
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
			"totalPairs": "fixed|расчёт|посчитано: коробок × пар в коробке", "boxes": "ok|", "pairsPerBox": "ok|", "sizes": "ok|",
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
			"totalPairs": "ok|", "boxes": "ok|", "pairsPerBox": "ok|", "sizes": "ok|",
		}},
		// Коробки из итого frontend не пересчитывает и не очищает: by пустой.
		{"коробки = итого ÷ пар в коробке", "36-39 (2222)", "", "8", "16", map[string]string{
			"boxes": "fixed||посчитано: итого ÷ пар в коробке", "pairsPerBox": "ok|", "totalPairs": "ok|",
		}},
		{"размеры на коробку", "36-39 (2222)", "", "", "24", map[string]string{
			"boxes": "fixed||посчитано: итого ÷ пар в коробке", "pairsPerBox": "fixed||посчитано: пар по размерам на коробку",
			"totalPairs": "ok|",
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
		// Нулевая дробь (TOFA, BONAVI, LIFEXPERT) — целое.
		{"8.0", "8", StatusOK, "", 8},
		{"8.00", "8", StatusOK, "", 8},
		{"30.00", "30", StatusOK, "", 30},
		{"16,00", "16", StatusOK, "", 16},
		{"8.5", "", StatusAsk, "не удалось прочитать число", 0},
		{"1,000", "", StatusAsk, "не удалось прочитать число", 0},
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
	})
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
			})
			checkCell(t, "N1/sizes", findRow(t, result, "N1").Cells["sizes"], tc.want)
		})
	}
	// Сдвоенный размер «36-37» и рядом «12» — не «36 — 1, 37 — 2».
	paired := parseRows(t, [][]any{
		{"Артикул", "Наименование", "Размер", "", "Пар"},
		{"N2", "Туфли женские", "36-37", "12", 12},
	})
	checkCell(t, "N2/sizes", findRow(t, paired, "N2").Cells["sizes"], "|ask|в файле нет количества по размерам")
}

// «В файле» у размеров — по строке на каждый столбец, откуда они взяты: буква, заголовок, значение.
func TestParseSizesSource(t *testing.T) {
	text := parseRows(t, [][]any{
		{"Артикул", "Наименование", "Размерный ряд", "", "Пар"},
		{"S1", "Туфли женские", "36 37 38 39 40", "1 2 3 2 2", 10},
		{"S2", "Туфли женские", "36-40 (12221)", "", 8},
		{"S3", "Туфли женские", "", "", 8},
	})
	columns := parseRows(t, [][]any{
		{"Артикул", "Наименование", 36, 37, 38, "Пар"},
		{"S4", "Туфли женские", 1, "", 2, 3},
	})
	cases := []struct {
		result      *Result
		article     string
		want, value string
	}{
		{text, "S1", "C «Размерный ряд»: 36 37 38 39 40\nD (без заголовка): 1 2 3 2 2", "36-1, 37-2, 38-3, 39-2, 40-2"},
		{text, "S2", "C «Размерный ряд»: 36-40 (12221)", "36-1, 37-2, 38-2, 39-2, 40-1"},
		{text, "S3", "", ""},
		{columns, "S4", "C «36»: 1\nE «38»: 2", "36-1, 38-2"},
	}
	for _, tc := range cases {
		cell := findRow(t, tc.result, tc.article).Cells["sizes"]
		if cell.Source != tc.want || cell.Value != tc.value {
			t.Errorf("%s: источник %q, значение %q; ожидалось %q, %q", tc.article, cell.Source, cell.Value, tc.want, tc.value)
		}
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
	})
	if result.Sheet != "Sheet1" || len(result.Rows) != 3 {
		t.Fatalf("лист %q, строк %d", result.Sheet, len(result.Rows))
	}
	want := map[string]map[string]string{
		"A1": {"brand": "BONAVI|ok", "kind": "Кроссовки|fixed", "usage": "Летняя обувь|fixed", "gender": "Женский|fixed",
			"child": "Нет|fixed", "color": "Черный|fixed", "upper": "Натуральная кожа|fixed", "lining": "Текстиль|fixed",
			"sole": "Полиуретан|fixed", "sizes": "36-1, 37-2, 38-2, 39-2, 40-1|ok", "boxes": "1|ok", "pairsPerBox": "8|ok",
			"totalPairs": "8|ok"},
		"A2": {"kind": "Туфли|ok", "gender": "Женский|fixed", "color": "Синий|fixed", "upper": "|ask|какая кожа",
			"lining": "Искусственная кожа|fixed", "sole": "Термопластичный эластомер|fixed", "usage": "|pending",
			"sizes": "36-1, 37-2, 38-3, 39-2, 40-2|ok", "totalPairs": "10|ok"},
		"A3": {"brand": "|ask|марки нет в списке", "kind": "Ботинки|fixed", "gender": "Мужской|fixed", "color": "Коричневый|fixed",
			"upper": "|ask|составной", "sole": "|ask|составной", "sizes": "36-2, 37-2, 38-2, 39-2|ok", "totalPairs": "16|ok"},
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
	if row := findRow(t, result, "A3"); !slices.Equal(row.Cells["sole"].Options, []string{"Комбинированный", "Полимер", "Термопластичный эластомер"}) {
		t.Errorf("варианты подошвы %v", row.Cells["sole"].Options)
	}
	var pending []string
	for _, p := range result.Pending() {
		pending = append(pending, p.Field+":"+p.Source)
	}
	// «Туфли» и «Ботинки мужские» — по одному разу; марка, составные материалы, «кожа» и «Экокожа» (решена словарём) сюда не попадают.
	if !slices.Equal(pending, []string{"usage:Туфли", "usage:Ботинки мужские"}) {
		t.Errorf("Pending: %v", pending)
	}
}

func TestParseSizeColumns(t *testing.T) {
	result := parseRows(t, [][]any{
		{"Артикул", "Наименование", 36, 37, 38, 39, 40, "Пар"},
		{"B1", "Туфли женские", 1, 2, 2, 2, 1, 8},
		{"B2", "Туфли женские", "", 4, 4, "", "", 8},
	})
	checkCell(t, "B1", findRow(t, result, "B1").Cells["sizes"], "36-1, 37-2, 38-2, 39-2, 40-1|ok")
	checkCell(t, "B2", findRow(t, result, "B2").Cells["sizes"], "37-4, 38-4|ok")

	paired := parseRows(t, [][]any{
		{"Артикул", "36-37", "38-39", "40-41", "Пар"},
		{"C1", 2, 2, 2, 6},
	})
	checkCell(t, "C1", findRow(t, paired, "C1").Cells["sizes"], "36-37-2, 38-39-2, 40-41-2|ok")
}

func TestClassifyHeader(t *testing.T) {
	cases := map[string]string{
		"Материал подклада": "lining", "Lining Под-ка 内里": "lining",
		"Материал низа / подошвы": "sole", "Материал подошев": "sole", "Метод крепления подошвы": "",
		"Материал верх": "upper", "Матириал верх": "upper", "Upper Material Материал верха": "upper", "Материал верха КШП": "",
		"ТМ":        "brand",
		"Вид обуви": "kind", "Вид": "kind", "类型 ВИД": "kind", "Вид упаковки": "", "Вид продукции": "",
		"Сезон":              "season",
		"Кол-во пар в месте": "pairsPerBox", "Пар в одном месте": "pairsPerBox", "1 короб 箱": "pairsPerBox",
		"Кол-во мест": "boxes", "Мест": "boxes", "CTN 箱": "boxes",
		"Кол-во пар всего": "totalPairs", "Pairs 总双数": "totalPairs",
		"Количество": "quantity", "Кол-во": "quantity",
		"Количество пар каждого размера в 1 месте": "sizesText",
		// «pairs» — итого, только целым словом и не «на коробку»; на коробку — через «/» или «per».
		"PAIRS/CTN": "pairsPerBox", "pairs per carton": "pairsPerBox", "QTY/CTN": "pairsPerBox", "双数/箱": "pairsPerBox",
		"Pairs": "totalPairs", "Repairs": "",
		// Коробки — только «ctn», «ctns», «cartons» целым словом; номер, вес и объём коробки — не коробки.
		"CTNS": "boxes", "Cartons": "boxes", "CTN NO.": "", "ctn no": "", "G.W./CTN": "", "N.W./CTN": "", "MEAS/CTN": "",
		"Ctnr": "",
		// «Цвет подкладки» — не подкладка; «Изображение» — не пол («жен» внутри слова).
		"Цвет подкладки": "", "Цвет подошвы": "", "Изображение": "", "Пол (муж/жен/унисекс/дет)": "gender",
	}
	for header, want := range cases {
		if got := classifyHeader(header); got != want {
			t.Errorf("%q: %q, ожидалось %q", header, got, want)
		}
	}
}

// Строка под шапкой с пустым артикулом — подзаголовок, только если в ней не меньше двух полей (размеры тоже поле):
// строка раздела «Женская обувь» или «Сезон осень-зима» столбцов не даёт.
func TestSubHeader(t *testing.T) {
	for _, section := range []string{"Женская обувь", "Сезон осень-зима"} {
		l := findLayout([][]string{
			{"№", "Артикул", "Наименование", "Размер", "Пар"},
			{section},
			{"1", "A1", "Туфли женские", "36-40 (12221)", "8"},
		})
		if _, ok := l.columns["gender"]; ok {
			t.Errorf("%s: столбец пола %d", section, l.columns["gender"])
		}
		if _, ok := l.columns["season"]; ok {
			t.Errorf("%s: столбец сезона %d", section, l.columns["season"])
		}
	}
	// Одно поле и размеры — подзаголовок.
	sized := findLayout([][]string{
		{"Артикул", "Размеры", "", "", ""},
		{"", "36", "37", "38", "Пар"},
		{"A1", "1", "2", "1", "4"},
	})
	if sized.columns["totalPairs"] != 4 || len(sized.sizeCols) != 3 {
		t.Errorf("столбцы %v, размеры %v", sized.columns, sized.sizeCols)
	}

	// «Количество» объединённой ячейкой над «Кол-во мест | Пар в месте | Итого пар»: подзаголовок важнее.
	result := parseRows(t, [][]any{
		{"Артикул", "Наименование", "Размер", "Количество", "", ""},
		{"", "", "", "Кол-во мест", "Пар в месте", "Итого пар"},
		{"Q1", "Туфли женские", "36-40 (12221)", 2, 8, 16},
	})
	cells := findRow(t, result, "Q1").Cells
	for field, want := range map[string]string{"boxes": "2|ok", "pairsPerBox": "8|ok", "totalPairs": "16|ok"} {
		checkCell(t, "Q1/"+field, cells[field], want)
	}
	// Без «Итого пар» «Количество» не становится итого: его столбец — коробки.
	noTotal := parseRows(t, [][]any{
		{"Артикул", "Наименование", "Размер", "Количество", ""},
		{"", "", "", "Кол-во мест", "Пар в месте"},
		{"Q2", "Туфли женские", "36-40 (12221)", 2, 8},
	})
	cells = findRow(t, noTotal, "Q2").Cells
	for field, want := range map[string]string{"boxes": "2|ok", "pairsPerBox": "8|ok", "totalPairs": "16|fixed"} {
		checkCell(t, "Q2/"+field, cells[field], want)
	}
}

// Вторая подкладка — подошва, только если заголовки обоих столбцов одинаковые (GIOVANNI BRUNO: «Lining Под-ка» дважды).
func TestSecondLiningIsSole(t *testing.T) {
	cases := []struct {
		name    string
		headers []string
		sole    bool
	}{
		{"одинаковые", []string{"Артикул", "Lining Под-ка 内里", "Lining Под-ка 内里"}, true},
		{"материал и цвет", []string{"Артикул", "Материал подкладки", "Цвет подкладки"}, false},
		{"разные", []string{"Артикул", "Материал подкладки", "Подкладка стельки"}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			l := findLayout([][]string{tc.headers, {"A1", "текстиль", "RUBBER"}})
			_, sole := l.columns["sole"]
			if sole != tc.sole || l.columns["lining"] != 1 {
				t.Errorf("столбцы %v", l.columns)
			}
		})
	}
}

// «Количество» — итого пар (выгрузки 1С), но только если на листе нет столбца итого: он важнее, где бы ни стоял.
func TestParseQuantityColumn(t *testing.T) {
	only := parseRows(t, [][]any{
		{"Артикул", "Наименование", "Размер", "Количество"},
		{"Q1", "Туфли женские", "36-40 (12221)", "8.00"},
	})
	checkCell(t, "Q1/totalPairs", findRow(t, only, "Q1").Cells["totalPairs"], "8|ok")

	both := parseRows(t, [][]any{
		{"Артикул", "Количество", "Размер", "Общее кол-во пар"},
		{"Q2", 3, "36-40 (12221)", 8},
	})
	checkCell(t, "Q2/totalPairs", findRow(t, both, "Q2").Cells["totalPairs"], "8|ok")
}

// Вид обуви и сезон отдельными столбцами важнее наименования.
func TestParseKindSeasonColumns(t *testing.T) {
	result := parseRows(t, [][]any{
		{"Артикул", "Наименование", "Вид обуви", "Сезон", "Пол"},
		{"K1", "Обувь", "Кроссовки", "Летний", "жен"},
		{"K2", "Ботинки зимние", "", "", "жен"},
		{"K3", "Ботинки зимние", "Обувь", "FW24", "жен"},
		{"K4", "Обувь", "Обувь", "FW24", "жен"},
	})
	// Столбец не решился — решает наименование, если оно решается.
	k3 := findRow(t, result, "K3")
	checkCell(t, "K3/kind", k3.Cells["kind"], "Ботинки|fixed")
	checkCell(t, "K3/usage", k3.Cells["usage"], "Зимняя обувь|fixed")
	k4 := findRow(t, result, "K4")
	checkCell(t, "K4/kind", k4.Cells["kind"], "|pending")
	checkCell(t, "K4/usage", k4.Cells["usage"], "|pending")
	if k4.Cells["usage"].Source != "FW24" {
		t.Errorf("источник назначения %q", k4.Cells["usage"].Source)
	}
	k1 := findRow(t, result, "K1")
	checkCell(t, "K1/kind", k1.Cells["kind"], "Кроссовки|ok")
	checkCell(t, "K1/usage", k1.Cells["usage"], "Летняя обувь|fixed")
	k2 := findRow(t, result, "K2")
	checkCell(t, "K2/kind", k2.Cells["kind"], "Ботинки|fixed")
	checkCell(t, "K2/usage", k2.Cells["usage"], "Зимняя обувь|fixed")
}

// MADELLA: строка размеров на три ниже заголовка, между ними служебные строки без артикула; «Размер 35» — тоже размер.
func TestParseSizeRowBelowHeader(t *testing.T) {
	result := parseRows(t, [][]any{
		{"Артикул", "Наименование", "Количество пар каждого размера в 1 месте", "", "", "Кол-во мест"},
		{"", "", "pcs", "", "", ""},
		{},
		{"", "", 22, 23, 24, ""},
		{"M1", "Туфли женские", 1, 2, 1, 1},
	})
	checkCell(t, "M1/sizes", findRow(t, result, "M1").Cells["sizes"], "22-1, 23-2, 24-1|ok")

	prefixed := parseRows(t, [][]any{
		{"Артикул", "Размер 35", "Размер 36", "Размер 37", "Пар"},
		{"R1", 1, 2, 1, 4},
	})
	checkCell(t, "R1/sizes", findRow(t, prefixed, "R1").Cells["sizes"], "35-1, 36-2, 37-1|ok")
}

// GIOVANNI BRUNO: двухстрочный заголовок (размеры и количества в подзаголовке), подкладка дважды без подошвы — вторая
// это подошва, марка в столбце «Код товара».
func TestParseGiovanniBruno(t *testing.T) {
	result := parseRows(t, [][]any{
		{"№", "Код товара", "PICTURE", "Артикул", "COLOR", "Upper Material Материал верха", "Lining Под-ка 内里",
			"Lining Под-ка 内里", "Insole Стелька 膛底", "", "", "", "", "Quantity 订单 L999", ""},
		{"", "", "", "", "", "", "", "", "", 39, 40, 41, "1 короб 箱", "CTN 箱", "Pairs 总双数"},
		{1, "GIOVANNI BRUNO", "", "G1", "черный", "PU", "текстиль", "RUBBER", "", 2, 4, 2, 8, 2, 16},
		{2, "GIOVANNI BRUNO", "", "G2", "черный", "PU", "текстиль", "ЭВА", "", 1, 2, 1, 4, 1, 4},
	})
	if len(result.Rows) != 2 || !slices.Equal(result.Sheets, []string{"Sheet1"}) {
		t.Fatalf("строк %d, листы %v", len(result.Rows), result.Sheets)
	}
	g1 := findRow(t, result, "G1")
	for field, want := range map[string]string{
		"brand": "GIOVANNI BRUNO|ok", "lining": "Текстиль|fixed", "sizes": "39-2, 40-4, 41-2|ok",
		"boxes": "2|ok", "pairsPerBox": "8|ok", "totalPairs": "16|ok",
	} {
		checkCell(t, "G1/"+field, g1.Cells[field], want)
	}
	if source := g1.Cells["sole"].Source; source != "RUBBER" {
		t.Errorf("подошва из %q", source)
	}

	// Русские заголовки, под ними китайские: всё берётся из основной строки, китайская — не данные.
	zh := parseRows(t, [][]any{
		{"Артикул", "Цвет", "Материал верха", "Размер", "Кол-во коробок", "Пар в 1 коробке", "Общее кол-во пар"},
		{"款号", "颜色", "鞋面", "配码", "箱数", "单箱双数", "总双数"},
		{"Z1", "черный", "PU", "36-40 (12221)", 2, 8, 16},
	})
	if len(zh.Rows) != 1 {
		t.Fatalf("строк %d", len(zh.Rows))
	}
	z1 := findRow(t, zh, "Z1")
	for field, want := range map[string]string{"color": "Черный|fixed", "sizes": "36-1, 37-2, 38-2, 39-2, 40-1|ok", "boxes": "2|ok", "totalPairs": "16|ok"} {
		checkCell(t, "Z1/"+field, z1.Cells[field], want)
	}
}

// Farinni: количества к «36-37-38-39-40» в соседнем столбце без заголовка; TOFA: во втором столбце размеров.
func TestParseSizesQtyColumns(t *testing.T) {
	farinni := parseRows(t, [][]any{
		{"Артикул", "Наименование", "Размеры", "", "Пар"},
		{"F1", "Туфли женские", "36-37-38-39-40", "1 2 2 2 1", 8},
	})
	checkCell(t, "F1/sizes", findRow(t, farinni, "F1").Cells["sizes"], "36-1, 37-2, 38-2, 39-2, 40-1|ok")

	for _, order := range [][2]int{{2, 3}, {3, 2}} {
		header := []any{"Артикул", "Наименование", "", "", "Пар в коробе", "Количество"}
		row := []any{"T1", "Ботинки женские", "", "", 8, "16.00"}
		header[order[0]], row[order[0]] = "Размерная сетка", "112211"
		header[order[1]], row[order[1]] = "Размеры", "36-41"
		tofa := parseRows(t, [][]any{header, row})
		cells := findRow(t, tofa, "T1").Cells
		for field, want := range map[string]string{
			"sizes": "36-1, 37-1, 38-2, 39-2, 40-1, 41-1|ok", "boxes": "2|fixed|итого ÷ пар в коробке",
			"pairsPerBox": "8|ok", "totalPairs": "16|ok",
		} {
			checkCell(t, "T1/"+field, cells[field], want)
		}
	}
}

// Заказы двух клиентов на одном листе: клиент выбирается как лист «Sheet1 · код»; без выбора — лист «Sheet1»
// (первый клиент, коробки и итого — вопрос), он идёт в списке первым.
func TestParseClients(t *testing.T) {
	data := buildBook(t, [][]any{
		{"Артикул", "Код товара", "Цвет", "Материал верха", "Подкладка", "", "", "", "",
			"Quantity 订单 L999", "", "Quantity 订单 LS7721", ""},
		{"", "", "", "", "", 39, 40, 41, "1 короб 箱", "CTN 箱", "Pairs 总双数", "CTN 箱", "Pairs 总双数"},
		{"G1", "GIOVANNI BRUNO", "черный", "PU", "текстиль", 2, 2, "", 4, 1, 4, 3, 12},
	})
	parse := func(sheet string) (*Result, error) {
		return Parse(bytes.NewReader(data), int64(len(data)), "заказ.xlsx", sheet)
	}
	auto, err := parse("")
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(auto.Sheets, []string{"Sheet1", "Sheet1 · L999", "Sheet1 · LS7721"}) || auto.Sheet != "Sheet1" {
		t.Fatalf("листы %v, лист %q", auto.Sheets, auto.Sheet)
	}
	cells := findRow(t, auto, "G1").Cells
	for field, want := range map[string]string{
		"boxes":      "1|ask|в файле заказы нескольких клиентов (L999, LS7721): выберите лист с нужным клиентом",
		"totalPairs": "4|ask|нескольких клиентов", "sizes": "39-2, 40-2|ok", "pairsPerBox": "4|ok", "brand": "GIOVANNI BRUNO|ok",
	} {
		checkCell(t, "auto/"+field, cells[field], want)
	}

	second, err := parse("Sheet1 · LS7721")
	if err != nil {
		t.Fatal(err)
	}
	if second.Sheet != "Sheet1 · LS7721" || !slices.Equal(second.Sheets, auto.Sheets) {
		t.Fatalf("листы %v, лист %q", second.Sheets, second.Sheet)
	}
	cells = findRow(t, second, "G1").Cells
	for field, want := range map[string]string{
		"boxes": "3|ok", "totalPairs": "12|ok", "sizes": "39-2, 40-2|ok", "pairsPerBox": "4|ok",
	} {
		checkCell(t, "LS7721/"+field, cells[field], want)
	}
	if cells["boxes"].Note != "" || cells["totalPairs"].Note != "" {
		t.Errorf("заметки при выбранном клиенте: %q %q", cells["boxes"].Note, cells["totalPairs"].Note)
	}

	// Имя листа без клиента (сохранено до разделения) — как без выбора.
	real, err := parse("Sheet1")
	if err != nil {
		t.Fatal(err)
	}
	checkCell(t, "Sheet1/boxes", findRow(t, real, "G1").Cells["boxes"], "1|ask|нескольких клиентов")
	if real.Sheet != "Sheet1" {
		t.Errorf("лист %q", real.Sheet)
	}

	var validation *service.ValidationError
	if _, err := parse("Sheet1 · X1"); !errors.As(err, &validation) || validation.Field != "sheet" {
		t.Errorf("неизвестный клиент: %v", err)
	}

	// Коды клиентов повторяются — лист не делится: обычный лист, вопрос про нескольких клиентов остаётся.
	same := buildBook(t, [][]any{
		{"Артикул", "Код товара", "Цвет", "", "", "", "Quantity 订单 L999", "", "Quantity 订单 L999", ""},
		{"", "", "", 39, 40, "1 короб 箱", "CTN 箱", "Pairs 总双数", "CTN 箱", "Pairs 总双数"},
		{"G1", "GIOVANNI BRUNO", "черный", 2, 2, 4, 1, 4, 3, 12},
	})
	dup, err := Parse(bytes.NewReader(same), int64(len(same)), "заказ.xlsx", "")
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(dup.Sheets, []string{"Sheet1"}) || dup.Sheet != "Sheet1" {
		t.Fatalf("повтор кодов: листы %v, лист %q", dup.Sheets, dup.Sheet)
	}
	checkCell(t, "повтор/boxes", findRow(t, dup, "G1").Cells["boxes"], "1|ask|нескольких клиентов")
	if _, err := Parse(bytes.NewReader(same), int64(len(same)), "заказ.xlsx", "Sheet1 · L999"); !errors.As(err, &validation) {
		t.Errorf("повтор кодов, лист с клиентом: %v", err)
	}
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
			_, err := Parse(bytes.NewReader(tc.data), int64(len(tc.data)), tc.fileName, tc.sheet)
			var validation *service.ValidationError
			if !errors.As(err, &validation) || validation.Field != tc.field {
				t.Fatalf("ошибка %v, ожидалась проверка поля %s", err, tc.field)
			}
		})
	}
	// Ровно 200 столбцов — ещё можно.
	edge := buildBook(t, [][]any{wideRow(200), {"A1"}})
	if _, err := Parse(bytes.NewReader(edge), int64(len(edge)), "заказ.xlsx", ""); err != nil {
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
		"Материал подошвы", "Высота каблука", "Размерный ряд", "Количество коробок", "Количество пар в одной коробке", "Итого пар",
		"Знак обращения на рынке", "Знак соответствия",
		"Документ соответствия", "Компания-производитель", "Категория (КП ВЭД)", "ТН ВЭД по размерам", "GPC"}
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
	result, err := Parse(bytes.NewReader(data), int64(len(data)), "маркировки.xlsx", "")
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
			result, err := Parse(bytes.NewReader(data), int64(len(data)), name, "")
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

// Cell.From — откуда значение: столбец файла (вид, пол и назначение — из наименования, если их столбца нет или он
// пуст или не решился), «по полу, …» у детской обуви, клиент у коробок и итого; не из файла — пусто.
func TestParseCellFrom(t *testing.T) {
	name := "B «Наименование»"
	plain := parseRows(t, [][]any{
		{"Артикул", "Наименование", "", "Количество", "Размер", "Подкладка", "Сезон", "Вид обуви"},
		{"A1", "Ботинки женские зимние", "GIOVANNI BRUNO", 8, "36-40 (12221)", "текстиль", "FW24", ""},
		{"A2", "Обувь", "GIOVANNI BRUNO", 8, "36-40 (12221)", "текстиль", "Летний", "Кроссовки"},
		{"A3", "Обувь непонятная", "GIOVANNI BRUNO", 8, "36-40 (12221)", "текстиль", "", "Обувь"},
	})
	data := buildBook(t, [][]any{
		{"Артикул", "Код товара", "Цвет", "Материал верха", "Подкладка", "", "", "", "",
			"Quantity 订单 L999", "", "Quantity 订单 LS7721", ""},
		{"", "", "", "", "", 39, 40, 41, "1 короб 箱", "CTN 箱", "Pairs 总双数", "CTN 箱", "Pairs 总双数"},
		{"G1", "GIOVANNI BRUNO", "черный", "PU", "текстиль", 2, 2, "", 4, 1, 4, 3, 12},
	})
	client, err := Parse(bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "Sheet1 · LS7721")
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		result         *Result
		article, field string
		want           string
	}{
		{plain, "A1", "kind", name},
		{plain, "A1", "brand", "C (без заголовка)"},
		{plain, "A1", "gender", name},
		{plain, "A1", "child", "по полу, " + name},
		{plain, "A1", "usage", name}, // «FW24» не решился — назначение из наименования
		{plain, "A1", "totalPairs", "D «Количество»"},
		{plain, "A1", "lining", "F «Подкладка»"},
		{plain, "A1", "sizes", ""},
		{plain, "A1", "boxes", ""},
		{plain, "A1", "color", ""},
		{plain, "A2", "kind", "H «Вид обуви»"},
		{plain, "A2", "usage", "G «Сезон»"},
		{plain, "A3", "kind", "H «Вид обуви»"}, // не решился ни столбцом, ни наименованием — остаётся столбец
		{plain, "A3", "usage", name},           // столбец пуст — текст из наименования
		{plain, "A3", "child", name},           // пол не определён — вопрос, не «по полу», только столбец
		{client, "G1", "brand", "B «Код товара»"},
		{client, "G1", "boxes", "L «CTN 箱», клиент LS7721"},
		{client, "G1", "totalPairs", "M «Pairs 总双数», клиент LS7721"},
		{client, "G1", "pairsPerBox", "I «1 короб 箱»"},
		{client, "G1", "upper", "D «Материал верха»"},
	}
	for _, tc := range cases {
		if got := findRow(t, tc.result, tc.article).Cells[tc.field].From; got != tc.want {
			t.Errorf("%s/%s: from %q, ожидалось %q", tc.article, tc.field, got, tc.want)
		}
	}
}

// Apply (ответ ИИ) сохраняет источник и подпись столбца ячейки.
func TestApplyKeepsFrom(t *testing.T) {
	result := &Result{Rows: []Row{{SourceRow: 2, Cells: map[string]Cell{
		"kind": {Source: "Обувь", From: "B «Наименование»", Status: StatusPending},
	}}}}
	result.Apply("kind", "обувь", Cell{Value: "Ботинки", Status: StatusAI, By: "deepseek"})
	got := result.Rows[0].Cells["kind"]
	if got.Value != "Ботинки" || got.Source != "Обувь" || got.From != "B «Наименование»" {
		t.Errorf("после Apply: %+v", got)
	}
}

// articleRows — строки только с артикулом и маркой (марка — текст из файла, значение пусто).
func articleRows(brand string, articles ...string) []Row {
	var rows []Row
	for i, article := range articles {
		rows = append(rows, Row{SourceRow: i + 2, Cells: map[string]Cell{
			"article": {Source: article, Value: article, Status: StatusOK, From: "A «Артикул»"},
			"brand":   {Source: brand, Status: StatusAsk},
		}})
	}
	return rows
}

func TestAskArticles(t *testing.T) {
	// Реальный пример: в столбце артикула поставщика у одного артикула приписана марка.
	t.Run("лишнее слово при большинстве без пробела", func(t *testing.T) {
		rows := articleRows("", "17-BME27-50-108", "17-BMO7-12-701 Lukme", "17-BMY6-57-308", "")
		askArticles(rows)
		for i, row := range rows {
			if cell := row.Cells["article"]; i != 1 && cell.Status != StatusOK {
				t.Errorf("строка %d: %+v, вопроса быть не должно", i, cell)
			}
		}
		cell := rows[1].Cells["article"]
		if cell.Status != StatusAsk || cell.Value != "17-BMO7-12-701 Lukme" || cell.Source != "17-BMO7-12-701 Lukme" ||
			cell.From != "A «Артикул»" || !slices.Equal(cell.Options, []string{"17-BMO7-12-701"}) || cell.Note != "в артикуле лишнее: «Lukme»?" {
			t.Fatalf("вопрос по артикулу: %+v", cell)
		}
	})
	t.Run("у всех артикулов пробел", func(t *testing.T) {
		rows := articleRows("", "A 1", "B 2", "C 3", "")
		askArticles(rows)
		for _, row := range rows {
			if cell := row.Cells["article"]; cell.Status != StatusOK {
				t.Errorf("вопроса быть не должно: %+v", cell)
			}
		}
	})
	t.Run("пустые не считаются", func(t *testing.T) {
		// Непустых 3: два с одним словом — большинство, хотя пустых больше.
		rows := articleRows("", "A1", "A2", "B 3", "", " ", "")
		askArticles(rows)
		if cell := rows[2].Cells["article"]; cell.Status != StatusAsk || !slices.Equal(cell.Options, []string{"B"}) {
			t.Fatalf("вопрос по артикулу: %+v", cell)
		}
	})
	t.Run("марка отдельным словом при большинстве с пробелами", func(t *testing.T) {
		rows := articleRows("Lukme", "17 BME27", "LUKME 17 BMO7", "17 BMY6")
		askArticles(rows)
		cell := rows[1].Cells["article"]
		if cell.Status != StatusAsk || !slices.Equal(cell.Options, []string{"17 BMO7"}) || cell.Note != "в артикуле лишнее: «LUKME»?" {
			t.Fatalf("вопрос по артикулу: %+v", cell)
		}
		for _, i := range []int{0, 2} {
			if cell := rows[i].Cells["article"]; cell.Status != StatusOK {
				t.Errorf("строка %d: %+v, вопроса быть не должно", i, cell)
			}
		}
	})
	t.Run("марка по значению", func(t *testing.T) {
		rows := articleRows("lukme shoes", "A1", "A2 Lukme")
		rows[1].Cells["brand"] = Cell{Source: "lukme shoes", Value: "Lukme", Status: StatusFixed}
		askArticles(rows)
		if cell := rows[1].Cells["article"]; cell.Status != StatusAsk || !slices.Equal(cell.Options, []string{"A2"}) {
			t.Fatalf("вопрос по артикулу: %+v", cell)
		}
	})
	t.Run("марка внутри слова и короткая марка", func(t *testing.T) {
		for brand, articles := range map[string][]string{"BM": {"17-BMO7", "17-BME2", "17-BMY6"}, "B": {"17 BMO7", "B 17", "17 X"}} {
			rows := articleRows(brand, articles...)
			askArticles(rows)
			for _, row := range rows {
				if cell := row.Cells["article"]; cell.Status != StatusOK {
					t.Errorf("марка %q: %+v, вопроса быть не должно", brand, cell)
				}
			}
		}
	})
}

// Разбор файла: вопрос по артикулу ставит сам Parse.
func TestParseAsksArticle(t *testing.T) {
	result := parseRows(t, [][]any{
		{"Артикул", "Марка"},
		{"17-BME27-50-108", "Lukme"},
		{"17-BMO7-12-701 Lukme", "Lukme"},
		{"17-BMY6-57-308", "Lukme"},
	})
	cell := findRow(t, result, "17-BMO7-12-701 Lukme").Cells["article"]
	if cell.Status != StatusAsk || !slices.Equal(cell.Options, []string{"17-BMO7-12-701"}) {
		t.Fatalf("вопрос по артикулу: %+v", cell)
	}
	if cell := findRow(t, result, "17-BME27-50-108").Cells["article"]; cell.Status != StatusOK {
		t.Fatalf("вопроса быть не должно: %+v", cell)
	}
}
