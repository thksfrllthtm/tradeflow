package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
)

// Номера накладных и держатель кодов в пути строки: сотрудникам — все три поля, логисту — только его накладные импортёру,
// клиенту — только накладные ему, поставщику — ничего (полей в ответе нет). Коды принял импортёр 3, а ведёт заказ импортёр 2.
// На складе логиста — номера ждущих и принятых накладных.
func TestMarkingBillNumbersHTTP(t *testing.T) {
	repo, id := cargoOrder(t) // у логиста 3 кода строки 5 и 2 — строки 6
	const five = `[{"fileId":{file},"sourceRow":5,"count":1}]`
	foreign := as(repo, shipImporter2, repository.RoleImporter)
	for range 2 {
		bill := shipToImporter(t, repo, id, shipImporter2, five)
		decodeImporterShipment(t, markingSend(foreign, http.MethodPost, importerShipmentPath(bill, "accept"), ""), http.StatusOK)
	}
	shipToImporter(t, repo, id, shipImporter, five) // ждёт
	repo.files[id].ClientID = new(shipClient)
	decodeOperation(t, markingSend(foreign, http.MethodPost, circulatePath, withDetails(operationBody(id, "", five))), http.StatusCreated)
	decodeOperation(t, markingSend(foreign, http.MethodPost, handOverPath, withAct(repo, operationBody(id, "", five))), http.StatusCreated)

	response := markingGet(as(repo, shipCargo, repository.RoleCargo), "/api/marking/cargo-stock")
	if body := response.Body.String(); strings.Count(body, `"sentBills":"3"`) != 1 || strings.Count(body, `"acceptedBills":"1, 2"`) != 1 || strings.Count(body, "Bills") != 2 {
		t.Errorf("склад логиста: %s", body)
	}

	const importerBills, clientBills, holder = `"importerBills":"1, 2, 3"`, `"clientBills":"1"`, `"holder":"petr@test"`
	for _, tc := range []struct {
		role string
		id   int64
		want []string
	}{
		{repository.RoleAdmin, 5, []string{importerBills, clientBills, holder}},
		{repository.RoleImporter, shipImporter, []string{importerBills, clientBills, holder}},
		{repository.RoleModerator, 4, []string{importerBills, clientBills, holder}},
		{repository.RoleCargo, shipCargo, []string{importerBills}},
		{repository.RoleClient, shipClient, []string{clientBills}},
		{repository.RoleSupplier, shipClient, nil},
	} {
		author, owner := shipClient, repo.users[shipClient]
		switch tc.role {
		case repository.RoleModerator:
			author = tc.id // модератор видит только свой заказ
		case repository.RoleSupplier:
			repo.users[shipClient] = repository.User{ID: shipClient, Name: owner.Name, Role: tc.role}
		}
		repo.files[id].CreatedBy = &author
		response := markingGet(as(repo, tc.id, tc.role), markingPath(id))
		repo.users[shipClient] = owner
		var body struct {
			CodePath json.RawMessage `json:"codePath"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &body); response.Code != http.StatusOK || err != nil {
			t.Fatalf("%s: %d %s", tc.role, response.Code, response.Body.String())
		}
		for _, field := range []string{importerBills, clientBills, holder} {
			name, _, _ := strings.Cut(field, ":")
			if got := string(body.CodePath); strings.Contains(got, field) != slices.Contains(tc.want, field) || strings.Contains(got, name) != slices.Contains(tc.want, field) {
				t.Errorf("%s, %s: %s", tc.role, name, got)
			}
		}
	}
}

// Отмена приёмки клиентом: ответ — накладная, она снова ждёт; коды снова «ждут клиента», undoable — только у принятой без
// недостачи; импортёру — уведомление с тем же заказом и накладной, что и о приёмке. Не принята, с недостачей, повтор,
// импортёра нет — 409, чужая и нет — 404, id не число — 400: ничего не изменено, уведомлений нет.
func TestMarkingClientShipmentUndo(t *testing.T) {
	repo, id, box := supplierOrder(t)
	notices := &noticeMemory{}
	client, stranger := notices.on(as(repo, shipStranger, repository.RoleClient)), notices.on(as(repo, 12, repository.RoleClient))
	refused := func(name string, server *Server, path string, code int, message string) {
		t.Helper()
		before := clientState(repo)
		if response := markingSend(server, http.MethodPost, path, ""); response.Code != code || !strings.Contains(response.Body.String(), message) || clientState(repo) != before {
			t.Errorf("%s: %d %s, ждали %d «%s» без изменений", name, response.Code, response.Body.String(), code, message)
		}
		notices.expect(t, name)
	}
	accept := func(bill int64, body string) clientShipmentResponse {
		t.Helper()
		got := decodeClientShipment(t, markingSend(client, http.MethodPost, clientShipmentPath(bill, "accept"), body))
		notices.seen = len(notices.items)
		return got
	}
	path := func() repository.MarkingRowCodePath {
		t.Helper()
		return codePathOf(t, markingGet(as(repo, 5, repository.RoleAdmin), markingPath(id)))["5"]
	}

	bill := handOver(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":4}]`)
	undo := clientShipmentPath(bill, "undo")
	waiting := path()
	refused("ещё ждёт", client, undo, http.StatusConflict, "Передача не принята: обновите страницу")
	if got := accept(bill, ""); !got.Undoable {
		t.Errorf("принятая: %+v", got)
	}
	if got := path(); got.ClientWaiting != 0 || got.Handed != 4 {
		t.Errorf("путь после приёмки: %+v", got)
	}
	if list := clientShipmentList(t, client); len(list) != 1 || !list[0].Undoable {
		t.Errorf("список: %+v", list)
	}
	refused("чужой клиент", stranger, undo, http.StatusNotFound, "Передача не найдена")
	refused("нет такой", client, clientShipmentPath(99, "undo"), http.StatusNotFound, "Передача не найдена")
	refused("id не число", client, clientShipmentsPath+"/x/undo", http.StatusBadRequest, "")
	got := decodeClientShipment(t, markingSend(client, http.MethodPost, undo, ""))
	if got.ID != bill || got.Status != "sent" || got.DecidedAt != nil || got.CodeCount != 4 || got.Undoable || len(got.ItemList) != 1 {
		t.Errorf("отменена: %+v", got)
	}
	notices.expect(t, "отмена, заказ поставщика", notice{shipImporter, "client_bill_undone", fmt.Sprintf("Клиент отменил приёмку накладной № %d", bill), "Другой клиент", 0, bill})
	if got := path(); got != waiting || got.ClientWaiting != 4 {
		t.Errorf("путь после отмены: %+v, до приёмки %+v", got, waiting)
	}
	if got := clientStockRow(t, repo, 5); got != [3]int{2, 4, 0} {
		t.Errorf("склад импортёра после отмены: %v", got)
	}
	refused("повтор", client, undo, http.StatusConflict, "Передача не принята: обновите страницу")

	repo.files[id].CreatedBy = new(shipImporter) // заказ создал импортёр — ссылка на него, как у приёмки
	accept(bill, "")
	decodeClientShipment(t, markingSend(client, http.MethodPost, undo, ""))
	notices.expect(t, "отмена, заказ импортёра", notice{shipImporter, "client_bill_undone", fmt.Sprintf("Клиент отменил приёмку накладной № %d", bill), "Другой клиент", id, bill})

	missing := fmt.Sprintf(`{"note":"нет коробки","missing":[{"fileId":%d,"sourceRow":5,"boxes":[%q]}]}`, id, box(5, 1))
	if got := accept(bill, missing); got.Undoable {
		t.Errorf("с недостачей: %+v", got)
	}
	refused("с недостачей", client, undo, http.StatusConflict, "Передача принята с недостачей, часть кодов уже вернулась импортёру: приёмку отменить нельзя")

	bill = handOver(t, repo, id, `[{"fileId":{file},"sourceRow":6,"count":2}]`)
	accept(bill, "")
	repo.clientShipments[bill-1].ImporterDeleted = true
	refused("импортёр удалён", client, clientShipmentPath(bill, "undo"), http.StatusConflict, "Импортёра, который отправил передачу, больше нет: приёмку отменить нельзя")
}

// Заказ вернули на доработку с отклонённой строкой: сохранение без изменений отклонения не снимает, исправленная строка — без
// статуса и причины уже в ответе на сохранение, а после отправки — снова на модерации; возврат прежнего значения отклонение не
// возвращает. Просьба о правке этой строки, на которую не ответили, уходит вместе с отклонением: править её владелец уже смог.
func TestMarkingRejectedRowReworked(t *testing.T) {
	for _, back := range []string{"возврат", "отзыв"} {
		repo, id := sentOrder(t)
		repo.files[id].AssigneeID = new(int64(2))
		repo.users[2] = repository.User{ID: 2, Name: "Иван", Role: repository.RoleImporter}
		o := newEditOrder(t, repo, id)
		o.send("отклонили", o.importer, http.MethodPut, "/stages", `{"rows":[2],"stage":"rejected","note":"брак"}`, http.StatusOK, "")
		o.send("просьба", o.client, http.MethodPost, "/rows/2/edit-request", "", http.StatusOK, `"edit":"asked"`)
		if back == "возврат" {
			o.send(back, o.importer, http.MethodPost, "/return", "", http.StatusOK, "")
		} else {
			o.send("отказался", o.importer, http.MethodPost, "/release", "", http.StatusOK, "")
			o.send(back, o.client, http.MethodPost, "/withdraw", "", http.StatusOK, "")
		}
		save := func(name, article string) string {
			t.Helper()
			body := tableBody(t, o.client, id, func(rows map[int]*marking.Row) { setValue(rows[2], "article", article) })
			return o.send(name, o.client, http.MethodPut, "", strings.TrimSuffix(body, "}")+`,"changed":[2]}`, http.StatusOK, "")
		}
		rejected := func(name string, want int) {
			t.Helper()
			row := storedRows(t, repo, id)[2]
			if (row.Stage == marking.StageRejected) != (want == 1) || (row.StageNote == "брак") != (want == 1) || repo.files[id].RejectedCount != want {
				t.Errorf("%s, %s: %q %q, отклонено %d", back, name, row.Stage, row.StageNote, repo.files[id].RejectedCount)
			}
			if (row.Edit == marking.EditAsked) != (want == 1) || repo.files[id].EditAskedCount != want {
				t.Errorf("%s, %s: просьба %q, просьб %d", back, name, row.Edit, repo.files[id].EditAskedCount)
			}
		}
		if body := save("без изменений", "A1"); !strings.Contains(body, `"stage":"rejected"`) || !strings.Contains(body, `"stageNote":"брак"`) {
			t.Errorf("%s, без изменений: %s", back, body)
		}
		rejected("без изменений", 1)
		if body := save("исправили", "NEW"); strings.Contains(body, `"stage"`) || strings.Contains(body, `"stageNote"`) {
			t.Errorf("%s, ответ на исправление: %s", back, body)
		}
		rejected("исправили", 0)
		save("вернули значение", "A1")
		rejected("вернули значение", 0)
		save("снова исправили", "NEW")
		o.send("проверка", o.client, http.MethodPost, "/check", "", http.StatusOK, "")
		o.send("отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
		rejected("отправили", 0)
	}
}

// Отправка возвращённого заказа, где решение есть у каждой строки, а отклонённую не трогали: она отклонена и для импортёра, и в
// счётчиках, маркировки остальных строк снова открываются владельцу.
func TestMarkingRejectedRowKeptOpensMarks(t *testing.T) {
	o := addedRowOrder(t)
	o.fillAdded()
	o.photo("фото", o.client, 3, pngPicture(t, 9), http.StatusOK, "")
	o.send("отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	readyForCodes(t, o.repo, o.id)
	o.send("отклонили", o.importer, http.MethodPut, "/stages", `{"rows":[3],"stage":"rejected","note":"плохое фото"}`, http.StatusOK, "")
	o.send("выдали", o.importer, http.MethodPut, "/stages", `{"rows":[2],"stage":"received"}`, http.StatusOK, "")
	o.send("возврат", o.importer, http.MethodPost, "/return", "", http.StatusOK, "")
	file := o.repo.files[o.id]
	if file.MarksOpenedAt != nil {
		t.Fatal("возврат не закрыл маркировки")
	}
	o.send("проверка", o.client, http.MethodPost, "/check", "", http.StatusOK, "")
	o.send("отправка без изменений", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	if row := o.view(o.importer).row(3); row.Stage != marking.StageRejected || row.StageNote != "плохое фото" || file.RejectedCount != 1 || file.ReceivedCount != 1 || file.MarksOpenedAt == nil {
		t.Errorf("после отправки: %+v, отклонено %d, получено %d, открыты %v", row, file.RejectedCount, file.ReceivedCount, file.MarksOpenedAt)
	}

	// Новое фото добавленной строки — тоже исправление.
	o.send("ещё возврат", o.importer, http.MethodPost, "/return", "", http.StatusOK, "")
	o.photo("новое фото", o.client, 3, pngPicture(t, 11), http.StatusOK, "")
	if row := storedRows(t, o.repo, o.id)[3]; row.Stage != "" || row.StageNote != "" || file.RejectedCount != 0 {
		t.Errorf("после нового фото: %+v, отклонено %d", row, file.RejectedCount)
	}
}

// Отклонённую строку открыли владельцу для правки: пока он её исправляет, она без решения — коды остальным строкам маркировок
// клиенту не открывают. Правку закрыли — строка снова отклонена, решение есть у каждой: маркировки открыты.
func TestMarkingRejectedOpenRowHoldsMarks(t *testing.T) {
	o := addedRowOrder(t)
	o.fillAdded()
	o.photo("фото", o.client, 3, pngPicture(t, 9), http.StatusOK, "")
	o.send("отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	readyForCodes(t, o.repo, o.id)
	o.send("отклонили", o.importer, http.MethodPut, "/stages", `{"rows":[3],"stage":"rejected","note":"плохое фото"}`, http.StatusOK, "")
	o.openRow(3)
	o.send("выдали", o.importer, http.MethodPut, "/stages", `{"rows":[2],"stage":"received"}`, http.StatusOK, "")
	file := o.repo.files[o.id]
	if file.MarksOpenedAt != nil || file.RejectedCount != 0 || file.EditOpenCount != 1 {
		t.Fatalf("строка на правке: открыты %v, отклонено %d, на правке %d", file.MarksOpenedAt, file.RejectedCount, file.EditOpenCount)
	}
	o.send("правку закрыли", o.importer, http.MethodDelete, "/rows/3/edit-decision", "", http.StatusOK, `"stage":"rejected"`)
	if file.MarksOpenedAt == nil || file.RejectedCount != 1 {
		t.Errorf("правку закрыли: открыты %v, отклонено %d", file.MarksOpenedAt, file.RejectedCount)
	}
}

// Отклонённую строку открыли для правки, владелец её исправил, и заказ вернули целиком: отправка закрывает правку и снимает
// отклонение, как отправка одной строки.
func TestMarkingRejectedOpenRowReturned(t *testing.T) {
	repo, id := sentOrder(t)
	repo.files[id].AssigneeID = new(int64(2))
	repo.users[2] = repository.User{ID: 2, Name: "Иван", Role: repository.RoleImporter}
	o := newEditOrder(t, repo, id)
	o.send("отклонили", o.importer, http.MethodPut, "/stages", `{"rows":[2],"stage":"rejected","note":"брак"}`, http.StatusOK, "")
	o.openRow(2)
	o.send("правка", o.client, http.MethodPut, "", tableBody(t, o.client, id, func(rows map[int]*marking.Row) { setValue(rows[2], "article", "NEW") }), http.StatusOK, `"stage":"rejected"`)
	o.send("проверка", o.client, http.MethodPost, "/check", "", http.StatusOK, "")
	o.send("возврат", o.importer, http.MethodPost, "/return", "", http.StatusOK, "")
	o.send("отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	if row := storedRows(t, repo, id)[2]; row.Stage != "" || row.StageNote != "" || row.Edit != "" || repo.files[id].RejectedCount != 0 || repo.files[id].EditOpenCount != 0 {
		t.Errorf("после отправки: %+v, отклонено %d", row, repo.files[id].RejectedCount)
	}
}

// Собственный неотправленный заказ импортёра: статусы ставит он сам, правка отклонённой строки их не снимает; тот же заказ,
// возвращённый на доработку, — снимает.
func TestMarkingRejectedRowOwnOrder(t *testing.T) {
	repo, orders := assigneeSetup(t)
	id := orders.own
	readyForCodes(t, repo, id)
	importer := as(repo, 2, repository.RoleImporter)
	decodeFile(t, stagesPut(importer, id, `{"rows":[2],"stage":"rejected","note":"брак"}`), http.StatusOK)
	for _, tc := range []struct {
		article string
		back    *time.Time
		stage   string
	}{{"NEW-1", nil, marking.StageRejected}, {"NEW-2", new(time.Now()), ""}} {
		repo.files[id].ReturnedAt = tc.back
		body := tableBody(t, importer, id, func(rows map[int]*marking.Row) { setValue(rows[2], "article", tc.article) })
		if response := markingSend(importer, http.MethodPut, markingPath(id), body); response.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", tc.article, response.Code, response.Body.String())
		}
		if row := storedRows(t, repo, id)[2]; row.Stage != tc.stage || row.Cells["article"].Value != tc.article {
			t.Errorf("%s: %q, ждали %q", tc.article, row.Stage, tc.stage)
		}
	}
}

// Правку закрыли, не дождавшись проверки владельца: значения остались, строка считается проверенной. Заказ вернули на
// доработку — владелец отправляет его без изменений; изменил эту строку — нужна новая проверка.
func TestMarkingRowEditClosedThenReturned(t *testing.T) {
	const changed = "После проверки таблицу изменили: проверьте её ещё раз"
	repo, id := sentOrder(t)
	repo.files[id].AssigneeID = new(int64(2))
	repo.users[2] = repository.User{ID: 2, Name: "Иван", Role: repository.RoleImporter}
	readyForCodes(t, repo, id)
	o := newEditOrder(t, repo, id)
	edit := func(article string) {
		t.Helper()
		o.send("правка "+article, o.client, http.MethodPut, "", tableBody(t, o.client, id, func(rows map[int]*marking.Row) { setValue(rows[2], "article", article) }), http.StatusOK, article)
	}
	o.send("выдали", o.importer, http.MethodPut, "/stages", `{"rows":[2],"stage":"received"}`, http.StatusOK, "")
	o.openRow(2)
	edit("NEW-1")
	if prints := o.prints(); len(prints) != 0 {
		t.Fatalf("отпечатки открытой строки: %v", prints)
	}
	o.send("закрыли правку", o.importer, http.MethodDelete, "/rows/2/edit-decision", "", http.StatusOK, "NEW-1")
	// Значения владельца проверку не проходили: отпечаток с пометкой, сотруднику проверка устарела, владельцу — нет.
	if prints := o.prints(); !strings.HasPrefix(prints["s2"], "~") || len(prints) != 1 {
		t.Errorf("отпечатки после закрытия: %v", prints)
	}
	o.send("сотруднику проверка устарела", o.importer, http.MethodGet, "", "", http.StatusOK, `"stale":true`)
	o.send("вернули", o.importer, http.MethodPost, "/return", "", http.StatusOK, "")
	o.send("владельцу проверка не устарела", o.client, http.MethodGet, "", "", http.StatusOK, `"stale":false`)
	o.send("отправка без изменений", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	o.send("вернули ещё раз", o.importer, http.MethodPost, "/return", "", http.StatusOK, "")
	edit("NEW-2")
	o.send("отправка изменённой", o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, changed)
}

// Проверка старого образца — без отпечатков полей сайта — и заказ без проверки: закрытие правки отпечатков не добавляет, иначе
// изменёнными считались бы все остальные строки.
func TestMarkingRowEditCloseOldPrints(t *testing.T) {
	for _, stored := range []string{`{"6":"x","7":"y"}`, ""} {
		repo, id := markedOrder(t)
		repo.files[id].CheckedAt, repo.files[id].CheckedRows = new(time.Now()), repository.JSON(stored)
		o := newEditOrder(t, repo, id)
		o.openRow(5)
		o.send("закрыли правку", o.importer, http.MethodDelete, "/rows/5/edit-decision", "", http.StatusOK, "")
		if got := string(repo.files[id].CheckedRows); got != stored {
			t.Errorf("отпечатки %s стали %s", strconv.Quote(stored), got)
		}
	}
}
