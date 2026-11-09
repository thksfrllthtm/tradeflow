package legalacts

import (
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// ParseOptions — как разбирать акт (из реестра).
type ParseOptions struct {
	// MeasureType — вид меры акта: cs, sanitary, sgr, vet, phyto, license, ban, marking, specific_goods. Даёт
	// required_doc строкам без колонки документа.
	MeasureType string
	// From, To — начало и конец перечня в тексте акта (абзац, содержащий строку; пусто — весь акт).
	From, To string
	// TextCodes — коды в тексте, а не в таблице (приказы о запретах: «код …: 1001», «субпозиции 0808 10»).
	TextCodes bool
}

// Item — строка перечня.
type Item struct {
	CodePrefix         string
	Partial, Exclusion bool
	Text               string // наименование с пунктом и подпунктом
	Doc                string // документ как в акте
	RequiredDoc        string // СС, ДС, СС/ДС, СГР, …
	Section            string
	Quote              string    // дословно из акта (проверено по PlainText)
	ValidFrom          time.Time // нулевое — с даты акта
}

// ParseReport — итог разбора для администратора (legal_act_revisions.parse_report).
type ParseReport struct {
	Tables       int      `json:"tables"`
	ListTables   int      `json:"list_tables"`
	Rows         int      `json:"rows"`
	Items        int      `json:"items"`
	Partial      int      `json:"partial"`
	Exclusions   int      `json:"exclusions"`
	Groups       int      `json:"groups"`
	DatePhases   int      `json:"date_phases,omitempty"`
	NoDate       int      `json:"no_date,omitempty"`
	Notes        int      `json:"notes"`
	Unrecognized int      `json:"unrecognized"`
	Samples      []string `json:"unrecognized_samples,omitempty"`
	BadQuotes    int      `json:"bad_quotes,omitempty"`
	// NotInNomenclature — строк с кодом, которого нет в текущей номенклатуре (заполняет Sync).
	NotInNomenclature        int      `json:"not_in_nomenclature,omitempty"`
	NotInNomenclatureSamples []string `json:"not_in_nomenclature_samples,omitempty"`
	// Suggested — из них с предложенным новым кодом (ждут подтверждения администратора).
	Suggested int `json:"suggested,omitempty"`
	// ExportOnly — таблиц в разделах только о вывозе (не разбираются: база — о ввозе).
	ExportOnly int `json:"export_only,omitempty"`
	// Duplicates — одинаковых строк (оставлена одна).
	Duplicates int `json:"duplicates,omitempty"`
	// Removed — строк «позиция исключена решением …» (пропущены).
	Removed int `json:"removed,omitempty"`
}

const (
	maxQuoteRunes   = 1500
	maxContextRunes = 300
	maxSamples      = 15
)

var (
	topItem     = regexp.MustCompile(`^(\d+)\.\s`)
	subItem     = regexp.MustCompile(`^(\d+)\)\s`)
	numbersRow  = regexp.MustCompile(`^\d{1,2}\.?$`)
	sectionLine = regexp.MustCompile(`^(?:(?:Раздел|РАЗДЕЛ|Глава|ГЛАВА)\s+\S+|(?:ПЕРЕЧЕНЬ|Перечень)\s|\d+\.\d+(?:\.\d+)*\.?\s+\S)`)
	// removedRow — позиция исключена изменяющим актом (не «за исключением»).
	removedRow = regexp.MustCompile(`(?i)исключен[аоы]?\s+(?:решением|приказом|постановлением|распоряжением)`)
	// groupsInText — перечень групп в тексте: «(из следующих групп ТН ВЭД ЕАЭС: 02-05…)», «(из группы ТН ВЭД ЕАЭС 33)».
	groupsInText = regexp.MustCompile(`(?i)из\s+(?:следующих\s+)?групп`)
	textCode     = regexp.MustCompile(`(?i)(?:код[^:]{0,160}:\s*|субпозиц\S*\s+|товарн\S*\s+позици\S*\s+)((?:из\s+)?\d[\d ]*\d)`)
)

// Parse — строки перечня акта: таблицы с колонкой кодов, перечни групп в тексте, коды в тексте (запреты).
func Parse(content []byte, options ParseOptions) ([]Item, ParseReport) {
	report := ParseReport{}
	blocks := inRange(parseBlocks(content), options.From, options.To)
	plain := squash(PlainText(content))
	var items []Item
	section := ""
	// previous — колонки предыдущей таблицы с заголовком: следующая сразу за ней таблица без своего заголовка
	// той же ширины — её продолжение (заголовок и строки бывают разными таблицами); абзац между таблицами
	// разрывает связь. orphan — у таблицы с заголовком нет строк: строки перечня выпали из таблицы в абзацы
	// (такое бывает в adilet).
	var previous *columns
	orphan, sectionOpen := false, false
	for index, b := range blocks {
		if b.table == nil {
			previous = nil
			switch {
			case sectionLine.MatchString(b.text):
				section, sectionOpen = truncateRunes(b.text, 300), true
			case sectionOpen && continuation(b.text):
				// Заголовок раздела перенесён на следующую строку: «1.8. Изделия из … | гренландского тюленя,
				// запрещенные к ввозу».
				section = truncateRunes(section+" "+b.text, 300)
			default:
				sectionOpen = false
			}
			if exportOnly(section) {
				continue
			}
			found := parseParagraph(b.text, section, options, &report)
			if len(found) == 0 && orphan {
				found = inlineCodes(b.text, section, options, &report)
			}
			items = append(items, found...)
			continue
		}
		report.Tables++
		sectionOpen = false
		if exportOnly(section) {
			report.ExportOnly++
			continue
		}
		cols, ok := tableColumns(b.table.grid)
		if previous != nil && (!ok || !cols.named) && cols.width == previous.width {
			cols, ok = *previous, true
			cols.header = 0
		}
		if !ok {
			orphan = false
			continue
		}
		if cols.named {
			copied := cols
			previous = &copied
		}
		rows := tableItems(b.table, cols, section, options, &report)
		orphan = cols.named && len(rows) == 0
		if len(rows) > 0 {
			report.ListTables++
			attachNotes(rows, blocks[index+1:], &report)
		}
		items = append(items, rows...)
	}
	// Цитата обязана дословно стоять в тексте акта; строка без неё не сохраняется. Повторы (сводная редакция
	// перечисляет те же группы дважды, одна позиция «из» несколько раз) — одной строкой.
	kept := items[:0]
	seen := map[Item]bool{}
	for _, item := range items {
		if item.Quote == "" || !strings.Contains(plain, squash(item.Quote)) {
			report.BadQuotes++
			continue
		}
		if seen[item] {
			report.Duplicates++
			continue
		}
		seen[item] = true
		kept = append(kept, item)
	}
	report.Items = len(kept)
	for _, item := range kept {
		if item.Partial {
			report.Partial++
		}
		if item.Exclusion {
			report.Exclusions++
		}
		if len(item.CodePrefix) <= 4 && !item.Exclusion {
			report.Groups++
		}
	}
	return kept, report
}

// inRange — блоки от абзаца с from до абзаца с to (не включая); пустые маркеры — весь акт.
func inRange(blocks []block, from, to string) []block {
	start, end := 0, len(blocks)
	if from != "" {
		start = -1
		for index, b := range blocks {
			if b.table == nil && strings.Contains(b.text, from) {
				start = index
				break
			}
		}
		if start < 0 {
			return nil
		}
	}
	if to != "" {
		for index := start + 1; index < len(blocks); index++ {
			if blocks[index].table == nil && strings.Contains(blocks[index].text, to) {
				end = index
				break
			}
		}
	}
	return blocks[start:end]
}

// columns — роли колонок таблицы.
type columns struct {
	code, doc, date, note int
	skip                  map[int]bool // номер п/п и роли выше — не наименование
	header                int          // строк заголовка
	width                 int
	named                 bool // колонки по заголовку, а не угаданы
	// flags — колонки «да/нет» («Разрешение на ввоз (да/нет)»): в наименование идут с подписью.
	flags map[int]string
}

// tableColumns — колонки по заголовку («Код ТН ВЭД», «Документ…», «Дата введения», «Примечание», «№ п/п»), а
// без заголовка — колонка, в которой большинство ячеек — коды.
func tableColumns(grid [][]string) (columns, bool) {
	cols := columns{code: -1, doc: -1, date: -1, note: -1, skip: map[int]bool{}, flags: map[int]string{}}
	for row := 0; row < len(grid) && row < 4; row++ {
		codeBefore := cols.code
		for column, cell := range grid[row] {
			lower := strings.ToLower(cell)
			switch {
			case strings.Contains(lower, "код") && (strings.Contains(lower, "тн") || strings.Contains(lower, "вэд") || strings.Contains(lower, "номенклатур")):
				if cols.code < 0 {
					cols.code = column
				}
			case strings.Contains(lower, "документ") || strings.Contains(lower, "форма оценки"):
				if cols.doc < 0 {
					cols.doc = column
				}
			case strings.Contains(lower, "дата введения"):
				cols.date = column
			case strings.HasPrefix(lower, "примечани"):
				cols.note = column
			case strings.HasPrefix(lower, "№") || strings.Contains(lower, "п/п"):
				cols.skip[column] = true
			case strings.Contains(lower, "да/нет"):
				cols.flags[column] = strings.TrimSpace(strings.Split(squash(cell), "(")[0])
				cols.skip[column] = true
			}
		}
		if cols.code >= 0 && codeBefore < 0 {
			cols.header = row + 1
		}
	}
	for _, row := range grid {
		cols.width = max(cols.width, len(row))
	}
	cols.named = cols.code >= 0
	if cols.code < 0 {
		cols.code = guessCodeColumn(grid)
		if cols.code < 0 {
			return cols, false
		}
	}
	for _, column := range []int{cols.code, cols.doc, cols.date, cols.note} {
		if column >= 0 {
			cols.skip[column] = true
		}
	}
	return cols, true
}

// guessCodeColumn — колонка, где не меньше трёх и больше половины непустых ячеек целиком из кодов.
func guessCodeColumn(grid [][]string) int {
	best, bestCount := -1, 0
	width := 0
	for _, row := range grid {
		width = max(width, len(row))
	}
	for column := 0; column < width; column++ {
		codes, filled := 0, 0
		for _, row := range grid {
			if column >= len(row) || row[column] == "" {
				continue
			}
			filled++
			if found, unrecognized := parseCodes(row[column], false); len(found) > 0 && len(unrecognized) == 0 && codeCell(row[column]) {
				codes++
			}
		}
		if codes >= 3 && codes*2 > filled && codes > bestCount {
			best, bestCount = column, codes
		}
	}
	return best
}

// codeCell — в ячейке нет слов, кроме «из», «кроме», «групп…» (иначе это наименование с цифрами).
func codeCell(cell string) bool {
	words := 0
	for _, field := range strings.Fields(strings.ToLower(cell)) {
		if strings.IndexFunc(field, func(r rune) bool { return r >= 'а' && r <= 'я' || r == 'ё' }) >= 0 {
			switch {
			case field == "из", strings.HasPrefix(field, "кроме"), strings.HasPrefix(field, "групп"), field == "за", field == "исключением":
			default:
				words++
			}
		}
	}
	return words == 0
}

func tableItems(t *table, cols columns, section string, options ParseOptions, report *ParseReport) []Item {
	var items []Item
	heading, top, sub, topNumber := "", "", "", ""
	inheritedDoc := ""
	for row := cols.header; row < len(t.grid); row++ {
		cells := t.grid[row]
		if skipRow(cells, cols) {
			continue
		}
		// Позиция исключена из перечня («… исключена решением Комиссии … № 831») — её коды уже не действуют.
		if removedRow.MatchString(strings.Join(cells, " ")) {
			report.Removed++
			continue
		}
		if fullWidth(cells) {
			heading = truncateRunes(squash(cells[0]), maxContextRunes)
			top, sub, topNumber, inheritedDoc = "", "", "", ""
			continue
		}
		// Наименование, объединённое с колонкой кода (colspan), сдвигает коды и документ вправо.
		shift := 0
		if !codeCell(cell(cells, cols.code)) {
			for offset := 1; cols.code+offset < len(cells); offset++ {
				if text := cell(cells, cols.code+offset); text != "" && codeCell(text) && strings.ContainsAny(text, "0123456789") {
					shift = offset
					break
				}
			}
			// В колонке кода предложение, а кодов нет нигде правее — строка примечаний внутри таблицы
			// («2. В настоящий перечень включаются только товары…»): не позиция перечня.
			if shift == 0 && noteRow(cell(cells, cols.code)) {
				report.Notes++
				continue
			}
		}
		rowCols := cols
		if shift > 0 {
			rowCols = shiftColumns(cols, shift)
		}
		name := rowName(cells, rowCols)
		doc := cell(cells, rowCols.doc)
		codeText := cell(cells, rowCols.code)
		codes, unrecognized := parseCodes(codeText, false)
		report.Rows++
		for _, fragment := range unrecognized {
			report.Unrecognized++
			if len(report.Samples) < maxSamples {
				report.Samples = append(report.Samples, truncateRunes(fragment, 80)+" ← "+truncateRunes(t.quotes[row], 100))
			}
		}
		// Пункт «N.» и подпункт «N)» — контекст строк ниже; документ пункта действует на его подпункты.
		if match := topItem.FindStringSubmatch(name); match != nil {
			top, sub, topNumber, inheritedDoc = truncateRunes(name, maxContextRunes), "", match[1], doc
		} else if subItem.MatchString(name) {
			sub = truncateRunes(name, maxContextRunes)
			if doc != "" {
				inheritedDoc = doc
			}
		} else if len(codes) == 0 && doc != "" {
			inheritedDoc = doc
		}
		if len(codes) == 0 {
			continue
		}
		if doc == "" {
			doc = inheritedDoc
		}
		note := cell(cells, rowCols.note)
		noteCodes, _ := parseCodes(note, false)
		for index := range noteCodes {
			noteCodes[index].exclusion = noteCodes[index].exclusion || exclusionWord.MatchString(note)
		}
		text := joinContext(heading, top, sub, name)
		if note != "" && len(noteCodes) == 0 {
			text += " (примечание: " + truncateRunes(squash(note), maxContextRunes) + ")"
		}
		base := Item{
			Text: text, Doc: squash(doc), RequiredDoc: requiredDoc(doc, section, options.MeasureType),
			Section: joinNonEmpty(", ", section, numberRef(topNumber)), Quote: truncateRunes(t.quotes[row], maxQuoteRunes),
		}
		phases := []datePhase{{}}
		if rowCols.date >= 0 {
			if found := datePhases(cell(cells, rowCols.date)); len(found) > 0 {
				phases = found
				report.DatePhases += len(found)
			} else {
				report.NoDate++
			}
		}
		for _, phase := range phases {
			for _, code := range append(codes, noteCodes...) {
				item := base
				item.CodePrefix, item.Partial, item.Exclusion = code.prefix, code.partial, code.exclusion
				item.ValidFrom = phase.from
				if len(phases) > 1 && phase.condition != "" {
					item.Text += " — " + phase.condition
				}
				items = append(items, item)
			}
		}
	}
	return items
}

// skipRow — строка нумерации колонок («1 | 2 | 3 | 4»), повтор заголовка или пустая.
func skipRow(cells []string, cols columns) bool {
	filled, numbers := 0, 0
	for _, cell := range cells {
		if cell = strings.TrimSpace(cell); cell == "" {
			continue
		}
		filled++
		if numbersRow.MatchString(cell) {
			numbers++
		}
	}
	if filled == 0 || numbers == filled {
		return true
	}
	lower := strings.ToLower(cell(cells, cols.code))
	return strings.Contains(lower, "код") && strings.Contains(lower, "вэд")
}

// fullWidth — строка из одной объединённой ячейки на всю ширину («Группа I», «I. Подкарантинная продукция»).
func fullWidth(cells []string) bool {
	if len(cells) < 2 || strings.TrimSpace(cells[0]) == "" {
		return false
	}
	for _, cell := range cells[1:] {
		if cell != cells[0] {
			return false
		}
	}
	return true
}

func rowName(cells []string, cols columns) string {
	var parts []string
	seen := map[string]bool{}
	for column, cell := range cells {
		cell = squash(cell)
		if cols.skip[column] || cell == "" || seen[cell] {
			continue
		}
		seen[cell] = true
		parts = append(parts, cell)
	}
	for column := range cells {
		if label, ok := cols.flags[column]; ok {
			if value := squash(cells[column]); value != "" {
				parts = append(parts, "("+label+": "+value+")")
			}
		}
	}
	return strings.Join(parts, " ")
}

func cell(cells []string, column int) string {
	if column < 0 || column >= len(cells) {
		return ""
	}
	return cells[column]
}

func joinContext(parts ...string) string {
	var kept []string
	for _, part := range parts {
		if part = strings.TrimSpace(part); part != "" && (len(kept) == 0 || kept[len(kept)-1] != part) {
			kept = append(kept, part)
		}
	}
	return strings.Join(kept, " — ")
}

func joinNonEmpty(separator string, parts ...string) string {
	var kept []string
	for _, part := range parts {
		if part != "" {
			kept = append(kept, part)
		}
	}
	return strings.Join(kept, separator)
}

func numberRef(number string) string {
	if number == "" {
		return ""
	}
	return "п. " + number
}

// requiredDoc — документ строки коротко: по колонке документа, иначе по разделу акта, иначе по виду меры акта.
func requiredDoc(doc, section, measureType string) string {
	// «Сертификат» без «соответствия» — ветеринарный, фитосанитарный и прочие: это не СС.
	doc = squash(doc)
	lower := strings.ToLower(doc)
	conformity := strings.Contains(lower, "соответств")
	certificate, declaration := conformity && strings.Contains(lower, "сертификат"), conformity && strings.Contains(lower, "деклараци")
	switch {
	case certificate && declaration:
		return "СС/ДС"
	case strings.Contains(lower, "государственной регистрации"):
		return "СГР"
	case certificate:
		return "СС"
	case declaration:
		return "ДС"
	case doc != "":
		return truncateRunes(squash(doc), 120)
	}
	lowerSection := strings.ToLower(section)
	switch {
	case strings.Contains(lowerSection, "государственной регистрации"):
		return "СГР"
	case strings.Contains(lowerSection, "санитарно-эпидемиологическ"):
		return "санэпиднадзор"
	case strings.Contains(lowerSection, "запрещ"):
		return "запрет ввоза"
	}
	return map[string]string{
		"cs": "СС/ДС", "ds": "ДС", "sgr": "СГР", "sanitary": "санэпиднадзор", "vet": "ветеринарный контроль",
		"phyto": "фитосанитарный контроль", "license": "лицензия/разрешение", "ban": "запрет ввоза",
		"marking": "маркировка", "specific_goods": "лицензия (специфические товары)",
	}[measureType]
}

// parseParagraph — строки из абзаца: перечень групп («из следующих групп ТН ВЭД ЕАЭС: 02-05, 07-25») или
// коды в тексте приказа о запрете.
func parseParagraph(text, section string, options ParseOptions, report *ParseReport) []Item {
	lower := strings.ToLower(text)
	var codes []codeRef
	name := text
	switch {
	case groupsInText.MatchString(text) && strings.Contains(lower, "тн вэд"):
		start := strings.Index(lower, "групп")
		list := text[start:]
		if colon := strings.LastIndex(list, ":"); colon >= 0 {
			list = list[colon+1:]
		} else if digit := strings.IndexAny(list, "0123456789"); digit >= 0 {
			list = list[digit:]
		}
		var unrecognized []string
		codes, unrecognized = parseCodes(strings.TrimRight(strings.TrimSpace(list), ").;"), true)
		for _, fragment := range unrecognized {
			report.Unrecognized++
			if len(report.Samples) < maxSamples {
				report.Samples = append(report.Samples, truncateRunes(fragment, 120))
			}
		}
		if open := strings.Index(text, "(из"); open > 0 {
			name = strings.TrimSpace(text[:open])
		}
	case options.TextCodes:
		for _, match := range textCode.FindAllStringSubmatch(text, -1) {
			found, _ := parseCodes(match[1], false)
			codes = append(codes, found...)
		}
	}
	if len(codes) == 0 {
		return nil
	}
	report.Rows++
	var items []Item
	for _, code := range codes {
		items = append(items, Item{
			CodePrefix: code.prefix, Partial: code.partial, Exclusion: code.exclusion,
			Text: truncateRunes(name, maxQuoteRunes), RequiredDoc: requiredDoc("", section, options.MeasureType),
			Section: section, Quote: truncateRunes(text, maxQuoteRunes),
		})
	}
	return items
}

// attachNotes — примечания после таблицы («Из товарной позиции 3403 … подлежат исключительно…», «* …»):
// к строкам, код которых связан с кодом примечания, дописывается текст примечания.
func attachNotes(items []Item, after []block, report *ParseReport) {
	for _, b := range after {
		if b.table != nil || sectionLine.MatchString(b.text) {
			return
		}
		lower := strings.ToLower(b.text)
		if !strings.HasPrefix(lower, "примечани") && !strings.HasPrefix(b.text, "*") && !strings.Contains(lower, "из товарной позиции") {
			continue
		}
		report.Notes++
		codes, _ := parseCodes(b.text, false)
		for index := range items {
			for _, code := range codes {
				if strings.HasPrefix(items[index].CodePrefix, code.prefix) || strings.HasPrefix(code.prefix, items[index].CodePrefix) {
					items[index].Text += " (примечание: " + truncateRunes(b.text, maxContextRunes) + ")"
					break
				}
			}
		}
	}
}

func truncateRunes(value string, limit int) string {
	if utf8.RuneCountInString(value) <= limit {
		return value
	}
	runes := []rune(value)
	return string(runes[:limit])
}

// shiftColumns — роли колонок, сдвинутые вправо (кроме наименования).
func shiftColumns(cols columns, shift int) columns {
	moved := cols
	moved.skip = map[int]bool{}
	for _, column := range []*int{&moved.code, &moved.doc, &moved.date, &moved.note} {
		if *column >= 0 {
			*column += shift
			moved.skip[*column] = true
		}
	}
	for column := range cols.skip {
		if column != cols.code && column != cols.doc && column != cols.date && column != cols.note {
			moved.skip[column] = true
		}
	}
	return moved
}

// inlineCodes — строка перечня, выпавшая из таблицы в абзац: «Временно устанавливаемые 9508 21 000 0 9508 22
// 000 0 … аттракционы»: полные коды прямо в тексте.
func inlineCodes(text, section string, options ParseOptions, report *ParseReport) []Item {
	matches := fullCode.FindAllString(text, -1)
	if len(matches) == 0 {
		return nil
	}
	report.Rows++
	name := squash(fullCode.ReplaceAllString(text, " "))
	var items []Item
	for _, match := range matches {
		codes, _ := parseCodes(match, false)
		for _, code := range codes {
			items = append(items, Item{
				CodePrefix: code.prefix, Partial: code.partial, Text: truncateRunes(name, maxQuoteRunes),
				RequiredDoc: requiredDoc(text, section, options.MeasureType), Section: section, Quote: truncateRunes(text, maxQuoteRunes),
			})
		}
	}
	return items
}

// continuation — строка продолжает предыдущую (начинается со строчной буквы).
func continuation(text string) bool {
	for _, r := range text {
		return r >= 'а' && r <= 'я' || r == 'ё'
	}
	return false
}

// exportOnly — раздел только о вывозе («…запрещенные к вывозу», «ограничения экспорта»), без ввоза.
func exportOnly(section string) bool {
	lower := strings.ToLower(section)
	export := strings.Contains(lower, "вывоз") || strings.Contains(lower, "экспорт")
	return export && !strings.Contains(lower, "ввоз") && !strings.Contains(lower, "импорт")
}

// Clean — разбор можно сделать действующим без просмотра: цитаты все на месте, нераспознанных фрагментов не
// больше max(5, 2 % строк).
func (r ParseReport) Clean() bool {
	return r.BadQuotes == 0 && r.Unrecognized <= max(5, r.Rows/50)
}

// noteRow — текст примечания: начинается с «Примечани…» или с номера пункта и длинного предложения.
func noteRow(text string) bool {
	text = squash(text)
	return strings.HasPrefix(strings.ToLower(text), "примечани") || (topItem.MatchString(text) && utf8.RuneCountInString(text) > 60)
}
