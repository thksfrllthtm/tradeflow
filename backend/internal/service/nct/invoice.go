package nct

// Чтение инвойса: какие колонки — наименование, HC code и производитель — выбирает сотрудник
// (форматы у поставщиков разные). Строка «итого» и пустые строки пропускаются. Строки не объединяются.

import (
	"bytes"
	"fmt"
	"strings"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/xuri/excelize/v2"
)

// Mapping — лист, строка заголовков и номера колонок (с 1) в инвойсе.
type Mapping struct {
	Sheet        string `json:"sheet"`
	HeaderRow    int    `json:"headerRow"`
	Name         int    `json:"name"`
	HSCode       int    `json:"hsCode"`
	Manufacturer int    `json:"manufacturer"`
	// GTIN — колонка GTIN (нужна обуви); 0 — не выбрана, заявки уходят без GTIN.
	GTIN int `json:"gtin"`
	// Shoes — инвойс обуви (отметка сотрудника): колонка GTIN обязательна, партия запоминает отметку.
	Shoes bool `json:"shoes"`
	// Rows — строки Excel, отмеченные в предпросмотре; пусто — все строки с товарами.
	Rows []int `json:"rows"`
}

// SourceRow — строка инвойса и её номер в Excel.
type SourceRow struct {
	InvoiceRow
	Row int `json:"row"`
}

const maxInvoiceRows = 2000

func ReadInvoice(data []byte, m Mapping) ([]SourceRow, error) {
	if m.Name < 1 || m.HSCode < 1 || m.Manufacturer < 1 {
		return nil, &service.ValidationError{Field: "mapping", Message: "Выберите колонки наименования, HC code и производителя"}
	}
	if m.Shoes && m.GTIN < 1 {
		return nil, &service.ValidationError{Field: "mapping", Message: "Это обувь — выберите колонку GTIN"}
	}
	book, err := excelize.OpenReader(bytes.NewReader(data))
	if err != nil {
		return nil, &service.ValidationError{Field: "file", Message: "Файл не читается как Excel (.xlsx)"}
	}
	defer book.Close()
	sheet := m.Sheet
	if sheet == "" {
		sheet = book.GetSheetName(0)
	}
	rows, err := book.GetRows(sheet)
	if err != nil {
		return nil, &service.ValidationError{Field: "sheet", Message: fmt.Sprintf("Нет листа «%s»", sheet)}
	}
	// 0 — без строки заголовков (лист как в Excel): строки с первой, какие брать — решают отмеченные Rows.
	header := max(m.HeaderRow, 0)
	picked := map[int]bool{}
	for _, row := range m.Rows {
		picked[row] = true
	}
	cell := func(row []string, column int) string {
		if column >= 1 && column <= len(row) {
			return strings.TrimSpace(row[column-1])
		}
		return ""
	}
	out := []SourceRow{}
	for index := header; index < len(rows); index++ {
		row := rows[index]
		item := InvoiceRow{Name: cell(row, m.Name), HSCode: cell(row, m.HSCode), Manufacturer: cell(row, m.Manufacturer), GTIN: cell(row, m.GTIN)}
		if item.Name == "" && item.HSCode == "" || totalRow(row) || len(picked) > 0 && !picked[index+1] {
			continue
		}
		out = append(out, SourceRow{InvoiceRow: item, Row: index + 1})
	}
	if len(out) == 0 {
		return nil, &service.ValidationError{Field: "file", Message: "В выбранных колонках нет строк с товарами"}
	}
	if len(out) > maxInvoiceRows {
		return nil, &service.ValidationError{Field: "file", Message: fmt.Sprintf("Больше %d строк — разделите инвойс", maxInvoiceRows)}
	}
	return out, nil
}

func totalRow(row []string) bool {
	for _, value := range row {
		if value = strings.ToLower(strings.TrimSpace(value)); value == "" {
			continue
		}
		return strings.HasPrefix(value, "итого") || strings.HasPrefix(value, "всего") || strings.HasPrefix(value, "total") || strings.Contains(value, "合计")
	}
	return false
}
