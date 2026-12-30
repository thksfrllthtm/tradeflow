package repository

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"reflect"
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
// карго, нехватка (в том числе коды отклонённой передачи клиента и чужого карго) — ErrMarkingStockShort без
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
	waiting := f.ship(client.ID, cargo.ID, item(a.ID, 6, 2)) // ждёт приёмки: ещё не у карго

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
	if err := repo.RejectMarkingShipment(ctx, waiting, cargo.ID, "брак"); err != nil {
		t.Fatal(err)
	}

	for name, tc := range map[string]struct {
		cargo int64
		items []MarkingShipmentItem
	}{
		"отклонена карго":     {cargo.ID, []MarkingShipmentItem{item(a.ID, 6, 1)}},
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

	if err := repo.AcceptMarkingImporterShipment(ctx, first, importer2.ID, 0, nil, ""); !errors.Is(err, ErrNotFound) {
		t.Errorf("приёмка чужим импортёром: %v", err)
	}
	if err := repo.RejectMarkingImporterShipment(ctx, first, importer2.ID, 0, "не моё"); !errors.Is(err, ErrNotFound) {
		t.Errorf("отклонение чужим импортёром: %v", err)
	}
	if err := repo.AcceptMarkingImporterShipment(ctx, first, importer.ID, 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	if err := repo.RejectMarkingImporterShipment(ctx, first, importer.ID, 0, "поздно"); !errors.Is(err, ErrMarkingShipmentDecided) {
		t.Errorf("отклонение принятой: %v", err)
	}
	if got := f.toImporter(a.ID, 5); !slices.Equal(got, []int64{first, first, 0, 0}) {
		t.Errorf("коды принятой: %v", got)
	}

	second := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 1))
	if err := repo.RejectMarkingImporterShipment(ctx, second, importer.ID, 0, "брак"); err != nil {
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
		user int64
		want []int64
	}{
		"импортёр":        {importer.ID, []int64{second, first}},
		"другой импортёр": {importer2.ID, nil},
		"карго":           {cargo.ID, nil},
	} {
		list, err := repo.MarkingImporterShipments(ctx, tc.user)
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

// Пока карго не решил все строки заказа, его принятые коды импортёру не уходят (и вместе с кодами другого заказа) —
// ErrMarkingCargoWaiting, ничего не записано; ждущие накладные другого заказа и другого карго не мешают. Решил — уходят.
func TestMarkingImporterShipmentWaiting(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, importer := f.user("client", "", RoleClient), f.user("importer", "", RoleImporter)
	cargo, cargo2 := f.user("cargo", "", RoleCargo), f.user("cargo2", "", RoleCargo)
	a, b := f.order(client.ID, true, map[int]int{5: 2, 6: 2}), f.order(client.ID, true, map[int]int{5: 1, 6: 1})
	s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 2), item(a.ID, 6, 1), item(b.ID, 5, 1))
	f.ship(client.ID, cargo2.ID, item(a.ID, 6, 1), item(b.ID, 6, 1))
	if err := repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, append(rowsOf(a.ID, 5), rowsOf(b.ID, 5)...), true, ""); err != nil {
		t.Fatal(err)
	}
	for name, items := range map[string][]MarkingShipmentItem{
		"принятая строка":     {item(a.ID, 5, 1)},
		"ждущая строка":       {item(a.ID, 6, 1)},
		"вместе с решённым b": {item(b.ID, 5, 1), item(a.ID, 5, 1)},
	} {
		if _, err := repo.CreateMarkingImporterShipment(ctx, cargo.ID, importer.ID, "", items); !errors.Is(err, ErrMarkingCargoWaiting) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if list, err := repo.MarkingImporterShipments(ctx, importer.ID); err != nil || len(list) != 0 || !slices.Equal(f.toImporter(a.ID, 5), []int64{0, 0}) ||
		!slices.Equal(f.toImporter(b.ID, 5), []int64{0}) {
		t.Errorf("записано: %+v, %v", list, err)
	}

	other := f.shipImporter(cargo.ID, importer.ID, item(b.ID, 5, 1)) // в a ещё ждёт строка 6
	if got := f.toImporter(b.ID, 5); !slices.Equal(got, []int64{other}) {
		t.Errorf("другой заказ: %v", got)
	}
	if err := repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(a.ID, 6), false, "брак"); err != nil {
		t.Fatal(err)
	}
	sent := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 2))
	if got := f.toImporter(a.ID, 5); !slices.Equal(got, []int64{sent, sent}) {
		t.Errorf("заказ решён: %v", got)
	}
}

// Удаление импортёра отклоняет системой его ждущие приёмки («Импортёр удалён»), коды возвращаются к карго, имя
// сохраняется во всех его передачах, importer_id — наследник; принятая остаётся. Удаление карго: имя сохраняется,
// cargo_id — наследник, ключ — NULL (принятое у обоих сначала передано дальше: иначе не удалить). Блокировка и смена роли импортёра — отклоняют его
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
	if err := repo.AcceptMarkingImporterShipment(ctx, accepted, importer.ID, 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	waiting := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 1))
	keyed, err := repo.CreateMarkingImporterShipment(ctx, cargo.ID, importer2.ID, "k1", []MarkingShipmentItem{item(a.ID, 5, 1)})
	if err != nil {
		t.Fatal(err)
	}
	third := f.shipImporter(cargo.ID, importer3.ID, item(a.ID, 5, 1))
	f.operate(importer.ID, MarkingOperationCirculate, item(a.ID, 5, 1))
	f.operate(importer.ID, MarkingOperationHandover, item(a.ID, 5, 1))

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
		_, err := repo.CreateMarkingImporterShipment(ctx, cargo.ID, importer2.ID, "", []MarkingShipmentItem{item(a.ID, 5, 1)})
		return err
	}); !errors.Is(err, ErrMarkingImporterGone) {
		t.Errorf("передача заблокированному импортёру: %v", err)
	}

	importer4 := f.user("importer4", "", RoleImporter)
	rest := f.shipImporter(cargo.ID, importer4.ID, item(a.ID, 5, 5))
	if err := repo.AcceptMarkingImporterShipment(ctx, rest, importer4.ID, 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.DeleteUser(ctx, cargo.ID, heir.ID); err != nil {
		t.Fatalf("удаление карго: %v", err)
	}
	if got := f.importerShipment(keyed); got.Status != MarkingShipmentRejected || got.Note != "Импортёр отключён" || got.CargoID != heir.ID ||
		!got.CargoDeleted || got.CargoName != "Урумчи Логистик" || got.RequestKey != nil || got.ImporterDeleted {
		t.Errorf("передача с ключом после удаления карго: %+v", got)
	}
	if got := f.importerShipment(accepted); got.CargoName != "Урумчи Логистик" || got.ImporterName != "Импортёр Алматы" {
		t.Errorf("принятая после удаления карго: %+v", got)
	}
	if got := f.importerShipment(rest); got.Status != MarkingShipmentAccepted || got.CargoID != heir.ID || got.ImporterID != importer4.ID || got.ImporterDeleted {
		t.Errorf("принятая другим импортёром после удаления карго: %+v", got)
	}
}

// Компания импортёра — вместо имени: в накладной, у взятого им заказа (файл и список) и в списке получателей
// (отключённого там нет). После удаления импортёра компания остаётся.
func TestMarkingImporterCompany(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	heir, client, cargo := f.user("heir", "Наследник", RoleAdmin), f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	importer, unnamed := f.user("importer", "Пётр", RoleImporter), f.user("unnamed", "", RoleImporter)
	company := "Восток " + f.suffix // в базе могут быть другие импортёры
	update := func(id int64, changes map[string]any) {
		t.Helper()
		_, err := repo.UpdateUser(ctx, id, changes)
		must(err)
	}
	update(importer.ID, map[string]any{"company": company})
	recipients := func(name, first, second string) { // second "" — в списке нет
		t.Helper()
		list, err := repo.MarkingImporters(ctx)
		must(err)
		got := map[int64]string{}
		for _, m := range list {
			got[m.ID] = m.Name
		}
		if got[importer.ID] != first || got[unnamed.ID] != second {
			t.Errorf("%s: %q и %q, ждали %q и %q", name, got[importer.ID], got[unnamed.ID], first, second)
		}
	}
	recipients("одна компания", company, unnamed.Email)
	update(unnamed.ID, map[string]any{"company": company})
	recipients("одинаковые", company, company)
	update(unnamed.ID, map[string]any{"disabled_at": time.Now()})
	recipients("второй отключён", company, "")

	a := f.order(client.ID, true, map[int]int{5: 1})
	must(repo.TakeMarkingFile(ctx, a.ID, importer.ID))
	file, err := repo.MarkingFile(ctx, a.ID)
	if err != nil || file.AssigneeName != company {
		t.Errorf("взятый заказ: %q, %v", file.AssigneeName, err)
	}
	list, err := repo.MarkingFilesByID(ctx, []int64{a.ID})
	if err != nil || len(list) != 1 || list[0].AssigneeName != company {
		t.Errorf("взятый заказ в списке: %+v, %v", list, err)
	}

	must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(a.ID, 5, 1)), cargo.ID))
	s := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 1))
	if got := f.importerShipment(s); got.ImporterName != company || got.ImporterDeleted {
		t.Errorf("накладная: %+v", got)
	}
	_, err = repo.DeleteUser(ctx, importer.ID, heir.ID)
	must(err)
	if got := f.importerShipment(s); got.ImporterName != company || !got.ImporterDeleted {
		t.Errorf("накладная после удаления импортёра: %+v", got)
	}
}

// cleanImporterShipments — в конце теста newCommittedShipmentsFixture (раньше его уборки) вернуть коды карго и удалить
// передачи импортёрам: иначе CHECK и FK не дадут убрать передачи клиента и сотрудников.
func (f *shipmentsFixture) cleanImporterShipments() {
	f.t.Helper()
	f.t.Cleanup(func() {
		if len(f.users) == 0 {
			return
		}
		for _, sql := range []string{
			`UPDATE marking_codes SET importer_shipment_id = NULL WHERE importer_shipment_id IN (SELECT id FROM marking_importer_shipments WHERE cargo_id IN @ids)`,
			`UPDATE marking_shipments SET direct_id = NULL WHERE cargo_id IN @ids`,
			`DELETE FROM marking_importer_shipments WHERE cargo_id IN @ids`,
		} {
			if err := f.repo.db.Exec(sql, map[string]any{"ids": f.users}).Error; err != nil {
				f.t.Errorf("уборка передач импортёрам: %v", err)
			}
		}
	})
}

// importerState — передача импортёру id: статус, code_count, снимок, причина, решение, изменение.
func (f *shipmentsFixture) importerState(id int64) string {
	f.t.Helper()
	got := f.importerShipment(id)
	return fmt.Sprintf("%s %d %s %q %v %v", got.Status, got.CodeCount, got.Items, got.Note, got.DecidedAt, got.ChangedAt)
}

// importerItems — снимок items передачи импортёру id.
func (f *shipmentsFixture) importerItems(id int64) []MarkingShipmentItem {
	f.t.Helper()
	var items []MarkingShipmentItem
	if err := json.Unmarshal(f.importerShipment(id).Items, &items); err != nil {
		f.t.Fatal(err)
	}
	return items
}

// Приёмка импортёром с недостачей: часть строки — позиция accepted с Missing, целая строка — rejected с причиной; их
// коды — снова у карго и уходят новой передачей, code_count прежний; склад импортёра и ввод в оборот — только
// приехавшее. Ничего не изменено: count не совпал, коды не из передачи, не приехало ничего — ErrMarkingShipmentRowChanged,
// позиции нет — ErrMarkingShipmentRowMissing, чужая — ErrNotFound. Без недостачи снимок не меняется.
func TestAcceptMarkingImporterShipmentMissing(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	importer, importer2 := f.user("importer", "", RoleImporter), f.user("importer2", "", RoleImporter)
	a := f.order(client.ID, true, map[int]int{5: 5, 6: 2, 7: 1})
	if err := repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(a.ID, 5, 5), item(a.ID, 6, 2), item(a.ID, 7, 1)), cargo.ID); err != nil {
		t.Fatal(err)
	}
	s := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 7, 1), item(a.ID, 5, 4), item(a.ID, 6, 2))
	five, six, seven := a.codes[5], a.codes[6], a.codes[7]
	short := func(source int, codes ...string) MarkingShipmentMissing {
		return MarkingShipmentMissing{FileID: a.ID, SourceRow: source, Boxes: []string{"1-002-001"}, Codes: codes}
	}
	codes := func() []string {
		t.Helper()
		list, err := repo.MarkingImporterShipmentCodes(ctx, s)
		if err != nil {
			t.Fatal(err)
		}
		out := []string{}
		for _, code := range list {
			if code.FileID != a.ID {
				t.Errorf("код чужого заказа: %+v", code)
			}
			out = append(out, fmt.Sprintf("%d:%s", code.SourceRow, code.Code))
		}
		return out
	}
	if got := codes(); !slices.Equal(got, []string{"5:" + five[0], "5:" + five[1], "5:" + five[2], "5:" + five[3], "6:" + six[0], "6:" + six[1], "7:" + seven[0]}) {
		t.Errorf("коды передачи: %v", got)
	}

	accept := func(importer int64, count int, missing ...MarkingShipmentMissing) func() error {
		return func() error {
			return repo.AcceptMarkingImporterShipment(ctx, s, importer, count, missing, "нет коробки")
		}
	}
	for _, tc := range []struct {
		name string
		run  func() error
		want error
	}{
		{"count не совпал", accept(importer.ID, 6), ErrMarkingShipmentRowChanged},
		{"count не совпал, недостача", accept(importer.ID, 8, short(5, five[0])), ErrMarkingShipmentRowChanged},
		{"отказ, count не совпал", func() error { return repo.RejectMarkingImporterShipment(ctx, s, importer.ID, 6, "брак") }, ErrMarkingShipmentRowChanged},
		{"код у карго", accept(importer.ID, 7, short(5, five[0], five[4])), ErrMarkingShipmentRowChanged},
		{"код дважды", accept(importer.ID, 7, short(5, five[0], five[0])), ErrMarkingShipmentRowChanged},
		{"без кодов", accept(importer.ID, 7, short(5)), ErrMarkingShipmentRowChanged},
		{"не приехало ничего", accept(importer.ID, 7, short(5, five[:4]...), short(6, six...), short(7, seven...)), ErrMarkingShipmentRowChanged},
		{"позиции нет", accept(importer.ID, 7, short(5, five[0]), short(8, five[1])), ErrMarkingShipmentRowMissing},
		{"чужой импортёр", accept(importer2.ID, 7, short(5, five[0])), ErrNotFound},
	} {
		before := f.importerState(s) + f.codesState(a.ID, 5, 6, 7)
		if err := f.guarded(tc.run); !errors.Is(err, tc.want) {
			t.Errorf("%s: %v, ждали %v", tc.name, err, tc.want)
		}
		if after := f.importerState(s) + f.codesState(a.ID, 5, 6, 7); after != before {
			t.Errorf("%s: изменено\nбыло  %s\nстало %s", tc.name, before, after)
		}
	}

	if err := accept(importer.ID, 7, short(5, five[1], five[2]), short(6, six...))(); err != nil {
		t.Fatal(err)
	}
	if got := f.importerShipment(s); got.Status != MarkingShipmentAccepted || got.CodeCount != 7 || got.DecidedAt == nil || got.Note != "" || got.ChangedAt != nil {
		t.Errorf("передача: %+v", got)
	}
	items := f.importerItems(s)
	if got := items[0]; got.SourceRow != 7 || got.Status != MarkingShipmentAccepted || got.Missing != 0 || got.Note != "" || got.DecidedAt == nil {
		t.Errorf("приехавшая целиком: %+v", got)
	}
	if got := items[1]; got.Status != MarkingShipmentAccepted || got.Count != 4 || got.Missing != 2 || got.Note != "нет коробки" ||
		!slices.Equal(got.MissingBoxes, []string{"1-002-001"}) {
		t.Errorf("недостача части: %+v", got)
	}
	if got := items[2]; got.Status != MarkingShipmentRejected || got.Count != 2 || got.Missing != 0 || got.MissingBoxes != nil ||
		got.Note != "нет коробки" || got.DecidedAt == nil {
		t.Errorf("недостача целой строки: %+v", got)
	}
	if got := f.toImporter(a.ID, 5); !slices.Equal(got, []int64{s, 0, 0, s, 0}) {
		t.Errorf("коды строки 5: %v", got)
	}
	if got := codes(); !slices.Equal(got, []string{"5:" + five[0], "5:" + five[3], "7:" + seven[0]}) {
		t.Errorf("коды передачи после приёмки: %v", got)
	}
	// Вернувшиеся — у карго: приняты им, клиенту не вернулись.
	if got := f.cargoStock(cargo.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {3, 0, 2}, 6: {2, 0, 0}, 7: {0, 0, 1}}) {
		t.Errorf("склад карго: %v", got)
	}
	if got := f.clientStock(client.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {0, 0, 5}, 6: {0, 0, 2}, 7: {0, 0, 1}}) {
		t.Errorf("склад клиента: %v", got)
	}
	if got := f.importerStock(importer.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {2, 0, 0}, 7: {1, 0, 0}}) {
		t.Errorf("склад импортёра: %v", got)
	}
	for source, stock := range map[int]int{5: 2, 6: 0} {
		var lack *MarkingStockShortError
		if err := f.guarded(func() error {
			_, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationCirculate, 0, "", []MarkingShipmentItem{item(a.ID, source, stock+1)}, nil, nil)
			return err
		}); !errors.As(err, &lack) || lack.Short[0].Stock != stock {
			t.Errorf("в оборот не приехавшее, строка %d: %v", source, err)
		}
	}
	op := f.operate(importer.ID, MarkingOperationCirculate, item(a.ID, 5, 2))
	if circulated, _ := f.marks(a.ID, 5); !slices.Equal(circulated, []int64{op, 0, 0, op, 0}) {
		t.Errorf("в обороте: %v", circulated)
	}
	if got := f.codePaths(a.ID); !maps.Equal(got, map[int]MarkingRowCodePath{5: {Shipped: 5, Accepted: 5, Importer: 2, Circulated: 2},
		6: {Shipped: 2, Accepted: 2}, 7: {Shipped: 1, Accepted: 1, Importer: 1}}) {
		t.Errorf("ход работы: %v", got)
	}
	if err := f.guarded(accept(importer.ID, 0)); !errors.Is(err, ErrMarkingShipmentDecided) {
		t.Errorf("повторная приёмка: %v", err)
	}

	// Недостающее — новой передачей; принята целиком — позиции без решения.
	again := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 3), item(a.ID, 6, 2))
	if err := repo.AcceptMarkingImporterShipment(ctx, again, importer.ID, 5, nil, ""); err != nil {
		t.Fatal(err)
	}
	if got := f.toImporter(a.ID, 5); !slices.Equal(got, []int64{s, again, again, s, again}) {
		t.Errorf("новая передача: %v", got)
	}
	if got := f.importerItems(again); !reflect.DeepEqual(got, []MarkingShipmentItem{item(a.ID, 5, 3), item(a.ID, 6, 2)}) {
		t.Errorf("снимок принятой целиком: %+v", got)
	}
}

// recallImporter — RecallMarkingImporterShipmentRows, только ошибка.
func (f *shipmentsFixture) recallImporter(cargo int64, rows []MarkingShipmentRow) error {
	_, err := f.repo.RecallMarkingImporterShipmentRows(f.ctx, cargo, rows)
	return err
}

// Возврат строк от импортёра: строка — из всех ждущих передач карго сразу (двум импортёрам), передача без позиций
// удаляется, у оставшейся — без позиции, code_count меньше, changed_at; принятое импортёром и передача другого карго с
// той же строкой не тронуты. Хоть у одной строки ждущих кодов нет — ничего не изменено: принята (хоть одним импортёром) —
// ErrMarkingShipmentDecided, не отправлена этим карго — ErrMarkingShipmentRowMissing. Возвращённое можно отправить снова.
func TestRecallMarkingImporterShipmentRows(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client := f.user("client", "", RoleClient)
	cargo, cargo2 := f.user("cargo", "", RoleCargo), f.user("cargo2", "", RoleCargo)
	importer, importer2 := f.user("importer", "", RoleImporter), f.user("importer2", "", RoleImporter)
	a := f.order(client.ID, true, map[int]int{5: 6, 6: 1, 7: 1, 8: 1})
	if err := repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(a.ID, 5, 5), item(a.ID, 6, 1), item(a.ID, 7, 1), item(a.ID, 8, 1)), cargo.ID); err != nil {
		t.Fatal(err)
	}
	if err := repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo2.ID, item(a.ID, 5, 1)), cargo2.ID); err != nil {
		t.Fatal(err)
	}
	decided := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 1), item(a.ID, 7, 1))
	if err := repo.AcceptMarkingImporterShipment(ctx, decided, importer.ID, 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	first := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 2), item(a.ID, 6, 1))
	second := f.shipImporter(cargo.ID, importer2.ID, item(a.ID, 5, 1))
	foreign := f.shipImporter(cargo2.ID, importer.ID, item(a.ID, 5, 1))
	refused := func(name string, want error, cargo int64, rows []MarkingShipmentRow, shipments ...int64) {
		t.Helper()
		state := func() string {
			out := f.codesState(a.ID, 5, 6, 7, 8)
			for _, id := range shipments {
				out += f.importerState(id)
			}
			return out
		}
		before := state()
		if err := f.guarded(func() error { return f.recallImporter(cargo, rows) }); !errors.Is(err, want) {
			t.Errorf("%s: %v", name, err)
		}
		if after := state(); after != before {
			t.Errorf("%s: изменено\nбыло  %s\nстало %s", name, before, after)
		}
	}
	refused("ждущая и принятая", ErrMarkingShipmentDecided, cargo.ID, rowsOf(a.ID, 5, 7), decided, first, second, foreign)
	refused("ждущая и не отправленная", ErrMarkingShipmentRowMissing, cargo.ID, rowsOf(a.ID, 6, 8), decided, first, second, foreign)
	refused("принятая и не отправленная", ErrMarkingShipmentDecided, cargo.ID, rowsOf(a.ID, 7, 8), decided, first, second, foreign)
	refused("чужая строка", ErrMarkingShipmentRowMissing, cargo2.ID, rowsOf(a.ID, 6), decided, first, second, foreign)
	refused("своя и чужая", ErrMarkingShipmentRowMissing, cargo2.ID, rowsOf(a.ID, 5, 6), decided, first, second, foreign)

	kept, untouched := f.importerState(decided), f.importerState(foreign)
	// Повтор строки — один раз, Count не сверяется.
	recalled, err := repo.RecallMarkingImporterShipmentRows(ctx, cargo.ID, []MarkingShipmentRow{{FileID: a.ID, SourceRow: 5}, {FileID: a.ID, SourceRow: 5, Count: 9}})
	if err != nil {
		t.Fatal(err)
	}
	// Затронутые — по порядку id, каждая со своим импортёром; опустевшая — Deleted; принятой и чужой нет.
	if want := []MarkingRecalledShipment{{ID: first, ImporterID: importer.ID, Count: 2}, {ID: second, ImporterID: importer2.ID, Count: 1, Deleted: true}}; !slices.Equal(recalled, want) {
		t.Errorf("затронутые передачи: %+v, ждали %+v", recalled, want)
	}
	if got := f.toImporter(a.ID, 5); !slices.Equal(got, []int64{decided, 0, 0, 0, 0, foreign}) {
		t.Errorf("коды строки 5: %v", got)
	}
	if got := f.toImporter(a.ID, 6); !slices.Equal(got, []int64{first}) {
		t.Errorf("коды строки 6: %v", got)
	}
	if got := f.importerShipment(first); got.Status != MarkingShipmentSent || got.CodeCount != 1 || got.ChangedAt == nil || got.DecidedAt != nil {
		t.Errorf("оставшаяся: %+v", got)
	}
	if got := f.importerItems(first); !reflect.DeepEqual(got, []MarkingShipmentItem{item(a.ID, 6, 1)}) {
		t.Errorf("позиции оставшейся: %+v", got)
	}
	if _, err := repo.MarkingImporterShipment(ctx, second); !errors.Is(err, ErrNotFound) {
		t.Errorf("пустая передача: %v", err)
	}
	if f.importerState(decided) != kept || f.importerState(foreign) != untouched {
		t.Errorf("тронуты принятая или чужая: %s; %s", f.importerState(decided), f.importerState(foreign))
	}
	if got := f.cargoStock(cargo.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {4, 0, 1}, 6: {0, 1, 0}, 7: {0, 0, 1}, 8: {1, 0, 0}}) {
		t.Errorf("склад карго: %v", got)
	}
	refused("уже возвращена, другая часть принята", ErrMarkingShipmentDecided, cargo.ID, rowsOf(a.ID, 5), decided, first, foreign)

	// Приёмка со старым количеством — отказ, с новым — проходит, changed_at не меняется; возвращённое уходит снова.
	if err := f.guarded(func() error { return repo.AcceptMarkingImporterShipment(ctx, first, importer.ID, 3, nil, "") }); !errors.Is(err, ErrMarkingShipmentRowChanged) {
		t.Errorf("приёмка со старым количеством: %v", err)
	}
	changed := f.importerShipment(first).ChangedAt
	if err := repo.AcceptMarkingImporterShipment(ctx, first, importer.ID, 1, nil, ""); err != nil {
		t.Fatal(err)
	}
	if got := f.importerShipment(first).ChangedAt; got == nil || !got.Equal(*changed) {
		t.Errorf("changed_at после приёмки: %v, было %v", got, changed)
	}
	f.shipImporter(cargo.ID, importer2.ID, item(a.ID, 5, 4))
}

// Одновременно карго возвращает строку, а импортёр принимает передачу: проходит ровно одно. Возврат первым — передача
// удалена (одна строка — ErrNotFound) или изменена (две, count — ErrMarkingShipmentRowChanged), коды у карго; приёмка
// первой — ErrMarkingShipmentDecided, коды у импортёра (с недостачей — кроме не приехавшего).
func TestRecallMarkingImporterShipmentConcurrentAccept(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	f.cleanImporterShipments()
	client, cargo, importer := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	for i := range 21 {
		o := f.order(client.ID, true, map[int]int{5: 2, 6: 1})
		if err := f.repo.AcceptMarkingShipment(f.ctx, f.ship(client.ID, cargo.ID, item(o.ID, 5, 2), item(o.ID, 6, 1)), cargo.ID); err != nil {
			t.Fatal(err)
		}
		items, count, gone := []MarkingShipmentItem{item(o.ID, 5, 2), item(o.ID, 6, 1)}, 3, ErrMarkingShipmentRowChanged
		if i%3 == 0 {
			items, count, gone = items[:1], 2, ErrNotFound
		}
		s := f.shipImporter(cargo.ID, importer.ID, items...)
		var missing []MarkingShipmentMissing
		want := []int64{s, s}
		if i%3 == 2 {
			missing = []MarkingShipmentMissing{{FileID: o.ID, SourceRow: 5, Boxes: []string{"1"}, Codes: o.codes[5][:1]}}
			want = []int64{0, s}
		}
		errs := together(t,
			func() error { return f.recallImporter(cargo.ID, rowsOf(o.ID, 5)) },
			func() error {
				return f.repo.AcceptMarkingImporterShipment(f.ctx, s, importer.ID, count, missing, "нет")
			})
		five := f.toImporter(o.ID, 5)
		switch {
		case errs[0] == nil && errors.Is(errs[1], gone):
			if !slices.Equal(five, []int64{0, 0}) {
				t.Errorf("возврат первым: %v", five)
			}
			if i%3 != 0 {
				if got := f.importerShipment(s); got.Status != MarkingShipmentSent || got.CodeCount != 1 || !slices.Equal(f.toImporter(o.ID, 6), []int64{s}) {
					t.Errorf("возврат первым, оставшаяся: %+v", got)
				}
			}
		case errs[1] == nil && errors.Is(errs[0], ErrMarkingShipmentDecided):
			if got := f.importerShipment(s); !slices.Equal(five, want) || got.Status != MarkingShipmentAccepted || got.CodeCount != count {
				t.Errorf("приёмка первой: %v, ждали %v, передача %+v", five, want, got)
			}
		default:
			t.Fatalf("ровно одно должно пройти: возврат %v, приёмка %v", errs[0], errs[1])
		}
	}
}

// Возврат строки из нескольких передач одновременно с отключением импортёра — без взаимной блокировки: ждущих передач у
// него не остаётся, коды — у карго; возврат прошёл (передачи удалены) или ErrMarkingShipmentDecided (отклонены системой).
func TestRecallMarkingImporterShipmentConcurrentImporterLeft(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	f.cleanImporterShipments()
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	for i := range 20 {
		importer := f.user(fmt.Sprintf("importer%d", i), "", RoleImporter)
		o := f.order(client.ID, true, map[int]int{5: 4})
		if err := f.repo.AcceptMarkingShipment(f.ctx, f.ship(client.ID, cargo.ID, item(o.ID, 5, 4)), cargo.ID); err != nil {
			t.Fatal(err)
		}
		for range 4 {
			f.shipImporter(cargo.ID, importer.ID, item(o.ID, 5, 1))
		}
		errs := together(t,
			func() error { return f.recallImporter(cargo.ID, rowsOf(o.ID, 5)) },
			func() error {
				_, err := f.repo.UpdateUser(f.ctx, importer.ID, map[string]any{"disabled_at": time.Now()})
				return err
			})
		if errs[1] != nil || errs[0] != nil && !errors.Is(errs[0], ErrMarkingShipmentDecided) {
			t.Fatalf("возврат и отключение: %v", errs)
		}
		if got := f.toImporter(o.ID, 5); !slices.Equal(got, []int64{0, 0, 0, 0}) {
			t.Errorf("коды не у карго: %v", got)
		}
		list, err := f.repo.MarkingImporterShipments(f.ctx, importer.ID)
		if err != nil || errs[0] == nil && len(list) != 0 || errs[0] != nil && len(list) != 4 {
			t.Errorf("возврат %v, передачи: %+v, %v", errs[0], list, err)
		}
		for _, s := range list {
			if s.Status != MarkingShipmentRejected || !s.RejectedBySystem {
				t.Errorf("не отклонена системой: %+v", s)
			}
		}
	}
}

// Имена импортёров на складе карго: SentTo — у кого коды строки ждут приёмки, AcceptedBy — кто принял; несколько — через
// «, » без повторов, без имени — email, удалённого — сохранённое имя, а не наследника; кодов у карго — "". Числа строки —
// по всем её передачам, строки — по порядку.
func TestMarkingCargoStockImporters(t *testing.T) {
	f := newShipmentsFixture(t)
	heir, client, cargo := f.user("heir", "", RoleAdmin), f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	a, b := f.user("a", "Алматы", RoleImporter), f.user("b", "Восток", RoleImporter)
	unnamed := f.user("unnamed", "", RoleImporter)
	o := f.order(client.ID, true, map[int]int{5: 6, 6: 2, 7: 1})
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(f.repo.AcceptMarkingShipment(f.ctx, f.ship(client.ID, cargo.ID, item(o.ID, 5, 6), item(o.ID, 6, 2), item(o.ID, 7, 1)), cargo.ID))
	for _, importer := range []int64{b.ID, a.ID, b.ID} {
		f.shipImporter(cargo.ID, importer, item(o.ID, 5, 1))
	}
	for _, importer := range []int64{b.ID, a.ID} {
		must(f.repo.AcceptMarkingImporterShipment(f.ctx, f.shipImporter(cargo.ID, importer, item(o.ID, 5, 1)), importer, 0, nil, ""))
	}
	f.shipImporter(cargo.ID, unnamed.ID, item(o.ID, 6, 1))
	names := func() map[int][2]string {
		t.Helper()
		rows, err := f.repo.MarkingCargoStock(f.ctx, cargo.ID)
		must(err)
		var counts [][4]int
		for _, row := range rows {
			counts = append(counts, [4]int{row.SourceRow, row.AtCargo, row.Sent, row.Accepted})
		}
		if want := [][4]int{{5, 1, 3, 2}, {6, 1, 1, 0}, {7, 1, 0, 0}}; !slices.Equal(counts, want) {
			t.Errorf("строка, у карго, отправлено, принято: %v, ждали %v", counts, want)
		}
		out := map[int][2]string{}
		for _, row := range rows {
			out[row.SourceRow] = [2]string{row.SentTo, row.AcceptedBy}
		}
		return out
	}
	if got := names(); !maps.Equal(got, map[int][2]string{5: {"Алматы, Восток", "Алматы, Восток"}, 6: {unnamed.Email, ""}, 7: {"", ""}}) {
		t.Errorf("импортёры: %v", got)
	}
	// Как после удаления импортёра, коды которого уже у клиента: передачи — у наследника, имя сохранено.
	must(f.repo.db.Exec(`UPDATE marking_importer_shipments SET importer_id = ?, importer_deleted_name = 'Бывший' WHERE importer_id = ? AND status = ?`,
		heir.ID, a.ID, MarkingShipmentAccepted).Error)
	if got := names(); got[5] != [2]string{"Алматы, Восток", "Бывший, Восток"} {
		t.Errorf("импортёр удалён: %q", got[5])
	}
}

// Путь кодов строки после карго: Circulated — введены в оборот, Handed — у клиента (накладная ему ждёт — ещё нет), даты —
// самые поздние: SentAt — ждущей или принятой передачи (отклонённая не в счёт), AcceptedAt — приёмки импортёром,
// CirculatedAt — ввода в оборот, HandedAt — приёмки накладной клиентом, без накладной — самой передачи. Чего не было — nil.
func TestMarkingCargoStockDates(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo, importer := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	a, b := f.order(client.ID, true, map[int]int{5: 9}), f.order(client.ID, true, map[int]int{5: 3}) // у b клиент не указан
	f.setClient(a.ID, client.ID)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		time.Sleep(20 * time.Millisecond) // часы Windows идут шагами: следующее — позже
	}
	operated := func(id int64) *time.Time {
		t.Helper()
		operation, err := repo.MarkingImporterOperation(ctx, id)
		must(err)
		return &operation.CreatedAt
	}
	// counts — у карго, отправлено, у импортёра, в обороте, у клиента; dates — SentAt, AcceptedAt, CirculatedAt, HandedAt,
	// SentSince.
	check := func(name string, file int64, counts [5]int, dates [5]*time.Time) {
		t.Helper()
		rows, err := repo.MarkingCargoStock(ctx, cargo.ID)
		must(err)
		i := slices.IndexFunc(rows, func(r MarkingCargoStockRow) bool { return r.FileID == file })
		if i < 0 {
			t.Fatalf("%s: строки нет: %+v", name, rows)
		}
		r := rows[i]
		if got := [5]int{r.AtCargo, r.Sent, r.Accepted, r.Circulated, r.Handed}; got != counts {
			t.Errorf("%s: числа %v, ждали %v", name, got, counts)
		}
		for j, got := range [5]*time.Time{r.SentAt, r.AcceptedAt, r.CirculatedAt, r.HandedAt, r.SentSince} {
			if want := dates[j]; (got == nil) != (want == nil) || got != nil && !got.Equal(*want) {
				t.Errorf("%s: %s %v, ждали %v", name, [5]string{"sentAt", "acceptedAt", "circulatedAt", "handedAt", "sentSince"}[j], got, want)
			}
		}
	}

	must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(a.ID, 5, 9), item(b.ID, 5, 3)), cargo.ID))
	check("у карго", a.ID, [5]int{9, 0, 0, 0, 0}, [5]*time.Time{})

	first := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 3))
	waits := new(f.importerShipment(first).CreatedAt)
	check("ждёт импортёра", a.ID, [5]int{6, 3, 0, 0, 0}, [5]*time.Time{0: waits, 4: waits})
	second := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 3))
	sent := new(f.importerShipment(second).CreatedAt)
	time.Sleep(20 * time.Millisecond)
	must(repo.RejectMarkingImporterShipment(ctx, f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 1)), importer.ID, 0, "брак"))
	check("последняя отклонена", a.ID, [5]int{3, 6, 0, 0, 0}, [5]*time.Time{0: sent, 4: waits})

	must(repo.AcceptMarkingImporterShipment(ctx, second, importer.ID, 0, nil, ""))
	check("одна принята, другая ждёт", a.ID, [5]int{3, 3, 3, 0, 0}, [5]*time.Time{0: sent, 1: f.importerShipment(second).DecidedAt, 4: waits}) // ждёт ранняя, а не последняя
	must(repo.AcceptMarkingImporterShipment(ctx, first, importer.ID, 0, nil, ""))
	accepted := f.importerShipment(first).DecidedAt // отправлена раньше, принята позже
	check("приняты обе", a.ID, [5]int{3, 0, 6, 0, 0}, [5]*time.Time{sent, accepted})

	operated(f.operate(importer.ID, MarkingOperationCirculate, item(a.ID, 5, 2)))
	circulated := operated(f.operate(importer.ID, MarkingOperationCirculate, item(a.ID, 5, 3)))
	check("в обороте", a.ID, [5]int{3, 0, 6, 5, 0}, [5]*time.Time{sent, accepted, circulated})

	waybill := f.handOver(importer.ID, item(a.ID, 5, 4))
	check("накладная ждёт клиента", a.ID, [5]int{3, 0, 6, 5, 0}, [5]*time.Time{sent, accepted, circulated})
	must(repo.AcceptMarkingClientShipment(ctx, waybill, client.ID, 4, nil, ""))
	handed := f.clientShipment(waybill).DecidedAt
	check("клиент принял", a.ID, [5]int{3, 0, 6, 5, 4}, [5]*time.Time{sent, accepted, circulated, handed})
	f.handOver(importer.ID, item(a.ID, 5, 1))
	check("вторая накладная ждёт", a.ID, [5]int{3, 0, 6, 5, 4}, [5]*time.Time{sent, accepted, circulated, handed})

	check("другой заказ не тронут", b.ID, [5]int{3, 0, 0, 0, 0}, [5]*time.Time{})
	s := f.shipImporter(cargo.ID, importer.ID, item(b.ID, 5, 3))
	must(repo.AcceptMarkingImporterShipment(ctx, s, importer.ID, 0, nil, ""))
	circulated = operated(f.operate(importer.ID, MarkingOperationCirculate, item(b.ID, 5, 3)))
	handover := f.operate(importer.ID, MarkingOperationHandover, item(b.ID, 5, 2))
	if got := f.clientShipments(handover); len(got) != 0 {
		t.Fatalf("накладная без клиента: %+v", got)
	}
	in := f.importerShipment(s)
	check("передано без накладной", b.ID, [5]int{0, 0, 3, 3, 2}, [5]*time.Time{&in.CreatedAt, in.DecidedAt, circulated, operated(handover)})
}

// Отмена приёмки импортёром: передача снова ждёт (sent, decided_at NULL), коды — в ней, её можно принять или отклонить.
// Отказ, ничего не изменено (undoable — то же условие): чужая — ErrNotFound, не принята — ErrMarkingShipmentNotAccepted,
// с недостачей — ErrMarkingShipmentPartial, код в обороте — ErrMarkingShipmentCirculated, карго сменил роль или удалён —
// ErrMarkingCargoGone, импортёр отключён — ErrNotFound.
func TestUndoMarkingImporterShipment(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	heir, client := f.user("heir", "", RoleAdmin), f.user("client", "", RoleClient)
	cargo, importer, importer2 := f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter), f.user("importer2", "", RoleImporter)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	a := f.order(client.ID, true, map[int]int{5: 2, 6: 3, 7: 1})
	must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(a.ID, 5, 2), item(a.ID, 6, 3), item(a.ID, 7, 1)), cargo.ID))
	refused := func(name string, id, importer int64, want error) {
		t.Helper()
		if want != ErrNotFound && f.importerShipment(id).Undoable {
			t.Errorf("%s: undoable", name)
		}
		before := f.importerState(id) + f.codesState(a.ID, 5, 6, 7)
		if err := f.guarded(func() error { _, err := repo.UndoMarkingImporterShipment(ctx, id, importer); return err }); !errors.Is(err, want) {
			t.Errorf("%s: %v, ждали %v", name, err, want)
		}
		if after := f.importerState(id) + f.codesState(a.ID, 5, 6, 7); after != before {
			t.Errorf("%s: изменено\nбыло  %s\nстало %s", name, before, after)
		}
	}

	s := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 2), item(a.ID, 7, 1))
	refused("ждёт", s, importer.ID, ErrMarkingShipmentNotAccepted)
	must(repo.AcceptMarkingImporterShipment(ctx, s, importer.ID, 0, nil, ""))
	refused("чужая", s, importer2.ID, ErrNotFound)
	if list, err := repo.MarkingImporterShipments(ctx, importer.ID); err != nil || len(list) != 1 || !list[0].Undoable {
		t.Errorf("принятая в списке: %+v, %v", list, err)
	}
	if deleted, err := repo.UndoMarkingImporterShipment(ctx, s, importer.ID); deleted || err != nil {
		t.Fatal(deleted, err)
	}
	if got := f.importerShipment(s); got.Status != MarkingShipmentSent || got.DecidedAt != nil || got.CodeCount != 3 || got.Undoable ||
		!slices.Equal(f.toImporter(a.ID, 5), []int64{s, s}) {
		t.Errorf("отменена: %+v, коды %v", got, f.toImporter(a.ID, 5))
	}
	if _, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationCirculate, 0, "", []MarkingShipmentItem{item(a.ID, 5, 1)}, nil, nil); !errors.Is(err, ErrMarkingStockShort) {
		t.Errorf("в оборот после отмены: %v", err)
	}
	must(repo.AcceptMarkingImporterShipment(ctx, s, importer.ID, 3, nil, ""))
	_, err := repo.UpdateUser(ctx, cargo.ID, map[string]any{"disabled_at": time.Now()})
	must(err)
	if !f.importerShipment(s).Undoable {
		t.Error("карго отключён: отменить можно")
	}
	must(repo.db.Exec(`UPDATE users SET role = ?, disabled_at = NULL WHERE id = ?`, RoleInvoicer, cargo.ID).Error)
	refused("карго сменил роль", s, importer.ID, ErrMarkingCargoGone)
	must(repo.db.Exec(`UPDATE users SET role = ? WHERE id = ?`, RoleCargo, cargo.ID).Error)
	must(repo.db.Exec(`UPDATE users SET disabled_at = now() WHERE id = ?`, importer.ID).Error)
	refused("импортёр отключён", s, importer.ID, ErrNotFound)
	must(repo.db.Exec(`UPDATE users SET disabled_at = NULL WHERE id = ?`, importer.ID).Error)
	f.operate(importer.ID, MarkingOperationCirculate, item(a.ID, 5, 1))
	refused("код в обороте", s, importer.ID, ErrMarkingShipmentCirculated)

	part := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 6, 3))
	must(repo.AcceptMarkingImporterShipment(ctx, part, importer.ID, 0, []MarkingShipmentMissing{
		{FileID: a.ID, SourceRow: 6, Boxes: []string{"1"}, Codes: a.codes[6][:1]}}, "нет коробки"))
	refused("с недостачей", part, importer.ID, ErrMarkingShipmentPartial)
	last := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 6, 1))
	must(repo.AcceptMarkingImporterShipment(ctx, last, importer.ID, 0, nil, ""))
	_, err = repo.DeleteUser(ctx, cargo.ID, heir.ID)
	must(err)
	refused("карго удалён", last, importer.ID, ErrMarkingCargoGone)
}

// Отмена приёмки одновременно с вводом в оборот, отключением импортёра и удалением карго — без взаимной блокировки:
// в обороте нет кодов ждущей передачи, у выбывших ждущих передач не остаётся.
func TestUndoMarkingImporterShipmentConcurrent(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	f.cleanClientShipments()
	heir, client := f.user("heir", "", RoleAdmin), f.user("client", "", RoleClient)
	for i := range 30 {
		cargo, importer := f.user(fmt.Sprintf("cargo%d", i), "", RoleCargo), f.user(fmt.Sprintf("importer%d", i), "", RoleImporter)
		o := f.order(client.ID, true, map[int]int{5: 2})
		if err := f.repo.AcceptMarkingShipment(f.ctx, f.ship(client.ID, cargo.ID, item(o.ID, 5, 2)), cargo.ID); err != nil {
			t.Fatal(err)
		}
		s := f.shipImporter(cargo.ID, importer.ID, item(o.ID, 5, 2))
		if err := f.repo.AcceptMarkingImporterShipment(f.ctx, s, importer.ID, 0, nil, ""); err != nil {
			t.Fatal(err)
		}
		undo := func() error { _, err := f.repo.UndoMarkingImporterShipment(f.ctx, s, importer.ID); return err }
		var held *MarkingCodesHeldError
		switch i % 3 {
		case 0:
			errs := together(t, undo, func() error {
				_, err := f.repo.CreateMarkingImporterOperation(f.ctx, importer.ID, MarkingOperationCirculate, 0, "", []MarkingShipmentItem{item(o.ID, 5, 1)}, nil, nil)
				return err
			})
			if got := f.importerShipment(s).Status; !(errs[0] == nil && errors.Is(errs[1], ErrMarkingStockShort) && got == MarkingShipmentSent ||
				errs[1] == nil && errors.Is(errs[0], ErrMarkingShipmentCirculated) && got == MarkingShipmentAccepted) {
				t.Fatalf("отмена и ввод в оборот: %v, %s", errs, got)
			}
		case 1:
			errs := together(t, undo, func() error {
				_, err := f.repo.UpdateUser(f.ctx, importer.ID, map[string]any{"disabled_at": time.Now()})
				return err
			})
			if got := f.importerShipment(s); errs[1] != nil || !(errs[0] == nil && got.Status == MarkingShipmentRejected && got.RejectedBySystem ||
				errors.Is(errs[0], ErrNotFound) && got.Status == MarkingShipmentAccepted) {
				t.Fatalf("отмена и отключение импортёра: %v, %+v", errs, got)
			}
		default:
			errs := together(t, undo, func() error { _, err := f.repo.DeleteUser(f.ctx, cargo.ID, heir.ID); return err })
			if got := f.importerShipment(s); !(errs[0] == nil && errors.As(errs[1], &held) && got.Status == MarkingShipmentSent && !got.CargoDeleted ||
				errs[1] == nil && errors.Is(errs[0], ErrMarkingCargoGone) && got.Status == MarkingShipmentAccepted) {
				t.Fatalf("отмена и удаление карго: %v, %+v", errs, got)
			}
		}
	}
}

// Возврат импортёра не пропадает из-за других кодов строки: карго позже принял от клиента ещё коды; другая передача
// строки, отправленная до решения, ждёт. Скрывает его только новая передача, а её отзыв показывает снова.
func TestMarkingCargoStockReturnedOtherCodes(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo, importer := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	a := f.order(client.ID, true, map[int]int{5: 16, 6: 16})
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	accept := func(row int) {
		t.Helper()
		must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(a.ID, row, 8)), cargo.ID))
	}
	check := func(name string, row int, note string) { // note "" — возврата нет
		t.Helper()
		time.Sleep(20 * time.Millisecond) // часы Windows идут шагами: следующее — позже
		rows, err := repo.MarkingCargoStock(ctx, cargo.ID)
		must(err)
		got := ""
		for _, r := range rows {
			if r.SourceRow == row && r.Returned != nil {
				got = r.Returned.Note
			}
		}
		if got != note {
			t.Errorf("%s: возврат %q, ждали %q", name, got, note)
		}
	}

	accept(5)
	time.Sleep(20 * time.Millisecond)
	must(repo.RejectMarkingImporterShipment(ctx, f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 8)), importer.ID, 0, "брак"))
	check("отклонена", 5, "брак")
	accept(5)
	check("клиент дослал, карго принял", 5, "брак")
	again := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 1))
	check("отправлена снова", 5, "")
	must(f.recallImporter(cargo.ID, rowsOf(a.ID, 5)))
	check("новая отозвана", 5, "брак")
	if _, err := repo.MarkingImporterShipment(ctx, again); !errors.Is(err, ErrNotFound) {
		t.Errorf("отозванная: %v", err)
	}

	accept(6)
	accept(6)
	first, second := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 6, 8)), f.shipImporter(cargo.ID, importer.ID, item(a.ID, 6, 7))
	time.Sleep(20 * time.Millisecond)
	must(repo.RejectMarkingImporterShipment(ctx, first, importer.ID, 0, "первая"))
	check("отклонена первая, вторая ждёт", 6, "первая")
	must(repo.AcceptMarkingImporterShipment(ctx, second, importer.ID, 0, nil, ""))
	check("вторая принята", 6, "первая")
}

// Returned на складе карго — что вернул импортёр: отклонил всю передачу (причина передачи) или
// позицию (причина позиции) — boxes пуст, count — отправлено; недостача — коробки и число кодов; отклонила система —
// bySystem. Поля нет: не возвращал, строка отправлена снова (ждёт или принята, хотя часть кодов у карго), у карго кодов
// строки не осталось, та же строка у другого карго.
func TestMarkingCargoStockReturned(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	heir, client := f.user("heir", "", RoleAdmin), f.user("client", "", RoleClient)
	cargo, cargo2 := f.user("cargo", "", RoleCargo), f.user("cargo2", "", RoleCargo)
	importer, disabled, deleted := f.user("importer", "", RoleImporter), f.user("disabled", "", RoleImporter), f.user("deleted", "", RoleImporter)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	// check — у строки row заказа fileID на складе cargo: atCargo кодов и Returned want (At — решение передачи decided).
	check := func(name string, cargo, fileID int64, row, atCargo int, want *MarkingReturned, decided int64) {
		t.Helper()
		time.Sleep(20 * time.Millisecond) // часы Windows идут шагами: следующая передача — позже прошлого решения
		rows, err := repo.MarkingCargoStock(ctx, cargo)
		must(err)
		i := slices.IndexFunc(rows, func(r MarkingCargoStockRow) bool { return r.FileID == fileID && r.SourceRow == row })
		if i < 0 {
			t.Errorf("%s: строки %d нет", name, row)
			return
		}
		got := rows[i].Returned
		if want != nil {
			shipment := f.importerShipment(decided)
			want.At, want.ImporterName = *shipment.DecidedAt, shipment.ImporterName
			if got != nil && got.At.Equal(want.At) {
				got.At = want.At
			}
		}
		if rows[i].AtCargo != atCargo || !reflect.DeepEqual(got, want) {
			t.Errorf("%s: у карго %d, возврат %+v; ждали %d, %+v", name, rows[i].AtCargo, got, atCargo, want)
		}
	}

	a := f.order(client.ID, true, map[int]int{5: 5, 6: 1, 7: 1})
	must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(a.ID, 5, 4), item(a.ID, 6, 1), item(a.ID, 7, 1)), cargo.ID))
	must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo2.ID, item(a.ID, 5, 1)), cargo2.ID))
	check("не отправляли", cargo.ID, a.ID, 5, 4, nil, 0)
	whole := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 2))
	check("ждёт", cargo.ID, a.ID, 5, 2, nil, 0)
	must(repo.RejectMarkingImporterShipment(ctx, whole, importer.ID, 0, "брак"))
	check("отклонена вся", cargo.ID, a.ID, 5, 4, &MarkingReturned{Boxes: []string{}, Count: 2, Note: "брак"}, whole)
	check("другой карго", cargo2.ID, a.ID, 5, 1, nil, 0)
	check("другая строка", cargo.ID, a.ID, 6, 1, nil, 0)
	again := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 1))
	check("отправлена снова", cargo.ID, a.ID, 5, 3, nil, 0)
	must(repo.AcceptMarkingImporterShipment(ctx, again, importer.ID, 0, nil, ""))
	check("принята снова", cargo.ID, a.ID, 5, 3, nil, 0)

	byDisabled, byDeleted := f.shipImporter(cargo.ID, disabled.ID, item(a.ID, 6, 1)), f.shipImporter(cargo.ID, deleted.ID, item(a.ID, 7, 1))
	_, err := repo.UpdateUser(ctx, disabled.ID, map[string]any{"disabled_at": time.Now()})
	must(err)
	_, err = repo.DeleteUser(ctx, deleted.ID, heir.ID)
	must(err)
	check("импортёр отключён", cargo.ID, a.ID, 6, 1, &MarkingReturned{Boxes: []string{}, Count: 1, Note: "Импортёр отключён", BySystem: true}, byDisabled)
	check("импортёр удалён", cargo.ID, a.ID, 7, 1, &MarkingReturned{Boxes: []string{}, Count: 1, Note: "Импортёр удалён", BySystem: true}, byDeleted)

	b := f.order(client.ID, true, map[int]int{5: 4, 6: 2, 7: 1})
	must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(b.ID, 5, 4), item(b.ID, 6, 2), item(b.ID, 7, 1)), cargo.ID))
	part := f.shipImporter(cargo.ID, importer.ID, item(b.ID, 5, 4), item(b.ID, 6, 2), item(b.ID, 7, 1))
	must(repo.AcceptMarkingImporterShipment(ctx, part, importer.ID, 7, []MarkingShipmentMissing{
		{FileID: b.ID, SourceRow: 5, Boxes: []string{"1-004-002", "1-004-003", "1-004-004"}, Codes: b.codes[5][1:]},
		{FileID: b.ID, SourceRow: 6, Codes: b.codes[6]}}, "нет коробок"))
	check("недостача", cargo.ID, b.ID, 5, 3, &MarkingReturned{Boxes: []string{"1-004-002", "1-004-003", "1-004-004"}, Count: 3, Note: "нет коробок"}, part)
	check("отклонена позиция", cargo.ID, b.ID, 6, 2, &MarkingReturned{Boxes: []string{}, Count: 2, Note: "нет коробок"}, part)
	check("приехала целиком", cargo.ID, b.ID, 7, 0, nil, 0)

	// Последняя передача строки отклонена, но её коды у карго уже не числятся: он отменил приёмку.
	c := f.order(client.ID, true, map[int]int{5: 2})
	must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(c.ID, 5, 1)), cargo.ID))
	must(repo.AcceptMarkingImporterShipment(ctx, f.shipImporter(cargo.ID, importer.ID, item(c.ID, 5, 1)), importer.ID, 0, nil, ""))
	undone := f.ship(client.ID, cargo.ID, item(c.ID, 5, 1))
	must(repo.AcceptMarkingShipment(ctx, undone, cargo.ID))
	rejected := f.shipImporter(cargo.ID, importer.ID, item(c.ID, 5, 1))
	must(repo.RejectMarkingImporterShipment(ctx, rejected, importer.ID, 0, "брак"))
	check("до отмены приёмки", cargo.ID, c.ID, 5, 1, &MarkingReturned{Boxes: []string{}, Count: 1, Note: "брак"}, rejected)

	// Те же коды прошли путь заново: приёмку отменили, клиент отозвал строку и прислал снова — прежний возврат не в счёт.
	d := f.order(client.ID, true, map[int]int{5: 1})
	first := f.ship(client.ID, cargo.ID, item(d.ID, 5, 1))
	must(repo.AcceptMarkingShipment(ctx, first, cargo.ID))
	old := f.shipImporter(cargo.ID, importer.ID, item(d.ID, 5, 1))
	must(repo.RejectMarkingImporterShipment(ctx, old, importer.ID, 0, "старый отказ"))
	check("до нового круга", cargo.ID, d.ID, 5, 1, &MarkingReturned{Boxes: []string{}, Count: 1, Note: "старый отказ"}, old)
	rows := []MarkingShipmentRow{{FileID: d.ID, SourceRow: 5}}
	must(repo.UndoMarkingShipmentRows(ctx, first, cargo.ID, rows))
	_, err = repo.RecallMarkingShipmentRows(ctx, first, client.ID, rows)
	must(err)
	must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(d.ID, 5, 1)), cargo.ID))
	check("новый круг", cargo.ID, d.ID, 5, 1, nil, 0)
	must(repo.UndoMarkingShipmentRows(ctx, undone, cargo.ID, rowsOf(c.ID, 5)))
	check("у карго кодов нет", cargo.ID, c.ID, 5, 0, nil, 0)
}

// Причина возврата на складе карго: недостача — видна; дослал часть кодов — не видна; отозвал досланное — видна снова;
// досланную приняли — не видна. Приёмку отменили и отклонили — видна причина отказа; пока передача снова ждёт — нет.
func TestMarkingCargoStockReturnedResent(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo, importer := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	a := f.order(client.ID, true, map[int]int{5: 4, 6: 2})
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check := func(name string, row, atCargo int, note string, count int) { // note "" — возврата нет
		t.Helper()
		time.Sleep(20 * time.Millisecond) // часы Windows идут шагами: следующее — позже
		rows, err := repo.MarkingCargoStock(ctx, cargo.ID)
		must(err)
		i := slices.IndexFunc(rows, func(r MarkingCargoStockRow) bool { return r.FileID == a.ID && r.SourceRow == row })
		if i < 0 {
			t.Fatalf("%s: строки %d нет", name, row)
		}
		got := MarkingReturned{}
		if rows[i].Returned != nil {
			got = *rows[i].Returned
		}
		if rows[i].AtCargo != atCargo || got.Note != note || got.Count != count {
			t.Errorf("%s: у карго %d, возврат %q (%d); ждали %d, %q (%d)", name, rows[i].AtCargo, got.Note, got.Count, atCargo, note, count)
		}
	}
	must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(a.ID, 5, 4), item(a.ID, 6, 2)), cargo.ID))

	short := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 4))
	must(repo.AcceptMarkingImporterShipment(ctx, short, importer.ID, 4, []MarkingShipmentMissing{
		{FileID: a.ID, SourceRow: 5, Boxes: []string{"1-004-002"}, Codes: a.codes[5][1:]}}, "нет коробки"))
	check("недостача", 5, 3, "нет коробки", 3)
	f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 1))
	check("дослана часть", 5, 2, "", 0)
	must(f.recallImporter(cargo.ID, rowsOf(a.ID, 5)))
	check("досланная отозвана", 5, 3, "нет коробки", 3)
	must(repo.AcceptMarkingImporterShipment(ctx, f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 1)), importer.ID, 0, nil, ""))
	check("досланная принята", 5, 2, "", 0)

	undone := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 6, 2))
	must(repo.AcceptMarkingImporterShipment(ctx, undone, importer.ID, 0, nil, ""))
	_, err := repo.UndoMarkingImporterShipment(ctx, undone, importer.ID)
	must(err)
	check("приёмка отменена", 6, 0, "", 0)
	must(repo.RejectMarkingImporterShipment(ctx, undone, importer.ID, 2, "привезли не то"))
	check("отклонена после отмены", 6, 2, "привезли не то", 2)
}

// progress — Progress накладных импортёра importer по id: строка progressLine на позицию. nil — сбой: сайт ждёт [].
func (f *shipmentsFixture) progress(importer int64) map[int64][]string {
	f.t.Helper()
	list, err := f.repo.MarkingImporterShipments(f.ctx, importer)
	if err != nil {
		f.t.Fatal(err)
	}
	out := map[int64][]string{}
	for _, s := range list {
		if s.Progress == nil {
			f.t.Errorf("накладная %d (%s): progress nil", s.ID, s.Status)
		}
		out[s.ID] = []string{}
		for _, p := range s.Progress {
			line := progressLine(p.FileID, p.SourceRow, [4]int{p.Accepted, p.Circulated, p.ClientWaiting, p.Handed}, p.ClientName, p.ClientAccepts)
			if p.Returned != nil {
				line += fmt.Sprintf(" вернул %d: %s", p.Returned.Count, p.Returned.Note)
			}
			out[s.ID] = append(out[s.ID], line)
		}
	}
	return out
}

// progressLine — counts — [принят, в обороте, ждёт клиента, у клиента].
func progressLine(file int64, row int, counts [4]int, client string, accepts bool) string {
	return fmt.Sprintf("%d/%d %v %q %v", file, row, counts, client, accepts)
}

// Progress в списке импортёра: у ждущей и отклонённой — пустой, у принятой — только её коды (недостача не в счёт), накладные
// списка не перемешиваются. До приёмки клиентом — clientWaiting, после — handed; отказ клиента — снова в обороте, причина
// только у накладной с кодами в обороте, после повторной передачи её нет. Клиента нет — ""/false (не создатель), без
// входа, отключён или уже не клиент — имя/false, коды сразу у клиента. В накладной по id и по ключу (логисту) Progress — nil.
// ClientName накладной — клиенты заказов её состава, при любом статусе.
func TestMarkingImporterShipmentsProgress(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	client, unnamed := f.user("client", "Клиент Алия", RoleClient), f.user("unnamed", "", RoleClient)
	supplier := f.user("supplier", "Поставщик", RoleSupplier)
	noEmail, disabled, moved := f.user("noemail", "Без входа", RoleClient), f.user("disabled", "Отключённый", RoleClient), f.user("moved", "Инвойсер", RoleInvoicer)
	must(repo.db.Exec(`UPDATE users SET email = 'progress-' || id || '@clients.invalid' WHERE id = ?`, noEmail.ID).Error)
	_, err := repo.UpdateUser(ctx, disabled.ID, map[string]any{"disabled_at": time.Now()})
	must(err)
	cargo, importer, importer2 := f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter), f.user("importer2", "", RoleImporter)

	a, b := f.order(client.ID, true, map[int]int{5: 4, 6: 2, 7: 2}), f.order(unnamed.ID, true, map[int]int{5: 3, 6: 1})
	f.setClient(a.ID, client.ID)
	f.setClient(b.ID, unnamed.ID)
	must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(a.ID, 5, 4), item(a.ID, 6, 2), item(a.ID, 7, 2)), cargo.ID))
	must(repo.AcceptMarkingShipment(ctx, f.ship(unnamed.ID, cargo.ID, item(b.ID, 5, 3), item(b.ID, 6, 1)), cargo.ID))
	first, err := repo.CreateMarkingImporterShipment(ctx, cargo.ID, importer.ID, "k1", []MarkingShipmentItem{item(a.ID, 6, 2), item(a.ID, 5, 2)})
	must(err)
	second, sent, rejected := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 2)), f.shipImporter(cargo.ID, importer.ID, item(a.ID, 7, 1)), f.shipImporter(cargo.ID, importer.ID, item(a.ID, 7, 1))
	must(repo.AcceptMarkingImporterShipment(ctx, first, importer.ID, 0, nil, ""))
	must(repo.AcceptMarkingImporterShipment(ctx, second, importer.ID, 0, nil, ""))
	must(repo.RejectMarkingImporterShipment(ctx, rejected, importer.ID, 0, "брак"))
	// Недостача: код строки 5 и вся строка 6 не приехали; потом приехали другой накладной.
	part := f.shipImporter(cargo.ID, importer.ID, item(b.ID, 5, 3), item(b.ID, 6, 1))
	must(repo.AcceptMarkingImporterShipment(ctx, part, importer.ID, 0, []MarkingShipmentMissing{
		{FileID: b.ID, SourceRow: 5, Codes: b.codes[5][:1]}, {FileID: b.ID, SourceRow: 6, Codes: b.codes[6]}}, "нет коробки"))
	rest := f.shipImporter(cargo.ID, importer.ID, item(b.ID, 5, 1))
	must(repo.AcceptMarkingImporterShipment(ctx, rest, importer.ID, 0, nil, ""))

	want := map[int64][]string{
		first:    {progressLine(a.ID, 5, [4]int{2}, "Клиент Алия", true), progressLine(a.ID, 6, [4]int{2}, "Клиент Алия", true)},
		second:   {progressLine(a.ID, 5, [4]int{2}, "Клиент Алия", true)},
		sent:     {},
		rejected: {},
		part:     {progressLine(b.ID, 5, [4]int{2}, unnamed.Email, true)},
		rest:     {progressLine(b.ID, 5, [4]int{1}, unnamed.Email, true)},
	}
	// check — все накладные импортёра; меняется только строка 5 первой.
	check := func(name string, counts [4]int, returned string) {
		t.Helper()
		want[first][0] = progressLine(a.ID, 5, counts, "Клиент Алия", true) + returned
		if got := f.progress(importer.ID); !reflect.DeepEqual(got, want) {
			t.Errorf("%s:\n%v\nждали\n%v", name, got, want)
		}
		time.Sleep(20 * time.Millisecond) // часы Windows идут шагами: следующая передача — позже прошлого решения
	}
	handOver := func(count int) int64 {
		t.Helper()
		op, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationHandover, first, "", []MarkingShipmentItem{item(a.ID, 5, count)}, nil, nil)
		must(err)
		return f.clientShipments(op)[0].ID
	}
	check("приняты", [4]int{2}, "")
	_, err = repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationCirculate, first, "", []MarkingShipmentItem{item(a.ID, 5, 2)}, nil, nil)
	must(err)
	check("в обороте", [4]int{0, 2}, "")
	bill := handOver(2)
	check("ждёт клиента", [4]int{0, 0, 2}, "")
	must(repo.RejectMarkingClientShipment(ctx, bill, client.ID, 0, "мятые коробки"))
	check("клиент отказал", [4]int{0, 2}, " вернул 2: мятые коробки")
	bill = handOver(1)
	check("передана снова", [4]int{0, 1, 1}, "")
	must(repo.AcceptMarkingClientShipment(ctx, bill, client.ID, 0, nil, ""))
	check("клиент принял", [4]int{0, 1, 0, 1}, "")

	byKey, err := repo.MarkingImporterShipmentByKey(ctx, cargo.ID, "k1")
	if err != nil || byKey.ID != first || byKey.Progress != nil || f.importerShipment(first).Progress != nil {
		t.Errorf("progress не в списке импортёра: %+v, %v", byKey, err)
	}
	if got := f.progress(importer2.ID); len(got) != 0 {
		t.Errorf("другой импортёр: %v", got)
	}

	// ClientName — клиенты заказов состава без повторов: известны и до приёмки, и у отклонённой, и в накладной по ключу.
	mixed := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 7, 1), item(b.ID, 6, 1))
	list, err := repo.MarkingImporterShipments(ctx, importer.ID)
	must(err)
	clients := map[int64]string{}
	for _, s := range list {
		clients[s.ID] = s.ClientName
	}
	both := []string{"Клиент Алия, " + unnamed.Email, unnamed.Email + ", Клиент Алия"}
	if clients[first] != "Клиент Алия" || clients[sent] != "Клиент Алия" || clients[rejected] != "Клиент Алия" || clients[part] != unnamed.Email ||
		!slices.Contains(both, clients[mixed]) || byKey.ClientName != "Клиент Алия" {
		t.Errorf("клиенты накладных: %v, по ключу %q", clients, byKey.ClientName)
	}

	for name, tc := range map[string]struct {
		client int64
		shown  string
	}{"без клиента": {0, ""}, "без входа": {noEmail.ID, "Без входа"}, "отключён": {disabled.ID, "Отключённый"}, "не клиент": {moved.ID, "Инвойсер"}} {
		o := f.clientOrder(supplier.ID, tc.client, cargo.ID, importer2.ID, map[int]int{5: 1})
		id := f.toImporter(o.ID, 5)[0]
		if got := f.importerShipment(id).ClientName; got != tc.shown {
			t.Errorf("%s: клиент накладной %q", name, got)
		}
		for _, counts := range [][4]int{{0, 1}, {0, 0, 0, 1}} {
			if got, want := f.progress(importer2.ID)[id], []string{progressLine(o.ID, 5, counts, tc.shown, false)}; !slices.Equal(got, want) {
				t.Errorf("%s: %v, ждали %v", name, got, want)
			}
			if counts[1] == 1 {
				f.operate(importer2.ID, MarkingOperationHandover, item(o.ID, 5, 1))
			}
		}
	}
}

// Даты в Progress — по кодам строки в этой накладной: CirculatedAt — последний ввод в оборот, CirculatedSince — самый ранний
// среди ещё не переданных, WaitingSince — самая ранняя накладная, ждущая клиента, HandedAt — когда клиент принял, а без
// накладной — сама передача. У другой накладной той же строки дат нет.
func TestMarkingImporterShipmentsProgressDates(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo, importer := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	a, b := f.order(client.ID, true, map[int]int{5: 8}), f.order(client.ID, true, map[int]int{5: 3}) // у b клиент не указан
	f.setClient(a.ID, client.ID)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		time.Sleep(20 * time.Millisecond) // часы Windows идут шагами: следующее — позже
	}
	must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(a.ID, 5, 8), item(b.ID, 5, 3)), cargo.ID))
	accept := func(items ...MarkingShipmentItem) int64 {
		t.Helper()
		id := f.shipImporter(cargo.ID, importer.ID, items...)
		must(repo.AcceptMarkingImporterShipment(ctx, id, importer.ID, 0, nil, ""))
		return id
	}
	first, second, other := accept(item(a.ID, 5, 6)), accept(item(a.ID, 5, 2)), accept(item(b.ID, 5, 3))
	// operate — шаг kind с count кодами накладной bill: когда сделан и id операции.
	operate := func(kind string, bill, file int64, count int) (*time.Time, int64) {
		t.Helper()
		id, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, kind, bill, "", []MarkingShipmentItem{item(file, 5, count)}, nil, nil)
		must(err)
		operation, err := repo.MarkingImporterOperation(ctx, id)
		must(err)
		return &operation.CreatedAt, id
	}
	// counts — принят, в обороте, ждёт клиента, у клиента; dates — CirculatedAt, CirculatedSince, WaitingSince, HandedAt.
	check := func(name string, bill int64, counts [4]int, dates [4]*time.Time) {
		t.Helper()
		list, err := repo.MarkingImporterShipments(ctx, importer.ID)
		must(err)
		i := slices.IndexFunc(list, func(s MarkingImporterShipment) bool { return s.ID == bill })
		if i < 0 || len(list[i].Progress) != 1 {
			t.Fatalf("%s: накладная %d: %+v", name, bill, list)
		}
		p := list[i].Progress[0]
		if got := [4]int{p.Accepted, p.Circulated, p.ClientWaiting, p.Handed}; got != counts {
			t.Errorf("%s: числа %v, ждали %v", name, got, counts)
		}
		for j, got := range [4]*time.Time{p.CirculatedAt, p.CirculatedSince, p.WaitingSince, p.HandedAt} {
			if want := dates[j]; (got == nil) != (want == nil) || got != nil && !got.Equal(*want) {
				t.Errorf("%s: %s %v, ждали %v", name, [4]string{"circulatedAt", "circulatedSince", "waitingSince", "handedAt"}[j], got, want)
			}
		}
	}

	check("принята", first, [4]int{6}, [4]*time.Time{})
	early, _ := operate(MarkingOperationCirculate, first, a.ID, 2)
	check("в обороте часть", first, [4]int{4, 2}, [4]*time.Time{early, early})
	late, _ := operate(MarkingOperationCirculate, first, a.ID, 3)
	check("в обороте ещё", first, [4]int{1, 5}, [4]*time.Time{late, early})

	_, op := operate(MarkingOperationHandover, first, a.ID, 2) // уходят введённые раньше: ждут передачи поздние
	waybill := f.clientShipments(op)[0]
	check("ждёт клиента", first, [4]int{1, 3, 2}, [4]*time.Time{late, late, &waybill.CreatedAt})
	_, op = operate(MarkingOperationHandover, first, a.ID, 1)
	next := f.clientShipments(op)[0]
	check("ждут две накладные", first, [4]int{1, 2, 3}, [4]*time.Time{late, late, &waybill.CreatedAt})
	must(repo.AcceptMarkingClientShipment(ctx, waybill.ID, client.ID, 0, nil, ""))
	handed := f.clientShipment(waybill.ID).DecidedAt
	check("клиент принял первую", first, [4]int{1, 2, 1, 2}, [4]*time.Time{late, late, &next.CreatedAt, handed})
	must(repo.RejectMarkingClientShipment(ctx, next.ID, client.ID, 0, "не то"))
	check("клиент отказал во второй", first, [4]int{1, 3, 0, 2}, [4]*time.Time{late, late, nil, handed})
	check("другая накладная строки", second, [4]int{2}, [4]*time.Time{})

	// Клиента нет — накладной нет, коды сразу у клиента: дата — сама передача.
	circulated, _ := operate(MarkingOperationCirculate, other, b.ID, 3)
	at, op := operate(MarkingOperationHandover, other, b.ID, 2)
	if got := f.clientShipments(op); len(got) != 0 {
		t.Fatalf("накладные без клиента: %+v", got)
	}
	check("без накладной", other, [4]int{0, 1, 0, 2}, [4]*time.Time{circulated, circulated, nil, at})
}

// Recipient в списке импортёра — кому по накладным ушли коды строки: клиент заказа или покупатель вместо него, через «, » без
// повторов, и после приёмки; не переданы, отказ (коды снова у импортёра), отзыв и передача без накладной — "".
func TestMarkingImporterShipmentsProgressRecipient(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, buyer, noEmail := f.user("client", "Тест Клиент", RoleClient), f.user("buyer", "Другой Клиент", RoleClient), f.user("noemail", "Без входа", RoleClient)
	supplier, cargo, importer := f.user("supplier", "", RoleSupplier), f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(repo.db.Exec(`UPDATE users SET email = 'recipient-' || id || '@clients.invalid' WHERE id = ?`, noEmail.ID).Error)
	a := f.clientOrder(supplier.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 4, 6: 1})
	b := f.clientOrder(supplier.ID, noEmail.ID, cargo.ID, importer.ID, map[int]int{5: 1})
	redirect := func(items ...MarkingShipmentItem) int64 {
		t.Helper()
		op, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationHandover, 0, "", items, nil, map[int64]int64{client.ID: buyer.ID})
		must(err)
		return f.clientShipments(op)[0].ID
	}
	check := func(name, five, six string) {
		t.Helper()
		list, err := repo.MarkingImporterShipments(ctx, importer.ID)
		must(err)
		got := map[string]string{}
		for _, shipment := range list {
			for _, row := range shipment.Progress {
				got[fmt.Sprintf("%d/%d", row.FileID, row.SourceRow)] = row.Recipient
				if want := map[int64]int64{a.ID: client.ID, b.ID: noEmail.ID}[row.FileID]; row.ClientID != want {
					t.Errorf("%s: клиент заказа %d, ждали %d", name, row.ClientID, want)
				}
			}
		}
		want := map[string]string{fmt.Sprintf("%d/5", a.ID): five, fmt.Sprintf("%d/6", a.ID): six, fmt.Sprintf("%d/5", b.ID): ""}
		if !maps.Equal(got, want) {
			t.Errorf("%s: %v, ждали %v", name, got, want)
		}
	}
	check("не переданы", "", "")
	first := redirect(item(a.ID, 5, 1), item(a.ID, 6, 1))
	check("переадресованы", "Другой Клиент", "Другой Клиент")
	must(repo.RejectMarkingClientShipment(ctx, first, buyer.ID, 0, "не заказывали"))
	check("получатель отказал", "", "")
	own := f.handOver(importer.ID, item(a.ID, 5, 1))
	check("клиенту заказа", "Тест Клиент", "")
	second, third := redirect(item(a.ID, 5, 1)), redirect(item(a.ID, 5, 1))
	check("обоим, покупателю дважды", "Другой Клиент, Тест Клиент", "")
	must(repo.AcceptMarkingClientShipment(ctx, second, buyer.ID, 0, nil, ""))
	must(repo.RecallMarkingClientShipment(ctx, third, importer.ID))
	must(repo.RejectMarkingClientShipment(ctx, own, client.ID, 0, "брак"))
	check("покупатель принял, клиент отказал", "Другой Клиент", "")
	f.operate(importer.ID, MarkingOperationHandover, item(b.ID, 5, 1))
	check("передано без накладной", "Другой Клиент", "")
}

// ИИН/БИН для следующего акта — из последних актов этого же импортёра: продавца — у накладных, клиента — в progress; актов с
// клиентом нет — "", у заказа без клиента — 0 и "". Акты другого импортёра с тем же клиентом не видны, даже доставшиеся по
// наследству при его удалении; передача без акта и ввод в оборот с похожими данными не в счёт.
func TestMarkingImporterShipmentsProgressClientBin(t *testing.T) {
	f := newShipmentsFixture(t)
	supplier, cargo := f.user("supplier", "", RoleSupplier), f.user("cargo", "", RoleCargo)
	importer, other := f.user("importer", "", RoleImporter), f.user("other", "", RoleImporter)
	known, unknown := f.user("known", "", RoleClient), f.user("unknown", "", RoleClient)
	rows := map[int]int{5: 4}
	a, b, none := f.clientOrder(supplier.ID, known.ID, cargo.ID, importer.ID, rows), f.clientOrder(supplier.ID, unknown.ID, cargo.ID, importer.ID, rows),
		f.clientOrder(supplier.ID, 0, cargo.ID, importer.ID, rows)
	foreign := f.clientOrder(supplier.ID, known.ID, cargo.ID, other.ID, rows)
	act := func(seller string, client int64, buyer string) JSON {
		return JSON(fmt.Sprintf(`{"sellerBin":"%s","buyers":[{"clientId":%d,"name":"","bin":"%s"}]}`, seller, client, buyer))
	}
	operate := func(importer int64, kind string, fileID int64, details JSON) {
		t.Helper()
		if _, err := f.repo.CreateMarkingImporterOperation(f.ctx, importer, kind, 0, "", []MarkingShipmentItem{item(fileID, 5, 1)}, details, nil); err != nil {
			t.Fatal(err)
		}
	}
	// check — ИИН/БИН продавца seller у всех накладных импортёра id, клиентов — bins (клиент → ИИН/БИН); у остальных заказов — пусто.
	check := func(name string, id int64, seller string, bins map[int64]string, orders map[int64]int64) {
		t.Helper()
		list, err := f.repo.MarkingImporterShipments(f.ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		got, want := map[int64]string{}, map[int64]string{}
		for _, shipment := range list {
			if shipment.ImporterBin != seller {
				t.Errorf("%s, накладная %d: продавец %q, ждали %q", name, shipment.ID, shipment.ImporterBin, seller)
			}
			for _, row := range shipment.Progress {
				got[row.FileID] = fmt.Sprintf("%d %q", row.ClientID, row.ClientBin)
			}
		}
		for file, client := range orders {
			want[file] = fmt.Sprintf("%d %q", client, bins[client])
		}
		if !maps.Equal(got, want) {
			t.Errorf("%s, клиенты по заказам: %v, ждали %v", name, got, want)
		}
	}
	own, others := map[int64]int64{a.ID: known.ID, b.ID: unknown.ID, none.ID: 0}, map[int64]int64{foreign.ID: known.ID}

	// Ввод в оборот (его записал clientOrder) — с данными, похожими на акт.
	if err := f.repo.db.Exec(`UPDATE marking_importer_operations SET details = ? WHERE importer_id = ?`, act("999999999999", known.ID, "999999999999"), importer.ID).Error; err != nil {
		t.Fatal(err)
	}
	check("до передач", importer.ID, "", nil, own)
	operate(other.ID, MarkingOperationHandover, foreign.ID, act("111111111111", known.ID, "222222222222"))
	check("акт только у другого импортёра", importer.ID, "", nil, own)
	operate(importer.ID, MarkingOperationHandover, a.ID, act("333333333333", known.ID, "444444444444"))
	check("первый акт", importer.ID, "333333333333", map[int64]string{known.ID: "444444444444"}, own)
	operate(importer.ID, MarkingOperationHandover, a.ID, act("555555555555", known.ID, "666666666666"))
	check("второй акт", importer.ID, "555555555555", map[int64]string{known.ID: "666666666666"}, own)
	// Акт с другим клиентом: у прежнего ИИН/БИН остаётся из последнего акта с ним, продавец — из последнего акта вообще.
	operate(importer.ID, MarkingOperationHandover, b.ID, act("121212121212", unknown.ID, "343434343434"))
	both := map[int64]string{known.ID: "666666666666", unknown.ID: "343434343434"}
	check("акт с другим клиентом", importer.ID, "121212121212", both, own)
	// Заказ без клиента — акт без покупателей: продавец из него, клиенты прежние.
	operate(importer.ID, MarkingOperationHandover, none.ID, JSON(`{"sellerBin":"565656565656","buyers":[]}`))
	check("акт без покупателей", importer.ID, "565656565656", both, own)

	operate(importer.ID, MarkingOperationHandover, a.ID, nil)
	operate(other.ID, MarkingOperationHandover, foreign.ID, act("777777777777", known.ID, "888888888888"))
	check("без акта и чужой позже", importer.ID, "565656565656", both, own)
	check("другой импортёр", other.ID, "777777777777", map[int64]string{known.ID: "888888888888"}, others)
	// Как при удалении импортёра (DeleteUser): его операции — у наследника, с именем удалённого.
	if err := f.repo.db.Exec(`UPDATE marking_importer_operations SET importer_id = ?, importer_deleted_name = 'Удалён' WHERE importer_id = ?`, importer.ID, other.ID).Error; err != nil {
		t.Fatal(err)
	}
	check("операции удалённого импортёра", importer.ID, "565656565656", both, own)
}

// MarkingImporterSteps — строк заказа, где коды импортёра ждут его приёмки, ввода в оборот и передачи клиенту; строка с кодами
// на двух шагах — в обоих. Отмена приёмки — снова ждут, отказ импортёра и передача клиенту — не в счёте, отказ, недостача и
// отзыв накладной клиенту — снова «передать». Чужому импортёру и по другому заказу — пусто.
func TestMarkingImporterSteps(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	importer, stranger := f.user("importer", "", RoleImporter), f.user("stranger", "", RoleImporter)
	o, empty := f.order(client.ID, true, map[int]int{5: 3, 6: 2, 7: 1}), f.order(client.ID, true, map[int]int{5: 1})
	f.setClient(o.ID, client.ID)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check := func(name string, want map[int64]MarkingImporterSteps) {
		t.Helper()
		if got, err := repo.MarkingImporterSteps(ctx, importer.ID, []int64{o.ID, empty.ID}); err != nil || !maps.Equal(got, want) {
			t.Errorf("%s: %+v, %v; ждали %+v", name, got, err, want)
		}
		if got, err := repo.MarkingImporterSteps(ctx, stranger.ID, []int64{o.ID, empty.ID}); err != nil || len(got) != 0 {
			t.Errorf("%s, чужой импортёр: %+v, %v", name, got, err)
		}
	}
	none := map[int64]MarkingImporterSteps{}
	steps := func(waiting, circulate, hand int) map[int64]MarkingImporterSteps {
		return map[int64]MarkingImporterSteps{o.ID: {Waiting: waiting, Circulate: circulate, Hand: hand}}
	}
	if got, err := repo.MarkingImporterSteps(ctx, importer.ID, nil); err != nil || got == nil || len(got) != 0 {
		t.Errorf("без заказов: %v, %v", got, err)
	}

	must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(o.ID, 5, 3), item(o.ID, 6, 2), item(o.ID, 7, 1)), cargo.ID))
	check("у логиста", none)
	both := []MarkingShipmentItem{item(o.ID, 5, 3), item(o.ID, 6, 2)}
	must(repo.RejectMarkingImporterShipment(ctx, f.shipImporter(cargo.ID, importer.ID, both...), importer.ID, 0, "нет"))
	check("отклонил", none)
	bill := f.shipImporter(cargo.ID, importer.ID, both...)
	check("ждут приёмки", steps(2, 0, 0))
	must(repo.AcceptMarkingImporterShipment(ctx, bill, importer.ID, 0, nil, ""))
	check("принял", steps(0, 2, 0))
	_, err := repo.UndoMarkingImporterShipment(ctx, bill, importer.ID)
	must(err)
	check("отменил приёмку", steps(2, 0, 0))
	must(repo.AcceptMarkingImporterShipment(ctx, bill, importer.ID, 0, nil, ""))

	f.operate(importer.ID, MarkingOperationCirculate, item(o.ID, 5, 2))
	check("часть строки в обороте", steps(0, 2, 1))
	f.operate(importer.ID, MarkingOperationCirculate, item(o.ID, 5, 1), item(o.ID, 6, 2))
	check("всё в обороте", steps(0, 0, 2))

	handed := f.handOver(importer.ID, both...)
	check("ждут клиента", none)
	must(repo.RejectMarkingClientShipment(ctx, handed, client.ID, 0, "нет"))
	check("клиент отклонил", steps(0, 0, 2))
	handed = f.handOver(importer.ID, both...)
	must(repo.RecallMarkingClientShipment(ctx, handed, importer.ID))
	check("импортёр отозвал", steps(0, 0, 2))
	handed = f.handOver(importer.ID, both...)
	must(repo.AcceptMarkingClientShipment(ctx, handed, client.ID, 0,
		[]MarkingShipmentMissing{{FileID: o.ID, SourceRow: 5, Codes: o.codes[5][:1]}}, "не хватает"))
	check("клиент принял с недостачей", steps(0, 0, 1))
	must(repo.AcceptMarkingClientShipment(ctx, f.handOver(importer.ID, item(o.ID, 5, 1)), client.ID, 0, nil, ""))
	check("всё у клиента", none)
}
