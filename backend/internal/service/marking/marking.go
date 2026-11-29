// Package marking готовит заказ на маркировку обуви для сайта m-ark.asia: читает Excel поставщика (parse.go),
// приводит значения к выпадающим спискам сайта словарём (здесь) и выгружает таблицу в Excel (Export).
// Что словарь не решил, остаётся в статусе pending — его решает ИИ или человек поверх пакета.
package marking

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/xuri/excelize/v2"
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
	// ByLearned — ячейка решена ответом, запомненным из прошлых файлов; по нему frontend даёт ответ изменить.
	ByLearned = "решение"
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
}

type Row struct {
	SourceRow int             `json:"sourceRow"`
	Cells     map[string]Cell `json:"cells"`
}

type Field struct {
	Key     string   `json:"key"`
	Title   string   `json:"title"`
	Options []string `json:"options,omitempty"`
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

// fieldOrder — порядок столбцов сайта; заголовки списков берутся из options.json.
var fieldOrder = []Field{
	{Key: "brand"}, {Key: "article", Title: "Артикул"}, {Key: "color"}, {Key: "kind"}, {Key: "child"}, {Key: "gender"},
	{Key: "usage"}, {Key: "upper"}, {Key: "lining"}, {Key: "sole"}, {Key: "heel", Title: "Высота каблука"},
	{Key: "sizes", Title: "Размерный ряд"}, {Key: "boxes", Title: "Количество коробок"},
	{Key: "pairsPerBox", Title: "Количество пар в одной коробке"}, {Key: "totalPairs", Title: "Итого пар"},
}

// Fields — 15 полей в порядке сайта, у списков — варианты.
func Fields() []Field {
	fields := make([]Field, len(fieldOrder))
	for i, field := range fieldOrder {
		if list, ok := lists[field.Key]; ok {
			field.Title, field.Options = list.Title, slices.Clone(list.Options)
		}
		fields[i] = field
	}
	return fields
}

// Options — список сайта для поля; nil — поле не список.
func Options(field string) []string { return lists[field].Options }

// NormKey — ключ сравнения: нижний регистр, ё→е, без лишних пробелов.
func NormKey(s string) string {
	return strings.Join(strings.Fields(strings.ReplaceAll(strings.ToLower(s), "ё", "е")), " ")
}

func learnedKey(field, source string) string { return field + "\x00" + NormKey(source) }

// Pending — уникальные (поле, источник) со статусом pending, в порядке строк.
func (r *Result) Pending() []Pending {
	var out []Pending
	seen := map[string]bool{}
	for i, row := range r.Rows {
		for _, field := range fieldOrder {
			cell := row.Cells[field.Key]
			key := learnedKey(field.Key, cell.Source)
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

// Apply проставляет решение во все pending-ячейки поля с тем же источником (по NormKey); источник ячейки
// сохраняется. Решённое словарём не трогается.
func (r *Result) Apply(field, source string, cell Cell) {
	key := NormKey(source)
	for _, row := range r.Rows {
		current, ok := row.Cells[field]
		if !ok || current.Status != StatusPending || NormKey(current.Source) != key {
			continue
		}
		cell.Source = current.Source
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

// Export — xlsx: заголовки сайта и строки; ячейки, где нужен человек, залиты жёлтым.
func Export(rows []Row) (*bytes.Buffer, error) {
	if len(rows) > MaxRows {
		return nil, &service.ValidationError{Field: "rows", Message: "Слишком много строк: больше 5000"}
	}
	book := excelize.NewFile()
	defer book.Close()
	sheet := book.GetSheetName(0)
	bold, _ := book.NewStyle(&excelize.Style{Font: &excelize.Font{Bold: true}})
	yellow, _ := book.NewStyle(&excelize.Style{Fill: excelize.Fill{Type: "pattern", Pattern: 1, Color: []string{"FFFF00"}}})
	for c, field := range Fields() {
		cell, _ := excelize.CoordinatesToCellName(c+1, 1)
		if err := book.SetCellStr(sheet, cell, field.Title); err != nil {
			return nil, err
		}
		_ = book.SetCellStyle(sheet, cell, cell, bold)
		for r, row := range rows {
			value := row.Cells[field.Key]
			cell, _ := excelize.CoordinatesToCellName(c+1, r+2)
			if err := book.SetCellStr(sheet, cell, value.Value); err != nil {
				return nil, err
			}
			if value.Status == StatusAsk {
				_ = book.SetCellStyle(sheet, cell, cell, yellow)
			}
		}
	}
	return book.WriteToBuffer()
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

// fromLearned — прошлое решение человека, если оно ещё есть в списке сайта.
func fromLearned(field, source string, learned map[string]string) (Cell, bool) {
	value, ok := learned[learnedKey(field, source)]
	if !ok || !slices.Contains(Options(field), value) {
		return Cell{}, false
	}
	cell := fixed(source, value, "по прошлому решению")
	cell.By = ByLearned
	return cell, true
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
}

// leather — «кожа» без уточнения: какая именно, решает человек.
var leather = map[string]bool{"кожа": true, "皮": true}

// polyurethane — «ПУ» в верхе и подкладке бывает и полиуретаном, и искусственной кожей; в подошве — полиуретан.
var polyurethane = map[string]bool{"пу": true, "pu": true, "革-pu": true, "革": true}

func material(field, source string, learned map[string]string) Cell {
	if strings.TrimSpace(source) == "" {
		return ask(source, "в файле не указано")
	}
	if cell, ok := fromLearned(field, source, learned); ok {
		return cell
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
	if parts := strings.FieldsFunc(key, func(r rune) bool { return strings.ContainsRune("+/,-", r) }); len(parts) > 1 {
		options := []string{"Комбинированный"}
		for _, part := range parts {
			part = strings.TrimSpace(part)
			value, ok := inList(field, materialRules[part])
			if matched := matchList(field, part); !ok && len(matched) == 1 {
				value, ok = matched[0], true
			}
			if ok && !slices.Contains(options, value) {
				options = append(options, value)
			}
		}
		return ask(source, "составной материал", options...)
	}
	return typoOrPending(field, source)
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
	"многоцветный": "Разноцветный", "мульти": "Разноцветный", "мультиколор": "Разноцветный",
}

func color(source string, learned map[string]string) Cell {
	if strings.TrimSpace(source) == "" {
		return ask(source, "в файле не указано")
	}
	if cell, ok := fromLearned("color", source, learned); ok {
		return cell
	}
	key := NormKey(source)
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
	return typoOrPending("color", source)
}

func brand(source string, learned map[string]string) Cell {
	if strings.TrimSpace(source) == "" {
		return ask(source, "в файле не указана марка")
	}
	if cell, ok := fromLearned("brand", source, learned); ok {
		return cell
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

// kind — вид обуви: варианты списка сайта, найденные в наименовании целыми словами.
func kind(name string, learned map[string]string) Cell {
	if strings.TrimSpace(name) == "" {
		return ask(name, "в файле нет наименования")
	}
	if cell, ok := fromLearned("kind", name, learned); ok {
		return cell
	}
	text := NormKey(name)
	var found []string
	for _, option := range Options("kind") {
		if containsWord(text, NormKey(option)) {
			found = append(found, option)
		}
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
func genderCells(source string, column bool, learned map[string]string) (gender, child Cell) {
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
	if cell, ok := fromLearned("gender", source, learned); ok {
		gender = cell
	}
	if cell, ok := fromLearned("child", source, learned); ok {
		child = cell
	}
	return gender, child
}

// usage — назначение обуви при применении по наименованию.
func usage(name, child string, learned map[string]string) Cell {
	if strings.TrimSpace(name) == "" {
		return ask(name, "в файле нет наименования")
	}
	if cell, ok := fromLearned("usage", name, learned); ok {
		return cell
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
		{"Летняя обувь", []string{"летн"}},
		{"Зимняя обувь", []string{"зимн"}},
		{"Весенне-осенняя обувь", []string{"демисез", "весен", "осен"}},
		{"Домашняя обувь", []string{"домашн"}},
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
