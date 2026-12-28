package nct

import (
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/xuri/excelize/v2"
)

// Сверка с образцом: строки № 10–13 инвойса 357-72 (строки Excel 11–14) дают то, что сотрудник записал в четыре
// строки листа Import шаблона, с двумя отличиями: без кириллических двойников в латинице (в шаблон они попали
// копированием из инвойса) и с производителем в наименовании целиком, с формой собственности («… CO., LTD.»), —
// иначе автомодерация НКТ не находит в наименовании производителя из поля «Наименование производителя».
// Страна и единица в шаблоне — названиями, в заявку уходят коды из справочников шаблона.
func TestFieldsMatchTemplateSample(t *testing.T) {
	invoice, err := os.ReadFile("testdata/invoice-357-72.xlsx")
	if err != nil {
		t.Fatal(err)
	}
	rows, err := ReadInvoice(invoice, Mapping{HeaderRow: 1, Name: 3, HSCode: 2, Manufacturer: 14})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 42 {
		t.Fatalf("строк %d, ожидалось 42 (строка «итого» пропущена)", len(rows))
	}

	template, err := excelize.OpenFile("testdata/template-357-72.xlsx")
	if err != nil {
		t.Fatal(err)
	}
	defer template.Close()
	sheet, _ := template.GetRows("Import")
	codes, expected := sheet[0], sheet[4:8]
	countries := dictionary(t, template, "Страна происхождения")
	units := dictionary(t, template, "Единица измерения")

	settings := DefaultSettings()
	for i, want := range expected {
		source := rows[9+i] // № 10 — десятая строка товаров
		if source.Row != 11+i {
			t.Fatalf("строка Excel %d, ожидалась %d", source.Row, 11+i)
		}
		fields := BuildFields(source.InvoiceRow, settings, units[strings.ToUpper(settings.MeasureUnit)])
		fields.OKTRU = "1068-0010-0001-100042624" // ОКТРУ подтверждает человек; здесь — его выбор из шаблона
		got := map[string]string{
			"oktru": fields.OKTRU, "name_ru": fields.NameRu, "name_kk": fields.NameKk, "short_name_ru": fields.ShortNameRu,
			"country": fields.Country, "measure_unit": fields.MeasureUnit, "quantity": fields.Quantity,
			"tnved": fields.TNVED, "a4282e5d": fields.Manufacturer,
		}
		for column, code := range codes {
			value := ""
			if column < len(want) {
				// В шаблоне производитель записан с пробелом в начале — пробелы по краям не сравниваем.
				value = Latinize(strings.TrimSpace(want[column]))
			}
			if code == "name_ru" || code == "name_kk" || code == "short_name_ru" {
				value += " CO., LTD." // в шаблоне форма собственности отрезана
			}
			if code == "error_message" {
				continue
			}
			if got[code] != value {
				t.Errorf("строка %d, %s: получено %q, в шаблоне %q", source.Row, code, got[code], value)
			}
		}

		body := RequestBody(fields, countries[strings.ToUpper(fields.Country)], units[strings.ToUpper(fields.MeasureUnit)])
		wantBody := ProductRequest{OKTRU: "1068-0010-0001-100042624", AutoPublication: true, Attributes: []Attribute{
			{Code: "name_ru", Value: "Сменная часть для ручного инструмента: Сверло SHENZHEN JASIC TECHNOLOGY CO., LTD."},
			{Code: "name_kk", Value: "Сменная часть для ручного инструмента: Сверло SHENZHEN JASIC TECHNOLOGY CO., LTD."},
			{Code: "short_name_ru", Value: "Сменная часть для ручного инструмента: Сверло SHENZHEN JASIC TECHNOLOGY CO., LTD."},
			{Code: "country", Value: "CN"},
			{Code: "tnved", Value: "8207509000"},
			{Code: "measure", Attributes: []Attribute{{Code: "measure_unit", Value: "796"}, {Code: "quantity", Value: "796"}}},
			{Code: "a4282e5d", Value: "SHENZHEN JASIC TECHNOLOGY CO., LTD."},
		}}
		if !reflect.DeepEqual(body, wantBody) {
			t.Errorf("строка %d: тело заявки\n%+v\nожидалось\n%+v", source.Row, body, wantBody)
		}
	}
}

// dictionary — название (в верхнем регистре) → код из листа справочника шаблона.
func dictionary(t *testing.T, book *excelize.File, sheet string) map[string]string {
	t.Helper()
	rows, err := book.GetRows(sheet)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	for _, row := range rows[1:] {
		if len(row) >= 3 {
			out[strings.ToUpper(row[2])] = row[0]
		}
	}
	return out
}

func TestRussianName(t *testing.T) {
	for in, want := range map[string]string{
		"Сменная часть для ручного инструмента: Сверло / 钻头": "Сменная часть для ручного инструмента: Сверло",
		"Таль подъемная механическая ручная, цепная ":        "Таль подъемная механическая ручная, цепная",
		"Ключ 1/2 дюйма / 扳手": "Ключ 1/2 дюйма",
		"Труба 3/4":           "Труба 3/4",
	} {
		if got := RussianName(in); got != want {
			t.Errorf("%q → %q, ожидалось %q", in, got, want)
		}
	}
}

// Кириллические двойники в латинском тексте (инвойс 357-72: «TECНNOLOGY СО.» с русскими Н, С, О) — НКТ не
// находит бренд в наименовании. Русские слова не трогаем.
func TestLatinize(t *testing.T) {
	for in, want := range map[string]string{
		"SHENZHEN JASIC TECНNOLOGY СО., LTD.": "SHENZHEN JASIC TECHNOLOGY CO., LTD.",
		"Сменная часть для ручного инструмента: Сверло SHENZHEN JASIC TECНNOLOGY": "Сменная часть для ручного инструмента: Сверло SHENZHEN JASIC TECHNOLOGY",
		"Ningbо Tools":  "Ningbo Tools", // строчная «о» кириллицей
		"Набор бит":     "Набор бит",
		"Сверло НСС":    "Сверло НСС", // текст русский: слово из одних двойников не трогаем
		"ООО Ромашка":   "ООО Ромашка",
		"ACME Групп":    "ACME Групп", // в «Групп» есть буквы без латинских двойников
		"Bлок питания":  "Bлок питания",
		"Труба 3/4, 1м": "Труба 3/4, 1м",
		"":              "",
	} {
		if got := Latinize(in); got != want {
			t.Errorf("%q → %q, ожидалось %q", in, got, want)
		}
	}
}

func TestSplitManufacturer(t *testing.T) {
	cases := []struct{ in, name, country string }{
		{` "SHENZHEN JASIC TECНNOLOGY СО., LTD.", Китай`, "SHENZHEN JASIC TECНNOLOGY СО., LTD.", "Китай"},
		{`«Ningbo Co., Ltd», Китай`, "Ningbo Co., Ltd", "Китай"},
		{`Ningbo Tools Co., Ltd, Китай`, "Ningbo Tools Co., Ltd", "Китай"},
		{`Ningbo`, "Ningbo", ""},
		// инвойс US-04: страна только в шапке, в колонке — название с формой собственности после запятой
		{`Huairen Tuоbo Рorcelain IndustryCo., Ltd.`, "Huairen Tuоbo Рorcelain IndustryCo., Ltd.", ""},
		{`Ningbo Tools Co., LTD`, "Ningbo Tools Co., LTD", ""},
		{`Ningbo Tools Co., Ltd., Китай`, "Ningbo Tools Co., Ltd.", "Китай"},
		{`Ромашка, ТОО`, "Ромашка, ТОО", ""},
	}
	for _, c := range cases {
		if name, country := splitManufacturer(c.in); name != c.name || country != c.country {
			t.Errorf("%q → %q, %q", c.in, name, country)
		}
	}
}

func TestBuildFieldsWithoutManufacturer(t *testing.T) {
	f := BuildFields(InvoiceRow{Name: "Замок висячий / 巨形锁", HSCode: "8301 100 000"}, DefaultSettings(), "796")
	if f.NameRu != "Замок висячий" || f.TNVED != "8301100000" || f.Quantity != "796" || f.MeasureUnit != "Штука" {
		t.Fatalf("%+v", f)
	}
}

// Страны в ячейке производителя нет — Китай написанием справочника; есть — остаётся из инвойса.
func TestBuildFieldsDefaultCountry(t *testing.T) {
	for _, c := range []struct{ manufacturer, country string }{
		{"", "КИТАЙ"},
		{"Huairen Porcelain Co., Ltd.", "КИТАЙ"},
		{`"SHENZHEN JASIC CO., LTD."`, "КИТАЙ"},
		{`"SHENZHEN JASIC CO., LTD.", Вьетнам`, "Вьетнам"},
		{"ООО Ромашка, Россия", "Россия"},
	} {
		if got := BuildFields(InvoiceRow{Name: "Сверло", Manufacturer: c.manufacturer}, DefaultSettings(), "796").Country; got != c.country {
			t.Errorf("%q: страна %q, ожидалась %q", c.manufacturer, got, c.country)
		}
	}
}

func TestReadInvoicePickedRows(t *testing.T) {
	invoice, err := os.ReadFile("testdata/invoice-357-72.xlsx")
	if err != nil {
		t.Fatal(err)
	}
	rows, err := ReadInvoice(invoice, Mapping{HeaderRow: 1, Name: 3, HSCode: 2, Manufacturer: 14, Rows: []int{11, 12, 44}})
	if err != nil || len(rows) != 2 || rows[0].Row != 11 || rows[1].Row != 12 {
		t.Fatalf("%+v %v", rows, err) // строка 44 — «итого», не берётся и отмеченной
	}
}

// HeaderRow 0 — лист как в Excel: строки считаются с первой, берутся только отмеченные.
func TestReadInvoiceWithoutHeaderRow(t *testing.T) {
	invoice, err := os.ReadFile("testdata/invoice-357-72.xlsx")
	if err != nil {
		t.Fatal(err)
	}
	rows, err := ReadInvoice(invoice, Mapping{HeaderRow: 0, Name: 3, HSCode: 2, Manufacturer: 14, Rows: []int{1, 2}})
	if err != nil || len(rows) != 2 || rows[0].Row != 1 || rows[1].Row != 2 {
		t.Fatalf("%+v %v", rows, err)
	}
}

// GTIN — необязательная колонка инвойса (обувь). Число Excel из 13 цифр в ячейке «Общий» читается цифрами, а не
// «4.60701E+12»; текст с нулём в начале и пробелами — цифрами с нулём; колонка не выбрана — заявка без GTIN.
func TestReadInvoiceGTIN(t *testing.T) {
	book := excelize.NewFile()
	defer book.Close()
	for cell, value := range map[string]any{
		"A1": "Наименование", "B1": "HS code", "C1": "Производитель", "D1": "GTIN",
		"A2": "Кроссовки", "B2": "6404110000", "C2": "ACME", "D2": 4607012345678,
		"A3": "Ботинки", "B3": "6403919300", "C3": "ACME", "D3": "0460 7012 345685",
		"A4": "Тапочки", "B4": "6404199000", "C4": "ACME",
	} {
		if err := book.SetCellValue("Sheet1", cell, value); err != nil {
			t.Fatal(err)
		}
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	mapping := Mapping{HeaderRow: 1, Name: 1, HSCode: 2, Manufacturer: 3, GTIN: 4}
	rows, err := ReadInvoice(buffer.Bytes(), mapping)
	if err != nil || len(rows) != 3 {
		t.Fatalf("%+v %v", rows, err)
	}
	for i, want := range []string{"4607012345678", "04607012345685", ""} {
		fields := BuildFields(rows[i].InvoiceRow, DefaultSettings(), "796")
		if fields.GTIN != want {
			t.Errorf("строка %d: GTIN %q, ожидался %q", rows[i].Row, fields.GTIN, want)
		}
		body := RequestBody(fields, "CN", "796")
		sent := ""
		for _, attribute := range body.Attributes {
			if attribute.Code == "gtin" {
				sent = attribute.Value
			}
		}
		if sent != want {
			t.Errorf("строка %d: в заявке GTIN %q, ожидался %q", rows[i].Row, sent, want)
		}
	}

	mapping.GTIN = 0
	rows, err = ReadInvoice(buffer.Bytes(), mapping)
	if err != nil || len(rows) != 3 || rows[0].GTIN != "" {
		t.Fatalf("без колонки GTIN: %+v %v", rows, err)
	}

	// Обувь: без колонки GTIN инвойс не принимается.
	mapping.Shoes = true
	if _, err := ReadInvoice(buffer.Bytes(), mapping); err == nil || !strings.Contains(err.Error(), "GTIN") {
		t.Fatalf("обувь без колонки GTIN: ожидалась ошибка, получено %v", err)
	}
}
