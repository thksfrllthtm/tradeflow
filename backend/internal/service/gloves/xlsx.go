package gloves

import (
	"bytes"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/shopspring/decimal"
	"github.com/xuri/excelize/v2"
)

const (
	docSheet         = "Лист1"
	docSheetPart     = "xl/worksheets/sheet1.xml"
	docFirstRow      = 21 // первая строка товаров
	docTemplateItems = 15 // строк товаров в шаблоне
	wagonLabel       = "Номер вагона/车号: "
)

func fillInvoice(template []byte, in DocInput) ([]byte, error) { return fillSheet(template, in, false) }

func fillMarka(template []byte, in DocInput) ([]byte, error) { return fillSheet(template, in, true) }

// fillSheet заполняет лист инвойса; marka — ещё колонки J–L и блок кассы под итогами.
func fillSheet(template []byte, in DocInput, marka bool) ([]byte, error) {
	book, err := excelize.OpenReader(bytes.NewReader(template))
	if err != nil {
		return nil, fmt.Errorf("открыть шаблон: %w", err)
	}
	defer book.Close()
	sheet := &sheetWriter{book: book}
	sheet.resize(len(in.Items))
	sheet.set("E", 4, in.Number)
	sheet.date("H", 4, in.Date)
	sheet.set("A", 19, wagonLabel+in.Wagon)

	var places, gross, net, sum decimal.Decimal
	for index, item := range in.Items {
		row := docFirstRow + index
		sheet.set("A", row, index+1)
		sheet.set("B", row, item.Name)
		sheet.number("C", row, item.Pairs)
		sheet.number("D", row, item.Places)
		sheet.number("E", row, item.GrossKg)
		sheet.number("F", row, item.NetKg)
		sheet.set("G", row, codeCell(item.Code))
		sheet.number("H", row, item.Price)
		sheet.number("I", row, item.Sum)
		if marka {
			sheet.set("J", row, textCell(item.Brand))
			sheet.set("K", row, "CN")
			sheet.set("L", row, "ПАРА")
		}
		places, gross = places.Add(item.Places), gross.Add(item.GrossKg)
		net, sum = net.Add(item.NetKg), sum.Add(item.Sum)
	}

	total := docFirstRow + len(in.Items)
	for column, value := range map[string]decimal.Decimal{"D": places, "E": gross, "F": net, "I": sum} {
		sheet.formula(column, total, fmt.Sprintf("SUM(%s%d:%s%d)", column, docFirstRow, column, total-1), value)
	}
	if marka {
		sheet.set("D", total+2, "ТР")
		sheet.number("E", total+2, in.DeliveryUSD)
		sheet.optional("G", total+2, in.CashUSD)
		sheet.optional("G", total+3, in.UsdKzt)
		sheet.optional("G", total+7, in.CustomsPaymentsKZT)
		if in.CashUSD.Valid && in.UsdKzt.Valid {
			cashKZT := in.CashUSD.Decimal.Mul(in.UsdKzt.Decimal)
			sheet.formula("G", total+5, fmt.Sprintf("G%d*G%d", total+2, total+3), cashKZT)
			sheet.formula("G", total+9, fmt.Sprintf("G%d-G%d", total+5, total+7), cashKZT.Sub(in.CustomsPaymentsKZT.Decimal))
		} else {
			// Без кассы или курса остаток вышел бы ложным отрицательным.
			sheet.set("G", total+5, nil)
			sheet.set("G", total+9, nil)
		}
	}
	if sheet.err != nil {
		return nil, sheet.err
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		return nil, fmt.Errorf("сохранить книгу: %w", err)
	}
	// excelize помечает результат формулы текстом; без пометки Excel и просмотрщики, которые
	// формулы не пересчитывают, показывают итоги числами в формате ячейки.
	xml, err := readPart(buffer.Bytes(), docSheetPart)
	if err != nil {
		return nil, err
	}
	return replacePart(buffer.Bytes(), docSheetPart, bytes.ReplaceAll(xml, []byte(` t="str"`), nil))
}

// sheetWriter пишет ячейки шаблона, сохраняя их оформление, и помнит первую ошибку.
type sheetWriter struct {
	book *excelize.File
	err  error
}

// resize подгоняет число строк товаров: лишние удаляет, недостающие вставляет копией последней.
func (s *sheetWriter) resize(items int) {
	last := docFirstRow + docTemplateItems - 1
	for count := docTemplateItems; count > items && s.err == nil; count-- {
		s.err = s.book.RemoveRow(docSheet, docFirstRow+count-1)
	}
	for count := docTemplateItems; count < items && s.err == nil; count++ {
		s.err = s.book.DuplicateRow(docSheet, last)
	}
}

func (s *sheetWriter) set(column string, row int, value any) {
	if s.err == nil {
		s.err = s.book.SetCellValue(docSheet, column+strconv.Itoa(row), value)
	}
}

// number пишет готовое число: float64 здесь только вид записи в ячейку, расчётов в нём нет.
func (s *sheetWriter) number(column string, row int, value decimal.Decimal) {
	s.set(column, row, value.InexactFloat64())
}

func (s *sheetWriter) optional(column string, row int, value decimal.NullDecimal) {
	if !value.Valid {
		s.set(column, row, nil)
		return
	}
	s.number(column, row, value.Decimal)
}

// formula пишет формулу вместе с её результатом: иначе в ячейке остался бы результат из шаблона.
func (s *sheetWriter) formula(column string, row int, formula string, result decimal.Decimal) {
	s.number(column, row, result)
	if s.err == nil {
		s.err = s.book.SetCellFormula(docSheet, column+strconv.Itoa(row), formula)
	}
}

// date пишет дату Excel с видом ДД.ММ.ГГГГ; остальное оформление ячейки — из шаблона.
func (s *sheetWriter) date(column string, row int, value time.Time) {
	year, month, day := value.Date()
	s.set(column, row, time.Date(year, month, day, 0, 0, 0, 0, time.UTC))
	if s.err != nil {
		return
	}
	cell := column + strconv.Itoa(row)
	var id int
	if id, s.err = s.book.GetCellStyle(docSheet, cell); s.err != nil {
		return
	}
	var style *excelize.Style
	if style, s.err = s.book.GetStyle(id); s.err != nil {
		return
	}
	format := "dd.mm.yyyy"
	style.NumFmt, style.CustomNumFmt = 0, &format
	if id, s.err = s.book.NewStyle(style); s.err != nil {
		return
	}
	s.err = s.book.SetCellStyle(docSheet, cell, cell, id)
}

// codeCell — код ТН ВЭД числом, как в шаблоне. Код с нулём впереди остаётся текстом: число
// потеряло бы ноль.
func codeCell(code string) any {
	code = strings.TrimSpace(code)
	if number, err := strconv.ParseInt(code, 10, 64); err == nil && strconv.FormatInt(number, 10) == code {
		return number
	}
	return textCell(code)
}

// textCell — текст ячейки; пустой текст очищает ячейку.
func textCell(text string) any {
	if text = strings.TrimSpace(text); text == "" {
		return nil
	}
	return text
}
