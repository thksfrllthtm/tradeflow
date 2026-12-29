package gloves

// Файл поставщика (手套明细): список моделей с местами, парами, весом и фото.

import (
	"fmt"
	"io"
	"regexp"
	"strings"

	"github.com/shopspring/decimal"
	"github.com/xuri/excelize/v2"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/goods"
)

// Заголовки колонок файла поставщика: колонка узнаётся по началу заголовка («单件重量/kg»).
const (
	colNo            = "序号"
	colModel         = "品类"
	colPlaces        = "件数"
	colPairsPerPlace = "双数/件"
	colPairs         = "总双数"
	colPlaceKg       = "单件重量"
	colGrossKg       = "总重量"
	colGlovePhoto    = "手套图片"
	colPackPhoto     = "包装图片"
)

var (
	detailColumns   = []string{colNo, colModel, colPlaces, colPairsPerPlace, colPairs, colPlaceKg, colGrossKg, colGlovePhoto, colPackPhoto}
	requiredColumns = []string{colPlaces, colPairsPerPlace, colPlaceKg}
)

// headerRows — среди скольких первых строк листа ищется строка заголовков.
const headerRows = 10

func invalid(field, format string, args ...any) error {
	return &service.ValidationError{Field: field, Message: fmt.Sprintf(format, args...)}
}

// ParseDetail читает первый лист файла поставщика .xlsx. Пары и вес строк считает программа; расхождения с тем, что
// записано в файле, — в Warnings.
func ParseDetail(file io.ReaderAt, size int64) (Detail, error) {
	if file == nil || size <= 0 {
		return Detail{}, invalid("detail", "Файл поставщика пустой")
	}
	book, err := excelize.OpenReader(io.NewSectionReader(file, 0, size))
	if err != nil {
		return Detail{}, invalid("detail", "Файл поставщика не читается: нужен файл Excel .xlsx")
	}
	defer book.Close()
	sheets := book.GetSheetList()
	if len(sheets) == 0 {
		return Detail{}, invalid("detail", "В файле поставщика нет листов")
	}
	sheet := sheets[0]
	// Исходные значения: формат ячейки округляет и добавляет разделители.
	rows, err := book.GetRows(sheet, excelize.Options{RawCellValue: true})
	if err != nil {
		return Detail{}, invalid("detail", "Не удалось прочитать лист «%s» файла поставщика", sheet)
	}
	if len(rows) > goods.MaxRowsPerSheet {
		return Detail{}, invalid("detail", "В файле поставщика больше %d строк", goods.MaxRowsPerSheet)
	}

	header, columns := detailHeader(rows)
	if header < 0 {
		return Detail{}, invalid("detail", "В файле поставщика не найдена колонка «%s»", colModel)
	}
	for _, title := range requiredColumns {
		if _, ok := columns[title]; !ok {
			return Detail{}, invalid("detail", "В файле поставщика не найдена колонка «%s»", title)
		}
	}
	cell := func(row int, title string) string {
		if column, ok := columns[title]; ok && row < len(rows) && column < len(rows[row]) {
			return strings.TrimSpace(rows[row][column])
		}
		return ""
	}

	detail := Detail{Warnings: []string{}}
	differs := func(place, what, text string, want decimal.Decimal) {
		if text == "" {
			return
		}
		if got, ok := number(text); ok {
			if got.Equal(want) {
				return
			}
			text = got.String()
		}
		detail.Warnings = append(detail.Warnings, fmt.Sprintf("%s: в файле %s %s, по расчёту %s", place, what, text, want))
	}
	var places, pairs, gross decimal.Decimal
	var sheetRows []int // строка листа (с нуля) каждой строки партии
	end := header + 1   // первая строка после данных: у поставщика это итог
	for ; ; end++ {
		model := cell(end, colModel)
		if model == "" {
			// «Пар в месте» у итога нет: места и пары в месте без модели — пропущенный товар.
			if cell(end, colPlaces) == "" || cell(end, colPairsPerPlace) == "" {
				break
			}
			detail.Warnings = append(detail.Warnings, fmt.Sprintf("Строка %d: нет модели, не прочитана", end+1))
			continue
		}
		row := DetailRow{No: cell(end, colNo), Model: model, PackText: packText(cell(end, colPackPhoto))}
		for _, field := range []struct {
			title string
			whole bool
			to    *decimal.Decimal
		}{{colPlaces, true, &row.Places}, {colPairsPerPlace, true, &row.PairsPerPlace}, {colPlaceKg, false, &row.PlaceKg}} {
			text := cell(end, field.title)
			value, ok := number(text)
			if !ok || !value.IsPositive() || field.whole && !value.IsInteger() {
				kind := "число"
				if field.whole {
					kind = "целое число"
				}
				return Detail{}, invalid("detail", "Файл поставщика, строка %d (модель %s): в колонке «%s» нужно %s больше нуля, а стоит «%s»", end+1, row.Model, field.title, kind, text)
			}
			*field.to = value
		}
		row.Pairs, row.GrossKg = row.Places.Mul(row.PairsPerPlace), row.Places.Mul(row.PlaceKg)
		place := fmt.Sprintf("Строка %d (модель %s)", end+1, row.Model)
		differs(place, "пар", cell(end, colPairs), row.Pairs)
		differs(place, "вес", cell(end, colGrossKg), row.GrossKg)
		places, pairs, gross = places.Add(row.Places), pairs.Add(row.Pairs), gross.Add(row.GrossKg)
		detail.Rows, sheetRows = append(detail.Rows, row), append(sheetRows, end)
	}
	if len(detail.Rows) == 0 {
		return Detail{}, invalid("detail", "В файле поставщика нет строк с моделями")
	}
	differs("Итог файла поставщика", "мест", cell(end, colPlaces), places)
	differs("Итог файла поставщика", "пар", cell(end, colPairs), pairs)
	differs("Итог файла поставщика", "вес", cell(end, colGrossKg), gross)
	for row := end + 1; row < len(rows); row++ {
		if model := cell(row, colModel); model != "" && cell(row, colPlaces) != "" {
			detail.Warnings = append(detail.Warnings, fmt.Sprintf("Строка %d (модель %s) стоит ниже пустой строки или итога и не прочитана", row+1, model))
		}
	}

	photos := sheetPhotos(book, sheet, header+1, end, columns)
	for i, row := range sheetRows {
		detail.Rows[i].GlovePhoto = photos[photoCell{row, colGlovePhoto}]
		detail.Rows[i].PackPhoto = photos[photoCell{row, colPackPhoto}]
	}
	return detail, nil
}

// detailHeader — строка заголовков (с 品类) и номера её колонок; -1 — не найдена.
func detailHeader(rows [][]string) (int, map[string]int) {
	for i, row := range rows[:min(len(rows), headerRows)] {
		columns := map[string]int{}
		for column, text := range row {
			text = strings.ReplaceAll(strings.Join(strings.Fields(text), ""), "／", "/")
			for _, title := range detailColumns {
				if _, taken := columns[title]; !taken && strings.HasPrefix(text, title) {
					columns[title] = column
				}
			}
		}
		if _, ok := columns[colModel]; ok {
			return i, columns
		}
	}
	return -1, nil
}

// packText — текст упаковки; у картинки «в ячейке» значение ячейки — формула или ошибка, а не текст.
func packText(text string) string {
	if strings.Contains(text, "DISPIMG(") || text == "#VALUE!" {
		return ""
	}
	return text
}

var thousands = regexp.MustCompile(`^\d{1,3}(,\d{3})+(\.\d+)?$`)

// number — число из ячейки. Шесть знаков после запятой убирают хвост двоичной дроби, с которым Excel хранит
// результаты формул (24.999999999999996).
func number(text string) (decimal.Decimal, bool) {
	text = strings.TrimSpace(text)
	if thousands.MatchString(text) {
		text = strings.ReplaceAll(text, ",", "")
	}
	value, err := decimal.NewFromString(text)
	if err != nil || !sane(value) {
		return decimal.Decimal{}, false
	}
	return value.Round(6), true
}

// sane — степень числа обычная: огромная («1e999999999») заняла бы всю память при округлении и сложении.
func sane(value decimal.Decimal) bool {
	return value.Exponent() <= 15 && value.Exponent() >= -400
}
