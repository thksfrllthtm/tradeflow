package nct

// Справочники НКТ: из Excel-шаблона портала (листы OKTRU, «Страна происхождения», «Единица измерения»;
// колонки code, parentCode, nameRu, nameKk) или страны и единицы — из API (коды справочников берутся из
// dictionaryCode атрибутов country и measure_unit).

import (
	"bytes"
	"context"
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
		items := []repository.NCTDictionaryItem{}
		for page := 1; ; page++ {
			result, err := client.DictionaryItems(ctx, code, page, 500)
			if err != nil {
				return counts, err
			}
			for _, item := range result.Content {
				if item.Code != "" {
					items = append(items, repository.NCTDictionaryItem{Code: item.Code, NameRu: cleanName(item.Properties.NameRu), NameKk: cleanName(item.Properties.NameKk)})
				}
			}
			if page >= result.TotalPages || len(result.Content) == 0 || page >= 100 {
				break
			}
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
