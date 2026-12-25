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
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
)

// kindFiles — один файл маркировок в памяти (остальные методы FileRepository тесту не нужны).
type kindFiles struct {
	FileRepository
	file  repository.MarkingFile
	saves int
}

func (r *kindFiles) MarkingFile(_ context.Context, id int64) (repository.MarkingFile, error) {
	if id != r.file.ID {
		return repository.MarkingFile{}, repository.ErrNotFound
	}
	return r.file, nil
}

// MarkingCodePaths — коды файла в передачи не уходили.
func (r *kindFiles) MarkingCodePaths(context.Context, int64, int64) (map[int]repository.MarkingRowCodePath, error) {
	return map[int]repository.MarkingRowCodePath{}, nil
}

func (r *kindFiles) MarkingFileCheckState(ctx context.Context, id int64) (repository.MarkingFile, error) {
	return r.MarkingFile(ctx, id)
}

// SaveMarkingTable — как условный UPDATE репозитория: только на том же листе.
func (r *kindFiles) SaveMarkingTable(_ context.Context, in *repository.MarkingFile, _, _ bool) error {
	if in.Sheet != r.file.Sheet {
		return repository.ErrMarkingSheetChanged
	}
	r.file.TableRows, r.file.RowCount, r.file.ReadyCount, r.file.AskCount = in.TableRows, in.RowCount, in.ReadyCount, in.AskCount
	r.saves++
	return nil
}

// kindPhotos — xlsx на Sheet1: строки заказа 2…max(photos) и фото строк (номер строки → PNG) в колонке K.
func kindPhotos(t *testing.T, photos map[int][]byte) []byte {
	t.Helper()
	rows := [][]any{colorBook[0]}
	pictures := map[string][]byte{}
	for row, photo := range photos {
		pictures["K"+strconv.Itoa(row)] = photo
		for len(rows) < row {
			rows = append(rows, colorBook[1])
		}
	}
	return photoBook(t, rows, pictures)
}

// kindService — сервис с файлом 1 из строк rows и исходником book (nil — исходник не сохранён); слоты first, second.
func kindService(t *testing.T, rows []Row, book []byte, first, second *fakeModel) (*Service, *kindFiles) {
	t.Helper()
	store := photostore.NewMemory()
	key := ""
	if book != nil {
		var err error
		if key, err = store.PutMarkingSource(context.Background(), 1, "заказ.xlsx", bytes.NewReader(book), int64(len(book))); err != nil {
			t.Fatal(err)
		}
	}
	table, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	files := &kindFiles{file: repository.MarkingFile{ID: 1, Name: "заказ.xlsx", Sheet: "Sheet1", Sheets: repository.JSON(`["Sheet1"]`),
		TableRows: table, Remarks: repository.JSON("[]"), CheckAI: repository.JSON("{}"), SourceKey: key}}
	return NewService(&memoryRepository{}, files, store, slotSource(first, second, nil)), files
}

// sonnet — настроенный Claude Sonnet с зрением (модель оценки по фото по умолчанию).
func sonnet(kinds map[string]string) *fakeModel { return kindModel(defaultPhotoKindModel, kinds) }

// kindModel — настроенная модель name с зрением, в выборе слота только она; ответ по фото — по тексту вида
// answers[source.kind]: «вид|sure» или «вид|sure|цвет|sure»; остальное — без ответа.
func kindModel(name string, answers map[string]string) *fakeModel {
	return &fakeModel{name: name, configured: true, vision: true, models: []string{name}, photo: func(request photoAsk) (string, error) {
		items := []map[string]any{}
		for _, item := range request.Items {
			parts := strings.Split(answers[item.Source["kind"]], "|")
			if len(parts) < 2 {
				continue
			}
			it := map[string]any{"photo": item.Photo, "kind": parts[0], "kindSure": parts[1] == "true"}
			if len(parts) == 4 {
				it["color"], it["colorSure"] = parts[2], parts[3] == "true"
			}
			items = append(items, it)
		}
		data, _ := json.Marshal(map[string]any{"items": items})
		return string(data), nil
	}}
}

func kindAskCell(source string) Cell {
	return askCell(source, "ИИ не уверен", "Кеды", "Кроссовки")
}

// kindRow — строка заказа с ячейкой вида kind; цвет — правка человека, по фото не оценивается.
func kindRow(sourceRow int, kind Cell) Row {
	return shoeRow(sourceRow, map[string]Cell{"kind": kind, "color": {Source: "Черный", Value: "Черный", Status: StatusFixed, By: ByHuman}})
}

// Вид обуви по фото: вопрос и пустое значение получают уверенный ответ из списка, решённая ячейка с другим значением
// заменяется (прежнее — в was, заметка убрана); не из списка, не уверена, правка человека и прошлый
// ответ по фото — как были, последние два в запрос не идут. Картинки с вопросами — первыми. Одинаковое фото — одна
// картинка в запросе, ответ во все её строки. Sonnet ищется и во втором слоте. Повторная оценка не шлёт ответы по
// фото и заменённую ячейку не трогает.
func TestPhotoKinds(t *testing.T) {
	pic := func(height int) []byte { return tinyPNG(t, red, 3, height) }
	book := kindPhotos(t, map[int][]byte{2: pic(2), 3: pic(3), 4: pic(4), 5: pic(5), 6: pic(6), 7: pic(2), 10: pic(10),
		11: pic(11), 12: pic(12)})
	unsure := Cell{Source: "Обувь К", Value: "Кроссовки", Status: StatusOK}
	human := Cell{Source: "Обувь Е", Value: "Туфли", Status: StatusFixed, By: ByHuman}
	earlier := Cell{Source: "Обувь И", Value: "Кеды", Status: StatusAI, By: "deepseek · фото"}
	rows := []Row{
		kindRow(2, kindAskCell("Обувь А")),
		kindRow(3, kindAskCell("Обувь Б")),
		kindRow(4, Cell{Source: "Обувь В", Value: "Кроссовки", Status: StatusOK, Note: "по фото: Сапоги ковбойские"}),
		kindRow(5, human),
		kindRow(6, kindAskCell("Обувь Г")),
		kindRow(7, kindAskCell("Обувь Д")), // фото как у строки 2
		kindRow(9, kindAskCell("Обувь З")), // без фото
		kindRow(10, earlier),
		kindRow(11, unsure),
		kindRow(12, Cell{Source: "Обувь Л", Status: StatusOK}),
	}
	model := sonnet(map[string]string{"Обувь А": "кеды|true", "Обувь Б": "Скороходы|true", "Обувь В": "Сапоги|true",
		"Обувь Г": "Кеды|false", "Обувь Е": "Кеды|true", "Обувь И": "Сапоги|true",
		"Обувь К": "Сапоги|false", "Обувь Л": "Кеды|true"})
	svc, files := kindService(t, rows, book, &fakeModel{name: "deepseek", configured: true}, model)

	for range 2 {
		view, err := svc.PhotoKinds(context.Background(), 1)
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(view.AI.Used, []string{defaultPhotoKindModel}) || view.AI.Error != "" {
			t.Errorf("ai %+v", view.AI)
		}
		by := defaultPhotoKindModel + " · фото"
		want := map[int]Cell{
			2:  {Source: "Обувь А", Value: "Кеды", Status: StatusAI, By: by},
			3:  kindAskCell("Обувь Б"),
			4:  {Source: "Обувь В", Value: "Сапоги", Status: StatusAI, By: by, Was: "Кроссовки"},
			5:  human,
			6:  kindAskCell("Обувь Г"),
			7:  {Source: "Обувь Д", Value: "Кеды", Status: StatusAI, By: by},
			9:  kindAskCell("Обувь З"),
			10: earlier,
			11: unsure,
			12: {Source: "Обувь Л", Value: "Кеды", Status: StatusAI, By: by},
		}
		for _, row := range view.Rows {
			got, w := row.Cells["kind"], want[row.SourceRow]
			if got.Source != w.Source || got.Value != w.Value || got.Status != w.Status || got.By != w.By || got.Note != w.Note ||
				got.Was != w.Was || !slices.Equal(got.Options, w.Options) {
				t.Errorf("строка %d: %+v, ожидалось %+v", row.SourceRow, got, w)
			}
		}
	}
	if files.saves != 1 {
		t.Errorf("сохранений %d, ожидалось 1 (второй раз менять нечего)", files.saves)
	}
	if files.file.AskCount == 0 {
		t.Error("счётчики не пересчитаны")
	}

	// Первый запуск: вопросы (А с Д, Б, Г) раньше решённых В, К, Л. Второй: А, Д, В и Л уже по фото — не идут.
	wantCalls := [][]string{{"1 Обувь А", "2 Обувь Б", "3 Обувь Г", "4 Обувь В", "5 Обувь К", "6 Обувь Л"},
		{"1 Обувь Б", "2 Обувь Г", "3 Обувь К"}}
	if len(model.photoCalls) != len(wantCalls) {
		t.Fatalf("запросов %d, ожидалось %d", len(model.photoCalls), len(wantCalls))
	}
	for n, request := range model.photoCalls {
		var sources []string
		for _, item := range request.Items {
			sources = append(sources, strconv.Itoa(item.Photo)+" "+item.Source["kind"])
		}
		if !slices.Equal(sources, wantCalls[n]) || len(request.Images) != len(wantCalls[n]) {
			t.Errorf("запрос %d: %v, фото %d", n+1, sources, len(request.Images))
		}
	}
}

// Цвет по фото — тем же запросом и по тем же правилам, что вид, каждое поле отдельно: уверенный цвет заменяет цвет из
// файла (was — прежний), неуверенный не трогает при уверенном виде и наоборот; вопрос получает ответ без was. Строка
// с прошлой оценкой вида по фото идёт в запрос ради цвета, но вид не меняется; правки человека в цвете и виде не
// трогаются; строка без ячеек-кандидатов в запрос не идёт. В запросе — списки сайта обоих полей и тексты поставщика.
func TestPhotoKindsColor(t *testing.T) {
	pic := func(height int) []byte { return tinyPNG(t, red, 3, height) }
	book := kindPhotos(t, map[int][]byte{2: pic(2), 3: pic(3), 4: pic(4), 5: pic(5), 6: pic(6), 7: pic(7), 8: pic(8)})
	black := okCell("black", "Черный")
	earlier := Cell{Source: "Обувь Г", Value: "Кеды", Status: StatusAI, By: "deepseek · фото"}
	humanColor := Cell{Source: "black", Value: "Черный", Status: StatusFixed, By: ByHuman}
	humanKind := Cell{Source: "Обувь Е", Value: "Туфли", Status: StatusFixed, By: ByHuman}
	colorAsk := askCell("пёстрый", "ИИ не уверен", "Разноцветный", "Черный")
	rows := []Row{
		shoeRow(2, map[string]Cell{"kind": kindAskCell("Обувь А"), "color": black}),
		shoeRow(3, map[string]Cell{"kind": {Source: "Обувь Б", Value: "Кроссовки", Status: StatusOK}, "color": black}),
		shoeRow(4, map[string]Cell{"kind": {Source: "Обувь В", Value: "Кроссовки", Status: StatusOK}, "color": black}),
		shoeRow(5, map[string]Cell{"kind": earlier, "color": black}),
		shoeRow(6, map[string]Cell{"kind": kindAskCell("Обувь Д"), "color": humanColor}),
		shoeRow(7, map[string]Cell{"kind": humanKind, "color": colorAsk}),
		shoeRow(8, map[string]Cell{"kind": {Source: "Обувь Ж", Value: "Туфли", Status: StatusFixed, By: ByHuman}, "color": humanColor}),
	}
	model := sonnet(map[string]string{"Обувь А": "Кеды|true|белый|true", "Обувь Б": "Сапоги|true|Белый|false",
		"Обувь В": "Сапоги|false|Белый|true", "Обувь Г": "Сапоги|true|Белый|true", "Обувь Д": "Кеды|true|Белый|true",
		"Обувь Е": "Кеды|true|разноцветный|true", "Обувь Ж": "Кеды|true|Белый|true"})
	svc, files := kindService(t, rows, book, &fakeModel{name: "deepseek", configured: true}, model)
	view, err := svc.PhotoKinds(context.Background(), 1)
	if err != nil {
		t.Fatal(err)
	}
	by := defaultPhotoKindModel + " · фото"
	white := Cell{Source: "black", Value: "Белый", Status: StatusAI, By: by, Was: "Черный"}
	want := map[int]map[string]Cell{
		2: {"kind": {Source: "Обувь А", Value: "Кеды", Status: StatusAI, By: by}, "color": white},
		3: {"kind": {Source: "Обувь Б", Value: "Сапоги", Status: StatusAI, By: by, Was: "Кроссовки"}, "color": black},
		4: {"kind": {Source: "Обувь В", Value: "Кроссовки", Status: StatusOK}, "color": white},
		5: {"kind": earlier, "color": white},
		6: {"kind": {Source: "Обувь Д", Value: "Кеды", Status: StatusAI, By: by}, "color": humanColor},
		7: {"kind": humanKind, "color": {Source: "пёстрый", Value: "Разноцветный", Status: StatusAI, By: by}},
		8: {"kind": {Source: "Обувь Ж", Value: "Туфли", Status: StatusFixed, By: ByHuman}, "color": humanColor},
	}
	for _, row := range view.Rows {
		for _, field := range []string{"kind", "color"} {
			if got, w := row.Cells[field], want[row.SourceRow][field]; !reflect.DeepEqual(got, w) {
				t.Errorf("строка %d, %s: %+v, ожидалось %+v", row.SourceRow, field, got, w)
			}
		}
	}
	if files.saves != 1 {
		t.Errorf("сохранений %d", files.saves)
	}

	// Один запрос: вопросы (А, Д, Е — вопрос в цвете) раньше решённых; строка 8 — без кандидатов, не идёт.
	if len(model.photoCalls) != 1 {
		t.Fatalf("запросов %d, ожидалось 1", len(model.photoCalls))
	}
	request := model.photoCalls[0]
	var sources []string
	for _, item := range request.Items {
		sources = append(sources, strconv.Itoa(item.Photo)+" "+item.Source["kind"]+" / "+item.Source["color"])
	}
	wantSources := []string{"1 Обувь А / black", "2 Обувь Д / black", "3 Обувь Е / пёстрый", "4 Обувь Б / black", "5 Обувь В / black",
		"6 Обувь Г / black"}
	if !slices.Equal(sources, wantSources) || len(request.Images) != len(wantSources) {
		t.Errorf("запрос: %v, фото %d", sources, len(request.Images))
	}
	if len(request.Lists) != 2 || !slices.Equal(request.Lists["kind"], Options("kind")) || !slices.Equal(request.Lists["color"], Options("color")) {
		t.Errorf("списки в запросе: %d полей", len(request.Lists))
	}
	// Промпт называет «Разноцветный» для многоцветной обуви — значение должно быть в списке цветов.
	if !slices.Contains(Options("color"), "Разноцветный") || !strings.Contains(photoKindSystem, `"Разноцветный"`) {
		t.Error("«Разноцветный» нет в списке цветов или в промпте")
	}
}

// Правки, сделанные пока модель смотрела фото, остаются: ответы ложатся на перечитанную таблицу, правка человека
// в ячейке вида не затирается. Лист сменили за это время — ConflictError, ничего не записано.
func TestPhotoKindsKeepsEdits(t *testing.T) {
	rows := []Row{shoeRow(2, map[string]Cell{"kind": kindAskCell("Обувь А")}), shoeRow(3, map[string]Cell{"kind": kindAskCell("Обувь Б")})}
	book := kindPhotos(t, map[int][]byte{2: tinyPNG(t, red, 3, 2), 3: tinyPNG(t, red, 3, 3)})
	human := Cell{Source: "Обувь А", Value: "Туфли", Status: StatusFixed, By: ByHuman}
	brand := Cell{Source: "BONAVI", Value: "BONAVI 2", Status: StatusFixed, By: ByHuman}

	t.Run("правки человека", func(t *testing.T) {
		model := sonnet(map[string]string{"Обувь А": "Кеды|true", "Обувь Б": "Кеды|true"})
		svc, files := kindService(t, rows, book, model, &fakeModel{name: "second"})
		reply := model.photo
		model.photo = func(request photoAsk) (string, error) {
			edited := []Row{shoeRow(2, map[string]Cell{"kind": human}), shoeRow(3, map[string]Cell{"kind": kindAskCell("Обувь Б"), "brand": brand})}
			files.file.TableRows, _ = json.Marshal(edited)
			return reply(request)
		}
		view, err := svc.PhotoKinds(context.Background(), 1)
		if err != nil {
			t.Fatal(err)
		}
		cells := map[int]map[string]Cell{}
		for _, row := range view.Rows {
			cells[row.SourceRow] = row.Cells
		}
		if got := cells[2]["kind"]; !reflect.DeepEqual(got, human) {
			t.Errorf("строка 2: правка человека затёрта: %+v", got)
		}
		if got := cells[3]["kind"]; got.Value != "Кеды" || got.Status != StatusAI {
			t.Errorf("строка 3: вид %+v", got)
		}
		if got := cells[3]["brand"]; !reflect.DeepEqual(got, brand) {
			t.Errorf("строка 3: марка %+v", got)
		}
		if files.saves != 1 {
			t.Errorf("сохранений %d", files.saves)
		}
	})

	t.Run("сменили лист", func(t *testing.T) {
		model := sonnet(map[string]string{"Обувь А": "Кеды|true", "Обувь Б": "Кеды|true"})
		svc, files := kindService(t, rows, book, model, &fakeModel{name: "second"})
		reply := model.photo
		model.photo = func(request photoAsk) (string, error) {
			files.file.Sheet = "Второй"
			return reply(request)
		}
		_, err := svc.PhotoKinds(context.Background(), 1)
		var conflict *ConflictError
		if !errors.As(err, &conflict) || files.saves != 0 {
			t.Errorf("ошибка %v, сохранений %d", err, files.saves)
		}
	})
}

// Одна пачка упала, другая ответила: ответ сохранён, сбой — в ai.error.
func TestPhotoKindsPartialFailure(t *testing.T) {
	photos := map[int][]byte{}
	var rows []Row
	answers := map[string]string{}
	for i := range 7 {
		source := "Обувь " + strconv.Itoa(i)
		photos[i+2], answers[source] = tinyPNG(t, blue, 3, i+2), "Кеды|true"
		rows = append(rows, shoeRow(i+2, map[string]Cell{"kind": kindAskCell(source)}))
	}
	model := sonnet(answers)
	reply := model.photo
	model.photo = func(request photoAsk) (string, error) {
		if len(request.Images) == 1 { // вторая пачка — строка 8
			return photoFail(request)
		}
		return reply(request)
	}
	svc, files := kindService(t, rows, kindPhotos(t, photos), model, &fakeModel{name: "second"})
	view, err := svc.PhotoKinds(context.Background(), 1)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(view.AI.Used, []string{defaultPhotoKindModel}) || !strings.HasPrefix(view.AI.Error, defaultPhotoKindModel+" (фото): ") || files.saves != 1 {
		t.Errorf("ai %+v, сохранений %d", view.AI, files.saves)
	}
	for _, row := range view.Rows {
		want := StatusAI
		if row.SourceRow == 8 {
			want = StatusAsk
		}
		if got := row.Cells["kind"]; got.Status != want {
			t.Errorf("строка %d: %+v", row.SourceRow, got)
		}
	}
}

func TestWithPhotoNote(t *testing.T) {
	for _, tc := range []struct{ note, value, want string }{
		{"", "Сапоги", "по фото: Сапоги"},
		{"заметка", "Сапоги", "заметка; по фото: Сапоги"},
		{"по фото: Сапоги ковбойские", "Сапоги", "по фото: Сапоги ковбойские; по фото: Сапоги"},
		{"заметка; по фото: Сапоги", "Сапоги", "заметка; по фото: Сапоги"},
	} {
		if got := withPhotoNote(tc.note, tc.value); got != tc.want {
			t.Errorf("%q + %q: %q, ожидалось %q", tc.note, tc.value, got, tc.want)
		}
	}
}

// applyPhotoKinds на решённых ячейках: другое значение заменяется (was — прежнее), то же — без изменений, правка
// человека (могла появиться за время оценки) не трогается, неуверенный ответ — мимо.
func TestApplyPhotoKindsReplaces(t *testing.T) {
	by := "sonnet · фото"
	for _, tc := range []struct {
		name    string
		cell    Cell
		sure    bool
		want    Cell
		changed bool
	}{
		{"другое значение", Cell{Value: "Кроссовки", Status: StatusFixed, By: "deepseek", Options: []string{"Кеды"}, Note: "заметка"}, true,
			Cell{Value: "Сапоги", Status: StatusAI, By: by, Was: "Кроссовки"}, true},
		{"то же значение", Cell{Value: "Сапоги", Status: StatusOK}, true, Cell{Value: "Сапоги", Status: StatusOK}, false},
		{"пустое", Cell{Status: StatusOK}, true, Cell{Value: "Сапоги", Status: StatusAI, By: by}, true},
		{"не уверена", Cell{Value: "Кроссовки", Status: StatusOK}, false, Cell{Value: "Кроссовки", Status: StatusOK}, false},
		{"правка человека", Cell{Value: "Туфли", Status: StatusFixed, By: ByHuman}, true, Cell{Value: "Туфли", Status: StatusFixed, By: ByHuman}, false},
		{"прошлая оценка по фото", Cell{Value: "Кеды", Status: StatusAI, By: "deepseek · фото"}, true, Cell{Value: "Кеды", Status: StatusAI, By: "deepseek · фото"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rows := []Row{{SourceRow: 2, Cells: map[string]Cell{"kind": tc.cell}}}
			changed := applyPhotoKinds(rows, []photoGroup{{sourceRows: []int{2}}}, []map[string]*answer{{"kind": {value: "Сапоги", sure: tc.sure}}}, by)
			if got := rows[0].Cells["kind"]; changed != tc.changed || !reflect.DeepEqual(got, tc.want) {
				t.Errorf("%+v, изменилось %v; ожидалось %+v, %v", got, changed, tc.want, tc.changed)
			}
		})
	}
	// Строка с кодами закрыта: ответ в неё не ставится.
	rows := []Row{{SourceRow: 2, Marks: 3, Cells: map[string]Cell{"kind": {Status: StatusOK}}}}
	if applyPhotoKinds(rows, []photoGroup{{sourceRows: []int{2}}}, []map[string]*answer{{"kind": {value: "Сапоги", sure: true}}}, by) || rows[0].Cells["kind"].Value != "" {
		t.Errorf("строка с кодами изменена: %+v", rows[0].Cells["kind"])
	}
}

// 7 разных фото — два запроса: 6 и 1; ответ — во все строки.
func TestPhotoKindsBatches(t *testing.T) {
	photos := map[int][]byte{}
	var rows []Row
	answers := map[string]string{}
	for i := range 7 {
		source := "Обувь " + strconv.Itoa(i)
		photos[i+2], answers[source] = tinyPNG(t, blue, 3, i+2), "Кеды|true"
		rows = append(rows, shoeRow(i+2, map[string]Cell{"kind": kindAskCell(source)}))
	}
	model := sonnet(answers)
	svc, _ := kindService(t, rows, kindPhotos(t, photos), model, &fakeModel{name: "second"})
	view, err := svc.PhotoKinds(context.Background(), 1)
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
	for _, row := range view.Rows {
		if got := row.Cells["kind"]; got.Value != "Кеды" || got.Status != StatusAI {
			t.Errorf("строка %d: %+v", row.SourceRow, got)
		}
	}
}

// Оценка выключена, нет выбранной модели с зрением в выборе слотов, нет исходника или фото — ошибка проверки, модель
// не спрашивается.
func TestPhotoKindsRefuses(t *testing.T) {
	rows := []Row{shoeRow(2, map[string]Cell{"kind": kindAskCell("Обувь А")})}
	book := kindPhotos(t, map[int][]byte{2: tinyPNG(t, red, 3, 2)})
	answers := map[string]string{"Обувь А": "Кеды|true"}
	blind := sonnet(answers)
	blind.vision = false
	off := sonnet(answers)
	off.configured = false
	unlisted := sonnet(answers)
	unlisted.models = nil
	noSonnet := "Модель «claude-sonnet-5-6» для фото не настроена на сервере"
	for _, tc := range []struct {
		name          string
		book          []byte
		first, second *fakeModel
		settings      map[string]string
		want          string
	}{
		{"нет Sonnet в слотах", book, &fakeModel{name: "deepseek", configured: true, vision: true}, &fakeModel{name: "haiku", configured: true, vision: true},
			nil, noSonnet},
		{"Sonnet без зрения", book, blind, &fakeModel{name: "second"}, nil, noSonnet},
		{"Sonnet не настроен", book, off, &fakeModel{name: "second"}, nil, noSonnet},
		{"Sonnet не в выборе слота", book, unlisted, &fakeModel{name: "second"}, nil, noSonnet},
		{"выбранной модели нет", book, sonnet(answers), &fakeModel{name: "second"}, map[string]string{photoModelSetting: "claude-opus-5-6"},
			"Модель «claude-opus-5-6» для фото не настроена на сервере"},
		{"оценка выключена", book, sonnet(answers), &fakeModel{name: "second"}, map[string]string{photoEnabledSetting: "false"},
			"Оценка по фото выключена в «Обновлении данных»"},
		{"нет исходника", nil, sonnet(answers), &fakeModel{name: "second"}, nil, "Исходный Excel не сохранён — фото не прочитать"},
		{"нет фото", buildBook(t, colorBook), sonnet(answers), &fakeModel{name: "second"}, nil, "В файле нет фото"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc, files := kindService(t, rows, tc.book, tc.first, tc.second)
			svc.repository = &memoryRepository{settings: tc.settings}
			_, err := svc.PhotoKinds(context.Background(), 1)
			var validation *service.ValidationError
			if !errors.As(err, &validation) || validation.Message != tc.want {
				t.Errorf("ошибка %v, ожидалось %q", err, tc.want)
			}
			if tc.first.photoCount()+tc.second.photoCount() != 0 || files.saves != 0 {
				t.Errorf("запросов %d, сохранений %d", tc.first.photoCount()+tc.second.photoCount(), files.saves)
			}
		})
	}
}

// Сбой модели — не ошибка: таблица как была, причина — в ai.error.
func TestPhotoKindsModelFailure(t *testing.T) {
	rows := []Row{shoeRow(2, map[string]Cell{"kind": kindAskCell("Обувь А")})}
	model := sonnet(nil)
	model.photo = photoFail
	svc, files := kindService(t, rows, kindPhotos(t, map[int][]byte{2: tinyPNG(t, red, 3, 2)}), model, &fakeModel{name: "second"})
	view, err := svc.PhotoKinds(context.Background(), 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(view.AI.Used) != 0 || !strings.HasPrefix(view.AI.Error, defaultPhotoKindModel+" (фото): ") || files.saves != 0 {
		t.Errorf("ai %+v, сохранений %d", view.AI, files.saves)
	}
	if got := view.Rows[0].Cells["kind"]; got.Status != StatusAsk {
		t.Errorf("ячейка %+v", got)
	}
}

// Выбранная администратором модель (Haiku в выборе первого слота) смотрит фото вместо Sonnet: запрос идёт ей, by —
// «claude-haiku-5-5 · фото».
func TestPhotoKindsChosenModel(t *testing.T) {
	rows := []Row{shoeRow(2, map[string]Cell{"kind": kindAskCell("Обувь А")})}
	answers := map[string]string{"Обувь А": "Кеды|true"}
	first := sonnet(answers)
	first.models = []string{"claude-haiku-5-5", defaultPhotoKindModel}
	haiku := kindModel("claude-haiku-5-5", answers)
	second := &fakeModel{name: "second"}
	svc, _ := kindService(t, rows, kindPhotos(t, map[int][]byte{2: tinyPNG(t, red, 3, 2)}), first, second)
	svc.slot = slotSource(first, second, []*fakeModel{haiku})
	svc.repository = &memoryRepository{settings: map[string]string{photoModelSetting: "claude-haiku-5-5"}}
	view, err := svc.PhotoKinds(context.Background(), 1)
	if err != nil {
		t.Fatal(err)
	}
	if got := view.Rows[0].Cells["kind"]; got.Value != "Кеды" || got.By != "claude-haiku-5-5 · фото" {
		t.Errorf("ячейка %+v", got)
	}
	if !slices.Equal(view.AI.Used, []string{"claude-haiku-5-5"}) || haiku.photoCount() != 1 || first.photoCount() != 0 || !view.PhotoKinds {
		t.Errorf("ai %+v, запросов haiku %d, sonnet %d, photoKinds %v", view.AI, haiku.photoCount(), first.photoCount(), view.PhotoKinds)
	}
}

// File().PhotoKinds — оценка включена и выбранная модель настроена; ошибка чтения настройки — ошибка.
func TestFilePhotoKinds(t *testing.T) {
	rows := []Row{shoeRow(2, map[string]Cell{"kind": kindAskCell("Обувь А")})}
	off := sonnet(nil)
	off.configured = false
	for _, tc := range []struct {
		name     string
		first    *fakeModel
		settings map[string]string
		want     bool
	}{
		{"по умолчанию Sonnet", sonnet(nil), nil, true},
		{"включена явно", sonnet(nil), map[string]string{photoEnabledSetting: "true"}, true},
		{"выключена", sonnet(nil), map[string]string{photoEnabledSetting: "false"}, false},
		{"Sonnet не настроен", off, nil, false},
		{"выбранной модели нет", sonnet(nil), map[string]string{photoModelSetting: "claude-opus-5-6"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc, _ := kindService(t, rows, nil, tc.first, &fakeModel{name: "second"})
			svc.repository = &memoryRepository{settings: tc.settings}
			view, err := svc.File(context.Background(), 1)
			if err != nil {
				t.Fatal(err)
			}
			if view.PhotoKinds != tc.want {
				t.Errorf("photoKinds %v, ожидалось %v", view.PhotoKinds, tc.want)
			}
		})
	}
	svc, _ := kindService(t, rows, nil, sonnet(nil), &fakeModel{name: "second"})
	svc.repository = &memoryRepository{err: errors.New("db down")}
	if _, err := svc.File(context.Background(), 1); err == nil {
		t.Error("ошибка базы не возвращена из File")
	}
}

// Настройки оценки по фото: выбор — модели из выбора настроенных слотов, что смотрят фото, без повторов по порядку
// слотов; переключатель и модель меняются, модель не из выбора — ошибка поля photoModel, ничего не сохранено;
// nil и "" — не менять.
func TestServicePhotoSettings(t *testing.T) {
	repo := &memoryRepository{}
	first := sonnet(nil)
	first.models = []string{"claude-haiku-5-5", defaultPhotoKindModel, "claude-opus-5-6"}
	second := &fakeModel{name: "deepseek", configured: true, models: []string{defaultPhotoKindModel, "gemini"}}
	svc := fakeService(repo, first, second, kindModel("claude-haiku-5-5", nil),
		&fakeModel{name: "claude-opus-5-6", configured: true}, kindModel("gemini", nil))
	ctx := context.Background()
	models := []string{"claude-haiku-5-5", defaultPhotoKindModel, "gemini"}

	settings, err := svc.AISettings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if want := (AIModel{Name: defaultPhotoKindModel, Enabled: true, Available: true, Models: models}); !reflect.DeepEqual(settings.Photo, want) {
		t.Errorf("по умолчанию %+v", settings.Photo)
	}

	off := false
	settings, err = svc.SetAISettings(ctx, true, true, "", "", &off, "claude-haiku-5-5", 7)
	if err != nil {
		t.Fatal(err)
	}
	if want := (AIModel{Name: "claude-haiku-5-5", Available: true, Models: models}); !reflect.DeepEqual(settings.Photo, want) ||
		repo.settings[photoEnabledSetting] != "false" || repo.settings[photoModelSetting] != "claude-haiku-5-5" {
		t.Errorf("после выключения %+v, настройки %v", settings.Photo, repo.settings)
	}

	saved := maps.Clone(repo.settings)
	on := true
	_, err = svc.SetAISettings(ctx, false, false, "", "", &on, "claude-opus-5-6", 7)
	var validation *service.ValidationError
	if !errors.As(err, &validation) || validation.Field != "photoModel" || !maps.Equal(repo.settings, saved) {
		t.Errorf("модель без зрения: %v, настройки %v", err, repo.settings)
	}

	settings, err = svc.SetAISettings(ctx, true, true, "", "", nil, "", 7)
	if err != nil {
		t.Fatal(err)
	}
	if settings.Photo.Name != "claude-haiku-5-5" || settings.Photo.Enabled {
		t.Errorf("без изменений фото: %+v", settings.Photo)
	}
}
