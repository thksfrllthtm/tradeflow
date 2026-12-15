package repository

import (
	"errors"
	"slices"
	"testing"
	"time"
)

// toImporter — importer_shipment_id кодов строки row заказа fileID по порядку выдачи (0 — у карго или ещё не у него).
func (f *shipmentsFixture) toImporter(fileID int64, row int) []int64 {
	f.t.Helper()
	ids := []int64{}
	if err := f.repo.db.Model(&MarkingCode{}).Where("file_id = ? AND source_row = ?", fileID, row).Order("id").
		Pluck("COALESCE(importer_shipment_id, 0)", &ids).Error; err != nil {
		f.t.Fatal(err)
	}
	return ids
}

// shipImporter — передача карго cargo импортёру importer без ключа; ошибка — сбой теста.
func (f *shipmentsFixture) shipImporter(cargo, importer int64, items ...MarkingShipmentItem) int64 {
	f.t.Helper()
	id, err := f.repo.CreateMarkingImporterShipment(f.ctx, cargo, importer, "", items)
	if err != nil {
		f.t.Fatalf("передача импортёру %+v: %v", items, err)
	}
	return id
}

func (f *shipmentsFixture) importerShipment(id int64) MarkingImporterShipment {
	f.t.Helper()
	shipment, err := f.repo.MarkingImporterShipment(f.ctx, id)
	if err != nil {
		f.t.Fatal(err)
	}
	return shipment
}

// cargoStock — склад карго по строкам заказа fileID: [у карго, отправлены, у импортёра].
func (f *shipmentsFixture) cargoStock(cargo, fileID int64) map[int][3]int {
	f.t.Helper()
	rows, err := f.repo.MarkingCargoStock(f.ctx, cargo)
	if err != nil {
		f.t.Fatal(err)
	}
	out := map[int][3]int{}
	for _, row := range rows {
		if row.FileID == fileID {
			out[row.SourceRow] = [3]int{row.AtCargo, row.Sent, row.Accepted}
		}
	}
	return out
}

// Склад карго — только коды принятых им передач клиентов; передача импортёру помечает самые ранние коды строки у
// карго, нехватка (в том числе коды ждущей приёмки передачи клиента и чужого карго) — ErrMarkingStockShort без
// записи; ключ — один на карго; не импортёр — ErrMarkingImporterGone. Решает только адресат и только sent; отклонение
// возвращает коды карго. Код в передаче импортёру нельзя вернуть клиенту (CHECK) и удалить (триггер).
func TestMarkingImporterShipment(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client := f.user("client", "Клиент Склад", RoleClient)
	cargo, cargo2 := f.user("cargo", "Карго Восток", RoleCargo), f.user("cargo2", "", RoleCargo)
	importer, importer2 := f.user("importer", "Импортёр Алматы", RoleImporter), f.user("importer2", "", RoleImporter)
	a := f.order(client.ID, true, map[int]int{5: 4, 6: 2})
	accepted := f.ship(client.ID, cargo.ID, item(a.ID, 5, 3))
	if err := repo.AcceptMarkingShipment(ctx, accepted, cargo.ID); err != nil {
		t.Fatal(err)
	}
	f.ship(client.ID, cargo.ID, item(a.ID, 6, 2)) // ждёт приёмки: ещё не у карго

	if got := f.cargoStock(cargo.ID, a.ID); len(got) != 1 || got[5] != [3]int{3, 0, 0} {
		t.Errorf("склад карго: %v", got)
	}
	rows, err := repo.MarkingCargoStock(ctx, cargo.ID)
	if err != nil || len(rows) != 1 || rows[0].ClientName != "Клиент Склад" || rows[0].FileName != "заказ.xlsx" || rows[0].FileCreatedAt.IsZero() {
		t.Errorf("строка склада карго: %+v, %v", rows, err)
	}
	if got := f.cargoStock(cargo2.ID, a.ID); len(got) != 0 {
		t.Errorf("склад другого карго: %v", got)
	}

	for name, tc := range map[string]struct {
		cargo int64
		items []MarkingShipmentItem
	}{
		"ждёт приёмки карго":  {cargo.ID, []MarkingShipmentItem{item(a.ID, 6, 1)}},
		"больше, чем у карго": {cargo.ID, []MarkingShipmentItem{item(a.ID, 5, 4)}},
		"чужой карго":         {cargo2.ID, []MarkingShipmentItem{item(a.ID, 5, 1)}},
	} {
		err := f.guarded(func() error {
			_, err := repo.CreateMarkingImporterShipment(ctx, tc.cargo, importer.ID, "", tc.items)
			return err
		})
		var short *MarkingStockShortError
		if !errors.As(err, &short) || !errors.Is(err, ErrMarkingStockShort) {
			t.Errorf("%s: %v", name, err)
		}
	}
	for name, id := range map[string]int64{"клиент": client.ID, "карго": cargo2.ID, "нет": -1} {
		if err := f.guarded(func() error {
			_, err := repo.CreateMarkingImporterShipment(ctx, cargo.ID, id, "", []MarkingShipmentItem{item(a.ID, 5, 1)})
			return err
		}); !errors.Is(err, ErrMarkingImporterGone) {
			t.Errorf("получатель %s: %v", name, err)
		}
	}
	if got := f.toImporter(a.ID, 5); !slices.Equal(got, []int64{0, 0, 0, 0}) {
		t.Errorf("записано: %v", got)
	}

	first, err := repo.CreateMarkingImporterShipment(ctx, cargo.ID, importer.ID, "k1", []MarkingShipmentItem{item(a.ID, 5, 2)})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.toImporter(a.ID, 5); !slices.Equal(got, []int64{first, first, 0, 0}) {
		t.Errorf("коды строки 5: %v", got)
	}
	if got := f.importerShipment(first); got.Status != MarkingShipmentSent || got.CodeCount != 2 || got.CargoName != "Карго Восток" ||
		got.ImporterName != "Импортёр Алматы" || got.CargoDeleted || got.ImporterDeleted || got.RequestKey == nil || *got.RequestKey != "k1" {
		t.Errorf("передача: %+v", got)
	}
	if got := f.cargoStock(cargo.ID, a.ID); got[5] != [3]int{1, 2, 0} {
		t.Errorf("склад карго после отправки: %v", got)
	}
	if err := f.guarded(func() error {
		_, err := repo.CreateMarkingImporterShipment(ctx, cargo.ID, importer.ID, "k1", []MarkingShipmentItem{item(a.ID, 5, 1)})
		return err
	}); !errors.Is(err, ErrMarkingShipmentKeyTaken) {
		t.Errorf("тот же ключ: %v", err)
	}
	if got, err := repo.MarkingImporterShipmentByKey(ctx, cargo.ID, "k1"); err != nil || got.ID != first {
		t.Errorf("по ключу: %+v, %v", got, err)
	}
	if _, err := repo.MarkingImporterShipmentByKey(ctx, cargo2.ID, "k1"); !errors.Is(err, ErrNotFound) {
		t.Errorf("по ключу чужого карго: %v", err)
	}

	// Код в передаче импортёру нельзя вернуть клиенту и удалить.
	if err := f.guarded(func() error {
		return repo.db.Exec(`UPDATE marking_codes SET shipment_id = NULL WHERE importer_shipment_id = ?`, first).Error
	}); err == nil {
		t.Error("CHECK пропустил код импортёру без передачи клиента")
	}
	if err := f.guarded(func() error { return repo.DeleteMarkingCodes(ctx, a.ID, []int{5}) }); !errors.Is(err, ErrMarkingCodesShipped) {
		t.Errorf("удаление кодов: %v", err)
	}

	if err := repo.AcceptMarkingImporterShipment(ctx, first, importer2.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("приёмка чужим импортёром: %v", err)
	}
	if err := repo.RejectMarkingImporterShipment(ctx, first, importer2.ID, "не моё"); !errors.Is(err, ErrNotFound) {
		t.Errorf("отклонение чужим импортёром: %v", err)
	}
	if err := repo.AcceptMarkingImporterShipment(ctx, first, importer.ID); err != nil {
		t.Fatal(err)
	}
	if err := repo.RejectMarkingImporterShipment(ctx, first, importer.ID, "поздно"); !errors.Is(err, ErrMarkingShipmentDecided) {
		t.Errorf("отклонение принятой: %v", err)
	}
	if got := f.toImporter(a.ID, 5); !slices.Equal(got, []int64{first, first, 0, 0}) {
		t.Errorf("коды принятой: %v", got)
	}

	second := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 1))
	if err := repo.RejectMarkingImporterShipment(ctx, second, importer.ID, "брак"); err != nil {
		t.Fatal(err)
	}
	if got := f.importerShipment(second); got.Status != MarkingShipmentRejected || got.Note != "брак" || got.DecidedAt == nil || got.RejectedBySystem {
		t.Errorf("отклонённая: %+v", got)
	}
	if got := f.cargoStock(cargo.ID, a.ID); got[5] != [3]int{1, 0, 2} {
		t.Errorf("склад карго после отклонения: %v", got)
	}
	// Склад клиента не меняется: коды у карго.
	stock, err := repo.MarkingStock(ctx, client.ID)
	if err != nil || len(stock) != 2 || stock[0].Stock != 1 || stock[0].Accepted != 3 {
		t.Errorf("склад клиента: %+v, %v", stock, err)
	}
	for name, tc := range map[string]struct {
		user     int64
		importer bool
		want     []int64
	}{
		"карго":           {cargo.ID, false, []int64{second, first}},
		"импортёр":        {importer.ID, true, []int64{second, first}},
		"другой импортёр": {importer2.ID, true, nil},
		"другой карго":    {cargo2.ID, false, nil},
	} {
		list, err := repo.MarkingImporterShipments(ctx, tc.user, tc.importer)
		var ids []int64
		for _, s := range list {
			ids = append(ids, s.ID)
		}
		if err != nil || list == nil || !slices.Equal(ids, tc.want) {
			t.Errorf("список %s: %v, %v", name, ids, err)
		}
	}
	if importers, err := repo.MarkingImporters(ctx); err != nil || !slices.ContainsFunc(importers, func(m MarkingImporter) bool { return m.ID == importer2.ID && m.Name == importer2.Email }) ||
		slices.ContainsFunc(importers, func(m MarkingImporter) bool { return m.ID == cargo.ID || m.ID == client.ID }) {
		t.Errorf("импортёры: %+v, %v", importers, err)
	}
}

// Удаление импортёра отклоняет системой его ждущие приёмки («Импортёр удалён»), коды возвращаются к карго, имя
// сохраняется во всех его передачах, importer_id — наследник; принятая остаётся. Удаление карго: имя сохраняется,
// cargo_id — наследник, ключ — NULL, ждущая приёмки — не трогается. Блокировка и смена роли импортёра — отклоняют его
// ждущие («Импортёр отключён», «Сотрудник больше не импортёр»), смена имени — нет.
func TestDeleteUserMarkingImporterShipments(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	heir := f.user("heir", "Наследник", RoleAdmin)
	client := f.user("client", "", RoleClient)
	cargo := f.user("cargo", "Урумчи Логистик", RoleCargo)
	importer, importer2, importer3 := f.user("importer", "Импортёр Алматы", RoleImporter), f.user("importer2", "", RoleImporter), f.user("importer3", "", RoleImporter)
	a := f.order(client.ID, true, map[int]int{5: 6})
	in := f.ship(client.ID, cargo.ID, item(a.ID, 5, 6))
	if err := repo.AcceptMarkingShipment(ctx, in, cargo.ID); err != nil {
		t.Fatal(err)
	}
	accepted := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 1))
	if err := repo.AcceptMarkingImporterShipment(ctx, accepted, importer.ID); err != nil {
		t.Fatal(err)
	}
	waiting := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 1))
	keyed, err := repo.CreateMarkingImporterShipment(ctx, cargo.ID, importer2.ID, "k1", []MarkingShipmentItem{item(a.ID, 5, 1)})
	if err != nil {
		t.Fatal(err)
	}
	third := f.shipImporter(cargo.ID, importer3.ID, item(a.ID, 5, 1))

	if _, err := repo.DeleteUser(ctx, importer.ID, heir.ID); err != nil {
		t.Fatalf("удаление импортёра: %v", err)
	}
	if got := f.importerShipment(waiting); got.Status != MarkingShipmentRejected || got.Note != "Импортёр удалён" || !got.RejectedBySystem ||
		got.ImporterID != heir.ID || !got.ImporterDeleted || got.ImporterName != "Импортёр Алматы" {
		t.Errorf("ждущая приёмки: %+v", got)
	}
	if got := f.importerShipment(accepted); got.Status != MarkingShipmentAccepted || got.RejectedBySystem || got.ImporterID != heir.ID ||
		!got.ImporterDeleted || got.ImporterName != "Импортёр Алматы" {
		t.Errorf("принятая: %+v", got)
	}
	if got := f.toImporter(a.ID, 5); !slices.Equal(got, []int64{accepted, 0, keyed, third, 0, 0}) {
		t.Errorf("коды после удаления импортёра: %v", got)
	}

	if _, err := repo.DeleteUser(ctx, cargo.ID, heir.ID); err != nil {
		t.Fatalf("удаление карго: %v", err)
	}
	if got := f.importerShipment(keyed); got.Status != MarkingShipmentSent || got.CargoID != heir.ID || !got.CargoDeleted ||
		got.CargoName != "Урумчи Логистик" || got.RequestKey != nil || got.ImporterDeleted {
		t.Errorf("ждущая приёмки от удалённого карго: %+v", got)
	}
	if got := f.importerShipment(accepted); got.CargoName != "Урумчи Логистик" || got.ImporterName != "Импортёр Алматы" {
		t.Errorf("принятая после удаления карго: %+v", got)
	}

	update := func(id int64, changes map[string]any) {
		t.Helper()
		if _, err := repo.UpdateUser(ctx, id, changes); err != nil {
			t.Fatalf("изменение %d %v: %v", id, changes, err)
		}
	}
	update(importer2.ID, map[string]any{"name": "Новое имя"})
	if got := f.importerShipment(keyed); got.Status != MarkingShipmentSent {
		t.Errorf("смена имени: %+v", got)
	}
	update(importer2.ID, map[string]any{"disabled_at": time.Now()})
	update(importer3.ID, map[string]any{"role": RoleClient})
	for id, note := range map[int64]string{keyed: "Импортёр отключён", third: "Сотрудник больше не импортёр"} {
		if got := f.importerShipment(id); got.Status != MarkingShipmentRejected || got.Note != note || !got.RejectedBySystem || got.ImporterDeleted {
			t.Errorf("передача %d: %+v, ждали %q", id, got, note)
		}
	}
	if got := f.toImporter(a.ID, 5); !slices.Equal(got, []int64{accepted, 0, 0, 0, 0, 0}) {
		t.Errorf("коды после блокировки и смены роли: %v", got)
	}
	if err := f.guarded(func() error {
		_, err := repo.CreateMarkingImporterShipment(ctx, heir.ID, importer2.ID, "", []MarkingShipmentItem{item(a.ID, 5, 1)})
		return err
	}); !errors.Is(err, ErrMarkingImporterGone) {
		t.Errorf("передача заблокированному импортёру: %v", err)
	}
}
