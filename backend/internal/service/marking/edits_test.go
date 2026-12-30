package marking

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"image"
	pixel "image/color"
	"image/jpeg"
	"math"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
)

// rowEditFiles — kindFiles с записью проверки, статусов и просьб без условий (гонки и права — в тестах http).
type rowEditFiles struct {
	*kindFiles
	remarks *[]Remark // замечания последней записи таблицы; nil — не писались
}

func (r rowEditFiles) SaveMarkingTable(ctx context.Context, in *repository.MarkingFile, withRemarks, unsent bool) error {
	*r.remarks = nil
	if withRemarks {
		if err := json.Unmarshal(in.Remarks, r.remarks); err != nil {
			return err
		}
	}
	if err := r.kindFiles.SaveMarkingTable(ctx, in, withRemarks, unsent); err != nil {
		return err
	}
	r.file.CheckedCount = in.CheckedCount
	r.setCheckedRows(in)
	return nil
}

// setCheckedRows — как в репозитории: отпечатки и число проверенных пишутся, только если в записи in они есть.
func (r rowEditFiles) setCheckedRows(in *repository.MarkingFile) {
	if len(in.CheckedRows) > 0 && string(in.CheckedRows) != "null" {
		r.file.CheckedRows, r.file.CheckedCount = in.CheckedRows, in.CheckedCount
	}
}

func (r rowEditFiles) SaveMarkingStages(_ context.Context, in *repository.MarkingFile, _ time.Time, _ []int, _ []repository.MarkingCode, _ ...repository.MarkingWriteoff) error {
	r.store(in)
	return nil
}

func (r rowEditFiles) SaveMarkingRowsRequest(_ context.Context, in *repository.MarkingFile, _ bool) error {
	r.store(in)
	return nil
}

func (r rowEditFiles) SaveMarkingCheck(_ context.Context, in *repository.MarkingFile) error {
	r.file.Remarks, r.file.RemarkCount, r.file.CheckCount, r.file.CheckAI = in.Remarks, in.RemarkCount, in.CheckCount, in.CheckAI
	r.file.CheckedRows, r.file.CheckedCount, r.file.CheckedAt = in.CheckedRows, in.CheckedCount, new(time.Now())
	return nil
}

func (r rowEditFiles) store(in *repository.MarkingFile) {
	r.file.TableRows, r.file.RowCount, r.file.ReadyCount, r.file.AskCount = in.TableRows, in.RowCount, in.ReadyCount, in.AskCount
	r.file.RowsAsked, r.file.RowsNote, r.file.EditOpenCount = in.RowsAsked, in.RowsNote, in.EditOpenCount
	r.setCheckedRows(in)
	r.saves++
}

// rowEditService — сервис с отправленным заказом 1 клиента 1 из строк rows; first — первый слот ИИ.
func rowEditService(t *testing.T, rows []Row, book []byte, first *fakeModel) (*Service, rowEditFiles) {
	t.Helper()
	svc, kinds := kindService(t, rows, book, first, &fakeModel{name: "second"})
	kinds.file.CreatedBy, kinds.file.HolderID, kinds.file.CreatedByRole = new(int64(1)), new(int64(1)), repository.RoleClient
	kinds.file.SentCount, kinds.file.RowCount = len(rows), len(rows)
	files := rowEditFiles{kinds, new([]Remark)}
	svc.files = files
	return svc, files
}

// opened — строка row, открытая владельцу для правки.
func opened(row Row) Row {
	row.Edit = EditOpen
	return row
}

// Счётчики заказа для сотрудника: вопросы строки на правке не в счёт (отвечает владелец), сама она готова; владельцу
// (clientCounts) — в счёт. Просьбы и открытые строки считаются отдельно.
func TestSetRowsEditCounts(t *testing.T) {
	ask := map[string]Cell{"color": {Status: StatusAsk}, "brand": {Status: StatusAsk}}
	asked, refused := shoeRow(4, nil), shoeRow(5, ask)
	asked.Edit, refused.Edit = EditAsked, EditRefused
	rows := []Row{shoeRow(1, ask), opened(shoeRow(2, ask)), opened(shoeRow(3, nil)), asked, refused}
	file := repository.MarkingFile{Remarks: repository.JSON("[]")}
	if err := setRows(&file, rows); err != nil {
		t.Fatal(err)
	}
	if file.RowCount != 5 || file.AskCount != 4 || file.ReadyCount != 3 || file.EditAskedCount != 1 || file.EditOpenCount != 2 {
		t.Errorf("строк %d, вопросов %d, готово %d, просьб %d, открыто %d", file.RowCount, file.AskCount, file.ReadyCount, file.EditAskedCount, file.EditOpenCount)
	}
	ready, asks, _, _, err := clientCounts(file, rows)
	if err != nil || asks != 6 || ready != 2 {
		t.Errorf("владельцу: готово %d, вопросов %d, %v", ready, asks, err)
	}
}

// «Заполнить по правилу»: пустое наименование строки на правке не мешает, обычной — по-прежнему ошибка.
func TestApplyFileRulesOpenRow(t *testing.T) {
	rows := buttonRows("Ботинки", "")
	svc, files := rowEditService(t, rows, nil, sonnet(nil))
	_, err := svc.ApplyFileRules(t.Context(), 1)
	var validation *service.ValidationError
	if !errors.As(err, &validation) || validation.Message != "Впишите наименование: пустых строк — 1" || files.file.RulesAppliedAt != nil {
		t.Errorf("обычная строка: %v", err)
	}
	rows[1] = opened(rows[1])
	svc, files = rowEditService(t, rows, nil, sonnet(nil))
	view, err := svc.ApplyFileRules(t.Context(), 1)
	if err != nil {
		t.Fatal(err)
	}
	if !view.RulesApplied || files.file.RulesAppliedAt == nil || view.Rows[0].Cells["tnved"].Value != "36: 6403911100; 38: 6403911800" {
		t.Errorf("строка на правке: %+v", view.Rows[0].Cells["tnved"])
	}
}

// «Оценить по фото»: строка на правке в запрос не идёт и не меняется, даже если её открыли, пока шла оценка. Фото добавленной
// строки — загруженное, а картинка Excel под тем же номером — чужая: без своего фото строку не оценивают.
func TestPhotoKindsOpenRow(t *testing.T) {
	book := kindPhotos(t, map[int][]byte{2: tinyPNG(t, red, 3, 2), 3: tinyPNG(t, red, 3, 3), 4: tinyPNG(t, red, 3, 4)})
	model := sonnet(map[string]string{"Обувь А": "Кеды|true", "Обувь Б": "Кеды|true", "Обувь В": "Кеды|true"})
	added := kindRow(4, kindAskCell("Обувь В"))
	added.Added = true
	svc, files := rowEditService(t, []Row{kindRow(2, kindAskCell("Обувь А")), opened(kindRow(3, kindAskCell("Обувь Б"))), added}, book, model)
	kinds := func() (out []string) {
		t.Helper()
		if _, err := svc.PhotoKinds(t.Context(), 1); err != nil {
			t.Fatal(err)
		}
		rows, err := fileRows(files.file)
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range rows {
			out = append(out, row.Cells["kind"].Value)
		}
		return out
	}
	if got := kinds(); !slices.Equal(got, []string{"Кеды", "", ""}) || len(model.photoCalls) != 1 || len(model.photoCalls[0].Images) != 1 {
		t.Fatalf("без своего фото: %q, запросов %d", got, len(model.photoCalls))
	}
	uploaded := tinyPNG(t, red, 5, 5)
	if err := svc.SetRowPhoto(t.Context(), 1, 4, uploaded, false); err != nil {
		t.Fatal(err)
	}
	if got := kinds(); !slices.Equal(got, []string{"Кеды", "", "Кеды"}) {
		t.Errorf("с загруженным фото: %q", got)
	}
	photo, err := svc.FilePhoto(t.Context(), 1, 4)
	if err != nil {
		t.Fatal(err)
	}
	if size := decodeJPEG(t, photo).Bounds().Size(); size != image.Pt(5, 5) { // картинка Excel под этим номером — 3×4
		t.Errorf("фото строки 4 — не загруженное: %v", size)
	}

	// Строку 3 открыли владельцу, пока модель отвечала.
	model = sonnet(map[string]string{"Обувь А": "Кеды|true"})
	svc, files = rowEditService(t, []Row{kindRow(2, kindAskCell("Обувь А")), kindRow(3, kindAskCell("Обувь А"))},
		kindPhotos(t, map[int][]byte{2: uploaded, 3: uploaded}), model)
	answer := model.photo
	model.photo = func(ask photoAsk) (string, error) {
		files.file.TableRows, _ = json.Marshal([]Row{kindRow(2, kindAskCell("Обувь А")), opened(kindRow(3, kindAskCell("Обувь А")))})
		return answer(ask)
	}
	if got := kinds(); !slices.Equal(got, []string{"Кеды", ""}) {
		t.Errorf("открыли во время оценки: %q", got)
	}
}

// Проверка владельца в отправленном заказе — только открытых строк, итог сливается с прежним: замечания и отпечатки остальных
// строк, число проверенных. То, что импортёр сделал, пока шла проверка (разобрал замечание, удалил строку), не отменяется.
func TestCheckFileMerge(t *testing.T) {
	kind := func(source string) map[string]Cell {
		return map[string]Cell{"kind": {Source: source, Value: "Кроссовки", Status: StatusFixed}}
	}
	table := []Row{shoeRow(2, kind("А")), opened(shoeRow(3, kind("Б"))), shoeRow(4, kind("В")), opened(shoeRow(5, kind("Г")))}
	model := &fakeModel{name: "checker", configured: true}
	svc, files := rowEditService(t, table, nil, model)
	const common, closed = `{"rows":[2,3],"field":"color","text":"общее"}`, `{"rows":[4],"field":"brand","text":"закрытая"}`
	files.file.Remarks = repository.JSON(`[` + common + `,` + closed + `,{"rows":[2],"field":"brand","text":"разберут"}]`)
	files.file.RemarkCount, files.file.CheckCount, files.file.CheckedAt = 3, 9, new(time.Now())
	files.file.CheckedRows = repository.JSON(`{"2":"старый","s2":"старый","3":"старый","s3":"старый"}`)
	asked := 0
	model.check = func(items []checkItem) (string, error) {
		asked += len(items)
		files.file.Remarks = repository.JSON(`[` + common + `,` + closed + `]`)
		files.file.TableRows, _ = json.Marshal(table[:3])
		return remarksReply(map[string]any{"id": 1, "field": "usage", "text": "новое"}, map[string]any{"id": 2, "field": "usage", "text": "новое"}), nil
	}
	response, err := svc.CheckFile(t.Context(), 1, true)
	if err != nil {
		t.Fatal(err)
	}
	if asked != 2 {
		t.Errorf("проверено сочетаний %d, открытых строк 2", asked)
	}
	var saved []Remark
	if err := json.Unmarshal(files.file.Remarks, &saved); err != nil {
		t.Fatal(err)
	}
	const want = "[2]|color|общее||false\n[4]|brand|закрытая||false\n[3]|usage|новое||false"
	if got := remarkText(saved); got != want || files.file.RemarkCount != 3 {
		t.Errorf("замечания (%d):\n%s\nждали:\n%s", files.file.RemarkCount, got, want)
	}
	if got := remarkText(response.Remarks); got != want || response.Checked != 9 {
		t.Errorf("ответ: проверено %d, замечания:\n%s", response.Checked, got)
	}
	prints, err := checkPrints(files.file.CheckedRows)
	if err != nil {
		t.Fatal(err)
	}
	if prints["s2"] != "старый" || prints["s3"] != "*" || prints["3"] == "старый" {
		t.Errorf("отпечатки: %v", prints)
	}

	// Сотрудник проверяет всю таблицу; клиент без открытых строк — ConflictError.
	asked = 0
	model.check = func(items []checkItem) (string, error) { asked += len(items); return remarksReply(), nil }
	if _, err := svc.CheckFile(t.Context(), 1, false); err != nil || asked != 3 || string(files.file.Remarks) != "[]" {
		t.Errorf("сотрудник: %v, сочетаний %d, замечания %s", err, asked, files.file.Remarks)
	}
	files.file.TableRows, _ = json.Marshal([]Row{shoeRow(2, nil)})
	_, err = svc.CheckFile(t.Context(), 1, true)
	var conflict *ConflictError
	if !errors.As(err, &conflict) {
		t.Errorf("без открытых строк: %v", err)
	}
}

// Замечания, которые присылает владелец отправленного заказа, — только по открытым строкам: по закрытым ни снять, ни добавить;
// замечания скрытых от него полей остаются.
func TestSaveFileSentRemarks(t *testing.T) {
	rows := []Row{shoeRow(2, nil), opened(shoeRow(3, nil))}
	svc, files := rowEditService(t, rows, nil, sonnet(nil))
	files.file.Remarks = repository.JSON(`[{"rows":[2,3],"field":"color","text":"общее"},{"rows":[2,3],"field":"tnved","text":"скрытое"}]`)
	sent := []Remark{{Rows: []int{2, 3}, Field: "brand", Text: "своё"}, {Field: "brand", Text: "без строк"}, {Rows: []int{3}, Field: "tnved", Text: "чужое поле"}}
	if _, _, err := svc.SaveFile(t.Context(), 1, "Sheet1", rows, &sent, true); err != nil {
		t.Fatal(err)
	}
	const want = "[3]|brand|своё||false\n[2]|color|общее||false\n[2 3]|tnved|скрытое||false"
	if got := remarkText(*files.remarks); got != want {
		t.Errorf("замечания:\n%s\nждали:\n%s", got, want)
	}

	// Открытых строк уже нет (отправил из другой вкладки между проверкой доступа и чтением) — отказ, даже без правок.
	files.file.TableRows, _ = json.Marshal([]Row{shoeRow(2, nil), shoeRow(3, nil)})
	saves := files.saves
	_, _, err := svc.SaveFile(t.Context(), 1, "Sheet1", []Row{shoeRow(2, nil), shoeRow(3, nil)}, nil, true)
	var conflict *ConflictError
	if !errors.As(err, &conflict) || conflict.Message != "Заказ на модерации: изменения недоступны" || files.saves != saves {
		t.Errorf("без открытых строк: %v, записей %d", err, files.saves-saves)
	}
}

// Больше 5000 строк не бывает: и своя новая строка, и строки по просьбе (таблица выросла после неё) — ошибка проверки, ничего не
// записано. Номер новой строки — за наибольшим, а не за последним.
func TestAppendRowsLimit(t *testing.T) {
	table := make([]Row, 4999)
	for i := range table {
		table[i] = Row{SourceRow: i + 2, Cells: map[string]Cell{}}
	}
	table[0].SourceRow = 9000
	svc, files := rowEditService(t, table, nil, sonnet(nil))
	files.file.RowsAsked = 2
	limit := func(name string, err error) {
		t.Helper()
		var validation *service.ValidationError
		if !errors.As(err, &validation) || validation.Message != "Слишком много строк: больше 5000" {
			t.Errorf("%s: %v", name, err)
		}
	}
	_, err := svc.DecideRows(t.Context(), 1, true, "")
	limit("строк станет 5001", err)
	if files.saves != 0 || files.file.RowsAsked != 2 {
		t.Errorf("отказ записан: %d", files.saves)
	}
	view, err := svc.AddRow(t.Context(), 1, false)
	if err != nil || len(view.Rows) != 5000 || view.Rows[4999].SourceRow != 9001 {
		t.Fatalf("строка 5000: %v", err)
	}
	_, err = svc.AddRow(t.Context(), 1, false)
	limit("строка 5001", err)
	// Заказ отправили между проверкой доступа и чтением — клиенту отказ и на уровне сервиса.
	_, err = svc.AddRow(t.Context(), 1, true)
	var conflict *ConflictError
	if !errors.As(err, &conflict) || files.saves != 1 {
		t.Errorf("клиент в отправленном заказе: %v, записей %d", err, files.saves)
	}
}

// Картинка, которую опасно декодировать (много пикселей при малом файле), и сбой хранилища: ошибка, прежнее фото строки цело.
func TestSetRowPhotoRefuses(t *testing.T) {
	added := opened(shoeRow(2, nil))
	added.Added = true
	svc, files := rowEditService(t, []Row{added}, nil, sonnet(nil))
	err := svc.SetRowPhoto(t.Context(), 1, 2, pngHeader(t, 10_000, 4_001), true)
	var validation *service.ValidationError
	if !errors.As(err, &validation) || validation.Field != "photo" || validation.Message != "Картинка слишком большая" || files.saves != 0 {
		t.Errorf("огромная: %v", err)
	}
	// Ровно предел размера — не «слишком большая»: дальше картинку читают, а в этом PNG только заголовок.
	err = svc.SetRowPhoto(t.Context(), 1, 2, pngHeader(t, 10_000, 4_000), true)
	if !errors.As(err, &validation) || validation.Message != "Нужна картинка JPG или PNG" || files.saves != 0 {
		t.Errorf("ровно предел, испорченная: %v, записей %d", err, files.saves)
	}
	if err := svc.SetRowPhoto(t.Context(), 1, 2, tinyPNG(t, red, 40, 30), true); err != nil || files.saves != 1 {
		t.Fatalf("настоящая: %v, записей %d", err, files.saves)
	}
	before := string(files.file.TableRows)
	broken := errors.New("R2 недоступен")
	svc.sources = photostore.NewFailing(broken)
	if err := svc.SetRowPhoto(t.Context(), 1, 2, tinyPNG(t, red, 3, 3), true); !errors.Is(err, broken) || files.saves != 1 ||
		string(files.file.TableRows) != before || !strings.Contains(before, `"photo":"marking/1-`) {
		t.Errorf("сбой хранилища: %v, записей %d", err, files.saves)
	}
}

// decodeJPEG — картинка data; не JPEG — тест падает.
func decodeJPEG(t *testing.T, data []byte) image.Image {
	t.Helper()
	img, err := jpeg.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("не JPEG: %v", err)
	}
	return img
}

// near — цвет точки x, y картинки img близок к want (JPEG сжат с потерями).
func near(img image.Image, x, y int, want pixel.RGBA) bool {
	r, g, b, _ := img.At(x, y).RGBA()
	off := func(got uint32, want uint8) bool { return math.Abs(float64(got>>8)-float64(want)) > 12 }
	return !off(r, want.R) && !off(g, want.G) && !off(b, want.B)
}

// Фото в хранилище — JPEG не больше 1600 px по большей стороне; маленькое не увеличивается, прозрачное — на белом.
func TestStoredJPEG(t *testing.T) {
	stored := func(data []byte) image.Image {
		t.Helper()
		out, err := storedJPEG(data)
		if err != nil {
			t.Fatal(err)
		}
		return decodeJPEG(t, out)
	}
	for _, tc := range []struct{ width, height, wantWidth, wantHeight int }{
		{3000, 1000, 1600, 533}, {1000, 3000, 533, 1600}, {1601, 10, 1600, 9}, {1600, 10, 1600, 10}, {40, 30, 40, 30}, {1, 1, 1, 1},
	} {
		img := stored(tinyPNG(t, red, tc.width, tc.height))
		if size := img.Bounds().Size(); size != image.Pt(tc.wantWidth, tc.wantHeight) || !near(img, 0, 0, red) {
			t.Errorf("%d×%d: стало %v, ждали %d×%d", tc.width, tc.height, size, tc.wantWidth, tc.wantHeight)
		}
	}
	if img := stored(tinyPNG(t, pixel.RGBA{}, 20, 20)); !near(img, 10, 10, pixel.RGBA{0xff, 0xff, 0xff, 0xff}) {
		t.Errorf("прозрачный PNG: фон %v", img.At(10, 10))
	}
	var validation *service.ValidationError
	if _, err := storedJPEG([]byte("не картинка")); !errors.As(err, &validation) {
		t.Errorf("не картинка: %v", err)
	}
}

// exifTIFF — содержимое EXIF: запись о другом теге и Orientation value; порядок байт order.
func exifTIFF(order binary.AppendByteOrder, value uint16) []byte {
	out := []byte("MM")
	if order == binary.AppendByteOrder(binary.LittleEndian) {
		out = []byte("II")
	}
	out = order.AppendUint32(order.AppendUint16(out, 42), 8)
	out = order.AppendUint16(out, 2)
	entry := func(tag, value uint16) { // SHORT, одно значение в начале четырёх байт
		out = order.AppendUint16(order.AppendUint32(order.AppendUint16(order.AppendUint16(out, tag), 3), 1), value)
		out = append(out, 0, 0)
	}
	entry(0x0100, 5)
	entry(0x0112, value)
	return order.AppendUint32(out, 0)
}

// app1 — сегмент JPEG APP1 с содержимым content.
func app1(content string) []byte {
	return append(binary.BigEndian.AppendUint16([]byte{0xFF, 0xE1}, uint16(len(content)+2)), content...)
}

// withSegments — JPEG data с сегментами segments сразу после начала файла.
func withSegments(data []byte, segments ...[]byte) []byte {
	return slices.Concat(data[:2], slices.Concat(segments...), data[2:])
}

// halves — картинка: левая половина красная, правая синяя.
func halves(width, height int) image.Image {
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			fill := red
			if x >= width/2 {
				fill = blue
			}
			img.SetRGBA(x, y, fill)
		}
	}
	return img
}

func encodeJPEG(t *testing.T, img image.Image) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := jpeg.Encode(&out, img, nil); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// Метка EXIF Orientation: оба порядка байт, не первый сегмент; нет её или данные испорчены — 1, без паники.
func TestExifOrientation(t *testing.T) {
	plain := encodeJPEG(t, halves(4, 2))
	exif := func(tiff []byte) []byte { return app1("Exif\x00\x00" + string(tiff)) }
	big, little := exifTIFF(binary.BigEndian, 6), exifTIFF(binary.LittleEndian, 8)
	patched := func(at int, value ...byte) []byte {
		return slices.Replace(slices.Clone(big), at, at+len(value), value...)
	}
	xmp := app1("http://ns.adobe.com/xap/1.0/\x00<x/>")
	segment := exif(big)
	for _, tc := range []struct {
		name string
		data []byte
		want int
	}{
		{"MM", withSegments(plain, exif(big)), 6},
		{"II", withSegments(plain, exif(little)), 8},
		{"XMP перед EXIF", withSegments(plain, xmp, exif(big)), 6},
		{"заполнение перед маркером", withSegments(plain, []byte{0xFF, 0xFF}, exif(big)), 6},
		{"только XMP", withSegments(plain, xmp), 1},
		{"без EXIF", plain, 1},
		{"PNG", tinyPNG(t, red, 3, 2), 1},
		{"пусто", nil, 1},
		{"значение 0", withSegments(plain, exif(exifTIFF(binary.BigEndian, 0))), 1},
		{"значение 9", withSegments(plain, exif(exifTIFF(binary.LittleEndian, 9))), 1},
		{"значение 1", withSegments(plain, exif(exifTIFF(binary.BigEndian, 1))), 1},
		{"тега нет", withSegments(plain, exif(patched(22, 0x01, 0x13))), 1},
		{"порядок байт неизвестен", withSegments(plain, exif(patched(0, 'X', 'X'))), 1},
		{"каталог за концом данных", withSegments(plain, exif(patched(4, 0, 0, 1, 0))), 1},
		{"каталог по наибольшему смещению", withSegments(plain, exif(patched(4, 0xFF, 0xFF, 0xFF, 0xFF))), 1},
		{"записей больше, чем есть", withSegments(plain, exif(patched(8, 0xFF, 0xFF, 0x01, 0x00)[:22])), 1},
		{"сегмент обрезан", append(slices.Clone(plain[:2]), segment[:len(segment)-10]...), 1},
		{"длина сегмента меньше двух", append(slices.Clone(plain[:2]), 0xFF, 0xE1, 0, 1, 0, 0), 1},
		{"EXIF без содержимого", withSegments(plain, exif(nil)), 1},
	} {
		if got := exifOrientation(tc.data); got != tc.want {
			t.Errorf("%s: %d, ждали %d", tc.name, got, tc.want)
		}
	}
	// Файл, оборванный в любом месте: паники нет, метка — либо верная, либо 1.
	whole := withSegments(plain, xmp, segment)
	for n := range whole {
		if got := exifOrientation(whole[:n]); got != 1 && got != 6 {
			t.Fatalf("оборван на %d: %d", n, got)
		}
	}
	for n := range big {
		if got := tiffOrientation(big[:n]); got != 1 && got != 6 {
			t.Fatalf("EXIF оборван на %d: %d", n, got)
		}
	}
}

// Поворот по каждой метке EXIF: точки картинки abc/def, начало координат не в нуле.
func TestOriented(t *testing.T) {
	src := image.NewGray(image.Rect(5, 7, 8, 9))
	copy(src.Pix, "abcdef")
	for orientation, want := range map[int]string{
		1: "abc/def", 2: "cba/fed", 3: "fed/cba", 4: "def/abc",
		5: "ad/be/cf", 6: "da/eb/fc", 7: "fc/eb/da", 8: "cf/be/ad",
	} {
		img := oriented(src, orientation)
		if img.Bounds().Min != (image.Point{}) {
			t.Errorf("метка %d: %v", orientation, img.Bounds())
		}
		var lines []string
		for y := range img.Bounds().Dy() {
			line := ""
			for x := range img.Bounds().Dx() {
				r, _, _, _ := img.At(x, y).RGBA()
				line += string(rune(r >> 8))
			}
			lines = append(lines, line)
		}
		if got := strings.Join(lines, "/"); got != want {
			t.Errorf("метка %d: %s, ждали %s", orientation, got, want)
		}
	}
}

// Снимок с телефона лежит в хранилище уже повёрнутым и уменьшенным; без метки — как был.
func TestStoredJPEGOrientation(t *testing.T) {
	photo := encodeJPEG(t, halves(2000, 1000))
	for _, tc := range []struct {
		name                string
		data                []byte
		size, onRed, onBlue image.Point
	}{
		{"без метки", photo, image.Pt(1600, 800), image.Pt(100, 400), image.Pt(1500, 400)},
		{"метка 6", withSegments(photo, app1("Exif\x00\x00"+string(exifTIFF(binary.BigEndian, 6)))), image.Pt(800, 1600), image.Pt(400, 100), image.Pt(400, 1500)},
		{"метка 8", withSegments(photo, app1("Exif\x00\x00"+string(exifTIFF(binary.LittleEndian, 8)))), image.Pt(800, 1600), image.Pt(400, 1500), image.Pt(400, 100)},
	} {
		out, err := storedJPEG(tc.data)
		if err != nil {
			t.Fatal(err)
		}
		img := decodeJPEG(t, out)
		if img.Bounds().Size() != tc.size || !near(img, tc.onRed.X, tc.onRed.Y, red) || !near(img, tc.onBlue.X, tc.onBlue.Y, blue) {
			t.Errorf("%s: %v, красное %v, синее %v", tc.name, img.Bounds().Size(), img.At(tc.onRed.X, tc.onRed.Y), img.At(tc.onBlue.X, tc.onBlue.Y))
		}
		if exifOrientation(out) != 1 {
			t.Errorf("%s: метка осталась, браузер повернёт второй раз", tc.name)
		}
	}
}
