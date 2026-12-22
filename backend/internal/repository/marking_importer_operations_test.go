package repository

import (
	"errors"
	"slices"
	"testing"
)

// marks — circulation_id и handover_id кодов строки row заказа fileID по порядку выдачи (0 — шага не было).
func (f *shipmentsFixture) marks(fileID int64, row int) (circulated, handed []int64) {
	f.t.Helper()
	for column, out := range map[string]*[]int64{"circulation_id": &circulated, "handover_id": &handed} {
		*out = []int64{}
		if err := f.repo.db.Model(&MarkingCode{}).Where("file_id = ? AND source_row = ?", fileID, row).Order("id").
			Pluck("COALESCE("+column+", 0)", out).Error; err != nil {
			f.t.Fatal(err)
		}
	}
	return circulated, handed
}

// importerStock — склад импортёра по строкам заказа fileID: [принят, в обороте, передан].
func (f *shipmentsFixture) importerStock(importer, fileID int64) map[int][3]int {
	f.t.Helper()
	rows, err := f.repo.MarkingImporterStock(f.ctx, importer)
	if err != nil {
		f.t.Fatal(err)
	}
	out := map[int][3]int{}
	for _, row := range rows {
		if row.FileID == fileID {
			out[row.SourceRow] = [3]int{row.Accepted, row.Circulated, row.Handed}
		}
	}
	return out
}

// operate — операция kind импортёра importer без ключа; ошибка — сбой теста.
func (f *shipmentsFixture) operate(importer int64, kind string, items ...MarkingShipmentItem) int64 {
	f.t.Helper()
	id, err := f.repo.CreateMarkingImporterOperation(f.ctx, importer, kind, "", items)
	if err != nil {
		f.t.Fatalf("операция %s %+v: %v", kind, items, err)
	}
	return id
}

// Склад импортёра — только коды принятых им передач от карго; ввод в оборот помечает самые ранние не введённые,
// передача клиенту — только введённые и не переданные; нехватка (в том числе коды ждущей приёмки передачи и чужого
// импортёра) — ErrMarkingStockShort без записи, stock — сколько доступно для шага; ключ — свой у импортёра и вида.
// CHECK: в оборот — только код в передаче импортёру, клиенту — только введённый в оборот.
func TestMarkingImporterOperation(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client := f.user("client", "Клиент Склад", RoleClient)
	cargo := f.user("cargo", "Карго Восток", RoleCargo)
	importer, importer2 := f.user("importer", "Импортёр Алматы", RoleImporter), f.user("importer2", "", RoleImporter)
	a := f.order(client.ID, true, map[int]int{5: 4, 6: 2})
	in := f.ship(client.ID, cargo.ID, item(a.ID, 5, 4), item(a.ID, 6, 2))
	if err := repo.AcceptMarkingShipment(ctx, in, cargo.ID); err != nil {
		t.Fatal(err)
	}
	accepted := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 3))
	if err := repo.AcceptMarkingImporterShipment(ctx, accepted, importer.ID, 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	f.shipImporter(cargo.ID, importer.ID, item(a.ID, 6, 2)) // ждёт приёмки: ещё не у импортёра

	if got := f.importerStock(importer.ID, a.ID); len(got) != 1 || got[5] != [3]int{3, 0, 0} {
		t.Errorf("склад импортёра: %v", got)
	}
	rows, err := repo.MarkingImporterStock(ctx, importer.ID)
	if err != nil || len(rows) != 1 || rows[0].ClientName != "Клиент Склад" || rows[0].FileName != "заказ.xlsx" || rows[0].FileCreatedAt.IsZero() {
		t.Errorf("строка склада импортёра: %+v, %v", rows, err)
	}
	if got := f.importerStock(importer2.ID, a.ID); len(got) != 0 {
		t.Errorf("склад другого импортёра: %v", got)
	}
	// Заказ сотрудника, не отправленный на модерацию: в списке и на просмотр — только импортёру, принявшему его коды.
	staff := f.user("staff", "Модератор", RoleModerator)
	if err := repo.db.Model(&MarkingFile{}).Where("id = ?", a.ID).Updates(map[string]any{"created_by": staff.ID, "sent_count": 0}).Error; err != nil {
		t.Fatal(err)
	}
	for id, want := range map[int64]bool{importer.ID: true, importer2.ID: false} {
		held, err := repo.MarkingImporterFiles(ctx, id, []int64{a.ID})
		if err != nil || slices.Contains(held, a.ID) != want {
			t.Errorf("коды заказа у импортёра %d: %v, %v", id, held, err)
		}
		list, err := repo.MarkingFiles(ctx, id, true)
		if err != nil || slices.ContainsFunc(list, func(file MarkingFileSummary) bool { return file.ID == a.ID }) != want {
			t.Errorf("заказ в списке импортёра %d: нужно %v, %v", id, want, err)
		}
	}
	if err := repo.db.Model(&MarkingFile{}).Where("id = ?", a.ID).Updates(map[string]any{"created_by": client.ID, "sent_count": 2}).Error; err != nil {
		t.Fatal(err)
	}

	for name, tc := range map[string]struct {
		importer int64
		kind     string
		items    []MarkingShipmentItem
		stock    int
	}{
		"в оборот, ждёт приёмки":    {importer.ID, MarkingOperationCirculate, []MarkingShipmentItem{item(a.ID, 6, 1)}, 0},
		"в оборот больше, чем есть": {importer.ID, MarkingOperationCirculate, []MarkingShipmentItem{item(a.ID, 5, 4)}, 3},
		"в оборот, чужой импортёр":  {importer2.ID, MarkingOperationCirculate, []MarkingShipmentItem{item(a.ID, 5, 1)}, 0},
		"клиенту не введённые":      {importer.ID, MarkingOperationHandover, []MarkingShipmentItem{item(a.ID, 5, 1)}, 0},
		"клиенту, ждёт приёмки":     {importer.ID, MarkingOperationHandover, []MarkingShipmentItem{item(a.ID, 6, 1)}, 0},
	} {
		err := f.guarded(func() error {
			_, err := repo.CreateMarkingImporterOperation(ctx, tc.importer, tc.kind, "", tc.items)
			return err
		})
		var short *MarkingStockShortError
		if !errors.As(err, &short) || !errors.Is(err, ErrMarkingStockShort) || len(short.Short) != 1 || short.Short[0].Stock != tc.stock {
			t.Errorf("%s: %v", name, err)
		}
	}
	if circulated, handed := f.marks(a.ID, 5); !slices.Equal(circulated, []int64{0, 0, 0, 0}) || !slices.Equal(handed, []int64{0, 0, 0, 0}) {
		t.Errorf("записано: %v %v", circulated, handed)
	}
	if err := f.guarded(func() error {
		_, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, "other", "", []MarkingShipmentItem{item(a.ID, 5, 1)})
		return err
	}); err == nil {
		t.Error("неизвестный вид операции")
	}

	first, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationCirculate, "k1", []MarkingShipmentItem{item(a.ID, 5, 2)})
	if err != nil {
		t.Fatal(err)
	}
	if circulated, _ := f.marks(a.ID, 5); !slices.Equal(circulated, []int64{first, first, 0, 0}) {
		t.Errorf("в обороте строки 5: %v", circulated)
	}
	got, err := repo.MarkingImporterOperation(ctx, first)
	if err != nil || got.Kind != MarkingOperationCirculate || got.CodeCount != 2 || got.ImporterID != importer.ID || got.RequestKey == nil ||
		*got.RequestKey != "k1" || got.CreatedAt.IsZero() || got.ImporterDeletedName != nil {
		t.Errorf("операция: %+v, %v", got, err)
	}
	if err := f.guarded(func() error {
		_, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationCirculate, "k1", []MarkingShipmentItem{item(a.ID, 5, 1)})
		return err
	}); !errors.Is(err, ErrMarkingShipmentKeyTaken) {
		t.Errorf("тот же ключ: %v", err)
	}
	if got, err := repo.MarkingImporterOperationByKey(ctx, importer.ID, MarkingOperationCirculate, "k1"); err != nil || got.ID != first {
		t.Errorf("по ключу: %+v, %v", got, err)
	}
	for name, tc := range map[string]struct {
		importer int64
		kind     string
	}{"другой вид": {importer.ID, MarkingOperationHandover}, "чужой импортёр": {importer2.ID, MarkingOperationCirculate}} {
		if _, err := repo.MarkingImporterOperationByKey(ctx, tc.importer, tc.kind, "k1"); !errors.Is(err, ErrNotFound) {
			t.Errorf("по ключу, %s: %v", name, err)
		}
	}

	// Тот же ключ у другого вида — можно; клиенту — только введённые, самые ранние.
	handed, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationHandover, "k1", []MarkingShipmentItem{item(a.ID, 5, 1)})
	if err != nil {
		t.Fatal(err)
	}
	if circulated, handedIDs := f.marks(a.ID, 5); !slices.Equal(circulated, []int64{first, first, 0, 0}) || !slices.Equal(handedIDs, []int64{handed, 0, 0, 0}) {
		t.Errorf("после передачи клиенту: %v %v", circulated, handedIDs)
	}
	if got := f.importerStock(importer.ID, a.ID); got[5] != [3]int{1, 1, 1} {
		t.Errorf("склад после передачи клиенту: %v", got)
	}
	if err := f.guarded(func() error {
		_, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationHandover, "", []MarkingShipmentItem{item(a.ID, 5, 2)})
		return err
	}); !errors.Is(err, ErrMarkingStockShort) {
		t.Errorf("клиенту больше, чем в обороте: %v", err)
	}
	f.operate(importer.ID, MarkingOperationCirculate, item(a.ID, 5, 1))
	if got := f.importerStock(importer.ID, a.ID); got[5] != [3]int{0, 2, 1} {
		t.Errorf("склад после второго ввода: %v", got)
	}

	// CHECK: код не в передаче импортёру не вводится в оборот, не введённый — не передаётся клиенту.
	if err := f.guarded(func() error {
		return repo.db.Exec(`UPDATE marking_codes SET circulation_id = ? WHERE file_id = ? AND source_row = 5 AND importer_shipment_id IS NULL`, first, a.ID).Error
	}); err == nil {
		t.Error("CHECK пропустил ввод в оборот кода не у импортёра")
	}
	if err := f.guarded(func() error {
		return repo.db.Exec(`UPDATE marking_codes SET circulation_id = NULL WHERE handover_id = ?`, handed).Error
	}); err == nil {
		t.Error("CHECK пропустил передачу клиенту не введённого кода")
	}
	// Код у импортёра нельзя удалить (триггер marking_codes_keep_shipped).
	if err := f.guarded(func() error { return repo.DeleteMarkingCodes(ctx, a.ID, []int{5}) }); !errors.Is(err, ErrMarkingCodesShipped) {
		t.Errorf("удаление кодов: %v", err)
	}
}

// Удаление импортёра: его операции — наследнику, имя сохраняется (один раз: удаление наследника его не меняет), ключ
// запроса обнуляется; склад и коды не трогаются. Без этого FK importer_id не дал бы удалить сотрудника.
func TestDeleteUserMarkingImporterOperations(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	heir, heir2 := f.user("heir", "Наследник", RoleAdmin), f.user("heir2", "Второй", RoleAdmin)
	client := f.user("client", "", RoleClient)
	cargo := f.user("cargo", "", RoleCargo)
	importer := f.user("importer", "Импортёр Алматы", RoleImporter)
	a := f.order(client.ID, true, map[int]int{5: 3})
	in := f.ship(client.ID, cargo.ID, item(a.ID, 5, 3))
	if err := repo.AcceptMarkingShipment(ctx, in, cargo.ID); err != nil {
		t.Fatal(err)
	}
	accepted := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 2))
	if err := repo.AcceptMarkingImporterShipment(ctx, accepted, importer.ID, 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	circulate, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationCirculate, "k1", []MarkingShipmentItem{item(a.ID, 5, 2)})
	if err != nil {
		t.Fatal(err)
	}
	handover := f.operate(importer.ID, MarkingOperationHandover, item(a.ID, 5, 2)) // все: с кодами на складе не удалить

	if _, err := repo.DeleteUser(ctx, importer.ID, heir.ID); err != nil {
		t.Fatalf("удаление импортёра: %v", err)
	}
	if _, err := repo.DeleteUser(ctx, heir.ID, heir2.ID); err != nil {
		t.Fatalf("удаление наследника: %v", err)
	}
	for _, id := range []int64{circulate, handover} {
		got, err := repo.MarkingImporterOperation(ctx, id)
		if err != nil || got.ImporterID != heir2.ID || got.ImporterDeletedName == nil || *got.ImporterDeletedName != "Импортёр Алматы" || got.RequestKey != nil {
			t.Errorf("операция %d после удаления: %+v, %v", id, got, err)
		}
	}
	if circulated, handed := f.marks(a.ID, 5); !slices.Equal(circulated, []int64{circulate, circulate, 0}) || !slices.Equal(handed, []int64{handover, handover, 0}) {
		t.Errorf("коды после удаления: %v %v", circulated, handed)
	}
}
