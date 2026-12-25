package repository

import (
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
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
	id, err := f.repo.CreateMarkingImporterOperation(f.ctx, importer, kind, 0, "", items, nil, nil)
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
			_, err := repo.CreateMarkingImporterOperation(ctx, tc.importer, tc.kind, 0, "", tc.items, nil, nil)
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
		_, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, "other", 0, "", []MarkingShipmentItem{item(a.ID, 5, 1)}, nil, nil)
		return err
	}); err == nil {
		t.Error("неизвестный вид операции")
	}

	first, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationCirculate, 0, "k1", []MarkingShipmentItem{item(a.ID, 5, 2)}, nil, nil)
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
		_, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationCirculate, 0, "k1", []MarkingShipmentItem{item(a.ID, 5, 1)}, nil, nil)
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
	handed, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationHandover, 0, "k1", []MarkingShipmentItem{item(a.ID, 5, 1)}, nil, nil)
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
		_, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationHandover, 0, "", []MarkingShipmentItem{item(a.ID, 5, 2)}, nil, nil)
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
	circulate, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationCirculate, 0, "k1", []MarkingShipmentItem{item(a.ID, 5, 2)}, nil, nil)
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

// Операция по накладной от логиста: строка заказа — в двух принятых накладных, ввод в оборот и передача по второй не
// трогают более ранние коды первой, Progress обеих верен на каждом шаге. Кодов в накладной меньше (хотя на складе
// хватает), накладная чужая, несуществующая или ждёт приёмки, коды в ней не введены — *MarkingStockShortError со Stock этой накладной, не
// записано ничего: ни пометок, ни операции, ни накладной клиенту. Без накладной (0) — коды всех принятых.
func TestMarkingImporterOperationShipment(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "Клиент Алия", RoleClient), f.user("cargo", "", RoleCargo)
	importer, importer2 := f.user("importer", "", RoleImporter), f.user("importer2", "", RoleImporter)
	a := f.order(client.ID, true, map[int]int{5: 6, 6: 1})
	f.setClient(a.ID, client.ID)
	if err := repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(a.ID, 5, 6), item(a.ID, 6, 1)), cargo.ID); err != nil {
		t.Fatal(err)
	}
	arrive := func(importer int64, items ...MarkingShipmentItem) int64 {
		t.Helper()
		id := f.shipImporter(cargo.ID, importer, items...)
		if err := repo.AcceptMarkingImporterShipment(ctx, id, importer, 0, nil, ""); err != nil {
			t.Fatal(err)
		}
		return id
	}
	// Коды строки 5 по порядку: первая, первая, вторая, вторая, чужая, ждущая.
	first, second := arrive(importer.ID, item(a.ID, 5, 2)), arrive(importer.ID, item(a.ID, 5, 2), item(a.ID, 6, 1))
	foreign, waiting := arrive(importer2.ID, item(a.ID, 5, 1)), f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 1))

	operate := func(kind string, shipment int64, items ...MarkingShipmentItem) int64 {
		t.Helper()
		id, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, kind, shipment, "", items, nil, nil)
		if err != nil {
			t.Fatalf("%s по накладной %d: %v", kind, shipment, err)
		}
		return id
	}
	state := func() string {
		t.Helper()
		var counts [2]int64
		for i, model := range []any{&MarkingImporterOperation{}, &MarkingClientShipment{}} {
			if err := repo.db.Model(model).Where("importer_id IN ?", []int64{importer.ID, importer2.ID}).Count(&counts[i]).Error; err != nil {
				t.Fatal(err)
			}
		}
		out := fmt.Sprint(counts)
		for _, row := range []int{5, 6} {
			circulated, handed := f.marks(a.ID, row)
			out += fmt.Sprint(circulated, handed, f.toClient(a.ID, row))
		}
		return out
	}
	// short — отказ: stock — сколько доступно строки 5 в накладной. Без guarded: он сам откатил бы записанное.
	short := func(name, kind string, shipment int64, stock int, items ...MarkingShipmentItem) {
		t.Helper()
		before := state()
		_, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, kind, shipment, "", items, nil, nil)
		var lack *MarkingStockShortError
		if !errors.As(err, &lack) || !slices.Equal(lack.Short, []MarkingStockShort{{FileID: a.ID, SourceRow: 5, Stock: stock}}) {
			t.Errorf("%s: %v, ждали нехватку, есть %d", name, err, stock)
		}
		if after := state(); after != before {
			t.Errorf("%s: записано\nбыло  %s\nстало %s", name, before, after)
		}
	}
	// check — [принят, в обороте, ждёт клиента, у клиента] строки 5 первой и второй накладной.
	check := func(name string, inFirst, inSecond [4]int) {
		t.Helper()
		got := f.progress(importer.ID)
		for id, want := range map[int64][]string{
			first:   {progressLine(a.ID, 5, inFirst, "Клиент Алия", true)},
			second:  {progressLine(a.ID, 5, inSecond, "Клиент Алия", true), progressLine(a.ID, 6, [4]int{1}, "Клиент Алия", true)},
			waiting: {},
		} {
			if !slices.Equal(got[id], want) {
				t.Errorf("%s, накладная %d: %v, ждали %v", name, id, got[id], want)
			}
		}
	}

	check("приняты", [4]int{2}, [4]int{2})
	short("в оборот больше, чем в накладной", MarkingOperationCirculate, second, 2, item(a.ID, 5, 3))
	short("вторая позиция не хватает", MarkingOperationCirculate, second, 2, item(a.ID, 6, 1), item(a.ID, 5, 3))
	short("чужая", MarkingOperationCirculate, foreign, 0, item(a.ID, 5, 1))
	short("нет такой", MarkingOperationCirculate, waiting+1_000_000, 0, item(a.ID, 5, 1))
	short("ждёт приёмки", MarkingOperationCirculate, waiting, 0, item(a.ID, 5, 1))
	short("клиенту не введённые", MarkingOperationHandover, second, 0, item(a.ID, 5, 1))

	inSecond := operate(MarkingOperationCirculate, second, item(a.ID, 5, 2))
	if circulated, _ := f.marks(a.ID, 5); !slices.Equal(circulated, []int64{0, 0, inSecond, inSecond, 0, 0}) {
		t.Errorf("в обороте по второй: %v", circulated)
	}
	check("вторая в обороте", [4]int{2}, [4]int{0, 2})
	short("вторая уже в обороте", MarkingOperationCirculate, second, 0, item(a.ID, 5, 1))
	short("клиенту: в обороте только вторая", MarkingOperationHandover, first, 0, item(a.ID, 5, 1))
	short("клиенту по чужой", MarkingOperationHandover, foreign, 0, item(a.ID, 5, 1))

	inFirst := operate(MarkingOperationCirculate, first, item(a.ID, 5, 1))
	check("в обороте обе", [4]int{1, 1}, [4]int{0, 2})
	short("клиенту больше, чем в накладной", MarkingOperationHandover, second, 2, item(a.ID, 5, 3))
	handed := operate(MarkingOperationHandover, second, item(a.ID, 5, 1))
	if circulated, got := f.marks(a.ID, 5); !slices.Equal(circulated, []int64{inFirst, 0, inSecond, inSecond, 0, 0}) || !slices.Equal(got, []int64{0, 0, handed, 0, 0, 0}) {
		t.Errorf("передано по второй: %v %v", circulated, got)
	}
	check("вторая ждёт клиента", [4]int{1, 1}, [4]int{0, 1, 1})
	bills := f.clientShipments(handed)
	if len(bills) != 1 || bills[0].CodeCount != 1 || !slices.Equal(f.toClient(a.ID, 5), []int64{0, 0, bills[0].ID, 0, 0, 0}) {
		t.Fatalf("накладная клиенту: %+v, коды %v", bills, f.toClient(a.ID, 5))
	}
	if err := repo.AcceptMarkingClientShipment(ctx, bills[0].ID, client.ID, 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	check("вторая у клиента", [4]int{1, 1}, [4]int{0, 1, 0, 1})

	// Без накладной — коды обеих принятых, самые ранние.
	operate(MarkingOperationHandover, 0, item(a.ID, 5, 2))
	check("переданы без накладной", [4]int{1, 0, 1}, [4]int{0, 0, 1, 1})
}

// Данные декларации сохраняются с операцией и читаются обратно по id и по ключу; без них в базе NULL, а не JSON null.
func TestMarkingImporterOperationDetails(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo, importer := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	a := f.order(client.ID, true, map[int]int{5: 2})
	if err := repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(a.ID, 5, 2)), cargo.ID); err != nil {
		t.Fatal(err)
	}
	if err := repo.AcceptMarkingImporterShipment(ctx, f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 2)), importer.ID, 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	const details = `{"declaration": {"number": "55403/241226/0012345", "packageCode": ""}, "goods": [{"tnved": "6403911100", "sourceRow": 5}]}`
	for _, tc := range []struct {
		key, kind string
		details   JSON
		null      bool
		want      any
	}{
		{"with", MarkingOperationCirculate, JSON(details), false, map[string]any{
			"declaration": map[string]any{"number": "55403/241226/0012345", "packageCode": ""},
			"goods":       []any{map[string]any{"tnved": "6403911100", "sourceRow": float64(5)}}}},
		{"without", MarkingOperationCirculate, nil, true, nil},
		{"handover", MarkingOperationHandover, nil, true, nil},
	} {
		id, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, tc.kind, 0, tc.key, []MarkingShipmentItem{item(a.ID, 5, 1)}, tc.details, nil)
		if err != nil {
			t.Fatalf("%s: %v", tc.key, err)
		}
		var null bool
		if err := repo.db.Raw(`SELECT details IS NULL FROM marking_importer_operations WHERE id = ?`, id).Scan(&null).Error; err != nil || null != tc.null {
			t.Errorf("%s: details IS NULL %v, %v", tc.key, null, err)
		}
		byID, err := repo.MarkingImporterOperation(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		byKey, err := repo.MarkingImporterOperationByKey(ctx, importer.ID, tc.kind, tc.key)
		if err != nil || byKey.ID != id {
			t.Fatalf("%s, по ключу: %+v, %v", tc.key, byKey, err)
		}
		for name, stored := range map[string]JSON{"по id": byID.Details, "по ключу": byKey.Details} {
			if tc.null { // NULL читается пустым значением: в ответе поля нет (omitempty)
				if len(stored) != 0 {
					t.Errorf("%s, %s: %s", tc.key, name, stored)
				}
				continue
			}
			var got any
			if err := json.Unmarshal(stored, &got); err != nil || !reflect.DeepEqual(got, tc.want) {
				t.Errorf("%s, %s: %s, %v", tc.key, name, stored, err)
			}
		}
	}
}
