package marking

import (
	"slices"
	"strings"
	"testing"
)

// Код коробки у кода: коды по порядку, в коробку — «Пар в коробке»; без него — поровну на «Коробок» (вверх); лишние —
// в последнюю коробку; нет номера строки или коробок — пусто.
func TestCodesLinesBoxes(t *testing.T) {
	codes := []string{"a", "b", "c", "d", "e"}
	boxesOf := func(boxNo int64, boxes, perBox string) []string {
		row := Row{BoxNo: boxNo, Cells: map[string]Cell{"boxes": okCell(boxes, boxes), "pairsPerBox": okCell(perBox, perBox)}}
		var got []string
		for _, line := range codesLines(row, codes) {
			got = append(got, line[0])
		}
		return got
	}
	for _, c := range []struct {
		boxNo         int64
		boxes, perBox string
		want          []string
	}{
		{15271, "3", "2", []string{"15271-003-001", "15271-003-001", "15271-003-002", "15271-003-002", "15271-003-003"}},
		{15271, "2", "", []string{"15271-002-001", "15271-002-001", "15271-002-001", "15271-002-002", "15271-002-002"}},
		{15271, "2", "2", []string{"15271-002-001", "15271-002-001", "15271-002-002", "15271-002-002", "15271-002-002"}},
		{15271, "", "2", []string{"", "", "", "", ""}},
		{0, "2", "2", []string{"", "", "", "", ""}},
	} {
		if got := boxesOf(c.boxNo, c.boxes, c.perBox); !slices.Equal(got, c.want) {
			t.Errorf("%d, коробок %q, пар %q: %v, ждали %v", c.boxNo, c.boxes, c.perBox, got, c.want)
		}
	}
}

// Коды логиста в файле кодов: только его коды, но номер коробки — сквозной по всем кодам строки (коды 3–4 из 6 при 2
// в коробке — коробка -002, а не -001); его кодов нет или они не из этой строки — пусто.
func TestCargoLinesBoxes(t *testing.T) {
	row := Row{BoxNo: 15271, Cells: map[string]Cell{"article": okCell("A5", "A5"), "boxes": okCell("3", "3"), "pairsPerBox": okCell("2", "2")}}
	all := codesLines(row, []string{"c1", "c2", "c3", "c4", "c5", "c6"})
	for _, c := range []struct {
		name string
		own  []string
		want [][]string
	}{
		{"коды 3–4", []string{"c3", "c4"}, [][]string{{"15271-003-002", "A5", "c3"}, {"15271-003-002", "A5", "c4"}}},
		{"коды 2 и 6", []string{"c6", "c2"}, [][]string{{"15271-003-001", "A5", "c2"}, {"15271-003-003", "A5", "c6"}}},
		{"нет кодов", nil, [][]string{}},
		{"чужие коды", []string{"x1"}, [][]string{}},
	} {
		if got := cargoLines(slices.Clone(all), c.own); !slices.EqualFunc(got, c.want, slices.Equal) {
			t.Errorf("%s: %v, ждали %v", c.name, got, c.want)
		}
	}
}

// Код маркировки: 31 знак — «01», GTIN из 14 цифр с верной контрольной цифрой GS1, «21», 13 знаков серийного номера из
// алфавита; у одной строки GTIN общий, серийные номера разные.
func TestMarkingCode(t *testing.T) {
	for digits, want := range map[string]string{"0460123456789": "3", "0000000000000": "0", "1234567890123": "1"} {
		if got := gs1Check(digits); got != want {
			t.Errorf("контрольная цифра %s: %s, ждали %s", digits, got, want)
		}
	}
	gtin, err := markingGTIN()
	if err != nil {
		t.Fatal(err)
	}
	if len(gtin) != 14 || strings.Trim(gtin, "0123456789") != "" || gs1Check(gtin[:13]) != gtin[13:] {
		t.Fatalf("GTIN %q", gtin)
	}
	seen := map[string]bool{}
	for range 2000 {
		code, err := markingCode(gtin)
		if err != nil {
			t.Fatal(err)
		}
		serial := code[18:]
		if len(code) != 31 || code[:2] != "01" || code[2:16] != gtin || code[16:18] != "21" ||
			strings.Trim(serial, serialAlphabet) != "" || len(serial) != 13 {
			t.Fatalf("код %q", code)
		}
		if seen[code] {
			t.Fatalf("повтор %q", code)
		}
		seen[code] = true
	}
}

// Имя файла кодов — по артикулам строк: один — «артикул.xlsx», повторы один раз, больше трёх — «и ещё N»; без
// артикулов — запасное имя; недопустимые в имени файла символы и кавычки — «_».
func TestCodesFileName(t *testing.T) {
	row := func(article string) Row { return Row{Cells: map[string]Cell{"article": {Value: article}}} }
	cases := []struct {
		name string
		rows []Row
		want string
	}{
		{"один артикул", []Row{row(" 12F2-2-1105 ")}, "12F2-2-1105.xlsx"},
		{"без артикула", []Row{row("")}, "строка-5.xlsx"},
		{"повтор артикула (размеры)", []Row{row("A1"), row("A1"), row("B2")}, "A1, B2.xlsx"},
		{"больше трёх", []Row{row("A1"), row("B2"), row("C3"), row("D4"), row("E5")}, "A1, B2, C3 и ещё 2.xlsx"},
		{"недопустимые символы", []Row{row(`AB/12:"x".`)}, "AB_12__x_.xlsx"},
	}
	for _, c := range cases {
		if got := codesFileName(c.rows, "строка-5.xlsx"); got != c.want {
			t.Errorf("%s: codesFileName = %q, want %q", c.name, got, c.want)
		}
	}
}
