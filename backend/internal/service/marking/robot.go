package marking

// Данные для «робота m-ark»: скрипт в браузере на m-ark.asia берёт этот JSON из буфера и заполняет в черновиках
// документ соответствия, производителя и классификацию по размерам. Чего не хватает — в problems строки, а поле — null.

import (
	"context"
	"regexp"
	"strings"
	"time"
)

// RobotPayload — ответ GET /api/marking/files/:id/robot; поля JSON — контракт с роботом.
type RobotPayload struct {
	Version int        `json:"etlMarkRobot"` // версия формата
	File    string     `json:"file"`
	Rows    []RobotRow `json:"rows"`
}

type RobotRow struct {
	SourceRow          int                `json:"sourceRow"`
	Article            string             `json:"article"`
	Color              string             `json:"color"`
	Sizes              []string           `json:"sizes"` // «36», сдвоенный «40-41»
	ConformityDoc      *RobotDoc          `json:"conformityDoc"`
	Manufacturer       *RobotManufacturer `json:"manufacturer"`
	SizeClassification []RobotSize        `json:"sizeClassification"`
	Problems           []string           `json:"problems"`
}

// RobotDoc — документ соответствия; даты — ГГГГ-ММ-ДД.
type RobotDoc struct {
	Number    string `json:"number"`
	IssuedAt  string `json:"issuedAt,omitempty"`
	ExpiresAt string `json:"expiresAt,omitempty"`
}

type RobotManufacturer struct {
	Name    string `json:"name,omitempty"`
	TaxID   string `json:"taxId,omitempty"`
	Address string `json:"address,omitempty"`
}

type RobotSize struct {
	Size     string `json:"size"`
	Category string `json:"category"`
	TNVED    string `json:"tnved"`
	GPC      string `json:"gpc"`
}

// robotCategories — код категории m-ark.asia по КП ВЭД.
var robotCategories = map[string]string{
	"15.20.11": "301809", "15.20.12": "301810", "15.20.13": "301811", "15.20.14": "301812",
	"15.20.21": "301813", "15.20.29": "301814", "15.20.31": "301815", "15.20.32": "301816",
}

// RobotFile — данные робота по сохранённой таблице файла с текущим правилом; нет файла — repository.ErrNotFound.
func (s *Service) RobotFile(ctx context.Context, id int64) (RobotPayload, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return RobotPayload{}, err
	}
	rows, err := fileRows(file)
	if err != nil {
		return RobotPayload{}, err
	}
	rules, err := s.Rules(ctx)
	if err != nil {
		return RobotPayload{}, err
	}
	ApplyRules(rows, rules)
	return RobotPayload{Version: 1, File: file.Name, Rows: RobotRows(rows, rules)}, nil
}

// RobotRows — строки для робота по строкам после ApplyRules; rules — для документа и производителя по правилу.
func RobotRows(rows []Row, rules Rules) []RobotRow {
	out := make([]RobotRow, 0, len(rows))
	for _, row := range rows {
		cells := row.Cells
		r := RobotRow{SourceRow: row.SourceRow, Article: cells["article"].Value, Color: cells["color"].Value, Sizes: []string{}, Problems: []string{}}
		profile, hasProfile := rules.Adult, true
		switch cells["child"].Value {
		case "Нет":
		case "Да":
			profile = rules.Child
		default:
			hasProfile = false
		}

		tokens := sizeTokens(cells["sizes"].Value, cells["pairsPerBox"].Value, cells["totalPairs"].Value)
		var unparsed []string
		for _, t := range tokens {
			if !t.ok {
				unparsed = append(unparsed, "«"+t.text+"»")
			}
			r.Sizes = append(r.Sizes, strings.ReplaceAll(t.label, "/", "-"))
		}
		switch {
		case len(tokens) == 0:
			r.Problems = append(r.Problems, "Размерный ряд не заполнен")
		case unparsed != nil:
			r.Sizes = []string{}
			r.Problems = append(r.Problems, "Размеры не разобраны: "+strings.Join(unparsed, ", "))
		}

		if document, ok := filled(cells["document"]); !ok {
			r.Problems = append(r.Problems, "Документ не заполнен")
		} else if document.By == ByRule && hasProfile {
			d := profile.Document
			r.ConformityDoc = &RobotDoc{Number: d.Number, IssuedAt: d.From, ExpiresAt: d.To}
		} else {
			r.ConformityDoc = humanDocument(strings.TrimSpace(document.Value))
		}

		if producer, ok := filled(cells["producer"]); !ok {
			r.Problems = append(r.Problems, "Производитель не заполнен")
		} else if producer.By == ByRule && hasProfile {
			p := profile.Producer
			r.Manufacturer = &RobotManufacturer{Name: p.Name, TaxID: p.TaxID, Address: p.Address}
		} else {
			name := strings.TrimSpace(producer.Value)
			r.Manufacturer = &RobotManufacturer{Name: name}
			for _, p := range []RuleProducer{rules.Adult.Producer, rules.Child.Producer} {
				if p.Name != "" && p.Name == name {
					r.Manufacturer = &RobotManufacturer{Name: p.Name, TaxID: p.TaxID, Address: p.Address}
					break
				}
			}
		}

		var problems []string
		r.SizeClassification, problems = robotClassification(cells, r.Sizes)
		if len(r.Sizes) > 0 {
			r.Problems = append(r.Problems, problems...)
		}
		out = append(out, r)
	}
	return out
}

// filled — ячейка с непустым значением и не вопрос.
func filled(cell Cell) (Cell, bool) {
	return cell, strings.TrimSpace(cell.Value) != "" && cell.Status != StatusAsk
}

var (
	humanDocumentRe = regexp.MustCompile(`(?i)^(?:(?:декларация|сертификат)\s+)?(.+?)` +
		`(?:,\s*(?:(\d{2}\.\d{2}\.\d{4})\s*[-–—]\s*(\d{2}\.\d{2}\.\d{4})|с\s+(\d{2}\.\d{2}\.\d{4})|до\s+(\d{2}\.\d{2}\.\d{4})))?$`)
	// tnvedPartLabelsRe — разделитель первой и последней метки части «36–37».
	tnvedPartLabelsRe = regexp.MustCompile(`\s*[-–—]\s*`)
)

// humanDocument — документ, вписанный человеком: «[Декларация|Сертификат ]НОМЕР[, ДД.ММ.ГГГГ – ДД.ММ.ГГГГ]» (или
// «, с …» / «, до …»); не разобрался — номер — всё значение, без дат.
func humanDocument(value string) *RobotDoc {
	m := humanDocumentRe.FindStringSubmatch(value)
	if m == nil {
		return &RobotDoc{Number: value}
	}
	doc := &RobotDoc{Number: strings.TrimSpace(m[1])}
	for _, d := range []struct {
		text   string
		target *string
	}{{m[2], &doc.IssuedAt}, {m[3], &doc.ExpiresAt}, {m[4], &doc.IssuedAt}, {m[5], &doc.ExpiresAt}} {
		if d.text == "" {
			continue
		}
		parsed, err := time.Parse("02.01.2006", d.text)
		if err != nil {
			return &RobotDoc{Number: value}
		}
		*d.target = parsed.Format(time.DateOnly)
	}
	return doc
}

// robotClassification — категория, ТН ВЭД и GPC на каждый размер sizes; nil — чего-то нет (причины — вторым
// значением). ТН ВЭД — текст tnvedCell «36–37: 6403911100; 38–41: 6403911800» (сдвоенный размер — «40/41»), части
// по порядку покрывают размеры ровно один раз.
func robotClassification(cells map[string]Cell, sizes []string) ([]RobotSize, []string) {
	var problems []string
	category := ""
	if kpved, ok := filled(cells["kpved"]); !ok {
		problems = append(problems, "КП ВЭД не заполнен")
	} else if category = robotCategories[strings.TrimSpace(kpved.Value)]; category == "" {
		problems = append(problems, "КП ВЭД «"+strings.TrimSpace(kpved.Value)+"» нет в списке m-ark.asia")
	}
	gpc := strings.TrimSpace(cells["gpc"].Value)
	if _, ok := filled(cells["gpc"]); !ok {
		problems = append(problems, "GPC не заполнен")
	} else if !gpcRe.MatchString(gpc) {
		problems = append(problems, "GPC «"+gpc+"» — нужно 8 цифр")
	}
	tnved := strings.TrimSpace(cells["tnved"].Value)
	codes := make([]string, len(sizes))
	if tnved == "" {
		problems = append(problems, "ТН ВЭД по размерам не заполнен")
	} else {
		var missing []string
		i, matched := 0, true
		for part := range strings.SplitSeq(tnved, ";") {
			labels, code, _ := strings.Cut(part, ":")
			labels, code = strings.TrimSpace(labels), strings.TrimSpace(code)
			if !tnvedRe.MatchString(code) {
				missing = append(missing, labels)
			}
			bounds := tnvedPartLabelsRe.Split(labels, -1)
			if len(bounds) > 2 || i >= len(sizes) || strings.ReplaceAll(bounds[0], "/", "-") != sizes[i] {
				matched = false
				continue
			}
			last := strings.ReplaceAll(bounds[len(bounds)-1], "/", "-")
			for ; i < len(sizes); i++ {
				codes[i] = code
				if sizes[i] == last {
					break
				}
			}
			if i == len(sizes) {
				matched = false
				continue
			}
			i++
		}
		switch {
		case missing != nil:
			problems = append(problems, "ТН ВЭД для размеров "+strings.Join(missing, ", ")+" не указан")
		case !matched || i != len(sizes):
			problems = append(problems, "ТН ВЭД по размерам не совпадает с размерным рядом")
		}
	}
	if problems != nil || len(sizes) == 0 {
		return nil, problems
	}
	out := make([]RobotSize, len(sizes))
	for i, size := range sizes {
		out[i] = RobotSize{Size: size, Category: category, TNVED: codes[i], GPC: gpc}
	}
	return out, nil
}
