package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
)

// Уведомления по накладным: логисту, отправителю, клиенту. Запись — как в базе, только действующим сотрудникам роли события
// (noticeMemory.users = repo.users); expect сверяет всё записанное, поэтому «кому не положено» проверяется в каждом шаге.

const bilShipments = "/api/marking/shipments"

// bilScene — сценарий: действия через сервер сотрудника, после каждого — ровно ожидаемые уведомления.
type bilScene struct {
	t       *testing.T
	repo    *markingRepository
	notices *noticeMemory
}

func bilSetup(t *testing.T, repo *markingRepository) bilScene {
	repo.users[5] = repository.User{ID: 5, Name: "Администратор", Role: repository.RoleAdmin}
	return bilScene{t, repo, &noticeMemory{users: repo.users, sender: func(id, userID int64) { repo.shipments[id-1].SentBy = &userID }}}
}

// as — сотрудник id со своей ролью из repo.users.
func (s bilScene) as(id int64) *Server { return s.notices.on(as(s.repo, id, s.repo.users[id].Role)) }

// post — сотрудник user отправляет body: ответ code и ровно уведомления want.
func (s bilScene) post(name string, user int64, path, body string, code int, want ...notice) {
	s.t.Helper()
	if response := markingSend(s.as(user), http.MethodPost, path, body); response.Code != code {
		s.t.Fatalf("%s: %d %s, ждали %d", name, response.Code, response.Body.String(), code)
	}
	s.notices.expect(s.t, name, want...)
}

// bill — все уведомления сотрудника user о накладной bill, старые сверху: объединённое меняет прежнее, а post видит только
// добавленные.
func (s bilScene) bill(name string, user, bill int64, want ...notice) {
	s.t.Helper()
	var got []notice
	for _, item := range s.notices.items {
		if one := noticeOf(item); one.user == user && one.bill == bill {
			got = append(got, one)
		}
	}
	if !slices.Equal(got, want) {
		s.t.Errorf("%s: у сотрудника %d по накладной %d\n%+v, ждали\n%+v", name, user, bill, got, want)
	}
}

// user — поменять сотрудника id: отключить, сменить роль или email.
func (s bilScene) user(id int64, change func(*repository.User)) {
	user := s.repo.users[id]
	change(&user)
	s.repo.users[id] = user
}

func bilDisable(user *repository.User) { user.DisabledAt = new(time.Now()) }
func bilNoLogin(user *repository.User) { user.Email = "x@clients.invalid" }
func bilInvoicer(user *repository.User) {
	user.Role = repository.RoleInvoicer
}

// bilItem — позиция {fileId, sourceRow, count}; bilRow — строка без количества.
func bilItem(file int64, row, count int) string {
	return fmt.Sprintf(`{"fileId":%d,"sourceRow":%d,"count":%d}`, file, row, count)
}
func bilRow(file int64, row int) string {
	return fmt.Sprintf(`{"fileId":%d,"sourceRow":%d}`, file, row)
}

// bilList — тело {key: [items]}.
func bilList(key string, items ...string) string {
	return fmt.Sprintf(`{%q:[%s]}`, key, strings.Join(items, ","))
}

// bilJoin — список позиций для shipBody, importerBody и operationBody.
func bilJoin(items ...string) string { return "[" + strings.Join(items, ",") + "]" }

// bilTwoOrders — два заказа, коды обоих у клиента 1 нанесены: own он создал сам, staff создал для него импортёр 2.
func bilTwoOrders(t *testing.T) (s bilScene, own, staff int64) {
	t.Helper()
	repo, staff := staffOrder(t)
	importer := as(repo, shipImporter, repository.RoleImporter)
	decodeMarks(t, resolveLast(importer, staff))
	decodeMarks(t, setRowsApplied(importer, staff, "[5,6]", true))
	own = repo.codes[0].FileID
	if own == staff {
		t.Fatal("заказ клиента не найден")
	}
	repo.files[own].ClientID = new(shipClient)
	return bilSetup(t, repo), own, staff
}

// Накладная логистике: отправка, досылка, отзыв строк и всей накладной — её логисту, во второй строке — только отправитель;
// отказы, повтор по ключу (и одновременный) — никому.
func TestBilNoticesCargo(t *testing.T) {
	repo, id := shipmentOrder(t)
	s := bilSetup(t, repo)
	to := func(user int64, kind, title string, bill int64) notice {
		return notice{user, kind, title, "Клиент", 0, bill}
	}
	five, six := bilJoin(bilItem(id, 5, 2)), bilJoin(bilItem(id, 6, 1))

	s.post("не логист", shipClient, bilShipments, shipBody(shipImporter, id, five), http.StatusBadRequest)
	s.post("логист отключён", shipClient, bilShipments, shipBody(shipDisabled, id, five), http.StatusBadRequest)
	s.post("нет столько", shipClient, bilShipments, shipBody(shipCargo, id, bilJoin(bilItem(id, 5, 7))), http.StatusConflict)
	s.post("не нанесены", shipClient, bilShipments, shipBody(shipCargo, id, bilJoin(bilItem(id, 7, 1))), http.StatusBadRequest)
	s.post("чужой заказ", shipStranger, bilShipments, shipBody(shipCargo, id, five), http.StatusNotFound)
	s.post("ведущий импортёр", shipImporter, bilShipments, shipBody(shipCargo, id, five), http.StatusForbidden)
	s.post("логист сам", shipCargo, bilShipments, shipBody(shipCargo, id, five), http.StatusForbidden)

	keyed := keyBody(shipCargo, id, `"k1"`, five)
	s.post("отправка", shipClient, bilShipments, keyed, http.StatusCreated, to(shipCargo, "cargo_bill_sent", "Вам отправили накладную № 1", 1))
	s.post("повтор по ключу", shipClient, bilShipments, keyed, http.StatusOK)
	s.post("ключ, другое содержимое", shipClient, bilShipments, keyBody(shipCargo, id, `"k1"`, six), http.StatusConflict)
	s.post("другому логисту", shipClient, bilShipments, shipBody(shipCargo2, id, six), http.StatusCreated,
		to(shipCargo2, "cargo_bill_sent", "Вам отправили накладную № 2", 2))
	keyed = keyBody(shipCargo, id, `"k2"`, six)
	repo.beforeShipment = func() {
		if response := markingSend(s.as(shipClient), http.MethodPost, bilShipments, keyed); response.Code != http.StatusCreated {
			t.Fatalf("первый из одновременных: %d %s", response.Code, response.Body.String())
		}
	}
	s.post("два одновременных с одним ключом", shipClient, bilShipments, keyed, http.StatusOK,
		to(shipCargo, "cargo_bill_sent", "Вам отправили накладную № 3", 3))

	items := shipmentPath(1, "items")
	s.post("досылка, нет столько", shipClient, items, bilList("items", bilItem(id, 5, 5)), http.StatusConflict)
	s.post("досылка, чужая", shipStranger, items, bilList("items", bilItem(id, 6, 1)), http.StatusNotFound)
	s.post("досылка, пусто", shipClient, items, `{"items":[]}`, http.StatusBadRequest)
	s.post("досылка", shipClient, items, bilList("items", bilItem(id, 5, 1), bilItem(id, 6, 1)), http.StatusOK,
		to(shipCargo, "cargo_bill_added", "В накладную № 1 дослали строки", 1))

	recall := shipmentPath(1, "recall")
	s.post("отзыв, пусто", shipClient, recall, `{"rows":[]}`, http.StatusBadRequest)
	s.post("отзыв, строки нет", shipClient, recall, bilList("rows", bilRow(id, 5), bilRow(id, 7)), http.StatusBadRequest)
	s.post("отзыв, чужая", shipStranger, recall, bilList("rows", bilRow(id, 5)), http.StatusNotFound)
	s.post("отзыв, накладной нет", shipClient, shipmentPath(99, "recall"), bilList("rows", bilRow(id, 5)), http.StatusNotFound)
	s.post("отзыв строки", shipClient, recall, bilList("rows", bilRow(id, 5)), http.StatusOK,
		to(shipCargo, "cargo_bill_recalled", "Из накладной № 1 отозвали строки", 1))
	s.post("отзыв последней строки", shipClient, recall, bilList("rows", bilRow(id, 6)), http.StatusNoContent,
		to(shipCargo, "cargo_bill_recalled", "Накладную № 1 отозвали", 0))
	s.post("отзыв ещё раз", shipClient, recall, bilList("rows", bilRow(id, 6)), http.StatusNotFound)

	repo.shipments[1].Status = repository.MarkingShipmentAccepted
	s.post("досылка в решённую", shipClient, shipmentPath(2, "items"), bilList("items", bilItem(id, 5, 1)), http.StatusConflict)
	s.post("отзыв из решённой", shipClient, shipmentPath(2, "recall"), bilList("rows", bilRow(id, 6)), http.StatusConflict)
}

// Логист накладной отключён или сменил роль — досылка и отзыв проходят, а уведомления ему нет.
func TestBilNoticesCargoGone(t *testing.T) {
	for name, gone := range map[string]func(*repository.User){"отключён": bilDisable, "сменил роль": bilInvoicer} {
		repo, id := shipmentOrder(t)
		s := bilSetup(t, repo)
		bill := ship(t, repo, id, bilJoin(bilItem(id, 5, 2)))
		s.user(shipCargo, gone)
		s.post(name+", досылка", shipClient, shipmentPath(bill, "items"), bilList("items", bilItem(id, 6, 1)), http.StatusOK)
		s.post(name+", отзыв строки", shipClient, shipmentPath(bill, "recall"), bilList("rows", bilRow(id, 5)), http.StatusOK)
		s.post(name+", отзыв всей", shipClient, shipmentPath(bill, "recall"), bilList("rows", bilRow(id, 6)), http.StatusNoContent)
	}
}

// Накладную за клиента без входа ведёт сотрудник (автор или администратор): логисту — то же и от имени клиента, самому
// сотруднику и автору — ничего.
func TestBilNoticesCargoFromStaff(t *testing.T) {
	repo, id, bill := actOrder(t, false, false)
	s := bilSetup(t, repo)
	to := func(kind, title string, bill int64) notice {
		return notice{shipCargo, kind, title, "Клиент", 0, bill}
	}
	s.post("чужой модератор", 12, shipmentPath(bill, "items"), bilList("items", bilItem(id, 6, 1)), http.StatusNotFound)
	s.post("досылка, автор", 4, shipmentPath(bill, "items"), bilList("items", bilItem(id, 6, 1)), http.StatusOK,
		to("cargo_bill_added", "В накладную № 1 дослали строки", 1))
	s.post("отправка, администратор", 5, bilShipments, shipBody(shipCargo, id, bilJoin(bilItem(id, 6, 1))), http.StatusCreated,
		to("cargo_bill_sent", "Вам отправили накладную № 2", 2))
	s.post("отзыв строки, администратор", 5, shipmentPath(bill, "recall"), bilList("rows", bilRow(id, 6)), http.StatusOK,
		to("cargo_bill_recalled", "Из накладной № 1 отозвали строки", 1))
	s.post("отзыв всей, автор", 4, shipmentPath(bill, "recall"), bilList("rows", bilRow(id, 5)), http.StatusNoContent,
		to("cargo_bill_recalled", "Накладную № 1 отозвали", 0))
}

// Без логистики (импортёр — себе): отправка, повтор по ключу и отмена приёмки — никому, и клиенту заказа тоже; логистике тот же
// импортёр — логисту.
func TestBilNoticesDirect(t *testing.T) {
	s, _, staff := bilTwoOrders(t)
	direct := strings.TrimSuffix(bilList("items", bilItem(staff, 5, 2)), "}") + `,"direct":true,"requestKey":"d1"}`
	s.post("клиент", shipClient, bilShipments, direct, http.StatusForbidden)
	s.post("без логистики", shipImporter, bilShipments, direct, http.StatusCreated)
	s.post("повтор", shipImporter, bilShipments, direct, http.StatusOK)
	s.post("принять", shipImporter, importerShipmentPath(1, "accept"), "", http.StatusConflict)
	s.post("отмена", shipImporter, importerShipmentPath(1, "undo"), "", http.StatusNoContent)
	s.post("логистике", shipImporter, bilShipments, shipBody(shipCargo, staff, bilJoin(bilItem(staff, 5, 2))), http.StatusCreated,
		notice{shipCargo, "cargo_bill_sent", "Вам отправили накладную № 2", "Клиент", 0, 2})
}

// Решения логиста — кому: отправителю накладной всегда; автору-сотруднику — только если клиент заказа сам не входит или автор —
// импортёр. Отключённому и сменившему роль — нет. Ведущему заказ импортёру (2), если автор не он, и другим — никогда.
func TestBilNoticesSender(t *testing.T) {
	for _, tc := range []struct {
		name   string
		author int64
		change map[int64]func(*repository.User) // после отправки накладной
		want   []int64
	}{
		{"заказ клиента", shipClient, nil, []int64{shipClient}},
		{"заказ поставщика", shipClient, map[int64]func(*repository.User){shipClient: func(u *repository.User) { u.Role = repository.RoleSupplier }}, []int64{shipClient}},
		{"модератор, клиент входит", 4, nil, []int64{shipClient}},
		{"администратор, клиент входит", 5, nil, []int64{shipClient}},
		{"импортёр, клиент входит", shipImporter, nil, []int64{shipClient, shipImporter}},
		{"модератор, клиент без входа", 4, map[int64]func(*repository.User){shipClient: bilNoLogin}, []int64{shipClient, 4}},
		{"администратор, клиент без входа", 5, map[int64]func(*repository.User){shipClient: bilNoLogin}, []int64{shipClient, 5}},
		{"импортёр, клиент без входа", shipImporter, map[int64]func(*repository.User){shipClient: bilNoLogin}, []int64{shipClient, shipImporter}},
		{"модератор, клиент отключён", 4, map[int64]func(*repository.User){shipClient: bilDisable}, []int64{4}},
		// Роль автора в заказе не хранится: автор, который больше не ведёт заказы, решений по прежним не получает.
		{"автор стал логистом, клиент без входа", 4, map[int64]func(*repository.User){shipClient: bilNoLogin, 4: func(u *repository.User) { u.Role = repository.RoleCargo }}, []int64{shipClient}},
		{"автор стал инвойсером, клиент без входа", 4, map[int64]func(*repository.User){shipClient: bilNoLogin, 4: bilInvoicer}, []int64{shipClient}},
		{"импортёр отключён", shipImporter, map[int64]func(*repository.User){shipImporter: bilDisable}, []int64{shipClient}},
		{"заказ клиента, он отключён", shipClient, map[int64]func(*repository.User){shipClient: bilDisable}, nil},
		{"заказ клиента, он сменил роль", shipClient, map[int64]func(*repository.User){shipClient: bilInvoicer}, nil},
	} {
		repo, id := shipmentOrder(t)
		s := bilSetup(t, repo)
		bill := ship(t, repo, id, bilJoin(bilItem(id, 5, 2), bilItem(id, 6, 1)))
		repo.files[id].CreatedBy, repo.files[id].ClientID = new(tc.author), new(shipClient)
		for user, change := range tc.change {
			s.user(user, change)
		}
		want := func(kind, title, detail string) (out []notice) {
			for _, user := range tc.want {
				out = append(out, notice{user, kind, title, detail, id, bill})
			}
			return out
		}
		rows := bilList("rows", bilRow(id, 5), bilRow(id, 6))
		s.post(tc.name+", принял всё", shipCargo, shipmentPath(bill, "accept"), "", http.StatusOK,
			want("cargo_bill_accepted", "Логистика приняла коды по накладной № 1", "")...)
		s.post(tc.name+", отменил", shipCargo, shipmentPath(bill, "undo"), rows, http.StatusOK,
			want("cargo_bill_undone", "Логистика отменила приёмку по накладной № 1", "Карго Восток · строк: 2")...)
		s.post(tc.name+", отклонил строку", shipCargo, shipmentPath(bill, "reject"), `{"note":" брак ",`+bilList("rows", bilRow(id, 5))[1:], http.StatusOK,
			want("cargo_bill_rejected", "Логистика отклонила коды по накладной № 1", "брак")...)
		s.post(tc.name+", принял строку", shipCargo, shipmentPath(bill, "accept"), bilList("rows", bilRow(id, 6)), http.StatusOK,
			want("cargo_bill_accepted", "Логистика приняла коды по накладной № 1", "")...)
	}
}

// Приёмка логистом с недостачей — отправителю с пометкой и причиной, а отказ остальных строк сразу после неё — в том же
// уведомлении, с обеими причинами; отказы (не его накладная, не та роль, нет причины, уже
// решено, коды уже у импортёра) — никому.
func TestBilNoticesSenderMissingAndRefused(t *testing.T) {
	repo, id, box := boxOrder(t)
	s := bilSetup(t, repo)
	bill := ship(t, repo, id, bilJoin(bilItem(id, 5, 4), bilItem(id, 6, 2)))
	accept, reject, undo := shipmentPath(bill, "accept"), shipmentPath(bill, "reject"), shipmentPath(bill, "undo")
	five := bilList("rows", bilRow(id, 5))
	missing := func(note string, count int) string {
		return fmt.Sprintf(`{"note":%q,"rows":[{"fileId":%d,"sourceRow":5,"count":%d,"missingBoxes":[%q]}]}`, note, id, count, box(5, 2))
	}

	s.post("чужая, принять", shipCargo2, accept, "", http.StatusNotFound)
	s.post("чужая, недостача", shipCargo2, accept, missing("нет", 4), http.StatusNotFound)
	s.post("чужая, отклонить", shipCargo2, reject, `{"note":"нет"}`, http.StatusNotFound)
	s.post("клиент принимает", shipClient, accept, "", http.StatusForbidden)
	s.post("без причины", shipCargo, reject, `{"note":" "}`, http.StatusBadRequest)
	s.post("недостача без причины", shipCargo, accept, missing(" ", 4), http.StatusBadRequest)
	s.post("другое количество", shipCargo, accept, missing("нет", 3), http.StatusConflict)
	s.post("отмена непринятой", shipCargo, undo, five, http.StatusConflict)
	s.post("накладной нет", shipCargo, shipmentPath(99, "accept"), "", http.StatusNotFound)

	s.post("недостача", shipCargo, accept, missing("нет коробки", 4), http.StatusOK,
		notice{shipClient, "cargo_bill_accepted", "Логистика приняла коды по накладной № 1 — с недостачей", "нет коробки", id, bill})
	s.post("строка уже решена", shipCargo, accept, five, http.StatusConflict)
	s.post("чужая, отменить", shipCargo2, undo, five, http.StatusNotFound)
	s.post("остальное", shipCargo, reject, `{"note":"мокрые"}`, http.StatusOK) // второй шаг того же окна — меняет прежнее
	// Недостача в принятой строке остаётся в объединённом заголовке: прежнее «— с недостачей» он заменил.
	mixed := bilMixed(shipClient, id, bill, "Недостача: нет коробки · отказ: мокрые")
	mixed.title = "Логистика приняла часть кодов по накладной № 1 с недостачей, часть отклонила"
	s.bill("остальное", shipClient, bill, mixed)
	s.post("накладная решена", shipCargo, accept, "", http.StatusConflict)
	s.post("отклонить решённую", shipCargo, reject, `{"note":"поздно"}`, http.StatusConflict)
	shipToImporter(t, repo, id, shipImporter, bilJoin(bilItem(id, 5, 1)))
	s.post("отмена, коды у импортёра", shipCargo, undo, five, http.StatusConflict)
}

// bilMixed, bilAccepted, bilRejected, bilUndone — уведомления отправителю user о решениях логиста по накладной bill заказа file.
func bilMixed(user, file, bill int64, note string) notice {
	return notice{user, "cargo_bill_rejected", fmt.Sprintf("Логистика приняла часть кодов по накладной № %d, часть отклонила", bill), note, file, bill}
}
func bilAccepted(user, file, bill int64) notice {
	return notice{user, "cargo_bill_accepted", fmt.Sprintf("Логистика приняла коды по накладной № %d", bill), "", file, bill}
}
func bilRejected(user, file, bill int64, note string) notice {
	return notice{user, "cargo_bill_rejected", fmt.Sprintf("Логистика отклонила коды по накладной № %d", bill), note, file, bill}
}
func bilUndone(user, file, bill int64) notice { // одна строка
	return notice{user, "cargo_bill_undone", fmt.Sprintf("Логистика отменила приёмку по накладной № %d", bill), "Карго Восток · строк: 1", file, bill}
}

// bilEach — уведомление make каждому из users.
func bilEach(users []int64, make func(user int64) notice) (out []notice) {
	for _, user := range users {
		out = append(out, make(user))
	}
	return out
}

// Логист часть строк принял, остальные отклонил (сайт шлёт два запроса подряд) — каждому получателю одно уведомление: свежее
// непрочитанное «принято» становится общим. Прочитано, старше двух минут или приёмку отменили — отказ отдельно; для каждого
// получателя — по его уведомлению.
func TestBilNoticesMixed(t *testing.T) {
	both := []int64{shipClient, 4} // клиент без входа и автор заказа — модератор
	read := func(users ...int64) func(bilScene) {
		return func(s bilScene) {
			for _, user := range users {
				s.notices.ReadMarkingNotifications(context.Background(), user, nil)
			}
		}
	}
	age := func(by time.Duration) func(bilScene) {
		return func(s bilScene) {
			for i := range s.notices.items {
				s.notices.items[i].CreatedAt = s.notices.items[i].CreatedAt.Add(-by)
			}
		}
	}
	for _, tc := range []struct {
		name    string
		between func(bilScene) // между приёмкой и отказом
		undo    bool           // приёмку отменили
		joined  []int64        // у кого отказ — в том же уведомлении
	}{
		{name: "сразу", joined: both},
		{name: "почти две минуты", between: age(110 * time.Second), joined: both},
		{name: "старше двух минут", between: age(121 * time.Second)},
		{name: "прочитали", between: read(both...)},
		{name: "прочитал только клиент", between: read(shipClient), joined: []int64{4}},
		{name: "приёмку отменили", undo: true},
	} {
		repo, id := shipmentOrder(t)
		s := bilSetup(t, repo)
		bill := ship(t, repo, id, bilJoin(bilItem(id, 5, 2), bilItem(id, 6, 1)))
		repo.files[id].CreatedBy, repo.files[id].ClientID = new(int64(4)), new(shipClient)
		s.user(shipClient, bilNoLogin)
		five := bilList("rows", bilRow(id, 5))
		s.post(tc.name+", принял", shipCargo, shipmentPath(bill, "accept"), five, http.StatusOK,
			bilEach(both, func(user int64) notice { return bilAccepted(user, id, bill) })...)
		if tc.between != nil {
			tc.between(s)
		}
		if tc.undo {
			s.post(tc.name, shipCargo, shipmentPath(bill, "undo"), five, http.StatusOK,
				bilEach(both, func(user int64) notice { return bilUndone(user, id, bill) })...)
		}
		separate := slices.DeleteFunc(slices.Clone(both), func(user int64) bool { return slices.Contains(tc.joined, user) })
		s.post(tc.name+", отклонил", shipCargo, shipmentPath(bill, "reject"), `{"note":"брак",`+bilList("rows", bilRow(id, 6))[1:], http.StatusOK,
			bilEach(separate, func(user int64) notice { return bilRejected(user, id, bill, "брак") })...)
		for _, user := range both {
			want := []notice{bilAccepted(user, id, bill), bilRejected(user, id, bill, "брак")}
			switch {
			case slices.Contains(tc.joined, user):
				want = []notice{bilMixed(user, id, bill, "брак")}
			case tc.undo:
				want = slices.Insert(want, 1, bilUndone(user, id, bill))
			}
			s.bill(tc.name, user, bill, want...)
		}
	}
}

// Отказ по другой накладной и отказ без приёмки — отдельно; после объединённого следующий отказ — снова отдельно. Автору другого
// заказа той же накладной, которому о приёмке не писали, — обычный отказ.
func TestBilNoticesMixedOther(t *testing.T) {
	repo, id := shipmentOrder(t)
	s := bilSetup(t, repo)
	first, second := ship(t, repo, id, bilJoin(bilItem(id, 5, 1))), ship(t, repo, id, bilJoin(bilItem(id, 6, 1)))
	s.post("принял первую", shipCargo, shipmentPath(first, "accept"), "", http.StatusOK, bilAccepted(shipClient, id, first))
	s.post("отклонил вторую, без приёмки", shipCargo, shipmentPath(second, "reject"), `{"note":"брак"}`, http.StatusOK, bilRejected(shipClient, id, second, "брак"))
	s.bill("первая не тронута", shipClient, first, bilAccepted(shipClient, id, first))

	s, own, staff := bilTwoOrders(t)
	bill := ship(t, s.repo, own, bilJoin(bilItem(own, 5, 1), bilItem(own, 6, 1), bilItem(staff, 5, 1), bilItem(staff, 6, 1)))
	reject := func(name string, file int64, row int, want ...notice) {
		t.Helper()
		s.post(name, shipCargo, shipmentPath(bill, "reject"), `{"note":"брак",`+bilList("rows", bilRow(file, row))[1:], http.StatusOK, want...)
	}
	s.post("принял строку заказа клиента", shipCargo, shipmentPath(bill, "accept"), bilList("rows", bilRow(own, 5)), http.StatusOK, bilAccepted(shipClient, own, bill))
	reject("строка заказа импортёра", staff, 5, bilRejected(shipImporter, staff, bill, "брак"))
	s.bill("клиенту — одно", shipClient, bill, bilMixed(shipClient, own, bill, "брак"))
	reject("ещё отказ", own, 6, bilRejected(shipClient, own, bill, "брак"))
}

// Накладную за клиента без входа отправил администратор — решения логиста узнаёт и он, пока он администратор; отправил сам
// автор — без дубля; сам клиент — отправитель не записан, получатели прежние.
func TestBilNoticesSentBy(t *testing.T) {
	type changes = map[int64]func(*repository.User)
	login := func(user *repository.User) { user.Email = "client@test.kz" }
	for _, tc := range []struct {
		name           string
		author, sender int64
		sentBy         int64   // записан отправителем; 0 — нет
		change         changes // после отправки
		want           []int64
	}{
		{"администратор", 4, 5, 5, nil, []int64{shipClient, 4, 5}},
		{"администратор, автор — импортёр", shipImporter, 5, 5, nil, []int64{shipClient, shipImporter, 5}},
		{"администратор стал модератором", 4, 5, 5, changes{5: func(u *repository.User) { u.Role = repository.RoleModerator }}, []int64{shipClient, 4}},
		{"администратор отключён", 4, 5, 5, changes{5: bilDisable}, []int64{shipClient, 4}},
		{"автор стал инвойсером", 4, 5, 5, changes{4: bilInvoicer}, []int64{shipClient, 5}},
		{"администратор, клиент стал входить", 4, 5, 5, changes{shipClient: login}, []int64{shipClient, 5}},
		{"сам автор", 4, 4, 4, nil, []int64{shipClient, 4}},
		{"сам автор — администратор", 5, 5, 5, nil, []int64{shipClient, 5}},
		{"сам автор, клиент стал входить", 4, 4, 4, changes{shipClient: login}, []int64{shipClient}},
		{"клиент, заказ сотрудника", 4, shipClient, 0, nil, []int64{shipClient, 4}},
		{"клиент, свой заказ", shipClient, shipClient, 0, nil, []int64{shipClient}},
	} {
		repo, id, _ := actOrder(t, false, false)
		repo.files[id].CreatedBy = new(tc.author)
		s := bilSetup(t, repo)
		send := func(bill int64, items ...string) {
			t.Helper()
			s.post(tc.name+", отправка", tc.sender, bilShipments, shipBody(shipCargo, id, bilJoin(items...)), http.StatusCreated,
				notice{shipCargo, "cargo_bill_sent", fmt.Sprintf("Вам отправили накладную № %d", bill), "Клиент", 0, bill})
			if got := repo.shipments[bill-1].SentBy; tc.sentBy == 0 && got != nil || tc.sentBy != 0 && !sameID(got, &tc.sentBy) {
				t.Errorf("%s: отправитель накладной %d записан неверно: %v", tc.name, bill, got)
			}
		}
		send(2, bilItem(id, 5, 1))
		send(3, bilItem(id, 5, 1), bilItem(id, 6, 1))
		for user, change := range tc.change {
			s.user(user, change)
		}
		each := func(make func(user int64) notice) []notice { return bilEach(tc.want, make) }
		five := bilList("rows", bilRow(id, 5))
		s.post(tc.name+", принял", shipCargo, shipmentPath(2, "accept"), "", http.StatusOK, each(func(user int64) notice { return bilAccepted(user, id, 2) })...)
		s.post(tc.name+", отменил", shipCargo, shipmentPath(2, "undo"), five, http.StatusOK, each(func(user int64) notice { return bilUndone(user, id, 2) })...)
		s.post(tc.name+", отклонил", shipCargo, shipmentPath(2, "reject"), `{"note":"брак"}`, http.StatusOK, each(func(user int64) notice { return bilRejected(user, id, 2, "брак") })...)
		s.post(tc.name+", часть принял", shipCargo, shipmentPath(3, "accept"), five, http.StatusOK, each(func(user int64) notice { return bilAccepted(user, id, 3) })...)
		s.post(tc.name+", часть отклонил", shipCargo, shipmentPath(3, "reject"), `{"note":"брак"}`, http.StatusOK)
		for _, user := range tc.want {
			s.bill(tc.name, user, 3, bilMixed(user, id, 3, "брак"))
		}
	}
}

// В накладной два заказа: ссылка — на заказ первой решённой строки, а не первой в накладной; автору-импортёру — только если
// это его заказ. У накладной импортёру — заказ первой позиции.
func TestBilNoticesTwoOrders(t *testing.T) {
	s, own, staff := bilTwoOrders(t)
	s.post("отправка", shipClient, bilShipments, shipBody(shipCargo, own, bilJoin(bilItem(own, 5, 1), bilItem(staff, 5, 1))), http.StatusCreated,
		notice{shipCargo, "cargo_bill_sent", "Вам отправили накладную № 1", "Клиент", 0, 1})
	accepted := func(user, file int64) notice {
		return notice{user, "cargo_bill_accepted", "Логистика приняла коды по накладной № 1", "", file, 1}
	}
	undone := func(user, file int64) notice {
		return notice{user, "cargo_bill_undone", "Логистика отменила приёмку по накладной № 1", "Карго Восток · строк: 2", file, 1}
	}
	s.post("строка заказа клиента", shipCargo, shipmentPath(1, "accept"), bilList("rows", bilRow(own, 5)), http.StatusOK, accepted(shipClient, own))
	// Первое решение — час назад: часы Windows могут дать двум решениям подряд одно время.
	var items []repository.MarkingShipmentItem
	if err := json.Unmarshal(s.repo.shipments[0].Items, &items); err != nil || items[0].DecidedAt == nil {
		t.Fatalf("решённая строка: %v %+v", err, items)
	}
	*items[0].DecidedAt = items[0].DecidedAt.Add(-time.Hour)
	s.repo.shipments[0].Items, _ = json.Marshal(items)
	s.post("все ждущие — заказ импортёра", shipCargo, shipmentPath(1, "accept"), "", http.StatusOK, accepted(shipClient, staff), accepted(shipImporter, staff))
	s.post("отмена, первый — заказ импортёра", shipCargo, shipmentPath(1, "undo"), bilList("rows", bilRow(staff, 5), bilRow(own, 5)), http.StatusOK,
		undone(shipClient, staff), undone(shipImporter, staff))
	s.post("обе строки, первый — заказ клиента", shipCargo, shipmentPath(1, "accept"), bilList("rows", bilRow(own, 5), bilRow(staff, 5)), http.StatusOK,
		accepted(shipClient, own))

	bill := shipToImporter(t, s.repo, own, shipImporter, bilJoin(bilItem(staff, 5, 1), bilItem(own, 5, 1)))
	s.post("импортёр принял", shipImporter, importerShipmentPath(bill, "accept"), "", http.StatusOK,
		notice{shipCargo, "importer_bill_accepted", "Импортёр принял накладную № 1", "Иван · кодов: 2", staff, bill})
}

// Решение импортёра по накладной логиста — только этому логисту: принял, отменил, отклонил с причиной, принял с недостачей и её причиной;
// отказы — никому; логист отключён, сменил роль или удалён (накладная — у наследника) — никому.
func TestBilNoticesImporterDecision(t *testing.T) {
	repo, id, box := boxOrder(t)
	s := bilSetup(t, repo)
	ship(t, repo, id, bilJoin(bilItem(id, 5, 6), bilItem(id, 6, 4)))
	decodeShipment(t, markingSend(as(repo, shipCargo, repository.RoleCargo), http.MethodPost, shipmentPath(1, "accept"), ""), http.StatusOK)
	to := func(kind, title, detail string, bill int64) notice {
		return notice{shipCargo, kind, title, detail, id, bill}
	}

	first := shipToImporter(t, repo, id, shipImporter, bilJoin(bilItem(id, 5, 2)))
	accept, reject, undo := importerShipmentPath(first, "accept"), importerShipmentPath(first, "reject"), importerShipmentPath(first, "undo")
	s.post("чужая, принять", shipImporter2, accept, "", http.StatusNotFound)
	s.post("чужая, отклонить", shipImporter2, reject, `{"note":"нет"}`, http.StatusNotFound)
	s.post("логист принимает", shipCargo, accept, "", http.StatusForbidden)
	s.post("другое количество", shipImporter, accept, `{"count":9}`, http.StatusConflict)
	s.post("без причины", shipImporter, reject, `{"note":" "}`, http.StatusBadRequest)
	s.post("отмена непринятой", shipImporter, undo, "", http.StatusConflict)
	s.post("принял", shipImporter, accept, "", http.StatusOK, to("importer_bill_accepted", "Импортёр принял накладную № 1", "Иван · кодов: 2", first))
	s.post("принял ещё раз", shipImporter, accept, "", http.StatusConflict)
	s.post("отклонил принятую", shipImporter, reject, `{"note":"поздно"}`, http.StatusConflict)
	s.post("чужая, отменить", shipImporter2, undo, "", http.StatusNotFound)
	s.post("отменил", shipImporter, undo, "", http.StatusOK, to("importer_bill_undone", "Импортёр отменил приёмку накладной № 1", "Иван · кодов: 2", first))
	s.post("отклонил", shipImporter, reject, `{"note":" не то "}`, http.StatusOK, to("importer_bill_rejected", "Импортёр отклонил накладную № 1", "не то", first))

	second := shipToImporter(t, repo, id, shipImporter, bilJoin(bilItem(id, 5, 4)))
	missing := func(note string) string {
		return fmt.Sprintf(`{"note":%q,"missing":[{"fileId":%d,"sourceRow":5,"boxes":[%q]}]}`, note, id, box(5, 2))
	}
	s.post("недостача без причины", shipImporter, importerShipmentPath(second, "accept"), missing(""), http.StatusBadRequest)
	s.post("недостача", shipImporter, importerShipmentPath(second, "accept"), missing("нет коробки"), http.StatusOK,
		to("importer_bill_accepted", "Импортёр принял накладную № 2 — с недостачей", "нет коробки", second))
	s.post("отмена недостачи", shipImporter, importerShipmentPath(second, "undo"), "", http.StatusConflict)

	cargo := repo.users[shipCargo]
	for name, gone := range map[string]func(bill int64){
		"отключён":    func(int64) { s.user(shipCargo, bilDisable) },
		"сменил роль": func(int64) { s.user(shipCargo, bilInvoicer) },
		"удалён, накладная у наследника-логиста": func(bill int64) {
			repo.importerShipments[bill-1].CargoID, repo.importerShipments[bill-1].CargoDeleted = shipCargo2, true
		},
	} {
		bill := shipToImporter(t, repo, id, shipImporter, bilJoin(bilItem(id, 6, 1)))
		gone(bill)
		s.post("логист "+name, shipImporter, importerShipmentPath(bill, "accept"), "", http.StatusOK)
		repo.users[shipCargo] = cargo
	}
}

// bilCirculated — bilTwoOrders, все коды строк 5 (по 6) обоих заказов у импортёра 2 в обороте; клиент заказа own — 1, а у заказа
// staff, который создал сам импортёр, — 9.
func bilCirculated(t *testing.T) (s bilScene, own, staff int64) {
	t.Helper()
	s, own, staff = bilTwoOrders(t)
	items := bilJoin(bilItem(own, 5, 6), bilItem(staff, 5, 6))
	bill := ship(t, s.repo, own, items)
	decodeShipment(t, markingSend(as(s.repo, shipCargo, repository.RoleCargo), http.MethodPost, shipmentPath(bill, "accept"), ""), http.StatusOK)
	bill = shipToImporter(t, s.repo, own, shipImporter, items)
	importer := as(s.repo, shipImporter, repository.RoleImporter)
	decodeImporterShipment(t, markingSend(importer, http.MethodPost, importerShipmentPath(bill, "accept"), ""), http.StatusOK)
	decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, withDetails(operationBody(own, "", items))), http.StatusCreated)
	s.repo.files[staff].ClientID = new(shipStranger)
	return s, own, staff
}

// bilSent, bilRecalled — уведомления клиенту о накладной от импортёра: без имени заказа и ссылки на него.
func bilSent(user, bill int64, codes int) notice { return bilSentBy("Иван", user, bill, codes) }
func bilSentBy(importer string, user, bill int64, codes int) notice {
	return notice{user, "client_bill_sent", fmt.Sprintf("Импортёр передал коды — примите накладную № %d", bill), fmt.Sprintf("%s · кодов: %d", importer, codes), 0, bill}
}
func bilRecalled(user, bill int64) notice {
	return notice{user, "client_bill_recalled", fmt.Sprintf("Импортёр отозвал накладную № %d", bill), "", 0, 0}
}

// Передача клиентам: каждому клиенту операции — своя накладная, прежние накладные не напоминаются; повтор по ключу, ввод в
// оборот и отказы — никому. Отзыв — клиенту накладной, без ссылки; чужая, не своего заказа, уже решённая — никому.
func TestBilNoticesHandOver(t *testing.T) {
	s, own, staff := bilCirculated(t)
	body := func(key string, items ...string) string {
		return withAct(s.repo, operationBody(own, key, bilJoin(items...)))
	}

	s.post("нет столько", shipImporter, handOverPath, body("", bilItem(own, 5, 7)), http.StatusConflict)
	s.post("без акта", shipImporter, handOverPath, operationBody(own, "", bilJoin(bilItem(own, 5, 1))), http.StatusBadRequest)
	s.post("не его коды", shipImporter2, handOverPath, body("", bilItem(own, 5, 1)), http.StatusBadRequest)
	s.post("клиент", shipClient, handOverPath, body("", bilItem(own, 5, 1)), http.StatusForbidden)

	both := body("h1", bilItem(own, 5, 2), bilItem(staff, 5, 2))
	s.post("двум клиентам", shipImporter, handOverPath, both, http.StatusCreated, bilSent(shipClient, 1, 2), bilSent(shipStranger, 2, 2))
	s.post("повтор по ключу", shipImporter, handOverPath, both, http.StatusOK)
	s.post("ключ, другое содержимое", shipImporter, handOverPath, body("h1", bilItem(own, 5, 1)), http.StatusConflict)
	s.post("одному", shipImporter, handOverPath, body("", bilItem(staff, 5, 1)), http.StatusCreated, bilSent(shipStranger, 3, 1))

	s.post("отзыв, чужая", shipImporter2, clientShipmentPath(2, "recall"), "", http.StatusNotFound)
	s.post("отзыв, клиент", shipStranger, clientShipmentPath(2, "recall"), "", http.StatusForbidden)
	s.post("отзыв, заказ создал клиент", shipImporter, clientShipmentPath(1, "recall"), "", http.StatusForbidden)
	s.post("отзыв", shipImporter, clientShipmentPath(2, "recall"), "", http.StatusNoContent, bilRecalled(shipStranger, 2))
	s.post("отзыв ещё раз", shipImporter, clientShipmentPath(2, "recall"), "", http.StatusNotFound)
	s.repo.clientShipments[2].Status = repository.MarkingShipmentAccepted
	s.post("отзыв решённой", shipImporter, clientShipmentPath(3, "recall"), "", http.StatusConflict)
}

// Ввод в оборот клиенту ничего не сообщает.
func TestBilNoticesCirculate(t *testing.T) {
	repo, id := importerOrder(t)
	repo.files[id].ClientID = new(shipClient)
	s := bilSetup(t, repo)
	s.post("в оборот", shipImporter, circulatePath, withDetails(operationBody(id, "", bilJoin(bilItem(id, 5, 1)))), http.StatusCreated)
}

// Передача: покупателю вместо клиента заказа — уведомление только ему; клиенту без входа или отключённому накладной нет — и
// уведомления тоже. Клиент отключён или сменил роль после передачи — об отзыве ему не пишется.
func TestBilNoticesHandOverRecipient(t *testing.T) {
	s, own, _ := bilCirculated(t)
	redirect := strings.TrimSuffix(operationBody(own, "", bilJoin(bilItem(own, 5, 1))), "}") +
		`,"details":{"sellerBin":"123456789012","operationType":"Реализация","paperNumber":"","paperDate":"","buyers":[{"clientId":9,"orderClientId":1,"bin":"987654321001"}]}}`
	s.post("другому покупателю", shipImporter, handOverPath, redirect, http.StatusCreated, bilSent(shipStranger, 1, 1))

	for name, change := range map[string]func(*repository.User){"без входа": bilNoLogin, "отключён": bilDisable} {
		s, _, staff := bilCirculated(t)
		s.user(shipStranger, change)
		s.post("клиент "+name, shipImporter, handOverPath, withAct(s.repo, operationBody(staff, "", bilJoin(bilItem(staff, 5, 1)))), http.StatusCreated)
		if len(s.repo.clientShipments) != 0 {
			t.Errorf("клиент %s: накладных %d", name, len(s.repo.clientShipments))
		}
	}
	for name, change := range map[string]func(*repository.User){"отключён": bilDisable, "сменил роль": bilInvoicer} {
		s, _, staff := bilCirculated(t)
		s.post("передача", shipImporter, handOverPath, withAct(s.repo, operationBody(staff, "", bilJoin(bilItem(staff, 5, 1)))), http.StatusCreated,
			bilSent(shipStranger, 1, 1))
		s.user(shipStranger, change)
		s.post("отзыв, клиент "+name, shipImporter, clientShipmentPath(1, "recall"), "", http.StatusNoContent)
	}
}

// staffLeft — администратор 5 убрал сотрудника, которого ждали накладные bills: ровно уведомления want. Накладные к этому
// времени — уже в том виде, в каком их оставила правка.
func (s bilScene) staffLeft(name string, bills repository.MarkingWaitingBills, want ...notice) {
	s.t.Helper()
	s.as(5).marking.NotifyStaffLeft(marking.WithActor(context.Background(), 5), marking.StaffWork{Bills: bills})
	s.notices.expect(s.t, name, want...)
}

// bySystem — система отклонила ждущие строки накладной логистике bill с причиной note (repository.decideMarkingShipmentRows).
// Время — на секунду позже: часы Windows могут дать двум решениям подряд одно.
func (s bilScene) bySystem(bill int64, note string) {
	s.t.Helper()
	if err := s.repo.decideShipmentRows(bill, s.repo.shipments[bill-1].CargoID, nil, nil, false, note); err != nil {
		s.t.Fatal(err)
	}
	stored := &s.repo.shipments[bill-1]
	var items []repository.MarkingShipmentItem
	if err := json.Unmarshal(stored.Items, &items); err != nil {
		s.t.Fatal(err)
	}
	for i := range items {
		if items[i].Note == note {
			items[i].BySystem, items[i].DecidedAt = true, new(items[i].DecidedAt.Add(time.Second))
		}
	}
	stored.Items, _ = json.Marshal(items)
	stored.RejectedBySystem = true
}

// Логиста убрали: накладная, которую за него отклонила система, — отправителю, автору-сотруднику и администратору, который
// отправлял её за клиента (он же и убрал логиста), с причиной системы и всегда отдельно от «принято». Ещё ждёт или решил сам
// логист — никому.
func TestBilNoticesStaffLeftCargo(t *testing.T) {
	five := func(id int64) string { return bilList("rows", bilRow(id, 5)) }
	accept := func(s bilScene, id int64) {
		s.post("принял строку", shipCargo, shipmentPath(2, "accept"), five(id), http.StatusOK,
			bilAccepted(shipClient, id, 2), bilAccepted(4, id, 2), bilAccepted(5, id, 2))
	}
	reject := func(s bilScene, id int64, body string) {
		s.post("отклонил", shipCargo, shipmentPath(2, "reject"), body, http.StatusOK,
			bilRejected(shipClient, id, 2, "брак"), bilRejected(4, id, 2, "брак"), bilRejected(5, id, 2, "брак"))
	}
	for _, tc := range []struct {
		name  string
		setup func(s bilScene, id int64)
		note  string // причина в уведомлении; "" — уведомления нет
	}{
		{"ждёт", func(bilScene, int64) {}, ""},
		{"отключена", func(s bilScene, _ int64) { s.bySystem(2, "Логистика отключена") }, "Логистика отключена"},
		{"сменила роль", func(s bilScene, _ int64) { s.bySystem(2, "Сотрудник больше не логистика") }, "Сотрудник больше не логистика"},
		{"удалена", func(s bilScene, _ int64) {
			s.bySystem(2, "Логистика удалена")
			delete(s.repo.users, shipCargo)
			s.repo.shipments[1].CargoID, s.repo.shipments[1].CargoDeletedName = 5, new("Карго Восток")
		}, "Логистика удалена"},
		{"отклонил сам логист", func(s bilScene, id int64) { reject(s, id, `{"note":"брак"}`) }, ""},
		{"принял сам логист", func(s bilScene, id int64) {
			accept(s, id)
			decodeShipment(t, markingSend(as(s.repo, shipCargo, repository.RoleCargo), http.MethodPost, shipmentPath(2, "accept"), ""), http.StatusOK)
		}, ""},
		{"часть принял, остальное — система", func(s bilScene, id int64) {
			accept(s, id)
			s.bySystem(2, "Логистика отключена")
		}, "Логистика отключена"},
		{"часть отклонил, остальное — система", func(s bilScene, id int64) {
			reject(s, id, `{"note":"брак",`+five(id)[1:])
			s.bySystem(2, "Логистика отключена")
		}, "Логистика отключена"},
		{"снова ждёт", func(s bilScene, _ int64) {
			s.bySystem(2, "Логистика отключена")
			s.repo.shipments[1].Status = repository.MarkingShipmentSent
		}, ""},
	} {
		repo, id, _ := actOrder(t, false, false)
		s := bilSetup(t, repo)
		s.post(tc.name+", отправка", 5, bilShipments, shipBody(shipCargo, id, bilJoin(bilItem(id, 5, 1), bilItem(id, 6, 1))), http.StatusCreated,
			notice{shipCargo, "cargo_bill_sent", "Вам отправили накладную № 2", "Клиент", 0, 2})
		tc.setup(s, id)
		var want []notice
		if tc.note != "" {
			want = bilEach([]int64{shipClient, 4, 5}, func(user int64) notice {
				return notice{user, "cargo_bill_rejected", "Коды по накладной № 2 вернулись на склад", tc.note, id, 2}
			})
		}
		s.staffLeft(tc.name, repository.MarkingWaitingBills{Cargo: []int64{2, 99}}, want...) // 99 — уже нет
	}
}

// Импортёра убрали: его накладная, отклонённая системой, — логисту; клиента — импортёру накладной, со ссылкой на заказ, только
// если импортёр создал его сам. Ещё ждут или решены не системой — никому.
func TestBilNoticesStaffLeftImporterClient(t *testing.T) {
	for _, tc := range []struct {
		name, status string
		bySystem     bool
		told         bool
	}{
		{"ждёт", repository.MarkingShipmentSent, false, false},
		{"отклонила система", repository.MarkingShipmentRejected, true, true},
		{"отклонил сам", repository.MarkingShipmentRejected, false, false},
		{"принял", repository.MarkingShipmentAccepted, false, false},
	} {
		const title = "Накладная № 1 отклонена — коды вернулись к вам"
		repo, id := cargoOrder(t)
		s := bilSetup(t, repo)
		shipToImporter(t, repo, id, shipImporter, bilJoin(bilItem(id, 5, 1)))
		stored := &repo.importerShipments[0]
		stored.Status, stored.RejectedBySystem, stored.Note = tc.status, tc.bySystem, "Импортёр отключён"
		var want []notice
		if tc.told {
			want = []notice{{shipCargo, "importer_bill_rejected", title, "Импортёр отключён", id, 1}}
		}
		s.staffLeft("импортёр, "+tc.name, repository.MarkingWaitingBills{Importer: []int64{1, 99}}, want...)

		repo, id, _ = supplierOrder(t)
		s = bilSetup(t, repo)
		handOver(t, repo, id, bilJoin(bilItem(id, 5, 1)))
		bill := &repo.clientShipments[0]
		bill.Status, bill.RejectedBySystem, bill.Note = tc.status, tc.bySystem, "Клиент отключён"
		told := func(file int64) []notice {
			if !tc.told {
				return nil
			}
			return []notice{{shipImporter, "client_bill_rejected", title, "Другой клиент · Клиент отключён", file, 1}}
		}
		s.staffLeft("клиент, "+tc.name, repository.MarkingWaitingBills{Client: []int64{1, 99}}, told(0)...)
		repo.files[id].CreatedBy = new(shipImporter)
		s.staffLeft("клиент, заказ импортёра, "+tc.name, repository.MarkingWaitingBills{Client: []int64{1}}, told(id)...)
	}
}
