package marking

// Свои значения списков сайта: импортер и администратор дописывают значения в списки полей (марка, цвет, вид обуви…),
// добавленные — переименовывают и удаляют. Встроенные (options.json) не меняются: на них завязаны правило и проверки.
// Добавленные — в app_settings (marking.options, JSON {"brand":["…"]}), действующие списки — в памяти.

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
	maxOptionRunes  = 100
	maxAddedOptions = 500
)

var (
	ErrOptionField    = errors.New("У этого поля нет списка значений")
	ErrOptionValue    = errors.New("Значение — от 1 до 100 символов")
	ErrOptionNotFound = errors.New("Значение не найдено среди добавленных")
	ErrOptionBuiltin  = errors.New("Это значение из списка сайта — его нельзя изменить")
	ErrOptionExists   = errors.New("Такое значение уже есть в списке")
	ErrOptionInRule   = errors.New("Значение используется в правиле маркировок — сначала уберите его из правила")
	ErrOptionLimit    = errors.New("В списке уже 500 добавленных значений — удалите ненужные")
)

// optionLists — действующие списки (all: встроенные + добавленные) и добавленные по полям.
type optionLists struct {
	all, added map[string][]string
}

// ponytail: списки в памяти одного экземпляра backend; несколько экземпляров — перечитывать настройку (по времени или по уведомлению)
var current atomic.Pointer[optionLists]

func init() { setAdded(nil) }

// setAdded заменяет действующие списки целиком: встроенные и за ними добавленные. Добавленное, совпавшее по NormKey со
// встроенным (options.json обновили) или с более ранним добавленным, в списки не попадает; настройка не меняется.
func setAdded(added map[string][]string) {
	next := &optionLists{all: map[string][]string{}, added: map[string][]string{}}
	for key, list := range lists {
		seen := map[string]bool{}
		for _, option := range list.Options {
			seen[NormKey(option)] = true
		}
		var kept []string
		for _, option := range added[key] {
			if norm := NormKey(option); !seen[norm] {
				seen[norm] = true
				kept = append(kept, option)
			}
		}
		next.all[key] = slices.Clip(slices.Concat(list.Options, kept))
		if len(kept) > 0 {
			next.added[key] = kept
		}
	}
	current.Store(next)
}

// LoadOptions — добавленные значения из app_settings в память; не читаются или не разбираются — в журнал, работают
// встроенные списки (как Rules).
func (s *Service) LoadOptions(ctx context.Context) {
	added, err := s.storedOptions(ctx)
	if err != nil {
		log.Printf("marking: %v, built-in options used", err)
		added = nil
	}
	setAdded(added)
}

// storedOptions — добавленные значения из app_settings; не задано — пусто.
func (s *Service) storedOptions(ctx context.Context) (map[string][]string, error) {
	stored, err := s.repository.Setting(ctx, optionsSetting)
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", optionsSetting, err)
	}
	added := map[string][]string{}
	if stored == "" {
		return added, nil
	}
	if err := json.Unmarshal([]byte(stored), &added); err != nil {
		return nil, fmt.Errorf("parse %s: %w", optionsSetting, err)
	}
	return added, nil
}

// saveOptions — записать добавленные значения и заменить списки в памяти.
func (s *Service) saveOptions(ctx context.Context, added map[string][]string, userID int64) error {
	for key, list := range added {
		if len(list) == 0 {
			delete(added, key)
		}
	}
	encoded, err := json.Marshal(added)
	if err != nil {
		return fmt.Errorf("encode %s: %w", optionsSetting, err)
	}
	if err := s.repository.SaveSetting(ctx, optionsSetting, string(encoded), userID); err != nil {
		return fmt.Errorf("save %s: %w", optionsSetting, err)
	}
	setAdded(added)
	return nil
}

// optionField — поле-список с действующими и добавленными значениями.
func optionField(key string) Field {
	state := current.Load()
	return Field{Key: key, Title: lists[key].Title, Options: slices.Clone(state.all[key]), Added: slices.Clone(state.added[key])}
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

// AddOption дописывает значение в список поля; то же по NormKey уже есть — ничего не меняет. Возвращает поле и
// написание значения в списке.
func (s *Service) AddOption(ctx context.Context, field, value string, userID int64) (Field, string, error) {
	value, err := checkOption(field, value)
	if err != nil {
		return Field{}, "", err
	}
	s.optionsMu.Lock()
	defer s.optionsMu.Unlock()
	added, err := s.storedOptions(ctx)
	if err != nil {
		return Field{}, "", err
	}
	key := NormKey(value)
	for _, option := range slices.Concat(lists[field].Options, added[field]) {
		if NormKey(option) == key {
			return optionField(field), option, nil
		}
	}
	if len(added[field]) >= maxAddedOptions {
		return Field{}, "", ErrOptionLimit
	}
	added[field] = append(added[field], value)
	if err := s.saveOptions(ctx, added, userID); err != nil {
		return Field{}, "", err
	}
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
	added, err := s.storedOptions(ctx)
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
	for _, option := range slices.Concat(lists[field].Options, added[field]) {
		if option != value && NormKey(option) == key {
			return Field{}, ErrOptionExists
		}
	}
	if to == value {
		return optionField(field), nil
	}
	added[field][i] = to
	if err := s.saveOptions(ctx, added, userID); err != nil {
		return Field{}, err
	}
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

// DeleteOption удаляет добавленное значение; у «Материал верха» и «Вид обуви» — только если его нет в правиле.
func (s *Service) DeleteOption(ctx context.Context, field, value string, userID int64) (Field, error) {
	value, err := checkOption(field, value)
	if err != nil {
		return Field{}, err
	}
	s.optionsMu.Lock()
	defer s.optionsMu.Unlock()
	added, err := s.storedOptions(ctx)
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
	added[field] = slices.Delete(added[field], i, i+1)
	if err := s.saveOptions(ctx, added, userID); err != nil {
		return Field{}, err
	}
	return optionField(field), nil
}
