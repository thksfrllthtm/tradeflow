// Package marking готовит заказ на маркировку обуви для сайта m-ark.asia: читает Excel поставщика (parse.go),
// приводит значения к выпадающим спискам сайта словарём (здесь).
// Что словарь не решил, остаётся в статусе pending — его решает ИИ или человек поверх пакета.
package marking

import (
	_ "embed"
	"encoding/json"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// MaxRows — больше строк в одном заказе не бывает.
const MaxRows = 5000

const (
	StatusOK      = "ok"
	StatusFixed   = "fixed"
	StatusAI      = "ai"
	StatusAsk     = "ask"
	StatusPending = "pending" // только внутри разбора: ждёт ИИ
)

// Причины вопроса (Cell.Reason при status ask).
const (
	ReasonBoxes = "boxes" // коробок × пар в коробке ≠ итого
	ReasonSizes = "sizes" // размеры не сходятся с итого / посчитаны как на одну коробку
)

// Значения Cell.By.
const (
	// ByHuman — правка человека в таблице; ставит frontend, backend не выставляет. Константа оставлена:
	// это значение есть в сохранённых таблицах и в коде frontend.
	ByHuman = "человек"
	// ByCalc — значение посчитано из коробок и пар в коробке.
	ByCalc = "расчёт"
)

type Cell struct {
	Source  string   `json:"source"`
	Value   string   `json:"value"`
	Status  string   `json:"status"`
	By      string   `json:"by,omitempty"`
	Options []string `json:"options,omitempty"`
	Note    string   `json:"note,omitempty"`
	// Reason — причина вопроса (status ask): ReasonBoxes — коробок × пар в коробке ≠ итого, ReasonSizes — размеры
	// не сходятся с итого / посчитаны как на одну коробку; пусто — причина не размечена.
	Reason string `json:"reason,omitempty"`
	// Was — значение, которое стояло до замены ИИ по фото (PhotoKinds); пусто — ИИ не заменял.
	Was string `json:"was,omitempty"`
	// From — откуда значение: подпись столбца файла («C «Наименование»»), «по полу, …», «по правилу»; пусто — не
	// из файла или файл разобран раньше. Source — ключ группировки одинаковых текстов, поэтому подпись отдельно.
	From string `json:"from,omitempty"`
}

// Row — строка заказа. Stage, StageNote, Marks — этап 3 (выдача кодов, stages.go): статус строки (Stage…), причина
// отклонения и число выданных кодов; ставит только SetStages, сохранение таблицы их не меняет (SaveFile). В Cells их нет:
// отпечатки проверки (rowPrint) от статусов не зависят.
type Row struct {
	SourceRow int             `json:"sourceRow"`
	Cells     map[string]Cell `json:"cells"`
	Stage     string          `json:"stage,omitempty"`
	StageNote string          `json:"stageNote,omitempty"`
	Marks     int             `json:"marks,omitempty"`
	// BoxNo — номер строки для кода коробки (15271-002-001): выдаётся один раз из marking_box_no_seq при первой выдаче
	// кодов (SetStages) и потом не меняется; 0 — ещё не выдан.
	BoxNo int64 `json:"boxNo,omitempty"`
	// Applied — «Коды нанесены»: владелец заказа отметил, что на товар строки наклеили все её коды (SetApplied); бывает
	// только у полученной строки, снимается вместе с её кодами (SetStages); без отметки строку не отправить логистике
	// (CreateShipment). Сохранение таблицы её не меняет (SaveFile).
	Applied bool `json:"applied,omitempty"`
	// AppliedAt — когда поставили отметку Applied; нет отметки — nil (setRows).
	AppliedAt *time.Time `json:"appliedAt,omitempty"`
	// Edit — правка строки по просьбе владельца заказа (Edit…, edits.go), EditNote — причина отказа. Added — строка добавлена на
	// сайте, а не из файла; Photo — ключ её фото в хранилище. Все ставит только сервер, присланное не принимается
	// (SaveFile).
	Edit     string `json:"edit,omitempty"`
	EditNote string `json:"editNote,omitempty"`
	// EditAt — когда владелец попросил изменить строку; просьбы без ответа (EditAsked) нет — nil (setRows).
	EditAt *time.Time `json:"editAt,omitempty"`
	Added  bool       `json:"added,omitempty"`
	Photo  string     `json:"photo,omitempty"`
	// Locked — строка закрыта: её значения не меняются, сама она не удаляется (SaveFile) — у неё есть выданные коды, а
	// владельцу отправленного заказа (клиенту, поставщику) закрыта любая, кроме открытой для правки (EditOpen).
	// Только для ответа (lockRows, lockSentRows), клиенту — и пока маркировки закрыты; в базе не хранится, присланное не принимается
	// (setRows).
	Locked bool `json:"locked,omitempty"`
}

// Значения Row.Stage; "" — статуса нет.
const (
	StageProcessing = "processing"
	StageReceived   = "received"
	StageRejected   = "rejected"
)

// Значения Row.Edit; "" — правки нет.
const (
	EditAsked   = "asked"   // владелец просит изменить строку с кодами или отклонённую, ответа ещё нет
	EditOpen    = "open"    // импортёр разрешил: кодов у строки нет, владелец её меняет и отправит снова
	EditRefused = "refused" // импортёр отказал, причина — EditNote
)

type Field struct {
	Key     string   `json:"key"`
	Title   string   `json:"title"`
	Options []string `json:"options,omitempty"`
	Added   []string `json:"added,omitempty"` // значения, добавленные к списку сайта (options.go), — они же в конце Options
	Rule    bool     `json:"rule,omitempty"`  // поле правила маркировок (rules.go): клиенту не показывается
	Fixed   bool     `json:"fixed,omitempty"` // встроенные значения списка не удаляются (fixedFields, options.go)
}

type Result struct {
	FileName string   `json:"fileName"`
	Sheets   []string `json:"sheets"`
	Sheet    string   `json:"sheet"`
	Fields   []Field  `json:"fields"`
	Rows     []Row    `json:"rows"`

	raw []map[string]string // сырые значения строк для Pending.Context, параллельно Rows
}

// Pending — одно уникальное значение, которое не решил словарь и которое надо отдать ИИ.
type Pending struct {
	Field   string            // key поля-списка
	Source  string            // исходный текст
	Context map[string]string // сырые значения одной строки-примера: name, gender, color, upper, lining, sole
}

//go:embed options.json
var optionsJSON []byte

var lists = func() map[string]Field {
	var parsed map[string]Field
	if err := json.Unmarshal(optionsJSON, &parsed); err != nil {
		panic("marking: options.json: " + err.Error())
	}
	return parsed
}()

// nameField — «Наименование» сайта, столбец со списком (options.json, меняется через options.go): разбор его не
// заполняет, ставят импортер, модератор или администратор — вручную или кнопкой «Наименования по фото» (PhotoNames);
// клиент его не видит и не присылает (clientHidden).
const nameField = "name"

// fieldOrder — порядок столбцов сайта; заголовки списков берутся из options.json.
var fieldOrder = []Field{
	{Key: "brand"}, {Key: "article", Title: "Артикул"}, {Key: nameField, Title: "Наименование"},
	{Key: "color"}, {Key: "kind"}, {Key: "child"}, {Key: "gender"},
	{Key: "usage"}, {Key: "upper"}, {Key: "lining"}, {Key: "sole"}, {Key: "heel", Title: "Высота каблука"},
	{Key: "sizes", Title: "Размерный ряд"}, {Key: "boxes", Title: "Количество коробок"},
	{Key: "pairsPerBox", Title: "Количество пар в одной коробке"}, {Key: "totalPairs", Title: "Итого пар"},
}

// Fields — 16 полей в порядке сайта, у списков — варианты, за ними 2 поля сайта со значением «Нет» (markFields)
// и 5 полей правила маркировок (ruleFields). Options — действующий список (встроенные без скрытых + добавленные),
// Added — добавленные, Fixed — встроенные не удаляются.
func Fields() []Field {
	fields := slices.Concat(fieldOrder, markFields, ruleFields)
	for i, field := range fields {
		if _, ok := lists[field.Key]; ok {
			list := optionField(field.Key)
			field.Title, field.Options, field.Added, field.Fixed = list.Title, list.Options, list.Added, list.Fixed
		}
		fields[i] = field
	}
	return fields
}

// Options — действующий список поля: встроенный без скрытых и добавленные значения (options.go); nil — поле не список.
func Options(field string) []string { return current.Load().all[field] }

// NormKey — ключ сравнения: нижний регистр, ё→е, без лишних пробелов.
func NormKey(s string) string {
	return strings.Join(strings.Fields(strings.ReplaceAll(strings.ToLower(s), "ё", "е")), " ")
}

// Pending — уникальные (поле, источник) со статусом pending, в порядке строк.
func (r *Result) Pending() []Pending {
	var out []Pending
	seen := map[string]bool{}
	for i, row := range r.Rows {
		for _, field := range fieldOrder {
			cell := row.Cells[field.Key]
			key := field.Key + "\x00" + NormKey(cell.Source)
			if cell.Status != StatusPending || seen[key] {
				continue
			}
			seen[key] = true
			context := map[string]string{}
			if i < len(r.raw) {
				for _, name := range []string{"name", "gender", "color", "upper", "lining", "sole"} {
					context[name] = r.raw[i][name]
				}
			}
			out = append(out, Pending{Field: field.Key, Source: cell.Source, Context: context})
		}
	}
	return out
}

// Apply проставляет решение во все pending-ячейки поля с тем же источником (по NormKey); источник ячейки и
// подпись столбца сохраняются. Решённое словарём не трогается.
func (r *Result) Apply(field, source string, cell Cell) {
	key := NormKey(source)
	for _, row := range r.Rows {
		current, ok := row.Cells[field]
		if !ok || current.Status != StatusPending || NormKey(current.Source) != key {
			continue
		}
		cell.Source, cell.From = current.Source, current.From
		row.Cells[field] = cell
	}
}

// AskPending — всё, что осталось pending, отдаётся человеку; note — почему не решил ИИ ("" — без заметки).
func (r *Result) AskPending(note string) {
	for _, row := range r.Rows {
		for key, cell := range row.Cells {
			if cell.Status == StatusPending {
				cell.Status, cell.Note = StatusAsk, note
				row.Cells[key] = cell
			}
		}
	}
}

// --- словарь ---

func ask(source, note string, options ...string) Cell {
	return Cell{Source: source, Status: StatusAsk, Options: options, Note: note}
}

func fixed(source, value, note string) Cell {
	return Cell{Source: source, Value: value, Status: StatusFixed, Note: note}
}

// okOrFixed — ok, если в файле ровно значение сайта, иначе fixed.
func okOrFixed(source, value string) Cell {
	if strings.TrimSpace(source) == value {
		return Cell{Source: source, Value: value, Status: StatusOK}
	}
	return fixed(source, value, "")
}

// matchList — точное совпадение со списком: строка в строку, иначе по NormKey.
func matchList(field, source string) []string {
	source = strings.TrimSpace(source)
	var byKey []string
	for _, option := range Options(field) {
		if option == source {
			return []string{option}
		}
		if NormKey(option) == NormKey(source) {
			byKey = append(byKey, option)
		}
	}
	return byKey
}

// inList — значение, если оно есть в списке поля.
func inList(field, value string) (string, bool) {
	return value, value != "" && slices.Contains(Options(field), value)
}

var materialRules = map[string]string{
	"нат.кожа": "Натуральная кожа", "нат. кожа": "Натуральная кожа", "нат кожа": "Натуральная кожа",
	"натур. кожа": "Натуральная кожа", "натур.кожа": "Натуральная кожа",
	"иск.кожа": "Искусственная кожа", "иск. кожа": "Искусственная кожа", "иск кожа": "Искусственная кожа", "кожзам": "Искусственная кожа",
	"пу": "Полиуретан", "pu": "Полиуретан", "聚氨酯": "Полиуретан", "聚氨酯-pu": "Полиуретан", "革-pu": "Полиуретан",
	"пвх": "Поливинилхлорид", "pvc": "Поливинилхлорид", "聚氯乙烯": "Поливинилхлорид", "聚氯乙烯-pvc": "Поливинилхлорид",
	"тэп": "Термопластичный эластомер", "тпр": "Термопластичный эластомер", "tpr": "Термопластичный эластомер",
	"tr": "Термопластичный эластомер", "trp": "Термопластичный эластомер", "тэп / trp": "Термопластичный эластомер",
	"термопластичная резина": "Термопластичный эластомер", "термопластичная резина tpr/tr": "Термопластичный эластомер",
	"热塑性橡胶": "Термопластичный эластомер", "热塑性橡胶 tpr/tr": "Термопластичный эластомер",
	"热弹性塑料": "Термопластичный эластомер", "热弹性塑料（牛筋）/ trp": "Термопластичный эластомер", "牛筋": "Термопластичный эластомер",
	"без подкладки": "Без подкладки", "без.под": "Без подкладки", "без под": "Без подкладки",
	"фетр": "Войлок", "毛毡": "Войлок",
	"布": "Текстиль", "橡胶": "Резина", "木材": "Дерево", "绒布": "Байка", "毛": "Мех", "натуральный мех": "Мех",
	// «Полимер» есть только в списке подошвы: в верхе и подкладке ЭВА остаётся ИИ.
	"эва": "Полимер", "eva": "Полимер", "э.в.а": "Полимер", "乙烯-醋酸乙烯共聚物-eva": "Полимер",
	"rubber": "Резина", "резинового": "Резина", "резинки": "Резина", "橡胶底": "Резина",
	// «Замши» нет в списке подкладки — там решает ИИ.
	"замш": "Замша", "нат.замша": "Замша", "нат. замша": "Замша", "нат замша": "Замша", "натуральная замша": "Замша",
	"нат.нубук": "Нубук",
	// «Мех» есть только в списке подкладки.
	"нат.мех": "Мех", "нат мех": "Мех", "на.мех": "Мех", "иск.мех": "Мех", "искусственный мех": "Мех", "真毛": "Мех", "人造毛": "Мех",
	"экокожа": "Искусственная кожа", "эко кожа": "Искусственная кожа", "эко-кожа": "Искусственная кожа",
	"кожа иск.": "Искусственная кожа", "кожа иск": "Искусственная кожа",
	"текстильный": "Текстиль", "ткань": "Текстиль",
}

// leather — «кожа» без уточнения: какая именно, решает человек.
var leather = map[string]bool{"кожа": true, "皮": true}

// polyurethane — «ПУ» в верхе и подкладке бывает и полиуретаном, и искусственной кожей; в подошве — полиуретан.
var polyurethane = map[string]bool{"пу": true, "pu": true, "革-pu": true, "革": true}

func material(field, source string) Cell {
	if strings.TrimSpace(source) == "" {
		return ask(source, "в файле не указано")
	}
	key := NormKey(source)
	if leather[key] {
		return ask(source, "в файле не указано, какая кожа", "Кожа", "Натуральная кожа")
	}
	if polyurethane[key] && field != "sole" {
		return ask(source, "ПУ — это и полиуретан, и искусственная кожа", "Искусственная кожа", "Полиуретан")
	}
	// 毛 — и мех, и шерсть; в списках верха и подошвы их нет — тогда решает ИИ.
	if _, ok := inList(field, "Шерсть"); ok && key == "毛" {
		return ask(source, "毛 переводят и как мех, и как шерсть", "Мех", "Шерсть")
	}
	if cell, ok := listOrRule(field, source, materialRules[key]); ok {
		return cell
	}
	// «+» — составной материал («Текстиль+PU»), а не та же ячейка на двух языках.
	if !strings.Contains(key, "+") {
		if cell, ok := bilingual(source, func(part string) Cell { return material(field, part) }); ok {
			return cell
		}
	}
	if parts := strings.FieldsFunc(key, func(r rune) bool { return strings.ContainsRune("+/,-", r) }); len(parts) > 1 {
		options := []string{"Комбинированный"}
		var materials []string // части без каблука: каблук — не материал подошвы
		resolved := true
		for _, part := range parts {
			part = strings.TrimSpace(part)
			if strings.HasPrefix(part, "каблук") {
				continue
			}
			materials = append(materials, part)
			value, ok := inList(field, materialRules[part])
			if matched := matchList(field, part); !ok && len(matched) == 1 {
				value, ok = matched[0], true
			}
			resolved = resolved && ok
			if ok && !slices.Contains(options, value) {
				options = append(options, value)
			}
		}
		// «резина+каблук», «tpr/тэп» — один материал: решается как одна часть («кожа/кожа» — тот же вопрос, что «кожа»).
		if len(materials) == 1 || resolved && len(options) == 2 {
			return wholeCell(material(field, materials[0]), source)
		}
		return ask(source, "составной материал", options...)
	}
	return typoOrPending(field, source)
}

// wholeCell — решение части ячейки как решение всей ячейки: источник — вся ячейка, ok становится fixed.
func wholeCell(cell Cell, source string) Cell {
	cell.Source = source
	if cell.Status == StatusOK {
		cell.Status = StatusFixed
	}
	return cell
}

// scriptParts — части ячейки по письменности: кириллица, иероглифы, латиница («黑色 чер» → «чер», «黑色»).
// Знаки и цифры идут к части перед ними; нужна хотя бы одна буква.
func scriptParts(source string) []string {
	var parts [3]strings.Builder
	last := -1
	for _, r := range source {
		script := last
		switch {
		case unicode.Is(unicode.Cyrillic, r):
			script = 0
		case unicode.Is(unicode.Han, r):
			script = 1
		case unicode.IsLetter(r):
			script = 2
		}
		if script >= 0 {
			parts[script].WriteRune(r)
		}
		last = script
	}
	var out []string
	for _, part := range parts {
		// Точку на конце оставляем: «кожа иск.», «чер.».
		if text := strings.TrimFunc(part.String(), func(r rune) bool { return !isWordRune(r) && r != '.' }); text != "" {
			out = append(out, text)
		}
	}
	return out
}

// bilingual — ячейка на двух-трёх языках («黑色 чер», «кожа LEATHER»): каждая часть решается отдельно. Решившиеся
// части согласны — их значение; противоречат — вопрос со всеми вариантами; решилась только вопросом — тот же вопрос.
// false — письменность одна или ни одна часть не решилась. С разделителем «/», «,», «-», «+» («Текстиль/EVA»,
// «Черный/Blue») ячейка бывает составной: двуязычная, только если все части решились одним значением, иначе false —
// её разбирает составной материал или пара цветов.
func bilingual(source string, resolve func(string) Cell) (Cell, bool) {
	parts := scriptParts(source)
	if len(parts) < 2 {
		return Cell{}, false
	}
	var values, asked []string
	note := ""
	resolved := true
	for _, part := range parts {
		cell := resolve(part)
		resolved = resolved && (cell.Status == StatusOK || cell.Status == StatusFixed)
		switch cell.Status {
		case StatusOK, StatusFixed:
			if !slices.Contains(values, cell.Value) {
				values = append(values, cell.Value)
			}
		case StatusAsk:
			if note == "" {
				note = cell.Note
			}
			for _, option := range cell.Options {
				if !slices.Contains(asked, option) {
					asked = append(asked, option)
				}
			}
		}
	}
	if strings.ContainsAny(source, "/,-+") && (!resolved || len(values) != 1) {
		return Cell{}, false
	}
	switch {
	case len(values) == 1 && (asked == nil || slices.Contains(asked, values[0])):
		return fixed(source, values[0], ""), true
	case len(values) == 0 && note != "":
		return ask(source, note, asked...), true
	case len(values) > 0:
		for _, option := range asked {
			if !slices.Contains(values, option) {
				values = append(values, option)
			}
		}
		return ask(source, "части ячейки на разных языках противоречат", values...), true
	}
	return Cell{}, false
}

// listOrRule — шаги 2 и 3 словаря: совпадение со списком сайта, затем значение по правилу.
func listOrRule(field, source, rule string) (Cell, bool) {
	matched := matchList(field, source)
	switch {
	case len(matched) == 1:
		return okOrFixed(source, matched[0]), true
	case len(matched) > 1:
		return ask(source, "в списке сайта несколько похожих вариантов", matched...), true
	}
	if value, ok := inList(field, rule); ok {
		return fixed(source, value, ""), true
	}
	return Cell{}, false
}

// typoOrPending — опечатка в одну букву в длинном слове исправляется, иначе значение ждёт ИИ.
func typoOrPending(field, source string) Cell {
	key := []rune(NormKey(source))
	if len(key) >= 6 {
		var found []string
		for _, option := range Options(field) {
			if levenshtein(key, []rune(NormKey(option))) == 1 {
				found = append(found, option)
			}
		}
		if len(found) == 1 {
			return fixed(source, found[0], "")
		}
	}
	return Cell{Source: source, Status: StatusPending}
}

func levenshtein(a, b []rune) int {
	prev := make([]int, len(b)+1)
	for j := range prev {
		prev[j] = j
	}
	for i := 1; i <= len(a); i++ {
		cur := make([]int, len(b)+1)
		cur[0] = i
		for j := 1; j <= len(b); j++ {
			cost := 1
			if a[i-1] == b[j-1] {
				cost = 0
			}
			cur[j] = min(prev[j]+1, cur[j-1]+1, prev[j-1]+cost)
		}
		prev = cur
	}
	return prev[len(b)]
}

var colorRules = map[string]string{
	"白": "Белый", "黑": "Черный", "灰": "Серый", "深灰": "Темно-серый", "浅灰": "Светло-серый", "红": "Красный",
	"深蓝": "Темно-синий", "绿": "Зелёный", "黄": "Жёлтый", "棕": "Коричневый", "咖啡": "Коричневый",
	"粉": "Розовый", "紫": "Фиолетовый", "米": "Бежевый", "卡其": "Хаки", "金": "Золотой", "银": "Серебряный",
	"橙": "Оранжевый", "乳白": "Молочный", "多": "Разноцветный",
	"咖": "Коричневый", "深棕": "Темно-коричневый", "杏": "Бежевый", "酒红": "Бордовый",
	"многоцветный": "Разноцветный", "мульти": "Разноцветный", "мультиколор": "Разноцветный",
	// Сокращения поставщиков; точка на конце снимается до поиска.
	"чер": "Черный", "черн": "Черный", "кор": "Коричневый", "корич": "Коричневый", "бел": "Белый", "беж": "Бежевый",
	"крас": "Красный", "красн": "Красный", "роз": "Розовый", "сер": "Серый", "син": "Синий", "зел": "Зелёный",
	"борд": "Бордовый", "гол": "Голубой", "шоколад": "Шоколадный",
	"т.корич": "Темно-коричневый", "т-корич": "Темно-коричневый", "т. корич": "Темно-коричневый",
}

// shades — «Коричневый темный» → «Темно-коричневый».
var shades = map[string]string{"темный": "Темно-", "светлый": "Светло-"}

func color(source string) Cell {
	if strings.TrimSpace(source) == "" {
		return ask(source, "в файле не указано")
	}
	key := NormKey(source)
	if strings.HasSuffix(key, ".") && key != "." {
		key = strings.TrimSuffix(key, ".")
	}
	if strings.HasSuffix(key, "色") && key != "色" {
		key = strings.TrimSuffix(key, "色")
	}
	// В справочниках поставщиков 蓝色 бывает и «синий», и «голубой».
	if key == "蓝" {
		return ask(source, "蓝 переводят и как синий, и как голубой", "Синий", "Голубой")
	}
	if cell, ok := listOrRule("color", source, colorRules[key]); ok {
		return cell
	}
	// Оттенок отдельным словом в любом порядке: «серый светлый» → «Светло-серый», если такой вариант есть.
	if words := strings.Fields(key); len(words) == 2 {
		for i, word := range words {
			if prefix, ok := shades[word]; ok {
				if base := color(words[1-i]); base.Value != "" {
					if matched := matchList("color", prefix+strings.ToLower(base.Value)); len(matched) == 1 {
						return fixed(source, matched[0], "")
					}
				}
			}
		}
	}
	if cell, ok := bilingual(source, func(part string) Cell { return color(part) }); ok {
		return cell
	}
	// Пара цветов: «Чер-бел» → «Черный/белый», если такая пара есть в списке.
	if parts := strings.FieldsFunc(key, func(r rune) bool { return r == '-' || r == '/' }); len(parts) == 2 {
		first, second := color(parts[0]), color(parts[1])
		if first.Value != "" && second.Value != "" {
			if matched := matchList("color", first.Value+"/"+strings.ToLower(second.Value)); len(matched) == 1 {
				return fixed(source, matched[0], "")
			}
		}
	}
	return typoOrPending("color", source)
}

func brand(source string) Cell {
	if strings.TrimSpace(source) == "" {
		return ask(source, "в файле не указана марка")
	}
	if cell, ok := listOrRule("brand", source, ""); ok {
		return cell
	}
	// Марка идёт на этикетку: опечатку не исправляем, похожие по написанию — только варианты.
	key := []rune(NormKey(source))
	var near []string
	for distance := 1; distance <= 2; distance++ {
		for _, option := range Options("brand") {
			if levenshtein(key, []rune(NormKey(option))) == distance {
				near = append(near, option)
			}
		}
	}
	return ask(source, "марки нет в списке сайта — сначала заведите её на сайте", near...)
}

// kindRules — слова наименования, которые пишут не как в списке сайта.
var kindRules = map[string]string{"уги": "Угги", "туфль": "Туфли"}

func notWordRune(r rune) bool { return !isWordRune(r) }

// kind — вид обуви: варианты списка сайта, найденные целыми словами в наименовании или в столбце «Вид обуви».
func kind(name string) Cell {
	if strings.TrimSpace(name) == "" {
		return ask(name, "в файле нет наименования")
	}
	text := NormKey(name)
	words := strings.FieldsFunc(text, notWordRune)
	var found []string
	for _, option := range Options("kind") {
		key := NormKey(option)
		// Многословный вариант — и в другом порядке: «Обувь домашняя женская» → «Домашняя обувь».
		optionWords := strings.FieldsFunc(key, notWordRune)
		if containsWord(text, key) || len(optionWords) > 1 && !slices.ContainsFunc(optionWords, func(word string) bool {
			return !slices.Contains(words, word)
		}) {
			found = append(found, option)
		}
	}
	for _, word := range words {
		if value, ok := kindRules[word]; ok && !slices.Contains(found, value) {
			found = append(found, value)
		}
	}
	// Опечатка в одну букву в слове от 6 букв: «боспножки» → «Босоножки»; только если вариант один.
	if len(found) == 0 {
		for _, word := range words {
			if utf8.RuneCountInString(word) < 6 {
				continue
			}
			for _, option := range Options("kind") {
				if levenshtein([]rune(word), []rune(NormKey(option))) == 1 && !slices.Contains(found, option) {
					found = append(found, option)
				}
			}
		}
		if len(found) == 1 {
			return fixed(name, found[0], "")
		}
		return Cell{Source: name, Status: StatusPending}
	}
	// «Кроссовки высокие» поглощают «Кроссовки».
	var longest []string
	for _, option := range found {
		if !slices.ContainsFunc(found, func(other string) bool {
			return other != option && strings.Contains(NormKey(other), NormKey(option))
		}) {
			longest = append(longest, option)
		}
	}
	// Варианты — в порядке, как они идут в наименовании.
	slices.SortStableFunc(longest, func(a, b string) int {
		return strings.Index(text, NormKey(a)) - strings.Index(text, NormKey(b))
	})
	switch len(longest) {
	case 0:
		return Cell{Source: name, Status: StatusPending}
	case 1:
		return okOrFixed(name, longest[0])
	}
	return ask(name, "в наименовании несколько видов обуви", longest...)
}

func isWordRune(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }

// containsWord — word встречается в text целым словом.
func containsWord(text, word string) bool {
	if word == "" {
		return false
	}
	for from := 0; ; {
		at := strings.Index(text[from:], word)
		if at < 0 {
			return false
		}
		start, end := from+at, from+at+len(word)
		before, _ := utf8.DecodeLastRuneInString(text[:start])
		after, _ := utf8.DecodeRuneInString(text[end:])
		if (start == 0 || !isWordRune(before)) && (end == len(text) || !isWordRune(after)) {
			return true
		}
		_, size := utf8.DecodeRuneInString(text[start:])
		from = start + size
	}
}

const (
	genderFemale = iota + 1
	genderMale
	genderUnisex
	genderBoy
	genderGirl
	genderKid
)

// genderWords — явные обозначения пола целыми словами («мал.» — слово «мал»). Одиночные «м» и «ж» — отдельно:
// они пол только в столбце «пол».
var genderWords = map[string]int{
	"жен": genderFemale, "женский": genderFemale, "женская": genderFemale, "женское": genderFemale, "женские": genderFemale,
	"муж": genderMale, "мужской": genderMale, "мужская": genderMale, "мужское": genderMale, "мужские": genderMale,
	"мужчин": genderMale, "женщин": genderFemale, "мужкие": genderMale, "женкие": genderFemale, // «для мужчин», опечатки
	"унисекс": genderUnisex,
	"мал":     genderBoy, "мальчик": genderBoy, "мальчики": genderBoy, "мальчиков": genderBoy,
	"дев": genderGirl, "девочка": genderGirl, "девочки": genderGirl, "девочек": genderGirl,
	"дет": genderKid, "детская": genderKid, "детские": genderKid, "детское": genderKid, "детский": genderKid, "детей": genderKid,
}

// detectGender — пол по тексту столбца «пол» (column) или наименованию; 0 — не нашлось или противоречиво.
func detectGender(text string, column bool) int {
	text = NormKey(text)
	found := map[int]bool{}
	for _, pair := range []struct {
		mark   string
		gender int
	}{{"男童", genderBoy}, {"女童", genderGirl}, {"小孩", genderKid}, {"童", genderKid}} {
		if strings.Contains(text, pair.mark) {
			found[pair.gender] = true
			text = strings.ReplaceAll(text, pair.mark, " ")
		}
	}
	if strings.Contains(text, "女") {
		found[genderFemale] = true
	}
	if strings.Contains(text, "男") {
		found[genderMale] = true
	}
	for _, word := range strings.FieldsFunc(text, func(r rune) bool { return !isWordRune(r) }) {
		switch gender, ok := genderWords[word]; {
		case ok && (column || word != "мал"): // «мал» в наименовании — чаще «мал. размер», чем мальчик
			found[gender] = true
		case column && word == "ж":
			found[genderFemale] = true
		case column && word == "м":
			found[genderMale] = true
		}
	}
	if found[genderBoy] || found[genderGirl] {
		delete(found, genderKid) // «детские для мальчиков»
	}
	if len(found) != 1 {
		return 0
	}
	for gender := range found {
		return gender
	}
	return 0
}

// genderCells — назначение (пол) и «продукция для детей» по одному источнику: столбцу «пол» (column) или наименованию.
func genderCells(source string, column bool) (gender, child Cell) {
	detected := 0
	if strings.TrimSpace(source) != "" {
		detected = detectGender(source, column)
	}
	switch detected {
	case genderFemale:
		gender, child = okOrFixed(source, "Женский"), fixed(source, "Нет", "")
	case genderMale:
		gender, child = okOrFixed(source, "Мужской"), fixed(source, "Нет", "")
	case genderUnisex:
		gender, child = okOrFixed(source, "Унисекс"), fixed(source, "Нет", "")
	case genderBoy:
		gender, child = okOrFixed(source, "Детский мальчик"), fixed(source, "Да", "")
	case genderGirl, genderKid:
		gender, child = ask(source, "список сайта для детской обуви уточняется", "Детский"), fixed(source, "Да", "")
	default:
		gender, child = ask(source, "в файле не указан пол"), ask(source, "в файле не указан пол")
	}
	return gender, child
}

// usage — назначение обуви при применении по наименованию или столбцу «Сезон».
func usage(name, child string) Cell {
	if strings.TrimSpace(name) == "" {
		return ask(name, "в файле нет наименования")
	}
	if matched := matchList("usage", name); len(matched) == 1 {
		return okOrFixed(name, matched[0])
	}
	// Признак — начало слова; дефис слово не делит: «5-летних» — не лето, «весенне-осенние» — одно слово.
	words := strings.FieldsFunc(NormKey(name), func(r rune) bool { return !isWordRune(r) && r != '-' })
	var found []string
	for _, rule := range []struct {
		value string
		marks []string
	}{
		// «лето», «зима», «деми», «всесезон» — столбец «Сезон» поставщиков 1С.
		{"Летняя обувь", []string{"летн", "лето"}},
		{"Зимняя обувь", []string{"зимн", "зима"}},
		{"Весенне-осенняя обувь", []string{"деми", "весен", "осен"}},
		{"Домашняя обувь", []string{"домашн"}},
		{"Круглосезонная обувь", []string{"всесезон", "круглогод", "круглосезон"}},
	} {
		if slices.ContainsFunc(words, func(word string) bool {
			return slices.ContainsFunc(rule.marks, func(mark string) bool { return strings.HasPrefix(word, mark) })
		}) {
			found = append(found, rule.value)
		}
	}
	if len(found) == 1 {
		return fixed(name, found[0], "")
	}
	if len(found) > 1 {
		return ask(name, "в наименовании два сезона", found...)
	}
	if child == "Да" {
		return fixed(name, "Детская обувь", "")
	}
	return Cell{Source: name, Status: StatusPending}
}
