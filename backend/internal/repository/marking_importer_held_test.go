package repository

import (
	"testing"
	"time"
)

// Коды на складе импортёра, с которыми осталось работать: принятые от логиста и ещё не переданные клиенту, в обороте или нет. Ждущие и отклонённые
// накладные логиста, чужие коды и переданные клиенту (ждут его, приняты или накладной нет) — не в счёт, отклонённые клиентом — снова в счёте.
// Отключение счёта не меняет; сейчас не импортёр или накладные удалённого (importer_deleted_name) — 0.
func TestMarkingImporterHeld(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient).ID, f.user("cargo", "", RoleCargo).ID
	importer, other := f.user("importer", "", RoleImporter).ID, f.user("other", "", RoleImporter).ID
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	held := func(name string, user, want int64) {
		t.Helper()
		if got, err := repo.MarkingImporterHeld(ctx, user); err != nil || got != want {
			t.Errorf("%s: %d %v, ждали %d", name, got, err, want)
		}
	}
	// arrive — накладная логиста импортёру user, принятая им.
	arrive := func(user int64, items ...MarkingShipmentItem) {
		t.Helper()
		must(repo.AcceptMarkingImporterShipment(ctx, f.shipImporter(cargo, user, items...), user, 0, nil, ""))
	}

	a, b := f.order(client, true, map[int]int{5: 6, 6: 2}), f.order(client, true, map[int]int{5: 2}) // у b клиента нет
	f.setClient(a.ID, client)
	must(repo.AcceptMarkingShipment(ctx, f.ship(client, cargo, item(a.ID, 5, 6), item(a.ID, 6, 2), item(b.ID, 5, 2)), cargo))
	held("склад пуст", importer, 0)

	first := f.shipImporter(cargo, importer, item(a.ID, 5, 4))
	held("накладная ждёт", importer, 0)
	must(repo.AcceptMarkingImporterShipment(ctx, first, importer, 0, nil, ""))
	held("накладная принята", importer, 4)
	must(repo.RejectMarkingImporterShipment(ctx, f.shipImporter(cargo, importer, item(a.ID, 6, 2)), importer, 0, "брак"))
	held("ещё одна отклонена", importer, 4)
	f.shipImporter(cargo, importer, item(a.ID, 6, 2))
	held("ещё одна ждёт", importer, 4)
	arrive(other, item(a.ID, 5, 1))
	held("чужая накладная", importer, 4)
	held("другой импортёр", other, 1)

	f.operate(importer, MarkingOperationCirculate, item(a.ID, 5, 3))
	held("часть в обороте", importer, 4)
	bill := f.handOver(importer, item(a.ID, 5, 2))
	held("часть ждёт клиента", importer, 2)
	must(repo.AcceptMarkingClientShipment(ctx, bill, client, 0, nil, ""))
	held("клиент принял", importer, 2)
	must(repo.RejectMarkingClientShipment(ctx, f.handOver(importer, item(a.ID, 5, 1)), client, 0, "брак"))
	held("клиент отклонил", importer, 2)

	f.operate(other, MarkingOperationCirculate, item(a.ID, 5, 1))
	last := f.handOver(other, item(a.ID, 5, 1))
	held("все коды ждут клиента", other, 0)
	must(repo.RejectMarkingClientShipment(ctx, last, client, 0, "брак"))
	held("клиент отклонил все", other, 1)

	arrive(importer, item(b.ID, 5, 2))
	held("второй заказ", importer, 4)
	f.operate(importer, MarkingOperationCirculate, item(b.ID, 5, 1))
	f.operate(importer, MarkingOperationHandover, item(b.ID, 5, 1))
	held("передан без накладной клиенту", importer, 3)

	set := func(column string, value any) {
		t.Helper()
		must(repo.db.Model(&User{}).Where("id = ?", importer).Update(column, value).Error)
	}
	set("disabled_at", time.Now())
	held("отключён", importer, 3)
	set("role", RoleInvoicer)
	held("отключён и уже не импортёр", importer, 0)
	set("role", RoleImporter)
	held("снова импортёр", importer, 3)
	must(repo.db.Exec(`UPDATE marking_importer_shipments SET importer_deleted_name = 'Удалённый' WHERE importer_id = ?`, importer).Error)
	held("накладные достались от удалённого", importer, 0)
	held("другой импортёр прежний", other, 1)
	held("не импортёр", client, 0)
	held("нет такого", -1, 0)
}
