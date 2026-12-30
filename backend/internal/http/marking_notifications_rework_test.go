package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// Уведомления: прочитанные сами собой, итог автору заказа, коды мимо ведущего импортёра, отмена приёмки с недостачей, смена
// клиента, свободный заказ с новыми строками, удалённый заказ.

// bilTasks — виды уведомлений, которые просят получателя что-то сделать, и «decoy» — посторонний вид с тем же номером.
var bilTasks = []string{"cargo_bill_sent", "cargo_bill_added", "importer_bill", "client_bill_sent", "marks_ready", "decoy"}

// send — действие без сверки новых уведомлений.
func (s bilScene) send(name string, user int64, method, path, body string, code int) {
	s.t.Helper()
	if response := markingSend(s.as(user), method, path, body); response.Code != code {
		s.t.Fatalf("%s: %d %s, ждали %d", name, response.Code, response.Body.String(), code)
	}
	s.notices.seen = len(s.notices.items)
}

// tasks — непрочитанные уведомления bilTasks: ровно want, «получатель вид номер» (накладной, а без неё — заказа), в порядке записи.
func (s bilScene) tasks(name string, want ...string) {
	s.t.Helper()
	var got []string
	for _, item := range s.notices.items {
		if one := noticeOf(item); item.ReadAt == nil && slices.Contains(bilTasks, one.kind) {
			got = append(got, fmt.Sprint(one.user, " ", one.kind, " ", max(one.bill, one.file)))
		}
	}
	if !slices.Equal(got, want) {
		s.t.Errorf("%s: непрочитанные\n%q, ждали\n%q", name, got, want)
	}
}

// decoys — чужое уведомление того же вида и другой вид у user, оба с номером накладной 1: не прочитаются никогда.
func (s bilScene) decoys(user int64, kind string) {
	s.notices.items = append(s.notices.items, repository.MarkingNotification{UserID: 77, Kind: kind, BillID: new(int64(1))},
		repository.MarkingNotification{UserID: user, Kind: "decoy", BillID: new(int64(1))})
}

// Логист решил накладную целиком или её отозвали — «вам отправили» и «дослали строки» прочитаны только у него и только по ней;
// ждёт хоть одна строка — нет.
func TestBilNoticesReadCargo(t *testing.T) {
	repo, id := shipmentOrder(t)
	s := bilSetup(t, repo)
	s.decoys(shipCargo, "cargo_bill_sent")
	const post = http.MethodPost
	five, six := bilList("rows", bilRow(id, 5)), bilList("rows", bilRow(id, 6))
	both := shipBody(shipCargo, id, bilJoin(bilItem(id, 5, 1), bilItem(id, 6, 1)))
	s.send("первая", shipClient, post, bilShipments, shipBody(shipCargo, id, bilJoin(bilItem(id, 5, 1))), http.StatusCreated)
	s.send("досылка", shipClient, post, shipmentPath(1, "items"), bilList("items", bilItem(id, 6, 1)), http.StatusOK)
	s.send("вторая", shipClient, post, bilShipments, both, http.StatusCreated)
	s.send("третья", shipClient, post, bilShipments, both, http.StatusCreated)
	decoys := []string{"77 cargo_bill_sent 1", "6 decoy 1"}
	first, second, third := []string{"6 cargo_bill_sent 1", "6 cargo_bill_added 1"}, "6 cargo_bill_sent 2", "6 cargo_bill_sent 3"

	s.send("часть", shipCargo, post, shipmentPath(1, "accept"), five, http.StatusOK)
	s.tasks("часть", append(slices.Concat(decoys, first), second, third)...)
	s.send("остальное", shipCargo, post, shipmentPath(1, "reject"), `{"note":"брак"}`, http.StatusOK)
	s.tasks("решена", append(slices.Clone(decoys), second, third)...)
	s.send("отзыв части", shipClient, post, shipmentPath(2, "recall"), five, http.StatusOK)
	s.tasks("отозвана часть", append(slices.Clone(decoys), second, third)...)
	s.send("отзыв остального", shipClient, post, shipmentPath(2, "recall"), six, http.StatusNoContent)
	s.tasks("отозвана", append(slices.Clone(decoys), third)...)
	s.send("часть третьей", shipCargo, post, shipmentPath(3, "accept"), five, http.StatusOK)
	s.tasks("часть третьей", append(slices.Clone(decoys), third)...)
	s.send("отзыв ждущей", shipClient, post, shipmentPath(3, "recall"), six, http.StatusOK)
	s.tasks("ждущих не осталось", decoys...)
}

// Импортёр принял или отклонил накладную логистики или её отозвали целиком — «отправила накладную» прочитано только у него и
// только по ней.
func TestBilNoticesReadImporter(t *testing.T) {
	repo, id := cargoOrder(t)
	s := bilSetup(t, repo)
	s.decoys(shipImporter, "importer_bill")
	const post, bills = http.MethodPost, "/api/marking/importer-shipments"
	for _, items := range []string{bilJoin(bilItem(id, 5, 1)), bilJoin(bilItem(id, 5, 1)), bilJoin(bilItem(id, 5, 1), bilItem(id, 6, 1))} {
		s.send("отправка", shipCargo, post, bills, importerBody(shipImporter, id, items), http.StatusCreated)
	}
	decoys := []string{"77 importer_bill 1", "2 decoy 1"}
	s.tasks("отправлены", append(slices.Clone(decoys), "2 importer_bill 1", "2 importer_bill 2", "2 importer_bill 3")...)
	s.send("принял", shipImporter, post, importerShipmentPath(1, "accept"), "", http.StatusOK)
	s.tasks("принял", append(slices.Clone(decoys), "2 importer_bill 2", "2 importer_bill 3")...)
	s.send("отклонил", shipImporter, post, importerShipmentPath(2, "reject"), `{"note":"брак"}`, http.StatusOK)
	s.tasks("отклонил", append(slices.Clone(decoys), "2 importer_bill 3")...)
	s.send("отзыв части", shipCargo, post, bills+"/recall", bilList("rows", bilRow(id, 5)), http.StatusNoContent)
	s.tasks("отозвана часть", append(slices.Clone(decoys), "2 importer_bill 3")...)
	s.send("отзыв остального", shipCargo, post, bills+"/recall", bilList("rows", bilRow(id, 6)), http.StatusNoContent)
	s.tasks("отозвана", decoys...)
}

// Клиент принял или отклонил накладную импортёра или её отозвали — «примите накладную» прочитано только у него и только по ней;
// отмена приёмки непрочитанным его не делает.
func TestBilNoticesReadClient(t *testing.T) {
	repo, id, _ := supplierOrder(t)
	repo.files[id].CreatedBy = new(shipImporter) // отозвать накладную импортёр может только по своему заказу
	s := bilSetup(t, repo)
	s.decoys(shipStranger, "client_bill_sent")
	const post = http.MethodPost
	for range 3 {
		s.send("передача", shipImporter, post, handOverPath, withAct(repo, operationBody(id, "", bilJoin(bilItem(id, 5, 1)))), http.StatusCreated)
	}
	decoys := []string{"77 client_bill_sent 1", "9 decoy 1"}
	rest := append(slices.Clone(decoys), "9 client_bill_sent 2", "9 client_bill_sent 3")
	s.send("принял", shipStranger, post, clientShipmentPath(1, "accept"), "", http.StatusOK)
	s.tasks("принял", rest...)
	s.send("отменил приёмку", shipStranger, post, clientShipmentPath(1, "undo"), "", http.StatusOK)
	s.tasks("отменил приёмку", rest...)
	s.send("отклонил", shipStranger, post, clientShipmentPath(2, "reject"), `{"note":"брак"}`, http.StatusOK)
	s.tasks("отклонил", append(slices.Clone(decoys), "9 client_bill_sent 3")...)
	s.send("отзыв", shipImporter, post, clientShipmentPath(3, "recall"), "", http.StatusNoContent)
	s.tasks("отозвана", decoys...)
}

// Коды заказа сотрудника отозваны: пока у заказа есть другие, прежнее «готовы» не тронуто; последние — у клиента заказа оно
// прочитано (заказ ему закрыт), у автора и по другому заказу — нет.
func TestMarkingNoticesRevokedRead(t *testing.T) {
	repo, id := pendingOrder(t)
	s := bilScene{t, repo, ordNotices(repo)}
	ordOwners[3].set(repo, id) // модератор 4, клиент — orderClient
	s.notices.items = []repository.MarkingNotification{{UserID: orderClient, Kind: "marks_ready", FileID: new(id + 100)}}
	stages := func(name, body string) {
		s.send(name, 2, http.MethodPut, markingPath(id)+"/stages", body, http.StatusOK)
	}
	other, owner, client := fmt.Sprint(orderClient, " marks_ready ", id+100), fmt.Sprint("4 marks_ready ", id), fmt.Sprint(orderClient, " marks_ready ", id)
	stages("отказ последней", `{"rows":[7],"stage":"rejected","note":"нет пар"}`)
	s.tasks("открылись", other, owner, client)
	stages("отозвана одна", `{"rows":[5],"stage":""}`)
	s.tasks("отозвана одна", other, owner, client)
	stages("отозваны все", `{"rows":[6],"stage":""}`)
	s.tasks("отозваны все", other, owner)
}

// Итог автору заказа: клиент принял накладную импортёра — каждому автору по его заказу; отмена приёмки и отказ — ничего. Принял
// другой покупатель — его имя автору не называется. Клиенту без входа — сразу при передаче. Сам импортёр передачи и сам клиент,
// если заказ создали они, — без итога.
func TestBilNoticesDelivered(t *testing.T) {
	s, own, staff := bilCirculated(t)
	const supplier, moderator int64 = 11, 4
	s.repo.files[own].CreatedBy, s.repo.files[staff].CreatedBy, s.repo.files[staff].ClientID = new(supplier), new(moderator), new(shipClient)
	both := withAct(s.repo, operationBody(own, "", bilJoin(bilItem(own, 5, 1), bilItem(staff, 5, 1))))
	decided := func(kind, title, detail string, bill int64) notice {
		return notice{shipImporter, kind, fmt.Sprintf(title, bill), detail, 0, bill}
	}
	delivered := func(user, file int64, title, client string) notice {
		return notice{user, "order_delivered", title, s.repo.files[file].Name + client, file, 0}
	}
	const accepted = "Клиент принял коды"
	s.send("передача", shipImporter, http.MethodPost, handOverPath, both, http.StatusCreated)
	s.post("принял", shipClient, clientShipmentPath(1, "accept"), "", http.StatusOK, decided("client_bill_accepted", "Клиент принял накладную № %d", "Клиент", 1),
		delivered(supplier, own, accepted, " · Клиент"), delivered(moderator, staff, accepted, " · Клиент"))
	s.send("отменил", shipClient, http.MethodPost, clientShipmentPath(1, "undo"), "", http.StatusOK)
	if slices.ContainsFunc(s.notices.items, func(item repository.MarkingNotification) bool {
		return item.Kind != "order_delivered" && (item.UserID == supplier || item.UserID == moderator)
	}) {
		t.Errorf("автору — не только итог: %+v", s.notices.items)
	}
	s.post("отклонил", shipClient, clientShipmentPath(1, "reject"), `{"note":"брак"}`, http.StatusOK, decided("client_bill_rejected", "Клиент отклонил накладную № %d", "Клиент · брак", 1))

	// Из двух заказов коды одного не приехали совсем — его автору сообщать не о чем.
	s, own, staff = bilCirculated(t)
	s.repo.files[own].CreatedBy, s.repo.files[staff].CreatedBy, s.repo.files[staff].ClientID = new(supplier), new(moderator), new(shipClient)
	setCells(t, s.repo, own, "boxes", map[int]string{5: "3"})
	setCells(t, s.repo, own, "pairsPerBox", map[int]string{5: "2"})
	s.send("передача двух", shipImporter, http.MethodPost, handOverPath, withAct(s.repo, operationBody(own, "", bilJoin(bilItem(own, 5, 1), bilItem(staff, 5, 1)))), http.StatusCreated)
	missing := fmt.Sprintf(`{"note":"нет коробки","missing":[{"fileId":%d,"sourceRow":5,"boxes":["%d-003-001"]}]}`, own, storedRows(t, s.repo, own)[5].BoxNo)
	s.post("строка не приехала", shipClient, clientShipmentPath(1, "accept"), missing, http.StatusOK,
		decided("client_bill_accepted", "Клиент принял накладную № %d с недостачей", "Клиент · нет коробки", 1), delivered(moderator, staff, accepted, " · Клиент"))

	s, own, _ = bilCirculated(t)
	s.repo.files[own].CreatedBy = new(supplier)
	redirect := strings.TrimSuffix(operationBody(own, "", bilJoin(bilItem(own, 5, 1))), "}") +
		`,"details":{"sellerBin":"123456789012","operationType":"Реализация","paperNumber":"","paperDate":"","buyers":[{"clientId":9,"orderClientId":1,"bin":"987654321001"}]}}`
	s.send("другому покупателю", shipImporter, http.MethodPost, handOverPath, redirect, http.StatusCreated)
	s.post("принял другой", shipStranger, clientShipmentPath(1, "accept"), "", http.StatusOK,
		decided("client_bill_accepted", "Клиент принял накладную № %d", "Другой клиент", 1), delivered(supplier, own, "Покупатель принял коды", ""))

	s, own, staff = bilCirculated(t) // own создал клиент 1, staff — импортёр
	s.send("передача своим", shipImporter, http.MethodPost, handOverPath, withAct(s.repo, operationBody(own, "", bilJoin(bilItem(own, 5, 1), bilItem(staff, 5, 1)))), http.StatusCreated)
	s.post("клиент — автор", shipClient, clientShipmentPath(1, "accept"), "", http.StatusOK, decided("client_bill_accepted", "Клиент принял накладную № %d", "Клиент", 1))
	ownImporter := decided("client_bill_accepted", "Клиент принял накладную № %d", "Другой клиент", 2)
	ownImporter.file = staff
	s.post("импортёр — автор", shipStranger, clientShipmentPath(2, "accept"), "", http.StatusOK, ownImporter)

	s, _, staff = bilCirculated(t)
	s.repo.files[staff].CreatedBy = new(moderator)
	s.user(shipStranger, bilNoLogin)
	s.post("клиент без входа", shipImporter, handOverPath, withAct(s.repo, operationBody(staff, "", bilJoin(bilItem(staff, 5, 1)))), http.StatusCreated,
		delivered(moderator, staff, "Коды переданы клиенту", " · Другой клиент"))
}

// Логист отправил коды двух заказов импортёру 3, а ведёт их импортёр 2 — ему по каждому заказу, сколько его кодов ушло; самому
// себе, по свободному заказу и по заказу, которого он ещё не видел, — ничего.
func TestBilNoticesOtherImporter(t *testing.T) {
	s, own, staff := bilTwoOrders(t)
	s.send("клиент отправил", shipClient, http.MethodPost, bilShipments, shipBody(shipCargo, own, bilJoin(bilItem(own, 5, 4), bilItem(own, 6, 4), bilItem(staff, 5, 4))), http.StatusCreated)
	s.send("логист принял", shipCargo, http.MethodPost, shipmentPath(1, "accept"), "", http.StatusOK)
	bill, items := int64(0), bilJoin(bilItem(own, 5, 1), bilItem(own, 6, 1), bilItem(staff, 5, 1))
	other := func(file int64, count int) notice {
		return notice{shipImporter, "importer_bill_other", "Логистика отправила коды заказа другому импортёру",
			fmt.Sprintf("%s · petr@test · кодов: %d", s.repo.files[file].Name, count), file, 0}
	}
	send := func(name string, to int64, want ...notice) {
		t.Helper()
		bill++
		s.post(name, shipCargo, "/api/marking/importer-shipments", importerBody(to, own, items), http.StatusCreated,
			append(want, notice{to, "importer_bill", fmt.Sprintf("Логистика отправила накладную № %d", bill), "Карго Восток · кодов: 3", 0, bill})...)
	}
	send("другому", shipImporter2, other(own, 2), other(staff, 1))
	send("ему же", shipImporter)
	s.repo.files[own].SentCount = 0
	send("заказ ему ещё не виден", shipImporter2, other(staff, 1))
	s.repo.files[own].AssigneeID, s.repo.files[own].SentCount = nil, 3
	send("заказ свободен", shipImporter2, other(staff, 1))
}

// Приёмка всей накладной с недостачей — задание логиста прочитано. Отмена приёмки: сколько строк; среди них принятая с недостачей —
// недостающие коды в накладную не вернулись.
func TestBilNoticesUndoMissing(t *testing.T) {
	repo, id, box := boxOrder(t)
	s := bilSetup(t, repo)
	bill := ship(t, repo, id, bilJoin(bilItem(id, 5, 6), bilItem(id, 6, 4)))
	s.notices.items, s.notices.seen = []repository.MarkingNotification{{UserID: shipCargo, Kind: "cargo_bill_sent", BillID: &bill}}, 1
	s.post("недостача", shipCargo, shipmentPath(bill, "accept"),
		fmt.Sprintf(`{"note":"нет коробки","rows":[{"fileId":%d,"sourceRow":5,"missingBoxes":[%q]},{"fileId":%d,"sourceRow":6}]}`, id, box(5, 2), id), http.StatusOK,
		notice{shipClient, "cargo_bill_accepted", "Логистика приняла коды по накладной № 1 — с недостачей", "нет коробки", id, bill})
	s.tasks("недостача")
	s.post("отмена строки без недостачи", shipCargo, shipmentPath(bill, "undo"), bilList("rows", bilRow(id, 6)), http.StatusOK, bilUndone(shipClient, id, bill))
	undone := bilUndone(shipClient, id, bill)
	undone.detail += " · недостающие коды остались у вас"
	s.post("отмена строки с недостачей", shipCargo, shipmentPath(bill, "undo"), bilList("rows", bilRow(id, 5)), http.StatusOK, undone)
}

// Клиента заказа сменил не автор — автору; первый клиент, тот же клиент и сам автор — никому.
func TestMarkingOrderNoticesClient(t *testing.T) {
	repo, o := assigneeSetup(t)
	notices := ordNotices(repo)
	admin, author := notices.on(as(repo, 5, repository.RoleAdmin)), notices.on(as(repo, 4, repository.RoleModerator))
	step := func(name string, server *Server, client int64, want ...notice) ordStep {
		return ordStep{name, server, http.MethodPut, "/client", fmt.Sprintf(`{"clientId":%d}`, client), 0, want}
	}
	ordRun(t, "заказ модератора", notices, o.moder, []ordStep{
		step("первый клиент", admin, orderClient),
		step("тот же", admin, orderClient),
		step("администратор сменил", admin, 1, notice{4, "order_client", "Клиента заказа сменили", "заказ.xlsx · новый клиент: Клиент", o.moder, 0}),
		step("сам автор", author, orderClient),
	})
}

// В законченном свободном заказе появились строки без решения — он снова ждёт импортёра: узнают все импортёры, один раз. Заказ
// закреплён, не отправлен, строк не прибавилось — никому.
func TestMarkingNoticesFreeAgain(t *testing.T) {
	const post, put = http.MethodPost, http.MethodPut
	// withRow — таблица с новой строкой 8, как её присылает страница.
	withRow := func(server *Server, id int64) string {
		var table map[string]any
		if err := json.Unmarshal([]byte(tableBody(t, server, id, nil)), &table); err != nil {
			t.Fatal(err)
		}
		rows := table["rows"].([]any)
		added := map[string]any{"sourceRow": 8, "cells": rows[2].(map[string]any)["cells"]}
		table["rows"], table["changed"] = append(rows, added), []int{8}
		body, err := json.Marshal(table)
		if err != nil {
			t.Fatal(err)
		}
		return string(body)
	}
	asked := func(id int64) []notice {
		return bilEach([]int64{5, 6}, func(user int64) notice {
			return notice{user, "rows_asked", "Просят добавить строки: 2", "заказ.xlsx · Клиент", id, 0}
		})
	}
	for _, tc := range []struct {
		name  string
		steps func(admin, client *Server, id int64, free []notice) []ordStep
	}{
		{"добавил строку", func(admin, _ *Server, _ int64, free []notice) []ordStep {
			return []ordStep{{"первая", admin, post, "/rows", "", http.StatusOK, free}, {"вторая", admin, post, "/rows", "", http.StatusOK, nil}}
		}},
		{"разрешили строки", func(admin, client *Server, id int64, free []notice) []ordStep {
			return []ordStep{
				{"просьба", client, post, "/rows-request", `{"count":2}`, http.StatusOK, asked(id)},
				{"отказ", admin, post, "/rows-decision", `{"allow":false,"note":"нет"}`, http.StatusOK, []notice{{1, "rows_decided", "В добавлении строк отказано", "заказ.xlsx · нет", id, 0}}},
				{"снова просьба", client, post, "/rows-request", `{"count":2}`, http.StatusOK, asked(id)},
				{"разрешение", admin, post, "/rows-decision", `{"allow":true}`, http.StatusOK,
					append([]notice{{1, "rows_decided", "Вам разрешили добавить строки", "заказ.xlsx", id, 0}}, free...)},
			}
		}},
		{"сохранили таблицу", func(admin, _ *Server, id int64, free []notice) []ordStep {
			return []ordStep{{"та же", admin, put, "", tableBody(t, admin, id, nil), http.StatusOK, nil}, {"новая строка", admin, put, "", withRow(admin, id), http.StatusOK, free}}
		}},
	} {
		for _, state := range []struct {
			name     string
			assignee *int64
			sent     int
			free     bool
		}{{"свободен", nil, 3, true}, {"закреплён", new(int64(2)), 3, false}, {"не отправлен", nil, 0, false}} {
			if !state.free && tc.name == "разрешили строки" {
				continue // просьба закреплённого и неотправленного идёт другим получателям
			}
			repo, id := markedOrder(t)
			ordOwners[0].set(repo, id)
			repo.files[id].AssigneeID, repo.files[id].SentCount = state.assignee, state.sent
			notices := ordNotices(repo)
			admin, client := notices.on(as(repo, 5, repository.RoleAdmin)), notices.on(as(repo, 1, repository.RoleClient))
			var free []notice
			if state.free {
				free = bilEach([]int64{2, 3, orderImporter}, func(user int64) notice {
					return notice{user, "order_free", "Свободный заказ на модерации", "заказ.xlsx · Клиент", id, 0}
				})
			}
			ordRun(t, tc.name+", "+state.name, notices, id, tc.steps(admin, client, id, free))
		}
	}
}

// Заказ удалён: закреплённому импортёру, который его видел, и, если удалил администратор, — автору; ссылки нет. Удалить нельзя,
// импортёр заказа ещё не видел, удалил он сам — без уведомления ему.
func TestMarkingOrderNoticesDeleted(t *testing.T) {
	const byOwner, byAdmin, file = "Заказ удалён владельцем", "Заказ удалён администратором", "заказ.xlsx"
	deleted := func(user int64, title, detail string) notice {
		return notice{user, "order_deleted", title, detail, 0, 0}
	}
	for _, tc := range []struct {
		name  string
		actor int64
		setup func(*repository.MarkingFile)
		code  int
		want  []notice
	}{
		{"автор, возвращённый", 1, func(f *repository.MarkingFile) { f.SentCount, f.ReturnedAt = 0, new(time.Now()) }, 0, []notice{deleted(2, byOwner, file+" · Клиент")}},
		{"автор, на модерации", 1, func(*repository.MarkingFile) {}, http.StatusConflict, nil},
		{"автор, импортёр не видел", 1, func(f *repository.MarkingFile) { f.SentCount = 0 }, 0, nil},
		{"администратор", 5, func(*repository.MarkingFile) {}, 0, []notice{deleted(2, byAdmin, file+" · Клиент"), deleted(1, byAdmin, file)}},
		{"администратор, импортёр не видел", 5, func(f *repository.MarkingFile) { f.SentCount = 0 }, 0, []notice{deleted(1, byAdmin, file)}},
		{"администратор, свободный", 5, func(f *repository.MarkingFile) { f.AssigneeID = nil }, 0, []notice{deleted(1, byAdmin, file)}},
		{"администратор, заказ модератора", 5, func(f *repository.MarkingFile) { f.CreatedBy, f.ClientID = new(int64(4)), new(orderClient) }, 0,
			[]notice{deleted(2, byAdmin, file+" · Клиент заказа"), deleted(4, byAdmin, file+" · Клиент заказа")}},
		{"администратор, свой", 5, func(f *repository.MarkingFile) { f.CreatedBy = new(int64(5)) }, 0, []notice{deleted(2, byOwner, file+" · Клиент")}},
		{"импортёр, свой", 2, func(f *repository.MarkingFile) { f.CreatedBy, f.AssigneeID, f.SentCount = new(int64(2)), nil, 0 }, 0, nil},
	} {
		repo, o := assigneeSetup(t)
		repo.files[o.mine].ClientID = new(int64(1))
		tc.setup(repo.files[o.mine])
		notices := ordNotices(repo)
		ordRun(t, tc.name, notices, o.mine, []ordStep{{"удаление", notices.on(as(repo, tc.actor, repo.users[tc.actor].Role)), http.MethodDelete, "", "", tc.code, tc.want}})
	}
}
