package repository

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"
)

// Перед созданием сессии удаляются истёкшие (всех сотрудников), затем вставляется новая.
func TestCreateSessionDeletesExpiredSessionsFirst(t *testing.T) {
	repo, recorder := dryRunRepository(t)
	// Транзакция по умолчанию для Create/Delete требует соединения даже в DryRun.
	repo.db = repo.db.Session(&gorm.Session{SkipDefaultTransaction: true})
	if err := repo.CreateSession(context.Background(), "token", 7, time.Now().Add(time.Hour)); err != nil && !errors.Is(err, gorm.ErrDryRunModeUnsupported) {
		t.Fatal(err)
	}
	if len(recorder.sql) != 2 {
		t.Fatalf("ожидалось 2 запроса, получено %d: %v", len(recorder.sql), recorder.sql)
	}
	cleanup, insert := recorder.sql[0], recorder.sql[1]
	if !strings.HasPrefix(cleanup, `DELETE FROM "sessions" WHERE expires_at <`) || strings.Contains(cleanup, "user_id") {
		t.Errorf("уборка должна удалять истёкшие сессии всех сотрудников:\n%s", cleanup)
	}
	if !strings.HasPrefix(insert, `INSERT INTO "sessions"`) {
		t.Errorf("второй запрос — вставка сессии:\n%s", insert)
	}
}

// Удаление сотрудника, за которым коды маркировки, — *MarkingCodesHeldError с их числом, ничего не изменено: логист —
// принятые (строкой, старым кодом — целой передачей; роль ему уже сменили — тоже) и ждущие импортёра; импортёр —
// принятые, в обороте и ждущие клиента. Всё передано дальше — удаляются, ждущая логиста строка отклоняется.
func TestDeleteUserMarkingCodesHeld(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	heir, client := f.user("heir", "", RoleAdmin), f.user("client", "", RoleClient)
	cargo, importer := f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	a, b := f.order(client.ID, true, map[int]int{5: 2, 6: 1}), f.order(client.ID, true, map[int]int{5: 1})
	must(repo.db.Model(&MarkingFile{}).Where("id = ?", a.ID).Update("client_id", client.ID).Error)
	state := func() string {
		t.Helper()
		var out string
		must(repo.db.Raw(`SELECT string_agg(x, chr(10) ORDER BY x) FROM (
			SELECT u::text AS x FROM users u WHERE id IN @users
			UNION ALL SELECT m::text FROM marking_files m WHERE id IN @files
			UNION ALL SELECT c::text FROM marking_codes c WHERE file_id IN @files
			UNION ALL SELECT s::text FROM marking_shipments s WHERE client_id IN @users
			UNION ALL SELECT i::text FROM marking_importer_shipments i WHERE cargo_id IN @users
			UNION ALL SELECT o::text FROM marking_importer_operations o WHERE importer_id IN @users
			UNION ALL SELECT k::text FROM marking_client_shipments k WHERE importer_id IN @users) AS t`,
			map[string]any{"users": f.users, "files": []int64{a.ID, b.ID}}).Scan(&out).Error)
		return out
	}
	refused := func(name string, id, want int64) {
		t.Helper()
		before := state()
		_, err := repo.DeleteUser(ctx, id, heir.ID)
		var held *MarkingCodesHeldError
		if !errors.As(err, &held) || held.Count != want {
			t.Fatalf("%s: %v, ждали отказ с %d", name, err, want)
		}
		if after := state(); after != before {
			t.Errorf("%s: изменено\nбыло  %s\nстало %s", name, before, after)
		}
	}

	s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 2), item(a.ID, 6, 1))
	must(repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(a.ID, 5), true, ""))
	refused("приняты строкой, другая ждёт", cargo.ID, 2)
	old := f.ship(client.ID, cargo.ID, item(b.ID, 5, 1))
	must(repo.db.Exec(`UPDATE marking_shipments SET status = 'accepted', decided_at = now() WHERE id = ?`, old).Error)
	refused("и старым кодом", cargo.ID, 3)
	must(repo.db.Exec(`UPDATE users SET role = ? WHERE id = ?`, RoleInvoicer, cargo.ID).Error)
	refused("уже не логист", cargo.ID, 3)
	must(repo.db.Exec(`UPDATE users SET role = ? WHERE id = ?`, RoleCargo, cargo.ID).Error)
	must(repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(a.ID, 6), false, "брак")) // пока ждёт — импортёру не отправить
	sent := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 2), item(b.ID, 5, 1))
	f.ship(client.ID, cargo.ID, item(a.ID, 6, 1))
	refused("ждут импортёра", cargo.ID, 3)

	must(repo.AcceptMarkingImporterShipment(ctx, sent, importer.ID, 0, nil, ""))
	refused("приняты импортёром", importer.ID, 3)
	f.operate(importer.ID, MarkingOperationCirculate, item(a.ID, 5, 2), item(b.ID, 5, 1))
	refused("в обороте", importer.ID, 3)
	f.operate(importer.ID, MarkingOperationHandover, item(b.ID, 5, 1)) // клиента у заказа нет — сразу у клиента
	refused("часть у клиента без накладной", importer.ID, 2)
	first := f.handOver(importer.ID, item(a.ID, 5, 1))
	refused("часть ждёт клиента", importer.ID, 2)
	must(repo.AcceptMarkingClientShipment(ctx, first, client.ID, 0, nil, ""))
	second := f.handOver(importer.ID, item(a.ID, 5, 1))
	refused("последний ждёт клиента", importer.ID, 1)
	must(repo.AcceptMarkingClientShipment(ctx, second, client.ID, 0, nil, ""))

	for name, id := range map[string]int64{"логист": cargo.ID, "импортёр": importer.ID} {
		if _, err := repo.DeleteUser(ctx, id, heir.ID); err != nil {
			t.Errorf("%s, всё передано дальше: %v", name, err)
		}
	}
	if got := f.shipped(a.ID, 6); !slices.Equal(got, []int64{0}) {
		t.Errorf("ждущая строка удалённого логиста: %v", got)
	}
}

// Смена роли, когда за сотрудником коды маркировки, — *MarkingCodesHeldError с их числом, ничего не изменено (и ждущая
// его накладная); отключить можно. Кодов за ним нет — роль меняется, ждущие его приёмки отклоняет система.
func TestUpdateUserRoleMarkingCodesHeld(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, idle := f.user("client", "", RoleClient), f.user("idle", "", RoleCargo)
	cargo, importer := f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	a := f.order(client.ID, true, map[int]int{5: 2, 6: 3})
	if err := repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(a.ID, 5, 2)), cargo.ID); err != nil {
		t.Fatal(err)
	}
	waiting, own := f.ship(client.ID, idle.ID, item(a.ID, 6, 1)), f.ship(client.ID, cargo.ID, item(a.ID, 6, 1))
	refused := func(name string, id, want int64) {
		t.Helper()
		before, _ := repo.UserByID(ctx, id)
		_, err := repo.UpdateUser(ctx, id, map[string]any{"role": RoleInvoicer, "name": "Другое имя"})
		var held *MarkingCodesHeldError
		if !errors.As(err, &held) || held.Count != want {
			t.Errorf("%s: %v, ждали отказ с %d", name, err, want)
		}
		if after, err := repo.UserByID(ctx, id); err != nil || after.Role != before.Role || after.Name != before.Name || f.shipment(own).Status != MarkingShipmentSent {
			t.Errorf("%s: изменено: %+v, %v", name, after, err)
		}
	}
	refused("клиент", client.ID, 3) // свободный и два ждущих логистов
	refused("логист", cargo.ID, 2)
	if _, err := repo.UpdateUser(ctx, idle.ID, map[string]any{"role": RoleInvoicer}); err != nil {
		t.Errorf("кодов за логистом нет: %v", err)
	}
	if got := f.shipment(waiting); got.Status != MarkingShipmentRejected || got.Note != "Сотрудник больше не логистика" || !got.RejectedBySystem {
		t.Errorf("ждущая бывшего логиста: %+v", got)
	}
	if err := repo.RejectMarkingShipment(ctx, own, cargo.ID, "брак"); err != nil {
		t.Fatal(err)
	}
	s := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 2))
	if err := repo.AcceptMarkingImporterShipment(ctx, s, importer.ID, 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.UpdateUser(ctx, importer.ID, map[string]any{"role": RoleInvoicer}); !errors.As(err, new(*MarkingCodesHeldError)) {
		t.Errorf("импортёр: %v", err)
	}
	if got, err := repo.UpdateUser(ctx, importer.ID, map[string]any{"disabled_at": time.Now()}); err != nil || got.DisabledAt == nil {
		t.Errorf("отключение импортёра: %+v, %v", got, err)
	}
}

// Удаление владельца кодов заказа (markingHolder), — отказ с числом неотправленных и ждущих логиста кодов: свой заказ
// клиента, заказ сотрудника, открытый клиенту, и заказ поставщика без клиента. Принятые логистом, закрытый заказ
// сотрудника и заказ поставщика, который дальше ведёт клиент, не мешают; наследник потом удаляется.
func TestDeleteUserMarkingCodesHolder(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	heir, heir2, staff := f.user("heir", "", RoleAdmin), f.user("heir2", "", RoleAdmin), f.user("staff", "", RoleInvoicer)
	client, client2, idle := f.user("client", "", RoleClient), f.user("client2", "", RoleClient), f.user("idle", "", RoleClient)
	supplier, cargo := f.user("supplier", "", RoleSupplier), f.user("cargo", "", RoleCargo)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	remove := func(name string, id, heir, want int64) { // want — кодов в отказе, 0 — удаляется
		t.Helper()
		_, err := repo.DeleteUser(ctx, id, heir)
		var held *MarkingCodesHeldError
		if want == 0 && err != nil || want > 0 && (!errors.As(err, &held) || held.Count != want) {
			t.Fatalf("%s: %v, ждали отказ с %d (0 — удалён)", name, err, want)
		}
	}

	own := f.order(client.ID, false, map[int]int{5: 2, 6: 1})
	remove("свой заказ, не открыт", client.ID, heir.ID, 3)
	f.setOpened(own.ID, true)
	s := f.ship(client.ID, cargo.ID, item(own.ID, 5, 2))
	remove("часть ждёт логиста", client.ID, heir.ID, 3)
	must(repo.AcceptMarkingShipment(ctx, s, cargo.ID))
	remove("часть принята", client.ID, heir.ID, 1)
	must(repo.RejectMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(own.ID, 6, 1)), cargo.ID, "брак"))
	remove("логист отказал", client.ID, heir.ID, 1)
	must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(own.ID, 6, 1)), cargo.ID))

	byStaff := f.order(staff.ID, true, map[int]int{5: 2, 6: 1})
	f.setClient(byStaff.ID, client.ID)
	remove("заказ сотрудника открыт", client.ID, heir.ID, 3)
	s = f.ship(client.ID, cargo.ID, item(byStaff.ID, 5, 2), item(byStaff.ID, 6, 1))
	f.setOpened(byStaff.ID, false)
	remove("заказ сотрудника, всё ждёт логиста", client.ID, heir.ID, 3)
	must(repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(byStaff.ID, 5), true, ""))
	remove("заказ сотрудника, принята строка", client.ID, heir.ID, 1)
	must(repo.AcceptMarkingShipment(ctx, s, cargo.ID))
	remove("всё принято логистом", client.ID, heir.ID, 0)

	f.setClient(f.order(staff.ID, false, map[int]int{5: 1}).ID, idle.ID)
	remove("заказ сотрудника не открыт", idle.ID, heir.ID, 0)

	bySupplier := f.order(supplier.ID, true, map[int]int{5: 2})
	waiting := f.ship(supplier.ID, cargo.ID, item(bySupplier.ID, 5, 1))
	remove("заказ поставщика без клиента", supplier.ID, heir.ID, 2)
	f.setClient(bySupplier.ID, staff.ID)
	remove("клиент заказа — уже не клиент", supplier.ID, heir.ID, 2)
	f.setClient(bySupplier.ID, client2.ID)
	remove("заказ поставщика с клиентом", supplier.ID, heir.ID, 0)
	remove("наследник", heir.ID, heir2.ID, 0)
	remove("ждущую передачу отправил удалённый поставщик", client2.ID, heir2.ID, 2)
	must(repo.RejectMarkingShipment(ctx, waiting, cargo.ID, "брак"))
	remove("клиент заказа удалённого поставщика", client2.ID, heir2.ID, 2)
}

// Удаление клиента одновременно с отправкой логисту, отказом логиста, отзывом передачи и выдачей кодов — без взаимной
// блокировки. Код всё время за клиентом: удаление — отказ. Выдача кодов: либо раньше — отказ, либо клиент уже удалён и
// коды — в заказе наследника.
func TestDeleteUserConcurrentMarkingHolder(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	heir, cargo := f.user("heir", "", RoleAdmin), f.user("cargo", "", RoleCargo)
	refused := 0
	for i := range 40 {
		client := f.user(fmt.Sprintf("client%d", i), "", RoleClient)
		rows := map[int]int{5: 1}
		if i%4 == 3 {
			rows = nil
		}
		o := f.order(client.ID, true, rows)
		var act func() error
		switch i % 4 {
		case 0:
			act = func() error {
				_, err := f.repo.CreateMarkingShipment(f.ctx, client.ID, cargo.ID, "", []MarkingShipmentItem{item(o.ID, 5, 1)})
				return err
			}
		case 1:
			s := f.ship(client.ID, cargo.ID, item(o.ID, 5, 1))
			act = func() error { return f.repo.RejectMarkingShipment(f.ctx, s, cargo.ID, "брак") }
		case 2:
			s := f.ship(client.ID, cargo.ID, item(o.ID, 5, 1))
			act = func() error {
				_, err := f.repo.RecallMarkingShipmentRows(f.ctx, s, client.ID, rowsOf(o.ID, 5))
				return err
			}
		default:
			file, err := f.repo.MarkingFile(f.ctx, o.ID)
			if err != nil {
				t.Fatal(err)
			}
			act = func() error {
				return f.repo.SaveMarkingStages(f.ctx, &file, file.UpdatedAt, nil, []MarkingCode{{FileID: o.ID, SourceRow: 5, Code: fmt.Sprintf("issue-%s-%d", f.suffix, i)}})
			}
		}
		errs := together(t, act, func() error { _, err := f.repo.DeleteUser(f.ctx, client.ID, heir.ID); return err })
		var held *MarkingCodesHeldError
		switch {
		case errs[0] == nil && errors.As(errs[1], &held) && held.Count == 1:
			refused++
		case errs[0] == nil && errs[1] == nil && i%4 == 3:
		default:
			t.Fatalf("вид %d: действие %v, удаление %v", i%4, errs[0], errs[1])
		}
	}
	t.Logf("отказов в удалении: %d из 40", refused)
}

// Коды, унаследованные администратором от удалённых раньше логиста и импортёра, удалить его не мешают, а принятые им
// самим (был логистом) — мешают.
func TestDeleteUserMarkingCodesInherited(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	heir, heir2, client := f.user("heir", "", RoleAdmin), f.user("heir2", "", RoleAdmin), f.user("client", "", RoleClient)
	cargo, importer := f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	a := f.order(client.ID, true, map[int]int{5: 3})
	inherited := f.ship(client.ID, cargo.ID, item(a.ID, 5, 2))
	must(repo.AcceptMarkingShipment(ctx, inherited, cargo.ID))
	sent := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 1))
	must(repo.AcceptMarkingImporterShipment(ctx, sent, importer.ID, 0, nil, ""))
	own := f.ship(client.ID, cargo.ID, item(a.ID, 5, 1))
	must(repo.AcceptMarkingShipment(ctx, own, cargo.ID))
	// Так передачи переписывало удаление до запрета: один код — у удалённого логиста, один — у удалённого импортёра.
	must(repo.db.Exec(`UPDATE marking_shipments SET cargo_id = ?, cargo_deleted_name = 'Логист' WHERE id = ?`, heir.ID, inherited).Error)
	must(repo.db.Exec(`UPDATE marking_importer_shipments SET cargo_id = ?, cargo_deleted_name = 'Логист', importer_id = ?, importer_deleted_name = 'Импортёр' WHERE id = ?`,
		heir.ID, heir.ID, sent).Error)
	must(repo.db.Exec(`UPDATE marking_shipments SET cargo_id = ? WHERE id = ?`, heir.ID, own).Error)

	_, err := repo.DeleteUser(ctx, heir.ID, heir2.ID)
	var held *MarkingCodesHeldError
	if !errors.As(err, &held) || held.Count != 1 {
		t.Fatalf("свой код и унаследованные: %v, ждали отказ с 1", err)
	}
	must(repo.db.Exec(`UPDATE marking_shipments SET cargo_deleted_name = 'Логист' WHERE id = ?`, own).Error)
	if _, err := repo.DeleteUser(ctx, heir.ID, heir2.ID); err != nil {
		t.Errorf("только унаследованные: %v", err)
	}
}

// Удаление логиста или импортёра одновременно с его приёмкой: либо принято и удалить нельзя, либо удалён и приёмка не
// прошла, код — у отправителя; принятых кодов за удалённым не остаётся.
func TestDeleteUserConcurrentMarkingAccept(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	f.cleanImporterShipments()
	heir, client, cargo := f.user("heir", "", RoleAdmin), f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	accepted := 0
	for i := range 40 {
		o := f.order(client.ID, true, map[int]int{5: 1})
		var id int64
		var user User
		accept, codes := f.repo.AcceptMarkingShipment, f.shipped
		if i%2 == 0 {
			user = f.user(fmt.Sprintf("cargo%d", i), "", RoleCargo)
			id = f.ship(client.ID, user.ID, item(o.ID, 5, 1))
		} else {
			user = f.user(fmt.Sprintf("importer%d", i), "", RoleImporter)
			if err := f.repo.AcceptMarkingShipment(f.ctx, f.ship(client.ID, cargo.ID, item(o.ID, 5, 1)), cargo.ID); err != nil {
				t.Fatal(err)
			}
			id = f.shipImporter(cargo.ID, user.ID, item(o.ID, 5, 1))
			codes = f.toImporter
			accept = func(ctx context.Context, id, importer int64) error {
				return f.repo.AcceptMarkingImporterShipment(ctx, id, importer, 0, nil, "")
			}
		}
		errs := together(t,
			func() error { return accept(f.ctx, id, user.ID) },
			func() error { _, err := f.repo.DeleteUser(f.ctx, user.ID, heir.ID); return err })
		want := int64(0)
		var held *MarkingCodesHeldError
		switch {
		case errs[0] == nil && errors.As(errs[1], &held) && held.Count == 1:
			accepted++
			want = id
		case errs[1] == nil && (errors.Is(errs[0], ErrNotFound) || errors.Is(errs[0], ErrMarkingShipmentDecided)):
		default:
			t.Fatalf("ровно одно должно пройти: приёмка %v, удаление %v", errs[0], errs[1])
		}
		if got := codes(o.ID, 5); !slices.Equal(got, []int64{want}) {
			t.Errorf("код: %v, ждали %d (%v)", got, want, errs)
		}
	}
	t.Logf("приёмка первой: %d из 40", accepted)
}

// На настоящей базе (TEST_DATABASE_URL, иначе тест пропускается): вход одного сотрудника удаляет
// истёкшую сессию другого, живая сессия другого остаётся.
func TestCreateSessionRemovesExpiredSessionOfOtherUser(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL не задан")
	}
	repo, err := Open(url)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	suffix := time.Now().Format("20060102150405.000000000")
	other, err := repo.CreateUser(ctx, "session-other-"+suffix+"@test.kz", "hash")
	if err != nil {
		t.Fatal(err)
	}
	defer repo.db.Exec("DELETE FROM users WHERE id = ?", other.ID)
	me, err := repo.CreateUser(ctx, "session-me-"+suffix+"@test.kz", "hash")
	if err != nil {
		t.Fatal(err)
	}
	defer repo.db.Exec("DELETE FROM users WHERE id = ?", me.ID)

	expired := Session{TokenHash: hashToken("expired-" + suffix), UserID: other.ID, ExpiresAt: time.Now().UTC().Add(-time.Hour)}
	alive := Session{TokenHash: hashToken("alive-" + suffix), UserID: other.ID, ExpiresAt: time.Now().UTC().Add(time.Hour)}
	if err := repo.db.Create(&expired).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.db.Create(&alive).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.CreateSession(ctx, "new-"+suffix, me.ID, time.Now().UTC().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}

	var count int64
	repo.db.Model(&Session{}).Where("id = ?", expired.ID).Count(&count)
	if count != 0 {
		t.Error("истёкшая сессия другого сотрудника должна быть удалена")
	}
	if user, err := repo.UserBySessionToken(ctx, "alive-"+suffix); err != nil || user.ID != other.ID {
		t.Errorf("живая сессия другого сотрудника должна остаться: %+v %v", user, err)
	}
	if user, err := repo.UserBySessionToken(ctx, "new-"+suffix); err != nil || user.ID != me.ID {
		t.Errorf("новая сессия не находится: %+v %v", user, err)
	}
}

// Смену роли держат только коды, которыми сотрудник распоряжается в старой роли и потеряет в новой: логист с принятыми,
// клиент с заказом — отказ с их числом, роль прежняя. Коды прежней роли, которую ему возвращают, и свой заказ поставщика,
// ставшего клиентом (и наоборот), не мешают и остаются за ним. Удалить нельзя ни до, ни после.
func TestUpdateUserRoleKeepsMarkingCodes(t *testing.T) {
	for _, tc := range []struct {
		name          string
		from, now, to string // роль, в которой получил коды; роль перед сменой (прямым SQL); новая
		staffOrder    bool   // заказ для него создал сотрудник
		refused       bool
	}{
		{"логист с принятыми", RoleCargo, RoleCargo, RoleInvoicer, false, true},
		{"был логистом, снова логист", RoleCargo, RoleInvoicer, RoleCargo, false, false},
		{"поставщик со своим заказом — клиент", RoleSupplier, RoleSupplier, RoleClient, false, false},
		{"клиент со своим заказом — поставщик", RoleClient, RoleClient, RoleSupplier, false, false},
		{"клиент со своим заказом — переводчик", RoleClient, RoleClient, RoleTranslator, false, true},
		{"клиент заказа сотрудника — переводчик", RoleClient, RoleClient, RoleTranslator, true, true},
		{"клиент заказа сотрудника — поставщик, заказ не его", RoleClient, RoleClient, RoleSupplier, true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newShipmentsFixture(t)
			repo, ctx := f.repo, f.ctx
			heir, staff, client := f.user("heir", "", RoleAdmin), f.user("staff", "", RoleModerator), f.user("client", "", RoleClient)
			user, cargo := f.user("user", "", tc.from), f.user("cargo", "", RoleCargo)
			author := user.ID
			switch {
			case tc.from == RoleCargo:
				author = client.ID
			case tc.staffOrder:
				author = staff.ID
			}
			o := f.order(author, true, map[int]int{5: 2})
			if tc.staffOrder {
				f.setClient(o.ID, user.ID)
			}
			if tc.from == RoleCargo {
				if err := repo.AcceptMarkingShipment(ctx, f.ship(client.ID, user.ID, item(o.ID, 5, 2)), user.ID); err != nil {
					t.Fatal(err)
				}
			}
			if err := repo.db.Exec(`UPDATE users SET role = ? WHERE id = ?`, tc.now, user.ID).Error; err != nil {
				t.Fatal(err)
			}
			held := func(name string, err error) {
				t.Helper()
				var held *MarkingCodesHeldError
				if !errors.As(err, &held) || held.Count != 2 {
					t.Fatalf("%s: %v, ждали отказ с 2", name, err)
				}
			}
			_, err := repo.DeleteUser(ctx, user.ID, heir.ID)
			held("удаление до смены роли", err)
			codes, want := f.codesState(o.ID, 5), tc.to
			_, err = repo.UpdateUser(ctx, user.ID, map[string]any{"role": tc.to})
			if tc.refused {
				want = tc.now
				held("смена роли", err)
			} else if err != nil {
				t.Fatalf("смена роли: %v", err)
			}
			if got, err := repo.UserByID(ctx, user.ID); err != nil || got.Role != want || f.codesState(o.ID, 5) != codes {
				t.Errorf("роль %q, ждали %q; коды %s, были %s; %v", got.Role, want, f.codesState(o.ID, 5), codes, err)
			}
			_, err = repo.DeleteUser(ctx, user.ID, heir.ID)
			held("удаление после", err)
			switch { // сменили — распоряжается кодами по-прежнему
			case tc.refused:
			case tc.to == RoleCargo:
				if got := f.cargoStock(user.ID, o.ID)[5]; got != [3]int{2, 0, 0} {
					t.Errorf("склад логиста: %v", got)
				}
			default:
				f.ship(user.ID, cargo.ID, item(o.ID, 5, 2))
			}
		})
	}
}
