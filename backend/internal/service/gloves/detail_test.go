package gloves

import (
	"bytes"
	"errors"
	"image"
	"image/png"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/shopspring/decimal"
	"github.com/xuri/excelize/v2"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

func readTestdata(t *testing.T, name string) *bytes.Reader {
	t.Helper()
	data, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return bytes.NewReader(data)
}

// detailBook — файл поставщика из строк rows (первая — заголовки); edit правит книгу до записи.
func detailBook(t *testing.T, rows [][]any, edit func(*excelize.File)) *bytes.Reader {
	t.Helper()
	book := excelize.NewFile()
	defer book.Close()
	for i, row := range rows {
		cell, _ := excelize.CoordinatesToCellName(1, i+1)
		if err := book.SetSheetRow("Sheet1", cell, &row); err != nil {
			t.Fatal(err)
		}
	}
	if edit != nil {
		edit(book)
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	return bytes.NewReader(buffer.Bytes())
}

var detailHeaderRow = []any{"序号", "品类", "件数", "双数/件", "总双数", "单件重量/kg", "总重量", "手套图片", "包装图片"}

func testPNG(t *testing.T, width, height int) []byte {
	t.Helper()
	var buffer bytes.Buffer
	if err := png.Encode(&buffer, image.NewRGBA(image.Rect(0, 0, width, height))); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

// Настоящий файл поставщика партии GL-60.
func TestParseDetailGL60(t *testing.T) {
	file := readTestdata(t, "detail_gl60.xlsx")
	detail, err := ParseDetail(file, file.Size())
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"1 红玫瑰 280 400 112000 38 10640 ", "2 U4丁晴 100 960 96000 31 3100 HUALU", "3 小丁晴 100 960 96000 22 2200 无品牌",
		"4 本白 22 600 13200 25 550 无品牌", "5 黑加丝花线 25 600 15000 31 775 ", "6 888 100 780 78000 20 2000 ",
		"7 东方 55 600 33000 27 1485 ", "8 花线 50 600 30000 32 1600 ", "9 尼龙 70 600 42000 20 1400 ",
		"10 花线好（68g） 100 500 50000 33 3300 ", "11 K点 100 600 60000 31 3100 无品牌", "12 安全口 200 288 57600 34 6800 无品牌",
		"13 红胶全掌单层 50 216 10800 45 2250 无品牌", "14 宝蓝加托 100 96 9600 32 3200 无品牌", "15 白切内里BC红电焊 100 96 9600 25 2500 无品牌",
	}
	var got, glove, pack []string
	var places, pairs, gross decimal.Decimal
	for _, row := range detail.Rows {
		got = append(got, strings.Join([]string{row.No, row.Model, row.Places.String(), row.PairsPerPlace.String(), row.Pairs.String(),
			row.PlaceKg.String(), row.GrossKg.String(), row.PackText}, " "))
		places, pairs, gross = places.Add(row.Places), pairs.Add(row.Pairs), gross.Add(row.GrossKg)
		if row.GlovePhoto != nil {
			glove = append(glove, row.No)
		}
		if row.PackPhoto != nil {
			pack = append(pack, row.No)
		}
	}
	if !slices.Equal(got, want) {
		t.Errorf("строки:\n%s\nждали:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if places.String() != "1452" || pairs.String() != "712800" || gross.String() != "44900" {
		t.Errorf("итого: %s %s %s", places, pairs, gross)
	}
	if detail.Warnings == nil || len(detail.Warnings) != 0 {
		t.Errorf("предупреждения: %#v", detail.Warnings)
	}
	// 22 картинки: фото перчатки есть у всех строк, фото упаковки — у семи.
	if len(glove) != 15 || !slices.Equal(pack, []string{"1", "5", "6", "7", "8", "9", "10"}) {
		t.Errorf("фото перчаток: %v, упаковки: %v", glove, pack)
	}
	rows := detail.Rows
	if !bytes.Equal(rows[0].GlovePhoto, rows[0].PackPhoto) {
		t.Error("строка 1: у перчатки и упаковки в файле одна картинка")
	}
	// Строки 8 и 10 делят обе картинки (花线 и 花线好); у соседней 9 — свои.
	if !bytes.Equal(rows[7].GlovePhoto, rows[9].GlovePhoto) || !bytes.Equal(rows[7].PackPhoto, rows[9].PackPhoto) ||
		bytes.Equal(rows[7].GlovePhoto, rows[8].GlovePhoto) || bytes.Equal(rows[7].GlovePhoto, rows[7].PackPhoto) {
		t.Error("фото строк 8–10 перепутаны")
	}
}

// Расхождения с колонками и итогом файла, пропуск номеров, число в строке итога и модель ниже итога.
func TestParseDetailWarnings(t *testing.T) {
	file := detailBook(t, [][]any{
		{"手套明细"},
		detailHeaderRow,
		{1, "本白", 22, 600, 13000, 25.5, 561},
		{14, "K点", 10, 600, 6000, "24.999999999999996", 250},
		{2, nil, 31, nil, 19200, nil, 811},
		{15, "东方", 5, 600},
	}, nil)
	detail, err := ParseDetail(file, file.Size())
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Rows) != 2 || detail.Rows[1].No != "14" || detail.Rows[1].PlaceKg.String() != "25" {
		t.Fatalf("строки: %+v", detail.Rows)
	}
	want := []string{
		"Строка 3 (модель 本白): в файле пар 13000, по расчёту 13200",
		"Итог файла поставщика: в файле мест 31, по расчёту 32",
		"Строка 6 (модель 东方) стоит ниже пустой строки или итога и не прочитана",
	}
	if !slices.Equal(detail.Warnings, want) {
		t.Errorf("предупреждения:\n%s", strings.Join(detail.Warnings, "\n"))
	}
}

// Строка без модели, но с местами и парами в месте — пропущенный товар, а не итог: предупреждение, чтение идёт
// дальше, фото следующих строк не сдвигаются.
func TestParseDetailRowWithoutModel(t *testing.T) {
	photo := testPNG(t, 60, 60)
	file := detailBook(t, [][]any{
		detailHeaderRow,
		{1, "本白", 22, 600, 13200, 25, 550},
		{2, nil, 5, 100, 500, 10, 50},
		{3, "K点", 10, 600, 6000, 25, 250},
		{2, nil, 32, nil, 19200, nil, 801},
	}, func(book *excelize.File) {
		if err := book.AddPictureFromBytes("Sheet1", "H4", &excelize.Picture{Extension: ".png", File: photo, Format: &excelize.GraphicOptions{ScaleX: 0.1, ScaleY: 0.1}}); err != nil {
			t.Fatal(err)
		}
	})
	detail, err := ParseDetail(file, file.Size())
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Rows) != 2 || detail.Rows[0].Model != "本白" || detail.Rows[1].Model != "K点" {
		t.Fatalf("строки: %+v", detail.Rows)
	}
	if detail.Rows[0].GlovePhoto != nil || !bytes.Equal(detail.Rows[1].GlovePhoto, photo) {
		t.Error("фото строки 4 сдвинулось")
	}
	// Вес итога в файле на 1 кг больше: предупреждение показывает, что итоговая строка найдена.
	want := []string{"Строка 3: нет модели, не прочитана", "Итог файла поставщика: в файле вес 801, по расчёту 800"}
	if !slices.Equal(detail.Warnings, want) {
		t.Errorf("предупреждения:\n%s", strings.Join(detail.Warnings, "\n"))
	}
}

func TestParseDetailErrors(t *testing.T) {
	row := func(places, pairs, kg any) [][]any {
		return [][]any{detailHeaderRow, {1, "本白", places, pairs, nil, kg}}
	}
	for _, tc := range []struct {
		name string
		rows [][]any
		want string
	}{
		{"нет 品类", [][]any{{"序号", "件数", "双数/件", "单件重量/kg"}, {1, 2, 3, 4}}, "«品类»"},
		{"нет 单件重量", [][]any{{"序号", "品类", "件数", "双数/件", "总重量"}, {1, "本白", 3, 4, 5}}, "«单件重量»"},
		{"места текстом", row("много", 600, 25), "строка 2 (модель 本白): в колонке «件数»"},
		{"места дробью", row(1.5, 600, 25), "«件数» нужно целое число"},
		{"пары ноль", row(1, 0, 25), "«双数/件»"},
		{"пары — огромная степень", row(1, "1e999999999", 25), "«双数/件»"},
		{"нет веса", row(1, 600, nil), "«单件重量»"},
		{"только заголовки", [][]any{detailHeaderRow}, "нет строк"},
		{"пустой лист", nil, "«品类»"},
	} {
		file := detailBook(t, tc.rows, nil)
		_, err := ParseDetail(file, file.Size())
		var validation *service.ValidationError
		if !errors.As(err, &validation) || !strings.Contains(validation.Message, tc.want) {
			t.Errorf("%s: %v", tc.name, err)
		}
	}
	for name, data := range map[string]string{"пустой файл": "", "не Excel": "просто текст"} {
		_, err := ParseDetail(strings.NewReader(data), int64(len(data)))
		var validation *service.ValidationError
		if !errors.As(err, &validation) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// Картинка, которая начинается в конце строки выше, относится к строке, где её центр; из двух в ячейке — первая.
func TestParseDetailPhotoCenter(t *testing.T) {
	first, second := testPNG(t, 60, 60), testPNG(t, 61, 60)
	file := detailBook(t, [][]any{detailHeaderRow, {1, "本白", 1, 1, nil, 1}, {2, "K点", 1, 1, nil, 1}}, func(book *excelize.File) {
		for row := 2; row <= 3; row++ {
			_ = book.SetRowHeight("Sheet1", row, 75) // 100 px
		}
		_ = book.SetColWidth("Sheet1", "H", "I", 20)
		for _, photo := range [][]byte{first, second} {
			if err := book.AddPictureFromBytes("Sheet1", "H2", &excelize.Picture{Extension: ".png", File: photo,
				Format: &excelize.GraphicOptions{OffsetX: 5, OffsetY: 90}}); err != nil {
				t.Fatal(err)
			}
		}
	})
	detail, err := ParseDetail(file, file.Size())
	if err != nil {
		t.Fatal(err)
	}
	if detail.Rows[0].GlovePhoto != nil || !bytes.Equal(detail.Rows[1].GlovePhoto, first) || detail.Rows[1].PackPhoto != nil {
		t.Errorf("фото: строка 1 — %d байт, строка 2 — %d (ждали %d)", len(detail.Rows[0].GlovePhoto), len(detail.Rows[1].GlovePhoto), len(first))
	}
}

// Картинка «в ячейке» WPS (DISPIMG): фото строки, а формула — не текст упаковки.
func TestParseDetailCellImage(t *testing.T) {
	photo := testPNG(t, 30, 30)
	file := detailBook(t, [][]any{detailHeaderRow, {1, "本白", 1, 1, nil, 1}}, func(book *excelize.File) {
		if err := book.SetCellFormula("Sheet1", "I2", `_xlfn.DISPIMG("ID_1",1)`); err != nil {
			t.Fatal(err)
		}
		book.Pkg.Store("xl/media/image1.png", photo)
		book.Pkg.Store("xl/cellimages.xml", []byte(`<etc:cellImages xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:etc="http://www.wps.cn/officeDocument/2017/etCustomData"><etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="ID_1"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill><xdr:spPr/></xdr:pic></etc:cellImage></etc:cellImages>`))
		book.Pkg.Store("xl/_rels/cellimages.xml.rels", []byte(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>`))
	})
	detail, err := ParseDetail(file, file.Size())
	if err != nil {
		t.Fatal(err)
	}
	if row := detail.Rows[0]; !bytes.Equal(row.PackPhoto, photo) || row.GlovePhoto != nil || row.PackText != "" {
		t.Errorf("фото упаковки %d байт, перчатки %d, текст %q", len(row.PackPhoto), len(row.GlovePhoto), row.PackText)
	}
	if got := packText(`=DISPIMG("ID_1",1)`); got != "" {
		t.Errorf("текст упаковки: %q", got)
	}
}
