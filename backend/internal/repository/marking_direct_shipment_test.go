package repository

import (
	"errors"
	"testing"
)

// Без логистики: коды сразу у импортёра (обе записи приняты, номер накладной — в DirectID), дальше — в оборот и клиенту, как
// обычно. Отмена, пока не в обороте, возвращает коды заказу и удаляет обе записи; после ввода в оборот — отказ. Чужой заказ,
// нехватка и не импортёр — отказ без записи. Пока коды у импортёра, его не удалить; после — накладная остаётся «Без логистики».
func TestMarkingDirectShipment(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	heir, client, other := f.user("heir", "", RoleAdmin), f.user("client", "", RoleClient), f.user("other", "", RoleClient)
	importer, stranger, cargo := f.user("importer", "", RoleImporter), f.user("stranger", "", RoleImporter), f.user("cargo", "", RoleCargo)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	a := f.order(importer.ID, true, map[int]int{5: 3, 6: 2})
	f.setClient(a.ID, client.ID)
	count := func() (n int64) {
		t.Helper()
		must(repo.db.Raw(`SELECT (SELECT count(*) FROM marking_shipments WHERE client_id = ?) * 100
			+ (SELECT count(*) FROM marking_importer_shipments WHERE importer_id = ?)`, client.ID, importer.ID).Scan(&n).Error)
		return n
	}
	free := f.codesState(a.ID, 5, 6)
	for name, c := range map[string]struct {
		client, to int64
		count      int
		want       error
	}{
		"нехватка": {client.ID, importer.ID, 4, ErrMarkingStockShort}, "чужой заказ": {other.ID, importer.ID, 1, ErrMarkingStockShort},
		"логисту": {client.ID, cargo.ID, 1, ErrMarkingImporterGone},
	} {
		err := f.guarded(func() error {
			_, err := repo.CreateMarkingDirectShipment(ctx, c.client, c.to, "", []MarkingShipmentItem{item(a.ID, 5, c.count)})
			return err
		})
		if !errors.Is(err, c.want) || count() != 0 || f.codesState(a.ID, 5, 6) != free {
			t.Errorf("%s: %v, записей %d, коды %s", name, err, count(), f.codesState(a.ID, 5, 6))
		}
	}

	send := func() (MarkingShipment, int64) {
		t.Helper()
		id, err := repo.CreateMarkingDirectShipment(ctx, client.ID, importer.ID, "", []MarkingShipmentItem{item(a.ID, 5, 2), item(a.ID, 6, 2)})
		must(err)
		got := f.shipment(id)
		if got.DirectID == nil || got.Status != MarkingShipmentAccepted || got.DecidedAt == nil || got.CargoName != MarkingNoCargo || got.CargoDeleted || got.CodeCount != 4 {
			t.Fatalf("передача: %+v", got)
		}
		for _, row := range f.shipmentItems(id) {
			if row.Status != MarkingShipmentAccepted || row.DecidedAt == nil {
				t.Errorf("строка не принята: %+v", row)
			}
		}
		return got, *got.DirectID
	}
	sent, bill := send()
	if got := f.importerShipment(bill); !got.Direct || !got.Undoable || got.Status != MarkingShipmentAccepted || got.CargoName != MarkingNoCargo || got.CodeCount != 4 {
		t.Errorf("накладная: %+v", got)
	}
	if got := f.codePaths(a.ID)[5]; got.Shipped != 2 || got.Accepted != 2 || got.Importer != 2 || got.Circulated != 0 {
		t.Errorf("путь кодов: %+v", got)
	}
	if err := f.guarded(func() error { _, err := repo.UndoMarkingImporterShipment(ctx, bill, stranger.ID); return err }); !errors.Is(err, ErrNotFound) {
		t.Errorf("чужая отмена: %v", err)
	}
	if deleted, err := repo.UndoMarkingImporterShipment(ctx, bill, importer.ID); !deleted || err != nil || count() != 0 || f.codesState(a.ID, 5, 6) != free {
		t.Errorf("отмена: %v %v, записей %d, коды %s", deleted, err, count(), f.codesState(a.ID, 5, 6))
	}

	sent, bill = send()
	both := []MarkingShipmentItem{item(a.ID, 5, 2), item(a.ID, 6, 2)}
	f.operate(importer.ID, MarkingOperationCirculate, both...)
	before := f.codesState(a.ID, 5, 6)
	if deleted, err := repo.UndoMarkingImporterShipment(ctx, bill, importer.ID); deleted || !errors.Is(err, ErrMarkingShipmentCirculated) || f.codesState(a.ID, 5, 6) != before {
		t.Errorf("отмена после оборота: %v %v", deleted, err)
	}
	var held *MarkingCodesHeldError
	if err := f.guarded(func() error { _, err := repo.DeleteUser(ctx, importer.ID, heir.ID); return err }); !errors.As(err, &held) {
		t.Errorf("удаление с кодами: %v", err)
	}
	f.operate(importer.ID, MarkingOperationHandover, both...)
	list, err := repo.MarkingClientShipments(ctx, client.ID, false)
	if err != nil || len(list) != 1 || list[0].CodeCount != 4 {
		t.Fatalf("накладная клиенту: %+v, %v", list, err)
	}
	must(repo.AcceptMarkingClientShipment(ctx, list[0].ID, client.ID, 0, nil, ""))
	if got := f.codePaths(a.ID)[5].Handed; got != 2 {
		t.Errorf("у клиента %d", got)
	}
	// Строка 5 отправлена не вся: остаток держит клиента заказа, а не импортёра.
	_, err = repo.DeleteUser(ctx, importer.ID, heir.ID)
	must(err)
	if got := f.shipment(sent.ID); got.CargoName != MarkingNoCargo || got.CargoDeleted || got.DirectID == nil {
		t.Errorf("после удаления импортёра: %+v", got)
	}
}

// Один ключ запроса — одна отправка: повтор без логистики и та же отправка логистике отклонены, лишней накладной импортёру нет.
// Накладная из двух заказов возвращается в оба.
func TestMarkingDirectShipmentKeyAndOrders(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, importer, cargo := f.user("client", "", RoleClient), f.user("importer", "", RoleImporter), f.user("cargo", "", RoleCargo)
	a, b := f.order(importer.ID, true, map[int]int{5: 3}), f.order(importer.ID, true, map[int]int{5: 2})
	f.setClient(a.ID, client.ID)
	f.setClient(b.ID, client.ID)
	freeA, freeB := f.codesState(a.ID, 5), f.codesState(b.ID, 5)
	id, err := repo.CreateMarkingDirectShipment(ctx, client.ID, importer.ID, "key-1", []MarkingShipmentItem{item(a.ID, 5, 2), item(b.ID, 5, 2)})
	if err != nil {
		t.Fatal(err)
	}
	sentA := f.codesState(a.ID, 5)
	for name, send := range map[string]func() (int64, error){
		"повтор": func() (int64, error) {
			return repo.CreateMarkingDirectShipment(ctx, client.ID, importer.ID, "key-1", []MarkingShipmentItem{item(a.ID, 5, 1)})
		},
		"логистике": func() (int64, error) {
			return repo.CreateMarkingShipment(ctx, client.ID, cargo.ID, "key-1", []MarkingShipmentItem{item(a.ID, 5, 1)})
		},
	} {
		if err := f.guarded(func() error { _, err := send(); return err }); !errors.Is(err, ErrMarkingShipmentKeyTaken) || f.codesState(a.ID, 5) != sentA {
			t.Errorf("%s: %v", name, err)
		}
	}
	var bills int64
	if err := repo.db.Raw("SELECT count(*) FROM marking_importer_shipments WHERE importer_id = ?", importer.ID).Scan(&bills).Error; err != nil || bills != 1 {
		t.Errorf("накладных импортёру %d, %v", bills, err)
	}
	if deleted, err := repo.UndoMarkingImporterShipment(ctx, *f.shipment(id).DirectID, importer.ID); !deleted || err != nil || f.codesState(a.ID, 5) != freeA || f.codesState(b.ID, 5) != freeB {
		t.Errorf("отмена: %v %v", deleted, err)
	}
}

// Отмена одновременно с вводом в оборот: что-то одно, коды и записи не расходятся; одну строку двумя отправками — дважды не отправить.
func TestMarkingDirectShipmentConcurrent(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	f.cleanClientShipments()
	client, importer := f.user("client", "", RoleClient), f.user("importer", "", RoleImporter)
	for range 15 {
		o := f.order(importer.ID, true, map[int]int{5: 2})
		f.setClient(o.ID, client.ID)
		var ids [2]int64
		send := func(i int) func() error {
			return func() (err error) {
				ids[i], err = f.repo.CreateMarkingDirectShipment(f.ctx, client.ID, importer.ID, "", []MarkingShipmentItem{item(o.ID, 5, 2)})
				return err
			}
		}
		errs := together(t, send(0), send(1))
		if (errs[0] == nil) == (errs[1] == nil) || !errors.Is(errors.Join(errs...), ErrMarkingStockShort) {
			t.Fatalf("две отправки: %v", errs)
		}
		bill := *f.shipment(max(ids[0], ids[1])).DirectID
		errs = together(t, func() error { _, err := f.repo.UndoMarkingImporterShipment(f.ctx, bill, importer.ID); return err }, func() error {
			_, err := f.repo.CreateMarkingImporterOperation(f.ctx, importer.ID, MarkingOperationCirculate, bill, "", []MarkingShipmentItem{item(o.ID, 5, 2)}, nil, nil)
			return err
		})
		path := f.codePaths(o.ID)[5]
		if !(errs[0] == nil && errors.Is(errs[1], ErrMarkingStockShort) && path.Shipped == 0 ||
			errs[1] == nil && errors.Is(errs[0], ErrMarkingShipmentCirculated) && path.Circulated == 2) {
			t.Fatalf("отмена и ввод в оборот: %v, %+v", errs, path)
		}
	}
}

// Direct хода работы — строк, все коды которых ушли импортёру без логистики: часть строки, отправка логистике и коды логиста — не
// в счёт; отмена — снова 0.
func TestMarkingRowsProgressDirect(t *testing.T) {
	f := newShipmentsFixture(t)
	client, importer, cargo := f.user("client", "", RoleClient), f.user("importer", "", RoleImporter), f.user("cargo", "", RoleCargo)
	o := f.order(importer.ID, true, map[int]int{5: 3, 6: 2, 7: 1})
	f.setClient(o.ID, client.ID)
	check := func(name string, cargoID int64, want MarkingRowsProgress) {
		t.Helper()
		if got, err := f.repo.MarkingRowsProgress(f.ctx, []int64{o.ID}, cargoID); err != nil || got[o.ID] != want {
			t.Errorf("%s: %+v, %v; ждали %+v", name, got[o.ID], err, want)
		}
	}
	direct := func(items ...MarkingShipmentItem) int64 {
		t.Helper()
		id, err := f.repo.CreateMarkingDirectShipment(f.ctx, client.ID, importer.ID, "", items)
		if err != nil {
			t.Fatal(err)
		}
		return *f.shipment(id).DirectID
	}
	f.ship(client.ID, cargo.ID, item(o.ID, 7, 1))
	check("через логиста", 0, MarkingRowsProgress{Shipped: 1})
	direct(item(o.ID, 5, 2))
	check("часть строки", 0, MarkingRowsProgress{Shipped: 1, ShippedPart: 1, AcceptedPart: 1, ImporterPart: 1})
	bill := direct(item(o.ID, 5, 1), item(o.ID, 6, 2))
	check("две строки целиком", 0, MarkingRowsProgress{Shipped: 3, Accepted: 2, Importer: 2, Direct: 2})
	check("логисту", cargo.ID, MarkingRowsProgress{Shipped: 1})
	if _, err := f.repo.UndoMarkingImporterShipment(f.ctx, bill, importer.ID); err != nil {
		t.Fatal(err)
	}
	check("отмена", 0, MarkingRowsProgress{Shipped: 1, ShippedPart: 1, AcceptedPart: 1, ImporterPart: 1})
}
