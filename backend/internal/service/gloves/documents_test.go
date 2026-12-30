package gloves

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/shopspring/decimal"
	"github.com/xuri/excelize/v2"
)

func docTemplate(t *testing.T, name string) []byte {
	t.Helper()
	data, err := templates.ReadFile("templates/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func openDocBook(t *testing.T, data []byte) *excelize.File {
	t.Helper()
	book, err := excelize.OpenReader(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { book.Close() })
	return book
}

// docCell — формула ячейки («=…»), а без формулы — значение в формате ячейки.
func docCell(t *testing.T, book *excelize.File, cell string) string {
	t.Helper()
	formula, err := book.GetCellFormula(docSheet, cell)
	if err != nil {
		t.Fatal(err)
	}
	if formula != "" {
		return "=" + formula
	}
	return docValue(t, book, cell)
}

func docValue(t *testing.T, book *excelize.File, cell string) string {
	t.Helper()
	value, err := book.GetCellValue(docSheet, cell)
	if err != nil {
		t.Fatal(err)
	}
	return value
}

func expectDocCells(t *testing.T, book *excelize.File, want map[string]string) {
	t.Helper()
	for cell, value := range want {
		if got := docCell(t, book, cell); got != value {
			t.Errorf("%s = %q, нужно %q", cell, got, value)
		}
	}
}

// gl60Input — партия GL-60, прочитанная из заполненного шаблона «Марки».
func gl60Input(t *testing.T) DocInput {
	t.Helper()
	book := openDocBook(t, docTemplate(t, "marka.xlsx"))
	raw := func(cell string) string {
		value, err := book.GetCellValue(docSheet, cell, excelize.Options{RawCellValue: true})
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
	number := func(cell string) decimal.Decimal {
		value, err := decimal.NewFromString(raw(cell))
		if err != nil {
			t.Fatalf("%s: %v", cell, err)
		}
		return value
	}
	in := DocInput{
		Number: "GL-60", Date: time.Date(2026, 12, 21, 0, 0, 0, 0, time.UTC), DeliveryUSD: number("E38"),
		CashUSD:            decimal.NewNullDecimal(number("G38")),
		UsdKzt:             decimal.NewNullDecimal(number("G39")),
		CustomsPaymentsKZT: decimal.NewNullDecimal(number("G43")),
	}
	for row := docFirstRow; row < docFirstRow+docTemplateItems; row++ {
		at := func(column string) string { return fmt.Sprint(column, row) }
		in.Items = append(in.Items, DocItem{
			Name: raw(at("B")), Code: raw(at("G")), Brand: raw(at("J")),
			Pairs: number(at("C")), Places: number(at("D")), GrossKg: number(at("E")), NetKg: number(at("F")),
			Price: number(at("H")), Sum: number(at("I")),
		})
	}
	return in
}

// docItems — n строк с узнаваемыми значениями, без марок.
func docItems(n int) []DocItem {
	items := make([]DocItem, n)
	for index := range items {
		number := decimal.NewFromInt(int64(index + 1))
		items[index] = DocItem{
			Name: fmt.Sprintf("Перчатки %d", index+1), Code: "6116108000", Pairs: number.Mul(decimal.NewFromInt(100)),
			Places: number, GrossKg: number.Mul(decimal.RequireFromString("10.5")), NetKg: number.Mul(decimal.NewFromInt(10)),
			Price: decimal.RequireFromString("0.0372"), Sum: number.Mul(decimal.RequireFromString("3.72")),
		}
	}
	return items
}

func buildDocs(t *testing.T, in DocInput) map[string][]byte {
	t.Helper()
	files, err := BuildDocuments(in)
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 4 {
		t.Fatalf("файлов %d, нужно 4", len(files))
	}
	result := map[string][]byte{}
	for _, file := range files {
		result[file.Name] = file.Data
	}
	return result
}

func docFile(t *testing.T, files map[string][]byte, name string) []byte {
	t.Helper()
	data, ok := files[name]
	if !ok {
		t.Fatalf("нет файла %q", name)
	}
	return data
}

func TestXlsxGolden(t *testing.T) {
	template := openDocBook(t, docTemplate(t, "marka.xlsx"))
	files := buildDocs(t, gl60Input(t))
	marka := openDocBook(t, docFile(t, files, "GL-60 Марка.xlsx"))
	invoice := openDocBook(t, docFile(t, files, "GL-60.xlsx"))
	for row := 19; row <= 46; row++ {
		for column := 'A'; column <= 'L'; column++ {
			cell := fmt.Sprintf("%c%d", column, row)
			want := docCell(t, template, cell)
			if got := docCell(t, marka, cell); got != want {
				t.Errorf("«Марка» %s = %q, в шаблоне %q", cell, got, want)
			}
			if got, want := docValue(t, marka, cell), docValue(t, template, cell); got != want {
				t.Errorf("«Марка» %s: результат %q, в шаблоне %q", cell, got, want)
			}
			if row > 36 || column > 'I' {
				want = ""
			}
			if got := docCell(t, invoice, cell); got != want {
				t.Errorf("инвойс %s = %q, нужно %q", cell, got, want)
			}
			wantStyle, _ := template.GetCellStyle(docSheet, cell)
			if gotStyle, _ := marka.GetCellStyle(docSheet, cell); gotStyle != wantStyle {
				t.Errorf("«Марка» %s: стиль %d, в шаблоне %d", cell, gotStyle, wantStyle)
			}
		}
	}
	for name, book := range map[string]*excelize.File{"«Марка»": marka, "инвойс": invoice} {
		expectDocCells(t, book, map[string]string{"E4": "GL-60", "H4": "21.12.2026", "A19": "Номер вагона/车号: "})
		for _, cell := range []string{"C21", "G21", "H4", "I36"} {
			kind, err := book.GetCellType(docSheet, cell)
			if err != nil {
				t.Fatal(err)
			}
			if kind != excelize.CellTypeUnset && kind != excelize.CellTypeNumber {
				t.Errorf("%s %s: тип %v, нужно число", name, cell, kind)
			}
		}
	}
}

func TestXlsxRowCount(t *testing.T) {
	for _, count := range []int{1, 3, 14, 16, 18, 200} {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			in := gl60Input(t)
			in.Number, in.Items = "GL-61", docItems(count)
			files := buildDocs(t, in)
			total := docFirstRow + count
			rangeSum := func(column string) string { return fmt.Sprintf("=SUM(%s21:%s%d)", column, column, total-1) }
			for name, marka := range map[string]bool{"GL-61.xlsx": false, "GL-61 Марка.xlsx": true} {
				book := openDocBook(t, docFile(t, files, name))
				want := map[string]string{"E4": "GL-61", fmt.Sprint("B", total): "итого/总计", fmt.Sprint("A", total): ""}
				for _, column := range []string{"D", "E", "F", "I"} {
					want[fmt.Sprint(column, total)] = rangeSum(column)
				}
				for index, item := range in.Items {
					row := docFirstRow + index
					want[fmt.Sprint("A", row)] = fmt.Sprint(index + 1)
					want[fmt.Sprint("B", row)] = item.Name
					// Формат пар в части строк шаблона — «0_ », с пробелом в конце.
					if pairs := strings.TrimSpace(docCell(t, book, fmt.Sprint("C", row))); pairs != item.Pairs.String() {
						t.Errorf("C%d = %q, нужно %s", row, pairs, item.Pairs)
					}
					want[fmt.Sprint("J", row)] = ""
					want[fmt.Sprint("K", row)], want[fmt.Sprint("L", row)] = "", ""
					if marka {
						want[fmt.Sprint("K", row)], want[fmt.Sprint("L", row)] = "CN", "ПАРА"
					}
				}
				// Ниже итогов — только блок «Марки».
				for row := total + 1; row <= total+40; row++ {
					for column := 'A'; column <= 'L'; column++ {
						want[fmt.Sprintf("%c%d", column, row)] = ""
					}
				}
				if marka {
					want[fmt.Sprint("D", total+2)], want[fmt.Sprint("E", total+2)] = "ТР", "840"
					want[fmt.Sprint("G", total+2)], want[fmt.Sprint("G", total+3)] = "11000", "463.02"
					want[fmt.Sprint("G", total+5)] = fmt.Sprintf("=G%d*G%d", total+2, total+3)
					want[fmt.Sprint("G", total+7)] = "5074619.31"
					want[fmt.Sprint("G", total+9)] = fmt.Sprintf("=G%d-G%d", total+5, total+7)
				}
				expectDocCells(t, book, want)

				// Печать поставщика — только в инвойсе и на три строки ниже итогов при любом числе строк.
				pictures, err := book.GetPictureCells(docSheet)
				if err != nil {
					t.Fatal(err)
				}
				stamp := []string{fmt.Sprint("F", total+3)}
				if marka {
					stamp = nil
				}
				if fmt.Sprint(pictures) != fmt.Sprint(stamp) {
					t.Errorf("картинки в ячейках %v, нужно %v", pictures, stamp)
				}

				// Результат, записанный с формулой, равен тому, что посчитает Excel.
				formulas := []string{fmt.Sprint("D", total), fmt.Sprint("E", total), fmt.Sprint("F", total), fmt.Sprint("I", total)}
				if marka {
					formulas = append(formulas, fmt.Sprint("G", total+5), fmt.Sprint("G", total+9))
				}
				for _, cell := range formulas {
					calculated, err := book.CalcCellValue(docSheet, cell)
					if err != nil {
						t.Fatal(err)
					}
					if got := docValue(t, book, cell); got != calculated {
						t.Errorf("%s: записан результат %s, формула даёт %s", cell, got, calculated)
					}
				}

				// Вставленные строки оформлены как строки шаблона.
				if count > docTemplateItems {
					for column := 'A'; column <= 'T'; column++ {
						original, _ := book.GetCellStyle(docSheet, fmt.Sprintf("%c35", column))
						for row := 36; row < total; row++ {
							if style, _ := book.GetCellStyle(docSheet, fmt.Sprintf("%c%d", column, row)); style != original {
								t.Errorf("%c%d: стиль %d, в шаблоне %d", column, row, style, original)
							}
						}
					}
					original, _ := book.GetRowHeight(docSheet, 35)
					if height, _ := book.GetRowHeight(docSheet, total-1); height != original {
						t.Errorf("высота вставленной строки %v, в шаблоне %v", height, original)
					}
				}
			}
		})
	}
}

func TestXlsxWagonBrandAndMissingCash(t *testing.T) {
	in := gl60Input(t)
	in.Wagon = "7701346"
	in.CashUSD, in.UsdKzt, in.CustomsPaymentsKZT = decimal.NullDecimal{}, decimal.NullDecimal{}, decimal.NullDecimal{}
	in.Items[0].Brand, in.Items[1].Brand = "Капкан", ""
	files := buildDocs(t, in)
	expectDocCells(t, openDocBook(t, docFile(t, files, "GL-60.xlsx")), map[string]string{"A19": "Номер вагона/车号: 7701346"})
	expectDocCells(t, openDocBook(t, docFile(t, files, "GL-60 Марка.xlsx")), map[string]string{
		"A19": "Номер вагона/车号: 7701346", "J21": "Капкан", "J22": "",
		"E38": "840", "G38": "", "G39": "", "G41": "", "G43": "", "G45": "",
	})

	// Нет только кассы или только курса: остаток не считается, остальное на месте.
	for name, tc := range map[string]struct {
		edit       func(*DocInput)
		cash, rate string
	}{
		"нет кассы": {func(in *DocInput) { in.CashUSD = decimal.NullDecimal{} }, "", "463.02"},
		"нет курса": {func(in *DocInput) { in.UsdKzt = decimal.NullDecimal{} }, "11000", ""},
	} {
		t.Run(name, func(t *testing.T) {
			in := gl60Input(t)
			tc.edit(&in)
			book := openDocBook(t, docFile(t, buildDocs(t, in), "GL-60 Марка.xlsx"))
			expectDocCells(t, book, map[string]string{"D38": "ТР", "E38": "840", "G38": tc.cash, "G39": tc.rate, "G41": "", "G43": "5074619.31", "G45": ""})
		})
	}
}

// docParagraphs — тексты абзацев документа Word; заодно проверяет, что XML читается до конца.
func docParagraphs(t *testing.T, docx []byte) (paragraphs []string, table [][]string) {
	t.Helper()
	document, err := readPart(docx, documentPart)
	if err != nil {
		t.Fatal(err)
	}
	decoder := xml.NewDecoder(bytes.NewReader(document))
	var text strings.Builder
	inText := false
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			return paragraphs, table
		}
		if err != nil {
			t.Fatalf("XML документа: %v", err)
		}
		switch token := token.(type) {
		case xml.StartElement:
			switch token.Name.Local {
			case "tr":
				table = append(table, nil)
			case "p":
				text.Reset()
			case "t":
				inText = true
			}
		case xml.CharData:
			if inText {
				text.Write(token)
			}
		case xml.EndElement:
			switch token.Name.Local {
			case "t":
				inText = false
			case "p":
				paragraphs = append(paragraphs, text.String())
			case "tc":
				table[len(table)-1] = append(table[len(table)-1], strings.TrimSpace(text.String()))
			}
		}
	}
}

func expectParagraph(t *testing.T, paragraphs []string, want string, count int) {
	t.Helper()
	found := 0
	for _, paragraph := range paragraphs {
		if strings.TrimSpace(paragraph) == want {
			found++
		}
	}
	if found != count {
		t.Errorf("абзац %q найден %d раз, нужно %d; абзацы: %q", want, found, count, paragraphs)
	}
}

// expectSameParts — части архива те же, что в шаблоне, и не изменились (кроме самого документа).
func expectSameParts(t *testing.T, template, result []byte) {
	t.Helper()
	parts := func(data []byte) (names []string, contents map[string][]byte) {
		archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
		if err != nil {
			t.Fatal(err)
		}
		contents = map[string][]byte{}
		for _, file := range archive.File {
			names = append(names, file.Name)
			if contents[file.Name], err = readPart(data, file.Name); err != nil {
				t.Fatal(err)
			}
		}
		return names, contents
	}
	wantNames, want := parts(template)
	gotNames, got := parts(result)
	if strings.Join(gotNames, "|") != strings.Join(wantNames, "|") {
		t.Fatalf("части %v, в шаблоне %v", gotNames, wantNames)
	}
	for name := range want {
		if name != documentPart && !bytes.Equal(want[name], got[name]) {
			t.Errorf("часть %s изменилась", name)
		}
	}
}

func TestDocxGolden(t *testing.T) {
	files := buildDocs(t, gl60Input(t))
	for template, name := range map[string]string{"spec.docx": "Спецификация GL-60.docx", "transport.docx": "Транспортные расходы GL-60.docx"} {
		original, result := docTemplate(t, template), docFile(t, files, name)
		expectSameParts(t, original, result)
		wantText, wantTable := docParagraphs(t, original)
		gotText, gotTable := docParagraphs(t, result)
		if fmt.Sprintf("%q", gotTable) != fmt.Sprintf("%q", wantTable) {
			t.Errorf("%s: таблица\n%q\nв шаблоне\n%q", name, gotTable, wantTable)
		}
		if len(gotText) != len(wantText) {
			t.Fatalf("%s: абзацев %d, в шаблоне %d", name, len(gotText), len(wantText))
		}
		for index := range wantText {
			if strings.TrimSpace(gotText[index]) != strings.TrimSpace(wantText[index]) {
				t.Errorf("%s: абзац %q, в шаблоне %q", name, gotText[index], wantText[index])
			}
		}
	}
}

func TestSpecRowsAndEscaping(t *testing.T) {
	for _, count := range []int{1, 3, 18} {
		in := gl60Input(t)
		in.Number, in.Items = "GL-61", docItems(count)
		in.Items[0].Name = "Перчатки <A&B> / 手套"
		in.Items[0].Sum = decimal.RequireFromString("1234567.5")
		data := docFile(t, buildDocs(t, in), "Спецификация GL-61.docx")
		paragraphs, table := docParagraphs(t, data)
		if len(table) != count+1 {
			t.Fatalf("строк таблицы %d, нужно %d", len(table), count+1)
		}
		if got := strings.Join(table[1], "|"); got != "Перчатки <A&B> / 手套|100|0,0372|1234567,50" {
			t.Errorf("первая строка %q", got)
		}
		if last := table[count]; count > 1 && last[0] != fmt.Sprintf("Перчатки %d", count) {
			t.Errorf("последняя строка %q", last)
		}
		expectParagraph(t, paragraphs, "Спецификация № GL-61", 1)

		document, err := readPart(data, documentPart)
		if err != nil {
			t.Fatal(err)
		}
		ids := map[string]bool{}
		for _, id := range docParagraphIDs.FindAllString(string(document), -1) {
			if strings.Contains(id, "paraId") && ids[id] {
				t.Errorf("повторяется%s", id)
			}
			ids[id] = true
		}
	}
}

func TestSpecDeadline(t *testing.T) {
	for date, want := range map[string]string{
		"21.12.2026": "21.02.2027", "31.12.2026": "28.02.2027", "30.12.2026": "28.02.2027",
		"31.07.2026": "30.09.2026", "31.12.2027": "29.02.2028", "05.11.2026": "05.01.2027",
	} {
		in := gl60Input(t)
		var err error
		if in.Date, err = time.Parse(documentDates, date); err != nil {
			t.Fatal(err)
		}
		paragraphs, _ := docParagraphs(t, docFile(t, buildDocs(t, in), "Спецификация GL-60.docx"))
		expectParagraph(t, paragraphs, "Срок поставки товара: до "+want+";", 1)
	}
}

// Печати привязаны к пустым строкам над подписями. Без «не отрывать от следующего» страница рвёт
// блок: печать остаётся на прежней странице обрезанной, а подпись уходит на новую.
func TestSpecSignaturesStayOnOnePage(t *testing.T) {
	in := gl60Input(t)
	in.Items = docItems(12)
	document, err := readPart(docFile(t, buildDocs(t, in), "Спецификация GL-60.docx"), documentPart)
	if err != nil {
		t.Fatal(err)
	}
	text := string(document)
	block := docParagraph.FindAllString(text[strings.Index(text, "</w:tbl>"):], -1)
	first, last := -1, -1
	for index, paragraph := range block {
		if strings.Contains(paragraph, "<w:drawing>") {
			if first < 0 {
				first = index
			}
			last = index
		}
	}
	if first < 0 {
		t.Fatal("в спецификации нет печатей")
	}
	for index, paragraph := range block[first : len(block)-1] {
		if !strings.Contains(paragraph, "<w:keepNext/>") {
			t.Errorf("абзац %d блока подписей отрывается от следующего", first+index)
		}
	}
	// Печать покупателя с поворотом кончается на 177 pt ниже своей строки, шаг строк — 23,8 pt:
	// строки под ней держат это место, иначе у низа страницы печать выйдет за край.
	if below := len(block) - 1 - last; below < 7 {
		t.Errorf("под строкой печати покупателя %d строк, нужно не меньше 7", below)
	}
}

func TestTransport(t *testing.T) {
	for _, wagon := range []string{"7701346", ""} {
		in := gl60Input(t)
		in.Number, in.Wagon, in.DeliveryUSD = "GL-61", wagon, decimal.NewFromInt(1260)
		in.Date = time.Date(2027, 1, 5, 0, 0, 0, 0, time.UTC)
		paragraphs, _ := docParagraphs(t, docFile(t, buildDocs(t, in), "Транспортные расходы GL-61.docx"))
		expectParagraph(t, paragraphs, strings.TrimSpace("Номер вагона/车号: "+wagon), 1)
		expectParagraph(t, paragraphs, "$1260.00", 2)
		if title := strings.Join(strings.Fields(paragraphs[2]), " "); title != "Invoice/发票 GL-61-Т 05.01.2027" {
			t.Errorf("заголовок %q", title)
		}
	}
}

func TestDocInputChecks(t *testing.T) {
	for name, change := range map[string]func(*DocInput){
		"пустой номер":       func(in *DocInput) { in.Number = "  " },
		"номер с /":          func(in *DocInput) { in.Number = "GL/61" },
		"номер с переводом":  func(in *DocInput) { in.Number = "GL\n61" },
		"длинный номер":      func(in *DocInput) { in.Number = strings.Repeat("Я", 41) },
		"длинный вагон":      func(in *DocInput) { in.Wagon = strings.Repeat("7", 41) },
		"нет даты":           func(in *DocInput) { in.Date = time.Time{} },
		"нет товаров":        func(in *DocInput) { in.Items = nil },
		"больше 200 товаров": func(in *DocInput) { in.Items = docItems(201) },
	} {
		in := gl60Input(t)
		change(&in)
		_, err := BuildDocuments(in)
		var invalid *service.ValidationError
		if !errors.As(err, &invalid) {
			t.Errorf("%s: ошибка %v, нужна ошибка проверки", name, err)
		}
	}
}

func TestZipFiles(t *testing.T) {
	name := SpecPDFName("GL-61")
	if name != "Спецификация GL-61.pdf" {
		t.Fatalf("имя PDF %q", name)
	}
	data, err := ZipFiles([]File{{Name: name, Data: []byte("pdf")}, {Name: "GL-61 Марка.xlsx", Data: []byte("xlsx")}})
	if err != nil {
		t.Fatal(err)
	}
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	if len(archive.File) != 2 || archive.File[0].Name != name || archive.File[0].NonUTF8 || archive.File[1].Name != "GL-61 Марка.xlsx" {
		t.Fatalf("файлы архива: %+v", archive.File)
	}
	if content, err := readPart(data, archive.File[1].Name); err != nil || string(content) != "xlsx" {
		t.Fatalf("содержимое %q, ошибка %v", content, err)
	}
}

func TestPDFFileURL(t *testing.T) {
	for path, want := range map[string]string{"/tmp/a b": "file:///tmp/a%20b", "C:/Temp/x": "file:///C:/Temp/x"} {
		if got := fileURL(path); got != want {
			t.Errorf("%s: %s, нужно %s", path, got, want)
		}
	}
}

func TestPDFConvert(t *testing.T) {
	_, sofficeErr := exec.LookPath("soffice")
	_, libreErr := exec.LookPath("libreoffice")
	if sofficeErr != nil && libreErr != nil {
		if _, err := ConvertToPDF(context.Background(), nil); !errors.Is(err, ErrNoConverter) {
			t.Fatalf("ошибка %v, нужна ErrNoConverter", err)
		}
		t.Skip("LibreOffice не установлен")
	}
	data, err := ConvertToPDF(context.Background(), docTemplate(t, "spec.docx"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(data, []byte("%PDF")) {
		t.Fatalf("начало файла %q", data[:min(len(data), 10)])
	}
}
