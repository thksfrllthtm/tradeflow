package httpapi

import (
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
)

// tableBody — тело PUT таблицы заказа id, как её отдаёт GET от server; change меняет строки перед отправкой (nil — нет).
func tableBody(t *testing.T, server *Server, id int64, change func(rows map[int]*marking.Row)) string {
	t.Helper()
	rows := decodeMarks(t, markingGet(server, markingPath(id))).Rows
	bySource := map[int]*marking.Row{}
	for i := range rows {
		bySource[rows[i].SourceRow] = &rows[i]
	}
	if change != nil {
		change(bySource)
	}
	body, err := json.Marshal(map[string]any{"sheet": "Sheet1", "rows": rows})
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

// setValue — значение ячейки key строки row; остальное в ячейке прежнее.
func setValue(row *marking.Row, key, value string) {
	cell := row.Cells[key]
	cell.Value = value
	row.Cells[key] = cell
}

// Строка с выданными кодами закрыта целиком: значение любой ячейки не меняется — 409, ничего не записано (в поле правила
// — правка человека; расчёт по правилу правкой не считается); та же таблица, статус ячейки и правки строки без кодов —
// сохраняются. locked — в ответах у строк с кодами (клиенту — и при закрытых маркировках), в базе его нет, присланный не
// действует.
func TestMarkingLockedRow(t *testing.T) {
	repo, id := markedOrder(t)
	importer, client := as(repo, 2, repository.RoleImporter), as(repo, 1, repository.RoleClient)
	locked := func(name string, view marksResponse) {
		t.Helper()
		if !view.row(5).Locked || !view.row(6).Locked || view.row(7).Locked {
			t.Errorf("%s: locked %v %v %v", name, view.row(5).Locked, view.row(6).Locked, view.row(7).Locked)
		}
	}
	refused := func(name string, server *Server, message, key string) {
		t.Helper()
		before, codes := *repo.files[id], len(repo.codes)
		body := tableBody(t, server, id, func(rows map[int]*marking.Row) {
			setValue(rows[5], key, "77")
			if key == "document" { // поле правила: правка — только с пометкой человека
				cell := rows[5].Cells[key]
				cell.Status, cell.By = marking.StatusFixed, marking.ByHuman
				rows[5].Cells[key] = cell
			}
		})
		for _, body := range []string{body, body[:len(body)-1] + `,"changed":[5]}`} { // таблица целиком и только изменённая строка (так шлёт сайт)
			response := markingSend(server, http.MethodPut, markingPath(id), body)
			if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Строка 5 файла: коды уже выданы") ||
				!strings.Contains(response.Body.String(), message) || !reflectEqualFile(before, *repo.files[id]) || len(repo.codes) != codes {
				t.Errorf("%s, %s: %d %s", name, key, response.Code, response.Body.String())
			}
		}
	}
	saved := func(name string, server *Server, change func(rows map[int]*marking.Row)) {
		t.Helper()
		response := markingSend(server, http.MethodPut, markingPath(id), tableBody(t, server, id, change))
		var view marksResponse
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &view) != nil {
			t.Fatalf("%s: %d %s", name, response.Code, response.Body.String())
		}
		locked(name, view)
		if strings.Contains(string(repo.files[id].TableRows), `"locked"`) {
			t.Errorf("%s: locked записан в базу", name)
		}
	}

	locked("импортер", decodeMarks(t, markingGet(importer, markingPath(id))))
	for _, key := range []string{"article", "sizes", "boxes", "pairsPerBox", "totalPairs", "name", "color", "brand", "document"} {
		refused("импортер", importer, "Сначала снимите статус «Получена»", key)
	}
	saved("та же таблица", importer, nil)
	saved("разрешённые правки", importer, func(rows map[int]*marking.Row) {
		cell := rows[5].Cells["totalPairs"]
		cell.Status, cell.By = marking.StatusFixed, marking.ByHuman
		rows[5].Cells["totalPairs"] = cell
		setValue(rows[5], "document", "посчитано по прежнему правилу") // без пометки человека — расчёт, сервер посчитает заново
		setValue(rows[7], "totalPairs", "3")
		setValue(rows[7], "color", "Чёрный")
		rows[5].Locked, rows[7].Locked = false, true
	})
	if rows := storedRows(t, repo, id); rows[5].Cells["totalPairs"].Status != marking.StatusFixed || rows[5].Cells["document"].By != marking.ByRule ||
		rows[5].Cells["document"].Value == "" || rows[5].Cells["document"].Value == "посчитано по прежнему правилу" ||
		rows[7].Cells["totalPairs"].Value != "3" || rows[7].Cells["color"].Value != "Чёрный" || rows[5].Marks != 6 {
		t.Errorf("разрешённые правки не записаны: %+v %+v", rows[5], rows[7])
	}
	// Старый файл: ячейки в базе нет, сайт присылает пустую — не изменение.
	var stored []marking.Row
	if err := json.Unmarshal(repo.files[id].TableRows, &stored); err != nil {
		t.Fatal(err)
	}
	kept := stored[0].Cells["article"]
	delete(stored[0].Cells, "article")
	repo.files[id].TableRows, _ = json.Marshal(stored)
	saved("ячейки не было", importer, func(rows map[int]*marking.Row) { rows[5].Cells["article"] = marking.Cell{Status: marking.StatusOK} })
	setCells(t, repo, id, "article", map[int]string{5: kept.Value})

	// Вернули клиенту: числа кодов он не видит, но строка заблокирована.
	if response := markingSend(importer, http.MethodPost, markingPath(id)+"/return", ""); !markingDone(response) {
		t.Fatalf("возврат: %d %s", response.Code, response.Body.String())
	}
	noMarks(t, "после возврата", repo, id)
	locked("клиент", decodeMarks(t, markingGet(client, markingPath(id))))
	refused("клиент", client, "Попросите импортёра снять статус «Получена»", "totalPairs")
	saved("клиент, та же таблица", client, nil)
	noMarks(t, "после сохранения", repo, id)

	// Статус снят — строка снова правится.
	repo.files[id].SentCount = 3
	decodeFile(t, stagesPut(importer, id, `{"rows":[5],"stage":""}`), http.StatusOK)
	body := tableBody(t, importer, id, func(rows map[int]*marking.Row) { setValue(rows[5], "totalPairs", "8") })
	if response := markingSend(importer, http.MethodPut, markingPath(id), body); response.Code != http.StatusOK {
		t.Errorf("после снятия статуса: %d %s", response.Code, response.Body.String())
	}
}

// staffOrder — заказ импортера 2 для клиента 1, не отправленный на модерацию: у строк 5 и 6 коды (6 и 4), 7 без решения —
// клиенту не открыт (откроет resolveLast);
// сотрудники передач — как в shipmentOrder, поставщик 11.
func staffOrder(t *testing.T) (*markingRepository, int64) {
	t.Helper()
	repo, _ := shipmentOrder(t)
	repo.users[11] = repository.User{ID: 11, Name: "Поставщик", Role: repository.RoleSupplier}
	id := addFile(t, repo, "заказ сотрудника.xlsx", stagesRowsJSON(t), "")
	readyForCodes(t, repo, id)
	repo.files[id].CreatedBy, repo.files[id].ClientID = new(int64(2)), new(shipClient)
	decodeFile(t, stagesPut(as(repo, 2, repository.RoleImporter), id, `{"rows":[5,6],"stage":"received"}`), http.StatusOK)
	return repo, id
}

// Сотрудник за клиента без входа: автор заказа отмечает «Коды нанесены», отправляет от имени клиента, видит накладные
// заказа, досылает, находит по ключу, скачивает накладную и отзывает; чужому модератору — 404. Клиент смог войти — администратору 403.
// В списке и файле — clientNoLogin (клиенту — нет), marksOpened и shippedRows.
func TestMarkingStaffActsForClient(t *testing.T) {
	repo, id := staffOrder(t)
	client := repo.users[shipClient]
	client.Email = "x@clients.invalid"
	repo.users[shipClient] = client
	author, stranger, admin := as(repo, 2, repository.RoleImporter), as(repo, 4, repository.RoleModerator), as(repo, 5, repository.RoleAdmin)
	send := func(server *Server, path, body string, code int) *httptest.ResponseRecorder {
		t.Helper()
		response := markingSend(server, http.MethodPost, path, body)
		if response.Code != code {
			t.Errorf("%s: %d %s, ждали %d", path, response.Code, response.Body.String(), code)
		}
		return response
	}
	applied := markingPath(id) + "/rows/applied"
	send(author, applied, `{"rows":[5,6],"applied":true}`, http.StatusForbidden) // маркировки ещё не открыты
	decodeMarks(t, resolveLast(author, id))
	send(stranger, applied, `{"rows":[5,6],"applied":true}`, http.StatusNotFound)
	send(author, applied, `{"rows":[5,6],"applied":true}`, http.StatusOK)

	body := keyBody(shipCargo, id, `"staff-1"`, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
	send(stranger, "/api/marking/shipments", body, http.StatusNotFound)
	created := decodeShipment(t, send(author, "/api/marking/shipments", body, http.StatusCreated), http.StatusCreated)
	if created.ClientID != shipClient {
		t.Errorf("передача не от имени клиента: %+v", created)
	}
	key := "/api/marking/shipments/by-key/staff-1?fileId=" + strconv.FormatInt(id, 10)
	reads := map[string]string{"по ключу": key, "накладные заказа": fileShipmentsPath(id), "накладная": shipmentPath(created.ID, "waybill.xlsx")}
	for name, path := range reads {
		for server, code := range map[*Server]int{author: http.StatusOK, admin: http.StatusOK, stranger: http.StatusNotFound} {
			if response := markingGet(server, path); response.Code != code {
				t.Errorf("%s: %d, ждали %d", name, response.Code, code)
			}
		}
	}
	items, rows := editBody("items", id, `[{"fileId":{file},"sourceRow":6,"count":1}]`), editBody("rows", id, `[{"fileId":{file},"sourceRow":5}]`)
	send(stranger, shipmentPath(created.ID, "items"), items, http.StatusNotFound)
	send(author, shipmentPath(created.ID, "items"), items, http.StatusOK)

	view := markingGet(author, markingPath(id)).Body.String()
	if !strings.Contains(view, `"clientNoLogin":true`) || !strings.Contains(view, `"shippedRows":[5,6]`) {
		t.Errorf("файл сотруднику: %s", view)
	}
	if list := markingGet(author, "/api/marking/files").Body.String(); !strings.Contains(list, `"clientNoLogin":true`) || !strings.Contains(list, `"marksOpened":true`) {
		t.Errorf("список сотруднику: %s", list)
	}
	// Заказ того же клиента, но создал его он сам: в списке false (сотрудник за него не действует), в заказе — true.
	own := addFile(t, repo, "свой.xlsx", stagesRowsJSON(t), "")
	readyForCodes(t, repo, own)
	repo.files[own].CreatedBy, repo.files[own].ClientID = new(shipClient), new(shipClient)
	var list []repository.MarkingFileSummary
	if err := json.Unmarshal(markingGet(admin, "/api/marking/files").Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	for _, item := range list {
		if item.ID == id && !item.ClientNoLogin || item.ID == own && item.ClientNoLogin {
			t.Errorf("список, заказ %d: clientNoLogin %v", item.ID, item.ClientNoLogin)
		}
	}
	if view := markingGet(admin, markingPath(own)).Body.String(); !strings.Contains(view, `"clientNoLogin":true`) {
		t.Errorf("заказ клиента сотруднику: %s", view)
	}
	for _, path := range []string{markingPath(id), "/api/marking/files"} {
		if got := markingGet(as(repo, shipClient, repository.RoleClient), path).Body.String(); strings.Contains(got, `"clientNoLogin":true`) {
			t.Errorf("клиенту %s: %s", path, got)
		}
	}

	// Чужая накладная через свой заказ: клиент тот же, но строк заказа id в ней нет — ничего не отозвано.
	other := addFile(t, repo, "чужой.xlsx", stagesRowsJSON(t), "")
	readyForCodes(t, repo, other)
	repo.shipments = append(repo.shipments, repository.MarkingShipment{ID: 2, Status: repository.MarkingShipmentSent, ClientID: shipClient, CargoID: shipCargo,
		Items: []byte(`[{"fileId":` + strconv.FormatInt(other, 10) + `,"sourceRow":5,"count":1,"status":"sent"}]`)})
	before := shipState(repo)
	send(author, shipmentPath(2, "recall"), rows, http.StatusBadRequest)
	send(stranger, shipmentPath(created.ID, "recall"), rows, http.StatusNotFound)
	client.Email = "client@test.kz"
	repo.users[shipClient] = client
	send(admin, shipmentPath(created.ID, "recall"), rows, http.StatusForbidden) // автору-импортёру — можно: TestMarkingImporterOwnOrder
	if shipState(repo) != before {
		t.Error("отказы изменили передачи")
	}
	now := time.Now()
	client.DisabledAt = &now // заблокирован — снова без входа
	repo.users[shipClient] = client
	send(author, shipmentPath(created.ID, "recall"), rows, http.StatusOK)

	// Строка 6 ещё у логистики: на доработку не вернуть.
	repo.files[id].SentCount = 3
	if response := send(admin, markingPath(id)+"/return", "", http.StatusConflict); !strings.Contains(response.Body.String(), "Коды заказа уже отправлены: вернуть на доработку нельзя") {
		t.Errorf("возврат: %s", response.Body.String())
	}
}

// PUT с changed и removed: чужая правка строки 6 остаётся, строка 5 меняется, строка 7 удаляется; без changed таблица
// по-прежнему заменяется целиком. Строки без кодов: с кодами закрыты (TestMarkingLockedRow).
func TestMarkingSaveChanged(t *testing.T) {
	repo, id := markedOrder(t)
	importer := as(repo, 2, repository.RoleImporter)
	decodeFile(t, stagesPut(importer, id, `{"rows":[5,6],"stage":""}`), http.StatusOK)
	page := tableBody(t, importer, id, func(rows map[int]*marking.Row) { setValue(rows[5], "color", "Белый") })
	setCells(t, repo, id, "color", map[int]string{6: "Красный"})
	put := func(body string) map[int]marking.Row {
		t.Helper()
		if response := markingSend(importer, http.MethodPut, markingPath(id), body); response.Code != http.StatusOK {
			t.Fatalf("%d %s", response.Code, response.Body.String())
		}
		return storedRows(t, repo, id)
	}
	if rows := put(page[:len(page)-1] + `,"changed":[5],"removed":[7]}`); len(rows) != 2 || rows[5].Cells["color"].Value != "Белый" || rows[6].Cells["color"].Value != "Красный" {
		t.Errorf("слияние: %+v", rows)
	}
	if rows := put(page); len(rows) != 3 || rows[6].Cells["color"].Value == "Красный" {
		t.Errorf("таблица целиком: %+v", rows)
	}
}

// Заказ, который сотрудник создал для клиента: до решения по последней строке клиент его не видит (404, в списке нет, название не
// узнать и отправкой); открывается и без модерации; после — клиент только смотрит (правка — 409), но коды ведёт он:
// наносит, отправляет, отзывает; логисту клиент заказа назван им, а не сотрудником. Чужому клиенту и поставщику — 404.
func TestMarkingStaffOrder(t *testing.T) {
	repo, id := staffOrder(t)
	client, importer := as(repo, shipClient, repository.RoleClient), as(repo, 2, repository.RoleImporter)
	strangers := map[string]*Server{"другой клиент": as(repo, shipStranger, repository.RoleClient), "поставщик": as(repo, 11, repository.RoleSupplier)}
	listed := func(server *Server) bool {
		t.Helper()
		return slices.ContainsFunc(markingList(t, server), func(item repository.MarkingFileSummary) bool { return item.ID == id })
	}
	hidden := func(name string, server *Server) {
		t.Helper()
		before, state := *repo.files[id], shipState(repo)
		for _, request := range []struct{ method, path, body string }{
			{http.MethodGet, markingPath(id), ""}, {http.MethodGet, markingPath(id) + "/marks/5", ""},
			{http.MethodPut, markingPath(id), `{"sheet":"Sheet1","rows":[]}`}, {http.MethodPost, markingPath(id) + "/rows/5/applied", `{"applied":true}`},
			{http.MethodPost, "/api/marking/shipments", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`)},
		} {
			response := markingSend(server, request.method, request.path, request.body)
			if response.Code != http.StatusNotFound || strings.Contains(response.Body.String(), "заказ сотрудника") {
				t.Errorf("%s, %s %s: %d %s", name, request.method, request.path, response.Code, response.Body.String())
			}
		}
		if listed(server) || !reflectEqualFile(before, *repo.files[id]) || shipState(repo) != state {
			t.Errorf("%s: заказ в списке или изменён", name)
		}
	}
	hidden("клиент до открытия", client)

	if view := decodeMarks(t, resolveLast(importer, id)); view.MarksOpenedAt == nil || view.ClientOrder || repo.files[id].SentCount != 0 {
		t.Fatalf("открытие: %+v", view)
	}
	for name, server := range strangers {
		hidden(name, server)
	}
	response := markingGet(client, markingPath(id))
	view := decodeMarks(t, response)
	if view.row(5).Marks != 6 || !view.row(5).Locked || ruleKeysIn(response.Body.String()) != nil || !listed(client) || len(rowCodes(t, client, id, 5)) != 6 {
		t.Errorf("клиент после открытия: %+v", view)
	}
	// Имени создателя и возврата на доработку клиент не видит ни в файле, ни в списке; id создателя остаётся. Импортёр
	// заказа в списке клиенту виден (без компании — его имя), «свободен» — нет.
	repo.files[id].ReturnedAt = new(time.Now())
	if file := decodeFile(t, markingGet(client, markingPath(id)), http.StatusOK); file.CreatedBy != "" || file.ReturnedAt != nil || file.Owner == nil || *file.Owner != 2 {
		t.Errorf("клиенту: создал %v %q, возвращён %v", file.Owner, file.CreatedBy, file.ReturnedAt)
	}
	for _, item := range markingList(t, client) {
		if item.ID == id && (item.CreatedByName != "" || item.ReturnedAt != nil || item.CreatedBy == nil || *item.CreatedBy != 2) {
			t.Errorf("клиенту в списке: создал %v %q, возвращён %v", item.CreatedBy, item.CreatedByName, item.ReturnedAt)
		}
		if item.ID == id && (!sameID(item.ImporterID, new(int64(2))) || item.ImporterName != "Иван" || item.Free) {
			t.Errorf("клиенту в списке: импортёр %v %q, free %v", item.ImporterID, item.ImporterName, item.Free)
		}
	}
	if file := decodeFile(t, markingGet(importer, markingPath(id)), http.StatusOK); file.CreatedBy != "Иван" || file.ReturnedAt == nil {
		t.Errorf("импортеру: создал %q, возвращён %v", file.CreatedBy, file.ReturnedAt)
	}
	repo.files[id].ReturnedAt = nil
	for _, sent := range []int{0, 3} { // отправлен сотрудником на модерацию — клиенту всё равно не «свободен»; импортёр виден, как в списке
		repo.files[id].SentCount = sent
		if file := decodeFile(t, markingGet(client, markingPath(id)), http.StatusOK); file.Free || !sameID(file.ImporterID, new(int64(2))) || file.ImporterName != "Иван" {
			t.Errorf("клиенту, отправлено %d: free %v, импортер %v %q", sent, file.Free, file.ImporterID, file.ImporterName)
		}
	}
	repo.files[id].SentCount = 0

	before := *repo.files[id]
	for _, request := range []struct {
		method, path, body string
		code               int
	}{
		{http.MethodPut, "", tableBody(t, client, id, nil), http.StatusConflict}, {http.MethodDelete, "", "", http.StatusConflict},
		{http.MethodPost, "/sheet", `{"sheet":"Sheet1"}`, http.StatusConflict}, {http.MethodPost, "/check", "", http.StatusConflict},
		{http.MethodPost, "/submit", "", http.StatusConflict}, {http.MethodPost, "/rules", "", http.StatusConflict},
		{http.MethodPut, "/stages", `{"rows":[5],"stage":""}`, http.StatusForbidden},
		{http.MethodPost, "/return", "", http.StatusForbidden}, {http.MethodPost, "/withdraw", "", http.StatusNotFound},
	} {
		response := markingSend(client, request.method, markingPath(id)+request.path, request.body)
		// Статусы закрыты и ролью, и доступом к заказу (он раньше): любой из отказов.
		if response.Code != request.code && !(request.code == http.StatusForbidden && response.Code == http.StatusConflict) ||
			response.Code == http.StatusConflict && !strings.Contains(response.Body.String(), "Заказ ведёт сотрудник: изменения недоступны") {
			t.Errorf("клиент %s %s: %d %s", request.method, request.path, response.Code, response.Body.String())
		}
	}
	if file, ok := repo.files[id]; !ok || !reflectEqualFile(before, *file) {
		t.Fatal("клиент изменил заказ сотрудника")
	}

	items := `[{"fileId":{file},"sourceRow":5,"count":6}]`
	if response := markingSend(client, http.MethodPost, "/api/marking/shipments", shipBody(shipCargo, id, items)); response.Code != http.StatusBadRequest {
		t.Errorf("отправка до нанесения: %d %s", response.Code, response.Body.String())
	}
	if view := decodeMarks(t, setApplied(client, id, 5, true)); !view.row(5).Applied {
		t.Errorf("нанести: %+v", view.row(5))
	}
	sent := decodeShipment(t, markingSend(client, http.MethodPost, "/api/marking/shipments", shipBody(shipCargo, id, items)), http.StatusCreated)
	if sent.ClientID != shipClient || sent.CodeCount != 6 {
		t.Errorf("передача: %+v", sent)
	}
	for _, row := range stockRows(t, repo, shipClient) {
		if row.FileID == id && row.SourceRow == 5 && row.Sent != 6 {
			t.Errorf("склад клиента: %+v", row)
		}
	}
	if response := stagesPut(importer, id, `{"rows":[5],"stage":""}`); response.Code != http.StatusConflict ||
		!strings.Contains(response.Body.String(), marking.ShippedRowsMessage) {
		t.Errorf("снять «Получена» у отправленной: %d %s", response.Code, response.Body.String())
	}
	cargo := as(repo, shipCargo, repository.RoleCargo)
	decodeShipment(t, markingSend(cargo, http.MethodPost, shipmentPath(sent.ID, "accept"), ""), http.StatusOK)
	if response := markingGet(cargo, "/api/marking/cargo-stock"); response.Code != http.StatusOK ||
		!strings.Contains(response.Body.String(), `"clientName":"Клиент"`) || strings.Contains(response.Body.String(), "Иван") {
		t.Errorf("склад логиста: %d %s", response.Code, response.Body.String())
	}

	// Смена статуса другой строки маркировки не закрывает: у клиента остаётся всё, кроме кодов этой строки.
	decodeFile(t, stagesPut(importer, id, `{"rows":[6],"stage":"processing"}`), http.StatusOK)
	view = decodeMarks(t, markingGet(client, markingPath(id)))
	if !listed(client) || view.MarksOpenedAt == nil || view.row(5).Marks != 6 || len(rowCodes(t, client, id, 5)) != 6 ||
		view.row(6).Stage != marking.StageProcessing || len(rowCodes(t, client, id, 6)) != 0 {
		t.Errorf("после смены статуса строки 6: %+v", view)
	}
	// Маркировки закрыты (так остались заказы, закрытые по прежнему правилу): заказ с отправленными кодами клиент видит, но
	// без маркировок.
	repo.files[id].MarksOpenedAt = nil
	if !listed(client) {
		t.Error("заказ с кодами в передаче пропал у клиента")
	}
	noMarks(t, "закрыт после отправки", repo, id)
}

// Открывать некому: у заказа сотрудника нет клиента — решения есть у всех строк, а маркировки закрыты; клиента указали —
// открылись ему сразу. Заказ поставщика ведёт поставщик: клиенту заказа он закрыт и после открытия.
func TestMarkingStaffOrderNoHolder(t *testing.T) {
	repo, id := staffOrder(t)
	repo.files[id].ClientID = nil
	admin, client := as(repo, 5, repository.RoleAdmin), as(repo, shipClient, repository.RoleClient)
	if view := decodeMarks(t, resolveLast(admin, id)); view.MarksOpenedAt != nil {
		t.Errorf("без клиента: открыт %v", view.MarksOpenedAt)
	}
	setClient := func() {
		t.Helper()
		if response := markingSend(admin, http.MethodPut, markingPath(id)+"/client", `{"clientId":1}`); !markingDone(response) {
			t.Fatalf("клиент заказа: %d %s", response.Code, response.Body.String())
		}
	}
	if setClient(); repo.files[id].MarksOpenedAt == nil || len(rowCodes(t, client, id, 5)) != 6 {
		t.Errorf("клиента указали: открыт %v", repo.files[id].MarksOpenedAt)
	}
	file := repo.files[id]
	file.CreatedBy, file.ClientID, file.SentCount, file.MarksOpenedAt = new(int64(11)), nil, 3, nil
	if setClient(); file.MarksOpenedAt == nil {
		t.Error("заказ поставщика не открыт")
	}
	if response := markingGet(client, markingPath(id)); response.Code != http.StatusNotFound {
		t.Errorf("клиенту заказ поставщика: %d %s", response.Code, response.Body.String())
	}
	if response := setApplied(client, id, 5, true); response.Code != http.StatusNotFound {
		t.Errorf("клиент наносит в заказе поставщика: %d %s", response.Code, response.Body.String())
	}
	if view := decodeMarks(t, setApplied(as(repo, 11, repository.RoleSupplier), id, 5, true)); !view.row(5).Applied {
		t.Errorf("поставщик: %+v", view.row(5))
	}
}

// actOrder — заказ сотрудника 4 для клиента 1 (supplier — заказ поставщика 11 с этим же клиентом), отправленный на
// модерацию, ведёт импортёр 2, маркировки открыты; у клиента настоящий email, если login. Строки 5 (6 кодов) и 6 (4) — «Коды
// нанесены», 2 кода строки 5 в ждущей накладной с ключом k1 карго 6. Чужой модератор — 12.
func actOrder(t *testing.T, supplier, login bool) (repo *markingRepository, id, shipment int64) {
	t.Helper()
	repo, id = staffOrder(t)
	repo.users[12] = repository.User{ID: 12, Name: "Чужой модератор", Role: repository.RoleModerator}
	client, holder, role := repo.users[shipClient], shipClient, repository.RoleClient
	client.Email = "b2-1@clients.invalid"
	if login {
		client.Email = "client@test.kz"
	}
	repo.users[shipClient] = client
	repo.files[id].CreatedBy, repo.files[id].AssigneeID, repo.files[id].SentCount = new(int64(4)), new(shipImporter), 3
	if supplier {
		holder, role = 11, repository.RoleSupplier
		repo.files[id].CreatedBy = new(holder)
	}
	decodeMarks(t, resolveLast(as(repo, 5, repository.RoleAdmin), id))
	decodeMarks(t, setRowsApplied(as(repo, holder, role), id, "[5,6]", true))
	response := markingSend(as(repo, holder, role), http.MethodPost, "/api/marking/shipments", keyBody(shipCargo, id, `"k1"`, `[{"fileId":{file},"sourceRow":5,"count":2}]`))
	return repo, id, decodeShipment(t, response, http.StatusCreated).ID
}

// Матрица «кто × чей заказ» для действий с кодами: за клиента без входа — администратор и автор заказа; импортёр, который
// ведёт чужой заказ, его только обрабатывает — 403; клиент входит сам или заказ создал поставщик — сотрудникам 403 (накладная и передачи заказа администратору —
// всегда); чужим — 404; логисту — только накладная. Передача и досылка — от имени владельца кодов. Отказ ничего не меняет.
func TestMarkingActMatrix(t *testing.T) {
	requests := []struct {
		name, method, body string
		path               func(id, shipment int64) string
	}{
		{"снять «нанесены» строк", http.MethodPost, `{"rows":[6],"applied":false}`, func(id, _ int64) string { return markingPath(id) + "/rows/applied" }},
		{"снять «нанесены» строки", http.MethodPost, `{"applied":false}`, func(id, _ int64) string { return markingPath(id) + "/rows/6/applied" }},
		{"отправка", http.MethodPost, `{"cargoId":6,"items":[{"fileId":{file},"sourceRow":6,"count":1}]}`, func(int64, int64) string { return "/api/marking/shipments" }},
		{"досылка", http.MethodPost, `{"items":[{"fileId":{file},"sourceRow":6,"count":1}]}`, func(_, s int64) string { return shipmentPath(s, "items") }},
		{"отзыв", http.MethodPost, `{"rows":[{"fileId":{file},"sourceRow":5}]}`, func(_, s int64) string { return shipmentPath(s, "recall") }},
		{"по ключу", http.MethodGet, "", func(id, _ int64) string {
			return "/api/marking/shipments/by-key/k1?fileId=" + strconv.FormatInt(id, 10)
		}},
		{"накладная", http.MethodGet, "", func(_, s int64) string { return shipmentPath(s, "waybill.xlsx") }},
		{"передачи заказа", http.MethodGet, "", func(id, _ int64) string { return fileShipmentsPath(id) }},
	}
	actors := map[string]struct {
		id   int64
		role string
	}{
		"администратор": {5, repository.RoleAdmin}, "автор-модератор": {4, repository.RoleModerator}, "ведущий импортёр": {shipImporter, repository.RoleImporter},
		"другой импортёр": {shipImporter2, repository.RoleImporter}, "чужой модератор": {12, repository.RoleModerator}, "клиент": {shipClient, repository.RoleClient},
		"поставщик": {11, repository.RoleSupplier}, "логист": {shipCargo, repository.RoleCargo},
	}
	type codes [8]int // по порядку requests
	all := func(code int) codes { return codes{code, code, code, code, code, code, code, code} }
	acts := codes{200, 200, 201, 200, 204, 200, 200, 200}
	owner := codes{200, 200, 201, 200, 204, 200, 200, 403}
	outside := codes{404, 404, 404, 404, 404, 404, 404, 403} // клиент и поставщик, коды не их
	reads := codes{403, 403, 403, 403, 403, 403, 200, 200}
	cargo := codes{403, 403, 403, 403, 403, 403, 200, 403}
	for _, order := range []struct {
		name            string
		supplier, login bool
		want            map[string]codes
	}{
		{"заказ сотрудника, клиент без входа", false, false, map[string]codes{"администратор": acts, "автор-модератор": acts, "ведущий импортёр": all(403),
			"другой импортёр": all(404), "чужой модератор": all(404), "клиент": owner, "поставщик": outside, "логист": cargo}},
		{"заказ сотрудника, клиент входит сам", false, true, map[string]codes{"администратор": reads, "автор-модератор": all(403), "ведущий импортёр": all(403),
			"другой импортёр": all(404), "чужой модератор": all(404), "клиент": owner, "поставщик": outside, "логист": cargo}},
		{"заказ поставщика, клиент без входа", true, false, map[string]codes{"администратор": reads, "автор-модератор": all(404), "ведущий импортёр": all(403),
			"другой импортёр": all(404), "чужой модератор": all(404), "клиент": outside, "поставщик": owner, "логист": cargo}},
	} {
		if len(order.want) != len(actors) {
			t.Fatalf("%s: ролей %d из %d", order.name, len(order.want), len(actors))
		}
		for name, want := range order.want {
			for i, request := range requests {
				repo, id, shipment := actOrder(t, order.supplier, order.login)
				before, state := *repo.files[id], allState(repo)
				response := markingSend(as(repo, actors[name].id, actors[name].role), request.method, request.path(id, shipment),
					strings.ReplaceAll(request.body, "{file}", strconv.FormatInt(id, 10)))
				if response.Code != want[i] {
					t.Errorf("%s, %s, %s: %d %s, ждали %d", order.name, name, request.name, response.Code, response.Body.String(), want[i])
				}
				if want[i] >= 400 {
					if !reflectEqualFile(before, *repo.files[id]) || allState(repo) != state || strings.Contains(response.Body.String(), "заказ сотрудника") {
						t.Errorf("%s, %s, %s: отказ изменил заказ или назвал его: %s", order.name, name, request.name, response.Body.String())
					}
					continue
				}
				holder := shipClient
				if order.supplier {
					holder = 11
				}
				switch request.name {
				case "отправка", "досылка":
					if got := decodeShipmentJSON(t, response.Body.Bytes()); got.ClientID != holder || got.ItemList[len(got.ItemList)-1].SourceRow != 6 {
						t.Errorf("%s, %s, %s: %+v", order.name, name, request.name, got)
					}
				case "отзыв":
					if slices.Contains(slices.Collect(maps.Values(repo.shipped)), shipment) {
						t.Errorf("%s, %s: коды остались в накладной", order.name, name)
					}
				case "снять «нанесены» строк", "снять «нанесены» строки":
					if rows := storedRows(t, repo, id); rows[6].Applied || !rows[5].Applied {
						t.Errorf("%s, %s, %s: нанесены %v %v", order.name, name, request.name, rows[5].Applied, rows[6].Applied)
					}
				}
			}
		}
	}
}

// PUT с changed: два человека с одной открытой таблицей не затирают друг друга (правят строки без кодов — 6 и 7); строку
// с кодами не удалить (409), без кодов — удаляется; отметка «нанесены», снятая после открытия страницы, и статус
// остаются; лист сменили — 409; changed пуст — не меняется ничего.
func TestMarkingSaveChangedTwoPeople(t *testing.T) {
	repo, id := shipmentOrder(t)
	setCells(t, repo, id, "color", map[int]string{5: "Чёрный", 6: "Чёрный", 7: "Чёрный"})
	importer, admin := as(repo, shipImporter, repository.RoleImporter), as(repo, 5, repository.RoleAdmin)
	decodeMarks(t, setApplied(as(repo, shipClient, repository.RoleClient), id, 6, false))
	decodeFile(t, stagesPut(admin, id, `{"rows":[6],"stage":"rejected","note":"нет пар"}`), http.StatusOK) // без кодов, маркировки открыты
	color := func(row int, value string) string {
		return tableBody(t, importer, id, func(rows map[int]*marking.Row) { setValue(rows[row], "color", value) })
	}
	with := func(page, edit string) string { return page[:len(page)-1] + "," + edit + "}" }
	put := func(server *Server, body string, code int) string {
		t.Helper()
		response := markingSend(server, http.MethodPut, markingPath(id), body)
		if response.Code != code {
			t.Fatalf("%d %s, ждали %d", response.Code, response.Body.String(), code)
		}
		return response.Body.String()
	}
	state := func(want map[int]string) {
		t.Helper()
		got := map[int]string{}
		for n, row := range storedRows(t, repo, id) {
			got[n] = strings.TrimSpace(row.Cells["color"].Value + " " + row.Stage)
			if row.Applied {
				got[n] += " нанесены"
			}
		}
		if !maps.Equal(got, want) {
			t.Errorf("таблица %v, ждали %v", got, want)
		}
	}

	first, second, stale := color(6, "Белый"), color(7, "Красный"), color(7, "Синий") // все открыли страницу одновременно
	decodeMarks(t, setApplied(as(repo, shipClient, repository.RoleClient), id, 5, false))
	put(importer, with(first, `"changed":[6]`), http.StatusOK)
	if body := put(admin, with(second, `"changed":[7]`), http.StatusOK); !strings.Contains(body, "Белый") {
		t.Errorf("в ответе нет чужой правки: %s", body)
	}
	state(map[int]string{5: "Чёрный received", 6: "Белый rejected", 7: "Красный rejected"})
	put(importer, with(stale, `"changed":[]`), http.StatusOK)
	state(map[int]string{5: "Чёрный received", 6: "Белый rejected", 7: "Красный rejected"})
	if body := put(importer, with(strings.Replace(stale, `"Sheet1"`, `"Другой"`, 1), `"changed":[7]`), http.StatusConflict); !strings.Contains(body, "другому листу") {
		t.Errorf("другой лист: %s", body)
	}

	codes := len(repo.codes)
	if body := put(importer, with(stale, `"changed":[7],"removed":[5]`), http.StatusConflict); !strings.Contains(body, "Строка 5 файла: коды уже выданы") {
		t.Errorf("удалить строку с кодами: %s", body)
	}
	state(map[int]string{5: "Чёрный received", 6: "Белый rejected", 7: "Красный rejected"})
	put(importer, with(stale, `"changed":[7],"removed":[6]`), http.StatusOK)
	state(map[int]string{5: "Чёрный received", 7: "Синий rejected"})
	if len(repo.codes) != codes {
		t.Errorf("кодов было %d, стало %d", codes, len(repo.codes))
	}
}

// Клиент сохраняет с changed: скрытые от него ячейки (в том числе изменённой строки, правку сотрудника) не затирает и в
// ответе не видит.
func TestMarkingSaveChangedClientHidden(t *testing.T) {
	repo, id := markedOrder(t)
	repo.files[id].SentCount = 0
	client := as(repo, shipClient, repository.RoleClient)
	page := tableBody(t, client, id, func(rows map[int]*marking.Row) { setValue(rows[7], "color", "Белый") })
	setCells(t, repo, id, "name", map[int]string{5: "Сапоги", 7: "Ботинки сотрудника"})
	response := markingSend(client, http.MethodPut, markingPath(id), page[:len(page)-1]+`,"changed":[7]}`)
	if response.Code != http.StatusOK || strings.Contains(response.Body.String(), "Ботинки сотрудника") {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	if rows := storedRows(t, repo, id); rows[7].Cells["color"].Value != "Белый" || rows[7].Cells["name"].Value != "Ботинки сотрудника" ||
		rows[5].Cells["name"].Value != "Сапоги" || rows[5].Marks != 6 {
		t.Errorf("сохранено: %+v", rows)
	}
}

// Передача клиенту: без входа — сразу «у клиента», накладной нет; получил email — следующая ждёт его приёмки
// (clientWaiting), принял — не ждёт. marksOpened — в списке; маркировки закрыли — клиенту clientWaiting 0 и пустой codePath, но
// shippedRows прежние; логисту — только его строки. У заказа поставщика с тем же клиентом clientNoLogin в списке false.
func TestMarkingListClientProgress(t *testing.T) {
	repo, id, first := actOrder(t, false, false)
	client, importer, admin := as(repo, shipClient, repository.RoleClient), as(repo, shipImporter, repository.RoleImporter), as(repo, 5, repository.RoleAdmin)
	listed := func(server *Server) repository.MarkingFileSummary {
		t.Helper()
		for _, item := range markingList(t, server) {
			if item.ID == id {
				return item
			}
		}
		t.Fatal("заказа нет в списке")
		return repository.MarkingFileSummary{}
	}
	shippedRows := func(name string, server *Server, want string) {
		t.Helper()
		if body := markingGet(server, markingPath(id)).Body.String(); !strings.Contains(body, `"shippedRows":`+want) {
			t.Errorf("%s: нет shippedRows %s: %s", name, want, body)
		}
	}
	shippedRows("клиент", client, "[5]")
	if response := markingSend(client, http.MethodPost, "/api/marking/shipments", shipBody(shipCargo2, id, `[{"fileId":{file},"sourceRow":6,"count":4}]`)); response.Code != http.StatusCreated {
		t.Fatalf("второму логисту: %d %s", response.Code, response.Body.String())
	}
	shippedRows("администратор", admin, "[5,6]")
	shippedRows("логист", as(repo, shipCargo, repository.RoleCargo), "[5]")
	shippedRows("второй логист", as(repo, shipCargo2, repository.RoleCargo), "[6]")

	const two, one = `[{"fileId":{file},"sourceRow":5,"count":2}]`, `[{"fileId":{file},"sourceRow":5,"count":1}]`
	decodeShipment(t, markingSend(as(repo, shipCargo, repository.RoleCargo), http.MethodPost, shipmentPath(first, "accept"), ""), http.StatusOK)
	arrived := shipToImporter(t, repo, id, shipImporter, two)
	decodeImporterShipment(t, markingSend(importer, http.MethodPost, importerShipmentPath(arrived, "accept"), ""), http.StatusOK)
	decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, withDetails(operationBody(id, "", two))), http.StatusCreated)
	if handOver(t, repo, id, one) != 0 || listed(admin).ClientWaiting != 0 || listed(admin).HandedPart != 1 || !listed(admin).ClientNoLogin {
		t.Errorf("клиенту без входа: накладных %d, список %+v", len(repo.clientShipments), listed(admin))
	}

	user := repo.users[shipClient]
	user.Email = "client@test.kz"
	repo.users[shipClient] = user
	waiting := handOver(t, repo, id, one)
	if waiting != 1 || repo.clientShipments[0].Status != repository.MarkingShipmentSent || repo.clientShipments[0].ClientID != shipClient {
		t.Fatalf("клиент получил email, накладные: %+v", repo.clientShipments)
	}
	for name, server := range map[string]*Server{"администратор": admin, "клиент": client} {
		if item := listed(server); item.ClientWaiting != 1 || !item.MarksOpened || item.ClientNoLogin {
			t.Errorf("%s, накладная ждёт: %+v", name, item)
		}
	}

	opened := repo.files[id].MarksOpenedAt
	repo.files[id].MarksOpenedAt = nil
	if item := listed(client); item.ClientWaiting != 0 || item.MarksOpened {
		t.Errorf("клиент, маркировки закрыты: %+v", item)
	}
	if item := listed(admin); item.ClientWaiting != 1 || item.MarksOpened {
		t.Errorf("администратор, маркировки закрыты: %+v", item)
	}
	shippedRows("клиент, маркировки закрыты", client, "[5,6]")
	if body := markingGet(client, markingPath(id)).Body.String(); !strings.Contains(body, `"codePath":{}`) {
		t.Errorf("клиент видит путь кодов закрытых маркировок: %s", body)
	}
	repo.files[id].MarksOpenedAt = opened
	decodeClientShipment(t, markingSend(client, http.MethodPost, clientShipmentPath(waiting, "accept"), ""))
	if item := listed(client); item.ClientWaiting != 0 || item.HandedPart != 1 {
		t.Errorf("клиент принял: %+v", item)
	}

	repo, id, _ = actOrder(t, true, false)
	admin = as(repo, 5, repository.RoleAdmin)
	if item := listed(admin); item.ClientNoLogin || !item.MarksOpened || item.ClientID == nil || *item.ClientID != shipClient {
		t.Errorf("заказ поставщика: %+v", item)
	}
	repo, id = staffOrder(t)
	if item := listed(as(repo, 5, repository.RoleAdmin)); item.MarksOpened {
		t.Errorf("маркировки ещё не открыты: %+v", item)
	}
	shippedRows("без передач", as(repo, 5, repository.RoleAdmin), "[]")
}

// Накладная с двумя заказами клиента без входа, которые создал модератор: импортёру, который заказ только ведёт, она
// закрыта (403), и когда второй заказ удалён или чужой; его заказ удалён или живых нет — 404.
func TestMarkingWaybillDeletedOrder(t *testing.T) {
	for _, tc := range []struct {
		name                         string
		foreign, dropOwn, dropSecond bool // второй заказ ведёт другой импортёр; удалён свой; удалён второй
		code                         int
	}{
		{"оба его", false, false, false, http.StatusForbidden}, {"второй удалён", true, false, true, http.StatusForbidden}, {"второй чужой", true, false, false, http.StatusForbidden},
		{"свой удалён, второй чужой", true, true, false, http.StatusNotFound}, {"оба удалены", false, true, true, http.StatusNotFound},
	} {
		repo, id, shipment := actOrder(t, false, false)
		second := addFile(t, repo, "второй.xlsx", stagesRowsJSON(t), "")
		readyForCodes(t, repo, second)
		file := repo.files[second]
		file.CreatedBy, file.ClientID, file.SentCount, file.AssigneeID, file.MarksOpenedAt = new(int64(4)), new(shipClient), 3, new(shipImporter), new(time.Now())
		if tc.foreign {
			file.AssigneeID = new(shipImporter2)
		}
		repo.shipments[shipment-1].Items = []byte(strings.NewReplacer("{a}", strconv.FormatInt(id, 10), "{b}", strconv.FormatInt(second, 10)).
			Replace(`[{"fileId":{a},"sourceRow":5,"count":2,"status":"sent"},{"fileId":{b},"sourceRow":5,"count":1,"status":"rejected"}]`))
		if tc.dropOwn {
			delete(repo.files, id)
		}
		if tc.dropSecond {
			delete(repo.files, second)
		}
		response := markingGet(as(repo, shipImporter, repository.RoleImporter), shipmentPath(shipment, "waybill.xlsx"))
		if response.Code != tc.code {
			t.Errorf("%s: %d, ждали %d", tc.name, response.Code, tc.code)
		}
	}
}
