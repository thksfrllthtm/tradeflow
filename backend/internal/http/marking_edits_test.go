package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/jpeg"
	"image/png"
	"maps"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
	"github.com/xuri/excelize/v2"
)

// editOrder — отправленный заказ id клиента 1 (client), который ведёт импортер 2 (importer): правка строк, новые строки, фото.
type editOrder struct {
	t                *testing.T
	repo             *markingRepository
	id               int64
	client, importer *Server
}

func newEditOrder(t *testing.T, repo *markingRepository, id int64) editOrder {
	return editOrder{t: t, repo: repo, id: id, client: withChecker(as(repo, 1, repo.users[1].Role), repo), importer: as(repo, 2, repository.RoleImporter)}
}

// send — запрос path заказа от server: код — code, в теле есть want. Отказ (400 и больше) не должен ничего записать.
func (o editOrder) send(name string, server *Server, method, path, body string, code int, want string) string {
	o.t.Helper()
	return o.check(name, code, want, func() *httptest.ResponseRecorder { return markingSend(server, method, markingPath(o.id)+path, body) })
}

func (o editOrder) check(name string, code int, want string, request func() *httptest.ResponseRecorder) string {
	o.t.Helper()
	before, codes := *o.repo.files[o.id], slices.Clone(o.repo.codes)
	response := request()
	text := response.Body.String()
	if response.Code != code || !strings.Contains(text, want) {
		o.t.Fatalf("%s: %d %.500s, ждали %d %q", name, response.Code, text, code, want)
	}
	if code >= http.StatusBadRequest && (!reflectEqualFile(before, *o.repo.files[o.id]) || !slices.Equal(codes, o.repo.codes)) {
		o.t.Errorf("%s: отказ, а заказ записан", name)
	}
	return text
}

// openRow — клиент просит изменить строку row, импортер разрешает.
func (o editOrder) openRow(row int) {
	o.t.Helper()
	path := "/rows/" + strconv.Itoa(row)
	o.send("просьба", o.client, http.MethodPost, path+"/edit-request", "", http.StatusOK, `"edit":"asked"`)
	o.send("разрешение", o.importer, http.MethodPost, path+"/edit-decision", `{"allow":true}`, http.StatusOK, `"edit":"open"`)
}

// view — файл заказа, как его видит server.
func (o editOrder) view(server *Server) marksResponse {
	o.t.Helper()
	return decodeMarks(o.t, markingGet(server, markingPath(o.id)))
}

// item — строка заказа в списке server.
func (o editOrder) item(server *Server) repository.MarkingFileSummary {
	o.t.Helper()
	for _, item := range markingList(o.t, server) {
		if item.ID == o.id {
			return item
		}
	}
	o.t.Fatalf("заказа %d нет в списке", o.id)
	return repository.MarkingFileSummary{}
}

// photo — загрузка фото data к строке row (nil — запрос без файла).
func (o editOrder) photo(name string, server *Server, row int, data []byte, code int, want string) {
	o.t.Helper()
	o.check(name, code, want, func() *httptest.ResponseRecorder { return o.upload(server, row, data) })
}

// upload — запрос загрузки фото data к строке row (nil — без файла), без проверки ответа.
func (o editOrder) upload(server *Server, row int, data []byte) *httptest.ResponseRecorder {
	o.t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	if data != nil {
		part, err := writer.CreateFormFile("photo", "фото.png")
		if err != nil {
			o.t.Fatal(err)
		}
		part.Write(data)
	}
	writer.Close()
	request := httptest.NewRequest(http.MethodPost, markingPath(o.id)+"/rows/"+strconv.Itoa(row)+"/photo", &body)
	request.Header.Set("Content-Type", writer.FormDataContentType())
	return serveMarking(server, true, request)
}

// pngPicture — PNG шириной width.
func pngPicture(t *testing.T, width int) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := png.Encode(&out, image.NewRGBA(image.Rect(0, 0, width, 3))); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// jpegSize — стороны картинки data; не JPEG — тест падает.
func jpegSize(t *testing.T, data []byte) (width, height int) {
	t.Helper()
	config, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("не JPEG: %v", err)
	}
	return config.Width, config.Height
}

// addedRowOrder — отправленный заказ клиента 1 из строки 2 с исходником, где есть фото строк 2 и 3 (строки 3 в таблице не
// было: в файле она пустая); импортер 2 добавил клиенту по просьбе строку 3, она открыта и пустая.
func addedRowOrder(t *testing.T) editOrder {
	t.Helper()
	repo, id := sentOrder(t)
	repo.users[2] = repository.User{ID: 2, Name: "Иван", Role: repository.RoleImporter}
	book := excelize.NewFile()
	defer book.Close()
	for _, cell := range []string{"K2", "K3"} {
		if err := book.AddPictureFromBytes("Sheet1", cell, &excelize.Picture{Extension: ".png", File: pngPicture(t, 5)}); err != nil {
			t.Fatal(err)
		}
	}
	data, err := book.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	key, err := repo.store.PutMarkingSource(context.Background(), id, "заказ.xlsx", bytes.NewReader(data.Bytes()), int64(data.Len()))
	if err != nil {
		t.Fatal(err)
	}
	repo.files[id].AssigneeID, repo.files[id].SourceKey = new(int64(2)), key
	o := newEditOrder(t, repo, id)
	o.send("просьба", o.client, http.MethodPost, "/rows-request", `{"count":1}`, http.StatusOK, `"rowsAsked":1`)
	o.send("разрешение", o.importer, http.MethodPost, "/rows-decision", `{"allow":true}`, http.StatusOK, `"added":true`)
	return o
}

// cellsAs — ячейки строки from со своим артикулом: один артикул в двух строках — замечание программы.
func cellsAs(from *marking.Row, article string) map[string]marking.Cell {
	cells := maps.Clone(from.Cells)
	cells["article"] = marking.Cell{Value: article, Status: marking.StatusOK}
	return cells
}

// fillAdded — клиент заполнил добавленную строку 3 как строку 2 (артикул свой) и проверил.
func (o editOrder) fillAdded() {
	o.t.Helper()
	body := tableBody(o.t, o.client, o.id, func(rows map[int]*marking.Row) { rows[3].Cells = cellsAs(rows[2], "A3") })
	o.send("заполнение", o.client, http.MethodPut, "", body, http.StatusOK, "")
	o.send("проверка", o.client, http.MethodPost, "/check", "", http.StatusOK, "")
}

// Кто просит и кто отвечает: просит (и отзывает) только владелец заказа — клиент или поставщик; чужому клиенту и модератору
// заказа нет (404), остальным сотрудникам — 403. Отвечает импортер, который ведёт заказ, или администратор: владельцу — 409,
// другому импортеру — 403, как и своему, пока заказ не взят. Отказы ничего не меняют.
func TestMarkingEditAccess(t *testing.T) {
	repo, id := markedOrder(t)
	repo.users[shipStranger] = repository.User{ID: shipStranger, Role: repository.RoleClient}
	o := newEditOrder(t, repo, id)
	o.send("просьба о правке", o.client, http.MethodPost, "/rows/5/edit-request", "", http.StatusOK, `"edit":"asked"`)
	o.send("просьба о строках", o.client, http.MethodPost, "/rows-request", `{"count":2}`, http.StatusOK, `"rowsAsked":2`)

	stranger, moderator, cargo := as(repo, shipStranger, repository.RoleClient), as(repo, 4, repository.RoleModerator), as(repo, shipCargo, repository.RoleCargo)
	foreign, admin := as(repo, 3, repository.RoleImporter), as(repo, 5, repository.RoleAdmin)
	const onlyAuthor, other = "может клиент или поставщик, создавший заказ", "Заказ ведёт другой импортер: только просмотр"
	for _, route := range []struct{ method, path, body string }{
		{http.MethodPost, "/rows/6/edit-request", ""}, {http.MethodDelete, "/rows/5/edit-request", ""},
		{http.MethodPost, "/rows-request", `{"count":1}`}, {http.MethodDelete, "/rows-request", ""},
	} {
		name := route.method + " " + route.path
		o.send(name+", чужой клиент", stranger, route.method, route.path, route.body, http.StatusNotFound, "Файл не найден")
		o.send(name+", модератор", moderator, route.method, route.path, route.body, http.StatusNotFound, "Файл не найден")
		o.send(name+", импортер заказа", o.importer, route.method, route.path, route.body, http.StatusForbidden, onlyAuthor)
		o.send(name+", администратор", admin, route.method, route.path, route.body, http.StatusForbidden, onlyAuthor)
		o.send(name+", другой импортер", foreign, route.method, route.path, route.body, http.StatusForbidden, other)
		o.send(name+", логист", cargo, route.method, route.path, route.body, http.StatusForbidden, "")
	}
	decisions := []string{"/rows/5/edit-decision", "/rows-decision"}
	for _, path := range decisions {
		for _, body := range []string{`{"allow":true}`, `{"allow":false,"note":"нет"}`} {
			o.send(path+", владелец", o.client, http.MethodPost, path, body, http.StatusConflict, "Маркировки уже выданы: изменения недоступны")
			o.send(path+", чужой клиент", stranger, http.MethodPost, path, body, http.StatusNotFound, "Файл не найден")
			o.send(path+", модератор", moderator, http.MethodPost, path, body, http.StatusNotFound, "Файл не найден")
			o.send(path+", другой импортер", foreign, http.MethodPost, path, body, http.StatusForbidden, other)
			o.send(path+", логист", cargo, http.MethodPost, path, body, http.StatusForbidden, "")
			repo.files[id].AssigneeID = nil
			o.send(path+", импортер, заказ не взят", o.importer, http.MethodPost, path, body, http.StatusForbidden, "Сначала возьмите заказ в работу")
			repo.files[id].AssigneeID = new(int64(2))
		}
		o.send(path+", нет allow", o.importer, http.MethodPost, path, `{"note":"нет"}`, http.StatusBadRequest, "Укажите allow")
	}
	o.send("правка, импортер заказа", o.importer, http.MethodPost, decisions[0], `{"allow":true}`, http.StatusOK, `"edit":"open"`)
	o.send("строки, администратор", admin, http.MethodPost, decisions[1], `{"allow":false,"note":"нет"}`, http.StatusOK, `"rowsNote":"нет"`)
	// Черновик в своём заказе владелец решать тоже не может: ответ — только ролям импортера и администратора.
	repo.files[id].SentCount = 0
	for _, path := range decisions {
		o.send(path+", владелец, не отправлен", o.client, http.MethodPost, path, `{"allow":true}`, http.StatusForbidden, "Отвечает на просьбу импортёр")
	}

	// Поставщик в своём заказе — как клиент.
	repo, id = markedOrder(t)
	repo.users[1] = repository.User{ID: 1, Role: repository.RoleSupplier}
	o = newEditOrder(t, repo, id)
	o.send("поставщик, правка", o.client, http.MethodPost, "/rows/5/edit-request", "", http.StatusOK, `"edit":"asked"`)
	o.send("поставщик, строки", o.client, http.MethodPost, "/rows-request", `{"count":1}`, http.StatusOK, `"rowsAsked":1`)

	// Заказ создал сотрудник: его клиент ведёт коды, но заказ не меняет — просить не о чем.
	repo, id = staffOrder(t)
	decodeMarks(t, resolveLast(as(repo, 2, repository.RoleImporter), id))
	o = newEditOrder(t, repo, id)
	for path, body := range map[string]string{"/rows/5/edit-request": "", "/rows-request": `{"count":1}`} {
		o.send("заказ сотрудника "+path, o.client, http.MethodPost, path, body, http.StatusConflict, "Заказ ведёт сотрудник: изменения недоступны")
	}
}

// Владелец отправленного заказа меняет его, только пока есть открытая ему строка, и только сохранением, проверкой, отправкой и
// фото; остальное — 409 и тогда. Отправил открытую строку — снова 409 на всё.
func TestMarkingSentChangeNeedsOpenRow(t *testing.T) {
	const closed = "Маркировки уже выданы: изменения недоступны"
	repo, id := markedOrder(t)
	o := newEditOrder(t, repo, id)
	refused := func(name string) {
		t.Helper()
		o.send(name+", сохранение", o.client, http.MethodPut, "", tableBody(t, o.client, id, nil), http.StatusConflict, closed)
		o.send(name+", проверка", o.client, http.MethodPost, "/check", "", http.StatusConflict, closed)
		o.send(name+", отправка", o.client, http.MethodPost, "/submit", "", http.StatusConflict, closed)
		o.photo(name+", фото", o.client, 5, pngPicture(t, 4), http.StatusConflict, closed)
	}
	refused("без просьбы")
	o.send("просьба", o.client, http.MethodPost, "/rows/5/edit-request", "", http.StatusOK, "")
	refused("просьба без ответа")
	o.send("отказ", o.importer, http.MethodPost, "/rows/5/edit-decision", `{"allow":false,"note":"нет"}`, http.StatusOK, "")
	refused("отказ")

	o.openRow(5)
	for _, route := range []struct{ method, path, body string }{
		{http.MethodDelete, "", ""}, {http.MethodPost, "/sheet", `{"sheet":"Второй"}`}, {http.MethodPost, "/rules", ""},
		{http.MethodPost, "/photo-kinds", ""}, {http.MethodPost, "/photo-names", ""}, {http.MethodPost, "/rows", ""},
		{http.MethodPut, "/stages", `{"rows":[5],"stage":"received"}`}, {http.MethodPost, "/rows/5/edit-decision", `{"allow":true}`},
	} {
		o.send("открыта, "+route.method+" "+route.path, o.client, route.method, route.path, route.body, http.StatusConflict, closed)
	}
	o.photo("открыта, фото строки из файла", o.client, 5, pngPicture(t, 4), http.StatusBadRequest, "Фото загружается только к добавленной строке")
	o.send("открыта, сохранение", o.client, http.MethodPut, "", tableBody(t, o.client, id, nil), http.StatusOK, "")
	o.send("открыта, проверка", o.client, http.MethodPost, "/check", "", http.StatusOK, "")
	o.send("открыта, отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	refused("отправлена")
}

// Просьба: видна обоим и в списке; повтор — 409; отзыв — и второй раз 409; отказ — только с причиной не длиннее 500 знаков, её
// видит владелец, коды остаются; после отказа можно попросить снова (причина стирается); ответ без просьбы — 409.
func TestMarkingRowEditRequest(t *testing.T) {
	repo, id := markedOrder(t)
	o := newEditOrder(t, repo, id)
	const request, decision = "/rows/5/edit-request", "/rows/5/edit-decision"
	const none = "Просьбы по этой строке нет"
	o.send("ответ без просьбы", o.importer, http.MethodPost, decision, `{"allow":true}`, http.StatusConflict, none)
	o.send("отзыв без просьбы", o.client, http.MethodDelete, request, "", http.StatusConflict, none)
	o.send("строки нет", o.client, http.MethodPost, "/rows/77/edit-request", "", http.StatusBadRequest, "Строки 77 нет в таблице")
	o.send("ответ, строки нет", o.importer, http.MethodPost, "/rows/77/edit-decision", `{"allow":true}`, http.StatusBadRequest, "Строки 77 нет в таблице")

	o.send("просьба", o.client, http.MethodPost, request, "", http.StatusOK, `"edit":"asked"`)
	o.send("повтор", o.client, http.MethodPost, request, "", http.StatusConflict, "Просьба уже отправлена")
	if item := o.item(o.importer); item.EditAsked != 1 || item.EditOpen != 0 || o.view(o.importer).row(5).Edit != marking.EditAsked {
		t.Errorf("импортеру: %+v", item)
	}
	o.send("отзыв", o.client, http.MethodDelete, request, "", http.StatusOK, "")
	if row := storedRows(t, repo, id)[5]; row.Edit != "" || row.Marks != 6 || o.item(o.importer).EditAsked != 0 {
		t.Errorf("после отзыва: %+v", row)
	}
	o.send("второй отзыв", o.client, http.MethodDelete, request, "", http.StatusConflict, none)

	o.send("просьба", o.client, http.MethodPost, request, "", http.StatusOK, `"edit":"asked"`)
	for name, body := range map[string]string{"нет причины": `{"allow":false}`, "причина из пробелов": `{"allow":false,"note":"  "}`} {
		o.send(name, o.importer, http.MethodPost, decision, body, http.StatusBadRequest, "Укажите причину отказа")
	}
	o.send("длинная причина", o.importer, http.MethodPost, decision, `{"allow":false,"note":"`+strings.Repeat("я", 501)+`"}`, http.StatusBadRequest, "Причина длиннее 500 знаков")
	o.send("отказ", o.importer, http.MethodPost, decision, `{"allow":false,"note":" уже в печати "}`, http.StatusOK, `"editNote":"уже в печати"`)
	if view := o.view(o.client); view.row(5).Edit != marking.EditRefused || view.row(5).EditNote != "уже в печати" || view.row(5).Marks != 6 ||
		!view.row(5).Locked || view.MarksOpenedAt == nil || len(rowCodes(t, o.client, id, 5)) != 6 || o.item(o.importer).EditAsked != 0 {
		t.Errorf("владельцу после отказа: %+v", view.row(5))
	}
	o.send("ответ второй раз", o.importer, http.MethodPost, decision, `{"allow":true}`, http.StatusConflict, none)
	o.send("снова просьба", o.client, http.MethodPost, request, "", http.StatusOK, `"edit":"asked"`)
	if row := storedRows(t, repo, id)[5]; row.Edit != marking.EditAsked || row.EditNote != "" {
		t.Errorf("повторная просьба: %+v", row)
	}

	// Заказ изменился между чтением и записью — 409, коды на месте.
	repo.beforeStages = func() { repo.files[id].UpdatedAt = repo.files[id].UpdatedAt.Add(1) }
	response := markingSend(o.importer, http.MethodPost, markingPath(id)+decision, `{"allow":true}`)
	repo.beforeStages = nil
	if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Таблица изменилась, повторите") || len(rowCodeList(repo, id, 5)) != 6 {
		t.Errorf("гонка: %d %s", response.Code, response.Body.String())
	}
}

// Заказ вернули на доработку, не ответив на просьбу изменить строку с кодами: просьба (и её время) ждёт повторной отправки,
// просьба об отклонённой строке закрыта — её владелец правит сам. Пока заказ возвращён, ответить на просьбу нельзя никому,
// и администратору тоже: коды на месте. После отправки импортёр отвечает как обычно.
func TestMarkingCodeRowRequestSurvivesReturn(t *testing.T) {
	o := addedRowOrder(t)
	o.fillAdded()
	o.photo("фото", o.client, 3, pngPicture(t, 9), http.StatusOK, "")
	o.send("отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	readyForCodes(t, o.repo, o.id)
	o.send("отклонили", o.importer, http.MethodPut, "/stages", `{"rows":[3],"stage":"rejected","note":"плохое фото"}`, http.StatusOK, "")
	o.send("выдали", o.importer, http.MethodPut, "/stages", `{"rows":[2],"stage":"received"}`, http.StatusOK, "")
	issued := len(o.repo.codes)
	if issued == 0 {
		t.Fatal("кодов нет")
	}
	o.send("просьба о строке с кодами", o.client, http.MethodPost, "/rows/2/edit-request", "", http.StatusOK, `"edit":"asked"`)
	o.send("просьба об отклонённой", o.client, http.MethodPost, "/rows/3/edit-request", "", http.StatusOK, "")
	o.send("возврат", o.importer, http.MethodPost, "/return", "", http.StatusOK, "")
	state := func(name string, want string, codes int) {
		t.Helper()
		asked := 0
		if want == marking.EditAsked {
			asked = 1
		}
		rows, file := storedRows(t, o.repo, o.id), o.repo.files[o.id]
		if rows[2].Edit != want || (rows[2].EditAt != nil) != (asked == 1) || rows[3].Edit != "" || file.EditAskedCount != asked || len(o.repo.codes) != codes {
			t.Fatalf("%s: строка с кодами %q (время %v), отклонённая %q, просьб %d, кодов %d", name, rows[2].Edit, rows[2].EditAt, rows[3].Edit, file.EditAskedCount, len(o.repo.codes))
		}
	}
	state("после возврата", marking.EditAsked, issued)
	// Пока заказ возвращён, не отвечает никто — коды не списываются: импортёру заказ закрыт целиком, администратору — ответ.
	for name, server := range map[string]*Server{"импортёр": o.importer, "администратор": as(o.repo, 5, repository.RoleAdmin)} {
		for _, body := range []string{`{"allow":true}`, `{"allow":false,"note":"нет"}`} {
			o.send("ответ в возвращённом заказе, "+name, server, http.MethodPost, "/rows/2/edit-decision", body, http.StatusConflict, "")
		}
	}
	// Владелец сохраняет таблицу (строку с кодами не трогает), проверяет и отправляет: просьба на месте.
	body := tableBody(t, o.client, o.id, nil)
	o.send("сохранение", o.client, http.MethodPut, "", strings.TrimSuffix(body, "}")+`,"changed":[3]}`, http.StatusOK, "")
	state("после сохранения", marking.EditAsked, issued)
	o.send("проверка", o.client, http.MethodPost, "/check", "", http.StatusOK, "")
	o.send("отправка снова", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	state("после отправки", marking.EditAsked, issued)
	o.send("ответ после отправки", o.importer, http.MethodPost, "/rows/2/edit-decision", `{"allow":true}`, http.StatusOK, `"edit":"open"`)
	state("после ответа", marking.EditOpen, 0)
}

// Владелец прочитал отказ и убрал его: строка снова обычная, «Получена», коды на месте; второй раз убирать нечего. Открытую
// строку так не закрыть (409), чужому клиенту заказа нет (404), импортеру — 403: отказ остаётся.
func TestMarkingRowEditDismissRefusal(t *testing.T) {
	repo, id := markedOrder(t)
	repo.users[shipStranger] = repository.User{ID: shipStranger, Role: repository.RoleClient}
	o := newEditOrder(t, repo, id)
	const request, decision = "/rows/5/edit-request", "/rows/5/edit-decision"
	codes := rowCodeList(repo, id, 5)
	o.send("просьба", o.client, http.MethodPost, request, "", http.StatusOK, "")
	o.send("отказ", o.importer, http.MethodPost, decision, `{"allow":false,"note":"нет"}`, http.StatusOK, `"editNote":"нет"`)
	o.send("чужой клиент", as(repo, shipStranger, repository.RoleClient), http.MethodDelete, request, "", http.StatusNotFound, "Файл не найден")
	o.send("импортер", o.importer, http.MethodDelete, request, "", http.StatusForbidden, "")
	body := o.send("убрал отказ", o.client, http.MethodDelete, request, "", http.StatusOK, "")
	if row := storedRows(t, repo, id)[5]; strings.Contains(body, `"edit":`) || strings.Contains(body, `"editNote"`) || row.Edit != "" || row.EditNote != "" ||
		row.Stage != marking.StageReceived || row.Marks != 6 || !slices.Equal(rowCodes(t, o.client, id, 5), codes) || repo.files[id].MarksOpenedAt == nil {
		t.Errorf("после отказа: %+v", row)
	}
	o.send("второй раз", o.client, http.MethodDelete, request, "", http.StatusConflict, "Просьбы по этой строке нет")

	o.openRow(5)
	o.send("открытая", o.client, http.MethodDelete, request, "", http.StatusConflict, "Просьбы по этой строке нет")
	if row := storedRows(t, repo, id)[5]; row.Edit != marking.EditOpen || o.view(o.client).row(5).Locked {
		t.Errorf("отзыв закрыл правку: %+v", row)
	}
}

// Просить нельзя (409): строка на обработке или без статуса, маркировки ещё не открыты, коды нанесены или отправлены, заказ не
// на модерации. Нанесли или отправили уже после просьбы — разрешить нельзя, коды остаются.
func TestMarkingRowEditRefused(t *testing.T) {
	const request, decision = "/rows/5/edit-request", "/rows/5/edit-decision"
	const notReceived = "Коды строки ещё не получены"
	repo, id := pendingOrder(t)
	o := newEditOrder(t, repo, id)
	o.send("маркировки не открыты", o.client, http.MethodPost, request, "", http.StatusConflict, notReceived)

	repo, id = markedOrder(t)
	o = newEditOrder(t, repo, id)
	decodeMarks(t, stagesPut(o.importer, id, `{"rows":[7],"stage":"processing"}`))
	o.send("на обработке", o.client, http.MethodPost, "/rows/7/edit-request", "", http.StatusConflict, notReceived)
	applyRows(t, repo, id, 5)
	o.send("нанесены", o.client, http.MethodPost, request, "", http.StatusConflict, "Сначала снимите отметку «Коды нанесены»")
	decodeMarks(t, setApplied(o.client, id, 5, false))
	o.send("просьба", o.client, http.MethodPost, request, "", http.StatusOK, "")
	applyRows(t, repo, id, 5)
	o.send("нанесены после просьбы", o.importer, http.MethodPost, decision, `{"allow":true}`, http.StatusConflict, "Коды строки уже нанесены: разрешить правку нельзя")
	o.send("отказать можно", o.importer, http.MethodPost, decision, `{"allow":false,"note":"нанесены"}`, http.StatusOK, `"edit":"refused"`)

	// Коды в передаче, отметка «нанесены» в таблице не стоит (снять её у отправленной строки сайт не даёт).
	repo, id = shipmentOrder(t)
	o = newEditOrder(t, repo, id)
	setEdit := func(edit string) {
		t.Helper()
		var rows []marking.Row
		if err := json.Unmarshal(repo.files[id].TableRows, &rows); err != nil {
			t.Fatal(err)
		}
		rows[0].Applied, rows[0].Edit = false, edit
		repo.files[id].TableRows, _ = json.Marshal(rows)
	}
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`)
	setEdit("")
	o.send("отправлены", o.client, http.MethodPost, request, "", http.StatusConflict, "Коды строки уже отправлены: изменить её нельзя")
	setEdit(marking.EditAsked)
	o.send("отправлены после просьбы", o.importer, http.MethodPost, decision, `{"allow":true}`, http.StatusConflict, "Коды строки уже отправлены: изменить её нельзя")

	// Заказ вернули на доработку: владелец меняет его и без просьбы.
	repo, id = markedOrder(t)
	o = newEditOrder(t, repo, id)
	o.send("возврат", o.importer, http.MethodPost, "/return", "", http.StatusOK, "")
	o.send("не на модерации", o.client, http.MethodPost, request, "", http.StatusConflict, "в своём отправленном заказе")
	o.send("строки, не на модерации", o.client, http.MethodPost, "/rows-request", `{"count":1}`, http.StatusConflict, "в своём отправленном заказе")
}

// Правка целиком: разрешение удаляет коды только своей строки, остальные и доступ к ним не меняются; владелец меняет только
// открытую строку (закрытую не изменить и не удалить, новую через сохранение не добавить); проверяется и отправляется тоже
// только она; потом импортер выдаёт коды ей одной, номер коробки прежний.
func TestMarkingRowEditFlow(t *testing.T) {
	repo, id := markedOrder(t)
	o := newEditOrder(t, repo, id)
	box, sixCodes := storedRows(t, repo, id)[5].BoxNo, rowCodeList(repo, id, 6)
	opened := *repo.files[id].MarksOpenedAt
	o.openRow(5)

	if row := storedRows(t, repo, id)[5]; row.Stage != "" || row.Marks != 0 || row.Applied || row.BoxNo != box || row.Edit != marking.EditOpen {
		t.Errorf("открытая строка: %+v", row)
	}
	untouched := func(name string) {
		t.Helper()
		view := o.view(o.client)
		if view.MarksOpenedAt == nil || !view.MarksOpenedAt.Equal(opened) || view.row(6).Marks != 4 || view.row(6).Stage != marking.StageReceived ||
			view.row(7).Stage != marking.StageRejected || !view.row(6).Locked || !view.row(7).Locked || !slices.Equal(rowCodes(t, o.client, id, 6), sixCodes) {
			t.Errorf("%s: остальные строки изменились: %+v", name, view)
		}
	}
	untouched("после разрешения")
	if len(rowCodes(t, o.client, id, 5)) != 0 || o.view(o.client).row(5).Locked || o.item(o.importer).EditOpen != 1 || o.item(o.client).EditOpen != 1 {
		t.Error("строка 5 не открыта или коды остались")
	}
	// Отметку «Коды нанесены» у остальных строк владелец на время правки ставит и снимает.
	applyRows(t, repo, id, 6)
	decodeMarks(t, setApplied(o.client, id, 6, false))

	refused := func(name, want string, change func(rows map[int]*marking.Row)) {
		t.Helper()
		o.send(name, o.client, http.MethodPut, "", tableBody(t, o.client, id, change), http.StatusConflict, want)
	}
	refused("правка строки с кодами", "коды уже выданы", func(rows map[int]*marking.Row) { setValue(rows[6], "article", "X") })
	refused("правка строки на модерации", "Строка 7 файла на модерации", func(rows map[int]*marking.Row) { setValue(rows[7], "article", "X") })
	refused("строка 5 правлена вместе с закрытой", "Строка 7 файла на модерации", func(rows map[int]*marking.Row) {
		setValue(rows[5], "article", "X")
		setValue(rows[7], "article", "X")
	})
	put := func(rows []marking.Row, extra map[string]any) string {
		t.Helper()
		body := map[string]any{"sheet": "Sheet1", "rows": rows}
		maps.Copy(body, extra)
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		return string(encoded)
	}
	page := o.view(o.client).Rows // строки 5, 6, 7
	added := marking.Row{SourceRow: 8, Cells: page[0].Cells, Edit: marking.EditOpen, Added: true}
	const noNew = "Новые строки добавляются через просьбу импортёру"
	o.send("новая строка", o.client, http.MethodPut, "", put(append(slices.Clone(page), added), nil), http.StatusConflict, noNew)
	o.send("новая строка, changed", o.client, http.MethodPut, "", put(append(slices.Clone(page), added), map[string]any{"changed": []int{8}}), http.StatusConflict, noNew)
	o.send("удаление строки на модерации", o.client, http.MethodPut, "", put(page[:2], nil), http.StatusConflict, "Строка 7 файла на модерации")
	o.send("удаление, removed", o.client, http.MethodPut, "", put(page, map[string]any{"changed": []int{}, "removed": []int{7}}), http.StatusConflict, "Строка 7 файла на модерации")
	o.send("удаление строки с кодами", o.client, http.MethodPut, "", put([]marking.Row{page[0], page[2]}, nil), http.StatusConflict, "коды уже выданы")

	// Сохраняется только открытая строка; пометки закрытых, присланные страницей, не принимаются, как и поля правки.
	before := storedRows(t, repo, id)
	body := o.send("правка открытой", o.client, http.MethodPut, "", tableBody(t, o.client, id, func(rows map[int]*marking.Row) {
		setValue(rows[5], "article", "NEW")
		cell := rows[7].Cells["color"]
		cell.Note, cell.Status = "подделка", marking.StatusAsk
		rows[7].Cells["color"] = cell
		rows[7].Edit, rows[5].Edit, rows[5].Added, rows[5].Photo = marking.EditOpen, "", true, "marking/1-чужой.jpg"
	}), http.StatusOK, "NEW")
	after := storedRows(t, repo, id)
	if after[5].Cells["article"].Value != "NEW" || after[5].Edit != marking.EditOpen || after[5].Added || after[5].Photo != "" || after[7].Edit != "" ||
		after[7].Cells["color"].Status != before[7].Cells["color"].Status || strings.Contains(string(repo.files[id].TableRows), "подделка") {
		t.Errorf("сохранено: %+v\n%+v", after[5], after[7])
	}
	var saved marksResponse
	if err := json.Unmarshal([]byte(body), &saved); err != nil {
		t.Fatal(err)
	}
	if saved.row(5).Locked || !saved.row(6).Locked || !saved.row(7).Locked || saved.row(6).Marks != 4 {
		t.Errorf("ответ сохранения: %+v", saved)
	}
	untouched("после сохранения")

	// Проверяется только строка 5, хотя у строки 6 то же сочетание; замечание закрытой строки 7 остаётся и отправке не мешает.
	repo.files[id].Remarks, repo.files[id].RemarkCount = repository.JSON(`[{"rows":[7],"field":"color","text":"прежнее"}]`), 1
	const notChecked, notReady = "Сначала проверьте строки на правке: нажмите «Проверить»", "Отправить можно, когда строки на правке заполнены и проверка прошла без замечаний"
	o.send("отправка без проверки", o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, notChecked)
	picky := as(repo, 1, repository.RoleClient)
	useSlots(picky, repo, &checkSlot{markingSlot: markingSlot{name: "checker"}, reply: `{"items":[{"id":1,"field":"usage","text":"сезон?","suggestion":"летняя обувь"}]}`}, &markingSlot{name: "second"})
	o.send("проверка с замечанием", picky, http.MethodPost, "/check", "", http.StatusOK, `"rows":[5]`)
	remarks := func() (rows [][]int) {
		t.Helper()
		var list []marking.Remark
		if err := json.Unmarshal(repo.files[id].Remarks, &list); err != nil {
			t.Fatal(err)
		}
		for _, remark := range list {
			rows = append(rows, remark.Rows)
		}
		if repo.files[id].RemarkCount != len(rows) {
			t.Errorf("счётчик замечаний %d, замечаний %d", repo.files[id].RemarkCount, len(rows))
		}
		return rows
	}
	if got := remarks(); len(got) != 2 || !slices.Equal(got[0], []int{7}) || !slices.Equal(got[1], []int{5}) {
		t.Errorf("замечания после проверки: %v", got)
	}
	o.send("отправка с замечанием", o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, notReady)
	o.send("разобрал замечания", o.client, http.MethodPut, "", strings.TrimSuffix(tableBody(t, o.client, id, nil), "}")+`,"remarks":[]}`, http.StatusOK, "")
	if got := remarks(); len(got) != 1 || !slices.Equal(got[0], []int{7}) {
		t.Errorf("замечание закрытой строки не осталось: %v", got)
	}
	o.send("проверка", o.client, http.MethodPost, "/check", "", http.StatusOK, "")
	o.send("правка после проверки", o.client, http.MethodPut, "", tableBody(t, o.client, id, func(rows map[int]*marking.Row) { setValue(rows[5], "article", "NEW2") }), http.StatusOK, `"stale":true`)
	o.send("отправка после правки", o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, notChecked)
	o.send("вопрос в поле", o.client, http.MethodPut, "", tableBody(t, o.client, id, func(rows map[int]*marking.Row) {
		rows[5].Cells["color"] = marking.Cell{Status: marking.StatusAsk}
	}), http.StatusOK, "")
	o.send("отправка с вопросом", o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, notReady)
	o.send("ответил", o.client, http.MethodPut, "", tableBody(t, o.client, id, func(rows map[int]*marking.Row) {
		rows[5].Cells["color"] = marking.Cell{Value: "Белый", Status: marking.StatusOK}
	}), http.StatusOK, "")
	o.send("проверка", o.client, http.MethodPost, "/check", "", http.StatusOK, "")
	o.send("отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	if row := storedRows(t, repo, id)[5]; row.Edit != "" || row.Stage != "" || row.Marks != 0 || repo.files[id].EditOpenCount != 0 || !o.view(o.client).row(5).Locked {
		t.Errorf("после отправки: %+v", row)
	}
	untouched("после отправки")

	view := decodeMarks(t, stagesPut(o.importer, id, `{"rows":[5],"stage":"received"}`))
	if view.row(5).Marks != 6 || view.row(5).BoxNo != box || view.row(5).Applied || len(rowCodes(t, o.client, id, 5)) != 6 || len(rowCodeList(repo, id, 5)) != 6 {
		t.Errorf("новые коды: %+v", view.row(5))
	}
	untouched("после выдачи")
}

// Открыли для правки последнюю строку с кодами — маркировок не осталось, доступ закрыт. Открытую строку владелец может удалить.
func TestMarkingRowEditLastMarks(t *testing.T) {
	repo, id := markedOrder(t)
	o := newEditOrder(t, repo, id)
	o.openRow(5)
	if repo.files[id].MarksOpenedAt == nil {
		t.Fatal("строка 6 с кодами, а доступ закрыт")
	}
	o.openRow(6)
	if repo.files[id].MarksOpenedAt != nil || len(repo.codes) != 0 {
		t.Errorf("кодов %d, открыт %v", len(repo.codes), repo.files[id].MarksOpenedAt)
	}
	noMarks(t, "обе строки на правке", repo, id)
	body := strings.TrimSuffix(tableBody(t, o.client, id, nil), "}") + `,"changed":[],"removed":[5]}`
	o.send("удаление открытой", o.client, http.MethodPut, "", body, http.StatusOK, "")
	if rows := storedRows(t, repo, id); len(rows) != 2 || rows[6].Edit != marking.EditOpen || repo.files[id].EditOpenCount != 1 || repo.files[id].RowCount != 2 {
		t.Errorf("после удаления: %+v", rows)
	}
}

// Статусы и правка: строку на правке по номеру — 400, при «всем» — пропуск; другой статус снимает просьбу и отказ.
func TestMarkingStagesOpenRow(t *testing.T) {
	repo, id := markedOrder(t)
	o := newEditOrder(t, repo, id)
	o.openRow(5)
	decodeMarks(t, stagesPut(o.importer, id, `{"rows":[7],"stage":""}`))
	for _, stage := range []string{`"received"`, `"processing"`, `""`, `"rejected","note":"брак"`} {
		o.send("строка на правке → "+stage, o.importer, http.MethodPut, "/stages", `{"rows":[7,5],"stage":`+stage+`}`, http.StatusBadRequest, "Строка 5 файла на правке у владельца заказа")
	}
	// Строка 5 заполнена целиком: при «всем» её пропускают именно потому, что она на правке.
	setCells(t, repo, id, "totalPairs", map[int]string{7: "1"})
	decodeMarks(t, stagesPut(o.importer, id, `{"all":true,"stage":"received"}`))
	if rows := storedRows(t, repo, id); rows[7].Marks != 1 || rows[5].Stage != "" || rows[5].Edit != marking.EditOpen || rows[6].Marks != 4 || len(rowCodeList(repo, id, 5)) != 0 {
		t.Errorf("коды всем: %+v", rows)
	}

	for _, answered := range []bool{false, true} {
		repo, id := markedOrder(t)
		o := newEditOrder(t, repo, id)
		o.send("просьба", o.client, http.MethodPost, "/rows/6/edit-request", "", http.StatusOK, "")
		if answered {
			o.send("отказ", o.importer, http.MethodPost, "/rows/6/edit-decision", `{"allow":false,"note":"нет"}`, http.StatusOK, "")
		}
		decodeMarks(t, stagesPut(o.importer, id, `{"rows":[6],"stage":"rejected","note":"брак"}`))
		if row := storedRows(t, repo, id)[6]; row.Edit != "" || row.EditNote != "" || row.Stage != marking.StageRejected || repo.files[id].EditAskedCount != 0 {
			t.Errorf("ответ %v, новый статус: %+v", answered, row)
		}
	}
}

// Логист не видит ни просьб, ни отказов, ни их причин — ни в файле, ни в списке.
func TestMarkingEditCargoHidden(t *testing.T) {
	repo, id := shipmentOrder(t)
	o := newEditOrder(t, repo, id)
	for _, row := range []int{5, 6} {
		decodeMarks(t, setApplied(o.client, id, row, false))
	}
	o.send("просьба", o.client, http.MethodPost, "/rows/5/edit-request", "", http.StatusOK, "")
	o.send("отказ", o.importer, http.MethodPost, "/rows/5/edit-decision", `{"allow":false,"note":"причина правки"}`, http.StatusOK, "")
	applyRows(t, repo, id, 5)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
	o.send("вторая просьба", o.client, http.MethodPost, "/rows/6/edit-request", "", http.StatusOK, "")

	cargo := as(repo, shipCargo, repository.RoleCargo)
	hidden := func(name string) {
		t.Helper()
		response := markingGet(cargo, markingPath(id))
		body := response.Body.String()
		if view := decodeMarks(t, response); len(view.Rows) != 1 || view.row(5).SourceRow != 5 {
			t.Fatalf("%s: логисту %+v", name, view)
		}
		for _, part := range []string{`"edit":`, `"editNote"`, "причина"} {
			if strings.Contains(body, part) {
				t.Errorf("%s: логисту видно %s", name, part)
			}
		}
		if !strings.Contains(body, `"rowsAsked":0,"rowsNote":""`) {
			t.Errorf("%s: просьба о строках: %s", name, body)
		}
		if item := o.item(cargo); item.EditAsked != 0 || item.EditOpen != 0 || item.RowsAsked != 0 {
			t.Errorf("%s: в списке логиста %d %d %d", name, item.EditAsked, item.EditOpen, item.RowsAsked)
		}
	}
	o.send("просьба о строках", o.client, http.MethodPost, "/rows-request", `{"count":3}`, http.StatusOK, "")
	hidden("просьба о строках")
	o.send("отказ в строках", o.importer, http.MethodPost, "/rows-decision", `{"allow":false,"note":"причина строк"}`, http.StatusOK, "")
	hidden("отказ в строках")
	o.send("строка 6 открыта", o.importer, http.MethodPost, "/rows/6/edit-decision", `{"allow":true}`, http.StatusOK, "")
	hidden("строка 6 открыта")
}

// requiredInAdded — поля, которые в добавленной строке спрашиваются: обязательные на сайте.
var requiredInAdded = []string{"article", "brand", "child", "color", "gender", "kind", "lining", "sizes", "sole", "totalPairs", "upper", "usage"}

// emptyAdded — строка добавлена на сайте и пуста: вопросы «Заполните поле» — ровно в обязательных полях.
func emptyAdded(t *testing.T, name string, row marking.Row, edit string) {
	t.Helper()
	var asks []string
	for key, cell := range row.Cells {
		if cell.Status == marking.StatusAsk {
			asks = append(asks, key)
			if cell.Note != "Заполните поле" || cell.Value != "" {
				t.Errorf("%s, %s: %+v", name, key, cell)
			}
		}
	}
	if slices.Sort(asks); !slices.Equal(asks, requiredInAdded) || !row.Added || row.Edit != edit || row.Stage != "" || row.Marks != 0 {
		t.Errorf("%s: added %v, правка %q, вопросы %v", name, row.Added, row.Edit, asks)
	}
}

// Новая строка без просьбы: клиент — в своём неотправленном заказе, сотрудник — в любом, который ведёт; встаёт в конец с номером
// за наибольшим, открытых маркировок не закрывает. Клиенту в отправленном — 409, чужому — 404, импортеру не взятого — 403.
func TestMarkingAddRow(t *testing.T) {
	repo, orders := assigneeSetup(t)
	client, importer, admin := as(repo, 1, repository.RoleClient), as(repo, 2, repository.RoleImporter), as(repo, 5, repository.RoleAdmin)
	order := func(id int64) editOrder { return newEditOrder(t, repo, id) }
	order(orders.free).send("клиент, отправлен", client, http.MethodPost, "/rows", "", http.StatusConflict, "Заказ на модерации: изменения недоступны")
	order(orders.free).send("импортер, не взят", importer, http.MethodPost, "/rows", "", http.StatusForbidden, "Сначала возьмите заказ в работу")
	order(orders.taken).send("импортер, взят другим", importer, http.MethodPost, "/rows", "", http.StatusForbidden, "Заказ ведёт другой импортер")
	order(orders.draft).send("чужой клиент", as(repo, 9, repository.RoleClient), http.MethodPost, "/rows", "", http.StatusNotFound, "Файл не найден")
	for _, tc := range []struct {
		name   string
		server *Server
		id     int64
	}{{"клиент, черновик", client, orders.draft}, {"импортер, заказ в работе", importer, orders.mine}, {"администратор", admin, orders.free}} {
		o := order(tc.id)
		o.send(tc.name, tc.server, http.MethodPost, "/rows", "", http.StatusOK, `"added":true`)
		o.send(tc.name+", ещё одна", tc.server, http.MethodPost, "/rows", "", http.StatusOK, `"sourceRow":4`)
		rows := storedRows(t, repo, tc.id)
		if len(rows) != 3 || rows[2].Added || repo.files[tc.id].RowCount != 3 {
			t.Errorf("%s: строк %d, счётчик %d", tc.name, len(rows), repo.files[tc.id].RowCount)
		}
		emptyAdded(t, tc.name, rows[3], "")
		emptyAdded(t, tc.name+", вторая", rows[4], "")
	}

	repo, id := markedOrder(t)
	o := newEditOrder(t, repo, id)
	o.send("открытый заказ", o.importer, http.MethodPost, "/rows", "", http.StatusOK, `"sourceRow":8`)
	if view := o.view(o.client); view.MarksOpenedAt == nil || view.row(5).Marks != 6 || !view.row(8).Locked {
		t.Errorf("после новой строки: %+v", view)
	}
}

// Просьба о строках: число 1–200 и не больше 5000 строк всего; повтор — 409, отзыв (и второй раз) — 200. Ответ: отказ — с
// причиной, её видит владелец и может убрать; разрешение — ровно столько пустых открытых строк, вопросы их импортеру не
// считаются, маркировки остаются открыты. Ответ без просьбы — 409.
func TestMarkingRowsRequest(t *testing.T) {
	repo, id := markedOrder(t)
	o := newEditOrder(t, repo, id)
	const request, decision = "/rows-request", "/rows-decision"
	const none = "Просьбы о новых строках нет"
	for _, body := range []string{`{"count":0}`, `{"count":-1}`, `{"count":201}`, `{}`} {
		o.send("число "+body, o.client, http.MethodPost, request, body, http.StatusBadRequest, "Укажите число строк от 1 до 200")
	}
	for _, body := range []string{"", `{"count":"три"}`, `{"count":1.5}`} {
		o.send("не число "+body, o.client, http.MethodPost, request, body, http.StatusBadRequest, "Укажите число строк")
	}
	o.send("ответ без просьбы", o.importer, http.MethodPost, decision, `{"allow":true}`, http.StatusConflict, none)
	for _, count := range []string{"1", "200"} {
		o.send("просьба "+count, o.client, http.MethodPost, request, `{"count":`+count+`}`, http.StatusOK, `"rowsAsked":`+count)
		o.send("повтор", o.client, http.MethodPost, request, `{"count":3}`, http.StatusConflict, "Просьба уже отправлена")
		if item := o.item(o.importer); strconv.Itoa(item.RowsAsked) != count {
			t.Errorf("в списке просят %d", item.RowsAsked)
		}
		o.send("отзыв", o.client, http.MethodDelete, request, "", http.StatusOK, `"rowsAsked":0`)
	}
	before := *repo.files[id]
	o.send("второй отзыв", o.client, http.MethodDelete, request, "", http.StatusOK, `"rowsAsked":0`)
	if !reflectEqualFile(before, *repo.files[id]) {
		t.Error("отзывать нечего, а заказ записан")
	}
	repo.files[id].RowCount = 4999
	o.send("строк станет 5001", o.client, http.MethodPost, request, `{"count":2}`, http.StatusBadRequest, "больше 5000")
	o.send("строк станет 5000", o.client, http.MethodPost, request, `{"count":1}`, http.StatusOK, `"rowsAsked":1`)
	repo.files[id].RowCount, repo.files[id].RowsAsked = 3, 0

	o.send("просьба", o.client, http.MethodPost, request, `{"count":3}`, http.StatusOK, `"rowsAsked":3`)
	o.send("отказ без причины", o.importer, http.MethodPost, decision, `{"allow":false}`, http.StatusBadRequest, "Укажите причину отказа")
	o.send("отказ", o.importer, http.MethodPost, decision, `{"allow":false,"note":" много "}`, http.StatusOK, `"rowsAsked":0,"rowsNote":"много"`)
	if body := markingGet(o.client, markingPath(id)).Body.String(); !strings.Contains(body, `"rowsNote":"много"`) || len(storedRows(t, repo, id)) != 3 {
		t.Errorf("владельцу после отказа: %s", body)
	}
	o.send("ответ второй раз", o.importer, http.MethodPost, decision, `{"allow":true}`, http.StatusConflict, none)
	o.send("убрал отказ", o.client, http.MethodDelete, request, "", http.StatusOK, `"rowsNote":""`)

	ask := o.item(o.importer).Ask
	o.send("просьба", o.client, http.MethodPost, request, `{"count":3}`, http.StatusOK, `"rowsAsked":3`)
	o.send("разрешение", o.importer, http.MethodPost, decision, `{"allow":true,"note":"не нужна"}`, http.StatusOK, `"rowsAsked":0,"rowsNote":""`)
	rows := storedRows(t, repo, id)
	if len(rows) != 6 || repo.files[id].RowCount != 6 || repo.files[id].EditOpenCount != 3 || repo.files[id].MarksOpenedAt == nil || rows[5].Marks != 6 {
		t.Fatalf("после разрешения: строк %d, открыто %d", len(rows), repo.files[id].EditOpenCount)
	}
	view := o.view(o.client)
	for _, n := range []int{8, 9, 10} {
		emptyAdded(t, "строка "+strconv.Itoa(n), rows[n], marking.EditOpen)
		if view.row(n).Locked {
			t.Errorf("строка %d закрыта владельцу", n)
		}
	}
	if !view.row(5).Locked || !view.row(7).Locked {
		t.Error("прежние строки открылись")
	}
	if got := o.item(o.importer); got.Ask != ask || got.EditOpen != 3 || got.RowsAsked != 0 {
		t.Errorf("импортеру в списке: вопросов %d (было %d), открыто %d", got.Ask, ask, got.EditOpen)
	}
	if got := o.item(o.client).Ask; got != 36 {
		t.Errorf("владельцу в списке вопросов %d, ждали 36: 12 полей в 3 строках", got)
	}
	// Лишнюю добавленную строку владелец убирает сам.
	o.send("удалил лишнюю", o.client, http.MethodPut, "", strings.TrimSuffix(tableBody(t, o.client, id, nil), "}")+`,"changed":[],"removed":[9]}`, http.StatusOK, "")
	if rows := storedRows(t, repo, id); len(rows) != 5 || rows[9].Added {
		t.Errorf("после удаления: %d строк", len(rows))
	}
}

// Фото — только к добавленной строке, только JPG или PNG до 10 МБ; строка с кодами и закрытая владельцу — 409, хранилище
// выключено — 409. Чужая картинка Excel под номером добавленной строки не показывается. Без фото строку не отправить.
func TestMarkingRowPhoto(t *testing.T) {
	o := addedRowOrder(t)
	repo, id := o.repo, o.id
	read := func(row int) *httptest.ResponseRecorder {
		return markingGet(o.client, markingPath(id)+"/photos/"+strconv.Itoa(row))
	}
	if read(3).Code != http.StatusNotFound || read(2).Code != http.StatusOK {
		t.Errorf("до загрузки: строка 3 — %d, строка 2 — %d", read(3).Code, read(2).Code)
	}
	o.fillAdded()
	o.send("отправка без фото", o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, "В добавленной строке нет фото: загрузите его")

	o.photo("строка из файла", o.client, 2, pngPicture(t, 9), http.StatusBadRequest, "Фото загружается только к добавленной строке")
	o.photo("строка из файла, импортер", o.importer, 2, pngPicture(t, 9), http.StatusBadRequest, "Фото загружается только к добавленной строке")
	o.photo("строки нет", o.client, 77, pngPicture(t, 9), http.StatusBadRequest, "Строки 77 нет в таблице")
	o.photo("без файла", o.client, 3, nil, http.StatusBadRequest, "Выберите фото")
	o.photo("не картинка", o.client, 3, []byte("<svg onload=alert(1)>"), http.StatusBadRequest, "Нужна картинка JPG или PNG")
	o.photo("GIF", o.client, 3, []byte("GIF89a\x01\x00\x01\x00\x00\x00\x00;"), http.StatusBadRequest, "Нужна картинка JPG или PNG")
	o.photo("больше 10 МБ", o.client, 3, make([]byte, 10<<20+1), http.StatusBadRequest, "Фото больше 10 МБ")
	o.photo("много больше 10 МБ", o.client, 3, make([]byte, 13<<20), http.StatusBadRequest, "Фото больше 10 МБ")
	o.photo("чужой клиент", as(repo, 9, repository.RoleClient), 3, pngPicture(t, 9), http.StatusNotFound, "")
	store := repo.store
	repo.store, _ = photostore.New(photostore.Config{})
	o.photo("хранилище выключено", as(repo, 1, repository.RoleClient), 3, pngPicture(t, 9), http.StatusConflict, "Хранилище файлов не настроено")
	repo.store = store

	// Что бы ни загрузили, хранится и отдаётся JPEG тех же сторон; большое — уменьшенным.
	var jpg bytes.Buffer
	if err := jpeg.Encode(&jpg, image.NewRGBA(image.Rect(0, 0, 8, 8)), nil); err != nil {
		t.Fatal(err)
	}
	for _, picture := range []struct {
		name          string
		data          []byte
		width, height int
	}{{"JPG", jpg.Bytes(), 8, 8}, {"PNG", pngPicture(t, 9), 9, 3}, {"большой PNG", pngPicture(t, 3200), 1600, 1}} {
		o.photo(picture.name, o.client, 3, picture.data, http.StatusOK, "")
		key := storedRows(t, repo, id)[3].Photo
		if !photostore.IsMarkingKey(key) || !strings.HasPrefix(key, "marking/"+strconv.FormatInt(id, 10)+"-") || !strings.HasSuffix(key, ".jpg") {
			t.Errorf("%s: ключ %q", picture.name, key)
		}
		response := read(3)
		if response.Code != http.StatusOK || response.Header().Get("Content-Type") != "image/jpeg" || response.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("%s: %d %v", picture.name, response.Code, response.Header())
		}
		if width, height := jpegSize(t, response.Body.Bytes()); width != picture.width || height != picture.height {
			t.Errorf("%s: в хранилище %d×%d, ждали %d×%d", picture.name, width, height, picture.width, picture.height)
		}
	}
	var thumbs struct{ Photos map[string]string }
	if err := json.Unmarshal(markingGet(o.client, markingPath(id)+"/photos").Body.Bytes(), &thumbs); err != nil || len(thumbs.Photos) != 2 ||
		!strings.HasPrefix(thumbs.Photos["3"], "data:image/jpeg;base64,") {
		t.Errorf("превью: %v %v", thumbs.Photos, err)
	}
	// Фото проверку не старит: строку можно отправлять.
	o.send("отправка с фото", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	if row := storedRows(t, repo, id)[3]; row.Edit != "" || row.Photo == "" || !row.Added {
		t.Errorf("после отправки: %+v", row)
	}
	o.photo("закрыта владельцу", o.client, 3, pngPicture(t, 4), http.StatusConflict, "Заказ на модерации: изменения недоступны")
	// Открыта другая строка — эта всё равно закрыта.
	o.send("ещё строка", o.client, http.MethodPost, "/rows-request", `{"count":1}`, http.StatusOK, "")
	o.send("ещё строка", o.importer, http.MethodPost, "/rows-decision", `{"allow":true}`, http.StatusOK, "")
	o.photo("закрыта, открыта другая", o.client, 3, pngPicture(t, 4), http.StatusConflict, "Строка 3 файла на модерации")
	o.photo("импортеру можно", o.importer, 3, pngPicture(t, 4), http.StatusOK, "")

	readyForCodes(t, repo, id)
	decodeMarks(t, stagesPut(o.importer, id, `{"rows":[3],"stage":"received"}`))
	o.photo("строка с кодами", o.importer, 3, pngPicture(t, 6), http.StatusConflict, "коды уже выданы")
}

// Обычная отправка заказа с добавленной строкой тоже требует фото — если у заказа есть исходник (иначе хранилища нет).
func TestMarkingSubmitAddedRowPhoto(t *testing.T) {
	o := addedRowOrder(t)
	o.send("возврат", o.importer, http.MethodPost, "/return", "", http.StatusOK, "")
	o.fillAdded()
	o.send("без фото", o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, "В добавленной строке нет фото: загрузите его")
	source := o.repo.files[o.id].SourceKey
	o.repo.files[o.id].SourceKey = ""
	o.send("без исходника", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	o.repo.files[o.id].SourceKey = source
	o.send("возврат", o.importer, http.MethodPost, "/return", "", http.StatusOK, "")
	o.photo("фото", o.client, 3, pngPicture(t, 9), http.StatusOK, "")
	o.send("с фото", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	if file := o.repo.files[o.id]; file.SentCount != 2 || file.EditOpenCount != 0 || storedRows(t, o.repo, o.id)[3].Edit != "" {
		t.Errorf("после отправки: отправлено %d, открыто %d", file.SentCount, file.EditOpenCount)
	}
}

// Ключ фото в хранилище — внутренний: ни в одном ответе со строками его нет ни владельцу, ни импортеру. В базе он цел после
// сохранений, присланный в строке — не принимается; фото отдаётся, строка отправляется и правится.
func TestMarkingRowPhotoKeyHidden(t *testing.T) {
	o := addedRowOrder(t)
	o.fillAdded()
	o.photo("фото", o.client, 3, pngPicture(t, 9), http.StatusOK, "")
	key := storedRows(t, o.repo, o.id)[3].Photo
	if key == "" {
		t.Fatal("фото не сохранено")
	}
	hidden := func(name, body string) {
		t.Helper()
		if strings.Contains(body, key) || strings.Contains(body, `"photo":`) || !strings.Contains(body, `"added":true`) {
			t.Errorf("%s: виден ключ фото или нет добавленной строки: %.300s", name, body)
		}
		if stored := storedRows(t, o.repo, o.id); stored[3].Photo != key || stored[2].Photo != "" {
			t.Fatalf("%s: в базе ключи %q и %q, был %q", name, stored[2].Photo, stored[3].Photo, key)
		}
		if width, _ := jpegSize(t, markingGet(o.client, markingPath(o.id)+"/photos/3").Body.Bytes()); width != 9 {
			t.Errorf("%s: отдаётся не загруженное фото: ширина %d", name, width)
		}
	}
	forged := func(server *Server) string {
		return tableBody(t, server, o.id, func(rows map[int]*marking.Row) {
			rows[2].Photo, rows[3].Photo = "marking/1-чужой.jpg", "marking/1-чужой.jpg"
		})
	}
	ok := func(name string, server *Server, method, path, body string) {
		t.Helper()
		hidden(name, o.send(name, server, method, path, body, http.StatusOK, ""))
	}
	hidden("файл владельцу", markingGet(o.client, markingPath(o.id)).Body.String())
	hidden("файл импортеру", markingGet(o.importer, markingPath(o.id)).Body.String())
	ok("сохранение владельца", o.client, http.MethodPut, "", tableBody(t, o.client, o.id, nil))
	ok("сохранение импортером", o.importer, http.MethodPut, "", tableBody(t, o.importer, o.id, nil))
	ok("свой ключ от владельца", o.client, http.MethodPut, "", forged(o.client))
	ok("свой ключ от импортера", o.importer, http.MethodPut, "", forged(o.importer))
	ok("просьба о строках", o.client, http.MethodPost, "/rows-request", `{"count":1}`)
	ok("отзыв просьбы о строках", o.client, http.MethodDelete, "/rows-request", "")
	ok("просьба о строках", o.client, http.MethodPost, "/rows-request", `{"count":1}`)
	ok("отказ в строках", o.importer, http.MethodPost, "/rows-decision", `{"allow":false,"note":"нет"}`)

	o.send("отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	readyForCodes(t, o.repo, o.id)
	ok("выдача кодов", o.importer, http.MethodPut, "/stages", `{"rows":[2,3],"stage":"received"}`)
	ok("нанесены", o.client, http.MethodPost, "/rows/2/applied", `{"applied":true}`)
	ok("просьба о правке", o.client, http.MethodPost, "/rows/3/edit-request", "")
	ok("отзыв", o.client, http.MethodDelete, "/rows/3/edit-request", "")
	ok("просьба о правке", o.client, http.MethodPost, "/rows/3/edit-request", "")
	ok("отказ", o.importer, http.MethodPost, "/rows/3/edit-decision", `{"allow":false,"note":"нет"}`)
	ok("просьба о правке", o.client, http.MethodPost, "/rows/3/edit-request", "")
	ok("разрешение", o.importer, http.MethodPost, "/rows/3/edit-decision", `{"allow":true}`)
	ok("новая строка", o.importer, http.MethodPost, "/rows", "")
}

// «Проверка устарела» в отправленном заказе: владельцу — только по открытым ему строкам, сотруднику — только по остальным (их
// он и проверяет), и в файле, и в ответе сохранения. Владелец отправил строку — она снова в счёт у сотрудника. Неотправленный
// заказ — всем по всем строкам.
func TestMarkingStaleOpenRows(t *testing.T) {
	o := addedRowOrder(t)
	stale := func(name string, client, importer bool) {
		t.Helper()
		for who, tc := range map[string]struct {
			server *Server
			want   bool
		}{"владельцу": {o.client, client}, "импортеру": {o.importer, importer}, "администратору": {as(o.repo, 5, repository.RoleAdmin), importer}} {
			if file := decodeFile(t, markingGet(tc.server, markingPath(o.id)), http.StatusOK); file.Check == nil || file.Check.Stale != tc.want {
				t.Errorf("%s, %s: %+v", name, who, file.Check)
			}
		}
	}
	edit := func(name string, server *Server, row int, article string, want string) {
		t.Helper()
		o.send(name, server, http.MethodPut, "", tableBody(t, server, o.id, func(rows map[int]*marking.Row) { setValue(rows[row], "article", article) }), http.StatusOK, want)
	}
	stale("строку добавили", true, false)
	o.send("импортер сохраняет без правок", o.importer, http.MethodPut, "", tableBody(t, o.importer, o.id, nil), http.StatusOK, `"stale":false`)
	o.fillAdded()
	stale("после проверки", false, false)
	edit("владелец правит открытую", o.client, 3, "YY", `"stale":true`)
	stale("правка открытой строки", true, false)
	o.send("проверка", o.client, http.MethodPost, "/check", "", http.StatusOK, "")
	edit("импортер правит закрытую", o.importer, 2, "ZZ", `"stale":true`)
	stale("правка закрытой строки", false, true)
	o.send("владелец сохраняет без правок", o.client, http.MethodPut, "", tableBody(t, o.client, o.id, nil), http.StatusOK, `"stale":false`)
	edit("импортер вернул", o.importer, 2, "A1", `"stale":false`)

	o.photo("фото", o.client, 3, pngPicture(t, 9), http.StatusOK, "")
	o.send("отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	stale("после отправки", false, false)
	edit("импортер правит отправленную", o.importer, 3, "WW", `"stale":true`)
	stale("строка 3 снова в счёт", false, true)

	o.send("возврат", o.importer, http.MethodPost, "/return", "", http.StatusOK, "")
	stale("неотправленный", true, true)
}

// Фото строки: браузер сверяет ETag каждый раз; то же содержимое — 304 без тела, фото заменили — новое целиком.
func TestMarkingPhotoETag(t *testing.T) {
	o := addedRowOrder(t)
	get := func(etag string) *httptest.ResponseRecorder {
		request := httptest.NewRequest(http.MethodGet, markingPath(o.id)+"/photos/3", nil)
		if etag != "" {
			request.Header.Set("If-None-Match", etag)
		}
		return serveMarking(o.client, true, request)
	}
	o.photo("первое", o.client, 3, pngPicture(t, 9), http.StatusOK, "")
	first := get("")
	etag := first.Header().Get("ETag")
	if first.Code != http.StatusOK || len(etag) != 34 || first.Header().Get("Cache-Control") != "private, no-cache" {
		t.Fatalf("первое: %d %v", first.Code, first.Header())
	}
	if again := get(etag); again.Code != http.StatusNotModified || again.Body.Len() != 0 || again.Header().Get("ETag") != etag {
		t.Errorf("то же фото: %d, тело %d", again.Code, again.Body.Len())
	}
	if other := get(`"другой"`); other.Code != http.StatusOK || !bytes.Equal(other.Body.Bytes(), first.Body.Bytes()) {
		t.Errorf("другой ETag: %d", other.Code)
	}
	if width, _ := jpegSize(t, first.Body.Bytes()); width != 9 {
		t.Errorf("первое фото шириной %d", width)
	}
	o.photo("замена", o.client, 3, pngPicture(t, 12), http.StatusOK, "")
	replaced := get(etag)
	if replaced.Code != http.StatusOK || replaced.Header().Get("ETag") == etag {
		t.Fatalf("заменённое фото: %d %v", replaced.Code, replaced.Header())
	}
	if width, _ := jpegSize(t, replaced.Body.Bytes()); width != 12 {
		t.Errorf("заменённое фото шириной %d", width)
	}
}

// prints — отпечатки последней проверки (checked_rows) заказа.
func (o editOrder) prints() map[string]string {
	o.t.Helper()
	var prints map[string]string
	if err := json.Unmarshal(o.repo.files[o.id].CheckedRows, &prints); err != nil {
		o.t.Fatal(err)
	}
	return prints
}

// remarked — server проверяет заказ: ИИ находит замечание к сезону первого сочетания, server его разбирает (строка с ним
// остаётся с отпечатком «*»).
func (o editOrder) remarked(server *Server, row int) {
	o.t.Helper()
	useSlots(server, o.repo, &checkSlot{markingSlot: markingSlot{name: "checker"}, reply: `{"items":[{"id":1,"field":"usage","text":"сезон?"}]}`}, &markingSlot{name: "second"})
	o.send("проверка с замечанием", server, http.MethodPost, "/check", "", http.StatusOK, "сезон?")
	o.send("разобрал", server, http.MethodPut, "", strings.TrimSuffix(tableBody(o.t, server, o.id, nil), "}")+`,"changed":[],"remarks":[]}`, http.StatusOK, "")
	if got := o.prints()["s"+strconv.Itoa(row)]; got != "*" || o.repo.files[o.id].RemarkCount != 0 {
		o.t.Fatalf("отпечаток строки %d — %q, замечаний %d", row, got, o.repo.files[o.id].RemarkCount)
	}
}

const uncheckedOpen = "Сначала проверьте строки на правке: нажмите «Проверить»"

// Открытые строки на модерацию отправляет их владелец — автор заказа — или администратор: импортер, который ведёт заказ, —
// нет, строка остаётся открытой.
func TestMarkingSubmitOpenRowAuthor(t *testing.T) {
	for _, name := range []string{"автор", "администратор"} {
		o := addedRowOrder(t)
		o.fillAdded()
		o.photo("фото", o.client, 3, pngPicture(t, 9), http.StatusOK, "")
		o.send("импортер", o.importer, http.MethodPost, "/submit", "", http.StatusConflict, "Заказ на модерации: изменения недоступны")
		if row := storedRows(t, o.repo, o.id)[3]; row.Edit != marking.EditOpen || o.repo.files[o.id].EditOpenCount != 1 || o.view(o.client).row(3).Locked {
			t.Errorf("%s: после отказа импортеру строка %+v", name, row)
		}
		admin := as(o.repo, 5, repository.RoleAdmin)
		server := o.client
		if name == "администратор" {
			server = admin
		}
		o.send(name, server, http.MethodPost, "/submit", "", http.StatusOK, "")
		if row := storedRows(t, o.repo, o.id)[3]; row.Edit != "" || o.repo.files[o.id].EditOpenCount != 0 || !o.view(o.client).row(3).Locked {
			t.Errorf("%s: после отправки строка %+v", name, row)
		}
		o.send("открытых нет, импортер", o.importer, http.MethodPost, "/submit", "", http.StatusConflict, "Заказ уже на модерации")
		o.send("открытых нет, администратор", admin, http.MethodPost, "/submit", "", http.StatusConflict, "Заказ уже на модерации")
	}
}

// Пока фото грузилось, таблицу сохранили: ключ ставится по свежей таблице, правка цела, в хранилище — один объект. Строку за это
// время отправили, удалили или выдали ей коды — отказ, прежнее фото на месте. Таблица меняется при каждой попытке — 409.
func TestMarkingRowPhotoRace(t *testing.T) {
	ready := func(t *testing.T) (o editOrder, objects func() int) {
		o = addedRowOrder(t)
		o.fillAdded()
		o.photo("прежнее фото", o.client, 3, pngPicture(t, 9), http.StatusOK, "")
		return o, func() int {
			t.Helper()
			list, err := o.repo.store.List(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			return len(list)
		}
	}
	// once — change один раз, между чтением заказа и записью ключа; attempts — сколько раз ключ пытались записать.
	once := func(o editOrder, change func()) (attempts *int) {
		attempts = new(int)
		o.repo.beforeStages = func() {
			if *attempts++; *attempts == 1 {
				hook := o.repo.beforeStages
				o.repo.beforeStages = nil // change сам может писать статусы
				change()
				o.repo.files[o.id].UpdatedAt = o.repo.files[o.id].UpdatedAt.Add(time.Second)
				o.repo.beforeStages = hook
			}
		}
		return attempts
	}

	o, objects := ready(t)
	stored, previous := objects(), storedRows(t, o.repo, o.id)[3].Photo
	attempts := once(o, func() {
		o.send("сохранение", o.client, http.MethodPut, "", tableBody(t, o.client, o.id, func(rows map[int]*marking.Row) { setValue(rows[3], "article", "ZZ") }), http.StatusOK, "ZZ")
	})
	if response := o.upload(o.client, 3, pngPicture(t, 12)); !markingDone(response) {
		t.Fatalf("загрузка поверх сохранения: %d %s", response.Code, response.Body)
	}
	row := storedRows(t, o.repo, o.id)[3]
	if row.Cells["article"].Value != "ZZ" || row.Photo == previous || row.Photo == "" || *attempts != 2 || objects() != stored+1 {
		t.Errorf("после загрузки: артикул %q, фото %q, попыток %d, объектов %d", row.Cells["article"].Value, row.Photo, *attempts, objects()-stored)
	}
	if width, _ := jpegSize(t, markingGet(o.client, markingPath(o.id)+"/photos/3").Body.Bytes()); width != 12 {
		t.Errorf("отдаётся фото шириной %d", width)
	}

	for _, tc := range []struct {
		name, want string
		code       int
		importer   bool // загружает импортер, строка уже отправлена
		change     func(o editOrder)
	}{
		{"строку отправили", "Строка 3 файла на модерации", http.StatusConflict, false, func(o editOrder) {
			o.send("отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
		}},
		{"строку удалили", "Строки 3 нет в таблице", http.StatusBadRequest, false, func(o editOrder) {
			o.send("удаление", o.client, http.MethodPut, "", strings.TrimSuffix(tableBody(t, o.client, o.id, nil), "}")+`,"changed":[],"removed":[3]}`, http.StatusOK, "")
		}},
		{"строке выдали коды", "коды уже выданы", http.StatusConflict, true, func(o editOrder) {
			decodeMarks(t, stagesPut(o.importer, o.id, `{"rows":[3],"stage":"received"}`))
		}},
	} {
		o, _ := ready(t)
		server := o.client
		if tc.importer {
			o.send("отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
			readyForCodes(t, o.repo, o.id)
			server = o.importer
		}
		previous := storedRows(t, o.repo, o.id)[3].Photo
		attempts := once(o, func() { tc.change(o) })
		if response := o.upload(server, 3, pngPicture(t, 12)); response.Code != tc.code || !strings.Contains(response.Body.String(), tc.want) {
			t.Errorf("%s: %d %s", tc.name, response.Code, response.Body)
		}
		if row, ok := storedRows(t, o.repo, o.id)[3]; *attempts != 1 || ok && row.Photo != previous || ok != (tc.name != "строку удалили") {
			t.Errorf("%s: попыток %d, строка %+v", tc.name, *attempts, row)
		}
	}

	o, objects = ready(t)
	stored, previous = objects(), storedRows(t, o.repo, o.id)[3].Photo
	tries := 0
	o.repo.beforeStages = func() {
		tries++
		o.repo.files[o.id].UpdatedAt = o.repo.files[o.id].UpdatedAt.Add(time.Second)
	}
	if response := o.upload(o.client, 3, pngPicture(t, 12)); response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Таблица изменилась, повторите") {
		t.Errorf("вечная гонка: %d %s", response.Code, response.Body)
	}
	if row := storedRows(t, o.repo, o.id)[3]; tries != 3 || row.Photo != previous || objects() != stored+1 {
		t.Errorf("вечная гонка: попыток %d, фото %q, новых объектов %d", tries, row.Photo, objects()-stored)
	}
}

// Строка была в замечаниях прошлой проверки («*» — менять можно без новой), но её открыли для правки: владелец меняет поле и
// должен проверить заново. Отпечатки остальных строк целы, число проверенных пересчитано.
func TestMarkingOpenRowNeedsCheck(t *testing.T) {
	repo, id := markedOrder(t)
	o := newEditOrder(t, repo, id)
	o.remarked(as(repo, 2, repository.RoleImporter), 5)
	before, checked := o.prints(), repo.files[id].CheckedCount
	if checked != 3 {
		t.Fatalf("проверено строк %d из 3", checked)
	}
	o.openRow(5)
	after := maps.Clone(before)
	delete(after, "5")
	delete(after, "s5")
	if got := o.prints(); !maps.Equal(got, after) || len(got) != 4 || repo.files[id].CheckedCount != 2 {
		t.Errorf("отпечатки %v, было %v; проверено %d", got, before, repo.files[id].CheckedCount)
	}
	o.send("отправка без правок", o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, uncheckedOpen)
	o.send("правка", o.client, http.MethodPut, "", tableBody(t, o.client, id, func(rows map[int]*marking.Row) { setValue(rows[5], "article", "NEW") }), http.StatusOK, `"stale":true`)
	o.send("отправка без проверки", o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, uncheckedOpen)
	o.send("проверка", o.client, http.MethodPost, "/check", "", http.StatusOK, "")
	if got := o.prints(); got["s5"] == "" || got["s6"] != before["s6"] || got["s7"] != before["s7"] || repo.files[id].CheckedCount != 3 {
		t.Errorf("после проверки: %v, проверено %d", got, repo.files[id].CheckedCount)
	}
	o.send("отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")

	// Отказ отпечатков не трогает.
	before = o.prints()
	o.send("просьба", o.client, http.MethodPost, "/rows/6/edit-request", "", http.StatusOK, "")
	o.send("отказ", o.importer, http.MethodPost, "/rows/6/edit-decision", `{"allow":false,"note":"нет"}`, http.StatusOK, "")
	if got := o.prints(); !maps.Equal(got, before) || repo.files[id].CheckedCount != 3 {
		t.Errorf("после отказа: %v, проверено %d", got, repo.files[id].CheckedCount)
	}
}

// Заказ из одной строки: её открыли для правки — отпечатков не осталось совсем, но проверка устарела, а не «проверено всё».
func TestMarkingOnlyRowOpenedStale(t *testing.T) {
	repo, id := sentOrder(t)
	repo.files[id].AssigneeID = new(int64(2))
	repo.users[2] = repository.User{ID: 2, Name: "Иван", Role: repository.RoleImporter}
	o := newEditOrder(t, repo, id)
	readyForCodes(t, repo, id)
	decodeMarks(t, stagesPut(o.importer, id, `{"rows":[2],"stage":"received"}`))
	stale := func() bool {
		t.Helper()
		file := decodeFile(t, markingGet(o.client, markingPath(id)), http.StatusOK)
		return file.Check != nil && file.Check.Stale
	}
	if stale() {
		t.Fatal("устарела до правки")
	}
	o.openRow(2)
	if len(o.prints()) != 0 || !stale() || repo.files[id].CheckedCount != 0 {
		t.Errorf("отпечатки %s, устарела %v, проверено %d", repo.files[id].CheckedRows, stale(), repo.files[id].CheckedCount)
	}
	o.send("без проверки", o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, uncheckedOpen)
	o.send("проверка", o.client, http.MethodPost, "/check", "", http.StatusOK, "")
	if stale() {
		t.Error("устарела после проверки")
	}
	o.send("отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
}

// Последнюю строку с отпечатком «*» удалили, новая получила тот же номер — отпечаток прежней ей не достаётся: и своя новая
// строка до отправки, и строка по просьбе в отправленном заказе.
func TestMarkingAddedRowNeedsCheck(t *testing.T) {
	for _, sent := range []bool{true, false} {
		o := addedRowOrder(t)
		if !sent {
			o.send("возврат", o.importer, http.MethodPost, "/return", "", http.StatusOK, "")
		}
		o.fillAdded()
		o.repo.files[o.id].SourceKey = "" // фото не требуется: речь о проверке
		o.remarked(as(o.repo, 1, repository.RoleClient), 3)
		own := o.prints()["s2"]
		o.send("удаление", o.client, http.MethodPut, "", strings.TrimSuffix(tableBody(t, o.client, o.id, nil), "}")+`,"changed":[],"removed":[3]}`, http.StatusOK, "")
		if sent {
			o.send("просьба", o.client, http.MethodPost, "/rows-request", `{"count":1}`, http.StatusOK, "")
			o.send("разрешение", o.importer, http.MethodPost, "/rows-decision", `{"allow":true}`, http.StatusOK, "")
		} else {
			o.send("новая строка", o.client, http.MethodPost, "/rows", "", http.StatusOK, "")
		}
		rows := storedRows(t, o.repo, o.id)
		if prints := o.prints(); len(rows) != 2 || !rows[3].Added || prints["s3"] != "" || prints["3"] != "" || prints["s2"] != own || o.repo.files[o.id].CheckedCount != 1 {
			t.Fatalf("отправлен %v: строк %d, отпечатки %v, проверено %d", sent, len(rows), prints, o.repo.files[o.id].CheckedCount)
		}
		o.send("заполнение", o.client, http.MethodPut, "", tableBody(t, o.client, o.id, func(rows map[int]*marking.Row) { rows[3].Cells = cellsAs(rows[2], "A3") }), http.StatusOK, `"stale":true`)
		want := uncheckedOpen
		if !sent {
			want = "После проверки таблицу изменили: проверьте её ещё раз"
		}
		o.send("отправка без проверки", o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, want)
		o.send("проверка", o.client, http.MethodPost, "/check", "", http.StatusOK, "")
		o.send("отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	}
}

// Проверка старого образца (нет ключей «s…») и проверка без отпечатков открытую строку проверенной не делают.
func TestMarkingSubmitOpenRowOldCheck(t *testing.T) {
	for _, prints := range []string{`{"2":"ab","3":"cd"}`, "null", ""} {
		o := addedRowOrder(t)
		o.fillAdded()
		o.photo("фото", o.client, 3, pngPicture(t, 9), http.StatusOK, "")
		o.repo.files[o.id].CheckedRows = repository.JSON(prints)
		o.send("отпечатки "+prints, o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, uncheckedOpen)
		o.send("проверка", o.client, http.MethodPost, "/check", "", http.StatusOK, "")
		o.send("после проверки", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	}
}

// Просил строки, а заказ вернули: до отправки он добавляет их сам, поэтому повторная отправка снимает и просьбу, и отказ.
func TestMarkingSubmitDropsRowsRequest(t *testing.T) {
	for _, refused := range []bool{false, true} {
		repo, id := sentOrder(t)
		repo.files[id].AssigneeID = new(int64(2))
		repo.users[2] = repository.User{ID: 2, Name: "Иван", Role: repository.RoleImporter}
		o := newEditOrder(t, repo, id)
		o.send("просьба", o.client, http.MethodPost, "/rows-request", `{"count":3}`, http.StatusOK, `"rowsAsked":3`)
		if refused {
			o.send("отказ", o.importer, http.MethodPost, "/rows-decision", `{"allow":false,"note":"много"}`, http.StatusOK, `"rowsNote":"много"`)
		}
		o.send("возврат", o.importer, http.MethodPost, "/return", "", http.StatusOK, "")
		o.send("отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
		body := markingGet(o.client, markingPath(id)).Body.String()
		if repo.files[id].SentCount != 1 || !strings.Contains(body, `"rowsAsked":0,"rowsNote":""`) || o.item(o.importer).RowsAsked != 0 {
			t.Errorf("отказ %v: %.300s", refused, body)
		}
	}
}

// Строку открыли для правки, пока импортер проверял весь заказ: итог его проверки не должен вернуть ей отпечаток — владелец
// меняет её и обязан проверить сам.
func TestMarkingRowOpenedDuringCheck(t *testing.T) {
	repo, id := markedOrder(t)
	o := newEditOrder(t, repo, id)
	importer := as(repo, 2, repository.RoleImporter)
	slot := &checkSlot{markingSlot: markingSlot{name: "checker"}, reply: `{"items":[{"id":1,"field":"usage","text":"сезон?"}]}`}
	slot.beforeReply = func() {
		slot.beforeReply = nil
		o.openRow(5)
	}
	useSlots(importer, repo, slot, &markingSlot{name: "second"})
	markingSend(importer, http.MethodPost, markingPath(id)+"/check", "")
	body := tableBody(t, o.client, id, func(rows map[int]*marking.Row) { setValue(rows[5], "article", "NEW") })
	o.send("правка", o.client, http.MethodPut, "", strings.TrimSuffix(body, "}")+`,"remarks":[]}`, http.StatusOK, "")
	o.send("отправка без своей проверки", o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, uncheckedOpen)
}

// Импортер, который ведёт заказ, или администратор забирает разрешение на правку: строка снова обычная — без правки, кодов и
// статуса, владельцу закрыта, его правки больше не принимаются; коды остальных строк целы. Владельцу — 409, другому импортеру
// и логисту — 403, чужому клиенту и модератору — 404, строки нет — 400, строка не на правке — 409. Отказы ничего не меняют.
func TestMarkingRowEditClose(t *testing.T) {
	const path, closed = "/rows/5/edit-decision", "Маркировки уже выданы: изменения недоступны"
	for _, name := range []string{"импортер", "администратор"} {
		repo, id := markedOrder(t)
		repo.users[shipStranger] = repository.User{ID: shipStranger, Role: repository.RoleClient}
		o := newEditOrder(t, repo, id)
		o.send("просьба", o.client, http.MethodPost, "/rows/5/edit-request", "", http.StatusOK, `"edit":"asked"`)
		o.send("ещё не разрешили", o.importer, http.MethodDelete, path, "", http.StatusConflict, "Строка не на правке")
		o.send("разрешение", o.importer, http.MethodPost, path, `{"allow":true}`, http.StatusOK, `"edit":"open"`)
		codes := len(repo.codes)

		o.send("владелец", o.client, http.MethodDelete, path, "", http.StatusConflict, closed)
		o.send("чужой клиент", as(repo, shipStranger, repository.RoleClient), http.MethodDelete, path, "", http.StatusNotFound, "Файл не найден")
		o.send("модератор", as(repo, 4, repository.RoleModerator), http.MethodDelete, path, "", http.StatusNotFound, "Файл не найден")
		o.send("другой импортер", as(repo, 3, repository.RoleImporter), http.MethodDelete, path, "", http.StatusForbidden, "Заказ ведёт другой импортер: только просмотр")
		o.send("логист", as(repo, shipCargo, repository.RoleCargo), http.MethodDelete, path, "", http.StatusForbidden, "")
		o.send("нет строки", o.importer, http.MethodDelete, "/rows/99/edit-decision", "", http.StatusBadRequest, "Строки 99 нет")
		repo.files[id].AssigneeID = nil
		o.send("импортер, заказ не взят", o.importer, http.MethodDelete, path, "", http.StatusForbidden, "Сначала возьмите заказ в работу")
		repo.files[id].AssigneeID = new(int64(2))

		server := o.importer
		if name == "администратор" {
			server = as(repo, 5, repository.RoleAdmin)
		}
		o.send(name, server, http.MethodDelete, path, "", http.StatusOK, "")
		row := storedRows(t, repo, id)[5]
		if row.Edit != "" || row.Stage != "" || row.Marks != 0 || repo.files[id].EditOpenCount != 0 || len(repo.codes) != codes || !o.view(o.client).row(5).Locked {
			t.Errorf("%s: после закрытия правки строка %+v, открытых %d, кодов %d из %d", name, row, repo.files[id].EditOpenCount, len(repo.codes), codes)
		}
		o.send("повтор", server, http.MethodDelete, path, "", http.StatusConflict, "Строка не на правке")
		body := tableBody(t, o.client, id, func(rows map[int]*marking.Row) { setValue(rows[5], "article", "NEW") })
		o.send("правка владельца", o.client, http.MethodPut, "", body, http.StatusConflict, closed)
		o.send("отправка владельца", o.client, http.MethodPost, "/submit", "", http.StatusConflict, closed)
	}
}

// Строку изменили, пока шла проверка: проверка смотрела прежнюю строку, и её «*» (строка попала в замечания) не остаётся —
// иначе новую строку приняли бы без проверки. Проверка всего заказа импортером: владелец сохранил открытую строку, правку
// закрыли — сотруднику проверка устарела. Своя проверка владельца: он изменил строку из второй вкладки — отправить её без
// новой проверки нельзя. Отпечатки остальных строк на месте.
func TestMarkingRowChangedDuringCheck(t *testing.T) {
	const reply = `{"items":[{"id":1,"field":"usage","text":"сезон?"}]}`
	edit := func(o editOrder, article string) string {
		return tableBody(t, o.client, o.id, func(rows map[int]*marking.Row) { setValue(rows[5], "article", article) })
	}
	repo, id := markedOrder(t)
	o := newEditOrder(t, repo, id)
	o.openRow(5)
	importer := as(repo, 2, repository.RoleImporter)
	slot := &checkSlot{markingSlot: markingSlot{name: "checker"}, reply: reply}
	slot.beforeReply = func() {
		slot.beforeReply = nil
		o.send("правка владельца", o.client, http.MethodPut, "", edit(o, "NEW"), http.StatusOK, "")
		o.send("закрытие правки", o.importer, http.MethodDelete, "/rows/5/edit-decision", "", http.StatusOK, "")
	}
	useSlots(importer, repo, slot, &markingSlot{name: "second"})
	o.send("проверка импортера", importer, http.MethodPost, "/check", "", http.StatusOK, "сезон?")
	prints := o.prints()
	if _, ok := prints["s5"]; ok || prints["5"] != "" || prints["s6"] == "" {
		t.Errorf("отпечатки после проверки импортера: %v", prints)
	}
	o.send("импортер разобрал замечание", importer, http.MethodPut, "", strings.TrimSuffix(tableBody(t, importer, id, nil), "}")+`,"changed":[],"remarks":[]}`, http.StatusOK, `"stale":true`)

	repo, id = markedOrder(t)
	o = newEditOrder(t, repo, id)
	o.openRow(5)
	slot = &checkSlot{markingSlot: markingSlot{name: "checker"}, reply: reply}
	slot.beforeReply = func() {
		slot.beforeReply = nil
		o.send("правка из второй вкладки", o.client, http.MethodPut, "", edit(o, "NEW"), http.StatusOK, "")
	}
	useSlots(o.client, repo, slot, &markingSlot{name: "second"})
	o.send("проверка владельца", o.client, http.MethodPost, "/check", "", http.StatusOK, "сезон?")
	if _, ok := o.prints()["s5"]; ok {
		t.Errorf("отпечатки после проверки владельца: %v", o.prints())
	}
	o.send("владелец разобрал замечание", o.client, http.MethodPut, "", strings.TrimSuffix(edit(o, "NEW"), "}")+`,"remarks":[]}`, http.StatusOK, "")
	o.send("отправка без новой проверки", o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, uncheckedOpen)
}
