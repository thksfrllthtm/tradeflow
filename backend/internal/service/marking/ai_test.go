package marking

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"maps"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// reply — ответ сценарной модели по одному значению.
type reply struct {
	Value        string   `json:"value"`
	Sure         bool     `json:"sure"`
	Alternatives []string `json:"alternatives,omitempty"`
}

// scriptedModel отвечает по сценарию: answer — по полю (заголовку сайта) и тексту из файла; Value "skip" — значение без ответа.
type scriptedModel struct {
	name       string
	configured bool
	models     []string
	answer     func(field, source string) reply
	fail       error
	raw        string // ответ как есть, вместо JSON по answer
	fenced     bool   // ответ в обёртке ```json

	mu      sync.Mutex
	calls   int
	sources []string
}

func (m *scriptedModel) Name() string     { return m.name }
func (m *scriptedModel) Configured() bool { return m.configured }
func (m *scriptedModel) Vision() bool     { return false }
func (m *scriptedModel) Models() []string { return m.models }
func (m *scriptedModel) AskJSONImages(context.Context, string, string, []string) (string, error) {
	return "", errors.New("фото сценарной моделью не смотрятся")
}

func (m *scriptedModel) AskJSON(_ context.Context, _, user string) (string, error) {
	var request struct {
		Field  string `json:"field"`
		Values []struct {
			ID     int    `json:"id"`
			Source string `json:"source"`
		} `json:"values"`
	}
	if err := json.Unmarshal([]byte(user), &request); err != nil {
		return "", err
	}
	m.mu.Lock()
	m.calls++
	for _, value := range request.Values {
		m.sources = append(m.sources, value.Source)
	}
	m.mu.Unlock()
	if m.fail != nil {
		return "", m.fail
	}
	if m.raw != "" {
		return m.raw, nil
	}
	type item struct {
		ID int `json:"id"`
		reply
	}
	var items []item
	for _, value := range request.Values {
		if m.answer == nil {
			continue
		}
		if r := m.answer(request.Field, value.Source); r.Value != "skip" {
			items = append(items, item{value.ID, r})
		}
	}
	data, _ := json.Marshal(map[string]any{"items": items})
	if m.fenced {
		return "Вот ответ:\n```json\n" + string(data) + "\n```", nil
	}
	return string(data), nil
}

func always(r reply) func(string, string) reply { return func(string, string) reply { return r } }

// pendingResult — строки с pending в одном поле.
func pendingResult(field string, sources ...string) *Result {
	result := &Result{}
	for i, source := range sources {
		result.Rows = append(result.Rows, Row{SourceRow: i + 2, Cells: map[string]Cell{
			field: {Source: source, Status: StatusPending}, "article": {Source: "A", Value: "A", Status: StatusOK},
		}})
	}
	return result
}

func assertNoPending(t *testing.T, result *Result) {
	t.Helper()
	for _, row := range result.Rows {
		for key, cell := range row.Cells {
			if cell.Status == StatusPending {
				t.Errorf("строка %d, %s: осталась pending", row.SourceRow, key)
			}
		}
	}
}

func TestResolve(t *testing.T) {
	textile := reply{Value: "Текстиль", Sure: true}
	cases := []struct {
		name        string
		models      []*scriptedModel
		want        Cell // Source не сравнивается
		wantUsed    []string
		wantProblem string
	}{
		{"обе уверены и согласны", []*scriptedModel{
			{name: "first", answer: always(textile)}, {name: "second", answer: always(textile)},
		}, Cell{Value: "Текстиль", Status: StatusAI, By: "first, second"}, []string{"first", "second"}, ""},
		{"регистр ответа не важен", []*scriptedModel{
			{name: "first", answer: always(reply{Value: "текстиль", Sure: true})},
		}, Cell{Value: "Текстиль", Status: StatusAI, By: "first"}, []string{"first"}, ""},
		{"разошлись", []*scriptedModel{
			{name: "first", answer: always(reply{Value: "Текстиль", Sure: true, Alternatives: []string{"Полиэстер"}})},
			{name: "second", answer: always(reply{Value: "Микрофибра", Sure: true, Alternatives: []string{"Мех"}})},
		}, Cell{Status: StatusAsk, Options: []string{"Текстиль", "Микрофибра", "Полиэстер", "Мех"},
			Note: "модели ответили по-разному: first — Текстиль, second — Микрофибра"}, []string{"first", "second"}, ""},
		{"одна не уверена", []*scriptedModel{
			{name: "first", answer: always(textile)},
			{name: "second", answer: always(reply{Value: "Текстиль", Alternatives: []string{"Полиэстер"}})},
		}, Cell{Status: StatusAsk, Options: []string{"Текстиль", "Полиэстер"}, Note: "ИИ не уверен"}, []string{"first", "second"}, ""},
		{"значение не из списка", []*scriptedModel{
			{name: "first", answer: always(reply{Value: "Хлопок", Sure: true, Alternatives: []string{"хлопок", "полиэстер"}})},
			{name: "second", answer: always(reply{Value: "Хлопок", Sure: true})},
		}, Cell{Status: StatusAsk, Options: []string{"Полиэстер"}, Note: "ИИ не уверен"}, []string{"first", "second"}, ""},
		{"одна упала — второго мнения нет", []*scriptedModel{
			{name: "first", fail: errors.New("boom")}, {name: "second", answer: always(textile)},
		}, Cell{Status: StatusAsk, Options: []string{"Текстиль"}, Note: "ответила только second: второго мнения нет"},
			[]string{"second"}, "first: Не удалось получить ответ ИИ"},
		{"тайм-аут первой", []*scriptedModel{
			{name: "first", fail: context.DeadlineExceeded}, {name: "second", answer: always(textile)},
		}, Cell{Status: StatusAsk, Options: []string{"Текстиль"}, Note: "ответила только second: второго мнения нет"},
			[]string{"second"}, "first: тайм-аут"},
		{"обе упали", []*scriptedModel{
			{name: "first", fail: errors.New("boom")}, {name: "second", raw: "не знаю"},
		}, Cell{Status: StatusAsk, Note: "ИИ не ответил"}, []string{},
			"first: Не удалось получить ответ ИИ; second: ИИ-провайдер вернул ответ, который не прошёл проверку"},
		{"ответ в обёртке ```json", []*scriptedModel{
			{name: "first", answer: always(textile), fenced: true},
		}, Cell{Value: "Текстиль", Status: StatusAI, By: "first"}, []string{"first"}, ""},
		{"модель пропустила значение", []*scriptedModel{
			{name: "first", answer: always(reply{Value: "skip"})},
		}, Cell{Status: StatusAsk, Note: "ИИ не ответил"}, []string{"first"}, ""},
		{"без моделей", nil, Cell{Status: StatusAsk, Note: "ИИ выключен"}, []string{}, ""},
		// Две модели, ответила одна: уверенный ответ — не ai, а вопрос с её вариантом.
		{"вторая пропустила значение — второго мнения нет", []*scriptedModel{
			{name: "first", answer: always(textile)}, {name: "second", answer: always(reply{Value: "skip"})},
		}, Cell{Status: StatusAsk, Options: []string{"Текстиль"}, Note: "ответила только first: второго мнения нет"},
			[]string{"first", "second"}, ""},
		{"первая пропустила, вторая не уверена", []*scriptedModel{
			{name: "first", answer: always(reply{Value: "skip"})},
			{name: "second", answer: always(reply{Value: "Мех", Alternatives: []string{"Текстиль"}})},
		}, Cell{Status: StatusAsk, Options: []string{"Мех", "Текстиль"}, Note: "ответила только second: второго мнения нет"},
			[]string{"first", "second"}, ""},
		{"вторая упала, первая уверена", []*scriptedModel{
			{name: "first", answer: always(textile)}, {name: "second", fail: errors.New("boom")},
		}, Cell{Status: StatusAsk, Options: []string{"Текстиль"}, Note: "ответила только first: второго мнения нет"},
			[]string{"first"}, "second: Не удалось получить ответ ИИ"},
		{"одна модель уверена — ai", []*scriptedModel{
			{name: "single", answer: always(textile)},
		}, Cell{Value: "Текстиль", Status: StatusAI, By: "single"}, []string{"single"}, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			result := pendingResult("lining", "Сетка")
			var models []Model
			for _, model := range tc.models {
				models = append(models, model)
			}
			used, problem := Resolve(context.Background(), result, models)
			if used == nil || !slices.Equal(used, tc.wantUsed) || problem != tc.wantProblem {
				t.Errorf("used %#v, problem %q; ожидалось %v, %q", used, problem, tc.wantUsed, tc.wantProblem)
			}
			got := result.Rows[0].Cells["lining"]
			if got.Source != "Сетка" {
				t.Errorf("источник %q", got.Source)
			}
			got.Source = ""
			if got.Value != tc.want.Value || got.Status != tc.want.Status || got.By != tc.want.By || got.Note != tc.want.Note ||
				!slices.Equal(got.Options, tc.want.Options) {
				t.Errorf("ячейка %+v, ожидалась %+v", got, tc.want)
			}
			assertNoPending(t, result)
			for _, model := range tc.models {
				if model.calls != 1 {
					t.Errorf("%s: %d запросов", model.name, model.calls)
				}
			}
		})
	}
}

// 30 значений одного поля — по 3 запроса на модель; ответ сопоставляется своему значению в каждой пачке.
func TestResolveBatches(t *testing.T) {
	var sources []string
	for i := range 30 {
		sources = append(sources, "материал "+strconv.Itoa(i))
	}
	result := pendingResult("lining", sources...)
	pick := func(_, source string) reply {
		n, _ := strconv.Atoi(strings.TrimPrefix(source, "материал "))
		if n%2 == 0 {
			return reply{Value: "Текстиль", Sure: true}
		}
		return reply{Value: "Мех", Sure: true}
	}
	first, second := &scriptedModel{name: "first", answer: pick}, &scriptedModel{name: "second", answer: pick}
	Resolve(context.Background(), result, []Model{first, second})
	for _, model := range []*scriptedModel{first, second} {
		if model.calls != 3 || len(model.sources) != 30 {
			t.Errorf("%s: %d запросов, %d значений", model.name, model.calls, len(model.sources))
		}
	}
	for i, row := range result.Rows {
		want := "Текстиль"
		if i%2 == 1 {
			want = "Мех"
		}
		if cell := row.Cells["lining"]; cell.Value != want || cell.Status != StatusAI {
			t.Errorf("%s: %+v, ожидалось %s", sources[i], cell, want)
		}
	}
	assertNoPending(t, result)
}

// Один источник в разных строках и написаниях — одно значение для модели, решение во всех строках.
func TestResolveAppliesToAllRows(t *testing.T) {
	result := pendingResult("lining", "Экокожа", "Сетка", " ЭКОКОЖА ", "Экокожа")
	result.Rows[1].Cells["upper"] = Cell{Source: "Экокожа", Status: StatusPending} // другое поле — отдельное значение
	model := &scriptedModel{name: "first", answer: func(field, source string) reply {
		if field == "Материал верха" {
			return reply{Value: "Синтетическая кожа", Sure: true}
		}
		if NormKey(source) == "экокожа" {
			return reply{Value: "Искусственная кожа", Sure: true}
		}
		return reply{Value: "Текстиль", Sure: true}
	}}
	Resolve(context.Background(), result, []Model{model})
	if !slices.Equal(model.sources, []string{"Экокожа", "Сетка", "Экокожа"}) && !slices.Equal(model.sources, []string{"Экокожа", "Экокожа", "Сетка"}) {
		t.Errorf("значения для модели %v", model.sources)
	}
	for i, source := range []string{"Экокожа", "Сетка", " ЭКОКОЖА ", "Экокожа"} {
		want := "Искусственная кожа"
		if i == 1 {
			want = "Текстиль"
		}
		if cell := result.Rows[i].Cells["lining"]; cell.Value != want || cell.Status != StatusAI || cell.Source != source {
			t.Errorf("строка %d: %+v", i, cell)
		}
	}
	if cell := result.Rows[1].Cells["upper"]; cell.Value != "Синтетическая кожа" {
		t.Errorf("верх: %+v", cell)
	}
	assertNoPending(t, result)
}

// combine принимает ответ, только если ответили все спрошенные модели.
func TestCombineAsked(t *testing.T) {
	sure := &answer{value: "Текстиль", sure: true}
	cases := []struct {
		name  string
		names []string
		got   []*answer
		asked int
		want  Cell
		ok    bool
	}{
		{"нет ответов", nil, nil, 2, Cell{}, false},
		{"одна из одной", []string{"a"}, []*answer{sure}, 1, Cell{Value: "Текстиль", Status: StatusAI, By: "a"}, true},
		{"одна из двух", []string{"a"}, []*answer{sure}, 2,
			Cell{Status: StatusAsk, Options: []string{"Текстиль"}, Note: "ответила только a: второго мнения нет"}, true},
		{"две из двух", []string{"a", "b"}, []*answer{sure, sure}, 2, Cell{Value: "Текстиль", Status: StatusAI, By: "a, b"}, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := combine(tc.names, tc.got, tc.asked)
			if ok != tc.ok || got.Value != tc.want.Value || got.Status != tc.want.Status || got.By != tc.want.By ||
				got.Note != tc.want.Note || !slices.Equal(got.Options, tc.want.Options) {
				t.Errorf("%+v %v, ожидалось %+v %v", got, ok, tc.want, tc.ok)
			}
		})
	}
}

// memoryRepository — Repository в памяти: решения в формате repository.MarkingDecisions.
type memoryRepository struct {
	decisions map[string]string
	saved     []string // field|sourceKey|source|value|userID
	settings  map[string]string
	err       error
}

func (r *memoryRepository) MarkingDecisions(context.Context) (map[string]string, error) {
	return r.decisions, r.err
}

func (r *memoryRepository) SaveMarkingDecision(_ context.Context, field, sourceKey, source, value string, userID int64) error {
	if r.decisions == nil {
		r.decisions = map[string]string{}
	}
	r.decisions[field+"\x00"+sourceKey] = value
	r.saved = append(r.saved, strings.Join([]string{field, sourceKey, source, value, strconv.FormatInt(userID, 10)}, "|"))
	return nil
}

func (r *memoryRepository) DeleteMarkingDecision(_ context.Context, field, sourceKey string) error {
	delete(r.decisions, field+"\x00"+sourceKey)
	r.saved = slices.DeleteFunc(r.saved, func(s string) bool { return strings.HasPrefix(s, field+"|"+sourceKey+"|") })
	return nil
}

// ListMarkingDecisions — записи saved по порядку (дат и автора в памяти нет).
func (r *memoryRepository) ListMarkingDecisions(context.Context) ([]repository.MarkingDecision, error) {
	items := []repository.MarkingDecision{}
	for _, s := range r.saved {
		parts := strings.Split(s, "|")
		items = append(items, repository.MarkingDecision{Field: parts[0], Source: parts[2], Value: parts[3]})
	}
	return items, r.err
}

// UpdateMarkingDecision — как SQL репозитория: нет (field, oldKey) — ErrNotFound, новый ключ занят —
// ErrMarkingDecisionExists; автор прежний.
func (r *memoryRepository) UpdateMarkingDecision(_ context.Context, field, oldKey, sourceKey, source, value string) error {
	i := slices.IndexFunc(r.saved, func(s string) bool { return strings.HasPrefix(s, field+"|"+oldKey+"|") })
	switch {
	case i < 0:
		return repository.ErrNotFound
	case sourceKey != oldKey && r.decisions[field+"\x00"+sourceKey] != "":
		return repository.ErrMarkingDecisionExists
	}
	author := r.saved[i][strings.LastIndex(r.saved[i], "|")+1:]
	r.saved[i] = strings.Join([]string{field, sourceKey, source, value, author}, "|")
	delete(r.decisions, field+"\x00"+oldKey)
	r.decisions[field+"\x00"+sourceKey] = value
	return nil
}

func (r *memoryRepository) Setting(_ context.Context, key string) (string, error) {
	return r.settings[key], r.err
}

func (r *memoryRepository) SaveSetting(_ context.Context, key, value string, _ int64) error {
	if r.settings == nil {
		r.settings = map[string]string{}
	}
	r.settings[key] = value
	return nil
}

// newTestService — сервис со сценарными моделями слотов: first, second — модели агента, chosen — модели, которые
// маркировки могут выбрать (по имени).
func newTestService(repo *memoryRepository, first, second *scriptedModel, chosen ...*scriptedModel) *Service {
	return NewService(repo, nil, nil, slotSource(first, second, chosen))
}

// slotSource — источник слота: выбранная для маркировок модель из chosen по имени, иначе модель агента first, second.
func slotSource[M SlotModel](first, second M, chosen []M) func(bool, string) SlotModel {
	return func(isFirst bool, model string) SlotModel {
		for _, m := range chosen {
			if m.Name() == model {
				return m
			}
		}
		if isFirst {
			return first
		}
		return second
	}
}

// Книга с одним значением, которое словарь не решает: подкладка «Экокожа».
var serviceBook = [][]any{
	{"Артикул", "Марка", "Наименование", "Пол", "Цвет", "Материал верха", "Материал подкладки", "Материал подошвы", "Размер", "Общее кол-во пар"},
	{"S1", "BONAVI", "Кроссовки летние женские", "Ж", "Черный", "Текстиль", "Флис", "ПУ", "36-40 (12221)", 8},
	{"S2", "BONAVI", "Кроссовки летние женские", "Ж", "Черный", "Текстиль", "ФлИс", "ПУ", "36-40 (12221)", 8},
}

func TestServiceProcessSlots(t *testing.T) {
	artificial := always(reply{Value: "Искусственная кожа", Sure: true})
	cases := []struct {
		name                              string
		settings                          map[string]string
		firstConfigured, secondConfigured bool
		wantCalls                         [2]int
		wantBy                            string
	}{
		{"обе включены", nil, true, true, [2]int{1, 1}, "first, second"},
		{"первая выключена", map[string]string{"marking_ai_first_enabled": "false"}, true, true, [2]int{0, 1}, "second"},
		{"вторая выключена", map[string]string{"marking_ai_second_enabled": "false"}, true, true, [2]int{1, 0}, "first"},
		{"первая не настроена", nil, false, true, [2]int{0, 1}, "second"},
		{"обе недоступны", map[string]string{"marking_ai_second_enabled": "false"}, false, true, [2]int{0, 0}, ""},
		{"первой выбрана opus", map[string]string{"marking_ai_first_model": "opus"}, true, true, [2]int{0, 1}, "opus, second"},
		{"выбранная opus выключена", map[string]string{"marking_ai_first_model": "opus", "marking_ai_first_enabled": "false"},
			true, true, [2]int{0, 1}, "second"},
	}
	data := buildBook(t, serviceBook)
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			first := &scriptedModel{name: "first", configured: tc.firstConfigured, answer: artificial}
			second := &scriptedModel{name: "second", configured: tc.secondConfigured, answer: artificial}
			opus := &scriptedModel{name: "opus", configured: true, answer: artificial}
			svc := newTestService(&memoryRepository{settings: tc.settings}, first, second, opus)
			response, err := svc.Process(context.Background(), bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "")
			if err != nil {
				t.Fatal(err)
			}
			if first.calls != tc.wantCalls[0] || second.calls != tc.wantCalls[1] {
				t.Errorf("запросы %d/%d, ожидалось %v", first.calls, second.calls, tc.wantCalls)
			}
			if wantUsed := strings.Split(tc.wantBy, ", "); tc.wantBy != "" && !slices.Equal(response.AI.Used, wantUsed) {
				t.Errorf("ai.used %v, ожидалось %v", response.AI.Used, wantUsed)
			}
			for _, row := range response.Rows {
				cell := row.Cells["lining"]
				if tc.wantBy == "" {
					if cell.Status != StatusAsk || cell.Note != "ИИ выключен" {
						t.Errorf("без моделей: %+v", cell)
					}
				} else if cell.Status != StatusAI || cell.By != tc.wantBy || cell.Value != "Искусственная кожа" {
					t.Errorf("подкладка %+v, ожидалось by %q", cell, tc.wantBy)
				}
			}
			assertNoPending(t, response.Result)
		})
	}
}

func TestServiceSaveDecision(t *testing.T) {
	repo := &memoryRepository{}
	svc := newTestService(repo, &scriptedModel{name: "first"}, &scriptedModel{name: "second"})
	ctx := context.Background()
	for _, tc := range []struct {
		name, field, source, value, wantField string
	}{
		{"поле не список", "article", "A1", "A1", "field"},
		{"неизвестное поле", "nope", "x", "Текстиль", "field"},
		{"значения нет в списке", "lining", "Флис", "Флис", "value"},
		{"пустой источник", "lining", "  ", "Искусственная кожа", "source"},
		{"длинный источник", "lining", strings.Repeat("я", 501), "Искусственная кожа", "source"},
	} {
		err := svc.SaveDecision(ctx, tc.field, tc.source, tc.value, 7)
		var validation *service.ValidationError
		if !errors.As(err, &validation) || validation.Field != tc.wantField {
			t.Errorf("%s: %v, ожидалась проверка поля %s", tc.name, err, tc.wantField)
		}
	}
	if len(repo.saved) != 0 {
		t.Fatalf("записано при ошибке: %v", repo.saved)
	}
	if err := svc.SaveDecision(ctx, "lining", strings.Repeat("я", 500), "Текстиль", 7); err != nil {
		t.Errorf("500 символов: %v", err)
	}
	if err := svc.SaveDecision(ctx, "lining", " ФлИс ", "Синтетическая кожа", 7); err != nil {
		t.Fatal(err)
	}
	if last := repo.saved[len(repo.saved)-1]; last != "lining|флис| ФлИс |Синтетическая кожа|7" {
		t.Errorf("запись %q", last)
	}

	// Следующий разбор берёт решение человека и ИИ не спрашивает.
	first := &scriptedModel{name: "first", configured: true, answer: always(reply{Value: "Искусственная кожа", Sure: true})}
	svc = newTestService(repo, first, first)
	data := buildBook(t, serviceBook)
	response, err := svc.Process(ctx, bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "")
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range response.Rows {
		checkCell(t, "lining", row.Cells["lining"], "Синтетическая кожа|fixed|по прошлому решению")
	}
	if first.calls != 0 {
		t.Errorf("ИИ спрошен %d раз", first.calls)
	}
}

func TestServiceDeleteDecision(t *testing.T) {
	ctx := context.Background()
	repo := &memoryRepository{}
	svc := newTestService(repo, &scriptedModel{name: "first"}, &scriptedModel{name: "second"})
	for _, d := range [][2]string{{"lining", " ФлИс "}, {"upper", "Флис"}, {"lining", "Текстиль"}} {
		if err := svc.SaveDecision(ctx, d[0], d[1], "Искусственная кожа", 7); err != nil {
			t.Fatal(err)
		}
	}
	saved := slices.Clone(repo.saved)
	for _, tc := range []struct {
		name, field, source, wantField string
	}{
		{"пустое поле", "", "Флис", "field"},
		{"пробельное поле", "  ", "Флис", "field"},
		{"пустой источник", "lining", "", "source"},
		{"пробельный источник", "lining", " \t ", "source"},
		{"длинный источник", "lining", strings.Repeat("я", 501), "source"},
	} {
		err := svc.DeleteDecision(ctx, tc.field, tc.source)
		var validation *service.ValidationError
		if !errors.As(err, &validation) || validation.Field != tc.wantField {
			t.Errorf("%s: %v, ожидалась проверка поля %s", tc.name, err, tc.wantField)
		}
	}
	if !slices.Equal(repo.saved, saved) || len(repo.decisions) != 3 {
		t.Fatalf("удалено при ошибке: %v %v", repo.saved, repo.decisions)
	}
	if err := svc.DeleteDecision(ctx, "lining", strings.Repeat("я", 500)); err != nil {
		t.Errorf("несуществующее, 500 символов: %v", err)
	}

	// Другой регистр и пробелы — то же решение (по NormKey); другое поле и другой текст остаются.
	if err := svc.DeleteDecision(ctx, "lining", "флис"); err != nil {
		t.Fatal(err)
	}
	if _, ok := repo.decisions["lining\x00флис"]; ok || len(repo.decisions) != 2 {
		t.Errorf("решения после удаления: %v", repo.decisions)
	}
	if want := []string{"upper|флис|Флис|Искусственная кожа|7", "lining|текстиль|Текстиль|Искусственная кожа|7"}; !slices.Equal(repo.saved, want) {
		t.Errorf("записи %v, ожидалось %v", repo.saved, want)
	}
	if err := svc.DeleteDecision(ctx, "lining", "Флис"); err != nil {
		t.Errorf("повторное удаление: %v", err)
	}

	// Решение по полю, которого среди списков нет (страница его показывает), тоже удаляется.
	if err := repo.SaveMarkingDecision(ctx, "oldfield", "флис", "Флис", "Текстиль", 7); err != nil {
		t.Fatal(err)
	}
	if err := svc.DeleteDecision(ctx, "oldfield", " ФЛИС "); err != nil {
		t.Fatalf("поле не список: %v", err)
	}
	if _, ok := repo.decisions["oldfield\x00флис"]; ok || len(repo.decisions) != 2 || len(repo.saved) != 2 {
		t.Errorf("после удаления по полю не списку: %v %v", repo.decisions, repo.saved)
	}

	// Следующий разбор прошлым решением не пользуется: подкладку снова решает ИИ.
	first := &scriptedModel{name: "first", configured: true, answer: always(reply{Value: "Синтетическая кожа", Sure: true})}
	svc = newTestService(repo, first, first)
	data := buildBook(t, serviceBook)
	response, err := svc.Process(ctx, bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "")
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range response.Rows {
		checkCell(t, "lining", row.Cells["lining"], "Синтетическая кожа|ai")
	}
	if first.calls == 0 {
		t.Error("ИИ не спрошен")
	}
}

// Страница решений: только поля-списки в порядке Fields, решения — все, и по полю, которого среди списков нет.
func TestServiceListDecisions(t *testing.T) {
	repo := &memoryRepository{saved: []string{"lining|флис|Флис|Синтетическая кожа|7", "gone|x|X|Y|7"}}
	svc := newTestService(repo, &scriptedModel{name: "first"}, &scriptedModel{name: "second"})
	got, err := svc.ListDecisions(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	var want []string
	for _, field := range Fields() {
		if Options(field.Key) != nil {
			want = append(want, field.Key)
		}
	}
	var keys []string
	for _, field := range got.Fields {
		if len(field.Options) == 0 || field.Title == "" {
			t.Errorf("поле %s без списка или названия", field.Key)
		}
		keys = append(keys, field.Key)
	}
	if len(want) == 0 || len(want) == len(Fields()) || !slices.Equal(keys, want) {
		t.Errorf("поля %v, ожидались %v из %d", keys, want, len(Fields()))
	}
	if len(got.Decisions) != 2 || got.Decisions[1].Field != "gone" {
		t.Errorf("решения %+v", got.Decisions)
	}
}

func TestServiceUpdateDecision(t *testing.T) {
	ctx := context.Background()
	repo := &memoryRepository{}
	svc := newTestService(repo, &scriptedModel{name: "first"}, &scriptedModel{name: "second"})
	for _, source := range []string{"Флис", "Текстиль"} {
		if err := svc.SaveDecision(ctx, "lining", source, "Искусственная кожа", 7); err != nil {
			t.Fatal(err)
		}
	}
	saved := slices.Clone(repo.saved)
	for _, tc := range []struct {
		name, field, oldSource, source, value, wantField string
	}{
		{"поле не список", "article", "Флис", "Флис", "A1", "field"},
		{"неизвестное поле", "nope", "Флис", "Флис", "Текстиль", "field"},
		{"значения нет в списке", "lining", "Флис", "Флис", "Флис", "value"},
		{"пустой источник", "lining", "Флис", " ", "Текстиль", "source"},
		{"длинный источник", "lining", "Флис", strings.Repeat("я", 501), "Текстиль", "source"},
		{"пустой прежний источник", "lining", " ", "Флис", "Текстиль", "oldSource"},
	} {
		err := svc.UpdateDecision(ctx, tc.field, tc.oldSource, tc.source, tc.value)
		var validation *service.ValidationError
		if !errors.As(err, &validation) || validation.Field != tc.wantField {
			t.Errorf("%s: %v, ожидалась проверка поля %s", tc.name, err, tc.wantField)
		}
	}
	if err := svc.UpdateDecision(ctx, "upper", "Флис", "Флис", "Текстиль"); !service.IsNotFound(err) {
		t.Errorf("нет решения в этом поле: %v", err)
	}
	var conflict *ConflictError
	if err := svc.UpdateDecision(ctx, "lining", "флис", " ТЕКСТИЛЬ", "Текстиль"); !errors.As(err, &conflict) ||
		conflict.Message != "Для этого текста в этом поле решение уже есть" {
		t.Errorf("новый текст занят: %v", err)
	}
	if !slices.Equal(repo.saved, saved) {
		t.Fatalf("изменено при ошибке: %v", repo.saved)
	}

	// Только значение (текст тот же по NormKey) — ключ прежний, текст как прислали.
	if err := svc.UpdateDecision(ctx, "lining", "флис", "ФЛИС", "Текстиль"); err != nil {
		t.Fatal(err)
	}
	// Другой текст — ключ меняется, автор прежний.
	if err := svc.UpdateDecision(ctx, "lining", "Текстиль", "Сетка", "Текстиль"); err != nil {
		t.Fatal(err)
	}
	if want := []string{"lining|флис|ФЛИС|Текстиль|7", "lining|сетка|Сетка|Текстиль|7"}; !slices.Equal(repo.saved, want) {
		t.Errorf("записи %v, ожидалось %v", repo.saved, want)
	}
	if _, ok := repo.decisions["lining\x00текстиль"]; ok || repo.decisions["lining\x00сетка"] != "Текстиль" {
		t.Errorf("решения %v", repo.decisions)
	}
}

func TestServiceAISettings(t *testing.T) {
	repo := &memoryRepository{}
	claudeModels := []string{"claude", "opus"}
	svc := newTestService(repo, &scriptedModel{name: "claude", configured: true, models: claudeModels},
		&scriptedModel{name: "deepseek", models: []string{"deepseek-flash"}},
		&scriptedModel{name: "opus", configured: true, models: claudeModels})
	ctx := context.Background()
	settings, err := svc.AISettings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// Не настроенный слот — выбора нет, models пустой массив, а не null.
	// Ни одна модель не смотрит фото — для фото выбора нет, Sonnet по умолчанию недоступен.
	want := AISettings{First: AIModel{Name: "claude", Enabled: true, Available: true, Models: claudeModels},
		Second: AIModel{Name: "deepseek", Enabled: true, Models: []string{}},
		Photo:  AIModel{Name: defaultPhotoKindModel, Enabled: true, Models: []string{}}}
	if !reflect.DeepEqual(settings, want) {
		t.Errorf("по умолчанию %+v", settings)
	}
	settings, err = svc.SetAISettings(ctx, false, true, "opus", "", nil, "", 7)
	if err != nil {
		t.Fatal(err)
	}
	want.First.Enabled, want.First.Name = false, "opus"
	if !reflect.DeepEqual(settings, want) || !maps.Equal(repo.settings, map[string]string{"marking_ai_first_enabled": "false",
		"marking_ai_second_enabled": "true", "marking_ai_first_model": "opus"}) {
		t.Errorf("после переключения %+v, настройки %v", settings, repo.settings)
	}

	// Модель не из списка слота (у второго слота нет ключа — выбора нет): 400, ничего не сохранено.
	saved := maps.Clone(repo.settings)
	for _, tc := range []struct{ first, second, field string }{
		{"deepseek-flash", "", "firstModel"},
		{"claude", "deepseek-flash", "secondModel"},
	} {
		_, err := svc.SetAISettings(ctx, true, false, tc.first, tc.second, nil, "", 7)
		var validation *service.ValidationError
		if !errors.As(err, &validation) || validation.Field != tc.field {
			t.Errorf("%s/%s: %v, ожидалась проверка поля %s", tc.first, tc.second, err, tc.field)
		}
	}
	if !maps.Equal(repo.settings, saved) {
		t.Errorf("записано при ошибке: %v", repo.settings)
	}

	// Без моделей выбор не сбрасывается.
	settings, err = svc.SetAISettings(ctx, true, true, "", "", nil, "", 7)
	if err != nil {
		t.Fatal(err)
	}
	if settings.First.Name != "opus" || repo.settings["marking_ai_first_model"] != "opus" {
		t.Errorf("без моделей: %+v, настройки %v", settings, repo.settings)
	}

	repo.err = errors.New("db down")
	if _, err := svc.AISettings(ctx); err == nil {
		t.Error("ошибка базы не возвращена из AISettings")
	}
	data := buildBook(t, serviceBook)
	if _, err := svc.Process(ctx, bytes.NewReader(data), int64(len(data)), "заказ.xlsx", ""); err == nil {
		t.Error("ошибка базы не возвращена из Process")
	}
}
