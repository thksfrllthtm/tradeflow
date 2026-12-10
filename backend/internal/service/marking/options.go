package marking

// Свои значения списков сайта: импортер и администратор дописывают значения в списки полей (марка, цвет, вид обуви…),
// добавленные — переименовывают и удаляют. Встроенные (options.json) не переименовываются, а удаляются скрытием:
// options.json не меняется, значение пропадает из действующего списка, добавили то же название — вернулось.
// Добавленные — в app_settings marking.options, скрытые встроенные — в marking.options.removed (обе JSON
// {"brand":["…"]}), действующие списки — в памяти.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"
	"sync/atomic"
	"unicode"
	"unicode/utf8"
)

const (
	optionsSetting  = "marking.options"
	removedSetting  = "marking.options.removed"
	maxOptionRunes  = 100
	maxAddedOptions = 500
)

var (
	ErrOptionField    = errors.New("У этого поля нет списка значений")
	ErrOptionValue    = errors.New("Значение — от 1 до 100 символов")
	ErrOptionNotFound = errors.New("Значение не найдено в списке")
	ErrOptionBuiltin  = errors.New("Это значение из списка сайта — его нельзя изменить")
	ErrOptionExists   = errors.New("Такое значение уже есть в списке")
	ErrOptionInRule   = errors.New("Значение используется в правиле маркировок — сначала уберите его из правила")
	ErrOptionLimit    = errors.New("В списке уже 500 добавленных значений — удалите ненужные")
	ErrOptionLast     = errors.New("В списке должно остаться хотя бы одно значение")
)

// fixedFields — поля, у которых встроенные значения не удаляются: на «Да/Нет» детской продукции, пол и «Нет» знака
// обращения завязаны разбор (marking.go), проверка программой (check_program.go) и правило маркировок (rules.go).
var fixedFields = []string{"child", "gender", "circulationMark"}

// optionLists — действующие списки (all: встроенные без скрытых + добавленные) и добавленные по полям.
type optionLists struct {
	all, added map[string][]string
}

// ponytail: списки в памяти одного экземпляра backend; несколько экземпляров — перечитывать настройку (по времени или по уведомлению)
var current atomic.Pointer[optionLists]

func init() { setOptions(nil, nil) }

// optionList — действующий список поля: встроенные без скрытых (removed, точное написание), за ними добавленные (kept) —
// кроме совпавших по NormKey с уже включённым значением. Всегда новый массив, не nil.
func optionList(key string, added, removed []string) (all, kept []string) {
	all = make([]string, 0, len(lists[key].Options)+len(added))
	seen := map[string]bool{}
	for _, option := range lists[key].Options {
		if !slices.Contains(removed, option) {
			seen[NormKey(option)] = true
			all = append(all, option)
		}
	}
	for _, option := range added {
		if norm := NormKey(option); !seen[norm] {
			seen[norm] = true
			kept = append(kept, option)
		}
	}
	return slices.Clip(append(all, kept...)), kept
}

// setOptions заменяет действующие списки целиком (optionList по каждому полю); настройки не меняются.
func setOptions(added, removed map[string][]string) {
	next := &optionLists{all: map[string][]string{}, added: map[string][]string{}}
	for key := range lists {
		all, kept := optionList(key, added[key], removed[key])
		next.all[key] = all
		if len(kept) > 0 {
			next.added[key] = kept
		}
	}
	current.Store(next)
}

// LoadOptions — добавленные и скрытые значения из app_settings в память; любая не читается или не разбирается — в
// журнал, работают встроенные списки целиком (как Rules).
func (s *Service) LoadOptions(ctx context.Context) {
	added, removed, err := s.storedLists(ctx)
	if err != nil {
		log.Printf("marking: %v, built-in options used", err)
		added, removed = nil, nil
	}
	setOptions(added, removed)
}

// storedLists — добавленные (marking.options) и скрытые встроенные (marking.options.removed) значения из app_settings.
func (s *Service) storedLists(ctx context.Context) (added, removed map[string][]string, err error) {
	if added, err = s.storedOptions(ctx, optionsSetting); err != nil {
		return nil, nil, err
	}
	if removed, err = s.storedOptions(ctx, removedSetting); err != nil {
		return nil, nil, err
	}
	return added, removed, nil
}

// storedOptions — значения по полям из настройки key; не задано — пусто.
func (s *Service) storedOptions(ctx context.Context, key string) (map[string][]string, error) {
	stored, err := s.repository.Setting(ctx, key)
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", key, err)
	}
	values := map[string][]string{}
	if stored == "" {
		return values, nil
	}
	if err := json.Unmarshal([]byte(stored), &values); err != nil {
		return nil, fmt.Errorf("parse %s: %w", key, err)
	}
	return values, nil
}

// saveOptions — записать значения по полям в настройку key (пустые поля убираются). Списки в памяти после записи
// заменяет вызывающий (setOptions).
func (s *Service) saveOptions(ctx context.Context, key string, values map[string][]string, userID int64) error {
	for field, list := range values {
		if len(list) == 0 {
			delete(values, field)
		}
	}
	encoded, err := json.Marshal(values)
	if err != nil {
		return fmt.Errorf("encode %s: %w", key, err)
	}
	if err := s.repository.SaveSetting(ctx, key, string(encoded), userID); err != nil {
		return fmt.Errorf("save %s: %w", key, err)
	}
	return nil
}

// optionField — поле-список с действующими и добавленными значениями; Fixed — встроенные не удаляются (fixedFields).
func optionField(key string) Field {
	state := current.Load()
	return Field{Key: key, Title: lists[key].Title, Options: slices.Clone(state.all[key]), Added: slices.Clone(state.added[key]),
		Fixed: slices.Contains(fixedFields, key)}
}

// checkOption — поле со встроенным списком и значение 1..maxOptionRunes символов: пробелы, табы и переводы строк
// схлопываются в один пробел, непечатаемые символы (\u0000, нулевой ширины) — отказ: ломают jsonb и подсказку ИИ.
func checkOption(field, value string) (string, error) {
	if len(lists[field].Options) == 0 {
		return "", ErrOptionField
	}
	value = strings.Join(strings.Fields(value), " ")
	if n := utf8.RuneCountInString(value); n == 0 || n > maxOptionRunes ||
		strings.ContainsFunc(value, func(r rune) bool { return !unicode.IsPrint(r) }) {
		return "", ErrOptionValue
	}
	return value, nil
}

// AddOption дописывает значение в список поля; то же по NormKey уже есть — ничего не меняет, совпало со скрытым
// встроенным — встроенное возвращается в список. Возвращает поле и написание значения в списке.
func (s *Service) AddOption(ctx context.Context, field, value string, userID int64) (Field, string, error) {
	value, err := checkOption(field, value)
	if err != nil {
		return Field{}, "", err
	}
	s.optionsMu.Lock()
	defer s.optionsMu.Unlock()
	added, removed, err := s.storedLists(ctx)
	if err != nil {
		return Field{}, "", err
	}
	key := NormKey(value)
	all, _ := optionList(field, added[field], removed[field])
	for _, option := range all {
		if NormKey(option) == key {
			return optionField(field), option, nil
		}
	}
	if i := slices.IndexFunc(removed[field], func(option string) bool {
		return NormKey(option) == key && slices.Contains(lists[field].Options, option)
	}); i >= 0 {
		restored := removed[field][i]
		removed[field] = slices.DeleteFunc(removed[field], func(option string) bool { return NormKey(option) == key })
		if err := s.saveOptions(ctx, removedSetting, removed, userID); err != nil {
			return Field{}, "", err
		}
		setOptions(added, removed)
		return optionField(field), restored, nil
	}
	if len(added[field]) >= maxAddedOptions {
		return Field{}, "", ErrOptionLimit
	}
	added[field] = append(added[field], value)
	if err := s.saveOptions(ctx, optionsSetting, added, userID); err != nil {
		return Field{}, "", err
	}
	setOptions(added, removed)
	return optionField(field), value, nil
}

// RenameOption переименовывает добавленное значение; у «Материал верха» и «Вид обуви» — и в правиле маркировок.
func (s *Service) RenameOption(ctx context.Context, field, value, to string, userID int64) (Field, error) {
	value, err := checkOption(field, value)
	if err != nil {
		return Field{}, err
	}
	if to, err = checkOption(field, to); err != nil {
		return Field{}, err
	}
	s.optionsMu.Lock()
	defer s.optionsMu.Unlock()
	added, removed, err := s.storedLists(ctx)
	if err != nil {
		return Field{}, err
	}
	i := slices.Index(added[field], value)
	if i < 0 {
		if slices.Contains(lists[field].Options, value) {
			return Field{}, ErrOptionBuiltin
		}
		return Field{}, ErrOptionNotFound
	}
	key := NormKey(to)
	all, _ := optionList(field, added[field], removed[field])
	for _, option := range all {
		if option != value && NormKey(option) == key {
			return Field{}, ErrOptionExists
		}
	}
	if to == value {
		return optionField(field), nil
	}
	added[field][i] = to
	if err := s.saveOptions(ctx, optionsSetting, added, userID); err != nil {
		return Field{}, err
	}
	setOptions(added, removed)
	if field == "upper" || field == "kind" {
		// ponytail: списки и правило пишутся двумя записями; сбой второй — правило со старым значением (его покажет
		// проверка правила), одна транзакция — если это станет мешать.
		if err := s.renameInRules(ctx, field, value, to, userID); err != nil {
			return Field{}, err
		}
	}
	return optionField(field), nil
}

// renameInRules — value → to в группах правила (Upper или Kinds); что-то изменилось — правило сохраняется.
func (s *Service) renameInRules(ctx context.Context, field, value, to string, userID int64) error {
	rules, err := s.Rules(ctx)
	if err != nil {
		return fmt.Errorf("read rules: %w", err)
	}
	changed := false
	for i := range rules.Groups {
		list := ruleList(&rules.Groups[i], field)
		for j := range *list {
			if (*list)[j] == value {
				(*list)[j], changed = to, true
			}
		}
	}
	if !changed {
		return nil
	}
	encoded, err := json.Marshal(rules)
	if err != nil {
		return fmt.Errorf("encode rules: %w", err)
	}
	if err := s.repository.SaveSetting(ctx, rulesSetting, string(encoded), userID); err != nil {
		return fmt.Errorf("save rules: %w", err)
	}
	return nil
}

// ruleList — значения группы правила для поля: upper — Upper, kind — Kinds.
func ruleList(group *RuleGroup, field string) *[]string {
	if field == "upper" {
		return &group.Upper
	}
	return &group.Kinds
}

// DeleteOption удаляет добавленное значение или скрывает встроенное (кроме полей fixedFields); последнее значение
// списка не удаляется; у «Материал верха» и «Вид обуви» — только если значения нет в правиле.
func (s *Service) DeleteOption(ctx context.Context, field, value string, userID int64) (Field, error) {
	value, err := checkOption(field, value)
	if err != nil {
		return Field{}, err
	}
	s.optionsMu.Lock()
	defer s.optionsMu.Unlock()
	added, removed, err := s.storedLists(ctx)
	if err != nil {
		return Field{}, err
	}
	setting, values := optionsSetting, added
	if i := slices.Index(added[field], value); i >= 0 {
		added[field] = slices.Delete(added[field], i, i+1)
	} else {
		if !slices.Contains(lists[field].Options, value) || slices.Contains(removed[field], value) {
			return Field{}, ErrOptionNotFound
		}
		if slices.Contains(fixedFields, field) {
			return Field{}, ErrOptionBuiltin
		}
		removed[field] = append(removed[field], value)
		setting, values = removedSetting, removed
	}
	if all, _ := optionList(field, added[field], removed[field]); len(all) == 0 {
		return Field{}, ErrOptionLast
	}
	if field == "upper" || field == "kind" {
		rules, err := s.Rules(ctx)
		if err != nil {
			return Field{}, fmt.Errorf("read rules: %w", err)
		}
		for j := range rules.Groups {
			if slices.Contains(*ruleList(&rules.Groups[j], field), value) {
				return Field{}, ErrOptionInRule
			}
		}
	}
	if err := s.saveOptions(ctx, setting, values, userID); err != nil {
		return Field{}, err
	}
	setOptions(added, removed)
	return optionField(field), nil
}
