package nct

// Выгрузки партии в Excel: результат (строка инвойса, NTIN, ссылка) и лист Import в формате шаблона НКТ —
// чтобы при необходимости загрузить заявки на портал вручную.

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"

	"github.com/xuri/excelize/v2"
)

var StatusLabels = map[string]string{
	"draft": "Не отправлена", "creating": "Создаётся", "new": "Новая", "onModeration": "На модерации",
	"accepted": "Принято в работу", "underRevision": "На доработке", "rejected": "Отклонено", "cancelled": "Отозвано",
	"readyToPublish": "Готов к публикации", "existingProductSelected": "Выбран существующий товар", "completed": "Выполнено",
}

// Четыре строки заголовка листа Import шаблона НКТ: коды, названия, типы, обязательность.
var importHeader = [][]string{
	{"oktru", "gtin", "xtin", "name_ru", "name_kk", "short_name_ru", "short_name_kk", "country", "brand", "article", "mpn_code", "measure_unit", "quantity", "eaes", "marking_required_status", "tnved", "producer_identifier", "producer_country", "a4282e5d", "a0238c5b", "error_message"},
	{"ОКТРУ (Код или наименование)", "Код GTIN", "Временный код XTIN", "Полное наименование товара (рус)", "Полное наименование товара (қаз)", "Краткое наименование товара (рус)", "Краткое наименование товара (қаз)", "Страна происхождения", "Товарный знак (бренд, суббренд, торговая марка)", "Модель / артикул", "Заводской номер / mpn", "Единица измерения", "Количественное значение (в [ед. изм.])", "Знак ЕАЭС", "Статус обязательной маркировки", "ТНВЭД ЕАЭС", "ИИН/БИН производителя", "Страна производителя", "Наименование производителя", "Количество в упаковке"},
	{"String", "String", "String", "String", "String", "String", "String", "Dictionary", "String", "String", "String", "Dictionary", "Number", "Boolean (true/false)", "Boolean (true/false)", "Multi-dictionary", "String", "Dictionary", "String", "Number"},
	{"Обязательное", "Не обязательное", "Не обязательное", "Обязательное", "Обязательное", "Обязательное", "Не обязательное", "Обязательное", "Не обязательное", "Не обязательное", "Не обязательное", "Обязательное", "Обязательное", "Не обязательное", "Не обязательное", "Обязательное", "Не обязательное", "Не обязательное", "Обязательное", "Не обязательное"},
}

func importValues(f Fields) map[string]string {
	return map[string]string{
		"oktru": f.OKTRU, "gtin": f.GTIN, "name_ru": f.NameRu, "name_kk": f.NameKk, "short_name_ru": f.ShortNameRu, "country": f.Country,
		"measure_unit": f.MeasureUnit, "quantity": f.Quantity, "tnved": f.TNVED, "a4282e5d": f.Manufacturer,
	}
}

// Export — файл выгрузки и его имя; format: result или import.
func (s *Service) Export(ctx context.Context, batchID int64, format string) ([]byte, string, error) {
	batch, err := s.Batch(ctx, batchID)
	if err != nil {
		return nil, "", err
	}
	book := excelize.NewFile()
	defer book.Close()
	var rows [][]string
	// Имя файла — по названию инвойса (у прежних партий его нет — по имени файла инвойса).
	title := batch.Name
	if batch.InvoiceNumber != "" {
		title = batch.InvoiceNumber
	}
	sheet, name := "НКТ", title+"_НКТ.xlsx"
	if format == "import" {
		sheet, name = "Import", title+"_Import.xlsx"
		rows = append(rows, importHeader...)
		for _, row := range batch.Rows {
			values := importValues(row.Fields)
			line := make([]string, len(importHeader[0]))
			for i, code := range importHeader[0] {
				line[i] = values[code]
			}
			rows = append(rows, line)
		}
	} else {
		rows = append(rows, []string{"Строка инвойса", "Наименование в инвойсе", "Полное наименование (рус)", "ОКТРУ", "Статус", "NTIN", "Ссылка на карточку", "Номер заявки", "Замечания"})
		for _, row := range batch.Rows {
			requestID := ""
			if row.RequestID != nil {
				requestID = strconv.FormatInt(*row.RequestID, 10)
			}
			rows = append(rows, []string{strconv.Itoa(row.SourceRow), row.Source.Name, row.Fields.NameRu, row.Fields.OKTRU,
				StatusLabels[row.Status], row.NTIN, row.ProductURL, requestID, remarks(row)})
		}
	}
	book.SetSheetName("Sheet1", sheet)
	text, _ := book.NewStyle(&excelize.Style{NumFmt: 49}) // «@» — коды с ведущими нулями остаются текстом
	bold, _ := book.NewStyle(&excelize.Style{Font: &excelize.Font{Bold: true}, NumFmt: 49})
	for r, line := range rows {
		for c, value := range line {
			cell, _ := excelize.CoordinatesToCellName(c+1, r+1)
			if err := book.SetCellStr(sheet, cell, value); err != nil {
				return nil, "", err
			}
		}
	}
	lastCol, _ := excelize.ColumnNumberToName(len(rows[0]))
	headerRows := 1
	if format == "import" {
		headerRows = len(importHeader)
	}
	_ = book.SetCellStyle(sheet, "A1", lastCol+strconv.Itoa(len(rows)), text)
	// Цифры хранятся текстом намеренно — без зелёных уголков Excel «число сохранено как текст».
	_ = book.AddIgnoredErrors(sheet, "A1:"+lastCol+strconv.Itoa(len(rows)), excelize.IgnoredErrorsNumberStoredAsText)
	_ = book.SetCellStyle(sheet, "A1", lastCol+strconv.Itoa(headerRows), bold)
	_ = book.SetColWidth(sheet, "A", lastCol, 22)
	_ = book.SetPanes(sheet, &excelize.Panes{Freeze: true, YSplit: headerRows, TopLeftCell: "A" + strconv.Itoa(headerRows+1), ActivePane: "bottomLeft"})
	buffer, err := book.WriteToBuffer()
	if err != nil {
		return nil, "", err
	}
	return buffer.Bytes(), name, nil
}

// remarks — замечания модератора и ошибка отправки одной строкой.
func remarks(row RowView) string {
	var detail Status
	_ = json.Unmarshal(row.StatusDetail, &detail)
	parts := []string{}
	for _, value := range []string{row.Error, detail.Comment, detail.Reason} {
		if strings.TrimSpace(value) != "" {
			parts = append(parts, value)
		}
	}
	for _, item := range detail.RevisionDetails {
		parts = append(parts, item.AttributeCode+": "+item.Comment)
	}
	return strings.Join(parts, "; ")
}
