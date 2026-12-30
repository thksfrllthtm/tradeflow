package repository

import (
	"reflect"
	"slices"
	"testing"
	"time"
)

// noticeIDs — id уведомлений по порядку списка.
func noticeIDs(items []MarkingNotification) []int64 {
	ids := make([]int64, len(items))
	for i, item := range items {
		ids[i] = item.ID
	}
	return ids
}

// notices — все уведомления сотрудника user, новые сверху.
func (f *shipmentsFixture) notices(user int64) []MarkingNotification {
	f.t.Helper()
	items, err := f.repo.MarkingNotifications(f.ctx, user, 0, 100)
	if err != nil {
		f.t.Fatal(err)
	}
	return items
}

// unread — проверка счётчика непрочитанных сотрудника user.
func (f *shipmentsFixture) unread(name string, user int64, want int) {
	f.t.Helper()
	if got, err := f.repo.MarkingNotificationsUnread(f.ctx, user); err != nil || got != want {
		f.t.Errorf("%s: непрочитанных %d (%v), ждали %d", name, got, err, want)
	}
}

// Запись пачкой (пустая — ничего), список — только свои, новые сверху, с before и limit; поля — как записали, время ставит база,
// без уведомлений — пустой список, а не nil. Прочитано — по ids или все: чужие не затрагиваются, время первой отметки не
// меняется.
func TestMarkingNotifications(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	ivan, petr, nobody := f.user("ivan", "", RoleImporter).ID, f.user("petr", "", RoleImporter).ID, f.user("nobody", "", RoleImporter).ID
	order := f.order(f.user("client", "", RoleClient).ID, false, nil)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(repo.CreateMarkingNotifications(ctx, []string{RoleImporter}, nil))
	must(repo.CreateMarkingNotifications(ctx, []string{RoleImporter}, []MarkingNotification{}))
	must(repo.CreateMarkingNotifications(ctx, []string{RoleImporter}, []MarkingNotification{
		{UserID: ivan, Kind: "order_sent", Title: "первое", Detail: "заказ.xlsx", FileID: &order.ID},
		{UserID: petr, Kind: "order_free", Title: "чужое"},
		{UserID: ivan, Kind: "importer_bill", Title: "второе", BillID: new(int64(77))}}))
	must(repo.CreateMarkingNotifications(ctx, []string{RoleImporter}, []MarkingNotification{{UserID: ivan, Kind: "order_free", Title: "третье"}}))

	all := f.notices(ivan)
	if len(all) != 3 || all[0].Title != "третье" || all[1].Title != "второе" || all[2].Title != "первое" {
		t.Fatalf("список: %+v", all)
	}
	if first := all[2]; first.UserID != ivan || first.Kind != "order_sent" || first.Detail != "заказ.xlsx" || first.FileID == nil || *first.FileID != order.ID ||
		first.BillID != nil || first.CreatedAt.IsZero() || first.ReadAt != nil {
		t.Errorf("про заказ: %+v", first)
	}
	if second := all[1]; second.FileID != nil || second.BillID == nil || *second.BillID != 77 || second.Detail != "" {
		t.Errorf("про накладную: %+v", second)
	}
	foreign := f.notices(petr)
	if len(foreign) != 1 || foreign[0].Title != "чужое" {
		t.Fatalf("список другого: %+v", foreign)
	}
	if items, err := repo.MarkingNotifications(ctx, nobody, 0, 100); err != nil || items == nil || len(items) != 0 {
		t.Errorf("без уведомлений: %#v %v", items, err)
	}
	ids := noticeIDs(all)
	for _, tc := range []struct {
		name   string
		before int64
		limit  int
		want   []int64
	}{
		{"первая страница", 0, 2, ids[:2]},
		{"вторая страница", ids[1], 2, ids[2:]},
		{"старше самого старого", ids[2], 2, nil},
		{"старше чужого", foreign[0].ID, 10, ids[2:]},
	} {
		if items, err := repo.MarkingNotifications(ctx, ivan, tc.before, tc.limit); err != nil || !slices.Equal(noticeIDs(items), tc.want) {
			t.Errorf("%s: %v %v, ждали %v", tc.name, noticeIDs(items), err, tc.want)
		}
	}
	f.unread("до отметки", ivan, 3)
	f.unread("другой до отметки", petr, 1)
	f.unread("без уведомлений", nobody, 0)

	// По ids — вместе с чужим: отмечено только своё.
	must(repo.ReadMarkingNotifications(ctx, ivan, []int64{ids[1], foreign[0].ID}))
	f.unread("одно", ivan, 2)
	f.unread("чужое не тронуто", petr, 1)
	read := f.notices(ivan)[1].ReadAt
	if read == nil {
		t.Fatal("не отмечено")
	}
	time.Sleep(2 * time.Millisecond) // отметка заново была бы другим временем
	must(repo.ReadMarkingNotifications(ctx, ivan, []int64{ids[1]}))
	must(repo.ReadMarkingNotifications(ctx, ivan, nil))
	f.unread("все", ivan, 0)
	f.unread("все — только свои", petr, 1)
	items := f.notices(ivan)
	if items[0].ReadAt == nil || items[2].ReadAt == nil || items[1].ReadAt == nil || !items[1].ReadAt.Equal(*read) {
		t.Errorf("после повторной отметки: %+v, было %v", items, read)
	}
}

// Записывается только действующим сотрудникам нужной роли: отключённому и сменившему роль — нет, хотя раньше они её имели;
// записывать некому — не ошибка.
func TestMarkingNotificationsActiveRole(t *testing.T) {
	f := newShipmentsFixture(t)
	active, disabled, former := f.user("active", "", RoleImporter).ID, f.user("disabled", "", RoleImporter).ID, f.user("former", "", RoleImporter).ID
	for id, change := range map[int64]map[string]any{disabled: {"disabled_at": time.Now()}, former: {"role": RoleClient}} {
		if _, err := f.repo.UpdateUser(f.ctx, id, change); err != nil {
			t.Fatal(err)
		}
	}
	send := func(name string, want int, users ...int64) {
		t.Helper()
		var items []MarkingNotification
		for _, user := range users {
			items = append(items, MarkingNotification{UserID: user, Kind: "order_free", Title: name})
		}
		if err := f.repo.CreateMarkingNotifications(f.ctx, []string{RoleImporter}, items); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if got := f.notices(active); len(got) != want {
			t.Errorf("%s: действующему %+v, ждали %d", name, got, want)
		}
		for _, user := range []int64{disabled, former} {
			if got := f.notices(user); len(got) != 0 {
				t.Errorf("%s: лишнему получателю %+v", name, got)
			}
		}
	}
	send("некому", 0, disabled, former)
	send("вместе с действующим", 1, disabled, active, former)
}

// Событие нескольким ролям (отправитель накладной — клиент или поставщик): получают обе, остальные — нет. Действующие
// администраторы — без отключённого и без других ролей. Маркировки заказа открыты — только после открытия; заказа нет — нет.
// Заказы за импортёром — только те, что в работе: на модерации и со строкой без решения или просьбой автора без ответа.
func TestMarkingNotificationsRolesAndReads(t *testing.T) {
	f := newShipmentsFixture(t)
	client, supplier, importer := f.user("client", "", RoleClient).ID, f.user("supplier", "", RoleSupplier).ID, f.user("importer", "", RoleImporter).ID
	admin, gone := f.user("admin", "", RoleAdmin).ID, f.user("gone", "", RoleAdmin).ID
	if _, err := f.repo.UpdateUser(f.ctx, gone, map[string]any{"disabled_at": time.Now()}); err != nil {
		t.Fatal(err)
	}
	var items []MarkingNotification
	for _, user := range []int64{client, supplier, importer, admin} {
		items = append(items, MarkingNotification{UserID: user, Kind: "cargo_bill_accepted", Title: "накладная"})
	}
	if err := f.repo.CreateMarkingNotifications(f.ctx, []string{RoleClient, RoleSupplier}, items); err != nil {
		t.Fatal(err)
	}
	for user, want := range map[int64]int{client: 1, supplier: 1, importer: 0, admin: 0} {
		if got := f.notices(user); len(got) != want {
			t.Errorf("роли клиент и поставщик, сотрудник %d: %+v, ждали %d", user, got, want)
		}
	}

	admins, err := f.repo.MarkingAdmins(f.ctx)
	if err != nil || !slices.Contains(admins, admin) || slices.Contains(admins, gone) || slices.Contains(admins, importer) {
		t.Errorf("администраторы: %v %v (действующий %d, отключённый %d, импортёр %d)", admins, err, admin, gone, importer)
	}

	closed, opened := f.order(client, false, map[int]int{1: 1}), f.order(client, true, map[int]int{1: 1})
	for id, want := range map[int64]bool{closed.ID: false, opened.ID: true, 0: false} {
		if got, err := f.repo.MarkingMarksOpened(f.ctx, id); err != nil || got != want {
			t.Errorf("маркировки заказа %d открыты: %v %v, ждали %v", id, got, err, want)
		}
	}

	draft := f.order(client, false, nil) // строк нет — не отправлен
	done, asked, edit := f.order(client, true, map[int]int{1: 1}), f.order(client, true, map[int]int{1: 1}), f.order(client, true, map[int]int{1: 1})
	for id, values := range map[int64]map[string]any{closed.ID: {}, opened.ID: {}, draft.ID: {},
		done.ID:  {"received_count": 1},                        // решение есть по каждой строке — закончен
		asked.ID: {"received_count": 1, "rows_asked": 2},       // закончен, но автор просит добавить строки
		edit.ID:  {"received_count": 1, "edit_asked_count": 1}, // закончен, но автор просит изменить строку
	} {
		values["assignee_id"] = importer
		if err := f.repo.db.WithContext(f.ctx).Model(&MarkingFile{}).Where("id = ?", id).Updates(values).Error; err != nil {
			t.Fatal(err)
		}
	}
	for user, want := range map[int64][]int64{importer: {closed.ID, opened.ID, asked.ID, edit.ID}, admin: nil} {
		if got, err := f.repo.MarkingImporterOrders(f.ctx, user); err != nil || !slices.Equal(got, want) {
			t.Errorf("заказы в работе за %d: %v %v, ждали %v", user, got, err, want)
		}
	}
}

// Собственные заказы импортёра — созданные им, без закрепления и ещё в работе: есть строка без решения (отправленные или
// нет) либо код, не отправленный логистике. Законченные с отправленными кодами, без строк, закреплённые за кем-то и чужие —
// не в счёт.
func TestMarkingImporterOwnOrders(t *testing.T) {
	f := newShipmentsFixture(t)
	importer, other, client := f.user("importer", "", RoleImporter).ID, f.user("other", "", RoleImporter).ID, f.user("client", "", RoleClient).ID
	bill := MarkingShipment{ClientID: client, CargoID: f.user("cargo", "", RoleCargo).ID, Status: MarkingShipmentSent, Items: JSON("[]")}
	if err := f.repo.db.Create(&bill).Error; err != nil {
		t.Fatal(err)
	}
	two := map[int]int{1: 1, 2: 1}
	for _, tc := range []struct {
		name    string
		owner   int64
		rows    map[int]int
		values  map[string]any
		shipped int // сколько кодов заказа уже в накладной логистике
	}{
		{"в работе", importer, two, nil, 0},
		{"решена одна строка из двух", importer, two, map[string]any{"received_count": 1}, 2},
		{"не отправлен", importer, two, map[string]any{"sent_count": 0}, 0},
		{"закончен, коды не отправлены", importer, two, map[string]any{"received_count": 2}, 0},
		{"закончен, отправлен один код из двух", importer, two, map[string]any{"received_count": 2}, 1},
		{"закончен, коды отправлены", importer, two, map[string]any{"received_count": 2}, 2},
		{"закончен с отказом, коды отправлены", importer, two, map[string]any{"received_count": 1, "rejected_count": 1}, 2},
		{"без строк", importer, nil, nil, 0},
		{"закреплён за другим", importer, two, map[string]any{"assignee_id": other}, 0},
		{"закреплён за ним самим", importer, two, map[string]any{"assignee_id": importer}, 0},
		{"чужой, закреплён за ним", client, two, map[string]any{"assignee_id": importer}, 0},
		{"чужой без закрепления", client, two, nil, 0},
	} {
		order := f.order(tc.owner, false, tc.rows)
		if len(tc.values) > 0 {
			if err := f.repo.db.Model(&MarkingFile{}).Where("id = ?", order.ID).Updates(tc.values).Error; err != nil {
				t.Fatalf("%s: %v", tc.name, err)
			}
		}
		if tc.shipped > 0 {
			if err := f.repo.db.Exec("UPDATE marking_codes SET shipment_id = ? WHERE id IN (SELECT id FROM marking_codes WHERE file_id = ? ORDER BY id LIMIT ?)",
				bill.ID, order.ID, tc.shipped).Error; err != nil {
				t.Fatalf("%s: %v", tc.name, err)
			}
		}
	}
	// У клиента незакреплённый заказ в работе есть, но он не импортёр: такой заказ закрепляют как обычно — не в счёт.
	for user, want := range map[int64]int64{importer: 5, other: 0, client: 0} {
		if got, err := f.repo.MarkingImporterOwnOrders(f.ctx, user); err != nil || got != want {
			t.Errorf("собственных заказов в работе у %d: %d %v, ждали %d", user, got, err, want)
		}
	}
}

// Ждущие накладные — по каждому виду только sent и только адресованные сотруднику, по возрастанию id: решённые, чужие и те,
// что он сам отправил, — нет. Сотрудник один во всех трёх видах: виды не путаются.
func TestMarkingWaitingBills(t *testing.T) {
	f := newShipmentsFixture(t)
	user, other, nobody := f.user("user", "", RoleImporter).ID, f.user("other", "", RoleImporter).ID, f.user("nobody", "", RoleImporter).ID
	create := func(row any) {
		t.Helper()
		if err := f.repo.db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	operation := MarkingImporterOperation{ImporterID: other, Kind: MarkingOperationHandover, Items: JSON("[]")}
	create(&operation)
	want := map[int64]*MarkingWaitingBills{user: {}, other: {}, nobody: {}}
	for _, tc := range []struct {
		from, to int64
		status   string
	}{
		{other, user, MarkingShipmentSent},
		{other, user, MarkingShipmentAccepted},
		{user, other, MarkingShipmentSent},
		{other, user, MarkingShipmentRejected},
		{other, user, MarkingShipmentSent},
	} {
		cargo := MarkingShipment{ClientID: tc.from, CargoID: tc.to, Status: tc.status, Items: JSON("[]")}
		importer := MarkingImporterShipment{CargoID: tc.from, ImporterID: tc.to, Status: tc.status, Items: JSON("[]")}
		client := MarkingClientShipment{OperationID: operation.ID, ImporterID: tc.from, ClientID: tc.to, Status: tc.status, Items: JSON("[]")}
		create(&cargo)
		create(&importer)
		create(&client)
		if tc.status == MarkingShipmentSent {
			bills := want[tc.to]
			bills.Cargo, bills.Importer, bills.Client = append(bills.Cargo, cargo.ID), append(bills.Importer, importer.ID), append(bills.Client, client.ID)
		}
	}
	// Первую ждущую переписали последней: порядок — по id, а не по месту в таблице.
	for table, id := range map[string]int64{"marking_shipments": want[user].Cargo[0], "marking_importer_shipments": want[user].Importer[0], "marking_client_shipments": want[user].Client[0]} {
		if err := f.repo.db.Exec("UPDATE "+table+" SET note = 'x' WHERE id = ?", id).Error; err != nil {
			t.Fatal(err)
		}
	}
	for id, bills := range want {
		got, err := f.repo.MarkingWaitingBills(f.ctx, id)
		if err != nil || !slices.Equal(got.Cargo, bills.Cargo) || !slices.Equal(got.Importer, bills.Importer) || !slices.Equal(got.Client, bills.Client) {
			t.Errorf("ждут сотрудника %d: %+v %v, ждали %+v", id, got, err, *bills)
		}
	}
}

// Кто отправил накладную за клиента: у новой — никто, записывается только названной; сотрудника удалили — снова никто, а
// накладная на месте.
func TestSetMarkingShipmentSender(t *testing.T) {
	f := newShipmentsFixture(t)
	client, cargo := f.user("client", "", RoleClient).ID, f.user("cargo", "", RoleCargo).ID
	sender, heir := f.user("sender", "", RoleAdmin).ID, f.user("heir", "", RoleAdmin).ID
	o := f.order(client, true, map[int]int{5: 2})
	id, untouched := f.ship(client, cargo, item(o.ID, 5, 1)), f.ship(client, cargo, item(o.ID, 5, 1))
	if got := f.shipment(id).SentBy; got != nil {
		t.Errorf("у новой: %d, ждали nil", *got)
	}
	if err := f.repo.SetMarkingShipmentSender(f.ctx, id, sender); err != nil {
		t.Fatal(err)
	}
	if got := f.shipment(id).SentBy; got == nil || *got != sender {
		t.Errorf("после записи: %v, ждали %d", got, sender)
	}
	if got := f.shipment(untouched).SentBy; got != nil {
		t.Errorf("у другой накладной: %d, ждали nil", *got)
	}
	if _, err := f.repo.DeleteUser(f.ctx, sender, heir); err != nil {
		t.Fatal(err)
	}
	if got := f.shipment(id); got.SentBy != nil || got.ClientID != client || got.Status != MarkingShipmentSent {
		t.Errorf("после удаления отправителя: %+v", got)
	}
}

// Объединение: последнее уведомление накладной вида kind, свежее и непрочитанное, получает новый вид и текст, а id, заказ,
// накладная, время и непрочитанность — прежние. Прочитано, устарело, после него было другое событие этой накладной, другой
// получатель или накладная — false, и ничего не изменено.
func TestJoinMarkingNotification(t *testing.T) {
	const kind, undone, foreign = "cargo_bill_accepted", "cargo_bill_undone", "importer_bill"
	among := []string{kind, "cargo_bill_rejected", undone}
	f := newShipmentsFixture(t)
	client, other := f.user("client", "", RoleClient).ID, f.user("other", "", RoleClient).ID
	order, another := f.order(client, false, nil), f.order(client, false, nil)
	sender := []string{RoleClient, RoleSupplier}
	for i, tc := range []struct {
		name  string
		kinds []string // уведомления накладной по порядку записи
		sql   string   // правка первого из них; "disable" — вместо неё отключить получателя
		user  int64    // кому объединяем
		shift int64    // на сколько номер накладной другой
		want  int      // какое по порядку заменено; -1 — никакое
		roles []string // кому положено событие
	}{
		{"свежее", []string{kind}, "", client, 0, 0, sender},
		{"почти устарело", []string{kind}, "created_at = now() - interval '119 seconds'", client, 0, 0, sender},
		{"устарело", []string{kind}, "created_at = now() - interval '121 seconds'", client, 0, -1, sender},
		{"прочитано", []string{kind}, "read_at = now()", client, 0, -1, sender},
		{"приёмку отменили", []string{kind, undone}, "", client, 0, -1, sender},
		{"приняли снова после отмены", []string{kind, undone, kind}, "", client, 0, 2, sender},
		{"два подряд — последнее", []string{kind, kind}, "", client, 0, 1, sender},
		{"прочитано прежнее, последнее нет", []string{kind, kind}, "read_at = now()", client, 0, 1, sender},
		{"накладная другой таблицы с тем же номером", []string{kind, foreign}, "", client, 0, 0, sender},
		{"только другой вид", []string{undone}, "", client, 0, -1, sender},
		{"уведомлений не было", nil, "", client, 0, -1, sender},
		{"другой получатель", []string{kind}, "", other, 0, -1, sender},
		{"другая накладная", []string{kind}, "", client, 1, -1, sender},
		{"роль получателя уже не та", []string{kind}, "", client, 0, -1, []string{RoleSupplier, RoleAdmin}},
		// Последний: получатель остаётся отключённым.
		{"получатель отключён", []string{kind}, "disable", client, 0, -1, sender},
	} {
		bill := int64(1000 + 10*i)
		var ids []int64
		for _, k := range tc.kinds {
			n := MarkingNotification{UserID: client, Kind: k, Title: "принято", Detail: "прежнее", FileID: &order.ID, BillID: &bill}
			if err := f.repo.db.Create(&n).Error; err != nil {
				t.Fatal(err)
			}
			ids = append(ids, n.ID)
		}
		switch tc.sql {
		case "":
		case "disable":
			if err := f.repo.db.Exec("UPDATE users SET disabled_at = now() WHERE id = ?", client).Error; err != nil {
				t.Fatal(err)
			}
		default:
			if err := f.repo.db.Exec("UPDATE marking_notifications SET "+tc.sql+" WHERE id = ?", ids[0]).Error; err != nil {
				t.Fatal(err)
			}
		}
		want := f.notices(client)
		if tc.want >= 0 {
			changed := slices.IndexFunc(want, func(n MarkingNotification) bool { return n.ID == ids[tc.want] })
			want[changed].Kind, want[changed].Title, want[changed].Detail = "cargo_bill_rejected", "принято частично", "брак"
		}
		target := bill + tc.shift
		joined, err := f.repo.JoinMarkingNotification(f.ctx, tc.roles, kind, among, 2*time.Minute,
			MarkingNotification{UserID: tc.user, Kind: "cargo_bill_rejected", Title: "принято частично", Detail: "брак", FileID: &another.ID, BillID: &target})
		if err != nil || joined != (tc.want >= 0) {
			t.Errorf("%s: %v %v", tc.name, joined, err)
		}
		if got := f.notices(client); !reflect.DeepEqual(got, want) {
			t.Errorf("%s: стало %+v, ждали %+v", tc.name, got, want)
		}
		if got := f.notices(other); len(got) != 0 {
			t.Errorf("%s: у другого получателя %+v", tc.name, got)
		}
	}
}

// ImporterBillID в списке — накладная логистики, из которой импортёр передал коды: только у ответа клиента (принял, отклонил) и
// только если операция передачи её несёт. Другой вид с тем же номером, передача без номера, накладной клиенту нет или её
// отозвали, номера нет — 0. Записать уведомление с заполненным ImporterBillID можно: столбца нет, значение не сохраняется.
func TestMarkingNotificationImporterBill(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	client, cargo, importer := f.user("client", "", RoleClient).ID, f.user("cargo", "", RoleCargo).ID, f.user("importer", "", RoleImporter).ID
	o := f.order(client, true, map[int]int{5: 4})
	f.setClient(o.ID, client)
	must(repo.AcceptMarkingShipment(ctx, f.ship(client, cargo, item(o.ID, 5, 4)), cargo))
	arrived := f.shipImporter(cargo, importer, item(o.ID, 5, 4))
	must(repo.AcceptMarkingImporterShipment(ctx, arrived, importer, 0, nil, ""))
	f.operate(importer, MarkingOperationCirculate, item(o.ID, 5, 4))
	handOver := func(shipment int64) int64 { // накладная клиенту на один код; shipment 0 — «из всех принятых»
		t.Helper()
		operation, err := repo.CreateMarkingImporterOperation(ctx, importer, MarkingOperationHandover, shipment, "", []MarkingShipmentItem{item(o.ID, 5, 1)}, nil, nil)
		must(err)
		return f.clientShipments(operation)[0].ID
	}
	from, whole, recalled := handOver(arrived), handOver(0), handOver(arrived)
	must(repo.RecallMarkingClientShipment(ctx, recalled, importer))

	for _, tc := range []struct {
		name, kind string
		bill       *int64
		want       int64
	}{
		{"принял", "client_bill_accepted", &from, arrived},
		{"отклонил", "client_bill_rejected", &from, arrived},
		{"отменил приёмку", "client_bill_undone", &from, arrived},
		{"отменил приёмку из всех принятых", "client_bill_undone", &whole, 0},
		{"другой вид", "importer_bill", &from, 0},
		{"склад импортёра", "importer_stock", &from, 0},
		{"из всех принятых", "client_bill_accepted", &whole, 0},
		{"накладную отозвали", "client_bill_rejected", &recalled, 0},
		{"накладной не было", "client_bill_accepted", new(int64(1) << 60), 0},
		{"без накладной", "client_bill_accepted", nil, 0},
	} {
		must(repo.CreateMarkingNotifications(ctx, []string{RoleImporter},
			[]MarkingNotification{{UserID: importer, Kind: tc.kind, Title: tc.name, BillID: tc.bill, ImporterBillID: 555}}))
		got := f.notices(importer)[0]
		if got.Title != tc.name || got.Kind != tc.kind || got.ImporterBillID != tc.want || (got.BillID == nil) != (tc.bill == nil) || got.BillID != nil && *got.BillID != *tc.bill {
			t.Errorf("%s: %+v, ждали накладную логистики %d", tc.name, got, tc.want)
		}
	}
}

// Удаление по виду и накладной: у всех получателей, и прочитанные; другая накладная, другой вид и без накладной — на месте.
// Удалять нечего — не ошибка.
func TestDeleteMarkingNotifications(t *testing.T) {
	f := newShipmentsFixture(t)
	first, second := f.user("first", "", RoleAdmin).ID, f.user("second", "", RoleAdmin).ID
	bill, other := f.user("importer", "", RoleImporter).ID, f.user("importer2", "", RoleImporter).ID
	const kind = "importer_stock"
	var batch []MarkingNotification
	for _, user := range []int64{first, second} {
		batch = append(batch, MarkingNotification{UserID: user, Kind: kind, Title: "лишнее", BillID: &bill},
			MarkingNotification{UserID: user, Kind: kind, Title: "лишнее ещё", BillID: &bill},
			MarkingNotification{UserID: user, Kind: kind, Title: "другой импортёр", BillID: &other},
			MarkingNotification{UserID: user, Kind: "cargo_bill_accepted", Title: "другой вид", BillID: &bill},
			MarkingNotification{UserID: user, Kind: kind, Title: "без накладной"})
	}
	if err := f.repo.CreateMarkingNotifications(f.ctx, []string{RoleAdmin}, batch); err != nil {
		t.Fatal(err)
	}
	if err := f.repo.ReadMarkingNotifications(f.ctx, second, nil); err != nil {
		t.Fatal(err)
	}
	check := func(name string, want ...string) {
		t.Helper()
		for _, user := range []int64{first, second} {
			var titles []string
			for _, item := range f.notices(user) {
				titles = append(titles, item.Title)
			}
			if !slices.Equal(titles, want) {
				t.Errorf("%s, получатель %d: %q, ждали %q", name, user, titles, want)
			}
		}
	}
	all := []string{"без накладной", "другой вид", "другой импортёр", "лишнее ещё", "лишнее"}
	check("до удаления", all...)
	for _, tc := range []struct {
		name, kind string
		bill       int64
		want       []string
	}{
		{"такого вида нет", "importer_bill", bill, all},
		{"такой накладной нет", kind, 1 << 60, all},
		{"удалены", kind, bill, all[:3]},
		{"второй раз", kind, bill, all[:3]},
	} {
		if err := f.repo.DeleteMarkingNotifications(f.ctx, tc.kind, tc.bill); err != nil {
			t.Errorf("%s: %v", tc.name, err)
		}
		check(tc.name, tc.want...)
	}
	f.unread("непрочитанные", first, 3)
	f.unread("прочитанные", second, 0)
}

// Прочитанные сами собой: только непрочитанные этого получателя, этих видов, об этой накладной (или заказе); номера накладных
// разных таблиц совпадают, поэтому другой вид с тем же номером — на месте. Прочитанное раньше сохраняет своё время.
func TestReadMarkingTaskNotifications(t *testing.T) {
	f := newShipmentsFixture(t)
	user, other := f.user("cargo", "", RoleCargo).ID, f.user("cargo2", "", RoleCargo).ID
	order, order2 := f.order(user, false, nil).ID, f.order(user, false, nil).ID
	bill, bill2 := order, order2 // номер накладной может совпасть и с номером заказа
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	add := func(user int64, kind, title string, bill, file *int64) {
		t.Helper()
		must(f.repo.CreateMarkingNotifications(f.ctx, []string{RoleCargo}, []MarkingNotification{{UserID: user, Kind: kind, Title: title, BillID: bill, FileID: file}}))
	}
	check := func(name string, want ...string) {
		t.Helper()
		var got []string
		for _, id := range []int64{user, other} {
			for _, item := range f.notices(id) {
				if item.ReadAt == nil {
					got = append(got, item.Title)
				}
			}
		}
		if !slices.Equal(got, want) {
			t.Errorf("%s: непрочитанные %q, ждали %q", name, got, want)
		}
	}
	add(user, "sent", "прочитано раньше", &bill, nil)
	must(f.repo.ReadMarkingNotifications(f.ctx, user, nil))
	early := f.notices(user)[0].ReadAt

	add(user, "ready", "готовы", nil, &order)
	add(user, "ready", "готовы, другой заказ", nil, &order2)
	add(user, "sent", "отправили", &bill, nil)
	add(user, "added", "дослали", &bill, nil)
	add(user, "sent", "другая накладная", &bill2, nil)
	add(user, "recalled", "другой вид", &bill, &order)
	add(other, "sent", "чужое", &bill, nil)
	add(other, "ready", "чужое, заказ", nil, &order)

	must(f.repo.ReadMarkingBillNotifications(f.ctx, user, []string{"sent", "added"}, bill))
	check("накладная", "другой вид", "другая накладная", "готовы, другой заказ", "готовы", "чужое, заказ", "чужое")
	must(f.repo.ReadMarkingFileNotifications(f.ctx, user, "ready", order))
	check("заказ", "другой вид", "другая накладная", "готовы, другой заказ", "чужое, заказ", "чужое")
	items := f.notices(user)
	if last := items[len(items)-1]; early == nil || last.ReadAt == nil || !last.ReadAt.Equal(*early) {
		t.Errorf("прочитанное раньше: время %v, было %v", last.ReadAt, early)
	}
}

// Каскад: удалили заказ — нет его уведомлений ни у кого, остальные на месте; удалили получателя — нет его уведомлений, у других
// — на месте.
func TestMarkingNotificationsCascade(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	ivan, petr, admin := f.user("ivan", "", RoleImporter).ID, f.user("petr", "", RoleImporter).ID, f.user("admin", "", RoleAdmin).ID
	client := f.user("client", "", RoleClient).ID
	removed, kept := f.order(client, false, nil), f.order(client, false, nil)
	var batch []MarkingNotification
	for _, user := range []int64{ivan, petr} {
		batch = append(batch, MarkingNotification{UserID: user, Kind: "order_sent", Title: "удалённый", FileID: &removed.ID},
			MarkingNotification{UserID: user, Kind: "order_sent", Title: "оставшийся", FileID: &kept.ID},
			MarkingNotification{UserID: user, Kind: "importer_bill", Title: "накладная", BillID: &removed.ID})
	}
	if err := repo.CreateMarkingNotifications(ctx, []string{RoleImporter}, batch); err != nil {
		t.Fatal(err)
	}
	if err := repo.DeleteMarkingFile(ctx, removed.ID, 0, 0); err != nil {
		t.Fatal(err)
	}
	for _, user := range []int64{ivan, petr} {
		if items := f.notices(user); len(items) != 2 || items[0].Title != "накладная" || items[1].Title != "оставшийся" {
			t.Errorf("после удаления заказа: %+v", items)
		}
	}
	if _, err := repo.DeleteUser(ctx, ivan, admin); err != nil {
		t.Fatal(err)
	}
	if items := f.notices(ivan); len(items) != 0 {
		t.Errorf("удалённого получателя: %+v", items)
	}
	if items := f.notices(petr); len(items) != 2 {
		t.Errorf("другого получателя: %+v", items)
	}
	if items := f.notices(admin); len(items) != 0 {
		t.Errorf("наследнику чужие не переходят: %+v", items)
	}
}

// Отзыв строк у удалённого импортёра (importer_deleted_name, importer_id — наследник): в затронутой передаче ImporterID 0 —
// наследнику про неё не сообщается.
func TestRecallMarkingImporterShipmentRowsDeletedImporter(t *testing.T) {
	f := newShipmentsFixture(t)
	client, cargo, heir := f.user("client", "", RoleClient).ID, f.user("cargo", "", RoleCargo).ID, f.user("heir", "", RoleImporter).ID
	o := f.order(client, true, map[int]int{5: 1})
	if err := f.repo.AcceptMarkingShipment(f.ctx, f.ship(client, cargo, item(o.ID, 5, 1)), cargo); err != nil {
		t.Fatal(err)
	}
	id := f.shipImporter(cargo, heir, item(o.ID, 5, 1))
	if err := f.repo.db.Exec(`UPDATE marking_importer_shipments SET importer_deleted_name = 'Удалённый' WHERE id = ?`, id).Error; err != nil {
		t.Fatal(err)
	}
	got, err := f.repo.RecallMarkingImporterShipmentRows(f.ctx, cargo, rowsOf(o.ID, 5))
	if want := []MarkingRecalledShipment{{ID: id, Count: 1, Deleted: true}}; err != nil || !slices.Equal(got, want) {
		t.Errorf("%+v %v, ждали %+v", got, err, want)
	}
}
