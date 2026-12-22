package httpapi

import (
	"encoding/json"
	"net/http"
	"slices"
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

// Строка с выданными кодами: артикул, размеры и количества не меняются — 409, ничего не записано; та же таблица, статус
// ячейки, другие поля и эти же поля строки без кодов — сохраняются. locked — в ответах у строк с кодами (клиенту — и при
// закрытых маркировках), в базе его нет, присланный не действует.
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
		body := tableBody(t, server, id, func(rows map[int]*marking.Row) { setValue(rows[5], key, "77") })
		response := markingSend(server, http.MethodPut, markingPath(id), body)
		if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Строка 5 файла: коды уже выданы") ||
			!strings.Contains(response.Body.String(), message) || !reflectEqualFile(before, *repo.files[id]) || len(repo.codes) != codes {
			t.Errorf("%s, %s: %d %s", name, key, response.Code, response.Body.String())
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
	for _, key := range []string{"article", "sizes", "boxes", "pairsPerBox", "totalPairs"} {
		refused("импортер", importer, "Сначала снимите статус «Получена»", key)
	}
	saved("та же таблица", importer, nil)
	saved("разрешённые правки", importer, func(rows map[int]*marking.Row) {
		cell := rows[5].Cells["totalPairs"]
		cell.Status, cell.By = marking.StatusFixed, marking.ByHuman
		rows[5].Cells["totalPairs"] = cell
		setValue(rows[5], "name", "Сапоги")
		setValue(rows[5], "color", "Чёрный")
		setValue(rows[7], "totalPairs", "3")
		rows[5].Locked, rows[7].Locked = false, true
	})
	if rows := storedRows(t, repo, id); rows[5].Cells["name"].Value != "Сапоги" || rows[5].Cells["color"].Value != "Чёрный" ||
		rows[7].Cells["totalPairs"].Value != "3" || rows[5].Marks != 6 {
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

// staffOrder — заказ импортера 2 для клиента 1, не отправленный на модерацию: у строк 5 и 6 коды (6 и 4), 7 отклонена;
// сотрудники передач — как в shipmentOrder, поставщик 11.
func staffOrder(t *testing.T) (*markingRepository, int64) {
	t.Helper()
	repo, _ := shipmentOrder(t)
	repo.users[11] = repository.User{ID: 11, Name: "Поставщик", Role: repository.RoleSupplier}
	id := addFile(t, repo, "заказ сотрудника.xlsx", stagesRowsJSON(t), "")
	repo.files[id].CreatedBy, repo.files[id].ClientID = new(int64(2)), new(shipClient)
	for _, body := range []string{`{"rows":[5,6],"stage":"received"}`, `{"rows":[7],"stage":"rejected","note":"нет пар"}`} {
		decodeFile(t, stagesPut(as(repo, 2, repository.RoleImporter), id, body), http.StatusOK)
	}
	return repo, id
}

// Заказ, который сотрудник создал для клиента: до «Открыть клиенту» клиент его не видит (404, в списке нет, название не
// узнать и отправкой); открыть можно и без модерации; после — клиент только смотрит (правка — 409), но коды ведёт он:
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

	if view := decodeMarks(t, openMarks(importer, id)); view.MarksOpenedAt == nil || view.ClientOrder || repo.files[id].SentCount != 0 {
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
	// Имени сотрудника и возврата на доработку клиент не видит ни в файле, ни в списке; id создателя остаётся.
	repo.files[id].ReturnedAt = new(time.Now())
	if file := decodeFile(t, markingGet(client, markingPath(id)), http.StatusOK); file.CreatedBy != "" || file.ReturnedAt != nil || file.Owner == nil || *file.Owner != 2 {
		t.Errorf("клиенту: создал %v %q, возвращён %v", file.Owner, file.CreatedBy, file.ReturnedAt)
	}
	for _, item := range markingList(t, client) {
		if item.ID == id && (item.CreatedByName != "" || item.ReturnedAt != nil || item.CreatedBy == nil || *item.CreatedBy != 2) {
			t.Errorf("клиенту в списке: создал %v %q, возвращён %v", item.CreatedBy, item.CreatedByName, item.ReturnedAt)
		}
	}
	if file := decodeFile(t, markingGet(importer, markingPath(id)), http.StatusOK); file.CreatedBy != "Иван" || file.ReturnedAt == nil {
		t.Errorf("импортеру: создал %q, возвращён %v", file.CreatedBy, file.ReturnedAt)
	}
	repo.files[id].ReturnedAt = nil
	for _, sent := range []int{0, 3} { // отправлен сотрудником на модерацию — клиенту всё равно не «свободен»
		repo.files[id].SentCount = sent
		if file := decodeFile(t, markingGet(client, markingPath(id)), http.StatusOK); file.Free || file.ImporterID != nil || file.ImporterName != "" {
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
		{http.MethodPut, "/stages", `{"rows":[5],"stage":""}`, http.StatusForbidden}, {http.MethodPost, "/open-marks", "", http.StatusForbidden},
		{http.MethodPost, "/return", "", http.StatusForbidden}, {http.MethodPost, "/withdraw", "", http.StatusNotFound},
	} {
		response := markingSend(client, request.method, markingPath(id)+request.path, request.body)
		// Статусы и открытие закрыты и ролью, и доступом к заказу (он раньше): любой из отказов.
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

	// Смена статуса другой строки закрыла маркировки: заказ с отправленными кодами клиент видит, но без маркировок.
	decodeFile(t, stagesPut(importer, id, `{"rows":[6],"stage":"processing"}`), http.StatusOK)
	if !listed(client) || repo.files[id].MarksOpenedAt != nil {
		t.Error("заказ с кодами в передаче пропал у клиента")
	}
	noMarks(t, "закрыт после отправки", repo, id)
}

// Открывать некому: у заказа сотрудника нет клиента — 409. Заказ поставщика ведёт поставщик: клиенту заказа он закрыт
// и после открытия.
func TestMarkingStaffOrderNoHolder(t *testing.T) {
	repo, id := staffOrder(t)
	repo.files[id].ClientID = nil
	if response := openMarks(as(repo, 5, repository.RoleAdmin), id); response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "открывать некому") {
		t.Errorf("без клиента: %d %s", response.Code, response.Body.String())
	}
	repo.files[id].CreatedBy, repo.files[id].ClientID, repo.files[id].SentCount = new(int64(11)), new(shipClient), 3
	decodeMarks(t, openMarks(as(repo, 5, repository.RoleAdmin), id))
	client := as(repo, shipClient, repository.RoleClient)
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
