package marking

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// nameRequest — запрос «Наименования по фото», как его видит модель: список сайта и товары с данными строки.
type nameRequest struct {
	Names []string `json:"names"`
	Items []struct {
		Photo  int    `json:"photo"`
		Kind   string `json:"kind"`
		Gender string `json:"gender"`
		Child  string `json:"child"`
		Usage  string `json:"usage"`
		Upper  string `json:"upper"`
		Source string `json:"source"`
	} `json:"items"`
}

func readNameRequest(t *testing.T, request photoAsk) nameRequest {
	t.Helper()
	var parsed nameRequest
	if err := json.Unmarshal([]byte(request.User), &parsed); err != nil {
		t.Fatalf("запрос наименований: %v %s", err, request.User)
	}
	return parsed
}

// nameModel — настроенная модель фото по умолчанию (Sonnet); ответ на товар — answers["<source>/<gender>"]:
// «наименование|sure»; нет ключа — без ответа на этот товар.
func nameModel(answers map[string]string) *fakeModel {
	model := kindModel(defaultPhotoKindModel, nil)
	model.photo = func(request photoAsk) (string, error) {
		var parsed nameRequest
		if err := json.Unmarshal([]byte(request.User), &parsed); err != nil {
			return "", err
		}
		items := []map[string]any{}
		for _, item := range parsed.Items {
			parts := strings.Split(answers[item.Source+"/"+item.Gender], "|")
			if len(parts) != 2 {
				continue
			}
			items = append(items, map[string]any{"photo": item.Photo, "name": parts[0], "sure": parts[1] == "true"})
		}
		data, _ := json.Marshal(map[string]any{"items": items})
		return string(data), nil
	}
	return model
}

// nameRow — строка заказа (shoeRow) с текстом вида поставщика kindSource и пустым «Наименованием»; set заменяет ячейки.
func nameRow(sourceRow int, kindSource string, set map[string]Cell) Row {
	row := shoeRow(sourceRow, map[string]Cell{"kind": {Source: kindSource, Value: "Кроссовки", Status: StatusFixed}, "name": {Status: StatusOK}})
	for key, cell := range set {
		row.Cells[key] = cell
	}
	return row
}

// nameCells — ячейки «Наименования» ответа по строке файла.
func nameCells(view *FileView) map[int]Cell {
	out := map[int]Cell{}
	for _, row := range view.Rows {
		out[row.SourceRow] = row.Cells["name"]
	}
	return out
}

// «Наименование» по фото: в запрос идут строки с фото и пустым наименованием; одинаковое фото с одинаковыми данными
// строки — один товар, ответ во все его строки, с разными данными — разные товары. Ответ приводится к списку
// (регистр), не из списка — ячейка пустая; неуверенный — с заметкой. Правка человека, прошлый ответ ИИ и строка без фото
// не трогаются; значение ячейки-вопроса в данные строки не идёт; строка старого файла без ячейки наименования — тоже
// кандидат. Повторный запуск спрашивает только то, что осталось пустым, и ничего не сохраняет.
func TestPhotoNames(t *testing.T) {
	pic := func(height int) []byte { return tinyPNG(t, red, 3, height) }
	book := kindPhotos(t, map[int][]byte{2: pic(2), 3: pic(2), 4: pic(2), 5: pic(5), 6: pic(6), 8: pic(8), 9: pic(9), 10: pic(10),
		11: pic(11)})
	human := Cell{Value: "Сапоги", Status: StatusFixed, By: ByHuman}
	earlier := Cell{Value: "Туфли", Status: StatusAI, By: "deepseek · фото"}
	kindAsk := Cell{Source: "Обувь Ж", Value: "Кеды", Status: StatusAsk, Options: []string{"Кеды", "Кроссовки"}, Note: "ИИ не уверен"}
	old := nameRow(11, "Обувь З", nil)
	delete(old.Cells, "name") // файл, сохранённый до появления «Наименования»
	rows := []Row{
		nameRow(2, "Обувь А", nil),
		nameRow(3, "Обувь А", nil), // фото и данные как у строки 2
		nameRow(4, "Обувь А", map[string]Cell{"gender": {Source: "М", Value: "Мужской", Status: StatusFixed}}), // фото как у 2, пол другой
		nameRow(5, "Обувь Б", map[string]Cell{"name": human}),
		nameRow(6, "Обувь В", map[string]Cell{"name": earlier}),
		nameRow(7, "Обувь Г", nil), // без фото
		nameRow(8, "Обувь Д", nil),
		nameRow(9, "Обувь Е", nil),
		nameRow(10, "Обувь Ж", map[string]Cell{"kind": kindAsk}),
		old,
	}
	model := nameModel(map[string]string{
		"Обувь А/Женский": "ботинки|true", "Обувь А/Мужской": "Полуботинки|true", "Обувь Б/Женский": "Ботинки|true",
		"Обувь В/Женский": "Ботинки|true", "Обувь Д/Женский": "Скороходы|true", "Обувь Е/Женский": "кроссовки|false",
		"Обувь Ж/Женский": "Полуботинки (Кеды)|true", "Обувь З/Женский": "полусапоги (угги)|true"}) // в списке — без пробела
	svc, files := kindService(t, rows, book, model, &fakeModel{name: "second"})

	by := defaultPhotoKindModel + " · фото"
	want := map[int]Cell{
		2:  {Value: "Ботинки", Status: StatusAI, By: by},
		3:  {Value: "Ботинки", Status: StatusAI, By: by},
		4:  {Value: "Полуботинки", Status: StatusAI, By: by},
		5:  human,
		6:  earlier,
		7:  {Status: StatusOK},
		8:  {Status: StatusOK},
		9:  {Value: "Кроссовки", Status: StatusAI, By: by, Note: "ИИ не уверен — проверьте"},
		10: {Value: "Полуботинки(Кеды)", Status: StatusAI, By: by},
		11: {Value: "Полусапоги(Угги)", Status: StatusAI, By: by},
	}
	for run := range 2 {
		view, err := svc.PhotoNames(context.Background(), 1)
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(view.AI.Used, []string{defaultPhotoKindModel}) || view.AI.Error != "" {
			t.Errorf("запуск %d: ai %+v", run+1, view.AI)
		}
		got := nameCells(view)
		for sourceRow, w := range want {
			if !reflect.DeepEqual(got[sourceRow], w) {
				t.Errorf("запуск %d, строка %d: %+v, ожидалось %+v", run+1, sourceRow, got[sourceRow], w)
			}
		}
		for _, row := range view.Rows {
			if row.SourceRow == 10 && !reflect.DeepEqual(row.Cells["kind"], kindAsk) {
				t.Errorf("вопрос в виде обуви тронут: %+v", row.Cells["kind"])
			}
		}
	}
	if files.saves != 1 {
		t.Errorf("сохранений %d, ожидалось 1 (второй раз менять нечего)", files.saves)
	}

	// Первый запуск — один запрос на 6 товаров (строки 2+3, 4, 8, 9, 10, 11 по порядку); второй — только строка 8.
	if len(model.photoCalls) != 2 {
		t.Fatalf("запросов %d, ожидалось 2", len(model.photoCalls))
	}
	first := model.photoCalls[0]
	request := readNameRequest(t, first)
	var keys []string
	for _, item := range request.Items {
		keys = append(keys, strconv.Itoa(item.Photo)+" "+item.Source+"/"+item.Gender)
	}
	wantKeys := []string{"1 Обувь А/Женский", "2 Обувь А/Мужской", "3 Обувь Д/Женский", "4 Обувь Е/Женский", "5 Обувь Ж/Женский",
		"6 Обувь З/Женский"}
	if !slices.Equal(keys, wantKeys) || len(first.Images) != len(wantKeys) {
		t.Fatalf("запрос 1: %v, фото %d", keys, len(first.Images))
	}
	if first.Images[0] != first.Images[1] || first.Images[0] == first.Images[2] {
		t.Error("строки 2 и 4 — одно фото с разными данными: ожидались одинаковые картинки в двух товарах")
	}
	if !slices.Equal(request.Names, Options("name")) || len(request.Names) != 27 {
		t.Errorf("names в запросе: %d значений", len(request.Names))
	}
	item := request.Items[0]
	if item.Kind != "Кроссовки" || item.Gender != "Женский" || item.Child != "Нет" || item.Usage != "Летняя обувь" || item.Upper != "Текстиль" ||
		item.Source != "Обувь А" {
		t.Errorf("данные строки 2 в запросе: %+v", item)
	}
	if ask := request.Items[4]; ask.Kind != "" || ask.Source != "Обувь Ж" || ask.Gender != "Женский" {
		t.Errorf("строка 10: значение вопроса попало в данные: %+v", ask)
	}
	second := readNameRequest(t, model.photoCalls[1])
	if len(second.Items) != 1 || second.Items[0].Source != "Обувь Д" || len(model.photoCalls[1].Images) != 1 {
		t.Errorf("запрос 2: %+v", second.Items)
	}
}

// Ответ модели сверяется со списком и без пробелов: список написан то «Полуботинки (Лоферы)», то «Полуботинки(Кеды)».
// Не из списка — по-прежнему пусто.
func TestPhotoNameOption(t *testing.T) {
	for text, want := range map[string]string{
		"Полуботинки (Кеды)":  "Полуботинки(Кеды)",
		"полусапоги (угги)":   "Полусапоги(Угги)",
		"Туфли(Балетки)":      "Туфли (Балетки)",
		"полуботинки(лоферы)": "Полуботинки (Лоферы)",
		"ботинки":             "Ботинки",
		"Скороходы":           "",
		"":                    "",
	} {
		if got := photoNameOption(text); got != want {
			t.Errorf("%q: %q, ожидалось %q", text, got, want)
		}
	}
}

// Наименования, поставленные, пока модель смотрела фото, остаются: ответы ложатся на перечитанную таблицу только в
// пустые ячейки. Лист сменили за это время — ConflictError, ничего не записано.
func TestPhotoNamesKeepsEdits(t *testing.T) {
	rows := []Row{nameRow(2, "Обувь А", nil), nameRow(3, "Обувь Б", nil)}
	book := kindPhotos(t, map[int][]byte{2: tinyPNG(t, red, 3, 2), 3: tinyPNG(t, red, 3, 3)})
	answers := map[string]string{"Обувь А/Женский": "Ботинки|true", "Обувь Б/Женский": "Сапоги|true"}
	human := Cell{Value: "Туфли", Status: StatusFixed, By: ByHuman}
	brand := Cell{Source: "BONAVI", Value: "BONAVI 2", Status: StatusFixed, By: ByHuman}

	t.Run("правки человека", func(t *testing.T) {
		model := nameModel(answers)
		svc, files := kindService(t, rows, book, model, &fakeModel{name: "second"})
		reply := model.photo
		model.photo = func(request photoAsk) (string, error) {
			edited := []Row{nameRow(2, "Обувь А", map[string]Cell{"name": human}), nameRow(3, "Обувь Б", map[string]Cell{"brand": brand})}
			files.file.TableRows, _ = json.Marshal(edited)
			return reply(request)
		}
		view, err := svc.PhotoNames(context.Background(), 1)
		if err != nil {
			t.Fatal(err)
		}
		cells := map[int]map[string]Cell{}
		for _, row := range view.Rows {
			cells[row.SourceRow] = row.Cells
		}
		if got := cells[2]["name"]; !reflect.DeepEqual(got, human) {
			t.Errorf("строка 2: правка человека затёрта: %+v", got)
		}
		if got := cells[3]["name"]; got.Value != "Сапоги" || got.Status != StatusAI {
			t.Errorf("строка 3: наименование %+v", got)
		}
		if got := cells[3]["brand"]; !reflect.DeepEqual(got, brand) {
			t.Errorf("строка 3: марка %+v", got)
		}
		if files.saves != 1 {
			t.Errorf("сохранений %d", files.saves)
		}
	})

	t.Run("сменили лист", func(t *testing.T) {
		model := nameModel(answers)
		svc, files := kindService(t, rows, book, model, &fakeModel{name: "second"})
		reply := model.photo
		model.photo = func(request photoAsk) (string, error) {
			files.file.Sheet = "Второй"
			return reply(request)
		}
		_, err := svc.PhotoNames(context.Background(), 1)
		var conflict *ConflictError
		if !errors.As(err, &conflict) || files.saves != 0 {
			t.Errorf("ошибка %v, сохранений %d", err, files.saves)
		}
	})
}

// Все наименования уже стоят — модель не спрашивается, таблица не сохраняется, это не ошибка.
func TestPhotoNamesNothingToAsk(t *testing.T) {
	rows := []Row{nameRow(2, "Обувь А", map[string]Cell{"name": {Value: "Сапоги", Status: StatusFixed, By: ByHuman}})}
	model := nameModel(map[string]string{"Обувь А/Женский": "Ботинки|true"})
	svc, files := kindService(t, rows, kindPhotos(t, map[int][]byte{2: tinyPNG(t, red, 3, 2)}), model, &fakeModel{name: "second"})
	view, err := svc.PhotoNames(context.Background(), 1)
	if err != nil {
		t.Fatal(err)
	}
	if model.photoCount() != 0 || files.saves != 0 || len(view.AI.Used) != 0 || view.AI.Error != "" || view.Rows[0].Cells["name"].Value != "Сапоги" {
		t.Errorf("запросов %d, сохранений %d, ai %+v, ячейка %+v", model.photoCount(), files.saves, view.AI, view.Rows[0].Cells["name"])
	}
}

// sevenNameRows — 7 строк с разными фото (строки 2…8) и пустыми наименованиями; ответ каждой — «Ботинки».
func sevenNameRows(t *testing.T) ([]Row, []byte, map[string]string) {
	t.Helper()
	photos := map[int][]byte{}
	var rows []Row
	answers := map[string]string{}
	for i := range 7 {
		source := "Обувь " + strconv.Itoa(i)
		photos[i+2], answers[source+"/Женский"] = tinyPNG(t, blue, 3, i+2), "Ботинки|true"
		rows = append(rows, nameRow(i+2, source, nil))
	}
	return rows, kindPhotos(t, photos), answers
}

// 7 разных фото — два запроса: 6 и 1 (photoKindBatch); ответ — во все строки.
func TestPhotoNamesBatches(t *testing.T) {
	rows, book, answers := sevenNameRows(t)
	model := nameModel(answers)
	svc, _ := kindService(t, rows, book, model, &fakeModel{name: "second"})
	view, err := svc.PhotoNames(context.Background(), 1)
	if err != nil {
		t.Fatal(err)
	}
	var sizes []int
	for _, request := range model.photoCalls {
		sizes = append(sizes, len(request.Images))
	}
	slices.Sort(sizes)
	if !slices.Equal(sizes, []int{1, 6}) {
		t.Errorf("фото в запросах %v, ожидалось [1 6]", sizes)
	}
	for sourceRow, cell := range nameCells(view) {
		if cell.Value != "Ботинки" || cell.Status != StatusAI {
			t.Errorf("строка %d: %+v", sourceRow, cell)
		}
	}
}

// Одна пачка упала, другая ответила: ответ сохранён, сбой — в ai.error, ячейки упавшей пачки пустые. Упали все —
// таблица как была, не ошибка.
func TestPhotoNamesFailure(t *testing.T) {
	t.Run("одна пачка", func(t *testing.T) {
		rows, book, answers := sevenNameRows(t)
		model := nameModel(answers)
		reply := model.photo
		model.photo = func(request photoAsk) (string, error) {
			if len(request.Images) == 1 { // вторая пачка — строка 8
				return photoFail(request)
			}
			return reply(request)
		}
		svc, files := kindService(t, rows, book, model, &fakeModel{name: "second"})
		view, err := svc.PhotoNames(context.Background(), 1)
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(view.AI.Used, []string{defaultPhotoKindModel}) || !strings.HasPrefix(view.AI.Error, defaultPhotoKindModel+" (фото): ") || files.saves != 1 {
			t.Errorf("ai %+v, сохранений %d", view.AI, files.saves)
		}
		for sourceRow, cell := range nameCells(view) {
			want := "Ботинки"
			if sourceRow == 8 {
				want = ""
			}
			if cell.Value != want {
				t.Errorf("строка %d: %+v", sourceRow, cell)
			}
		}
	})

	t.Run("все пачки", func(t *testing.T) {
		model := nameModel(nil)
		model.photo = photoFail
		svc, files := kindService(t, []Row{nameRow(2, "Обувь А", nil)}, kindPhotos(t, map[int][]byte{2: tinyPNG(t, red, 3, 2)}), model,
			&fakeModel{name: "second"})
		view, err := svc.PhotoNames(context.Background(), 1)
		if err != nil {
			t.Fatal(err)
		}
		if len(view.AI.Used) != 0 || !strings.HasPrefix(view.AI.Error, defaultPhotoKindModel+" (фото): ") || files.saves != 0 {
			t.Errorf("ai %+v, сохранений %d", view.AI, files.saves)
		}
		if got := view.Rows[0].Cells["name"]; got.Value != "" {
			t.Errorf("ячейка %+v", got)
		}
	})
}

// Нет исходника, оценка по фото выключена, выбранная модель не настроена, в файле нет фото — ошибка проверки, модель
// не спрашивается, ничего не сохранено.
func TestPhotoNamesRefuses(t *testing.T) {
	rows := []Row{nameRow(2, "Обувь А", nil)}
	book := kindPhotos(t, map[int][]byte{2: tinyPNG(t, red, 3, 2)})
	answers := map[string]string{"Обувь А/Женский": "Ботинки|true"}
	for _, tc := range []struct {
		name     string
		book     []byte
		settings map[string]string
		field    string
		want     string
	}{
		{"нет исходника", nil, nil, "photos", "Исходный Excel не сохранён — фото не прочитать"},
		{"оценка выключена", book, map[string]string{photoEnabledSetting: "false"}, "model", "Оценка по фото выключена в «Обновлении данных»"},
		{"выбранной модели нет", book, map[string]string{photoModelSetting: "claude-opus-5-6"}, "model",
			"Модель «claude-opus-5-6» для фото не настроена на сервере"},
		{"нет фото", buildBook(t, colorBook), nil, "photos", "В файле нет фото"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			model := nameModel(answers)
			svc, files := kindService(t, rows, tc.book, model, &fakeModel{name: "second"})
			svc.repository = &memoryRepository{settings: tc.settings}
			_, err := svc.PhotoNames(context.Background(), 1)
			var validation *service.ValidationError
			if !errors.As(err, &validation) || validation.Field != tc.field || validation.Message != tc.want {
				t.Errorf("ошибка %v, ожидалось %s: %q", err, tc.field, tc.want)
			}
			if model.photoCount() != 0 || files.saves != 0 {
				t.Errorf("запросов %d, сохранений %d", model.photoCount(), files.saves)
			}
		})
	}
}

// Строка с кодами закрыта: наименование по фото в неё не ставится, в соседнюю строку той же группы — ставится.
func TestPhotoNamesSkipCodes(t *testing.T) {
	rows := []Row{{SourceRow: 2, Marks: 3, Cells: map[string]Cell{nameField: {Status: StatusAsk}}}, {SourceRow: 3, Cells: map[string]Cell{nameField: {Status: StatusAsk}}}}
	changed := applyPhotoNames(rows, []photoNameGroup{{sourceRows: []int{2, 3}}}, []*answer{{value: "Сапоги", sure: true}}, "модель · фото")
	if !changed || rows[0].Cells[nameField].Value != "" || rows[1].Cells[nameField].Value != "Сапоги" {
		t.Errorf("%+v %+v", rows[0].Cells[nameField], rows[1].Cells[nameField])
	}
}
