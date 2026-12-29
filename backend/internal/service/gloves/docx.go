package gloves

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/shopspring/decimal"
)

const documentPart = "word/document.xml"

var (
	docParagraph      = regexp.MustCompile(`<w:p(?: [^>]*[^/>])?>[\s\S]*?</w:p>`)
	docParagraphStart = regexp.MustCompile(`^<w:p(?: [^>]*)?>(?:<w:pPr>[\s\S]*?</w:pPr>)?`)
	docText           = regexp.MustCompile(`<w:t(?: [^>]*)?>([^<]*)</w:t>`)
	docTableRow       = regexp.MustCompile(`<w:tr(?: [^>]*)?>[\s\S]*?</w:tr>`)
	docParagraphIDs   = regexp.MustCompile(` w14:(?:paraId|textId)="[^"]*"`)
)

// docReplacement — замена текста шаблона; count — в скольких абзацах он должен найтись.
type docReplacement struct {
	old, new string
	count    int
}

func fillSpec(template []byte, in DocInput) ([]byte, error) {
	document, err := readPart(template, documentPart)
	if err != nil {
		return nil, err
	}
	text, err := fillSpecTable(string(document), in.Items)
	if err != nil {
		return nil, err
	}
	return replaceTexts(template, text, []docReplacement{
		{"GL-60", in.Number, 1},
		{"21.02.2027", supplyDeadline(in.Date).Format(documentDates), 1},
	})
}

func fillTransport(template []byte, in DocInput) ([]byte, error) {
	document, err := readPart(template, documentPart)
	if err != nil {
		return nil, err
	}
	return replaceTexts(template, string(document), []docReplacement{
		{"GL-60-Т", in.Number + "-Т", 1},
		{"21.12.2026", in.Date.Format(documentDates), 1},
		{wagonLabel, wagonLabel + in.Wagon, 1},
		{"$840.00", "$" + service.MoneyText(in.DeliveryUSD), 2},
	})
}

// replaceTexts делает замены и собирает документ; остальные части шаблона не меняются.
func replaceTexts(template []byte, document string, replacements []docReplacement) ([]byte, error) {
	for _, replacement := range replacements {
		var count int
		document, count = replaceText(document, replacement.old, replacement.new)
		if count != replacement.count {
			return nil, fmt.Errorf("в шаблоне текст «%s» найден %d раз вместо %d", replacement.old, count, replacement.count)
		}
	}
	return replacePart(template, documentPart, []byte(document))
}

// replaceText заменяет текст внутри абзацев (одно место в абзаце), даже если Word разбил его на
// куски: замена идёт в первый затронутый кусок, из остальных совпавшее убирается. old — без
// знаков & < >. Возвращает число изменённых абзацев.
func replaceText(document, old, new string) (string, int) {
	new = escapeXML(new)
	count := 0
	document = docParagraph.ReplaceAllStringFunc(document, func(paragraph string) string {
		pieces := docText.FindAllStringSubmatchIndex(paragraph, -1)
		var joined strings.Builder
		for _, piece := range pieces {
			joined.WriteString(paragraph[piece[2]:piece[3]])
		}
		from := strings.Index(joined.String(), old)
		if from < 0 {
			return paragraph
		}
		count++
		to, insert := from+len(old), new
		if strings.HasPrefix(new, old) {
			// Текст только дописывается: меняется последний знак, у остальных кусков шрифт свой.
			_, size := utf8.DecodeLastRuneInString(old)
			from, insert = to-size, new[len(old)-size:]
		}
		var result strings.Builder
		copied, offset := 0, 0
		for _, piece := range pieces {
			text := paragraph[piece[2]:piece[3]]
			start, end := max(from-offset, 0), min(to-offset, len(text))
			offset += len(text)
			if start >= end {
				continue
			}
			result.WriteString(paragraph[copied:piece[0]])
			result.WriteString(`<w:t xml:space="preserve">` + text[:start] + insert + text[end:] + `</w:t>`)
			copied, insert = piece[1], ""
		}
		result.WriteString(paragraph[copied:])
		return result.String()
	})
	return document, count
}

// fillSpecTable собирает строки таблицы спецификации по образцу первой строки данных.
func fillSpecTable(document string, items []DocItem) (string, error) {
	rows := docTableRow.FindAllStringIndex(document, -1)
	if strings.Count(document, "<w:tbl>") != 1 || len(rows) < 2 {
		return "", errors.New("в шаблоне спецификации не найдена таблица товаров")
	}
	sample := docParagraphIDs.ReplaceAllString(document[rows[1][0]:rows[1][1]], "")
	if len(docParagraph.FindAllString(sample, -1)) != 4 {
		return "", errors.New("в строке таблицы спецификации должно быть четыре ячейки")
	}
	var result strings.Builder
	result.WriteString(document[:rows[1][0]])
	for _, item := range items {
		// Пары — целые, поэтому String даёт число без дробной части и разделителей.
		cells := []string{strings.TrimSpace(item.Name), item.Pairs.String(),
			commaNumber(service.RoundUnitPrice(item.Price), 4), commaNumber(service.RoundMoney(item.Sum), 2)}
		index := 0
		result.WriteString(docParagraph.ReplaceAllStringFunc(sample, func(paragraph string) string {
			text := escapeXML(cells[index])
			index++
			// Без своего оформления: с w:hint="eastAsia" Word рисует кириллицу китайским шрифтом.
			return docParagraphStart.FindString(paragraph) + `<w:r><w:t xml:space="preserve">` + text + `</w:t></w:r></w:p>`
		}))
	}
	result.WriteString(document[rows[len(rows)-1][1]:])
	return result.String(), nil
}

func commaNumber(value decimal.Decimal, places int32) string {
	return strings.Replace(value.StringFixed(places), ".", ",", 1)
}

func escapeXML(text string) string {
	var result bytes.Buffer
	_ = xml.EscapeText(&result, []byte(text)) // запись в буфер ошибок не даёт
	return result.String()
}

// readPart читает одну часть архива docx или xlsx.
func readPart(document []byte, name string) ([]byte, error) {
	archive, err := zip.NewReader(bytes.NewReader(document), int64(len(document)))
	if err != nil {
		return nil, fmt.Errorf("открыть архив документа: %w", err)
	}
	part, err := archive.Open(name)
	if err != nil {
		return nil, fmt.Errorf("часть документа %s: %w", name, err)
	}
	defer part.Close()
	data, err := io.ReadAll(part)
	if err != nil {
		return nil, fmt.Errorf("часть документа %s: %w", name, err)
	}
	return data, nil
}

// replacePart копирует архив, заменяя одну часть; остальные переносятся без перепаковки.
func replacePart(document []byte, name string, data []byte) ([]byte, error) {
	archive, err := zip.NewReader(bytes.NewReader(document), int64(len(document)))
	if err != nil {
		return nil, fmt.Errorf("открыть архив документа: %w", err)
	}
	var result bytes.Buffer
	writer := zip.NewWriter(&result)
	for _, file := range archive.File {
		if file.Name != name {
			if err := writer.Copy(file); err != nil {
				return nil, fmt.Errorf("часть документа %s: %w", file.Name, err)
			}
			continue
		}
		part, err := writer.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Deflate, Modified: file.Modified})
		if err != nil {
			return nil, fmt.Errorf("часть документа %s: %w", name, err)
		}
		if _, err := part.Write(data); err != nil {
			return nil, fmt.Errorf("часть документа %s: %w", name, err)
		}
	}
	if err := writer.Close(); err != nil {
		return nil, fmt.Errorf("собрать документ: %w", err)
	}
	return result.Bytes(), nil
}
