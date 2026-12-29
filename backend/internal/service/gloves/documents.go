package gloves

import (
	"archive/zip"
	"bytes"
	"embed"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// Шаблоны — настоящие документы компании. «Марка», спецификация и транспортные расходы заполнены
// данными партии GL-60: программа заменяет их целиком.
//
//go:embed templates/*
var templates embed.FS

const (
	maxDocItems   = 200
	maxNumberLen  = 40
	maxWagonLen   = 40
	documentDates = "02.01.2006"
)

// BuildDocuments заполняет четыре документа партии: инвойс, «Марку», спецификацию и транспортные
// расходы. Суммы приходят готовыми, здесь считаются только итоги таблицы.
func BuildDocuments(in DocInput) ([]File, error) {
	in.Number, in.Wagon = strings.TrimSpace(in.Number), strings.TrimSpace(in.Wagon)
	if err := checkDocInput(in); err != nil {
		return nil, err
	}
	documents := []struct {
		template, name string
		fill           func([]byte, DocInput) ([]byte, error)
	}{
		{"invoice.xlsx", in.Number + ".xlsx", fillInvoice},
		{"marka.xlsx", in.Number + " Марка.xlsx", fillMarka},
		{"spec.docx", "Спецификация " + in.Number + ".docx", fillSpec},
		{"transport.docx", "Транспортные расходы " + in.Number + ".docx", fillTransport},
	}
	files := make([]File, 0, len(documents))
	for _, document := range documents {
		template, err := templates.ReadFile("templates/" + document.template)
		if err != nil {
			return nil, fmt.Errorf("шаблон %s: %w", document.template, err)
		}
		data, err := document.fill(template, in)
		if err != nil {
			return nil, fmt.Errorf("документ «%s»: %w", document.name, err)
		}
		files = append(files, File{Name: document.name, Data: data})
	}
	return files, nil
}

// checkDocInput проверяет данные партии. Номер идёт в имена файлов, поэтому знаки, запрещённые
// в именах Windows, не принимаются.
func checkDocInput(in DocInput) error {
	switch {
	case in.Number == "":
		return &service.ValidationError{Field: "number", Message: "Укажите номер инвойса"}
	case utf8.RuneCountInString(in.Number) > maxNumberLen:
		return &service.ValidationError{Field: "number", Message: fmt.Sprintf("Номер инвойса длиннее %d символов", maxNumberLen)}
	case strings.ContainsAny(in.Number, `/\:*?"<>|`) || strings.ContainsFunc(in.Number, unicode.IsControl):
		return &service.ValidationError{Field: "number", Message: `В номере инвойса нельзя использовать знаки / \ : * ? " < > |`}
	case in.Date.IsZero():
		return &service.ValidationError{Field: "date", Message: "Укажите дату инвойса"}
	case utf8.RuneCountInString(in.Wagon) > maxWagonLen:
		return &service.ValidationError{Field: "wagon", Message: fmt.Sprintf("Номер вагона длиннее %d символов", maxWagonLen)}
	case len(in.Items) == 0:
		return &service.ValidationError{Field: "items", Message: "В партии нет товаров"}
	case len(in.Items) > maxDocItems:
		return &service.ValidationError{Field: "items", Message: fmt.Sprintf("В партии больше %d товаров", maxDocItems)}
	}
	return nil
}

// supplyDeadline — срок поставки: два месяца от даты инвойса. Если такого числа в месяце нет —
// его последний день (31.12 → 28.02).
func supplyDeadline(date time.Time) time.Time {
	year, month, day := date.Date()
	lastDay := time.Date(year, month+3, 0, 0, 0, 0, 0, time.UTC)
	return time.Date(year, month+2, min(day, lastDay.Day()), 0, 0, 0, 0, time.UTC)
}

// SpecPDFName — имя PDF спецификации.
func SpecPDFName(number string) string {
	return "Спецификация " + strings.TrimSpace(number) + ".pdf"
}

// ZipFiles складывает файлы партии в один архив.
func ZipFiles(files []File) ([]byte, error) {
	var result bytes.Buffer
	writer := zip.NewWriter(&result)
	for _, file := range files {
		part, err := writer.Create(file.Name)
		if err != nil {
			return nil, fmt.Errorf("архив, файл «%s»: %w", file.Name, err)
		}
		if _, err := part.Write(file.Data); err != nil {
			return nil, fmt.Errorf("архив, файл «%s»: %w", file.Name, err)
		}
	}
	if err := writer.Close(); err != nil {
		return nil, fmt.Errorf("архив: %w", err)
	}
	return result.Bytes(), nil
}
