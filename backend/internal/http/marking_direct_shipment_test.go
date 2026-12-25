package httpapi

import (
	"net/http"
	"strings"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// Заказ, который импортёр создал сам для клиента с входом: импортёр наносит, отправляет логистике или без неё — сразу в свою
// приёмку, отменяет. Автору-модератору, импортёру чужого заказа (и ведущему его) и заказу поставщика этого не дано; без логистики — только импортёр.
func TestMarkingImporterOwnOrder(t *testing.T) {
	repo, id := staffOrder(t)
	repo.users[12] = repository.User{ID: 12, Name: "Другой", Role: repository.RoleImporter}
	importer, other, client, admin := as(repo, 2, repository.RoleImporter), as(repo, 12, repository.RoleImporter), as(repo, shipClient, repository.RoleClient), as(repo, 5, repository.RoleAdmin)
	send := func(name string, server *Server, path, body string, code int) string {
		t.Helper()
		response := markingSend(server, http.MethodPost, path, body)
		if response.Code != code {
			t.Errorf("%s: %d %s, ждали %d", name, response.Code, response.Body.String(), code)
		}
		return response.Body.String()
	}
	applied, shipments := markingPath(id)+"/rows/applied", "/api/marking/shipments"
	direct := func(row string) string {
		return editBody("items", id, `[{"fileId":{file},"sourceRow":`+row+`,"count":2}],"direct":true`)
	}
	send("не открыт", importer, applied, `{"rows":[5,6],"applied":true}`, http.StatusForbidden)
	decodeMarks(t, resolveLast(importer, id))
	send("не нанесено", importer, shipments, direct("5"), http.StatusBadRequest)
	send("чужой импортёр", other, applied, `{"rows":[5],"applied":true}`, http.StatusNotFound)
	repo.files[id].AssigneeID, repo.files[id].SentCount = new(int64(12)), 3
	send("ведёт чужой", other, applied, `{"rows":[5],"applied":true}`, http.StatusForbidden)
	repo.files[id].AssigneeID, repo.files[id].SentCount = nil, 0
	send("администратор", admin, applied, `{"rows":[5],"applied":true}`, http.StatusForbidden)
	send("нанёс", importer, applied, `{"rows":[5,6],"applied":true}`, http.StatusOK)

	before := shipState(repo)
	send("клиент без логистики", client, shipments, direct("5"), http.StatusForbidden)
	send("администратор без логистики", admin, shipments, direct("5"), http.StatusForbidden)
	send("чужой без логистики", other, shipments, direct("5"), http.StatusNotFound)
	if shipState(repo) != before {
		t.Error("отказы изменили передачи")
	}
	send("логистике", importer, shipments, shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`), http.StatusCreated)
	body := send("без логистики", importer, shipments, direct("5"), http.StatusCreated)
	if !strings.Contains(body, `"directId":1`) || !strings.Contains(body, `"cargoName":"Без логистики"`) || !strings.Contains(body, `"status":"accepted"`) || !strings.Contains(body, `"cargoId":0`) {
		t.Errorf("ответ: %s", body)
	}
	if list := markingGet(importer, "/api/marking/importer-shipments").Body.String(); !strings.Contains(list, `"direct":true`) || !strings.Contains(list, `"undoable":true`) {
		t.Errorf("приёмка: %s", list)
	}
	send("чужая отмена", other, importerShipmentPath(1, "undo"), "", http.StatusNotFound)
	if body := send("отмена", importer, importerShipmentPath(1, "undo"), "", http.StatusNoContent); body != "" {
		t.Errorf("тело: %s", body)
	}
	send("отправлено снова", importer, shipments, direct("5"), http.StatusCreated)

	// Заказ создал поставщик, импортёр его только ведёт: коды у поставщика.
	repo.files[id].CreatedBy, repo.files[id].AssigneeID, repo.files[id].SentCount = new(int64(11)), new(int64(2)), 3
	send("заказ поставщика", importer, shipments, direct("6"), http.StatusForbidden)
	// Автор — модератор, клиент входит сам.
	repo.files[id].CreatedBy, repo.files[id].AssigneeID = new(int64(4)), nil
	send("автор-модератор", as(repo, 4, repository.RoleModerator), applied, `{"rows":[6],"applied":true}`, http.StatusForbidden)
}

// Чей ход в списке: importerActs — заказ импортёра с клиентом (не клиента, не модератора, не без клиента); direct — всем, но клиенту при
// закрытых маркировках 0; importerWaiting, toCirculate, toHand — только импортёру и только по его кодам. Логисту новые поля не уходят.
// importerActs приходит и в самом заказе (файле) — тем же значением.
func TestMarkingListWhoseTurn(t *testing.T) {
	repo, id := staffOrder(t)
	repo.users[12] = repository.User{ID: 12, Name: "Другой", Role: repository.RoleImporter}
	importer, other, client, admin := as(repo, 2, repository.RoleImporter), as(repo, 12, repository.RoleImporter), as(repo, shipClient, repository.RoleClient), as(repo, 5, repository.RoleAdmin)
	cargo := as(repo, shipCargo, repository.RoleCargo)
	type turn struct {
		Direct, Waiting, Circulate, Hand int
		Acts                             bool
	}
	check := func(name string, server *Server, want turn) {
		t.Helper()
		for _, item := range markingList(t, server) {
			if item.ID != id {
				continue
			}
			if got := (turn{item.Direct, item.ImporterWaiting, item.ToCirculate, item.ToHand, item.ImporterActs}); got != want {
				t.Errorf("%s: %+v, ждали %+v", name, got, want)
			}
			return
		}
		t.Errorf("%s: заказа нет в списке", name)
	}
	send := func(server *Server, path, body string, code int) {
		t.Helper()
		if response := markingSend(server, http.MethodPost, path, body); response.Code != code {
			t.Fatalf("%s: %d %s", path, response.Code, response.Body.String())
		}
	}
	decodeMarks(t, resolveLast(importer, id))
	send(importer, markingPath(id)+"/rows/applied", `{"rows":[5,6],"applied":true}`, http.StatusOK)
	check("нанесены, импортёр", importer, turn{Acts: true})
	check("нанесены, клиент", client, turn{Acts: true})
	acts := func(name string, server *Server, want bool) {
		t.Helper()
		if file := decodeFile(t, markingGet(server, markingPath(id)), http.StatusOK); file.ImporterActs != want {
			t.Errorf("%s: importerActs в заказе %v", name, file.ImporterActs)
		}
	}
	acts("импортёр", importer, true)
	acts("клиент", client, true)

	const row5, row6 = `[{"fileId":{file},"sourceRow":5,"count":6}]`, `[{"fileId":{file},"sourceRow":6,"count":4}]`
	send(importer, "/api/marking/shipments", editBody("items", id, row5+`,"direct":true`), http.StatusCreated)
	check("без логистики, импортёр", importer, turn{Direct: 1, Circulate: 1, Acts: true})
	for name, server := range map[string]*Server{"другой импортёр": other, "клиент": client, "администратор": admin} {
		check("без логистики, "+name, server, turn{Direct: 1, Acts: true})
	}
	send(importer, "/api/marking/shipments", shipBody(shipCargo, id, row6), http.StatusCreated)
	send(cargo, shipmentPath(2, "accept"), "", http.StatusOK)
	arrived := shipToImporter(t, repo, id, shipImporter, row6)
	send(importer, circulatePath, withDetails(operationBody(id, "", row5)), http.StatusCreated)
	check("вторая строка ждёт приёмки", importer, turn{Direct: 1, Waiting: 1, Hand: 1, Acts: true})
	check("логист", cargo, turn{})
	send(importer, importerShipmentPath(arrived, "accept"), "", http.StatusOK)
	send(importer, handOverPath, withAct(repo, operationBody(id, "", row5)), http.StatusCreated)
	check("первая у клиента, вторая принята", importer, turn{Direct: 1, Circulate: 1, Acts: true})

	repo.files[id].MarksOpenedAt = nil
	check("закрыты, клиент", client, turn{Acts: true})
	check("закрыты, администратор", admin, turn{Direct: 1, Acts: true})
	for name, author := range map[string]int64{"заказ клиента": shipClient, "заказ модератора": 4} {
		repo.files[id].CreatedBy = &author
		check(name, admin, turn{Direct: 1})
		acts(name, admin, false)
	}
	repo.files[id].CreatedBy, repo.files[id].ClientID = new(int64(2)), nil
	check("без клиента", admin, turn{Direct: 1})
}
