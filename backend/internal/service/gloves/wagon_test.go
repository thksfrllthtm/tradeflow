package gloves

import (
	"fmt"
	"strings"
	"testing"

	"github.com/shopspring/decimal"
)

func wagonGL60(t *testing.T) Wagon {
	t.Helper()
	file := readTestdata(t, "wagon_gl60.xls")
	wagon, err := ParseWagon(file, file.Size(), "перчатки вагон-2026.12.16xls.XLS")
	if err != nil {
		t.Fatal(err)
	}
	return wagon
}

func lineText(line WagonLine) string {
	return fmt.Sprintf("%s %s %s %s", line.Group, line.Places, line.Pairs, line.GrossKg)
}

// Настоящий файл вагона партии GL-60; «итого» в нём — формулы.
func TestParseWagonGL60(t *testing.T) {
	wagon := wagonGL60(t)
	want := []string{"coated 500 309600 15200", "cotton 422 261200 11110", "rubber 280 112000 10640", "leather 250 30000 7950"}
	if len(wagon.Lines) != len(want) {
		t.Fatalf("строки: %+v", wagon.Lines)
	}
	for i, line := range wagon.Lines {
		if lineText(line) != want[i] {
			t.Errorf("строка %d: %s, ждали %s", i+1, lineText(line), want[i])
		}
	}
	if !strings.Contains(wagon.Lines[1].Name, "线手套") {
		t.Errorf("название: %q", wagon.Lines[1].Name)
	}
	if wagon.Total == nil || lineText(*wagon.Total) != " 1452 712800 44900" {
		t.Errorf("итого: %+v", wagon.Total)
	}
}

// .xlsx, незнакомая группа, «итого» без посчитанных формул; строки после «итого» не читаются.
func TestParseWagonXLSX(t *testing.T) {
	file := detailBook(t, [][]any{
		{"№", "Наименование / 品名", "Кол-во мест/件数", "双数", "Вес брутто / 毛重"},
		{1, "挂胶线手套", 5, "1,200", 100.5},
		{2, "一次性手套", 1, 10, 2},
		{nil, "全部", nil, nil, nil},
		{3, "乳胶手套", 9, 9, 9},
	}, nil)
	wagon, err := ParseWagon(file, file.Size(), "вагон.xlsx")
	if err != nil {
		t.Fatal(err)
	}
	if len(wagon.Lines) != 2 || lineText(wagon.Lines[0]) != "coated 5 1200 100.5" || lineText(wagon.Lines[1]) != " 1 10 2" || wagon.Total != nil {
		t.Errorf("вагон: %+v", wagon)
	}
}

func TestParseWagonErrors(t *testing.T) {
	for want, rows := range map[string][][]any{
		"«件数»":         {{"品名", "双数", "毛重"}},
		"«毛重»":         {{"品名", "件数", "双数"}},
		"нет строк":    {{"品名", "件数", "双数", "毛重"}},
		"нужно число,": {{"品名", "件数", "双数", "毛重"}, {"乳胶手套", "много", 1, 1}},
	} {
		file := detailBook(t, rows, nil)
		if _, err := ParseWagon(file, file.Size(), "вагон.xlsx"); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", want, err)
		}
	}
	if _, err := ParseWagon(strings.NewReader("текст"), 10, "вагон.xls"); err == nil {
		t.Error("битый .xls прочитан")
	}
}

// checkRowsGL60 — строки партии GL-60 с их кодами.
func checkRowsGL60(t *testing.T) []CheckRow {
	t.Helper()
	file := readTestdata(t, "detail_gl60.xlsx")
	detail, err := ParseDetail(file, file.Size())
	if err != nil {
		t.Fatal(err)
	}
	codes := []string{"4015190000", "6116102000", "6116102000", "6116990000", "6116990000", "6116990000", "6116990000", "6116990000", "6116990000",
		"6116990000", "6116102000", "6116108000", "4203291000", "4203291000", "4203291000"}
	rows := make([]CheckRow, len(detail.Rows))
	for i, row := range detail.Rows {
		rows[i] = CheckRow{Code: codes[i], Places: row.Places, Pairs: row.Pairs, GrossKg: row.GrossKg}
	}
	return rows
}

func TestCheck(t *testing.T) {
	for _, tc := range []struct {
		name string
		edit func(rows []CheckRow, wagon *Wagon)
		want []string
	}{
		{"всё сходится", func([]CheckRow, *Wagon) {}, nil},
		{"нет «итого» — сумма строк вагона", func(_ []CheckRow, wagon *Wagon) { wagon.Total = nil }, nil},
		{"другие места", func(rows []CheckRow, _ *Wagon) { rows[0].Places = decimal.NewFromInt(278) }, []string{
			"Итого мест: в файле поставщика 1450, в файле вагона 1452",
			"Группа 乳胶手套: мест в файле поставщика 278, в файле вагона 280"}},
		{"не тот код", func(rows []CheckRow, _ *Wagon) { rows[3].Code = "6116102000" }, []string{
			"Группа 挂胶手套: мест в файле поставщика 522, в файле вагона 500",
			"Группа 挂胶手套: пар в файле поставщика 322800, в файле вагона 309600",
			"Группа 挂胶手套: кг брутто в файле поставщика 15750, в файле вагона 15200",
			"Группа 线手套: мест в файле поставщика 400, в файле вагона 422",
			"Группа 线手套: пар в файле поставщика 248000, в файле вагона 261200",
			"Группа 线手套: кг брутто в файле поставщика 10560, в файле вагона 11110"}},
		{"нет кода и код без группы", func(rows []CheckRow, _ *Wagon) { rows[0].Code, rows[12].Code = "", "3926200000" }, []string{
			"Группа 乳胶手套: мест в файле поставщика 0, в файле вагона 280",
			"Группа 乳胶手套: пар в файле поставщика 0, в файле вагона 112000",
			"Группа 乳胶手套: кг брутто в файле поставщика 0, в файле вагона 10640",
			"Группа 电焊手套: мест в файле поставщика 200, в файле вагона 250",
			"Группа 电焊手套: пар в файле поставщика 19200, в файле вагона 30000",
			"Группа 电焊手套: кг брутто в файле поставщика 5700, в файле вагона 7950",
			"Код 3926200000 не относится ни к одной группе файла вагона (строк: 1)",
			"У 1 строки не выбран код — сверка по группам неполная"}},
		{"незнакомая группа вагона", func(_ []CheckRow, wagon *Wagon) {
			wagon.Lines = append(wagon.Lines, WagonLine{Name: "一次性手套"})
		}, []string{"Группа «一次性手套» файла вагона не распознана"}},
	} {
		rows, wagon := checkRowsGL60(t), wagonGL60(t)
		tc.edit(rows, &wagon)
		got, err := Check(rows, wagon)
		if err != nil || got == nil || strings.Join(got, "\n") != strings.Join(tc.want, "\n") {
			t.Errorf("%s:\n%s", tc.name, strings.Join(got, "\n"))
		}
	}
}
