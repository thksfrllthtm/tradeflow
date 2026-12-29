package gloves

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

type fakeVision struct {
	mu    sync.Mutex
	reply string
	err   error
	users []string
	sent  [][]string // фото каждого запроса
}

func (v *fakeVision) AskJSONImages(_ context.Context, _, user string, images []string) (string, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.users, v.sent = append(v.users, user), append(v.sent, images)
	return v.reply, v.err
}

type fakeRepository struct {
	models []repository.GloveModel
	saved  []repository.GloveModel
}

func (r *fakeRepository) GloveModelsByKeys(_ context.Context, keys []string) ([]repository.GloveModel, error) {
	var out []repository.GloveModel
	for _, model := range r.models {
		for _, key := range keys {
			if model.ModelKey == key {
				out = append(out, model)
				break
			}
		}
	}
	return out, nil
}

func (r *fakeRepository) GloveModels(context.Context) ([]repository.GloveModel, error) {
	return r.models, nil
}

func (r *fakeRepository) UpsertGloveModels(_ context.Context, models []repository.GloveModel) error {
	r.saved = models
	return nil
}

func gloveModel(model string, name NameCode, brand string) repository.GloveModel {
	return repository.GloveModel{ModelKey: ModelKey(model), Model: model, Name: name.Name, Code: name.Code, Brand: brand}
}

// catalogGL60 — все модели партии GL-60.
func catalogGL60() []repository.GloveModel {
	rubber, leather, cotton, coated, pvc := SampleNames[0], SampleNames[1], SampleNames[3], SampleNames[8], SampleNames[9]
	return []repository.GloveModel{
		gloveModel("红玫瑰", rubber, ""), gloveModel("U4丁晴", coated, "СТАРАЯ"), gloveModel("小丁晴", coated, "INTERTOOL"),
		gloveModel("本白", cotton, ""), gloveModel("黑加丝花线", cotton, ""), gloveModel("888", cotton, "888"), gloveModel("东方", cotton, ""),
		gloveModel("花线", cotton, ""), gloveModel("尼龙", cotton, ""), gloveModel("花线好(68G)", cotton, ""), gloveModel("K点", coated, "Капкан"),
		gloveModel("安全口", pvc, ""), gloveModel("红胶全掌单层", leather, ""), gloveModel("宝蓝加托", leather, ""), gloveModel("白切内里BC红电焊", leather, ""),
	}
}

func parseGL60(t *testing.T, repo Repository, vision Vision) ParseResult {
	t.Helper()
	detail, wagon := readTestdata(t, "detail_gl60.xlsx"), readTestdata(t, "wagon_gl60.xls")
	result, err := NewService(repo, vision).Parse(t.Context(), detail, detail.Size(), wagon, wagon.Size(), "вагон.xls")
	if err != nil {
		t.Fatal(err)
	}
	return result
}

// Все модели известны: наименования, коды и марки из справочника, ИИ не спрашивается.
func TestParseKnownModels(t *testing.T) {
	vision := &fakeVision{reply: `{"index":1}`}
	result := parseGL60(t, &fakeRepository{models: catalogGL60()}, vision)
	if len(result.Rows) != 15 || result.Wagon == nil || len(result.Wagon.Lines) != 4 || result.Warnings == nil || len(result.Warnings) != 0 {
		t.Fatalf("строк %d, вагон %+v, предупреждения %#v", len(result.Rows), result.Wagon, result.Warnings)
	}
	brands := map[int]string{1: "HUALU", 5: "888"} // у «无品牌» пусто, даже если в справочнике марка есть
	for i, row := range result.Rows {
		if !row.Known || row.Name == "" || len(row.Code) != 10 || row.Brand != brands[i] || row.Suggestion != nil {
			t.Errorf("строка %d: %s, известна %v, код %q, марка %q, подсказка %v", i+1, row.Model, row.Known, row.Code, row.Brand, row.Suggestion)
		}
		if !strings.HasPrefix(row.GlovePhoto, "data:image/jpeg;base64,") {
			t.Errorf("строка %d: миниатюра %.30q", i+1, row.GlovePhoto)
		}
	}
	// 小丁晴: в файле «无品牌», марка справочника отдаётся отдельно.
	if row := result.Rows[2]; row.PackText != "无品牌" || row.Brand != "" || row.SavedBrand != "INTERTOOL" {
		t.Errorf("марка справочника: упаковка %q, марка %q, в справочнике %q", row.PackText, row.Brand, row.SavedBrand)
	}
	if result.Rows[1].PackPhoto != "" || result.Rows[4].PackPhoto == "" {
		t.Error("фото упаковки: ждали у строки 5 и не ждали у строки 2")
	}
	if len(vision.sent) != 0 {
		t.Errorf("запросов ИИ: %d", len(vision.sent))
	}
	if len(result.Names) != len(SampleNames) {
		t.Errorf("наименований %d, ждали %d", len(result.Names), len(SampleNames))
	}
}

// Новая модель: подсказка ИИ; наименование справочника, которого нет в образце, — в списке после образца; без ИИ
// подсказки нет; файла вагона может не быть.
func TestParseNewModel(t *testing.T) {
	own := NameCode{Name: "Перчатки особые", Code: "6116930000"}
	repo := &fakeRepository{models: append(catalogGL60()[1:], gloveModel("особая", own, ""))}
	vision := &fakeVision{reply: `{"index":12,"why":"видна резина"}`}
	result := parseGL60(t, repo, vision)
	if len(result.Names) != 12 || result.Names[11] != own {
		t.Fatalf("наименования: %+v", result.Names)
	}
	row := result.Rows[0]
	if row.Known || row.Name != "" || row.Code != "" || row.SavedBrand != "" || row.Suggestion == nil || *row.Suggestion != (Suggestion{own.Name, own.Code, "видна резина"}) {
		t.Errorf("новая модель: %+v %+v", row.Name, row.Suggestion)
	}
	if len(vision.sent) != 1 || len(vision.sent[0]) != 2 {
		t.Errorf("запросов %d", len(vision.sent))
	}

	detail := readTestdata(t, "detail_gl60.xlsx")
	result, err := NewService(repo, nil).Parse(t.Context(), detail, detail.Size(), nil, 0, "")
	if err != nil || result.Wagon != nil || result.Rows[0].Suggestion != nil || result.Rows[0].Known {
		t.Errorf("без ИИ и вагона: %v %+v", err, result.Wagon)
	}
}

type panicVision struct{}

func (panicVision) AskJSONImages(context.Context, string, string, []string) (string, error) {
	panic("сбой")
}

// panic при обработке строки не роняет сервер: строка остаётся без подсказки.
func TestParseWorkerPanic(t *testing.T) {
	result := parseGL60(t, &fakeRepository{}, panicVision{})
	if len(result.Rows) != 15 || result.Rows[0].Model != "红玫瑰" || result.Rows[0].Suggestion != nil {
		t.Errorf("строк %d, первая %q %+v", len(result.Rows), result.Rows[0].Model, result.Rows[0].Suggestion)
	}
}

func TestSuggest(t *testing.T) {
	photo := testPNG(t, 1000, 500)
	row := DetailRow{Model: "大丁晴", PackText: "HUALU", GlovePhoto: photo}
	catalog := catalogGL60()
	want := &Suggestion{Name: SampleNames[8].Name, Code: SampleNames[8].Code, Why: "чёрное покрытие"}
	for _, tc := range []struct {
		name, reply string
		err         error
		want        *Suggestion
	}{
		{"верный ответ", `{"index": 9, "why": " чёрное покрытие "}`, nil, want},
		{"в ограждении", "Вот ответ:\n```json\n{\"index\": 9, \"why\": \"чёрное покрытие\"}\n```", nil, want},
		{"не уверена", `{"index": 0}`, nil, nil},
		{"номер вне списка", `{"index": 12}`, nil, nil},
		{"отрицательный номер", `{"index": -1}`, nil, nil},
		{"мусор", "не знаю }{", nil, nil},
		{"не тот тип", `{"index": "девять"}`, nil, nil},
		{"ошибка модели", `{"index": 9}`, errors.New("сбой"), nil},
	} {
		got := suggest(t.Context(), &fakeVision{reply: tc.reply, err: tc.err}, row, SampleNames, catalog)
		if (got == nil) != (tc.want == nil) || got != nil && *got != *tc.want {
			t.Errorf("%s: %+v", tc.name, got)
		}
	}

	vision := &fakeVision{reply: `{"index":9,"why":"` + strings.Repeat("ж", 300) + `"}`}
	if got := suggest(t.Context(), vision, row, SampleNames, catalog); got == nil || len([]rune(got.Why)) != 200 {
		t.Errorf("длинное пояснение: %+v", got)
	}
	if len(vision.sent) != 1 || len(vision.sent[0]) != 1 || !strings.HasPrefix(vision.sent[0][0], "data:image/jpeg;base64,") {
		t.Fatalf("фото в запросах: %d", len(vision.sent))
	}
	request := vision.users[0]
	for _, part := range []string{"Модель: 大丁晴\n", "Текст упаковки: HUALU\n", "\n9. " + SampleNames[8].Name + " — 6116102000\n", "\n11. ", "U4丁晴 → 9\n"} {
		if !strings.Contains(request, part) {
			t.Errorf("в запросе нет %q:\n%s", part, request)
		}
	}
	// Модели с общими иероглифами — первыми; примеров не больше 12.
	if examples := closestModels(row.Model, catalog); len(examples) != 12 || examples[0].Model != "U4丁晴" || examples[1].Model != "小丁晴" {
		t.Errorf("примеры: %+v", examples)
	}
	vision = &fakeVision{reply: `{"index":9}`}
	if got := suggest(t.Context(), vision, DetailRow{Model: "x"}, SampleNames, catalog); got != nil || len(vision.sent) != 0 {
		t.Errorf("без фото: %+v, запросов %d", got, len(vision.sent))
	}
}

func TestSaveModels(t *testing.T) {
	good := ModelInput{Model: " K点 ", Name: "Перчатки  рабочие", Code: "6116102000", Brand: " HUALU "}
	repo := &fakeRepository{}
	last := good
	last.Model, last.Brand = "k 点", ""
	if err := NewService(repo, nil).SaveModels(t.Context(), 7, []ModelInput{good, {Model: "本白", Name: "Имя", Code: "6116990000"}, last}); err != nil {
		t.Fatal(err)
	}
	if len(repo.saved) != 2 {
		t.Fatalf("записано: %+v", repo.saved)
	}
	if row := repo.saved[0]; row.ModelKey != "k点" || row.Model != "k 点" || row.Name != "Перчатки  рабочие" || row.Brand != "" || row.UpdatedBy == nil || *row.UpdatedBy != 7 {
		t.Errorf("повторная модель: %+v", row)
	}

	for name, edit := range map[string]func(*ModelInput){
		"пустая модель":        func(m *ModelInput) { m.Model = " " },
		"длинная модель":       func(m *ModelInput) { m.Model = strings.Repeat("点", 201) },
		"пустое наименование":  func(m *ModelInput) { m.Name = " " },
		"длинное наименование": func(m *ModelInput) { m.Name = strings.Repeat("ж", 301) },
		"девять цифр":          func(m *ModelInput) { m.Code = "611610200" },
		"буква в коде":         func(m *ModelInput) { m.Code = "611610200x" },
		"длинная марка":        func(m *ModelInput) { m.Brand = strings.Repeat("ж", 101) },
	} {
		repo, bad := &fakeRepository{}, good
		edit(&bad)
		var validation *service.ValidationError
		if err := NewService(repo, nil).SaveModels(t.Context(), 7, []ModelInput{good, bad}); !errors.As(err, &validation) || repo.saved != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	var validation *service.ValidationError
	if err := NewService(repo, nil).SaveModels(t.Context(), 7, make([]ModelInput, 501)); !errors.As(err, &validation) || !strings.Contains(err.Error(), "500") {
		t.Errorf("501 модель: %v", err)
	}
}
