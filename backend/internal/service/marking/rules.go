package marking

// Правило маркировок: по материалу верха, виду обуви, полу, «детская/взрослая» и размерам строка получает документ
// соответствия, производителя, КП ВЭД, ТН ВЭД по размерам и GPC. Правило — в app_settings (marking.rules, JSON),
// не задано — встроенное rules.json; меняет администратор. Считается на сервере при открытии, сохранении и проверке —
// после того, как сотрудник нажал «Заполнить по правилу» (ApplyFileRules); до этого столбцы правила пустые.

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"log"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/shopspring/decimal"
)

// ByRule — ячейка посчитана правилом маркировок.
const ByRule = "правило"

// fromRule — Cell.From ячеек правила.
const fromRule = "по правилу"

// smallMaxSize — размеры до этого включительно — «маленький» код ТН ВЭД (Small), от следующего — по полу.
const smallMaxSize = 37

const (
	rulesSetting = "marking.rules"
	// rulesPrevSetting — прежнее правило, которое заменило последнее SaveRules: одна запасная копия, читать её — руками в БД.
	rulesPrevSetting = "marking.rules.prev"
	maxRuleGroups    = 100
	// maxMoreProfiles — сколько документов можно добавить к первому, отдельно для взрослой и детской обуви.
	maxMoreProfiles = 20
)

// markFields — поля сайта, где у нас всегда «Нет» (markNo): заполняет ApplyRules, клиенту видны; идут за 16
// полями сайта, перед полями правила.
var markFields = []Field{
	{Key: "circulationMark", Title: "Знак обращения на рынке"},
	{Key: "conformityMark", Title: "Знак соответствия"},
}

const markNo = "Нет"

// ruleFields — поля правила: идут после полей сайта, клиенту не показываются (Rule).
var ruleFields = []Field{
	{Key: "document", Title: "Документ соответствия", Rule: true},
	{Key: "producer", Title: "Компания-производитель", Rule: true},
	{Key: "kpved", Title: "Категория (КП ВЭД)", Rule: true},
	{Key: "tnved", Title: "ТН ВЭД по размерам", Rule: true},
	{Key: "gpc", Title: "GPC", Rule: true},
}

// RuleGroup — строка правила: сочетания материала верха и вида обуви и их коды.
type RuleGroup struct {
	Upper []string `json:"upper"` // значения списка сайта «Материал верха»
	Kinds []string `json:"kinds"` // значения списка сайта «Вид обуви»
	KPVED string   `json:"kpved"` // 15.20.13
	GPC   string   `json:"gpc"`   // 10001076
	Small string   `json:"small"` // ТН ВЭД для размеров smallMaxSize и ниже
	Women string   `json:"women"` // выше smallMaxSize, женская
	Men   string   `json:"men"`   // выше smallMaxSize, мужская; "" — в правиле кода нет
}

// RuleDocument — документ соответствия; даты — ГГГГ-ММ-ДД.
type RuleDocument struct {
	Kind   string `json:"kind"` // "", «Декларация» или «Сертификат»
	Number string `json:"number"`
	From   string `json:"from"`
	To     string `json:"to"`
}

type RuleProducer struct {
	Name    string `json:"name"`
	Address string `json:"address"`
	TaxID   string `json:"taxId"`
}

// RuleProfile — документ и производитель взрослой или детской обуви.
type RuleProfile struct {
	Document RuleDocument `json:"document"`
	Producer RuleProducer `json:"producer"`
}

// Rules — правило целиком. Adult и Child правило ставит в строки само; AdultMore и ChildMore — добавленные документы со
// своими производителями: их выбирает человек в окошке ячейки.
type Rules struct {
	Groups    []RuleGroup   `json:"groups"`
	Adult     RuleProfile   `json:"adult"`
	Child     RuleProfile   `json:"child"`
	AdultMore []RuleProfile `json:"adultMore,omitempty"`
	ChildMore []RuleProfile `json:"childMore,omitempty"`
}

// producers — производители всех документов правила: сначала те, что правило ставит само.
func (r Rules) producers() []RuleProducer {
	var list []RuleProducer
	for _, p := range slices.Concat([]RuleProfile{r.Adult, r.Child}, r.AdultMore, r.ChildMore) {
		list = append(list, p.Producer)
	}
	return list
}

// documentByText — документ правила, текст которого в ячейке — text (profileCells); нет такого — nil.
func (r Rules) documentByText(text string) *RuleDocument {
	if text == "" {
		return nil
	}
	for _, p := range slices.Concat([]RuleProfile{r.Adult, r.Child}, r.AdultMore, r.ChildMore) {
		if document, _ := profileCells(p, ""); document.Value == text {
			return &p.Document
		}
	}
	return nil
}

// RuleValues — значения правила для выбора в окошке ячейки правила (FileView): коды по сочетаниям и готовые тексты
// документа и производителя, как их ставит правило ("" — не заданы).
type RuleValues struct {
	Groups    []RuleGroup         `json:"groups"`
	Adult     RuleProfileValues   `json:"adult"`
	Child     RuleProfileValues   `json:"child"`
	AdultMore []RuleProfileValues `json:"adultMore,omitempty"`
	ChildMore []RuleProfileValues `json:"childMore,omitempty"`
}

type RuleProfileValues struct {
	Document string `json:"document"`
	Producer string `json:"producer"`
}

func (r Rules) values() *RuleValues {
	profile := func(p RuleProfile) RuleProfileValues {
		document, producer := profileCells(p, "")
		return RuleProfileValues{Document: document.Value, Producer: producer.Value}
	}
	more := func(profiles []RuleProfile) (list []RuleProfileValues) {
		for _, p := range profiles {
			list = append(list, profile(p))
		}
		return list
	}
	return &RuleValues{Groups: append([]RuleGroup{}, r.Groups...), Adult: profile(r.Adult), Child: profile(r.Child),
		AdultMore: more(r.AdultMore), ChildMore: more(r.ChildMore)}
}

//go:embed rules.json
var rulesJSON []byte

// defaultRules — встроенное правило, каждый раз новой копией.
func defaultRules() Rules {
	var rules Rules
	if err := json.Unmarshal(rulesJSON, &rules); err != nil {
		panic("marking: rules.json: " + err.Error())
	}
	return rules
}

// Rules — правило из app_settings; не задано или не читается (причина — в журнал) — встроенное.
func (s *Service) Rules(ctx context.Context) (Rules, error) {
	stored, err := s.repository.Setting(ctx, rulesSetting)
	if err != nil || stored == "" {
		return defaultRules(), err
	}
	var rules Rules
	if err := json.Unmarshal([]byte(stored), &rules); err != nil {
		log.Printf("marking: %s not parsed, default rules used: %v", rulesSetting, err)
		return defaultRules(), nil
	}
	return rules, nil
}

// SaveRules — проверить (validate) и сохранить правило, прежнее — в rulesPrevSetting; вернуть сохранённое.
func (s *Service) SaveRules(ctx context.Context, rules Rules, userID int64) (Rules, error) {
	// Под мьютексом списков: удаление значения (DeleteOption) не разминётся с правилом, где оно появилось.
	s.optionsMu.Lock()
	defer s.optionsMu.Unlock()
	if err := rules.validate(); err != nil {
		return Rules{}, err
	}
	encoded, err := json.Marshal(rules)
	if err != nil {
		return Rules{}, err
	}
	prev, err := s.repository.Setting(ctx, rulesSetting)
	if err != nil {
		return Rules{}, err
	}
	if prev != "" && prev != string(encoded) { // повторное сохранение того же правила копию не затирает
		if err := s.repository.SaveSetting(ctx, rulesPrevSetting, prev, userID); err != nil {
			return Rules{}, err
		}
	}
	if err := s.repository.SaveSetting(ctx, rulesSetting, string(encoded), userID); err != nil {
		return Rules{}, err
	}
	return rules, nil
}

// applyRules — ApplyRules с текущим правилом; applied — у файла стоит отметка «Заполнить по правилу»
// (rules_applied_at), без неё — applyRuleCells без правила.
func (s *Service) applyRules(ctx context.Context, rows []Row, applied bool) error {
	if !applied {
		applyRuleCells(rows, Rules{}, false)
		return nil
	}
	rules, err := s.Rules(ctx)
	if err != nil {
		return err
	}
	ApplyRules(rows, rules)
	return nil
}

// ApplyRules пересчитывает ячейки правила строк на месте. Непустая правка человека (ByHuman) не трогается; пустая —
// пересчитывается: так человек возвращает расчёт. Нет входных данных — пустая ячейка ok без вопроса.
func ApplyRules(rows []Row, rules Rules) { applyRuleCells(rows, rules, true) }

// applyRuleCells — ApplyRules; applied false — «Заполнить по правилу» ещё не нажимали: ячейки ruleFields пустые ok без
// подписи, вопросов и заметок (непустая правка человека — как есть), markFields — «Нет», как всегда.
func applyRuleCells(rows []Row, rules Rules, applied bool) {
	for i := range rows {
		row := &rows[i]
		if row.Cells == nil {
			row.Cells = map[string]Cell{}
		}
		value := func(key string) string { return strings.TrimSpace(row.Cells[key].Value) }
		computed := ruleCells(rules, value("upper"), value("kind"), value("gender"), value("child"), value("sizes"), value("pairsPerBox"), value("totalPairs"))
		for key, cell := range computed {
			if current := row.Cells[key]; current.By == ByHuman && strings.TrimSpace(current.Value) != "" {
				continue
			}
			if !applied && ruleField(key) {
				cell = Cell{Status: StatusOK}
			}
			row.Cells[key] = cell
		}
	}
}

func ruleOK(value string) Cell { return Cell{Value: value, Status: StatusOK, By: ByRule} }

func ruleAsk(value, note string) Cell { return Cell{Value: value, Status: StatusAsk, Note: note} }

// ruleCells — пять ячеек правила по входным значениям строки и всегда «Нет» в полях markFields.
func ruleCells(rules Rules, upper, kind, gender, child, sizes, perBox, total string) map[string]Cell {
	wait := Cell{Status: StatusOK}
	cells := map[string]Cell{"document": wait, "producer": wait, "kpved": wait, "tnved": wait, "gpc": wait,
		"circulationMark": ruleOK(markNo), "conformityMark": ruleOK(markNo)}
	if upper != "" && kind != "" {
		i := slices.IndexFunc(rules.Groups, func(g RuleGroup) bool {
			return slices.Contains(g.Upper, upper) && slices.Contains(g.Kinds, kind)
		})
		if i < 0 {
			note := "В правиле нет сочетания «" + upper + "» + «" + kind + "»: укажите вручную"
			cells["kpved"], cells["gpc"], cells["tnved"] = ruleAsk("", note), ruleAsk("", note), ruleAsk("", note)
		} else {
			group := rules.Groups[i]
			cells["kpved"], cells["gpc"] = ruleOK(group.KPVED), ruleOK(group.GPC)
			if sizes != "" {
				cells["tnved"] = tnvedCell(group, gender, sizes, perBox, total)
			}
		}
	}
	switch child {
	case "":
	case "Нет":
		cells["document"], cells["producer"] = profileCells(rules.Adult, "взрослой")
	case "Да":
		cells["document"], cells["producer"] = profileCells(rules.Child, "детской")
	default:
		note := "Не понятно, детская обувь или взрослая: в «Продукция для детей» нужно «Да» или «Нет»"
		cells["document"], cells["producer"] = ruleAsk("", note), ruleAsk("", note)
	}
	for key, cell := range cells {
		cell.From = fromRule
		cells[key] = cell
	}
	return cells
}

// profileCells — документ соответствия и производитель по профилю; who — «взрослой» / «детской» для заметок.
func profileCells(profile RuleProfile, who string) (document, producer Cell) {
	if d := profile.Document; d.Number == "" {
		document = ruleAsk("", "Документ для "+who+" обуви в правиле не задан: укажите вручную")
	} else {
		value := strings.TrimSpace(d.Kind + " " + d.Number)
		from, to := ruleDate(d.From), ruleDate(d.To)
		switch {
		case from != "" && to != "":
			value += ", " + from + " – " + to
		case from != "":
			value += ", с " + from
		case to != "":
			value += ", до " + to
		}
		document = ruleOK(value)
	}
	if profile.Producer.Name == "" {
		producer = ruleAsk("", "Производитель для "+who+" обуви в правиле не задан: укажите вручную")
	} else {
		producer = ruleOK(profile.Producer.Name)
	}
	return document, producer
}

// ruleDate — ГГГГ-ММ-ДД как ДД.ММ.ГГГГ; не дата — как есть.
func ruleDate(date string) string {
	if parsed, err := time.Parse(time.DateOnly, date); err == nil {
		return parsed.Format("02.01.2006")
	}
	return date
}

var (
	// dashRe — тире любой длины с пробелами вокруг: «36 – 2» → «36-2».
	dashRe = regexp.MustCompile(`\s*[-–—]\s*`)
	// sizeTokenRe — «размер-количество»: размер — число (дробное через точку) или сдвоенный «40-41».
	sizeTokenRe = regexp.MustCompile(`^(\d+(?:\.\d+)?)(?:-(\d+(?:\.\d+)?))?-(\d+)$`)
	minSize     = decimal.NewFromInt(10)
	maxSize     = decimal.NewFromInt(50)
)

// sizeToken — часть ячейки «Размерный ряд» между запятыми.
type sizeToken struct {
	text   string // после замены тире
	label  string // «38», «40/41», «37.5»
	lo, hi decimal.Decimal
	qty    int
	ok     bool // ровно «размер-количество», размеры 10–50, количество больше нуля
	// ambiguous — количество больше размера и само похоже на размер («36-41», «37-38»): бывает диапазон или сдвоенный
	// размер без количества.
	ambiguous bool
}

func parseSizeToken(text string) sizeToken {
	t := sizeToken{text: text}
	m := sizeTokenRe.FindStringSubmatch(text)
	if m == nil {
		return t
	}
	qty, err := strconv.Atoi(m[3])
	if err != nil || qty <= 0 {
		return t
	}
	t.lo, t.label = decimal.RequireFromString(m[1]), m[1]
	t.hi = t.lo
	if m[2] != "" {
		second := decimal.RequireFromString(m[2])
		t.lo, t.hi, t.label = decimal.Min(t.lo, second), decimal.Max(t.lo, second), m[1]+"/"+m[2]
	}
	if t.lo.LessThan(minSize) || t.hi.GreaterThan(maxSize) {
		return t
	}
	count := decimal.NewFromInt(int64(qty))
	t.qty, t.ok = qty, true
	t.ambiguous = m[2] == "" && count.GreaterThan(t.lo) && count.LessThanOrEqual(maxSize)
	return t
}

// sizeTokens — части ячейки «Размерный ряд» (тире приведены к «-»). Неоднозначная («36-41») разобрана (ok), только
// если сумма количеств всех частей совпала хотя бы с одним из totals (пары в коробке, итого пар).
func sizeTokens(sizes string, totals ...string) []sizeToken {
	var tokens []sizeToken
	sum := 0
	for text := range strings.SplitSeq(dashRe.ReplaceAllString(sizes, "-"), ",") {
		if text = strings.TrimSpace(text); text != "" {
			token := parseSizeToken(text)
			tokens = append(tokens, token)
			sum += token.qty
		}
	}
	if !slices.ContainsFunc(totals, func(total string) bool { n, ok := parseCount(total); return ok && n == sum }) {
		for i := range tokens {
			tokens[i].ok = tokens[i].ok && !tokens[i].ambiguous
		}
	}
	return tokens
}

// tnvedCell — коды ТН ВЭД по размерам «36-2, 37-2, 40-41-4»: подряд идущие размеры с одним кодом — одним диапазоном
// в порядке файла; кода нет — «?» и вопрос. Часть не «размер-количество» — «?» и вопрос: код не угадывается.
// «36-41» — пары, только если количества сходятся с парами в коробке (perBox) или итого пар (total). Нужен код по
// полу, а пола нет — ждём.
func tnvedCell(group RuleGroup, gender, sizes, perBox, total string) Cell {
	tokens := sizeTokens(sizes, perBox, total)
	if len(tokens) == 0 {
		return Cell{Status: StatusOK}
	}
	type span struct {
		first, last, code string
		bad               bool // не разобрана: не склеивается с соседними
	}
	var spans []span
	var unparsed []string
	wait := false
	for _, t := range tokens {
		if !t.ok {
			spans = append(spans, span{t.text, t.text, "?", true})
			unparsed = append(unparsed, "«"+t.text+"»")
			continue
		}
		code, needGender := sizeCode(group, gender, t.lo, t.hi)
		wait = wait || needGender
		if n := len(spans); n > 0 && !spans[n-1].bad && spans[n-1].code == code {
			spans[n-1].last = t.label
		} else {
			spans = append(spans, span{t.label, t.label, code, false})
		}
	}
	var notes []string
	if unparsed != nil {
		notes = append(notes, "Размеры "+strings.Join(unparsed, ", ")+" не разобраны: нужен вид «36-2, 37-2» (размер-количество); впишите коды вместо «?»")
	}
	if wait {
		if notes == nil {
			return Cell{Status: StatusOK}
		}
		return ruleAsk("", notes[0])
	}
	parts := make([]string, len(spans))
	var unknown []string
	for i, s := range spans {
		label := s.first
		if s.last != s.first {
			label += "–" + s.last
		}
		parts[i] = label + ": " + s.code
		if s.code == "?" && !s.bad {
			unknown = append(unknown, label)
		}
	}
	if unknown != nil {
		notes = append(notes, "Для размеров "+strings.Join(unknown, ", ")+" кода в правиле нет: впишите вместо «?»")
	}
	value := strings.Join(parts, "; ")
	if notes != nil {
		return ruleAsk(value, strings.Join(notes, "; "))
	}
	return ruleOK(value)
}

// sizeCode — код ТН ВЭД размера от lo до hi («40/41» — 40 и 41); "?" — правило кода не знает; wait — нужен пол.
func sizeCode(group RuleGroup, gender string, lo, hi decimal.Decimal) (code string, wait bool) {
	switch {
	case hi.LessThanOrEqual(decimal.NewFromInt(smallMaxSize)):
		code = group.Small
	case lo.GreaterThanOrEqual(decimal.NewFromInt(smallMaxSize + 1)):
		switch {
		case gender == "Женский":
			code = group.Women
		case gender == "Мужской":
			code = group.Men
		case group.Women == group.Men: // текстиль: код от пола не зависит
			code = group.Women
		case gender == "":
			return "", true
		}
	}
	if code == "" {
		return "?", false
	}
	return code, false
}

var (
	kpvedRe = regexp.MustCompile(`^\d{2}\.\d{2}\.\d{2}$`)
	gpcRe   = regexp.MustCompile(`^\d{8}$`)
	tnvedRe = regexp.MustCompile(`^\d{10}$`)
)

// validate обрезает пробелы во всех строках правила и проверяет его: значения из списков сайта, форматы кодов, пара
// (материал, вид) — в одной строке правила, документ и производитель — вид, даты и длины. Добавленные документы, где не
// заполнено ничего, выбрасывает.
func (r *Rules) validate() error {
	fail := func(format string, args ...any) error {
		return &service.ValidationError{Field: "rules", Message: fmt.Sprintf(format, args...)}
	}
	if len(r.Groups) == 0 {
		return fail("В правиле нет ни одной строки: пустое правило сохранить нельзя")
	}
	if len(r.Groups) > maxRuleGroups {
		return fail("В правиле больше %d строк", maxRuleGroups)
	}
	seen := map[[2]string]int{}
	for i := range r.Groups {
		g, n := &r.Groups[i], i+1
		for _, list := range [][]string{g.Upper, g.Kinds} {
			for j := range list {
				list[j] = strings.TrimSpace(list[j])
			}
		}
		for _, s := range []*string{&g.KPVED, &g.GPC, &g.Small, &g.Women, &g.Men} {
			*s = strings.TrimSpace(*s)
		}
		if len(g.Upper) == 0 || len(g.Kinds) == 0 {
			return fail("Строка %d правила: укажите материалы верха и виды обуви", n)
		}
		for _, upper := range g.Upper {
			if !slices.Contains(Options("upper"), upper) {
				return fail("Строка %d правила: материала верха «%s» нет в списке сайта", n, upper)
			}
		}
		for _, kind := range g.Kinds {
			if !slices.Contains(Options("kind"), kind) {
				return fail("Строка %d правила: вида обуви «%s» нет в списке сайта", n, kind)
			}
		}
		if !kpvedRe.MatchString(g.KPVED) {
			return fail("Строка %d правила: код КП ВЭД «%s» — нужен вид 15.20.13", n, g.KPVED)
		}
		if !gpcRe.MatchString(g.GPC) {
			return fail("Строка %d правила: код GPC «%s» — нужно 8 цифр", n, g.GPC)
		}
		for _, code := range []string{g.Small, g.Women, g.Men} {
			if code != "" && !tnvedRe.MatchString(code) {
				return fail("Строка %d правила: код ТН ВЭД «%s» — нужно 10 цифр", n, code)
			}
		}
		if g.Small == "" && g.Women == "" && g.Men == "" {
			return fail("Строка %d правила: укажите хотя бы один код ТН ВЭД", n)
		}
		for _, upper := range g.Upper {
			for _, kind := range g.Kinds {
				key := [2]string{upper, kind}
				if other, ok := seen[key]; ok && other != n {
					return fail("Строка %d правила: сочетание «%s» + «%s» уже есть в строке %d", n, upper, kind, other)
				}
				seen[key] = n
			}
		}
	}
	type checked struct {
		profile *RuleProfile
		number  string // « 2» — добавленный документ, как на странице; у первого пусто
		who     string
	}
	profiles := []checked{{&r.Adult, "", "взрослой"}, {&r.Child, "", "детской"}}
	for _, more := range []struct {
		list []RuleProfile
		who  string
	}{{r.AdultMore, "взрослой"}, {r.ChildMore, "детской"}} {
		if len(more.list) > maxMoreProfiles {
			return fail("Документов для %s обуви больше %d", more.who, maxMoreProfiles+1)
		}
		for i := range more.list {
			profiles = append(profiles, checked{&more.list[i], fmt.Sprintf(" %d", i+2), more.who})
		}
	}
	for _, p := range profiles {
		d, producer := &p.profile.Document, &p.profile.Producer
		for _, s := range []*string{&d.Kind, &d.Number, &d.From, &d.To, &producer.Name, &producer.Address, &producer.TaxID} {
			*s = strings.TrimSpace(*s)
		}
		switch {
		case !slices.Contains([]string{"", "Декларация", "Сертификат"}, d.Kind):
			return fail("Документ%s для %s обуви: вид «%s» — нужна «Декларация» или «Сертификат»", p.number, p.who, d.Kind)
		case d.Number != "" && d.Kind == "":
			return fail("Документ%s для %s обуви: укажите вид — декларация или сертификат", p.number, p.who)
		case utf8.RuneCountInString(d.Number) > 200:
			return fail("Документ%s для %s обуви: номер длиннее 200 символов", p.number, p.who)
		case utf8.RuneCountInString(producer.Name) > 300:
			return fail("Производитель%s для %s обуви: название длиннее 300 символов", p.number, p.who)
		case utf8.RuneCountInString(producer.Address) > 500:
			return fail("Производитель%s для %s обуви: адрес длиннее 500 символов", p.number, p.who)
		case utf8.RuneCountInString(producer.TaxID) > 50:
			return fail("Производитель%s для %s обуви: налоговый номер длиннее 50 символов", p.number, p.who)
		}
		for _, date := range []string{d.From, d.To} {
			if _, err := time.Parse(time.DateOnly, date); date != "" && err != nil {
				return fail("Документ%s для %s обуви: дата «%s» — нужен вид ГГГГ-ММ-ДД", p.number, p.who, date)
			}
		}
	}
	blank := func(p RuleProfile) bool { return p == RuleProfile{} }
	r.AdultMore, r.ChildMore = slices.DeleteFunc(r.AdultMore, blank), slices.DeleteFunc(r.ChildMore, blank)
	return nil
}
