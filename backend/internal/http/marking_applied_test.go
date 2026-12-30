package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/xuri/excelize/v2"
)

// setApplied — POST «Коды нанесены» строки row заказа id от server.
func setApplied(server *Server, id int64, row int, applied bool) *httptest.ResponseRecorder {
	return markingSend(server, http.MethodPost, markingPath(id)+"/rows/"+strconv.Itoa(row)+"/applied", `{"applied":`+strconv.FormatBool(applied)+`}`)
}

// applyRows — владелец 1 заказа id (роль — из repo.users) отмечает «Коды нанесены» у строк rows: 200.
func applyRows(t *testing.T, repo *markingRepository, id int64, rows ...int) {
	t.Helper()
	owner := as(repo, 1, repo.users[1].Role)
	for _, row := range rows {
		if response := setApplied(owner, id, row, true); response.Code != http.StatusOK {
			t.Fatalf("нанести строку %d: %d %s", row, response.Code, response.Body.String())
		}
	}
}

// appliedCount — отметки «Коды нанесены» заказа id в списке server.
func appliedCount(t *testing.T, server *Server, id int64) int {
	t.Helper()
	for _, item := range markingList(t, server) {
		if item.ID == id {
			return item.Applied
		}
	}
	t.Fatalf("заказа %d нет в списке", id)
	return 0
}

// «Коды нанесены»: до открытия маркировок — 409; сотрудникам — 403, чужому клиенту — 404; строки нет или нет applied —
// 400, у отклонённой строки — 409; владелец ставит и снимает отметку (ответ — файл, маркировки не закрываются), повтор —
// без записи; в списке — число отмеченных строк.
func TestMarkingRowApplied(t *testing.T) {
	repo, id := pendingOrder(t)
	repo.users[shipStranger] = repository.User{ID: shipStranger, Role: repository.RoleClient}
	client := as(repo, 1, repository.RoleClient)
	conflict := func(name string, response *httptest.ResponseRecorder, message string) {
		t.Helper()
		if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), message) {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
	before := *repo.files[id]
	conflict("до открытия", setApplied(client, id, 5, true), "Коды строки ещё не получены")
	if !reflectEqualFile(before, *repo.files[id]) {
		t.Error("до открытия: заказ изменён")
	}
	decodeMarks(t, resolveLast(as(repo, 5, repository.RoleAdmin), id))
	before = *repo.files[id]
	// Заказ клиента: ведущий импортёр и администратор за него не действуют — 403, модератору заказ чужой — 404.
	for role, tc := range map[string]struct {
		user int64
		code int
	}{repository.RoleImporter: {2, http.StatusForbidden}, repository.RoleModerator: {4, http.StatusNotFound}, repository.RoleAdmin: {5, http.StatusForbidden}} {
		if response := setApplied(as(repo, tc.user, role), id, 5, true); response.Code != tc.code {
			t.Errorf("%s: %d %s", role, response.Code, response.Body.String())
		}
	}
	request := httptest.NewRequest(http.MethodPost, markingPath(id)+"/rows/5/applied", strings.NewReader(`{"applied":true}`))
	if response := serveMarking(client, false, request); response.Code != http.StatusUnauthorized {
		t.Errorf("без входа: %d", response.Code)
	}
	if response := setApplied(as(repo, shipStranger, repository.RoleClient), id, 5, true); response.Code != http.StatusNotFound {
		t.Errorf("чужой клиент: %d %s", response.Code, response.Body.String())
	}
	if response := setApplied(client, id, 99, true); response.Code != http.StatusBadRequest {
		t.Errorf("нет строки: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(client, http.MethodPost, markingPath(id)+"/rows/5/applied", `{}`); response.Code != http.StatusBadRequest {
		t.Errorf("без applied: %d %s", response.Code, response.Body.String())
	}
	conflict("отклонённая строка", setApplied(client, id, 7, true), "Коды строки ещё не получены")
	if !reflectEqualFile(before, *repo.files[id]) {
		t.Error("отказы изменили заказ")
	}

	view := decodeMarks(t, setApplied(client, id, 5, true))
	if !view.row(5).Applied || view.row(6).Applied || view.MarksOpenedAt == nil || repo.files[id].MarksOpenedAt == nil || !storedRows(t, repo, id)[5].Applied {
		t.Errorf("отметка: ответ %+v, открыт %v", view.row(5), repo.files[id].MarksOpenedAt)
	}
	before = *repo.files[id]
	if view := decodeMarks(t, setApplied(client, id, 5, true)); !view.row(5).Applied || !reflectEqualFile(before, *repo.files[id]) {
		t.Error("повтор отметки записал заказ")
	}
	for name, server := range map[string]*Server{"клиент": client, "администратор": as(repo, 5, repository.RoleAdmin)} {
		if got := appliedCount(t, server, id); got != 1 {
			t.Errorf("%s: в списке нанесено %d", name, got)
		}
	}
	if view := decodeMarks(t, setApplied(client, id, 5, false)); view.row(5).Applied || storedRows(t, repo, id)[5].Applied || repo.files[id].MarksOpenedAt == nil {
		t.Errorf("снятие: %+v", view.row(5))
	}

	// Гонка: заказ изменился между чтением и записью — 409, отметки нет.
	repo.beforeStages = func() { repo.files[id].UpdatedAt = repo.files[id].UpdatedAt.Add(1) }
	conflict("гонка", setApplied(client, id, 5, true), "Таблица изменилась, повторите")
	repo.beforeStages = nil
	if storedRows(t, repo, id)[5].Applied {
		t.Error("гонка: отметка записана")
	}
}

// Сохранение таблицы переносит отметку из сохранённой строки: присланные applied не действуют. Отметку сняли, статус строки
// сменили — отметки остальных строк владелец видит и дальше (доступ не закрывается); маркировки закрыты — отметок не видно
// ни в файле, ни в списке владельца (сотрудникам — видно).
func TestMarkingRowAppliedKept(t *testing.T) {
	repo, id := markedOrder(t)
	applyRows(t, repo, id, 5)

	var rows []map[string]any
	if err := json.Unmarshal(repo.files[id].TableRows, &rows); err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		row["applied"] = row["sourceRow"] != float64(5) // подделка: снять у 5, поставить у 6 и 7
	}
	body, _ := json.Marshal(map[string]any{"sheet": repo.files[id].Sheet, "rows": rows})
	importer := as(repo, 2, repository.RoleImporter)
	if response := markingSend(importer, http.MethodPut, markingPath(id), string(body)); response.Code != http.StatusOK {
		t.Fatalf("сохранение: %d %s", response.Code, response.Body.String())
	}
	if stored := storedRows(t, repo, id); !stored[5].Applied || stored[6].Applied || stored[7].Applied {
		t.Errorf("после сохранения: 5 %v, 6 %v, 7 %v", stored[5].Applied, stored[6].Applied, stored[7].Applied)
	}

	applyRows(t, repo, id, 6)
	client := as(repo, 1, repository.RoleClient)
	decodeMarks(t, setApplied(client, id, 5, false))
	decodeFile(t, stagesPut(importer, id, `{"rows":[5],"stage":"processing"}`), http.StatusOK)
	if stored := storedRows(t, repo, id); stored[5].Applied || !stored[6].Applied || repo.files[id].MarksOpenedAt == nil {
		t.Fatalf("смена статуса: 5 %v, 6 %v, открыт %v", stored[5].Applied, stored[6].Applied, repo.files[id].MarksOpenedAt)
	}
	if view := decodeMarks(t, markingGet(client, markingPath(id))); view.row(5).Applied || !view.row(6).Applied || appliedCount(t, client, id) != 1 {
		t.Errorf("клиенту после смены статуса строки 5: 5 %v, 6 %v", view.row(5).Applied, view.row(6).Applied)
	}
	// Снова выданные коды — без отметки.
	decodeFile(t, stagesPut(importer, id, `{"rows":[5],"stage":"received"}`), http.StatusOK)
	if storedRows(t, repo, id)[5].Applied {
		t.Error("новые коды строки — с отметкой")
	}

	// С отметкой заказ не вернуть (TestMarkingReturnApplied): маркировки закрыты, как у заказов, возвращённых раньше.
	repo.files[id].SentCount, repo.files[id].ReturnedAt, repo.files[id].MarksOpenedAt = 0, new(time.Now()), nil
	response := markingGet(client, markingPath(id))
	if view := decodeMarks(t, response); view.row(6).Applied || strings.Contains(response.Body.String(), `"applied"`) {
		t.Errorf("клиенту при закрытых маркировках видна отметка: %s", response.Body.String())
	}
	if got := appliedCount(t, client, id); got != 0 {
		t.Errorf("клиенту при закрытых маркировках в списке нанесено %d", got)
	}
	if got := appliedCount(t, as(repo, 5, repository.RoleAdmin), id); got != 1 {
		t.Errorf("администратору в списке нанесено %d", got)
	}
	if view := decodeMarks(t, markingGet(importer, markingPath(id))); !view.row(6).Applied {
		t.Error("импортеру не видна отметка")
	}
}

// Отправка логистике: строка без отметки — 400 с артикулом и заказом, ничего не отправлено; снять отметку строки, коды
// которой уже у логистики, — 409; строку без артикула называет номер.
func TestMarkingShipmentNeedsApplied(t *testing.T) {
	repo, id := shipmentOrder(t)
	client := as(repo, shipClient, repository.RoleClient)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
	if response := setApplied(client, id, 5, false); response.Code != http.StatusConflict ||
		!strings.Contains(response.Body.String(), "Коды строки уже отправлены: отметку не снять") || !storedRows(t, repo, id)[5].Applied {
		t.Errorf("снять после отправки: %d %s", response.Code, response.Body.String())
	}
	decodeMarks(t, setApplied(client, id, 6, false))
	before := shipState(repo)
	response := markingSend(client, http.MethodPost, "/api/marking/shipments", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`))
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "Строка «A6» заказа «заказ.xlsx»: сначала нанесите коды") ||
		shipState(repo) != before {
		t.Errorf("ненанесённая строка: %d %s", response.Code, response.Body.String())
	}
	setCells(t, repo, id, "article", map[int]string{6: ""})
	response = markingSend(client, http.MethodPost, "/api/marking/shipments", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`))
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "Строка «6» заказа") {
		t.Errorf("без артикула: %d %s", response.Code, response.Body.String())
	}
	applyRows(t, repo, id, 6)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`)
}

// Поставщик — владелец заказа, как клиент: отмечает «Коды нанесены», видит логистику, отправляет коды, находит передачу
// по ключу и видит свои передачи; склад ему закрыт.
func TestMarkingSupplierShipment(t *testing.T) {
	repo, id := shipmentOrder(t)
	repo.users[1] = repository.User{ID: 1, Name: "Поставщик", Role: repository.RoleSupplier}
	supplier := as(repo, 1, repository.RoleSupplier)
	decodeMarks(t, setApplied(supplier, id, 6, false))
	applyRows(t, repo, id, 6)
	if response := markingGet(supplier, "/api/marking/cargos"); response.Code != http.StatusOK || !strings.Contains(response.Body.String(), "Карго Восток") {
		t.Errorf("логистика: %d %s", response.Code, response.Body.String())
	}
	body := keyBody(shipCargo, id, `"supplier-1"`, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
	shipment := decodeShipment(t, markingSend(supplier, http.MethodPost, "/api/marking/shipments", body), http.StatusCreated)
	if shipment.ClientID != 1 || shipment.CodeCount != 2 {
		t.Errorf("передача поставщика: %+v", shipment.MarkingShipment)
	}
	if found := decodeShipment(t, markingGet(supplier, "/api/marking/shipments/by-key/supplier-1"), http.StatusOK); found.ID != shipment.ID {
		t.Errorf("по ключу: %d", found.ID)
	}
	if list := shipmentList(t, supplier); len(list) != 1 || list[0].ID != shipment.ID {
		t.Errorf("список передач поставщика: %+v", list)
	}
	if response := markingGet(supplier, "/api/marking/stock"); response.Code != http.StatusForbidden {
		t.Errorf("склад поставщику: %d %s", response.Code, response.Body.String())
	}
}

// Коды строки файлом Excel: заголовки, по коду в строке в порядке выдачи (текстом), код коробки — номер коробки и число
// коробок из трёх цифр, имя файла — по артикулу строки. Владельцу до открытия, строке без кодов и
// чужому — 404; сотруднику — до открытия тоже.
func TestMarkingRowCodesXLSX(t *testing.T) {
	repo, id := pendingOrder(t)
	setCells(t, repo, id, "article", map[int]string{5: "0123"})
	setCells(t, repo, id, "boxes", map[int]string{5: "2"})
	repo.users[shipStranger] = repository.User{ID: shipStranger, Role: repository.RoleClient}
	path := markingPath(id) + "/rows/"
	client := as(repo, 1, repository.RoleClient)
	notFound := func(name string, server *Server, target string, message string) {
		t.Helper()
		if response := markingGet(server, target); response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), message) {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
	notFound("клиенту до открытия", client, path+"5/codes.xlsx", "Кодов нет")
	notFound("строка без кодов", as(repo, 2, repository.RoleImporter), path+"7/codes.xlsx", "Кодов нет")
	notFound("чужой клиент", as(repo, shipStranger, repository.RoleClient), path+"5/codes.xlsx", "Файл не найден")
	if response := markingGet(as(repo, 2, repository.RoleImporter), path+"5/codes.xlsx"); response.Code != http.StatusOK {
		t.Errorf("импортеру до открытия: %d %s", response.Code, response.Body.String())
	}
	decodeMarks(t, resolveLast(as(repo, 5, repository.RoleAdmin), id))

	var want []string
	for _, code := range repo.codes {
		if code.SourceRow == 5 {
			want = append(want, code.Code)
		}
	}
	box := strconv.FormatInt(storedRows(t, repo, id)[5].BoxNo, 10) + "-002"
	response := markingGet(client, path+"5/codes.xlsx")
	if response.Code != http.StatusOK || response.Header().Get("Content-Type") != "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" {
		t.Fatalf("строка 5: %d %s %s", response.Code, response.Header().Get("Content-Type"), response.Body.String())
	}
	if got := response.Header().Get("Content-Disposition"); got != `attachment; filename="0123.xlsx"; filename*=UTF-8''0123.xlsx` {
		t.Errorf("имя файла: %s", got)
	}
	book, err := excelize.OpenReader(bytes.NewReader(response.Body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	defer book.Close()
	lines, err := book.GetRows("Коды")
	if err != nil {
		t.Fatal(err)
	}
	if len(lines) != len(want)+1 || !slices.Equal(lines[0], []string{"Код коробки", "Артикул", "Код маркировки"}) {
		t.Fatalf("строки файла: %v", lines)
	}
	for i, code := range want { // 6 кодов на 2 коробки без «Пар в коробке» — по 3
		if !slices.Equal(lines[i+1], []string{box + []string{"-001", "-002"}[i/3], "0123", code}) {
			t.Errorf("строка %d: %v, ждали %s", i+2, lines[i+1], code)
		}
	}
	for _, cell := range []string{"B2", "C2"} {
		if kind, _ := book.GetCellType("Коды", cell); kind != excelize.CellTypeSharedString && kind != excelize.CellTypeInlineString {
			t.Errorf("%s — не текст: %v", cell, kind)
		}
	}

	// Без числа коробок — пустой код коробки, имя — по артикулу.
	response = markingGet(client, path+"6/codes.xlsx")
	if response.Code != http.StatusOK {
		t.Fatalf("строка 6: %d %s", response.Code, response.Body.String())
	}
	if got := response.Header().Get("Content-Disposition"); got != `attachment; filename="A6.xlsx"; filename*=UTF-8''A6.xlsx` {
		t.Errorf("имя файла строки 6: %s", got)
	}
	book6, err := excelize.OpenReader(bytes.NewReader(response.Body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	defer book6.Close()
	if lines, _ := book6.GetRows("Коды"); len(lines) != 5 || lines[1][0] != "" {
		t.Errorf("строка 6: %v", lines)
	}
	if response := markingGet(as(repo, shipCargo, repository.RoleCargo), path+"5/codes.xlsx"); response.Code != http.StatusNotFound { // передач логисту нет — заказ ему не виден
		t.Errorf("логистике: %d", response.Code)
	}
}

// setRowsApplied — POST «Коды нанесены» строк rows (JSON-массив) заказа id от server.
func setRowsApplied(server *Server, id int64, rows string, applied bool) *httptest.ResponseRecorder {
	return markingSend(server, http.MethodPost, markingPath(id)+"/rows/applied", `{"rows":`+rows+`,"applied":`+strconv.FormatBool(applied)+`}`)
}

// «Коды нанесены» у нескольких строк: всё или ничего, ошибка называет строку (нет в таблице — 400, без кодов или до
// открытия — 409); пустой rows или больше лимита — 400; сотрудникам — 403, чужому — 404; отметка и снятие — одной
// записью, повторы номеров схлопываются, повтор — без записи; гонка — 409, отметок нет.
func TestMarkingRowsApplied(t *testing.T) {
	repo, id := pendingOrder(t)
	repo.users[shipStranger] = repository.User{ID: shipStranger, Role: repository.RoleClient}
	client := as(repo, 1, repository.RoleClient)
	failed := func(name string, response *httptest.ResponseRecorder, code int, message string) {
		t.Helper()
		if response.Code != code || !strings.Contains(response.Body.String(), message) {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
	before := *repo.files[id]
	failed("до открытия", setRowsApplied(client, id, `[6,5]`, true), http.StatusConflict, "Коды строки 5 ещё не получены")
	decodeMarks(t, resolveLast(as(repo, 5, repository.RoleAdmin), id))
	before = *repo.files[id]
	failed("импортёр", setRowsApplied(as(repo, 2, repository.RoleImporter), id, `[5,6]`, true), http.StatusForbidden, "сам клиент")
	failed("администратор", setRowsApplied(as(repo, 5, repository.RoleAdmin), id, `[5,6]`, true), http.StatusForbidden, "сам клиент")
	failed("модератор", setRowsApplied(as(repo, 4, repository.RoleModerator), id, `[5,6]`, true), http.StatusNotFound, "")
	request := httptest.NewRequest(http.MethodPost, markingPath(id)+"/rows/applied", strings.NewReader(`{"rows":[5],"applied":true}`))
	if response := serveMarking(client, false, request); response.Code != http.StatusUnauthorized {
		t.Errorf("без входа: %d", response.Code)
	}
	failed("чужой клиент", setRowsApplied(as(repo, shipStranger, repository.RoleClient), id, `[5,6]`, true), http.StatusNotFound, "Файл не найден")
	failed("пустой", setRowsApplied(client, id, `[]`, true), http.StatusBadRequest, "Выберите строки")
	failed("без rows", markingSend(client, http.MethodPost, markingPath(id)+"/rows/applied", `{"applied":true}`), http.StatusBadRequest, "Выберите строки")
	failed("без applied", markingSend(client, http.MethodPost, markingPath(id)+"/rows/applied", `{"rows":[5]}`), http.StatusBadRequest, "Укажите applied")
	many := make([]string, 5001)
	for i := range many {
		many[i] = strconv.Itoa(i + 1)
	}
	failed("больше лимита", setRowsApplied(client, id, "["+strings.Join(many, ",")+"]", true), http.StatusBadRequest, "Слишком много строк за раз: больше 5000")
	failed("нет строки", setRowsApplied(client, id, `[5,99]`, true), http.StatusBadRequest, "Строки 99 нет в таблице")
	failed("отклонённая", setRowsApplied(client, id, `[5,7]`, true), http.StatusConflict, "Коды строки 7 ещё не получены")
	if !reflectEqualFile(before, *repo.files[id]) {
		t.Error("отказы изменили заказ")
	}

	saves := 0
	repo.beforeStages = func() { saves++ }
	view := decodeMarks(t, setRowsApplied(client, id, `[6,5,6]`, true))
	if stored := storedRows(t, repo, id); !view.row(5).Applied || !view.row(6).Applied || !stored[5].Applied || !stored[6].Applied || saves != 1 ||
		repo.files[id].MarksOpenedAt == nil {
		t.Errorf("отметка: 5 %v, 6 %v, записей %d", stored[5].Applied, stored[6].Applied, saves)
	}
	before = *repo.files[id]
	decodeMarks(t, setRowsApplied(client, id, `[5,6]`, true))
	if saves != 1 || !reflectEqualFile(before, *repo.files[id]) {
		t.Error("повтор отметки записал заказ")
	}
	// Одна строка из двух уже без отметки — снимается у второй, одной записью.
	decodeMarks(t, setApplied(client, id, 6, false))
	saves = 0
	if view := decodeMarks(t, setRowsApplied(client, id, `[5,6]`, false)); view.row(5).Applied || view.row(6).Applied || saves != 1 {
		t.Errorf("снятие: 5 %v, 6 %v, записей %d", view.row(5).Applied, view.row(6).Applied, saves)
	}

	repo.beforeStages = func() { repo.files[id].UpdatedAt = repo.files[id].UpdatedAt.Add(1) }
	failed("гонка", setRowsApplied(client, id, `[5,6]`, true), http.StatusConflict, "Таблица изменилась, повторите")
	repo.beforeStages = nil
	if stored := storedRows(t, repo, id); stored[5].Applied || stored[6].Applied {
		t.Error("гонка: отметки записаны")
	}
}

// Снять отметку у нескольких строк, когда коды одной уже у логистики, — 409 с её номером, отметки не сняты ни у одной.
func TestMarkingRowsAppliedShipped(t *testing.T) {
	repo, id := shipmentOrder(t)
	client := as(repo, shipClient, repository.RoleClient)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`)
	response := setRowsApplied(client, id, `[5,6]`, false)
	if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Коды строки 6 уже отправлены: отметку не снять") {
		t.Errorf("снять после отправки: %d %s", response.Code, response.Body.String())
	}
	if stored := storedRows(t, repo, id); !stored[5].Applied || !stored[6].Applied {
		t.Errorf("отметки сняты: 5 %v, 6 %v", stored[5].Applied, stored[6].Applied)
	}
}

// Коды нескольких строк одним Excel: строки в порядке таблицы, коды каждой — в порядке выдачи, код коробки и артикул —
// своей строки, строки без кодов пропускаются; имя — по артикулам строк через запятую. rows нет или не по
// формату — 400; кодов нет ни у одной строки и владельцу до открытия — 404, сотруднику до открытия — файл; чужому — 404,
// логистике — 403.
func TestMarkingRowsCodesXLSX(t *testing.T) {
	repo, id := pendingOrder(t)
	setCells(t, repo, id, "article", map[int]string{5: "0123", 6: "0456"})
	setCells(t, repo, id, "boxes", map[int]string{5: "2"})
	repo.users[shipStranger] = repository.User{ID: shipStranger, Role: repository.RoleClient}
	path := markingPath(id) + "/codes.xlsx"
	client := as(repo, 1, repository.RoleClient)
	failed := func(name string, server *Server, target string, code int, message string) {
		t.Helper()
		if response := markingGet(server, target); response.Code != code || !strings.Contains(response.Body.String(), message) {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
	failed("клиенту до открытия", client, path+"?rows=5,6", http.StatusNotFound, "Кодов нет")
	failed("чужой клиент", as(repo, shipStranger, repository.RoleClient), path+"?rows=5", http.StatusNotFound, "Файл не найден")
	failed("логистике", as(repo, shipCargo, repository.RoleCargo), path+"?rows=5", http.StatusNotFound, "Файл не найден") // передач логисту нет
	if response := markingGet(as(repo, 2, repository.RoleImporter), path+"?rows=5"); response.Code != http.StatusOK {
		t.Errorf("импортеру до открытия: %d %s", response.Code, response.Body.String())
	}
	decodeMarks(t, resolveLast(as(repo, 5, repository.RoleAdmin), id))
	failed("без rows", client, path, http.StatusBadRequest, "Выберите строки")
	failed("пустой rows", client, path+"?rows=", http.StatusBadRequest, "Выберите строки")
	failed("не число", client, path+"?rows=5,x", http.StatusBadRequest, "Неверный номер строки")
	failed("ноль", client, path+"?rows=0", http.StatusBadRequest, "Неверный номер строки")
	failed("без кодов", client, path+"?rows=7,99", http.StatusNotFound, "Кодов нет")

	box := strconv.FormatInt(storedRows(t, repo, id)[5].BoxNo, 10) + "-002"
	var want [][]string
	for _, row := range []int{5, 6} {
		for _, code := range repo.codes {
			if code.SourceRow != row {
				continue
			}
			if row == 5 { // 6 кодов на 2 коробки — по 3
				want = append(want, []string{box + []string{"-001", "-002"}[len(want)/3], "0123", code.Code})
			} else {
				want = append(want, []string{"", "0456", code.Code})
			}
		}
	}
	response := markingGet(client, path+"?rows=7,6,5,6")
	if response.Code != http.StatusOK || response.Header().Get("Content-Type") != "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" {
		t.Fatalf("строки 5 и 6: %d %s", response.Code, response.Body.String())
	}
	name := "0123, 0456.xlsx"
	if got := response.Header().Get("Content-Disposition"); got != `attachment; filename="`+name+`"; filename*=UTF-8''`+url.PathEscape(name) {
		t.Errorf("имя файла: %s", got)
	}
	book, err := excelize.OpenReader(bytes.NewReader(response.Body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	defer book.Close()
	lines, err := book.GetRows("Коды")
	if err != nil {
		t.Fatal(err)
	}
	if len(lines) != len(want)+1 || len(want) != 10 || !slices.Equal(lines[0], []string{"Код коробки", "Артикул", "Код маркировки"}) {
		t.Fatalf("строки файла: %v", lines)
	}
	for i, line := range want {
		if !slices.Equal(lines[i+1], line) {
			t.Errorf("строка %d: %v, ждали %v", i+2, lines[i+1], line)
		}
	}
	if kind, _ := book.GetCellType("Коды", "B8"); kind != excelize.CellTypeSharedString && kind != excelize.CellTypeInlineString {
		t.Errorf("B8 — не текст: %v", kind)
	}
}
