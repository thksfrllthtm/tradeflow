package marking

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/ai"
)

// photoAsk — запрос сценарной модели по фото (как его видит модель) и сколько фото пришло.
type photoAsk struct {
	Field   string   `json:"field"`
	Options []string `json:"options"`
	Source  string   `json:"source"`
	Name    string   `json:"name"`
	Hints   []string `json:"hints"`
	Remark  string   `json:"remark"`
	// Запрос «Оценить по фото» (photo_kind.go): списки сайта и тексты поставщика по полям.
	Lists map[string][]string `json:"lists"`
	Items []struct {
		Photo  int               `json:"photo"`
		Source map[string]string `json:"source"`
	} `json:"items"`
	Images []string `json:"-"`
	// User — текст запроса как есть (запрос «Наименования по фото» читает его сам: names, данные строки).
	User string `json:"-"`
}

// fakeModel — сценарная модель слота для проверки и фото: check отвечает на пачку сочетаний (nil — замечаний нет),
// photo — на запрос по фото (nil — фото не смотрятся, ошибка). Настоящий ИИ не вызывается.
type fakeModel struct {
	name               string
	configured, vision bool
	models             []string
	check              func(items []checkItem) (string, error)
	photo              func(request photoAsk) (string, error)

	mu         sync.Mutex
	checkCalls int
	batches    [][]checkItem
	photoCalls []photoAsk
}

func (m *fakeModel) Name() string     { return m.name }
func (m *fakeModel) Configured() bool { return m.configured }
func (m *fakeModel) Vision() bool     { return m.vision }
func (m *fakeModel) Models() []string { return m.models }

func (m *fakeModel) AskJSON(_ context.Context, _, user string) (string, error) {
	var request struct {
		Items []checkItem `json:"items"`
	}
	if err := json.Unmarshal([]byte(user), &request); err != nil {
		return "", err
	}
	m.mu.Lock()
	m.checkCalls++
	m.batches = append(m.batches, request.Items)
	m.mu.Unlock()
	if m.check == nil {
		return `{"items":[]}`, nil
	}
	return m.check(request.Items)
}

func (m *fakeModel) AskJSONImages(_ context.Context, _, user string, images []string) (string, error) {
	var request photoAsk
	// В запросе «Наименования по фото» source — строка, не объект: его тесты читают User сами.
	var typeErr *json.UnmarshalTypeError
	if err := json.Unmarshal([]byte(user), &request); err != nil && !errors.As(err, &typeErr) {
		return "", err
	}
	request.Images, request.User = images, user
	m.mu.Lock()
	m.photoCalls = append(m.photoCalls, request)
	m.mu.Unlock()
	if m.photo == nil {
		return "", errors.New("фото не смотрятся")
	}
	return m.photo(request)
}

func (m *fakeModel) photoCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.photoCalls)
}

// remarksReply — ответ модели проверки: {"items":[…]}.
func remarksReply(items ...map[string]any) string {
	if items == nil {
		items = []map[string]any{}
	}
	data, _ := json.Marshal(map[string]any{"items": items})
	return string(data)
}

func fakeService(repo *memoryRepository, first, second *fakeModel, chosen ...*fakeModel) *Service {
	return NewService(repo, nil, nil, slotSource(first, second, chosen))
}

func okCell(source, value string) Cell { return Cell{Source: source, Value: value, Status: StatusOK} }

// shoeRow — строка готовой таблицы: летние женские кроссовки, все 15 полей; set заменяет ячейки. Артикул — по номеру
// строки («S2»): один артикул в нескольких строках — замечание программы.
func shoeRow(sourceRow int, set map[string]Cell) Row {
	article := "S" + strconv.Itoa(sourceRow)
	cells := map[string]Cell{
		"brand":       okCell("BONAVI", "BONAVI"),
		"article":     okCell(article, article),
		"color":       okCell("Черный", "Черный"),
		"kind":        {Source: "Кроссовки летние женские", Value: "Кроссовки", Status: StatusFixed},
		"child":       {Source: "Ж", Value: "Нет", Status: StatusFixed},
		"gender":      {Source: "Ж", Value: "Женский", Status: StatusFixed},
		"usage":       {Source: "Кроссовки летние женские", Value: "Летняя обувь", Status: StatusFixed},
		"upper":       okCell("Текстиль", "Текстиль"),
		"lining":      {Source: "Экокожа", Value: "Искусственная кожа", Status: StatusAI, By: "first"},
		"sole":        {Source: "ПУ", Value: "Полиуретан", Status: StatusFixed},
		"heel":        okCell("", ""),
		"sizes":       okCell("36-40 (12221)", "36-2, 37-4"),
		"boxes":       okCell("1", "1"),
		"pairsPerBox": okCell("6", "6"),
		"totalPairs":  okCell("6", "6"),
	}
	for key, cell := range set {
		cells[key] = cell
	}
	return Row{SourceRow: sourceRow, Cells: cells}
}

// namedRows — n строк с разными наименованиями «товар 0…» (n разных сочетаний), строки файла с 2.
func namedRows(n int) []Row {
	rows := make([]Row, n)
	for i := range rows {
		rows[i] = shoeRow(i+2, map[string]Cell{"kind": {Source: "товар " + strconv.Itoa(i), Value: "Кроссовки", Status: StatusFixed}})
	}
	return rows
}

func remarkText(remarks []Remark) string {
	parts := make([]string, len(remarks))
	for i, r := range remarks {
		parts[i] = fmt.Sprintf("%v|%s|%s|%s|%v", r.Rows, r.Field, r.Text, r.Suggestion, r.ByPhoto)
	}
	return strings.Join(parts, "\n")
}

func TestSizeRange(t *testing.T) {
	for _, tc := range []struct{ sizes, want string }{
		{"36-2, 37-4", "36–37"},
		{"37-4, 36-2", "36–37"},
		{"40-41-4, 38-2", "38–41"},
		{"9-1, 10-2", "9–10"}, // числа, а не строки: «10» больше «9»
		{"36.5-1, 39-2", "36.5–39"},
		{"37-6", "37"},
		{"37-2, 37-4", "37"},
		{"", ""},
		{"мусор", ""},
		{"abc-2, x-y-3", ""},
		{"abc-2, 38-1", "38"},
	} {
		if got := sizeRange(tc.sizes); got != tc.want {
			t.Errorf("sizeRange(%q) = %q, ожидалось %q", tc.sizes, got, tc.want)
		}
	}
}

func TestCombinations(t *testing.T) {
	// Строки 2 и 3 отличаются только тем, что в сочетание не входит: артикул, марка, каблук, количества, статус,
	// порядок размеров при том же диапазоне.
	same := shoeRow(3, map[string]Cell{
		"article": okCell("S2", "S2"), "brand": okCell("Другая", "Другая"), "heel": okCell("5", "5 см"),
		"boxes": okCell("2", "2"), "pairsPerBox": okCell("6", "6"), "totalPairs": okCell("12", "12"),
		"sizes": okCell("", "37-1, 36-9"), "color": {Source: "Черный", Value: "Черный", Status: StatusFixed, By: ByHuman},
	})
	variants := []struct {
		name string
		set  map[string]Cell
	}{
		{"наименование", map[string]Cell{"kind": {Source: "Кроссовки летние мужские", Value: "Кроссовки"}}},
		{"вид обуви", map[string]Cell{"kind": {Source: "Кроссовки летние женские", Value: "Кеды"}}},
		{"текст пола", map[string]Cell{"gender": {Source: "жен", Value: "Женский"}}},
		{"назначение", map[string]Cell{"gender": {Source: "Ж", Value: "Унисекс"}}},
		{"для детей", map[string]Cell{"child": {Source: "Ж", Value: "Да"}}},
		{"сезон", map[string]Cell{"usage": {Source: "Кроссовки летние женские", Value: "Зимняя обувь"}}},
		{"цвет: текст", map[string]Cell{"color": okCell("черн.", "Черный")}},
		{"цвет: значение", map[string]Cell{"color": okCell("Черный", "Темно-серый")}},
		{"верх: текст", map[string]Cell{"upper": okCell("Сетка", "Текстиль")}},
		{"верх: значение", map[string]Cell{"upper": okCell("Текстиль", "Полиэстер")}},
		{"подкладка", map[string]Cell{"lining": okCell("Экокожа", "Синтетическая кожа")}},
		{"подошва", map[string]Cell{"sole": okCell("ТЭП", "Полиуретан")}},
		{"диапазон размеров", map[string]Cell{"sizes": okCell("", "36-2, 38-4")}},
	}
	rows := []Row{shoeRow(2, nil), same}
	for i, v := range variants {
		rows = append(rows, shoeRow(10+i, v.set))
	}
	rows = append(rows, shoeRow(99, nil))

	combos := combinations(rows)
	if len(combos) != 1+len(variants) {
		t.Fatalf("сочетаний %d, ожидалось %d", len(combos), 1+len(variants))
	}
	if !slices.Equal(combos[0].rows, []int{2, 3, 99}) {
		t.Errorf("одинаковые строки: %v", combos[0].rows)
	}
	want := checkItem{Name: "Кроссовки летние женские", GenderText: "Ж", Kind: "Кроссовки", Gender: "Женский", Child: "Нет",
		Usage: "Летняя обувь", Color: sourceValue{"Черный", "Черный"}, Upper: sourceValue{"Текстиль", "Текстиль"},
		Lining: sourceValue{"Экокожа", "Искусственная кожа"}, Sole: sourceValue{"ПУ", "Полиуретан"}, Sizes: "36–37"}
	if combos[0].item != want {
		t.Errorf("сочетание %+v\nожидалось %+v", combos[0].item, want)
	}
	for i, v := range variants {
		if got := combos[i+1].rows; !slices.Equal(got, []int{10 + i}) {
			t.Errorf("%s: строки %v — отдельного сочетания нет", v.name, got)
		}
	}
	if got := combinations(nil); len(got) != 0 {
		t.Errorf("без строк: %v", got)
	}
}

func TestCheckRequest(t *testing.T) {
	batch := combinations([]Row{shoeRow(2, nil), shoeRow(3, map[string]Cell{"kind": {Source: "Сапоги", Value: "Сапоги"}})})
	user, err := checkRequest(batch)
	if err != nil {
		t.Fatal(err)
	}
	var request struct {
		Options map[string][]string `json:"options"`
		Items   []map[string]any    `json:"items"`
	}
	if err := json.Unmarshal([]byte(user), &request); err != nil {
		t.Fatal(err)
	}
	var keys []string
	for key, options := range request.Options {
		keys = append(keys, key)
		if !slices.Equal(options, Options(key)) {
			t.Errorf("список %s не как на сайте: %v", key, options)
		}
	}
	slices.Sort(keys)
	if want := []string{"child", "color", "gender", "kind", "lining", "sole", "upper", "usage"}; !slices.Equal(keys, want) {
		t.Errorf("списки в запросе %v, ожидалось %v", keys, want)
	}
	// Марок в запросе нет: ни списка, ни марки строки.
	if strings.Contains(user, "BONAVI") || strings.Contains(user, Options("brand")[0]) || strings.Contains(user, `"brand"`) {
		t.Errorf("в запросе марки: %s", user)
	}
	if len(request.Items) != 2 || request.Items[0]["id"] != 1.0 || request.Items[1]["id"] != 2.0 {
		t.Fatalf("сочетания %v", request.Items)
	}
	first := request.Items[0]
	if first["name"] != "Кроссовки летние женские" || first["sizes"] != "36–37" || first["genderText"] != "Ж" {
		t.Errorf("сочетание 1: %v", first)
	}
	if color, _ := first["color"].(map[string]any); color["source"] != "Черный" || color["value"] != "Черный" {
		t.Errorf("цвет: %v", first["color"])
	}
	for _, key := range []string{"article", "heel", "boxes", "totalPairs"} {
		if _, ok := first[key]; ok {
			t.Errorf("в сочетании лишнее поле %s", key)
		}
	}
	if batch[0].item.ID != 0 {
		t.Errorf("номер записан в пачку: %d", batch[0].item.ID)
	}
}

func TestParseCheckReply(t *testing.T) {
	// Сочетание 1 — строки 2 и 5 (летние кроссовки), сочетание 2 — строка 3 (босоножки, зимняя обувь).
	sandal := map[string]Cell{"kind": {Source: "Босоножки женские", Value: "Босоножки"}, "usage": {Source: "Босоножки женские", Value: "Зимняя обувь"}}
	batch := combinations([]Row{shoeRow(2, nil), shoeRow(3, sandal), shoeRow(5, nil)})
	if len(batch) != 2 {
		t.Fatalf("сочетаний %d", len(batch))
	}
	item := func(id int, field, text, suggestion string) map[string]any {
		return map[string]any{"id": id, "field": field, "text": text, "suggestion": suggestion}
	}
	for _, tc := range []struct {
		name, reply, want string
	}{
		{"обёртка ```json, текст обрезан, предложение по списку", "Вот:\n```json\n" +
			remarksReply(item(2, "usage", " Босоножки, а сезон зимний ", "летняя обувь")) + "\n```",
			"[3]|usage|Босоножки, а сезон зимний|Летняя обувь|false"},
		{"чужой id", remarksReply(item(0, "usage", "a", ""), item(3, "usage", "b", ""), item(-1, "usage", "c", "")), ""},
		{"поле не из сочетания", remarksReply(item(1, "brand", "a", ""), item(1, "article", "b", ""), item(1, "heel", "c", ""),
			item(1, "sizes", "d", ""), item(1, "", "e", "")), ""},
		{"пустой текст", remarksReply(item(1, "usage", "", "Зимняя обувь"), item(2, "kind", "   ", "Сандалии")), ""},
		{"предложение не из списка — убрано, замечание осталось", remarksReply(item(1, "upper", "в файле сетка", "Хлопок")),
			"[2 5]|upper|в файле сетка||false"},
		{"предложение из списка другого поля", remarksReply(item(1, "child", "размеры детские", "Детский")),
			"[2 5]|child|размеры детские||false"},
		{"предложение равно текущему значению", remarksReply(item(1, "usage", "сезон?", "летняя обувь")),
			"[2 5]|usage|сезон?||false"},
		{"второе по тому же полю сочетания", remarksReply(item(1, "usage", "первое", ""), item(1, "usage", "второе", "Зимняя обувь"),
			item(2, "usage", "третье", "")), "[2 5]|usage|первое||false\n[3]|usage|третье||false"},
		{"нет замечаний", remarksReply(), ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := parseCheckReply(tc.reply, batch)
			if err != nil {
				t.Fatal(err)
			}
			if remarkText(got) != tc.want {
				t.Errorf("замечания\n%s\nожидалось\n%s", remarkText(got), tc.want)
			}
		})
	}
	for _, bad := range []string{"не знаю", "", `{"items":[{"id":1,`, `{"items":"нет"}`} {
		if _, err := parseCheckReply(bad, batch); !errors.Is(err, ai.ErrAIBadResponse) {
			t.Errorf("%q: %v, ожидалась ошибка разбора", bad, err)
		}
	}
	// Строки замечания — копия: правка не меняет пачку.
	got, _ := parseCheckReply(remarksReply(item(1, "usage", "x", "")), batch)
	got[0].Rows[0] = 100
	if batch[0].rows[0] != 2 {
		t.Errorf("строки пачки изменены: %v", batch[0].rows)
	}
}

func TestMergeRemarks(t *testing.T) {
	input := []Remark{
		{Rows: []int{5, 3}, Field: "usage", Text: "сезон", Suggestion: "Летняя обувь"},
		{Rows: []int{9}, Field: "usage", Text: "сезон"}, // другое предложение — отдельно
		{Rows: []int{3, 7}, Field: "usage", Text: "сезон", Suggestion: "Летняя обувь"},
		{Rows: []int{2}, Field: "kind", Text: "вид"},
		{Rows: []int{2}, Field: "color", Text: "цвет"},
		{Rows: []int{4}, Field: "usage", Text: "другой текст", Suggestion: "Летняя обувь"},
	}
	got := mergeRemarks(input)
	want := "[2]|color|цвет||false\n[2]|kind|вид||false\n[3 5 7]|usage|сезон|Летняя обувь|false\n" +
		"[4]|usage|другой текст|Летняя обувь|false\n[9]|usage|сезон||false"
	if remarkText(got) != want {
		t.Errorf("слияние\n%s\nожидалось\n%s", remarkText(got), want)
	}
	if !slices.Equal(input[0].Rows, []int{5, 3}) || !slices.Equal(input[2].Rows, []int{3, 7}) {
		t.Errorf("вход изменён: %v %v", input[0].Rows, input[2].Rows)
	}

	empty := mergeRemarks(nil)
	if empty == nil || len(empty) != 0 {
		t.Errorf("пустой вход: %#v", empty)
	}
	data, _ := json.Marshal(CheckResponse{Remarks: empty, AI: AIStatus{Used: []string{}}})
	if string(data) != `{"remarks":[],"checked":0,"ai":{"used":[],"error":""},"stale":false}` {
		t.Errorf("JSON %s", data)
	}
}

// Текущее значение поля — часть ключа слияния: одинаковое замечание к строкам с разными значениями — два замечания.
func TestMergeRemarksCurrent(t *testing.T) {
	got := mergeRemarks([]Remark{
		{Rows: []int{2}, Field: "upper", Text: "в файле экокожа", Suggestion: "Искусственная кожа", current: "Натуральная кожа"},
		{Rows: []int{3}, Field: "upper", Text: "в файле экокожа", Suggestion: "Искусственная кожа", current: "Кожа"},
		{Rows: []int{4}, Field: "upper", Text: "в файле экокожа", Suggestion: "Искусственная кожа", current: "Натуральная кожа"},
		{Rows: nil, Field: "usage", Text: "без строк"},
		{Rows: []int{}, Field: "kind", Text: "без строк"},
	})
	want := "[2 4]|upper|в файле экокожа|Искусственная кожа|false\n[3]|upper|в файле экокожа|Искусственная кожа|false"
	if remarkText(got) != want {
		t.Errorf("слияние\n%s\nожидалось\n%s", remarkText(got), want)
	}
	if len(got) == 2 && (got[0].current != "Натуральная кожа" || got[1].current != "Кожа") {
		t.Errorf("текущие значения %q, %q", got[0].current, got[1].current)
	}
	data, err := json.Marshal(got[0])
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"rows":[2,4],"field":"upper","text":"в файле экокожа","suggestion":"Искусственная кожа","byPhoto":false}`; string(data) != want {
		t.Errorf("JSON %s", data)
	}
	if only := mergeRemarks([]Remark{{Field: "usage", Text: "без строк"}}); len(only) != 0 {
		t.Errorf("только без строк: %v", only)
	}
}

func TestServiceCheckSlots(t *testing.T) {
	for _, tc := range []struct {
		name                              string
		settings                          map[string]string
		firstConfigured, secondConfigured bool
		wantCalls                         [2]int
		wantUsed                          string
	}{
		{"обе включены — первая", nil, true, true, [2]int{1, 0}, "first"},
		{"первая выключена — вторая", map[string]string{"marking_ai_first_enabled": "false"}, true, true, [2]int{0, 1}, "second"},
		{"первая не настроена — вторая", nil, false, true, [2]int{0, 1}, "second"},
		{"вторая выключена — первая", map[string]string{"marking_ai_second_enabled": "false"}, true, true, [2]int{1, 0}, "first"},
		{"обе выключены", map[string]string{"marking_ai_first_enabled": "false", "marking_ai_second_enabled": "false"}, true, true, [2]int{}, ""},
		{"обе не настроены", nil, false, false, [2]int{}, ""},
		{"первая выключена, вторая не настроена", map[string]string{"marking_ai_first_enabled": "false"}, true, false, [2]int{}, ""},
		{"первой выбрана opus", map[string]string{"marking_ai_first_model": "opus"}, true, true, [2]int{}, "opus"},
		{"второй выбрана flash", map[string]string{"marking_ai_first_enabled": "false", "marking_ai_second_model": "flash"},
			true, true, [2]int{}, "flash"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			first := &fakeModel{name: "first", configured: tc.firstConfigured}
			second := &fakeModel{name: "second", configured: tc.secondConfigured}
			chosen := []*fakeModel{{name: "opus", configured: true}, {name: "flash", configured: true}}
			response, err := fakeService(&memoryRepository{settings: tc.settings}, first, second, chosen...).
				Check(context.Background(), []Row{shoeRow(2, nil)}, nil, 0, "", "")
			if first.checkCalls != tc.wantCalls[0] || second.checkCalls != tc.wantCalls[1] {
				t.Errorf("запросы %d/%d, ожидалось %v", first.checkCalls, second.checkCalls, tc.wantCalls)
			}
			if tc.wantUsed == "" {
				// ИИ выключен — проверка только программой: не ошибка, сочетание не проверено ИИ.
				if err != nil || response.Checked != 0 || len(response.AI.Used) != 0 || response.AI.Error != "ИИ выключен" || response.AI.Skipped != 1 {
					t.Errorf("ожидалась проверка без ИИ, получено %v, %+v", err, response)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !slices.Equal(response.AI.Used, []string{tc.wantUsed}) || response.AI.Error != "" || response.Checked != 1 {
				t.Errorf("ответ %+v", response)
			}
		})
	}
}

// answerEach — замечание по сезону к каждому сочетанию пачки; fail — пачка с этим наименованием падает.
func answerEach(fail string) func([]checkItem) (string, error) {
	return func(items []checkItem) (string, error) {
		var out []map[string]any
		for _, item := range items {
			if item.Name == fail {
				return "", errors.New("boom")
			}
			out = append(out, map[string]any{"id": item.ID, "field": "usage", "text": "замечание: " + item.Name})
		}
		return remarksReply(out...), nil
	}
}

func remarkRows(remarks []Remark) []int {
	var rows []int
	for _, r := range remarks {
		rows = append(rows, r.Rows...)
	}
	return rows
}

func rowRange(from, to int) []int {
	var out []int
	for n := from; n <= to; n++ {
		out = append(out, n)
	}
	return out
}

func TestServiceCheckBatches(t *testing.T) {
	ctx := context.Background()
	t.Run("45 сочетаний — 3 запроса", func(t *testing.T) {
		model := &fakeModel{name: "first", configured: true, check: answerEach("")}
		response, err := fakeService(&memoryRepository{}, model, &fakeModel{name: "second"}).Check(ctx, namedRows(45), nil, 0, "", "")
		if err != nil {
			t.Fatal(err)
		}
		var sizes []int
		for _, batch := range model.batches {
			sizes = append(sizes, len(batch))
			for n, item := range batch {
				if item.ID != n+1 {
					t.Errorf("номера в пачке: %d на месте %d", item.ID, n+1)
				}
			}
		}
		slices.Sort(sizes)
		if model.checkCalls != 3 || !slices.Equal(sizes, []int{5, 20, 20}) {
			t.Errorf("запросов %d, пачки %v", model.checkCalls, sizes)
		}
		if response.Checked != 45 || len(response.Remarks) != 45 || !slices.Equal(remarkRows(response.Remarks), rowRange(2, 46)) {
			t.Errorf("проверено %d, замечаний %d, строки %v", response.Checked, len(response.Remarks), remarkRows(response.Remarks))
		}
		if response.Remarks[0].Text != "замечание: товар 0" || response.Remarks[44].Text != "замечание: товар 44" {
			t.Errorf("замечание не своему сочетанию: %+v / %+v", response.Remarks[0], response.Remarks[44])
		}
		if !slices.Equal(response.AI.Used, []string{"first"}) || response.AI.Error != "" {
			t.Errorf("ai %+v", response.AI)
		}
	})

	t.Run("сбой одной пачки", func(t *testing.T) {
		model := &fakeModel{name: "first", configured: true, check: answerEach("товар 25")} // вторая пачка: товары 20–39
		response, err := fakeService(&memoryRepository{}, model, &fakeModel{name: "second"}).Check(ctx, namedRows(45), nil, 0, "", "")
		if err != nil {
			t.Fatal(err)
		}
		want := append(rowRange(2, 21), rowRange(42, 46)...)
		if response.Checked != 25 || !slices.Equal(remarkRows(response.Remarks), want) {
			t.Errorf("проверено %d, строки замечаний %v", response.Checked, remarkRows(response.Remarks))
		}
		if response.AI.Error != "first: Не удалось получить ответ ИИ" || !slices.Equal(response.AI.Used, []string{"first"}) {
			t.Errorf("ai %+v", response.AI)
		}
	})

	t.Run("неразбираемый ответ пачки", func(t *testing.T) {
		model := &fakeModel{name: "first", configured: true, check: func(items []checkItem) (string, error) {
			if items[0].Name == "товар 0" {
				return "не знаю", nil
			}
			return answerEach("")(items)
		}}
		response, _ := fakeService(&memoryRepository{}, model, &fakeModel{name: "second"}).Check(ctx, namedRows(45), nil, 0, "", "")
		if response.Checked != 25 || response.AI.Error != "first: ИИ-провайдер вернул ответ, который не прошёл проверку" {
			t.Errorf("проверено %d, ai %+v", response.Checked, response.AI)
		}
	})

	t.Run("все пачки упали", func(t *testing.T) {
		model := &fakeModel{name: "first", configured: true, check: func([]checkItem) (string, error) { return "", context.DeadlineExceeded }}
		response, err := fakeService(&memoryRepository{}, model, &fakeModel{name: "second"}).Check(ctx, namedRows(3), nil, 0, "", "")
		if err != nil {
			t.Fatal(err)
		}
		if response.Checked != 0 || response.Remarks == nil || len(response.Remarks) != 0 || response.AI.Used == nil ||
			len(response.AI.Used) != 0 || response.AI.Error != "first: тайм-аут" {
			t.Errorf("ответ %+v", response)
		}
	})

	t.Run("больше 600 сочетаний", func(t *testing.T) {
		model := &fakeModel{name: "first", configured: true}
		response, err := fakeService(&memoryRepository{}, model, &fakeModel{name: "second"}).Check(ctx, namedRows(605), nil, 0, "", "")
		if err != nil {
			t.Fatal(err)
		}
		asked := map[string]bool{}
		for _, batch := range model.batches {
			for _, item := range batch {
				asked[item.Name] = true
			}
		}
		if model.checkCalls != 30 || len(asked) != 600 || !asked["товар 599"] || asked["товар 600"] {
			t.Errorf("запросов %d, сочетаний спрошено %d", model.checkCalls, len(asked))
		}
		if response.Checked != 600 || response.AI.Error != "разных сочетаний 605 — проверены первые 600" {
			t.Errorf("проверено %d, ai %+v", response.Checked, response.AI)
		}
	})

	t.Run("строк больше MaxRows", func(t *testing.T) {
		model := &fakeModel{name: "first", configured: true}
		svc := fakeService(&memoryRepository{}, model, &fakeModel{name: "second"})
		rows := make([]Row, MaxRows+1)
		for i := range rows {
			rows[i] = shoeRow(i+2, nil)
		}
		_, err := svc.Check(ctx, rows, nil, 0, "", "")
		var validation *service.ValidationError
		if !errors.As(err, &validation) || validation.Field != "rows" || model.checkCalls != 0 {
			t.Errorf("%v, запросов %d", err, model.checkCalls)
		}
		// Ровно MaxRows — можно; одинаковые строки — одно сочетание, один запрос.
		response, err := svc.Check(ctx, rows[:MaxRows], nil, 0, "", "")
		if err != nil || model.checkCalls != 1 || response.Checked != 1 {
			t.Errorf("%d строк: %v, запросов %d", MaxRows, err, model.checkCalls)
		}
	})

	t.Run("пустая таблица", func(t *testing.T) {
		model := &fakeModel{name: "first", configured: true}
		response, err := fakeService(&memoryRepository{}, model, &fakeModel{name: "second"}).Check(ctx, nil, nil, 0, "", "")
		if err != nil {
			t.Fatal(err)
		}
		data, _ := json.Marshal(response)
		if model.checkCalls != 0 || string(data) != `{"remarks":[],"checked":0,"ai":{"used":[],"error":""},"stale":false}` {
			t.Errorf("запросов %d, ответ %s", model.checkCalls, data)
		}
	})

	t.Run("одинаковое замечание разных сочетаний — одно", func(t *testing.T) {
		model := &fakeModel{name: "first", configured: true, check: func(items []checkItem) (string, error) {
			var out []map[string]any
			for _, item := range items {
				out = append(out, map[string]any{"id": item.ID, "field": "usage", "text": "сезон", "suggestion": "Зимняя обувь"})
			}
			return remarksReply(out...), nil
		}}
		response, _ := fakeService(&memoryRepository{}, model, &fakeModel{name: "second"}).Check(ctx, namedRows(3), nil, 0, "", "")
		if remarkText(response.Remarks) != "[2 3 4]|usage|сезон|Зимняя обувь|false" {
			t.Errorf("замечания %s", remarkText(response.Remarks))
		}
	})
}
