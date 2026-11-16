package nct

// Справочники НКТ: из Excel-шаблона портала (листы OKTRU, «Страна происхождения», «Единица измерения»;
// колонки code, parentCode, nameRu, nameKk) или страны и единицы — из API (коды справочников берутся из
// dictionaryCode атрибутов country и measure_unit).

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/xuri/excelize/v2"
)

var templateSheets = map[string]string{"oktru": "OKTRU", "country": "Страна происхождения", "measure_unit": "Единица измерения"}

// ImportTemplate загружает справочники из шаблона; возвращает число элементов по справочникам.
func (s *Service) ImportTemplate(ctx context.Context, data []byte) (map[string]int, error) {
	book, err := excelize.OpenReader(bytes.NewReader(data))
	if err != nil {
		return nil, &service.ValidationError{Field: "file", Message: "Файл не читается как Excel (.xlsx)"}
	}
	defer book.Close()
	parsed := map[string][]repository.NCTDictionaryItem{}
	for dictionary, sheet := range templateSheets {
		items, err := readDictionarySheet(book, sheet)
		if err != nil {
			return nil, err
		}
		parsed[dictionary] = items
	}
	counts := map[string]int{}
	for dictionary, items := range parsed {
		if len(items) == 0 {
			continue // листа нет в файле — справочник не трогаем
		}
		if err := s.db.ReplaceNCTDictionary(ctx, dictionary, items); err != nil {
			return nil, err
		}
		counts[dictionary] = len(items)
	}
	if len(counts) == 0 {
		return nil, &service.ValidationError{Field: "file", Message: "В файле нет листов OKTRU, «Страна происхождения», «Единица измерения» — нужен шаблон импорта НКТ"}
	}
	kick(s.oktruKick)
	return counts, nil
}

func readDictionarySheet(book *excelize.File, sheet string) ([]repository.NCTDictionaryItem, error) {
	if index, _ := book.GetSheetIndex(sheet); index < 0 {
		return nil, nil
	}
	rows, err := book.Rows(sheet)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []repository.NCTDictionaryItem{}
	seen := map[string]bool{}
	first := true
	for rows.Next() {
		row, err := rows.Columns()
		if err != nil {
			return nil, err
		}
		if first { // заголовок code, parentCode, nameRu, nameKk
			first = false
			continue
		}
		if len(row) < 3 || strings.TrimSpace(row[0]) == "" || seen[strings.TrimSpace(row[0])] {
			continue
		}
		item := repository.NCTDictionaryItem{Code: strings.TrimSpace(row[0]), NameRu: cleanName(row[2])}
		if len(row) > 3 {
			item.NameKk = cleanName(row[3])
		}
		seen[item.Code] = true
		items = append(items, item)
	}
	return items, rows.Error()
}

// cleanName — неразрывные пробелы (их много в листе OKTRU) → обычные, лишние пробелы убраны.
func cleanName(value string) string {
	return strings.Join(strings.Fields(strings.ReplaceAll(value, " ", " ")), " ")
}

// RefreshDictionaries — страны и единицы измерения из API НКТ.
func (s *Service) RefreshDictionaries(ctx context.Context) (map[string]int, error) {
	client := s.anyClient()
	attributes, err := client.Attributes(ctx)
	if err != nil {
		return nil, err
	}
	codes := map[string]string{}
	var walk func([]AttributeInfo)
	walk = func(items []AttributeInfo) {
		for _, item := range items {
			if (item.Code == "country" || item.Code == "measure_unit") && item.DictionaryCode != "" {
				codes[item.Code] = item.DictionaryCode
			}
			walk(item.Attributes)
		}
	}
	walk(attributes)
	counts := map[string]int{}
	for _, dictionary := range []string{"country", "measure_unit"} {
		code := codes[dictionary]
		if code == "" {
			return counts, fmt.Errorf("в ответе метода атрибутов нет справочника для «%s»", dictionary)
		}
		items, err := dictionaryItems(ctx, client, code)
		if err != nil {
			return counts, err
		}
		if len(items) == 0 {
			return counts, fmt.Errorf("справочник %s пуст", code)
		}
		if err := s.db.ReplaceNCTDictionary(ctx, dictionary, items); err != nil {
			return counts, err
		}
		counts[dictionary] = len(items)
	}
	return counts, nil
}

// dictionaryPageSize — НКТ отдаёт не больше 100 элементов на страницу (size > 100 — 422).
const dictionaryPageSize = 100

// dictionaryItems — все элементы справочника постранично. С какого номера НКТ считает страницы, спецификация не
// говорит: начинаем с 0, а если её НКТ не принимает (4xx) — с 1. Повторы отбрасываются по коду (страница 0 может
// оказаться первой ещё раз). Конец — набраны все totalElements, пустая страница или две подряд без новых элементов.
func dictionaryItems(ctx context.Context, client *Client, code string) ([]repository.NCTDictionaryItem, error) {
	start := 0
	result, err := client.DictionaryItems(ctx, code, start, dictionaryPageSize)
	var apiErr *APIError
	if errors.As(err, &apiErr) && apiErr.Definite() {
		start = 1
		result, err = client.DictionaryItems(ctx, code, start, dictionaryPageSize)
	}
	items := []repository.NCTDictionaryItem{}
	seen := map[string]bool{}
	idle := 0 // страниц подряд без новых элементов
	// ponytail: не больше 200 страниц (20 000 элементов) — у стран и единиц их сотни.
	for page := start; err == nil; page++ {
		added := 0
		for _, item := range result.Content {
			if item.Code != "" && !seen[item.Code] {
				seen[item.Code] = true
				items = append(items, repository.NCTDictionaryItem{Code: item.Code, NameRu: cleanName(item.Properties.NameRu), NameKk: cleanName(item.Properties.NameKk)})
				added++
			}
		}
		if added == 0 {
			idle++
		} else {
			idle = 0
		}
		if len(result.Content) == 0 || idle >= 2 || result.TotalElements > 0 && len(items) >= result.TotalElements || page >= start+200 {
			return items, nil
		}
		result, err = client.DictionaryItems(ctx, code, page+1, dictionaryPageSize)
	}
	return items, err
}
