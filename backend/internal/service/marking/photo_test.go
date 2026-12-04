package marking

import (
	"archive/zip"
	"bytes"
	"compress/zlib"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"hash/crc32"
	"image"
	pixel "image/color"
	"image/png"
	"io"
	"maps"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/xuri/excelize/v2"
)

// tinyPNG — картинка width×height одного цвета (настоящих фото клиентов в тестах нет).
func tinyPNG(t *testing.T, fill pixel.Color, width, height int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			img.Set(x, y, fill)
		}
	}
	var buffer bytes.Buffer
	if err := png.Encode(&buffer, img); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

var (
	red  = pixel.RGBA{0xff, 0, 0, 0xff}
	blue = pixel.RGBA{0, 0, 0xff, 0xff}
)

// photoBook — xlsx из строк (первая — заголовок) на листе Sheet1 и картинки в ячейках (адрес → PNG).
func photoBook(t *testing.T, rows [][]any, pictures map[string][]byte) []byte {
	t.Helper()
	book := excelize.NewFile()
	defer book.Close()
	sheet := book.GetSheetName(0)
	for r, row := range rows {
		cell, _ := excelize.CoordinatesToCellName(1, r+1)
		if err := book.SetSheetRow(sheet, cell, &row); err != nil {
			t.Fatal(err)
		}
	}
	for cell, picture := range pictures {
		if err := book.AddPictureFromBytes(sheet, cell, &excelize.Picture{Extension: ".png", File: picture}); err != nil {
			t.Fatal(err)
		}
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

// colorBook — заказ, где цвет «蓝色» словарь не решает: вопрос с вариантами «Синий» и «Голубой».
var colorBook = [][]any{
	{"Артикул", "Марка", "Наименование", "Пол", "Цвет", "Материал верха", "Материал подкладки", "Материал подошвы", "Размер", "Общее кол-во пар"},
	{"S1", "BONAVI", "Кроссовки летние женские", "Ж", "蓝色", "Текстиль", "Текстиль", "Резина", "36-40 (12221)", 8},
	{"S2", "BONAVI", "Кроссовки летние женские", "Ж", "Черный", "Текстиль", "Текстиль", "Резина", "36-40 (12221)", 8},
	{"S3", "BONAVI", "Кроссовки летние женские", "Ж", "蓝色", "Текстиль", "Текстиль", "Резина", "36-40 (12221)", 8},
}

// kindBook — colorBook, где и вид обуви словарь не решает: наименование «Обувь женская».
var kindBook = func() [][]any {
	rows := [][]any{colorBook[0]}
	for _, row := range colorBook[1:] {
		row = slices.Clone(row)
		row[2] = "Обувь женская"
		rows = append(rows, row)
	}
	return rows
}()

// kindUnsure — ответ модели при разборе: вид «Кеды», не уверена, вариант «Кроссовки» (для других полей — не из списка).
const kindUnsure = `{"items":[{"id":1,"value":"Кеды","sure":false,"alternatives":["Кроссовки"]}]}`

func TestPhotos(t *testing.T) {
	redPNG, bluePNG := tinyPNG(t, red, 3, 2), tinyPNG(t, blue, 3, 2)
	data := photoBook(t, colorBook, map[string][]byte{"K2": redPNG, "K4": bluePNG})
	open := func(data []byte, name, sheet string) map[int][]byte {
		return Photos(bytes.NewReader(data), int64(len(data)), name, sheet)
	}

	photos := open(data, "заказ.xlsx", "Sheet1")
	if len(photos) != 2 || !bytes.Equal(photos[2], redPNG) || !bytes.Equal(photos[4], bluePNG) {
		t.Errorf("фото строк: %d шт., строка 2 — %v, строка 4 — %v", len(photos), bytes.Equal(photos[2], redPNG), bytes.Equal(photos[4], bluePNG))
	}
	if _, ok := photos[3]; ok {
		t.Error("у строки без картинки есть фото")
	}
	if got := open(data, "ЗАКАЗ.XLSX", "Sheet1"); len(got) != 2 {
		t.Errorf("расширение заглавными: %d фото", len(got))
	}
	// Лист с выбранным клиентом «Sheet1 · L999» — фото листа Sheet1.
	if got := open(data, "заказ.xlsx", "Sheet1 · L999"); len(got) != 2 || !bytes.Equal(got[2], redPNG) {
		t.Errorf("лист с клиентом: %d фото", len(got))
	}

	// Высокая картинка: строку 3 покрывает целиком — фото строк 2 и 3; в строку 4 заходит краем — не её фото.
	tall := open(photoBook(t, colorBook, map[string][]byte{"K2": tinyPNG(t, red, 3, 45)}), "заказ.xlsx", "Sheet1")
	if len(tall) != 2 || tall[2] == nil || !bytes.Equal(tall[2], tall[3]) {
		t.Errorf("картинка на две строки: %v", slices.Sorted(maps.Keys(tall)))
	}

	for name, got := range map[string]map[int][]byte{
		".xls":      open(data, "заказ.xls", "Sheet1"),
		"нет листа": open(data, "заказ.xlsx", "Нет такого"),
		"без фото":  open(buildBook(t, colorBook), "заказ.xlsx", "Sheet1"),
		"не Excel":  open([]byte("не excel"), "заказ.xlsx", "Sheet1"),
		"без файла": Photos(nil, 0, "заказ.xlsx", "Sheet1"),
	} {
		if len(got) != 0 {
			t.Errorf("%s: %d фото", name, len(got))
		}
	}
}

// Книга открывается без картинок (openXLSX): строки те же, что у книги без фото, в книге вместо картинок их имена,
// а Photos отдаёт сами картинки из исходного файла.
func TestParseWithoutMedia(t *testing.T) {
	redPNG := tinyPNG(t, red, 3, 2)
	data := photoBook(t, colorBook, map[string][]byte{"K2": redPNG, "K4": redPNG})
	plain := buildBook(t, colorBook)
	parse := func(data []byte) []byte {
		result, err := Parse(bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "", nil)
		if err != nil {
			t.Fatal(err)
		}
		rows, _ := json.Marshal(result.Rows)
		return rows
	}
	if got, want := parse(data), parse(plain); !bytes.Equal(got, want) {
		t.Errorf("строки книги с фото:\n%s\nбез фото:\n%s", got, want)
	}

	lite, err := withMediaStubs(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	archive, err := zip.NewReader(bytes.NewReader(lite), int64(len(lite)))
	if err != nil {
		t.Fatal(err)
	}
	media := 0
	for _, entry := range archive.File {
		if !isMedia(entry.Name) {
			continue
		}
		media++
		reader, _ := entry.Open()
		content, _ := io.ReadAll(reader)
		reader.Close()
		if string(content) != entry.Name {
			t.Errorf("%s в облегчённой книге: %d байт, а не имя", entry.Name, len(content))
		}
	}
	if media == 0 {
		t.Error("в облегчённой книге нет записей xl/media")
	}

	photos := Photos(bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "Sheet1")
	if len(photos) != 2 || !bytes.Equal(photos[2], redPNG) || !bytes.Equal(photos[4], redPNG) {
		t.Errorf("фото: %v", slices.Sorted(maps.Keys(photos)))
	}
}

// Картинка лежит не в xl/media (xl/images/…): облегчённая книга её не заменяет именем — фото строки её байты.
func TestPhotosOutsideMedia(t *testing.T) {
	redPNG := tinyPNG(t, red, 3, 2)
	data := photoBook(t, colorBook, map[string][]byte{"K2": redPNG})
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	moved := 0
	for _, entry := range archive.File {
		reader, _ := entry.Open()
		content, _ := io.ReadAll(reader)
		reader.Close()
		name := entry.Name
		if isMedia(name) {
			name = "xl/images/" + strings.TrimPrefix(name, "xl/media/")
			moved++
		}
		if strings.HasSuffix(name, ".rels") {
			content = bytes.ReplaceAll(content, []byte("../media/"), []byte("../images/"))
		}
		w, _ := writer.Create(name)
		w.Write(content)
	}
	if err := writer.Close(); err != nil || moved != 1 {
		t.Fatalf("перенесено %d картинок, %v", moved, err)
	}
	data = buffer.Bytes()

	photos := Photos(bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "Sheet1")
	if len(photos) != 1 || !bytes.Equal(photos[2], redPNG) {
		t.Errorf("фото: %v", slices.Sorted(maps.Keys(photos)))
	}
}

// Фото строки 2 нижним краем заходит в строку 3 — у строки 3 всё равно своя картинка, а не соседская.
func TestPhotosOwnPictureWins(t *testing.T) {
	redPNG, bluePNG := tinyPNG(t, red, 3, 25), tinyPNG(t, blue, 3, 2) // строка по умолчанию — 20 px
	book := excelize.NewFile()
	defer book.Close()
	for r, row := range colorBook {
		cell, _ := excelize.CoordinatesToCellName(1, r+1)
		if err := book.SetSheetRow("Sheet1", cell, &row); err != nil {
			t.Fatal(err)
		}
	}
	// Порядок важен: верхняя картинка первой, как в файлах поставщиков.
	for _, picture := range []struct {
		cell string
		file []byte
	}{{"K2", redPNG}, {"K3", bluePNG}} {
		if err := book.AddPictureFromBytes("Sheet1", picture.cell, &excelize.Picture{Extension: ".png", File: picture.file}); err != nil {
			t.Fatal(err)
		}
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	data := buffer.Bytes()
	photos := Photos(bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "Sheet1")
	if !bytes.Equal(photos[2], redPNG) || !bytes.Equal(photos[3], bluePNG) {
		t.Errorf("строка 2 — своя %v, строка 3 — своя %v, соседская %v",
			bytes.Equal(photos[2], redPNG), bytes.Equal(photos[3], bluePNG), bytes.Equal(photos[3], redPNG))
	}
	if photos[4] != nil {
		t.Error("у строки 4 без картинки есть фото")
	}
}

func askCell(source, note string, options ...string) Cell {
	return Cell{Source: source, Status: StatusAsk, Options: options, Note: note}
}

func TestPhotoQuestions(t *testing.T) {
	photo := []byte("фото") // photoQuestions смотрит только, есть ли фото у строки
	blueAsk := askCell("蓝色", "蓝 переводят и как синий, и как голубой", "Синий", "Голубой")
	kindAsk := askCell("Обувь женская", "ИИ не уверен", "Кеды", "Кроссовки")
	result := &Result{Rows: []Row{
		{SourceRow: 2, Cells: map[string]Cell{"color": blueAsk, "kind": kindAsk,
			"upper": askCell("кожа", "", "Кожа", "Натуральная кожа"), "usage": askCell("Обувь женская", "", "Летняя обувь", "Зимняя обувь"),
			"brand": askCell("BONAV", "", "BONAVI")}},
		{SourceRow: 3, Cells: map[string]Cell{"color": askCell("пёстрый", "ИИ не ответил")}}, // вопрос без вариантов
		{SourceRow: 4, Cells: map[string]Cell{"color": {Source: "蓝色", Value: "Синий", Status: StatusFixed, Options: []string{"Синий", "Голубой"}},
			"kind": {Source: "Обувь женская", Value: "Кеды", Status: StatusAI, Options: []string{"Кеды"}}}},
		{SourceRow: 5, Cells: map[string]Cell{"color": askCell("Голубой/синий", "", "Голубой", "Синий")}}, // фото нет
		{SourceRow: 6, Cells: map[string]Cell{"color": {Source: "  蓝色 ", Status: StatusAsk, Options: []string{"Синий", "Голубой"}},
			"kind": {Source: "Обувь женская", Value: "Кеды", Status: StatusOK}}},
		{SourceRow: 7, Cells: map[string]Cell{"color": blueAsk}}, // фото нет, но в группе с фото
	}}
	photos := map[int][]byte{2: photo, 3: photo, 4: photo, 6: photo}

	questions := photoQuestions(result, photos)
	var got []string
	for _, q := range questions {
		got = append(got, q.field+"|"+q.source+"|"+q.name+"|"+strings.Join(q.hints, ",")+"|"+intsText(q.photos)+"|"+intsText(q.cells))
	}
	// Цвет при разборе по фото не смотрится.
	want := []string{"kind|Обувь женская|Обувь женская|Кеды,Кроссовки|2|0"}
	if !slices.Equal(got, want) {
		t.Errorf("вопросы\n%s\nожидалось\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if !needsPhotos(result) {
		t.Error("needsPhotos: есть вид-вопрос с вариантами")
	}
	if len(photoQuestions(result, nil)) != 0 {
		t.Error("без фото — вопросы есть")
	}

	// До 3 фото из первых строк группы; не больше 30 групп.
	many := &Result{}
	manyPhotos := map[int][]byte{}
	for i := range 5 {
		many.Rows = append(many.Rows, Row{SourceRow: i + 2, Cells: map[string]Cell{"kind": kindAsk}})
		manyPhotos[i+2] = photo
	}
	for i := range 35 {
		many.Rows = append(many.Rows, Row{SourceRow: i + 10, Cells: map[string]Cell{"kind": askCell("вид "+strconv.Itoa(i), "", "Кеды", "Кроссовки")}})
		manyPhotos[i+10] = photo
	}
	questions = photoQuestions(many, manyPhotos)
	if len(questions) != 30 || intsText(questions[0].photos) != "2 3 4" || len(questions[0].cells) != 5 || questions[29].source != "вид 28" {
		t.Errorf("вопросов %d, фото первого %v, ячеек %d", len(questions), questions[0].photos, len(questions[0].cells))
	}
}

func intsText(values []int) string {
	parts := make([]string, len(values))
	for i, v := range values {
		parts[i] = strconv.Itoa(v)
	}
	return strings.Join(parts, " ")
}

func TestNeedsPhotos(t *testing.T) {
	for _, tc := range []struct {
		name  string
		cells map[string]Cell
		want  bool
	}{
		{"цвет: вопрос с вариантами — по фото не смотрится", map[string]Cell{"color": askCell("蓝色", "", "Синий", "Голубой")}, false},
		{"вид: вопрос с вариантами", map[string]Cell{"kind": askCell("Обувь", "", "Кеды")}, true},
		{"цвет: вопрос без вариантов", map[string]Cell{"color": askCell("пёстрый", "ИИ не ответил")}, false},
		{"цвет решён ИИ", map[string]Cell{"color": {Source: "蓝色", Value: "Синий", Status: StatusAI, Options: []string{"Синий"}}}, false},
		{"верх, сезон, марка — вопросы с вариантами", map[string]Cell{"upper": askCell("кожа", "", "Кожа"),
			"usage": askCell("Обувь", "", "Летняя обувь"), "brand": askCell("BONAV", "", "BONAVI")}, false},
	} {
		if got := needsPhotos(&Result{Rows: []Row{{SourceRow: 2, Cells: tc.cells}}}); got != tc.want {
			t.Errorf("%s: %v", tc.name, got)
		}
	}
}

// photoReply — ответ модели по фото.
func photoReply(value string, sure bool) func(photoAsk) (string, error) {
	return func(photoAsk) (string, error) {
		data, _ := json.Marshal(map[string]any{"value": value, "sure": sure})
		return string(data), nil
	}
}

func photoFail(photoAsk) (string, error) { return "", errors.New("boom") }

func TestResolvePhotos(t *testing.T) {
	note := "ИИ не уверен"
	asked := askCell("Обувь женская", note, "Кеды", "Кроссовки")
	type model struct {
		name  string
		reply func(photoAsk) (string, error)
	}
	for _, tc := range []struct {
		name        string
		models      []model
		want        Cell
		wantUsed    []string
		wantProblem string
	}{
		{"обе уверены и согласны", []model{{"a", photoReply("кеды", true)}, {"b", photoReply("Кеды", true)}},
			Cell{Source: "Обувь женская", Value: "Кеды", Status: StatusAI, By: "a, b · фото"}, []string{"a", "b"}, ""},
		{"разошлись", []model{{"a", photoReply("Кеды", true)}, {"b", photoReply("Кроссовки", true)}}, asked, []string{"a", "b"}, ""},
		{"одна не уверена", []model{{"a", photoReply("Кеды", true)}, {"b", photoReply("Кеды", false)}}, asked, []string{"a", "b"}, ""},
		{"одна упала", []model{{"a", photoReply("Кеды", true)}, {"b", photoFail}}, asked, []string{"a"}, "b (фото): Не удалось получить ответ ИИ"},
		{"ответ не из списка", []model{{"a", photoReply("Скороходы", true)}, {"b", photoReply("Скороходы", true)}}, asked, []string{"a", "b"}, ""},
		{"одна модель уверена", []model{{"a", photoReply("Кроссовки", true)}},
			Cell{Source: "Обувь женская", Value: "Кроссовки", Status: StatusAI, By: "a · фото"}, []string{"a"}, ""},
		{"одна модель, ответ не из списка", []model{{"a", photoReply("Скороходы", true)}}, asked, []string{"a"}, ""},
		{"одна модель не уверена", []model{{"a", photoReply("Кроссовки", false)}}, asked, []string{"a"}, ""},
		{"без моделей", nil, asked, []string{}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			// Цвет-вопрос с вариантами при разборе по фото не смотрится.
			color := askCell("蓝色", "заметка", "Синий", "Голубой")
			result := &Result{Rows: []Row{
				{SourceRow: 2, Cells: map[string]Cell{"color": color, "kind": asked}},
				{SourceRow: 3, Cells: map[string]Cell{"color": color, "kind": asked}},
				{SourceRow: 4, Cells: map[string]Cell{"color": color, "kind": asked}},
			}}
			photos := map[int][]byte{2: tinyPNG(t, red, 3, 2), 3: tinyPNG(t, blue, 3, 2)}
			var fakes []*fakeModel
			var vision []VisionModel
			for _, m := range tc.models {
				fake := &fakeModel{name: m.name, configured: true, vision: true, photo: m.reply}
				fakes, vision = append(fakes, fake), append(vision, fake)
			}
			used, problem := ResolvePhotos(context.Background(), result, photos, vision)
			if used == nil || !slices.Equal(used, tc.wantUsed) || problem != tc.wantProblem {
				t.Errorf("used %#v, problem %q; ожидалось %v, %q", used, problem, tc.wantUsed, tc.wantProblem)
			}
			for _, row := range result.Rows {
				got := row.Cells["kind"]
				if got.Source != tc.want.Source || got.Value != tc.want.Value || got.Status != tc.want.Status || got.By != tc.want.By ||
					got.Note != tc.want.Note || !slices.Equal(got.Options, tc.want.Options) {
					t.Errorf("строка %d: %+v, ожидалось %+v", row.SourceRow, got, tc.want)
				}
				if got := row.Cells["color"]; got.Status != StatusAsk || got.Note != "заметка" {
					t.Errorf("строка %d: цвет %+v", row.SourceRow, got)
				}
			}
			for _, fake := range fakes {
				if len(fake.photoCalls) != 1 {
					t.Fatalf("%s: %d запросов", fake.name, len(fake.photoCalls))
				}
				request := fake.photoCalls[0]
				// Наименование совпадает с текстом вида — в запрос не идёт.
				if request.Field != "Вид обуви" || request.Source != "Обувь женская" || request.Name != "" || request.Remark != "" ||
					!slices.Equal(request.Hints, []string{"Кеды", "Кроссовки"}) || !slices.Equal(request.Options, Options("kind")) {
					t.Errorf("%s: запрос %+v", fake.name, request)
				}
				if len(request.Images) != 2 || !strings.HasPrefix(request.Images[0], "data:image/jpeg;base64,") {
					t.Errorf("%s: фото %d", fake.name, len(request.Images))
				}
			}
		})
	}
}

// Фото не читаются — модель не спрашивается, ячейки как были.
func TestResolvePhotosUnreadable(t *testing.T) {
	asked := askCell("Обувь женская", "заметка", "Кеды", "Кроссовки")
	result := &Result{Rows: []Row{{SourceRow: 2, Cells: map[string]Cell{"kind": asked}}}}
	fake := &fakeModel{name: "a", configured: true, vision: true, photo: photoReply("Кеды", true)}
	used, problem := ResolvePhotos(context.Background(), result, map[int][]byte{2: []byte("не картинка")}, []VisionModel{fake})
	if len(fake.photoCalls) != 0 || len(used) != 0 || problem != "" || result.Rows[0].Cells["kind"].Status != StatusAsk {
		t.Errorf("запросов %d, used %v, problem %q, ячейка %+v", len(fake.photoCalls), used, problem, result.Rows[0].Cells["kind"])
	}
}

func TestVisionModels(t *testing.T) {
	model := func(name string, configured, vision bool) *fakeModel {
		return &fakeModel{name: name, configured: configured, vision: vision}
	}
	for _, tc := range []struct {
		name          string
		enabled       [2]bool
		first, second *fakeModel
		want          []string
	}{
		{"оба выключены — пусто", [2]bool{false, false}, model("f", true, true), model("s", true, true), nil},
		{"слот без зрения не берётся", [2]bool{true, true}, model("f", true, false), model("s", true, true), []string{"s"}},
		{"оба с зрением", [2]bool{true, true}, model("f", true, true), model("s", true, true), []string{"f", "s"}},
		{"повтор по имени", [2]bool{true, true}, model("x", true, true), model("x", true, true), []string{"x"}},
		{"первый выключен", [2]bool{false, true}, model("f", true, true), model("s", true, true), []string{"s"}},
		{"не настроенный не берётся", [2]bool{true, true}, model("f", false, true), model("s", true, false), nil},
		// Общей модели зрения со стороны нет: оба слота без зрения — набор пуст.
		{"оба без зрения — пусто", [2]bool{true, true}, model("f", true, false), model("s", true, false), nil},
		{"оба не настроены — пусто", [2]bool{true, true}, model("f", false, true), model("s", false, true), nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			settings := map[string]string{}
			for i, on := range tc.enabled {
				settings[aiSettings[i]] = strconv.FormatBool(on)
			}
			slots, err := fakeService(&memoryRepository{settings: settings}, tc.first, tc.second).slots(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			var got []string
			for _, m := range visionModels(slots) {
				got = append(got, m.Name())
			}
			if !slices.Equal(got, tc.want) {
				t.Errorf("модели %v, ожидалось %v", got, tc.want)
			}
		})
	}
}

// Разбор: спорный вид обуви смотрится по фото вторым слотом с зрением; без фото остаётся вопросом. Спорный цвет
// «蓝色» по фото при разборе не смотрится.
func TestServiceProcessPhotos(t *testing.T) {
	ctx := context.Background()
	slot := &fakeModel{name: "slot"} // первый слот не настроен
	for _, tc := range []struct {
		name     string
		pictures map[string][]byte
		want     string // вид всех строк: значение|статус|by
		calls    int
	}{
		{"с фото", map[string][]byte{"K2": tinyPNG(t, blue, 3, 2)}, "Кроссовки|ai|vision · фото", 1},
		{"без фото", nil, "|ask|", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			vision := &fakeModel{name: "vision", configured: true, vision: true, photo: photoReply("Кроссовки", true),
				check: func([]checkItem) (string, error) { return kindUnsure, nil }}
			data := photoBook(t, kindBook, tc.pictures)
			response, err := fakeService(&memoryRepository{}, slot, vision).Process(ctx, bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "")
			if err != nil {
				t.Fatal(err)
			}
			if len(vision.photoCalls) != tc.calls {
				t.Errorf("запросов по фото %d, ожидалось %d", len(vision.photoCalls), tc.calls)
			}
			for _, request := range vision.photoCalls {
				if request.Field != "Вид обуви" {
					t.Errorf("запрос по фото: %+v", request)
				}
			}
			for _, row := range response.Rows {
				cell := row.Cells["kind"]
				if got := cell.Value + "|" + cell.Status + "|" + cell.By; got != tc.want {
					t.Errorf("строка %d: %s, ожидалось %s (%+v)", row.SourceRow, got, tc.want, cell)
				}
				if tc.calls == 0 && !slices.Equal(cell.Options, []string{"Кеды", "Кроссовки"}) {
					t.Errorf("строка %d: варианты %v", row.SourceRow, cell.Options)
				}
				if color := row.Cells["color"]; row.SourceRow != 3 && (color.Status != StatusAsk || !slices.Equal(color.Options, []string{"Синий", "Голубой"})) {
					t.Errorf("строка %d: цвет %+v", row.SourceRow, color)
				}
			}
			if !slices.Equal(response.AI.Used, []string{"vision"}) || response.AI.Error != "" {
				t.Errorf("ai %+v", response.AI)
			}
		})
	}
}

// Проверка: замечания по цвету строки с фото сверяет модель зрения.
func TestServiceCheckPhotos(t *testing.T) {
	ctx := context.Background()
	data := photoBook(t, colorBook, map[string][]byte{"K2": tinyPNG(t, blue, 3, 2)})
	// Строка 2 — с фото, строка 3 — без.
	rows := []Row{
		shoeRow(2, map[string]Cell{"color": {Source: "蓝色", Value: "Синий", Status: StatusFixed, By: ByHuman}}),
		shoeRow(3, map[string]Cell{"color": {Source: "Черный", Value: "Черный", Status: StatusOK}, "upper": okCell("Экокожа", "Натуральная кожа")}),
	}
	remark := func(field, text, suggestion string, sourceRow int) func([]checkItem) (string, error) {
		return func(items []checkItem) (string, error) {
			id := 1
			if sourceRow == 3 {
				id = 2
			}
			return remarksReply(map[string]any{"id": id, "field": field, "text": text, "suggestion": suggestion}), nil
		}
	}
	for _, tc := range []struct {
		name     string
		check    func([]checkItem) (string, error)
		photo    func(photoAsk) (string, error)
		file     bool
		want     string
		calls    int
		wantUsed []string
		wantErr  string
	}{
		{"уверенный ответ другой — предложение по фото", remark("color", "в файле 蓝色", "Голубой", 2), photoReply("темно-синий", true), true,
			"[2]|color|в файле 蓝色|Темно-синий|true", 1, []string{"first", "vision"}, ""},
		{"уверенный ответ равен текущему", remark("color", "в файле 蓝色", "Голубой", 2), photoReply("Синий", true), true,
			"[2]|color|в файле 蓝色 (по фото текущее значение подходит)||true", 1, []string{"first", "vision"}, ""},
		{"не уверена — как было", remark("color", "в файле 蓝色", "Голубой", 2), photoReply("Синий", false), true,
			"[2]|color|в файле 蓝色|Голубой|false", 1, []string{"first", "vision"}, ""},
		{"сбой модели зрения — как было", remark("color", "в файле 蓝色", "Голубой", 2), photoFail, true,
			"[2]|color|в файле 蓝色|Голубой|false", 1, []string{"first"}, "vision (фото): Не удалось получить ответ ИИ"},
		{"замечание по верху — фото не смотрим", remark("upper", "в файле экокожа", "Искусственная кожа", 3), photoReply("Синий", true), true,
			"[3]|upper|в файле экокожа|Искусственная кожа|false", 0, []string{"first"}, ""},
		{"строка без фото — фото не смотрим", remark("color", "цвет?", "Темно-серый", 3), photoReply("Синий", true), true,
			"[3]|color|цвет?|Темно-серый|false", 0, []string{"first"}, ""},
		{"без файла — фото не смотрим", remark("color", "в файле 蓝色", "Голубой", 2), photoReply("Темно-синий", true), false,
			"[2]|color|в файле 蓝色|Голубой|false", 0, []string{"first"}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			first := &fakeModel{name: "first", configured: true, check: tc.check}
			vision := &fakeModel{name: "vision", configured: true, vision: true, photo: tc.photo}
			svc := fakeService(&memoryRepository{}, first, vision)
			var response *CheckResponse
			var err error
			if tc.file {
				response, err = svc.Check(ctx, rows, bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "Sheet1")
			} else {
				response, err = svc.Check(ctx, rows, nil, 0, "", "")
			}
			if err != nil {
				t.Fatal(err)
			}
			if remarkText(response.Remarks) != tc.want {
				t.Errorf("замечания\n%s\nожидалось\n%s", remarkText(response.Remarks), tc.want)
			}
			if len(vision.photoCalls) != tc.calls {
				t.Errorf("запросов по фото %d, ожидалось %d", len(vision.photoCalls), tc.calls)
			}
			if !slices.Equal(response.AI.Used, tc.wantUsed) || response.AI.Error != tc.wantErr {
				t.Errorf("ai %+v", response.AI)
			}
			if tc.calls > 0 {
				request := vision.photoCalls[0]
				if request.Field != "Цвет" || request.Source != "蓝色" || request.Remark != "в файле 蓝色" ||
					!slices.Equal(request.Hints, []string{"Синий", "Голубой"}) || len(request.Images) != 1 {
					t.Errorf("запрос по фото %+v", request)
				}
			}
		})
	}
}

// kindRows — строки с видом-вопросом «Обувь женская» (варианты «Кеды», «Кроссовки») и заметкой note, строки файла с 2.
func kindRows(note string, n int) *Result {
	result := &Result{}
	for i := range n {
		result.Rows = append(result.Rows, Row{SourceRow: i + 2, Cells: map[string]Cell{"kind": askCell("Обувь женская", note, "Кеды", "Кроссовки")}})
	}
	return result
}

// visionFakes — модели зрения a, b, … с ответами replies.
func visionFakes(replies ...func(photoAsk) (string, error)) ([]*fakeModel, []VisionModel) {
	var fakes []*fakeModel
	var vision []VisionModel
	for i, reply := range replies {
		fake := &fakeModel{name: string(rune('a' + i)), configured: true, vision: true, photo: reply}
		fakes, vision = append(fakes, fake), append(vision, fake)
	}
	return fakes, vision
}

// Уверенный ответ по фото, которого нет среди вариантов ячейки, не принимается: вопрос остаётся с прежними вариантами,
// ответ — в заметку. Ответ из вариантов — принят.
func TestResolvePhotosOnlyFromHints(t *testing.T) {
	type replies = []func(photoAsk) (string, error)
	hints := []string{"Кеды", "Кроссовки"}
	for _, tc := range []struct {
		name    string
		note    string
		replies replies
		want    Cell // без Source
	}{
		{"одна модель: не из вариантов — в заметку", "заметка", replies{photoReply("сапоги", true)},
			Cell{Status: StatusAsk, Options: hints, Note: "заметка; по фото: Сапоги"}},
		{"две модели согласны не из вариантов — в заметку", "заметка", replies{photoReply("Сапоги", true), photoReply("Сапоги", true)},
			Cell{Status: StatusAsk, Options: hints, Note: "заметка; по фото: Сапоги"}},
		{"пустая заметка — без «; »", "", replies{photoReply("Сапоги", true)},
			Cell{Status: StatusAsk, Options: hints, Note: "по фото: Сапоги"}},
		{"модели разошлись не из вариантов — заметка как была", "заметка", replies{photoReply("Сапоги", true), photoReply("Туфли", true)},
			Cell{Status: StatusAsk, Options: hints, Note: "заметка"}},
		{"не уверена — заметка как была", "заметка", replies{photoReply("Сапоги", false)},
			Cell{Status: StatusAsk, Options: hints, Note: "заметка"}},
		{"ответ из вариантов — принят", "заметка", replies{photoReply("кроссовки", true)},
			Cell{Value: "Кроссовки", Status: StatusAI, By: "a · фото"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			result := kindRows(tc.note, 2)
			photos := map[int][]byte{2: tinyPNG(t, red, 3, 2)}
			_, vision := visionFakes(tc.replies...)
			// Второй вызов на том же результате заметку не дублирует.
			for range 2 {
				ResolvePhotos(context.Background(), result, photos, vision)
			}
			for _, row := range result.Rows {
				got := row.Cells["kind"]
				if got.Source != "Обувь женская" || got.Value != tc.want.Value || got.Status != tc.want.Status || got.By != tc.want.By ||
					got.Note != tc.want.Note || !slices.Equal(got.Options, tc.want.Options) {
					t.Errorf("строка %d: %+v, ожидалось %+v", row.SourceRow, got, tc.want)
				}
			}
		})
	}
}

// pngHeader — PNG width×height (серый, 8 бит): заголовок и начало сжатых данных без пикселей. image.DecodeConfig его
// читает; полный декодер сначала выделил бы width×height байт под картинку, а потом упал на нехватке данных.
func pngHeader(t *testing.T, width, height uint32) []byte {
	t.Helper()
	var out bytes.Buffer
	out.WriteString("\x89PNG\r\n\x1a\n")
	chunk := func(kind string, data []byte) {
		var size [4]byte
		binary.BigEndian.PutUint32(size[:], uint32(len(data)))
		out.Write(size[:])
		out.WriteString(kind)
		out.Write(data)
		sum := crc32.NewIEEE()
		sum.Write([]byte(kind))
		sum.Write(data)
		out.Write(sum.Sum(nil))
	}
	header := make([]byte, 13)
	binary.BigEndian.PutUint32(header[0:], width)
	binary.BigEndian.PutUint32(header[4:], height)
	header[8] = 8 // 8 бит, серый, без чересстрочности
	chunk("IHDR", header)
	var compressed bytes.Buffer
	writer := zlib.NewWriter(&compressed)
	writer.Write([]byte{0, 0, 0})
	writer.Close()
	chunk("IDAT", compressed.Bytes())
	chunk("IEND", nil)
	return out.Bytes()
}

// allocated — сколько байт выделено за время f.
func allocated(f func()) uint64 {
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	f()
	runtime.ReadMemStats(&after)
	return after.TotalAlloc - before.TotalAlloc
}

// Огромная картинка (больше 40 Мп по заголовку) пропускается без полного декодирования; битая — без паники.
func TestPhotoURLsSkipsHugeAndBroken(t *testing.T) {
	huge := pngHeader(t, 8000, 6000) // 48 Мп
	if config, _, err := image.DecodeConfig(bytes.NewReader(huge)); err != nil || config.Width != 8000 || config.Height != 6000 {
		t.Fatalf("заголовок не читается: %+v %v", config, err)
	}
	// Контроль измерения: картинка до 40 Мп декодируется — память под неё выделяется (2000×2000 = 4 МБ).
	small := pngHeader(t, 2000, 2000)
	if got := allocated(func() { photoURLs(context.Background(), map[int][]byte{2: small}, []int{2}) }); got < 4_000_000 {
		t.Fatalf("контроль: выделено %d байт — измерение не работает", got)
	}
	var urls []string
	if got := allocated(func() { urls = photoURLs(context.Background(), map[int][]byte{2: huge}, []int{2}) }); got > 1<<20 {
		t.Errorf("огромная картинка декодировалась: выделено %d байт", got)
	}
	if len(urls) != 0 {
		t.Errorf("огромная картинка: %d фото", len(urls))
	}

	good := tinyPNG(t, blue, 3, 2)
	photos := map[int][]byte{2: huge, 3: []byte("не картинка"), 4: {0x89, 'P', 'N', 'G'}, 5: good, 6: nil}
	urls = photoURLs(context.Background(), photos, []int{2, 3, 4, 5, 6, 7})
	if len(urls) != 1 || !strings.HasPrefix(urls[0], "data:image/jpeg;base64,") {
		t.Errorf("из огромной, битых и одной хорошей: %d фото", len(urls))
	}

	// Контекст отменён — фото не готовятся.
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if urls := photoURLs(ctx, map[int][]byte{5: good}, []int{5}); len(urls) != 0 {
		t.Errorf("отменённый контекст: %d фото", len(urls))
	}
}

// Огромные, битые фото и отменённый контекст — модель не спрашивается; с одним хорошим фото — только оно.
func TestResolvePhotosSkipsBadPictures(t *testing.T) {
	huge, good := pngHeader(t, 8000, 6000), tinyPNG(t, blue, 3, 2)
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	for _, tc := range []struct {
		name   string
		ctx    context.Context
		photos map[int][]byte
		calls  int
		want   string // статус ячеек
	}{
		{"огромная", context.Background(), map[int][]byte{2: huge}, 0, StatusAsk},
		{"битая", context.Background(), map[int][]byte{2: []byte("не картинка"), 3: {0xff, 0xd8, 0xff}}, 0, StatusAsk},
		{"огромная и хорошая", context.Background(), map[int][]byte{2: huge, 3: good}, 1, StatusAI},
		{"отменённый контекст", canceled, map[int][]byte{2: good}, 0, StatusAsk},
	} {
		t.Run(tc.name, func(t *testing.T) {
			result := kindRows("заметка", 2)
			fakes, vision := visionFakes(photoReply("Кеды", true))
			used, problem := ResolvePhotos(tc.ctx, result, tc.photos, vision)
			if len(fakes[0].photoCalls) != tc.calls {
				t.Fatalf("запросов %d, ожидалось %d", len(fakes[0].photoCalls), tc.calls)
			}
			if tc.calls > 0 && len(fakes[0].photoCalls[0].Images) != 1 {
				t.Errorf("фото в запросе %d, ожидалось 1", len(fakes[0].photoCalls[0].Images))
			}
			if tc.calls == 0 && (len(used) != 0 || problem != "") {
				t.Errorf("used %v, problem %q", used, problem)
			}
			for _, row := range result.Rows {
				if got := row.Cells["kind"]; got.Status != tc.want || (tc.want == StatusAsk && (got.Note != "заметка" || len(got.Options) != 2)) {
					t.Errorf("строка %d: %+v", row.SourceRow, got)
				}
			}
		})
	}
}

type bookPicture struct {
	cell string
	file []byte
}

// pictureBook — xlsx на листе Sheet1: строки (первая — заголовок), объединения ячеек merge («K2:K4») и картинки по порядку.
func pictureBook(t *testing.T, rows [][]any, merge []string, pictures ...bookPicture) []byte {
	t.Helper()
	book := excelize.NewFile()
	defer book.Close()
	for r, row := range rows {
		cell, _ := excelize.CoordinatesToCellName(1, r+1)
		if err := book.SetSheetRow("Sheet1", cell, &row); err != nil {
			t.Fatal(err)
		}
	}
	for _, ref := range merge {
		from, to, _ := strings.Cut(ref, ":")
		if err := book.MergeCell("Sheet1", from, to); err != nil {
			t.Fatal(err)
		}
	}
	for _, picture := range pictures {
		if err := book.AddPictureFromBytes("Sheet1", picture.cell, &excelize.Picture{Extension: ".png", File: picture.file}); err != nil {
			t.Fatal(err)
		}
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

// Чужая картинка достаётся строке без своей, только если покрывает её целиком или стоит в объединённой ячейке с ней.
func TestPhotosCoveringAndMerged(t *testing.T) {
	more := []any{"S4", "BONAVI", "Кроссовки летние женские", "Ж", "Черный", "Текстиль", "Текстиль", "Резина", "36-40 (12221)", 8}
	rows := append(slices.Clone(colorBook), more, more)                                         // строки 2–6
	tall, edge, small := tinyPNG(t, red, 3, 65), tinyPNG(t, red, 3, 25), tinyPNG(t, blue, 3, 2) // строка — 20 px
	for _, tc := range []struct {
		name   string
		merge  []string
		pic    bookPicture
		withIt []int // строки с этим фото
	}{
		// 65 px от строки 2: строки 3 и 4 закрыты целиком, в строку 5 заходит на 5 px.
		{"высокая картинка", nil, bookPicture{"K2", tall}, []int{2, 3, 4}},
		// 25 px: в строку 3 заходит только краем.
		{"краем в соседнюю строку", nil, bookPicture{"K2", edge}, []int{2}},
		// Маленькая картинка в объединённой K2:K4 — фото всех трёх строк.
		{"объединённая ячейка", []string{"K2:K4"}, bookPicture{"K2", small}, []int{2, 3, 4}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data := pictureBook(t, rows, tc.merge, tc.pic)
			photos := Photos(bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "Sheet1")
			var got []int
			for row := 2; row <= 6; row++ {
				if photos[row] == nil {
					continue
				}
				if !bytes.Equal(photos[row], tc.pic.file) {
					t.Errorf("строка %d: чужое фото", row)
				}
				got = append(got, row)
			}
			if !slices.Equal(got, tc.withIt) {
				t.Errorf("строки с фото %v, ожидалось %v", got, tc.withIt)
			}
		})
	}
}

// Фото смотрят только включённые и настроенные слоты с зрением: нет работающего текстового ИИ — фото не смотрим.
func TestServicePhotosNeedWorkingSlot(t *testing.T) {
	// Разбор: вид обуви — вопрос с вариантами (kindUnsure), по фото его смотрит слот с зрением.
	data := photoBook(t, kindBook, map[string][]byte{"K2": tinyPNG(t, blue, 3, 2)})
	rows := []Row{shoeRow(2, map[string]Cell{"color": {Source: "蓝色", Value: "Синий", Status: StatusFixed, By: ByHuman}})}
	// reply — при разборе (items нет) вид под вопросом, при проверке — замечание по цвету.
	reply := func(items []checkItem) (string, error) {
		if items == nil {
			return kindUnsure, nil
		}
		return remarksReply(map[string]any{"id": 1, "field": "color", "text": "в файле 蓝色", "suggestion": "Голубой"}), nil
	}
	for _, tc := range []struct {
		name                     string
		settings                 map[string]string
		first, second            *fakeModel
		processCalls, checkCalls int
	}{
		{"оба включены, ни один не настроен", nil,
			&fakeModel{name: "f", vision: true}, &fakeModel{name: "s", vision: true}, 0, 0},
		{"настроен только слот без зрения", nil,
			&fakeModel{name: "f", configured: true}, &fakeModel{name: "s", vision: true}, 0, 0},
		{"слот с зрением выключен переключателем", map[string]string{"marking_ai_second_enabled": "false"},
			&fakeModel{name: "f", configured: true}, &fakeModel{name: "s", configured: true, vision: true}, 0, 0},
		{"контроль: слот с зрением включён и настроен", nil,
			&fakeModel{name: "f", configured: true}, &fakeModel{name: "s", configured: true, vision: true}, 1, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, model := range []*fakeModel{tc.first, tc.second} {
				model.photo, model.check = photoReply("Кеды", true), reply
			}
			svc := fakeService(&memoryRepository{settings: tc.settings}, tc.first, tc.second)
			response, err := svc.Process(context.Background(), bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "")
			if err != nil {
				t.Fatal(err)
			}
			if got := tc.first.photoCount() + tc.second.photoCount(); got != tc.processCalls {
				t.Errorf("разбор: запросов по фото %d, ожидалось %d", got, tc.processCalls)
			}
			if tc.processCalls == 0 {
				if cell := response.Rows[0].Cells["kind"]; cell.Status != StatusAsk {
					t.Errorf("разбор: вид %+v", cell)
				}
			}

			tc.first.photoCalls, tc.second.photoCalls = nil, nil
			_, err = svc.Check(context.Background(), rows, bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "Sheet1")
			var validation *service.ValidationError
			if err != nil && !errors.As(err, &validation) {
				t.Fatal(err)
			}
			if got := tc.first.photoCount() + tc.second.photoCount(); got != tc.checkCalls {
				t.Errorf("проверка: запросов по фото %d, ожидалось %d", got, tc.checkCalls)
			}
		})
	}
}

// Проверка: .xlsx без листа — фото не смотрим, причина в ai.error.
func TestServiceCheckPhotosWithoutSheet(t *testing.T) {
	data := photoBook(t, colorBook, map[string][]byte{"K2": tinyPNG(t, blue, 3, 2)})
	rows := []Row{shoeRow(2, map[string]Cell{"color": {Source: "蓝色", Value: "Синий", Status: StatusFixed, By: ByHuman}})}
	first := &fakeModel{name: "first", configured: true, vision: true, photo: photoReply("Голубой", true),
		check: func([]checkItem) (string, error) {
			return remarksReply(map[string]any{"id": 1, "field": "color", "text": "в файле 蓝色", "suggestion": "Голубой"}), nil
		}}
	response, err := fakeService(&memoryRepository{}, first, &fakeModel{name: "second"}).
		Check(context.Background(), rows, bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "")
	if err != nil {
		t.Fatal(err)
	}
	if first.photoCount() != 0 || !strings.Contains(response.AI.Error, "не указан лист") {
		t.Errorf("запросов по фото %d, ai %+v", first.photoCount(), response.AI)
	}
	if remarkText(response.Remarks) != "[2]|color|в файле 蓝色|Голубой|false" {
		t.Errorf("замечания %s", remarkText(response.Remarks))
	}
}

// Общий срок истёк к началу запроса: ответ без паники, спорное — вопросом, фото не смотрим, в ai.error — про срок.
func TestServiceDeadline(t *testing.T) {
	expired := func() (context.Context, context.CancelFunc) {
		return context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	}
	data := photoBook(t, colorBook, map[string][]byte{"K2": tinyPNG(t, blue, 3, 2)})
	newSlots := func() (*fakeModel, *fakeModel) {
		check := func([]checkItem) (string, error) {
			return remarksReply(map[string]any{"id": 1, "field": "color", "text": "в файле 蓝色", "suggestion": "Голубой"}), nil
		}
		return &fakeModel{name: "first", configured: true, vision: true, photo: photoReply("Синий", true), check: check},
			&fakeModel{name: "second", configured: true, vision: true, photo: photoReply("Синий", true), check: check}
	}

	t.Run("разбор", func(t *testing.T) {
		ctx, cancel := expired()
		defer cancel()
		first, second := newSlots()
		response, err := fakeService(&memoryRepository{}, first, second).Process(ctx, bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "")
		if err != nil {
			t.Fatal(err)
		}
		if got := first.photoCount() + second.photoCount(); got != 0 {
			t.Errorf("запросов по фото %d", got)
		}
		for _, row := range response.Rows {
			if row.SourceRow == 3 { // «Черный» решил словарь
				continue
			}
			if cell := row.Cells["color"]; cell.Status != StatusAsk || !slices.Equal(cell.Options, []string{"Синий", "Голубой"}) {
				t.Errorf("строка %d: %+v", row.SourceRow, cell)
			}
		}
		if !strings.Contains(response.AI.Error, "срок") {
			t.Errorf("ai %+v", response.AI)
		}
	})

	t.Run("проверка", func(t *testing.T) {
		ctx, cancel := expired()
		defer cancel()
		first, second := newSlots()
		rows := []Row{shoeRow(2, map[string]Cell{"color": {Source: "蓝色", Value: "Синий", Status: StatusFixed, By: ByHuman}})}
		response, err := fakeService(&memoryRepository{}, first, second).Check(ctx, rows, bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "Sheet1")
		if err != nil {
			t.Fatal(err)
		}
		if got := first.photoCount() + second.photoCount(); got != 0 || !strings.Contains(response.AI.Error, "срок") || response.Remarks == nil {
			t.Errorf("запросов по фото %d, ответ %+v", got, response)
		}
	})
}
