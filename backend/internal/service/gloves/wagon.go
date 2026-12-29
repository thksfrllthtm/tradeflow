package gloves

// Файл вагона (перчатки вагон*.xls): итоги партии по группам.

import (
	"bytes"
	"io"
	"strings"

	"github.com/shopspring/decimal"
	"github.com/xuri/excelize/v2"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service/goods"
)

// wagonGroups — группа по названию строки. 线手套 — последней: «挂胶线手套» — это перчатки с покрытием.
var wagonGroups = []struct {
	mark  string
	group Group
}{{"挂胶", GroupCoated}, {"乳胶", GroupRubber}, {"电焊", GroupLeather}, {"线手套", GroupCotton}}

// ParseWagon читает файл вагона .xls или .xlsx: строки групп и «итого».
func ParseWagon(file io.ReaderAt, size int64, fileName string) (Wagon, error) {
	if file == nil || size <= 0 {
		return Wagon{}, invalid("wagon", "Файл вагона пустой")
	}
	if strings.HasSuffix(strings.ToLower(strings.TrimSpace(fileName)), ".xls") {
		converted, err := goods.XLSToXLSX(file, size)
		if err != nil {
			return Wagon{}, invalid("wagon", "Файл вагона повреждён или не является книгой Excel .xls")
		}
		file, size = bytes.NewReader(converted), int64(len(converted))
	}
	book, err := excelize.OpenReader(io.NewSectionReader(file, 0, size))
	if err != nil {
		return Wagon{}, invalid("wagon", "Файл вагона не читается: нужен файл Excel .xls или .xlsx")
	}
	defer book.Close()
	for _, sheet := range book.GetSheetList() {
		rows, err := book.GetRows(sheet, excelize.Options{RawCellValue: true})
		if err != nil {
			return Wagon{}, invalid("wagon", "Не удалось прочитать лист «%s» файла вагона", sheet)
		}
		for i, row := range rows[:min(len(rows), headerRows)] {
			if strings.Contains(strings.Join(row, " "), "件数") {
				return wagonRows(rows, i)
			}
		}
	}
	return Wagon{}, invalid("wagon", "В файле вагона не найдена колонка «件数»")
}

func wagonRows(rows [][]string, header int) (Wagon, error) {
	titles := []string{"品名", "件数", "双数", "毛重"}
	columns := make([]int, len(titles))
	for i, title := range titles {
		columns[i] = -1
		for column, text := range rows[header] {
			if strings.Contains(text, title) {
				columns[i] = column
				break
			}
		}
		if columns[i] < 0 {
			return Wagon{}, invalid("wagon", "В файле вагона не найдена колонка «%s»", title)
		}
	}
	wagon := Wagon{Lines: []WagonLine{}}
	for i := header + 1; i < len(rows); i++ {
		cell := func(n int) string {
			if columns[n] < len(rows[i]) {
				return strings.TrimSpace(rows[i][columns[n]])
			}
			return ""
		}
		line := WagonLine{Name: cell(0)}
		total := strings.Contains(strings.ToLower(line.Name), "итого") || strings.Contains(line.Name, "全部")
		empty := 0
		for n, to := range []*decimal.Decimal{&line.Places, &line.Pairs, &line.GrossKg} {
			text := cell(n + 1)
			if text == "" {
				empty++
				continue
			}
			value, ok := number(text)
			if !ok || value.IsNegative() {
				return Wagon{}, invalid("wagon", "Файл вагона, строка %d: в колонке «%s» нужно число, а стоит «%s»", i+1, titles[n+1], text)
			}
			*to = value
		}
		if total {
			// Итог без посчитанных формул не годится для сверки: вместо него — сумма строк.
			if empty == 0 {
				wagon.Total = &line
			}
			break
		}
		if empty == 3 {
			continue
		}
		for _, known := range wagonGroups {
			if strings.Contains(line.Name, known.mark) {
				line.Group = known.group
				break
			}
		}
		wagon.Lines = append(wagon.Lines, line)
	}
	if len(wagon.Lines) == 0 {
		return Wagon{}, invalid("wagon", "В файле вагона нет строк с группами товаров")
	}
	return wagon, nil
}
