package repository

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

// clientOrder — заказ owner с клиентом client (0 — не указан), отправленный владельцем кодов (markingHolder): все коды строк rows — у импортёра importer в обороте.
func (f *shipmentsFixture) clientOrder(owner, client, cargo, importer int64, rows map[int]int) shipOrder {
	f.t.Helper()
	o := f.order(owner, true, rows)
	if client != 0 {
		if err := f.repo.db.Model(&MarkingFile{}).Where("id = ?", o.ID).Update("client_id", client).Error; err != nil {
			f.t.Fatal(err)
		}
	}
	var items []MarkingShipmentItem
	for _, row := range slices.Sorted(maps.Keys(rows)) {
		items = append(items, item(o.ID, row, rows[row]))
	}
	stored, err := f.repo.MarkingFile(f.ctx, o.ID)
	if err != nil || stored.HolderID == nil {
		f.t.Fatalf("владелец кодов заказа: %v, %v", stored.HolderID, err)
	}
	if err := f.repo.AcceptMarkingShipment(f.ctx, f.ship(*stored.HolderID, cargo, items...), cargo); err != nil {
		f.t.Fatal(err)
	}
	if err := f.repo.AcceptMarkingImporterShipment(f.ctx, f.shipImporter(cargo, importer, items...), importer, 0, nil, ""); err != nil {
		f.t.Fatal(err)
	}
	f.operate(importer, MarkingOperationCirculate, items...)
	return o
}

// clientShipments — накладные операции operation по id.
func (f *shipmentsFixture) clientShipments(operation int64) []MarkingClientShipment {
	f.t.Helper()
	var ids []int64
	if err := f.repo.db.Model(&MarkingClientShipment{}).Where("operation_id = ?", operation).Order("id").Pluck("id", &ids).Error; err != nil {
		f.t.Fatal(err)
	}
	out := []MarkingClientShipment{}
	for _, id := range ids {
		out = append(out, f.clientShipment(id))
	}
	return out
}

func (f *shipmentsFixture) clientShipment(id int64) MarkingClientShipment {
	f.t.Helper()
	shipment, err := f.repo.MarkingClientShipment(f.ctx, id)
	if err != nil {
		f.t.Fatal(err)
	}
	return shipment
}

// handOver — передача клиенту, от которой ждём ровно одну накладную: её id.
func (f *shipmentsFixture) handOver(importer int64, items ...MarkingShipmentItem) int64 {
	f.t.Helper()
	shipments := f.clientShipments(f.operate(importer, MarkingOperationHandover, items...))
	if len(shipments) != 1 {
		f.t.Fatalf("накладных %d, ждали одну", len(shipments))
	}
	return shipments[0].ID
}

// toClient — client_shipment_id кодов строки row заказа fileID по порядку выдачи (0 — нет накладной).
func (f *shipmentsFixture) toClient(fileID int64, row int) []int64 {
	f.t.Helper()
	ids := []int64{}
	if err := f.repo.db.Model(&MarkingCode{}).Where("file_id = ? AND source_row = ?", fileID, row).Order("id").
		Pluck("COALESCE(client_shipment_id, 0)", &ids).Error; err != nil {
		f.t.Fatal(err)
	}
	return ids
}

// handedStock — склад импортёра по строкам заказа fileID: [в обороте, ждут клиента, у клиента].
func (f *shipmentsFixture) handedStock(importer, fileID int64) map[int][3]int {
	f.t.Helper()
	rows, err := f.repo.MarkingImporterStock(f.ctx, importer)
	if err != nil {
		f.t.Fatal(err)
	}
	out := map[int][3]int{}
	for _, row := range rows {
		if row.FileID == fileID {
			out[row.SourceRow] = [3]int{row.Circulated, row.ClientWaiting, row.Handed}
		}
	}
	return out
}

// clientState — накладная id и передача кодов строк rows: для проверки «ничего не изменено».
func (f *shipmentsFixture) clientState(id, fileID int64, rows ...int) string {
	f.t.Helper()
	got := f.clientShipment(id)
	out := fmt.Sprintf("%s %d %s %q %v", got.Status, got.CodeCount, got.Items, got.Note, got.DecidedAt)
	for _, row := range rows {
		_, handed := f.marks(fileID, row)
		out += fmt.Sprint(handed, f.toClient(fileID, row))
	}
	return out
}

// cleanClientShipments — в конце теста newCommittedShipmentsFixture (раньше его уборки и cleanImporterShipments) вернуть
// коды импортёру и удалить накладные клиентам и операции импортёров.
func (f *shipmentsFixture) cleanClientShipments() {
	f.t.Helper()
	f.cleanImporterShipments()
	f.t.Cleanup(func() {
		if len(f.users) == 0 {
			return
		}
		for _, sql := range []string{
			`UPDATE marking_codes SET client_shipment_id = NULL, handover_id = NULL, circulation_id = NULL
				WHERE circulation_id IN (SELECT id FROM marking_importer_operations WHERE importer_id IN @ids)`,
			`DELETE FROM marking_client_shipments WHERE importer_id IN @ids`,
			`DELETE FROM marking_importer_operations WHERE importer_id IN @ids`,
		} {
			if err := f.repo.db.Exec(sql, map[string]any{"ids": f.users}).Error; err != nil {
				f.t.Errorf("уборка накладных клиентам: %v", err)
			}
		}
	})
}

// Передача клиенту: накладная sent каждому действующему клиенту заказов (client_id, а не создатель — заказ поставщика),
// коды ждут; заказ без клиента, с клиентом без входа (отключён, …@clients.invalid) и с аккаунтом другой роли — накладной нет, коды сразу у клиента,
// как и переданные до миграции. Приёмка — у клиента; отказ — обе колонки NULL, коды снова в обороте и передаются
// новой накладной. Ввод в оборот накладных не создаёт; повтор ключа — вторых накладных нет.
func TestMarkingClientShipment(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, client2 := f.user("client", "Клиент Алия", RoleClient), f.user("client2", "", RoleClient)
	disabled, moved := f.user("disabled", "Отключённый", RoleClient), f.user("moved", "", RoleInvoicer)
	noEmail := f.user("noemail", "", RoleClient)
	if err := repo.db.Exec(`UPDATE users SET email = 'b2-' || id || '@clients.invalid' WHERE id = ?`, noEmail.ID).Error; err != nil {
		t.Fatal(err)
	}
	supplier := f.user("supplier", "Поставщик", RoleSupplier)
	cargo, importer, importer2 := f.user("cargo", "", RoleCargo), f.user("importer", "Импортёр Алматы", RoleImporter), f.user("importer2", "", RoleImporter)
	if _, err := repo.UpdateUser(ctx, disabled.ID, map[string]any{"disabled_at": time.Now()}); err != nil {
		t.Fatal(err)
	}
	a := f.clientOrder(client.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 3, 6: 2})
	b := f.clientOrder(supplier.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 1})
	c := f.clientOrder(client2.ID, client2.ID, cargo.ID, importer.ID, map[int]int{5: 2})
	none := f.clientOrder(supplier.ID, 0, cargo.ID, importer.ID, map[int]int{5: 1})
	off := f.clientOrder(supplier.ID, disabled.ID, cargo.ID, importer.ID, map[int]int{5: 1})
	other := f.clientOrder(supplier.ID, moved.ID, cargo.ID, importer.ID, map[int]int{5: 1})
	seeded := f.clientOrder(supplier.ID, noEmail.ID, cargo.ID, importer.ID, map[int]int{5: 1})

	var total int64
	if err := repo.db.Model(&MarkingClientShipment{}).Where("importer_id = ?", importer.ID).Count(&total).Error; err != nil || total != 0 {
		t.Fatalf("накладные после ввода в оборот: %d, %v", total, err)
	}
	items := []MarkingShipmentItem{item(c.ID, 5, 1), item(a.ID, 6, 2), item(none.ID, 5, 1), item(b.ID, 5, 1), item(off.ID, 5, 1), item(a.ID, 5, 2), item(other.ID, 5, 1), item(seeded.ID, 5, 1)}
	op, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationHandover, 0, "k1", items, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := repo.MarkingImporterOperation(ctx, op); err != nil || got.CodeCount != 10 {
		t.Errorf("операция: %+v, %v", got, err)
	}
	shipments := f.clientShipments(op)
	if len(shipments) != 2 {
		t.Fatalf("накладные: %+v", shipments)
	}
	first, second := shipments[0], shipments[1]
	if first.ClientID != client.ID || first.ClientName != "Клиент Алия" || first.ImporterID != importer.ID || first.ImporterName != "Импортёр Алматы" ||
		first.Status != MarkingShipmentSent || first.CodeCount != 5 || first.Note != "" || first.RejectedBySystem || first.ClientDeleted ||
		first.ImporterDeleted || first.DecidedAt != nil || first.CreatedAt.IsZero() {
		t.Errorf("накладная первого клиента: %+v", first)
	}
	var stored []MarkingShipmentItem
	if err := json.Unmarshal(first.Items, &stored); err != nil || !reflect.DeepEqual(stored, []MarkingShipmentItem{items[1], items[3], items[5]}) {
		t.Errorf("состав первой: %+v, %v", stored, err)
	}
	if second.ClientID != client2.ID || second.ClientName != client2.Email || second.CodeCount != 1 {
		t.Errorf("накладная второго клиента: %+v", second)
	}
	if _, handed := f.marks(a.ID, 5); !slices.Equal(handed, []int64{op, op, 0}) || !slices.Equal(f.toClient(a.ID, 5), []int64{first.ID, first.ID, 0}) {
		t.Errorf("коды строки 5: %v %v", handed, f.toClient(a.ID, 5))
	}
	for name, id := range map[string]int64{"без клиента": none.ID, "клиент отключён": off.ID, "не клиент": other.ID, "без входа": seeded.ID} {
		if _, handed := f.marks(id, 5); !slices.Equal(handed, []int64{op}) || !slices.Equal(f.toClient(id, 5), []int64{0}) {
			t.Errorf("%s: %v %v", name, handed, f.toClient(id, 5))
		}
		if got := f.handedStock(importer.ID, id); got[5] != [3]int{0, 0, 1} {
			t.Errorf("%s, склад: %v", name, got)
		}
		if got := f.codePaths(id); got[5] != (MarkingRowCodePath{Shipped: 1, Accepted: 1, Importer: 1, Circulated: 1, Handed: 1}) {
			t.Errorf("%s, путь: %+v", name, got)
		}
	}
	if got := f.handedStock(importer.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {1, 2, 0}, 6: {0, 2, 0}}) {
		t.Errorf("склад, ждут: %v", got)
	}
	if got := f.codePaths(a.ID); got[5] != (MarkingRowCodePath{Shipped: 3, Accepted: 3, Importer: 3, Circulated: 3, ClientWaiting: 2}) {
		t.Errorf("путь, ждут: %+v", got)
	}
	progress := func() MarkingRowsProgress {
		t.Helper()
		got, err := repo.MarkingRowsProgress(ctx, []int64{a.ID}, 0)
		if err != nil {
			t.Fatal(err)
		}
		return got[a.ID]
	}
	if got := progress(); got.Circulated != 2 || got.Handed != 0 || got.HandedPart != 0 {
		t.Errorf("список, ждут: %+v", got)
	}
	// Имя на складе — клиент заказа, а у заказа без клиента — создатель.
	rows, err := repo.MarkingImporterStock(ctx, importer.ID)
	if err != nil {
		t.Fatal(err)
	}
	names := map[int64]string{}
	for _, row := range rows {
		names[row.FileID] = row.ClientName
	}
	if names[b.ID] != "Клиент Алия" || names[none.ID] != "Поставщик" || names[c.ID] != client2.Email {
		t.Errorf("имена клиентов: %v", names)
	}

	if err := f.guarded(func() error {
		_, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationHandover, 0, "k1", []MarkingShipmentItem{item(a.ID, 5, 1)}, nil, nil)
		return err
	}); !errors.Is(err, ErrMarkingShipmentKeyTaken) {
		t.Errorf("тот же ключ: %v", err)
	}
	// Ждущие коды второй раз не передаются; нехватка — ни операции, ни накладной.
	if err := f.guarded(func() error {
		_, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationHandover, 0, "", []MarkingShipmentItem{item(a.ID, 5, 2)}, nil, nil)
		return err
	}); !errors.Is(err, ErrMarkingStockShort) {
		t.Errorf("ждущие ещё раз: %v", err)
	}
	if list, err := repo.MarkingClientShipments(ctx, importer.ID, true); err != nil || len(list) != 2 || list[0].ID != second.ID || list[1].ID != first.ID {
		t.Errorf("список импортёра: %+v, %v", list, err)
	}
	for user, want := range map[int64]int{client.ID: 1, client2.ID: 1, disabled.ID: 0, supplier.ID: 0, importer.ID: 0} {
		if list, err := repo.MarkingClientShipments(ctx, user, false); err != nil || list == nil || len(list) != want {
			t.Errorf("список клиента %d: %+v, %v", user, list, err)
		}
	}
	if list, err := repo.MarkingClientShipments(ctx, importer2.ID, true); err != nil || len(list) != 0 {
		t.Errorf("список другого импортёра: %+v, %v", list, err)
	}
	if codes, err := repo.MarkingClientShipmentCodes(ctx, first.ID); err != nil || len(codes) != 5 || codes[0].Code != a.codes[5][0] || codes[4].Code != b.codes[5][0] {
		t.Errorf("коды накладной: %+v, %v", codes, err)
	}

	// Решает только адресат, отзывает — только отправитель; count сверяется.
	for _, tc := range []struct {
		name string
		run  func() error
		want error
	}{
		{"чужой клиент принимает", func() error { return repo.AcceptMarkingClientShipment(ctx, first.ID, client2.ID, 0, nil, "") }, ErrNotFound},
		{"импортёр принимает", func() error { return repo.AcceptMarkingClientShipment(ctx, first.ID, importer.ID, 0, nil, "") }, ErrNotFound},
		{"чужой клиент отклоняет", func() error { return repo.RejectMarkingClientShipment(ctx, first.ID, client2.ID, 0, "нет") }, ErrNotFound},
		{"чужой импортёр отзывает", func() error { return repo.RecallMarkingClientShipment(ctx, first.ID, importer2.ID) }, ErrNotFound},
		{"клиент отзывает", func() error { return repo.RecallMarkingClientShipment(ctx, first.ID, client.ID) }, ErrNotFound},
		{"приёмка, count", func() error { return repo.AcceptMarkingClientShipment(ctx, first.ID, client.ID, 4, nil, "") }, ErrMarkingShipmentRowChanged},
		{"отказ, count", func() error { return repo.RejectMarkingClientShipment(ctx, first.ID, client.ID, 4, "нет") }, ErrMarkingShipmentRowChanged},
	} {
		before := f.clientState(first.ID, a.ID, 5, 6)
		if err := f.guarded(tc.run); !errors.Is(err, tc.want) {
			t.Errorf("%s: %v, ждали %v", tc.name, err, tc.want)
		}
		if after := f.clientState(first.ID, a.ID, 5, 6); after != before {
			t.Errorf("%s: изменено\nбыло  %s\nстало %s", tc.name, before, after)
		}
	}

	if err := repo.AcceptMarkingClientShipment(ctx, first.ID, client.ID, 5, nil, ""); err != nil {
		t.Fatal(err)
	}
	if got := f.clientShipment(first.ID); got.Status != MarkingShipmentAccepted || got.DecidedAt == nil || got.CodeCount != 5 || string(got.Items) != string(first.Items) {
		t.Errorf("принятая: %+v", got)
	}
	if got := f.handedStock(importer.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {1, 0, 2}, 6: {0, 0, 2}}) {
		t.Errorf("склад после приёмки: %v", got)
	}
	if got := f.codePaths(a.ID); got[5] != (MarkingRowCodePath{Shipped: 3, Accepted: 3, Importer: 3, Circulated: 3, Handed: 2}) {
		t.Errorf("путь после приёмки: %+v", got)
	}
	if got := progress(); got.Handed != 1 || got.HandedPart != 1 {
		t.Errorf("список после приёмки: %+v", got)
	}
	for name, run := range map[string]func() error{
		"приёмка": func() error { return repo.AcceptMarkingClientShipment(ctx, first.ID, client.ID, 0, nil, "") },
		"отказ":   func() error { return repo.RejectMarkingClientShipment(ctx, first.ID, client.ID, 0, "поздно") },
		"отзыв":   func() error { return repo.RecallMarkingClientShipment(ctx, first.ID, importer.ID) },
	} {
		if err := f.guarded(run); !errors.Is(err, ErrMarkingShipmentDecided) {
			t.Errorf("%s решённой: %v", name, err)
		}
	}

	if err := repo.RejectMarkingClientShipment(ctx, second.ID, client2.ID, 1, "не заказывали"); err != nil {
		t.Fatal(err)
	}
	if got := f.clientShipment(second.ID); got.Status != MarkingShipmentRejected || got.Note != "не заказывали" || got.RejectedBySystem || got.DecidedAt == nil {
		t.Errorf("отклонённая: %+v", got)
	}
	if circulated, handed := f.marks(c.ID, 5); circulated[0] == 0 || !slices.Equal(handed, []int64{0, 0}) || !slices.Equal(f.toClient(c.ID, 5), []int64{0, 0}) {
		t.Errorf("коды отклонённой: %v %v %v", circulated, handed, f.toClient(c.ID, 5))
	}
	again := f.handOver(importer.ID, item(c.ID, 5, 2))
	if got := f.toClient(c.ID, 5); !slices.Equal(got, []int64{again, again}) {
		t.Errorf("переданы снова: %v", got)
	}

	// CHECK: накладная — только у переданного кода.
	if err := f.guarded(func() error {
		return repo.db.Exec(`UPDATE marking_codes SET handover_id = NULL WHERE client_shipment_id = ?`, again).Error
	}); err == nil {
		t.Error("CHECK пропустил накладную у непереданного кода")
	}
}

// Переадресация: строки заказа уходят покупателю вместо клиента заказа — одной накладной с его собственными; название чужого
// заказа в ней пусто, в операции импортёра — есть; клиент заказа прежний, накладной не видит и решить её не может. Путь
// кодов: Recipient и OtherWaiting — только у переадресованных; ClientWaiting списка — только ждущие клиента заказа.
func TestMarkingClientShipmentRedirect(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, buyer := f.user("client", "Тест Клиент", RoleClient), f.user("buyer", "Другой Клиент", RoleClient)
	supplier, cargo, importer := f.user("supplier", "", RoleSupplier), f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	a := f.clientOrder(supplier.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 3, 6: 1})
	b := f.clientOrder(supplier.ID, buyer.ID, cargo.ID, importer.ID, map[int]int{5: 2})

	details := JSON(fmt.Sprintf(`{"sellerBin":"123456789012","buyers":[{"clientId":%d,"name":"","bin":"987654321001","orderClientId":%d},{"clientId":%d,"name":"","bin":"987654321001"}]}`,
		buyer.ID, client.ID, buyer.ID))
	op, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationHandover, 0, "",
		[]MarkingShipmentItem{item(a.ID, 5, 2), item(b.ID, 5, 1)}, details, map[int64]int64{client.ID: buyer.ID})
	if err != nil {
		t.Fatal(err)
	}
	shipments := f.clientShipments(op)
	if len(shipments) != 1 || shipments[0].ClientID != buyer.ID || shipments[0].ClientName != "Другой Клиент" || shipments[0].CodeCount != 3 || shipments[0].Status != MarkingShipmentSent {
		t.Fatalf("накладные: %+v", shipments)
	}
	first := shipments[0].ID
	names := func(items JSON) map[int64]string {
		t.Helper()
		var stored []MarkingShipmentItem
		if err := json.Unmarshal(items, &stored); err != nil || len(stored) != 2 {
			t.Fatalf("позиции %s: %v", items, err)
		}
		return map[int64]string{stored[0].FileID: stored[0].FileName, stored[1].FileID: stored[1].FileName}
	}
	if got := names(shipments[0].Items); !maps.Equal(got, map[int64]string{a.ID: "", b.ID: "заказ.xlsx"}) {
		t.Errorf("названия заказов в накладной: %v", got)
	}
	operation, err := repo.MarkingImporterOperation(ctx, op)
	if err != nil {
		t.Fatal(err)
	}
	if got := names(operation.Items); !maps.Equal(got, map[int64]string{a.ID: "заказ.xlsx", b.ID: "заказ.xlsx"}) {
		t.Errorf("названия заказов в операции: %v", got)
	}
	if got := f.toClient(a.ID, 5); !slices.Equal(got, []int64{first, first, 0}) {
		t.Errorf("коды строки 5: %v", got)
	}
	if file := f.read(a.ID); file.ClientID == nil || *file.ClientID != client.ID {
		t.Errorf("клиент заказа: %v, ждали %d", file.ClientID, client.ID)
	}
	for user, want := range map[int64]int{client.ID: 0, buyer.ID: 1} {
		if list, err := repo.MarkingClientShipments(ctx, user, false); err != nil || len(list) != want {
			t.Errorf("список клиента %d: %+v, %v", user, list, err)
		}
	}
	if err := f.guarded(func() error { return repo.AcceptMarkingClientShipment(ctx, first, client.ID, 0, nil, "") }); !errors.Is(err, ErrNotFound) {
		t.Errorf("принимает клиент заказа: %v", err)
	}
	// ИИН/БИН — покупателя, а не клиента заказа.
	if bins, err := repo.MarkingHandoverBins(ctx, importer.ID); err != nil || !maps.Equal(bins, map[int64]string{0: "123456789012", buyer.ID: "987654321001"}) {
		t.Errorf("ИИН/БИН из акта: %v, %v", bins, err)
	}

	// check — путь строк 5 заказов a и b и сколько строк каждого ждут приёмки клиентом заказа.
	check := func(name string, inA, inB MarkingRowCodePath, waitA, waitB int) {
		t.Helper()
		for id, want := range map[int64]MarkingRowCodePath{a.ID: inA, b.ID: inB} {
			if got := f.codePaths(id)[5]; got != want {
				t.Errorf("%s, путь: %+v, ждали %+v", name, got, want)
			}
		}
		got, err := repo.MarkingRowsProgress(ctx, []int64{a.ID, b.ID}, 0)
		if err != nil || got[a.ID].ClientWaiting != waitA || got[b.ID].ClientWaiting != waitB {
			t.Errorf("%s, ждут клиента заказа: %d и %d, %v; ждали %d и %d", name, got[a.ID].ClientWaiting, got[b.ID].ClientWaiting, err, waitA, waitB)
		}
	}
	check("переадресованы", MarkingRowCodePath{Shipped: 3, Accepted: 3, Importer: 3, Circulated: 3, ClientWaiting: 2, Recipient: "Другой Клиент", OtherWaiting: 2},
		MarkingRowCodePath{Shipped: 2, Accepted: 2, Importer: 2, Circulated: 2, ClientWaiting: 1}, 0, 1)
	f.handOver(importer.ID, item(a.ID, 5, 1), item(a.ID, 6, 1))
	check("остаток — клиенту заказа", MarkingRowCodePath{Shipped: 3, Accepted: 3, Importer: 3, Circulated: 3, ClientWaiting: 3, Recipient: "Другой Клиент", OtherWaiting: 2},
		MarkingRowCodePath{Shipped: 2, Accepted: 2, Importer: 2, Circulated: 2, ClientWaiting: 1}, 2, 1)
	if got := f.codePaths(a.ID)[6]; got != (MarkingRowCodePath{Shipped: 1, Accepted: 1, Importer: 1, Circulated: 1, ClientWaiting: 1}) {
		t.Errorf("путь строки 6, вся — клиенту заказа: %+v", got)
	}
	if err := repo.AcceptMarkingClientShipment(ctx, first, buyer.ID, 3, nil, ""); err != nil {
		t.Fatal(err)
	}
	check("покупатель принял", MarkingRowCodePath{Shipped: 3, Accepted: 3, Importer: 3, Circulated: 3, ClientWaiting: 1, Handed: 2, Recipient: "Другой Клиент"},
		MarkingRowCodePath{Shipped: 2, Accepted: 2, Importer: 2, Circulated: 2, Handed: 1}, 2, 0)
}

// Покупатель переадресации принять не может (без входа, отключён, не клиент, удалён) или заменяемого клиента у заказов нет —
// ErrMarkingRecipientGone, не записано ничего: ни операции, ни накладных (и тому, кому можно), коды — в обороте.
func TestMarkingClientShipmentRedirectRefused(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, second, buyer := f.user("client", "Тест Клиент", RoleClient), f.user("second", "", RoleClient), f.user("buyer", "Другой Клиент", RoleClient)
	noEmail, disabled, moved := f.user("noemail", "", RoleClient), f.user("disabled", "", RoleClient), f.user("moved", "", RoleInvoicer)
	heir, gone := f.user("heir", "", RoleAdmin), f.user("gone", "", RoleClient)
	supplier, cargo, importer := f.user("supplier", "", RoleSupplier), f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	if err := repo.db.Exec(`UPDATE users SET email = 'redirect-' || id || '@clients.invalid' WHERE id = ?`, noEmail.ID).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := repo.UpdateUser(ctx, disabled.ID, map[string]any{"disabled_at": time.Now()}); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.DeleteUser(ctx, gone.ID, heir.ID); err != nil {
		t.Fatal(err)
	}
	a := f.clientOrder(supplier.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 2})
	b := f.clientOrder(supplier.ID, second.ID, cargo.ID, importer.ID, map[int]int{5: 1})
	none := f.clientOrder(supplier.ID, 0, cargo.ID, importer.ID, map[int]int{5: 1})
	state := func() string {
		t.Helper()
		var counts [2]int64
		for i, model := range []any{&MarkingImporterOperation{}, &MarkingClientShipment{}} {
			if err := repo.db.Model(model).Where("importer_id = ?", importer.ID).Count(&counts[i]).Error; err != nil {
				t.Fatal(err)
			}
		}
		out := fmt.Sprint(counts)
		for _, id := range []int64{a.ID, b.ID, none.ID} {
			circulated, handed := f.marks(id, 5)
			out += fmt.Sprint(circulated, handed, f.toClient(id, 5))
		}
		return out
	}
	both := []MarkingShipmentItem{item(b.ID, 5, 1), item(a.ID, 5, 2)}
	for _, tc := range []struct {
		name     string
		items    []MarkingShipmentItem
		redirect map[int64]int64
	}{
		{"без входа", both, map[int64]int64{client.ID: noEmail.ID}},
		{"отключён", both, map[int64]int64{client.ID: disabled.ID}},
		{"не клиент", both, map[int64]int64{client.ID: moved.ID}},
		{"удалён", both, map[int64]int64{client.ID: gone.ID}},
		{"одному можно, другому нет", both, map[int64]int64{client.ID: buyer.ID, second.ID: noEmail.ID}},
		{"вместо не клиента этих заказов", both, map[int64]int64{buyer.ID: client.ID}},
		{"вместо клиента заказа не из передачи", []MarkingShipmentItem{item(a.ID, 5, 2)}, map[int64]int64{second.ID: buyer.ID}},
		{"у заказа клиента нет", []MarkingShipmentItem{item(none.ID, 5, 1)}, map[int64]int64{client.ID: buyer.ID}},
	} {
		// Без guarded: он сам откатил бы записанное.
		before := state()
		id, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationHandover, 0, "", tc.items, nil, tc.redirect)
		if !errors.Is(err, ErrMarkingRecipientGone) || id != 0 {
			t.Errorf("%s: операция %d, %v, ждали ErrMarkingRecipientGone", tc.name, id, err)
		}
		if after := state(); after != before {
			t.Errorf("%s: записано\nбыло  %s\nстало %s", tc.name, before, after)
		}
	}
	// После отказов те же коды передаются.
	op, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationHandover, 0, "", both, nil, map[int64]int64{client.ID: buyer.ID})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.clientShipments(op); len(got) != 2 || got[0].ClientID != second.ID || got[1].ClientID != buyer.ID {
		t.Errorf("накладные после отказов: %+v", got)
	}
}

// Приёмка клиентом с недостачей: часть строки — accepted с Missing, целая — rejected с причиной; их коды — снова у
// импортёра в обороте. Код не из накладной, не приехало ничего — ErrMarkingShipmentRowChanged, позиции нет —
// ErrMarkingShipmentRowMissing, ничего не изменено.
func TestAcceptMarkingClientShipmentMissing(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo, importer := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	a := f.clientOrder(client.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 4, 6: 2, 7: 1})
	s := f.handOver(importer.ID, item(a.ID, 7, 1), item(a.ID, 5, 3), item(a.ID, 6, 2))
	short := func(source int, codes ...string) MarkingShipmentMissing {
		return MarkingShipmentMissing{FileID: a.ID, SourceRow: source, Boxes: []string{"1-002-001"}, Codes: codes}
	}
	accept := func(missing ...MarkingShipmentMissing) func() error {
		return func() error {
			return repo.AcceptMarkingClientShipment(ctx, s, client.ID, 6, missing, "нет коробки")
		}
	}
	five, six, seven := a.codes[5], a.codes[6], a.codes[7]
	for _, tc := range []struct {
		name string
		run  func() error
		want error
	}{
		{"код не из накладной", accept(short(5, five[0], five[3])), ErrMarkingShipmentRowChanged},
		{"не приехало ничего", accept(short(5, five[:3]...), short(6, six...), short(7, seven...)), ErrMarkingShipmentRowChanged},
		{"позиции нет", accept(short(5, five[0]), short(8, five[1])), ErrMarkingShipmentRowMissing},
	} {
		before := f.clientState(s, a.ID, 5, 6, 7)
		if err := f.guarded(tc.run); !errors.Is(err, tc.want) {
			t.Errorf("%s: %v, ждали %v", tc.name, err, tc.want)
		}
		if after := f.clientState(s, a.ID, 5, 6, 7); after != before {
			t.Errorf("%s: изменено\nбыло  %s\nстало %s", tc.name, before, after)
		}
	}
	if err := accept(short(5, five[1]), short(6, six...))(); err != nil {
		t.Fatal(err)
	}
	got := f.clientShipment(s)
	var items []MarkingShipmentItem
	if err := json.Unmarshal(got.Items, &items); err != nil || got.Status != MarkingShipmentAccepted || got.CodeCount != 6 || got.Note != "" || len(items) != 3 {
		t.Fatalf("накладная: %+v, %v", got, err)
	}
	if i := items[0]; i.SourceRow != 7 || i.Status != MarkingShipmentAccepted || i.Missing != 0 || i.DecidedAt == nil {
		t.Errorf("приехавшая целиком: %+v", i)
	}
	if i := items[1]; i.Status != MarkingShipmentAccepted || i.Count != 3 || i.Missing != 1 || i.Note != "нет коробки" || !slices.Equal(i.MissingBoxes, []string{"1-002-001"}) {
		t.Errorf("недостача части: %+v", i)
	}
	if i := items[2]; i.Status != MarkingShipmentRejected || i.Missing != 0 || i.Note != "нет коробки" {
		t.Errorf("недостача целой строки: %+v", i)
	}
	if _, handed := f.marks(a.ID, 5); handed[0] == 0 || handed[1] != 0 || handed[2] == 0 || handed[3] != 0 || !slices.Equal(f.toClient(a.ID, 5), []int64{s, 0, s, 0}) {
		t.Errorf("коды строки 5: %v %v", handed, f.toClient(a.ID, 5))
	}
	if got := f.handedStock(importer.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {2, 0, 2}, 6: {2, 0, 0}, 7: {0, 0, 1}}) {
		t.Errorf("склад импортёра: %v", got)
	}
	f.handOver(importer.ID, item(a.ID, 5, 2), item(a.ID, 6, 2))
}

// Отзыв: накладная удаляется целиком, её коды — снова в обороте; накладная другого клиента из той же операции не
// тронута, операция остаётся. Отозванные коды передаются снова.
func TestRecallMarkingClientShipment(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, client2 := f.user("client", "", RoleClient), f.user("client2", "", RoleClient)
	cargo, importer := f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	a := f.clientOrder(client.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 2, 6: 1})
	b := f.clientOrder(client2.ID, client2.ID, cargo.ID, importer.ID, map[int]int{5: 1})
	op := f.operate(importer.ID, MarkingOperationHandover, item(a.ID, 5, 2), item(a.ID, 6, 1), item(b.ID, 5, 1))
	shipments := f.clientShipments(op)
	if len(shipments) != 2 {
		t.Fatalf("накладные: %+v", shipments)
	}
	kept := f.clientState(shipments[1].ID, b.ID, 5)
	if err := repo.RecallMarkingClientShipment(ctx, shipments[0].ID, importer.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.MarkingClientShipment(ctx, shipments[0].ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("отозванная накладная: %v", err)
	}
	if err := f.guarded(func() error { return repo.RecallMarkingClientShipment(ctx, shipments[0].ID, importer.ID) }); !errors.Is(err, ErrNotFound) {
		t.Errorf("второй отзыв: %v", err)
	}
	if got := f.handedStock(importer.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {2, 0, 0}, 6: {1, 0, 0}}) {
		t.Errorf("склад после отзыва: %v", got)
	}
	if got := f.clientState(shipments[1].ID, b.ID, 5); got != kept {
		t.Errorf("другая накладная:\nбыло  %s\nстало %s", kept, got)
	}
	if _, err := repo.MarkingImporterOperation(ctx, op); err != nil {
		t.Errorf("операция после отзыва: %v", err)
	}
	f.handOver(importer.ID, item(a.ID, 5, 2), item(a.ID, 6, 1))
}

// Returned на складе импортёра — последний по времени решения возврат строки клиентом: другие её накладные, отправленные
// до решения (ждут или приняты), и другие её коды, принятые от логиста позже, его не скрывают. Поля нет: ждёт, после
// решения передана снова (накладной или сразу «у клиента», когда клиента отключили), кодов в обороте нет, другой импортёр. Отзыв новой накладной снова показывает прежний возврат.
func TestMarkingImporterStockReturned(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, disabled := f.user("client", "", RoleClient), f.user("disabled", "", RoleClient)
	cargo, importer, importer2 := f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter), f.user("importer2", "", RoleImporter)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	// check — у строки row заказа fileID на складе importer: circulated кодов в обороте и Returned want (At — решение
	// накладной decided).
	check := func(name string, importer, fileID int64, row, circulated int, want *MarkingReturned, decided int64) {
		t.Helper()
		time.Sleep(20 * time.Millisecond) // часы Windows идут шагами: следующая передача — позже прошлого решения
		rows, err := repo.MarkingImporterStock(ctx, importer)
		must(err)
		i := slices.IndexFunc(rows, func(r MarkingImporterStockRow) bool { return r.FileID == fileID && r.SourceRow == row })
		if i < 0 {
			t.Errorf("%s: строки %d нет", name, row)
			return
		}
		got := rows[i].Returned
		if want != nil {
			want.At = *f.clientShipment(decided).DecidedAt
			if got != nil && got.At.Equal(want.At) {
				got.At = want.At
			}
		}
		if rows[i].Circulated != circulated || !reflect.DeepEqual(got, want) {
			t.Errorf("%s: в обороте %d, возврат %+v; ждали %d, %+v", name, rows[i].Circulated, got, circulated, want)
		}
	}

	a := f.clientOrder(client.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 4, 6: 2})
	check("не передавали", importer.ID, a.ID, 5, 4, nil, 0)
	whole := f.handOver(importer.ID, item(a.ID, 5, 2))
	check("ждёт", importer.ID, a.ID, 5, 2, nil, 0)
	must(repo.RejectMarkingClientShipment(ctx, whole, client.ID, 0, "брак"))
	rejected := func() *MarkingReturned { return &MarkingReturned{Boxes: []string{}, Count: 2, Note: "брак"} }
	check("отклонена", importer.ID, a.ID, 5, 4, rejected(), whole)
	check("другая строка", importer.ID, a.ID, 6, 2, nil, 0)
	again := f.handOver(importer.ID, item(a.ID, 5, 1))
	check("передана снова", importer.ID, a.ID, 5, 3, nil, 0)
	must(repo.RecallMarkingClientShipment(ctx, again, importer.ID))
	check("новая отозвана", importer.ID, a.ID, 5, 4, rejected(), whole)
	again = f.handOver(importer.ID, item(a.ID, 5, 1))
	must(repo.AcceptMarkingClientShipment(ctx, again, client.ID, 0, nil, ""))
	check("принята снова", importer.ID, a.ID, 5, 3, nil, 0)

	// Строка передана частями — две накладные ждут одновременно: возврат виден, какую бы ни решили, и последний по
	// времени решения, а не по номеру; приёмка другой его не скрывает.
	back := func(count int, note string) *MarkingReturned {
		return &MarkingReturned{Boxes: []string{}, Count: count, Note: note}
	}
	e := f.clientOrder(client.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 5, 6: 5, 7: 5})
	pair := func(row int) (early, late int64) {
		t.Helper()
		return f.handOver(importer.ID, item(e.ID, row, 2)), f.handOver(importer.ID, item(e.ID, row, 1))
	}
	early, late := pair(5)
	check("две ждут", importer.ID, e.ID, 5, 2, nil, 0)
	must(repo.RejectMarkingClientShipment(ctx, early, client.ID, 0, "ранняя"))
	check("отклонена ранняя, поздняя ждёт", importer.ID, e.ID, 5, 4, back(2, "ранняя"), early)
	must(repo.AcceptMarkingClientShipment(ctx, late, client.ID, 0, nil, ""))
	check("отклонена ранняя, поздняя принята", importer.ID, e.ID, 5, 4, back(2, "ранняя"), early)
	early, late = pair(6)
	check("две ждут, строка 6", importer.ID, e.ID, 6, 2, nil, 0)
	must(repo.RejectMarkingClientShipment(ctx, late, client.ID, 0, "поздняя"))
	check("отклонена поздняя, ранняя ждёт", importer.ID, e.ID, 6, 3, back(1, "поздняя"), late)
	must(repo.RejectMarkingClientShipment(ctx, early, client.ID, 0, "ранняя, но решена позже"))
	check("обе отклонены, ранняя позже", importer.ID, e.ID, 6, 5, back(2, "ранняя, но решена позже"), early)
	resent := f.handOver(importer.ID, item(e.ID, 6, 1))
	check("передана снова после двух отказов", importer.ID, e.ID, 6, 4, nil, 0)
	must(repo.RecallMarkingClientShipment(ctx, resent, importer.ID))
	check("снова отозвана", importer.ID, e.ID, 6, 5, back(2, "ранняя, но решена позже"), early)
	early, _ = pair(7)
	check("две ждут, строка 7", importer.ID, e.ID, 7, 2, nil, 0)
	must(repo.AcceptMarkingClientShipment(ctx, early, client.ID, 2, []MarkingShipmentMissing{
		{FileID: e.ID, SourceRow: 7, Boxes: []string{"1-007-001"}, Codes: e.codes[7][:1]}}, "нет коробки"))
	check("недостача, вторая ждёт", importer.ID, e.ID, 7, 3, &MarkingReturned{Boxes: []string{"1-007-001"}, Count: 1, Note: "нет коробки"}, early)

	b := f.clientOrder(client.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 3, 6: 1})
	part := f.handOver(importer.ID, item(b.ID, 5, 3), item(b.ID, 6, 1))
	must(repo.AcceptMarkingClientShipment(ctx, part, client.ID, 4, []MarkingShipmentMissing{
		{FileID: b.ID, SourceRow: 5, Boxes: []string{"1-004-002"}, Codes: b.codes[5][1:]}}, "нет коробки"))
	check("недостача", importer.ID, b.ID, 5, 2, &MarkingReturned{Boxes: []string{"1-004-002"}, Count: 2, Note: "нет коробки"}, part)
	check("приехала целиком", importer.ID, b.ID, 6, 0, nil, 0)

	// Клиента отключили: возврат — системой; следующая передача — без накладной, прежний возврат не в счёт.
	c := f.clientOrder(disabled.ID, disabled.ID, cargo.ID, importer.ID, map[int]int{5: 2})
	system := f.handOver(importer.ID, item(c.ID, 5, 2))
	_, err := repo.UpdateUser(ctx, disabled.ID, map[string]any{"disabled_at": time.Now()})
	must(err)
	check("клиент отключён", importer.ID, c.ID, 5, 2, &MarkingReturned{Boxes: []string{}, Count: 2, Note: "Клиент отключён", BySystem: true}, system)
	if got := f.clientShipments(f.operate(importer.ID, MarkingOperationHandover, item(c.ID, 5, 1))); len(got) != 0 {
		t.Errorf("накладная отключённому клиенту: %+v", got)
	}
	check("передана без накладной", importer.ID, c.ID, 5, 1, nil, 0)

	// От логиста пришли остальные коды строки — прежний возврат виден; у другого импортёра его нет.
	d := f.order(client.ID, true, map[int]int{5: 3})
	must(repo.db.Model(&MarkingFile{}).Where("id = ?", d.ID).Update("client_id", client.ID).Error)
	must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(d.ID, 5, 3)), cargo.ID))
	arrive := func(importer int64) {
		t.Helper()
		must(repo.AcceptMarkingImporterShipment(ctx, f.shipImporter(cargo.ID, importer, item(d.ID, 5, 1)), importer, 0, nil, ""))
	}
	arrive(importer.ID)
	f.operate(importer.ID, MarkingOperationCirculate, item(d.ID, 5, 1))
	old := f.handOver(importer.ID, item(d.ID, 5, 1))
	must(repo.RejectMarkingClientShipment(ctx, old, client.ID, 0, "старый отказ"))
	arrive(importer2.ID)
	f.operate(importer2.ID, MarkingOperationCirculate, item(d.ID, 5, 1))
	check("до нового круга", importer.ID, d.ID, 5, 1, &MarkingReturned{Boxes: []string{}, Count: 1, Note: "старый отказ"}, old)
	check("другой импортёр", importer2.ID, d.ID, 5, 1, nil, 0)
	arrive(importer.ID)
	check("от логиста пришли другие коды", importer.ID, d.ID, 5, 1, &MarkingReturned{Boxes: []string{}, Count: 1, Note: "старый отказ"}, old)
}

// Возврат — по накладной от логиста, из которой передали: строка пришла накладными А и Б, возврат по А не виден у Б,
// передача и возврат Б его не прячут ни в progress, ни на складе (там — последний из возвратов), прячет только повторная
// передача А, отзыв показывает снова. Операция без накладной (старая) — по строке: возврат у обеих, прячет передача
// любой. Номер накладной от логиста — в снимке операции, в позициях накладной клиенту его нет; у самой накладной он — из
// операции (ImporterShipmentID), без накладной логиста — 0.
func TestMarkingReturnedByImporterShipment(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	client, cargo, importer := f.user("client", "Клиент Алия", RoleClient), f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	o := f.order(client.ID, true, map[int]int{5: 4, 6: 4})
	f.setClient(o.ID, client.ID)
	must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(o.ID, 5, 4), item(o.ID, 6, 4)), cargo.ID))
	arrive := func() int64 {
		t.Helper()
		id := f.shipImporter(cargo.ID, importer.ID, item(o.ID, 5, 2), item(o.ID, 6, 2))
		must(repo.AcceptMarkingImporterShipment(ctx, id, importer.ID, 0, nil, ""))
		_, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationCirculate, id, "", []MarkingShipmentItem{item(o.ID, 5, 2), item(o.ID, 6, 2)}, nil, nil)
		must(err)
		return id
	}
	a, b := arrive(), arrive()
	// handOver — передать count кодов строки row из накладной shipment (0 — без неё, как старая операция): накладная клиенту.
	handOver := func(shipment int64, row, count int) int64 {
		t.Helper()
		time.Sleep(20 * time.Millisecond) // часы Windows идут шагами: передача — позже прошлого решения
		op, err := repo.CreateMarkingImporterOperation(ctx, importer.ID, MarkingOperationHandover, shipment, "", []MarkingShipmentItem{item(o.ID, row, count)}, nil, nil)
		must(err)
		stored, err := repo.MarkingImporterOperation(ctx, op)
		must(err)
		bill := f.clientShipments(op)[0]
		if strings.Contains(string(stored.Items), "importerShipmentId") != (shipment > 0) || strings.Contains(string(bill.Items), "importerShipmentId") {
			t.Errorf("снимки операции и накладной клиенту: %s\n%s", stored.Items, bill.Items)
		}
		if bill.ImporterShipmentID != shipment {
			t.Errorf("накладная клиенту %d — из накладной логистики %d, ждали %d", bill.ID, bill.ImporterShipmentID, shipment)
		}
		if sent, err := repo.MarkingClientShipments(ctx, importer.ID, true); err != nil || len(sent) == 0 || sent[0].ID != bill.ID || sent[0].ImporterShipmentID != shipment {
			t.Errorf("список импортёра после накладной %d из %d: %+v %v", bill.ID, shipment, sent, err)
		}
		return bill.ID
	}
	reject := func(bill int64, note string) {
		t.Helper()
		time.Sleep(20 * time.Millisecond)
		must(repo.RejectMarkingClientShipment(ctx, bill, client.ID, 0, note))
	}
	// check — причины возврата строки row: у накладной А, у Б и на складе ("" — возврата нет).
	check := func(name string, row int, want ...string) {
		t.Helper()
		note := func(returned *MarkingReturned) string {
			if returned == nil {
				return ""
			}
			return returned.Note
		}
		got := []string{"нет строки", "нет строки", "нет строки"}
		list, err := repo.MarkingImporterShipments(ctx, importer.ID)
		must(err)
		for _, s := range list {
			for _, p := range s.Progress {
				if p.SourceRow == row {
					got[slices.Index([]int64{a, b}, s.ID)] = note(p.Returned)
				}
			}
		}
		stock, err := repo.MarkingImporterStock(ctx, importer.ID)
		must(err)
		for _, r := range stock {
			if r.FileID == o.ID && r.SourceRow == row {
				got[2] = note(r.Returned)
			}
		}
		if !slices.Equal(got, want) {
			t.Errorf("%s: %q, ждали %q", name, got, want)
		}
	}

	reject(handOver(a, 5, 2), "отказ А")
	check("А отклонена, Б не передавали", 5, "отказ А", "", "отказ А")
	billB := handOver(b, 5, 1)
	check("Б передана", 5, "отказ А", "", "отказ А")
	reject(billB, "отказ Б")
	check("Б отклонена", 5, "отказ А", "отказ Б", "отказ Б")
	again := handOver(a, 5, 1)
	check("А передана снова", 5, "", "отказ Б", "отказ Б")
	must(repo.RecallMarkingClientShipment(ctx, again, importer.ID))
	check("А отозвана", 5, "отказ А", "отказ Б", "отказ Б")
	handOver(b, 5, 2)
	check("Б передана снова", 5, "отказ А", "", "отказ А")
	handOver(0, 5, 2)
	check("А передана без накладной", 5, "", "", "")

	reject(handOver(0, 6, 1), "старый отказ")
	check("старая операция", 6, "старый отказ", "старый отказ", "старый отказ")
	billB = handOver(b, 6, 1)
	check("после старой передана Б", 6, "", "", "")
	reject(billB, "отказ Б")
	check("старый и новый отказ", 6, "старый отказ", "отказ Б", "отказ Б")
}

// Удаление клиента: ждущие отклоняет система, коды — импортёру, принятая остаётся; client_id — наследник, имя
// сохраняется один раз (удаление наследника его не меняет). Удаление импортёра (все его коды уже у клиентов: иначе не
// удалить) — так же. Смена роли клиента — системный отказ, смена имени — нет.
func TestDeleteUserMarkingClientShipments(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	heir, heir2 := f.user("heir", "Наследник", RoleAdmin), f.user("heir2", "Второй", RoleAdmin)
	client, client2, client3 := f.user("client", "Клиент Алия", RoleClient), f.user("client2", "", RoleClient), f.user("client3", "", RoleClient)
	supplier, cargo, importer := f.user("supplier", "", RoleSupplier), f.user("cargo", "", RoleCargo), f.user("importer", "Импортёр Алматы", RoleImporter)
	a := f.clientOrder(supplier.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 3})
	b := f.clientOrder(client2.ID, client2.ID, cargo.ID, importer.ID, map[int]int{5: 1})
	c := f.clientOrder(client3.ID, client3.ID, cargo.ID, importer.ID, map[int]int{5: 1})
	accepted := f.handOver(importer.ID, item(a.ID, 5, 1))
	if err := repo.AcceptMarkingClientShipment(ctx, accepted, client.ID, 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	waiting := f.handOver(importer.ID, item(a.ID, 5, 2))
	left, third := f.handOver(importer.ID, item(b.ID, 5, 1)), f.handOver(importer.ID, item(c.ID, 5, 1))

	remove := func(id, heir int64) {
		t.Helper()
		if _, err := repo.DeleteUser(ctx, id, heir); err != nil {
			t.Fatalf("удаление %d: %v", id, err)
		}
	}
	remove(client.ID, heir.ID)
	if got := f.clientShipment(waiting); got.Status != MarkingShipmentRejected || got.Note != "Клиент удалён" || !got.RejectedBySystem || got.DecidedAt == nil ||
		got.ClientID != heir.ID || !got.ClientDeleted || got.ClientName != "Клиент Алия" {
		t.Errorf("ждущая удалённого клиента: %+v", got)
	}
	if got := f.clientShipment(accepted); got.Status != MarkingShipmentAccepted || got.RejectedBySystem || got.ClientID != heir.ID || got.ClientName != "Клиент Алия" {
		t.Errorf("принятая удалённым клиентом: %+v", got)
	}
	if got := f.handedStock(importer.ID, a.ID); got[5] != [3]int{2, 0, 1} {
		t.Errorf("склад после удаления клиента: %v", got)
	}
	// Принятое удалённым клиентом заказа — по-прежнему «у клиента», а не «передано другому»: получателя в пути кодов нет.
	if paths, err := repo.MarkingCodePaths(ctx, a.ID, 0); err != nil || paths[5].Recipient != "" || paths[5].OtherWaiting != 0 || paths[5].Handed != 1 {
		t.Errorf("путь кодов после удаления клиента: %+v, %v", paths[5], err)
	}
	// Клиента в заказе больше нет (ON DELETE SET NULL) — передача без накладной.
	if got := f.clientShipments(f.operate(importer.ID, MarkingOperationHandover, item(a.ID, 5, 1))); len(got) != 0 {
		t.Errorf("накладная удалённому клиенту: %+v", got)
	}

	if _, err := repo.UpdateUser(ctx, client3.ID, map[string]any{"name": "Новое имя"}); err != nil {
		t.Fatal(err)
	}
	if got := f.clientShipment(third); got.Status != MarkingShipmentSent {
		t.Errorf("смена имени: %+v", got)
	}
	if _, err := repo.UpdateUser(ctx, client3.ID, map[string]any{"role": RoleInvoicer}); err != nil {
		t.Fatal(err)
	}
	if got := f.clientShipment(third); got.Status != MarkingShipmentRejected || got.Note != "Сотрудник больше не клиент" || !got.RejectedBySystem || got.ClientDeleted {
		t.Errorf("смена роли: %+v", got)
	}
	if got := f.toClient(c.ID, 5); !slices.Equal(got, []int64{0}) {
		t.Errorf("коды после смены роли: %v", got)
	}

	if err := repo.AcceptMarkingClientShipment(ctx, left, client2.ID, 1, nil, ""); err != nil {
		t.Fatal(err)
	}
	f.operate(importer.ID, MarkingOperationHandover, item(a.ID, 5, 1), item(c.ID, 5, 1)) // клиентов уже нет — без накладных
	remove(importer.ID, heir.ID)
	remove(heir.ID, heir2.ID)
	if got := f.clientShipment(left); got.Status != MarkingShipmentAccepted || got.ImporterID != heir2.ID || !got.ImporterDeleted ||
		got.ImporterName != "Импортёр Алматы" || got.ClientDeleted {
		t.Errorf("накладная удалённого импортёра: %+v", got)
	}
	if got := f.clientShipment(accepted); got.ClientID != heir2.ID || got.ClientName != "Клиент Алия" || got.ImporterName != "Импортёр Алматы" {
		t.Errorf("принятая после всех удалений: %+v", got)
	}
}

// Отмена приёмки клиентом: накладная снова ждёт (sent, decided_at NULL), коды в ней — снова «ждут клиента» во всех счётчиках,
// как до приёмки; её можно принять, отклонить и отозвать. Отказ, ничего не изменено (undoable — то же условие): чужая и нет —
// ErrNotFound, ждёт, отклонена или уже отменена — ErrMarkingShipmentNotAccepted, с недостачей — ErrMarkingShipmentPartial,
// импортёр сменил роль или удалён — ErrMarkingImporterGone, клиент отключён — ErrNotFound; импортёр отключён — можно.
func TestUndoMarkingClientShipment(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	heir, client, stranger := f.user("heir", "", RoleAdmin).ID, f.user("client", "", RoleClient).ID, f.user("stranger", "", RoleClient).ID
	cargo, importer := f.user("cargo", "", RoleCargo).ID, f.user("importer", "", RoleImporter).ID
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	a := f.clientOrder(client, client, cargo, importer, map[int]int{5: 3, 6: 2})
	refused := func(name string, id, client int64, want error) {
		t.Helper()
		if want != ErrNotFound && f.clientShipment(id).Undoable {
			t.Errorf("%s: undoable", name)
		}
		before := f.clientState(id, a.ID, 5, 6)
		if err := f.guarded(func() error { return repo.UndoMarkingClientShipment(ctx, id, client) }); !errors.Is(err, want) {
			t.Errorf("%s: %v, ждали %v", name, err, want)
		}
		if after := f.clientState(id, a.ID, 5, 6); after != before {
			t.Errorf("%s: изменено\nбыло  %s\nстало %s", name, before, after)
		}
	}
	// counts — путь кодов строки 5, ход работы заказа и склад импортёра: всё, что приёмка меняет.
	counts := func() string {
		t.Helper()
		progress, err := repo.MarkingRowsProgress(ctx, []int64{a.ID}, 0)
		must(err)
		return fmt.Sprintf("%+v %+v %v", f.codePaths(a.ID)[5], progress[a.ID], f.handedStock(importer, a.ID))
	}

	s := f.handOver(importer, item(a.ID, 5, 3))
	refused("ждёт", s, client, ErrMarkingShipmentNotAccepted)
	waiting := counts()
	if path := f.codePaths(a.ID)[5]; path.ClientWaiting != 3 || path.Handed != 0 {
		t.Fatalf("ждут: %+v", path)
	}
	must(repo.AcceptMarkingClientShipment(ctx, s, client, 0, nil, ""))
	accepted := counts()
	if path := f.codePaths(a.ID)[5]; path.ClientWaiting != 0 || path.Handed != 3 || accepted == waiting {
		t.Fatalf("приняты: %+v", path)
	}
	refused("чужая", s, stranger, ErrNotFound)
	refused("импортёр", s, importer, ErrNotFound)
	if err := repo.UndoMarkingClientShipment(ctx, 1<<60, client); !errors.Is(err, ErrNotFound) {
		t.Errorf("нет такой: %v", err)
	}
	if list, err := repo.MarkingClientShipments(ctx, client, false); err != nil || len(list) != 1 || !list[0].Undoable {
		t.Errorf("принятая в списке: %+v, %v", list, err)
	}
	must(repo.UndoMarkingClientShipment(ctx, s, client))
	if got := f.clientShipment(s); got.Status != MarkingShipmentSent || got.DecidedAt != nil || got.CodeCount != 3 || got.Undoable || !slices.Equal(f.toClient(a.ID, 5), []int64{s, s, s}) {
		t.Errorf("отменена: %+v, коды %v", got, f.toClient(a.ID, 5))
	}
	if got := counts(); got != waiting {
		t.Errorf("счётчики после отмены\nбыло  %s\nстало %s", waiting, got)
	}
	refused("повтор", s, client, ErrMarkingShipmentNotAccepted)
	must(repo.AcceptMarkingClientShipment(ctx, s, client, 3, nil, ""))
	if got := counts(); got != accepted {
		t.Errorf("счётчики после новой приёмки\nбыло  %s\nстало %s", accepted, got)
	}

	set := func(id int64, sql string) {
		t.Helper()
		must(repo.db.Exec(`UPDATE users SET `+sql+` WHERE id = ?`, id).Error)
	}
	set(importer, "disabled_at = now()")
	if !f.clientShipment(s).Undoable {
		t.Error("импортёр отключён: отменить можно")
	}
	set(importer, "disabled_at = NULL, role = 'invoicer'")
	refused("импортёр сменил роль", s, client, ErrMarkingImporterGone)
	set(importer, "role = 'importer'")
	set(client, "disabled_at = now()")
	refused("клиент отключён", s, client, ErrNotFound)
	set(client, "disabled_at = NULL")

	part := f.handOver(importer, item(a.ID, 6, 2))
	must(repo.AcceptMarkingClientShipment(ctx, part, client, 0, []MarkingShipmentMissing{{FileID: a.ID, SourceRow: 6, Boxes: []string{"1"}, Codes: a.codes[6][:1]}}, "нет коробки"))
	refused("с недостачей", part, client, ErrMarkingShipmentPartial)
	back := f.handOver(importer, item(a.ID, 6, 1))
	must(repo.RejectMarkingClientShipment(ctx, back, client, 0, "брак"))
	refused("отклонена", back, client, ErrMarkingShipmentNotAccepted)
	last := f.handOver(importer, item(a.ID, 6, 1))
	must(repo.AcceptMarkingClientShipment(ctx, last, client, 0, nil, ""))
	must(repo.UndoMarkingClientShipment(ctx, last, client))
	must(repo.RecallMarkingClientShipment(ctx, last, importer)) // после отмены накладную снова можно отозвать
	must(repo.AcceptMarkingClientShipment(ctx, f.handOver(importer, item(a.ID, 6, 1)), client, 0, nil, ""))
	_, err := repo.DeleteUser(ctx, importer, heir)
	must(err)
	refused("импортёр удалён", s, client, ErrMarkingImporterGone)
}

// Отмена приёмки одновременно с отключением клиента, удалением импортёра и второй отменой — без взаимной блокировки: у
// отключённого клиента ждущих накладных не остаётся, у удалённого импортёра — тоже.
func TestUndoMarkingClientShipmentConcurrent(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	f.cleanClientShipments()
	heir, cargo := f.user("heir", "", RoleAdmin), f.user("cargo", "", RoleCargo)
	for i := range 30 {
		client, importer := f.user(fmt.Sprintf("client%d", i), "", RoleClient), f.user(fmt.Sprintf("importer%d", i), "", RoleImporter)
		o := f.clientOrder(client.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 2})
		s := f.handOver(importer.ID, item(o.ID, 5, 2))
		if err := f.repo.AcceptMarkingClientShipment(f.ctx, s, client.ID, 0, nil, ""); err != nil {
			t.Fatal(err)
		}
		undo := func() error { return f.repo.UndoMarkingClientShipment(f.ctx, s, client.ID) }
		var held *MarkingCodesHeldError
		switch i % 3 {
		case 0:
			errs := together(t, undo, undo)
			if (errs[0] == nil) == (errs[1] == nil) || !errors.Is(errors.Join(errs...), ErrMarkingShipmentNotAccepted) || f.clientShipment(s).Status != MarkingShipmentSent {
				t.Fatalf("две отмены: %v", errs)
			}
		case 1:
			errs := together(t, undo, func() error {
				_, err := f.repo.UpdateUser(f.ctx, client.ID, map[string]any{"disabled_at": time.Now()})
				return err
			})
			if got := f.clientShipment(s); errs[1] != nil || !(errs[0] == nil && got.Status == MarkingShipmentRejected && got.RejectedBySystem ||
				errors.Is(errs[0], ErrNotFound) && got.Status == MarkingShipmentAccepted) {
				t.Fatalf("отмена и отключение клиента: %v, %+v", errs, got)
			}
		default:
			errs := together(t, undo, func() error { _, err := f.repo.DeleteUser(f.ctx, importer.ID, heir.ID); return err })
			if got := f.clientShipment(s); !(errs[0] == nil && errors.As(errs[1], &held) && got.Status == MarkingShipmentSent && !got.ImporterDeleted ||
				errs[1] == nil && errors.Is(errs[0], ErrMarkingImporterGone) && got.Status == MarkingShipmentAccepted) {
				t.Fatalf("отмена и удаление импортёра: %v, %+v", errs, got)
			}
		}
	}
}

// Одновременно импортёр отзывает накладную, а клиент её принимает или отклоняет: проходит ровно одно.
func TestRecallMarkingClientShipmentConcurrentDecision(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	f.cleanClientShipments()
	client, cargo, importer := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	for i := range 20 {
		o := f.clientOrder(client.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 2})
		s := f.handOver(importer.ID, item(o.ID, 5, 2))
		errs := together(t,
			func() error { return f.repo.RecallMarkingClientShipment(f.ctx, s, importer.ID) },
			func() error {
				if i%2 == 1 {
					return f.repo.RejectMarkingClientShipment(f.ctx, s, client.ID, 2, "нет")
				}
				return f.repo.AcceptMarkingClientShipment(f.ctx, s, client.ID, 2, nil, "")
			})
		want := []int64{0, 0}
		switch {
		case errs[0] == nil && errors.Is(errs[1], ErrNotFound):
		case errs[1] == nil && errors.Is(errs[0], ErrMarkingShipmentDecided):
			if i%2 == 0 {
				want = []int64{s, s}
			}
		default:
			t.Fatalf("ровно одно должно пройти: отзыв %v, решение %v", errs[0], errs[1])
		}
		if got := f.toClient(o.ID, 5); !slices.Equal(got, want) {
			t.Errorf("коды %v, ждали %v (%v)", got, want, errs)
		}
	}
}

// Передача клиенту одновременно с его отключением, сменой роли или удалением: ждущих накладных у него не остаётся — либо
// создана и отклонена системой (коды в обороте), либо не создана (коды сразу у клиента). В передаче — заказы двух
// клиентов, второй получает накладную всегда; два импортёра передают их в разном порядке — без взаимной блокировки.
func TestCreateMarkingClientShipmentConcurrentClientLeft(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	f.cleanClientShipments()
	heir, stays := f.user("heir", "", RoleAdmin), f.user("stays", "", RoleClient)
	cargo, importer, importer2 := f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter), f.user("importer2", "", RoleImporter)
	created, direct := 0, 0
	for i := range 30 {
		client := f.user(fmt.Sprintf("client%d", i), "", RoleClient)
		var orders [2][2]shipOrder
		for n, imp := range []int64{importer.ID, importer2.ID} {
			orders[n] = [2]shipOrder{f.clientOrder(client.ID, client.ID, cargo.ID, imp, map[int]int{5: 2}),
				f.clientOrder(stays.ID, stays.ID, cargo.ID, imp, map[int]int{5: 1})}
		}
		var ops [2]int64
		send := func(n int, importer int64, items ...MarkingShipmentItem) func() error {
			return func() (err error) {
				ops[n], err = f.repo.CreateMarkingImporterOperation(f.ctx, importer, MarkingOperationHandover, 0, "", items, nil, nil)
				return err
			}
		}
		errs := together(t,
			send(0, importer.ID, item(orders[0][0].ID, 5, 2), item(orders[0][1].ID, 5, 1)),
			send(1, importer2.ID, item(orders[1][1].ID, 5, 1), item(orders[1][0].ID, 5, 2)),
			func() (err error) {
				switch i % 3 {
				case 0:
					_, err = f.repo.UpdateUser(f.ctx, client.ID, map[string]any{"disabled_at": time.Now()})
				case 1:
					_, err = f.repo.UpdateUser(f.ctx, client.ID, map[string]any{"role": RoleInvoicer})
				default:
					_, err = f.repo.DeleteUser(f.ctx, client.ID, heir.ID)
				}
				return err
			})
		if errs[0] != nil || errs[1] != nil || errs[2] != nil {
			t.Fatalf("передачи и уход клиента: %v", errs)
		}
		for n, op := range ops {
			shipments := f.clientShipments(op)
			_, handed := f.marks(orders[n][0].ID, 5)
			switch len(shipments) {
			case 1:
				direct++
				if shipments[0].ClientID != stays.ID || !slices.Equal(handed, []int64{op, op}) {
					t.Errorf("без накладной ушедшему: %+v, коды %v", shipments, handed)
				}
			case 2:
				created++
				i := slices.IndexFunc(shipments, func(s MarkingClientShipment) bool { return s.ClientID != stays.ID })
				if i < 0 || shipments[i].Status != MarkingShipmentRejected || !shipments[i].RejectedBySystem || !slices.Equal(handed, []int64{0, 0}) {
					t.Errorf("создана и не отклонена: %+v, коды %v", shipments, handed)
				}
			default:
				t.Errorf("накладные: %+v", shipments)
			}
			if got := f.toClient(orders[n][0].ID, 5); !slices.Equal(got, []int64{0, 0}) {
				t.Errorf("коды ждут ушедшего клиента: %v", got)
			}
		}
	}
	t.Logf("накладная создана и отклонена: %d, передано без накладной: %d", created, direct)
}

// Одновременно удаляются клиент и импортёр с несколькими накладными между ними (заказы — созданные импортёром и
// закреплённые за ним) и решается одна из накладных — без взаимной блокировки: удаления проходят, ждущих нет. Через раз
// (чётные) все накладные уже приняты — оба удаления доходят до конца; иначе импортёра с кодом ждущей накладной удалить
// нельзя, пока клиент её не принял или коды не переданы снова.
func TestDeleteUserConcurrentClientShipments(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	f.cleanClientShipments()
	heir, cargo := f.user("heir", "", RoleAdmin), f.user("cargo", "", RoleCargo)
	for i := range 20 {
		client, importer := f.user(fmt.Sprintf("client%d", i), "", RoleClient), f.user(fmt.Sprintf("importer%d", i), "", RoleImporter)
		own := f.clientOrder(importer.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 2})
		taken := f.clientOrder(client.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 2})
		if err := f.repo.db.Model(&MarkingFile{}).Where("id = ?", taken.ID).Update("assignee_id", importer.ID).Error; err != nil {
			t.Fatal(err)
		}
		ids := []int64{f.handOver(importer.ID, item(own.ID, 5, 1)), f.handOver(importer.ID, item(taken.ID, 5, 1)),
			f.handOver(importer.ID, item(own.ID, 5, 1)), f.handOver(importer.ID, item(taken.ID, 5, 1))}
		for n, id := range ids {
			if n == 2 && i%2 == 1 {
				continue
			}
			if err := f.repo.AcceptMarkingClientShipment(f.ctx, id, client.ID, 1, nil, ""); err != nil {
				t.Fatal(err)
			}
		}
		// Первая перезаписана последней: UPDATE без блокировки по id обходил бы накладные не по порядку.
		if err := f.repo.db.Exec(`UPDATE marking_client_shipments SET note = '' WHERE id = ?`, ids[0]).Error; err != nil {
			t.Fatal(err)
		}
		errs := together(t,
			func() error { _, err := f.repo.DeleteUser(f.ctx, client.ID, heir.ID); return err },
			func() error { _, err := f.repo.DeleteUser(f.ctx, importer.ID, heir.ID); return err },
			func() error {
				err := f.repo.AcceptMarkingClientShipment(f.ctx, ids[2], client.ID, 1, nil, "")
				if errors.Is(err, ErrNotFound) || errors.Is(err, ErrMarkingShipmentDecided) {
					return nil // клиента удалили раньше
				}
				return err
			})
		var held *MarkingCodesHeldError
		if i%2 == 1 && errs[0] == nil && errors.As(errs[1], &held) && held.Count == 1 {
			if f.clientShipment(ids[2]).Status == MarkingShipmentRejected { // код вернулся импортёру; клиента уже нет — без накладной
				f.operate(importer.ID, MarkingOperationHandover, item(own.ID, 5, 1))
			}
			_, errs[1] = f.repo.DeleteUser(f.ctx, importer.ID, heir.ID)
		}
		if errs[0] != nil || errs[1] != nil || errs[2] != nil {
			t.Fatalf("удаления и приёмка: %v", errs)
		}
		for _, id := range ids {
			got := f.clientShipment(id)
			if got.Status == MarkingShipmentSent || !got.ClientDeleted || !got.ImporterDeleted || got.ClientName != client.Email || got.ImporterName != importer.Email {
				t.Errorf("после удалений: %+v", got)
			}
		}
	}
}

// Клиент без входа: переданное — сразу у него, накладной нет. Получил email — следующая передача ждёт его приёмки, прежние
// коды остаются у него; заблокировали и вернули вход — так же.
func TestMarkingClientShipmentLoginGained(t *testing.T) {
	f := newShipmentsFixture(t)
	staff, client := f.user("staff", "", RoleModerator), f.user("client", "", RoleClient)
	cargo, importer := f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	o := f.clientOrder(staff.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 4})
	for _, tc := range []struct {
		name  string
		user  map[string]any
		waits bool
		want  [3]int // на складе импортёра: в обороте, ждут клиента, у клиента
	}{
		{"без email", map[string]any{"email": f.suffix + "@clients.invalid"}, false, [3]int{3, 0, 1}},
		{"получил email", map[string]any{"email": f.suffix + "-login@test.kz"}, true, [3]int{2, 1, 1}},
		{"заблокирован", map[string]any{"disabled_at": time.Now()}, false, [3]int{1, 1, 2}},
		{"вход вернули", map[string]any{"disabled_at": nil}, true, [3]int{0, 2, 2}},
	} {
		if err := f.repo.db.Model(&User{}).Where("id = ?", client.ID).Updates(tc.user).Error; err != nil {
			t.Fatal(err)
		}
		shipments := f.clientShipments(f.operate(importer.ID, MarkingOperationHandover, item(o.ID, 5, 1)))
		if (len(shipments) == 1) != tc.waits || tc.waits && (shipments[0].ClientID != client.ID || shipments[0].Status != MarkingShipmentSent) {
			t.Errorf("%s: накладные %+v", tc.name, shipments)
		}
		if got := f.handedStock(importer.ID, o.ID)[5]; got != tc.want {
			t.Errorf("%s: %v, ждали %v", tc.name, got, tc.want)
		}
	}
}

// Клиенты заказов для акта: по одному разу и по id, имя, а без имени — email; отключённый клиент — тоже покупатель; заказ
// без клиента (создатель — не клиент заказа) и не названный в запросе не попадают; нет заказов — нет клиентов.
func TestMarkingOrderClients(t *testing.T) {
	f := newShipmentsFixture(t)
	named, unnamed, disabled := f.user("named", "Клиент Алия", RoleClient), f.user("unnamed", "", RoleClient), f.user("disabled", "Отключённый", RoleClient)
	other, supplier := f.user("other", "Другой", RoleClient), f.user("supplier", "Поставщик", RoleSupplier)
	if _, err := f.repo.UpdateUser(f.ctx, disabled.ID, map[string]any{"disabled_at": time.Now()}); err != nil {
		t.Fatal(err)
	}
	order := func(client int64) int64 {
		t.Helper()
		id := f.order(supplier.ID, true, nil).ID
		if client != 0 {
			f.setClient(id, client)
		}
		return id
	}
	order(other.ID) // в запрос не входит
	ids := []int64{order(disabled.ID), order(unnamed.ID), order(named.ID), order(named.ID), order(0)}
	got, err := f.repo.MarkingOrderClients(f.ctx, ids)
	want := []MarkingOrderClient{{ID: named.ID, Name: "Клиент Алия"}, {ID: unnamed.ID, Name: unnamed.Email}, {ID: disabled.ID, Name: "Отключённый"}}
	if err != nil || !slices.Equal(got, want) {
		t.Errorf("%+v, %v, ждали %+v", got, err, want)
	}
	if got, err := f.repo.MarkingOrderClients(f.ctx, nil); err != nil || len(got) != 0 {
		t.Errorf("без заказов: %+v, %v", got, err)
	}
}
