package repository

import (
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
	must(repo.CreateMarkingNotifications(ctx, RoleImporter, nil))
	must(repo.CreateMarkingNotifications(ctx, RoleImporter, []MarkingNotification{}))
	must(repo.CreateMarkingNotifications(ctx, RoleImporter, []MarkingNotification{
		{UserID: ivan, Kind: "order_sent", Title: "первое", Detail: "заказ.xlsx", FileID: &order.ID},
		{UserID: petr, Kind: "order_free", Title: "чужое"},
		{UserID: ivan, Kind: "importer_bill", Title: "второе", BillID: new(int64(77))}}))
	must(repo.CreateMarkingNotifications(ctx, RoleImporter, []MarkingNotification{{UserID: ivan, Kind: "order_free", Title: "третье"}}))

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
		if err := f.repo.CreateMarkingNotifications(f.ctx, RoleImporter, items); err != nil {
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
	if err := repo.CreateMarkingNotifications(ctx, RoleImporter, batch); err != nil {
		t.Fatal(err)
	}
	if err := repo.DeleteMarkingFile(ctx, removed.ID); err != nil {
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
	if want := []MarkingRecalledShipment{{ID: id, Deleted: true}}; err != nil || !slices.Equal(got, want) {
		t.Errorf("%+v %v, ждали %+v", got, err, want)
	}
}
