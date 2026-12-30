package repository

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"
)

// recordsFrom, recordsTo — месяц проверок: других записей базы в нём нет.
var recordsFrom, recordsTo = time.Date(2001, 5, 1, 0, 0, 0, 0, time.UTC), time.Date(2001, 6, 1, 0, 0, 0, 0, time.UTC)

// recordsDay — полдень дня day месяца проверок.
func recordsDay(day int) time.Time { return time.Date(2001, 5, day, 12, 0, 0, 0, time.UTC) }

// put — запрос sql к базе теста; ошибка — сбой теста.
func (f *shipmentsFixture) put(sql string, args ...any) {
	f.t.Helper()
	if err := f.repo.db.Exec(sql, args...).Error; err != nil {
		f.t.Fatal(err)
	}
}

// writeRow — списать коды строки row заказа id в день day: кем by, причина reason, строка до — before ("" — без записи).
func (f *shipmentsFixture) writeRow(id int64, row, number int, before, reason string, by int64, day int) {
	f.t.Helper()
	err := f.repo.DeleteMarkingCodes(f.ctx, id, []int{row})
	if before != "" {
		err = f.repo.RecordMarkingWriteoffs(f.ctx, []MarkingWriteoff{{FileID: id, SourceRow: &row, RowNo: &number, RowBefore: JSON(before), Reason: reason, ByID: by}})
	}
	if err != nil {
		f.t.Fatal(err)
	}
	f.put("UPDATE marking_written_codes SET written_at = ? WHERE file_id = ? AND source_row = ?", recordsDay(day), id, row)
	f.put("UPDATE marking_writeoffs SET created_at = ? WHERE file_id = ? AND source_row = ?", recordsDay(day), id, row)
}

func (f *shipmentsFixture) records() []MarkingWriteoffRecord {
	f.t.Helper()
	records, err := f.repo.MarkingWriteoffs(f.ctx, recordsFrom, recordsTo)
	if err != nil {
		f.t.Fatal(err)
	}
	return records
}

func sameTime(got *time.Time, want time.Time) bool { return got != nil && got.Equal(want) }

// Списания месяца: строка с нынешней строкой и новыми кодами, строка, которой в заказе больше нет, коды без записи, удалённый
// заказ со снимком; другой месяц и границы [from, to) — по времени списания. Кто платит меняется только у своей записи.
func TestWarehouseWriteoffs(t *testing.T) {
	f := newShipmentsFixture(t)
	client, importer, admin := f.user("client", "Клиент", RoleClient).ID, f.user("importer", "Импортёр", RoleImporter).ID, f.user("admin", "Админ", RoleAdmin).ID
	o := f.order(client, true, map[int]int{5: 2, 6: 1, 7: 3, 8: 1, 9: 1})
	f.setClient(o.ID, client)
	f.put(`UPDATE marking_files SET assignee_id = ?, returned_at = ?, table_rows = '[{"sourceRow":7},{"sourceRow":5,"cells":{"sizes":{"value":"41"}}},{"sourceRow":5,"cells":{"sizes":{"value":"43"}}},{"sourceRow":8}]' WHERE id = ?`,
		importer, recordsDay(3), o.ID)
	issued := time.Date(2001, 4, 2, 3, 0, 0, 0, time.UTC)
	f.put("UPDATE marking_codes SET issued_at = ? WHERE file_id = ?", issued, o.ID)
	f.put("UPDATE marking_codes SET issued_at = ? WHERE code = ?", issued.Add(-time.Hour), o.codes[5][1])

	f.writeRow(o.ID, 5, 4, `{"sourceRow":5,"cells":{"sizes":{"value":"42"}}}`, MarkingWriteoffEdit, importer, 10)
	f.writeRow(o.ID, 6, 2, `{"sourceRow":6}`, MarkingWriteoffStage, admin, 11)
	f.writeRow(o.ID, 7, 0, "", "", 0, 12)
	f.writeRow(o.ID, 8, 3, `{"sourceRow":8}`, MarkingWriteoffStage, admin, 13)
	f.put("UPDATE marking_writeoffs SET created_at = ? WHERE file_id = ? AND source_row = 8", recordsTo, o.ID)
	f.writeRow(o.ID, 9, 0, "", "", 0, 14)
	f.put("UPDATE marking_written_codes SET written_at = ? WHERE file_id = ? AND source_row = 9", recordsFrom.Add(-time.Second), o.ID)
	again := recordsDay(20)
	f.put("INSERT INTO marking_codes (file_id, source_row, code, issued_at) VALUES (?, 5, ?, ?)", o.ID, "again-"+f.suffix, again)

	gone := f.order(importer, true, map[int]int{5: 2, 6: 1})
	f.setClient(gone.ID, client)
	if err := f.repo.DeleteMarkingFile(f.ctx, gone.ID, 0, admin); err != nil {
		t.Fatal(err)
	}
	f.put("UPDATE marking_writeoffs SET created_at = ? WHERE file_id = ?", recordsDay(15), gone.ID)
	f.put("UPDATE marking_deleted_files SET deleted_at = ? WHERE file_id = ?", recordsDay(15), gone.ID)

	got := f.records()
	if len(got) != 4 {
		t.Fatalf("списаний %d: %+v", len(got), got)
	}
	deleted, loose, six, five := got[0], got[1], got[2], got[3]
	if five.ID == 0 || !five.At.Equal(recordsDay(10)) || five.FileID != o.ID || five.FileName != "заказ.xlsx" || five.ClientName != "Клиент" || five.SourceRow != 5 || five.RowNo != 4 ||
		!strings.Contains(string(five.RowBefore), `"42"`) || !strings.Contains(string(five.RowNow), `"43"`) || five.Reason != MarkingWriteoffEdit || five.ByName != "Импортёр" ||
		five.CodeCount != 2 || five.Ours || !sameTime(five.IssuedAt, issued.Add(-time.Hour)) || five.DeletedID != 0 || five.RowsCount != 0 ||
		five.SentCount != 5 || !sameTime(five.ReturnedAt, recordsDay(3)) || five.CreatedByRole != RoleClient || five.LiveCodes != 1 || !sameTime(five.LiveAt, again) {
		t.Errorf("строка 5: %+v", five)
	}
	if six.SourceRow != 6 || six.RowNo != 2 || six.LiveCodes != 0 || six.LiveAt != nil || strings.Contains(string(six.RowNow), "sourceRow") {
		t.Errorf("строка 6: %+v, сейчас %s", six, six.RowNow)
	}
	if loose.ID != 0 || !loose.At.Equal(recordsDay(12)) || loose.FileID != o.ID || loose.FileName != "заказ.xlsx" || loose.ClientName != "Клиент" || loose.SourceRow != 7 || loose.RowNo != 1 ||
		loose.Reason != MarkingWriteoffUnknown || !loose.Ours || loose.ByName != "" || loose.CodeCount != 3 || !sameTime(loose.IssuedAt, issued) || strings.Contains(string(loose.RowBefore), "sourceRow") {
		t.Errorf("без записи: %+v", loose)
	}
	files, err := f.repo.MarkingDeletedFiles(f.ctx, recordsFrom, recordsTo)
	if err != nil || len(files) != 1 {
		t.Fatalf("удалённые: %+v, %v", files, err)
	}
	if deleted.Reason != MarkingWriteoffDeleted || deleted.SourceRow != 0 || deleted.RowNo != 0 || deleted.CodeCount != 3 || !deleted.Ours || deleted.ByName != "Админ" ||
		deleted.DeletedID != files[0].ID || deleted.RowsCount != 2 || deleted.CreatedByRole != "" {
		t.Errorf("удалённый заказ: %+v", deleted)
	}

	if err := f.repo.SetMarkingWriteoffOurs(f.ctx, five.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := f.repo.SetMarkingWriteoffOurs(f.ctx, six.ID, false); err != nil {
		t.Fatal(err)
	}
	if after := f.records(); after[0].Ours != true || after[2].Ours || !after[3].Ours {
		t.Errorf("кто платит: %+v", after)
	}
	for _, id := range []int64{0, -1} {
		if err := f.repo.SetMarkingWriteoffOurs(f.ctx, id, true); !errors.Is(err, ErrNotFound) {
			t.Errorf("запись %d: %v", id, err)
		}
	}

	name, codes, err := f.repo.MarkingWriteoffCodes(f.ctx, five.ID)
	if err != nil || name != "заказ.xlsx" || !slices.EqualFunc(codes, o.codes[5], func(c MarkingWrittenCode, code string) bool {
		return c.Code == code && c.WrittenAt.Equal(recordsDay(10))
	}) ||
		!codes[0].IssuedAt.Equal(issued) {
		t.Errorf("коды: %q %+v, %v", name, codes, err)
	}
	if _, _, err := f.repo.MarkingWriteoffCodes(f.ctx, 0); !errors.Is(err, ErrNotFound) {
		t.Errorf("коды без записи: %v", err)
	}
}

// Удалённые заказы: список месяца — без таблиц, последние сверху; один — с таблицей.
func TestWarehouseDeletedFiles(t *testing.T) {
	f := newShipmentsFixture(t)
	client, importer := f.user("client", "Клиент", RoleClient).ID, f.user("importer", "Импортёр", RoleImporter).ID
	remove := func(at time.Time, codes map[int]int) int64 {
		t.Helper()
		o := f.order(importer, false, codes)
		f.setClient(o.ID, client)
		f.setApplied(o.ID, false)
		if err := f.repo.DeleteMarkingFile(f.ctx, o.ID, importer, importer); err != nil {
			t.Fatal(err)
		}
		f.put("UPDATE marking_deleted_files SET deleted_at = ? WHERE file_id = ?", at, o.ID)
		return o.ID
	}
	first, last := remove(recordsFrom, map[int]int{5: 2}), remove(recordsDay(9), nil)
	remove(recordsTo, nil)
	files, err := f.repo.MarkingDeletedFiles(f.ctx, recordsFrom, recordsTo)
	if err != nil || len(files) != 2 || files[0].FileID != last || files[1].FileID != first || len(files[0].TableRows) > len("null") {
		t.Fatalf("список: %+v, %v", files, err)
	}
	got, err := f.repo.MarkingDeletedFile(f.ctx, files[1].ID)
	if err != nil || got.Name != "заказ.xlsx" || got.Sheet != "Sheet1" || got.ClientName != "Клиент" || got.ImporterName != "Импортёр" || got.AuthorName != "Импортёр" || got.DeletedByName != "Импортёр" ||
		got.RowCount != 1 || got.CodeCount != 2 || got.Stage != "moderation" || got.WriteoffID == nil || files[0].WriteoffID != nil || !strings.Contains(string(got.TableRows), `"sourceRow": 6`) {
		t.Errorf("заказ: %+v, %v", got, err)
	}
	if _, err := f.repo.MarkingDeletedFile(f.ctx, -1); !errors.Is(err, ErrNotFound) {
		t.Errorf("нет снимка: %v", err)
	}
}

// Отказы и недостачи: накладная логистике, где решена часть строк, отклонённая импортёром целиком, принятая клиентом с
// недостачей; принятые без замечаний и решённые в другом месяце — нет. Более поздние накладные — того же вида, без прямых.
func TestWarehouseRefusedBills(t *testing.T) {
	f := newShipmentsFixture(t)
	client, cargo, importer := f.user("client", "Клиент", RoleClient).ID, f.user("cargo", "Логист", RoleCargo).ID, f.user("importer", "Импортёр", RoleImporter).ID
	o := f.order(client, true, map[int]int{5: 4, 6: 2})
	f.setClient(o.ID, client)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	row := func(n int) []MarkingShipmentRow { return []MarkingShipmentRow{{FileID: o.ID, SourceRow: n}} }
	created := func(table string, id int64, day int) {
		t.Helper()
		f.put("UPDATE "+table+" SET created_at = ? WHERE id = ?", recordsDay(day), id)
	}

	partly := f.ship(client, cargo, item(o.ID, 5, 4), item(o.ID, 6, 1))
	must(f.repo.DecideMarkingShipmentRows(f.ctx, partly, cargo, row(6), false, "Нет коробки"))
	created("marking_shipments", partly, 2)
	bills := func() map[string]MarkingRefusedBill {
		t.Helper()
		list, err := f.repo.MarkingRefusedBills(f.ctx, recordsFrom, recordsTo)
		must(err)
		out := map[string]MarkingRefusedBill{}
		for _, bill := range list {
			out[bill.Kind] = bill
		}
		if len(out) != len(list) {
			t.Fatalf("накладные: %+v", list)
		}
		return out
	}
	if got := bills(); len(got) != 1 || got["cargo"].ID != partly || got["cargo"].DecidedAt != nil || got["cargo"].Status != MarkingShipmentSent || got["cargo"].From != "Клиент" || got["cargo"].To != "Логист" ||
		got["cargo"].CodeCount != 5 || len(got["cargo"].Items) != 2 || got["cargo"].Items[1].Status != MarkingShipmentRejected || got["cargo"].Items[1].Note != "Нет коробки" {
		t.Errorf("решена часть строк: %+v", got)
	}
	must(f.repo.DecideMarkingShipmentRows(f.ctx, partly, cargo, nil, true, ""))
	f.put("UPDATE marking_shipments SET decided_at = ? WHERE id = ?", recordsDay(3), partly)

	refused := f.shipImporter(cargo, importer, item(o.ID, 5, 4))
	must(f.repo.RejectMarkingImporterShipment(f.ctx, refused, importer, 4, "Не наш товар"))
	f.put("UPDATE marking_importer_shipments SET created_at = ?, decided_at = ?, importer_deleted_name = 'Прежний' WHERE id = ?", recordsDay(4), recordsDay(5), refused)
	again := f.shipImporter(cargo, importer, item(o.ID, 5, 4))
	must(f.repo.AcceptMarkingImporterShipment(f.ctx, again, importer, 4, nil, ""))
	f.put("UPDATE marking_importer_shipments SET created_at = ?, decided_at = ? WHERE id = ?", recordsDay(6), recordsDay(7), again)
	f.operate(importer, MarkingOperationCirculate, item(o.ID, 5, 4))
	f.handOver(importer, item(o.ID, 5, 4))
	short := f.toClient(o.ID, 5)[0]
	must(f.repo.AcceptMarkingClientShipment(f.ctx, short, client, 4, []MarkingShipmentMissing{{FileID: o.ID, SourceRow: 5, Boxes: []string{"1"}, Codes: o.codes[5][:1]}}, "Нет коробки 1"))
	f.put("UPDATE marking_client_shipments SET created_at = ?, decided_at = ? WHERE id = ?", recordsDay(8), recordsDay(9), short)

	got := bills()
	if len(got) != 3 || got["importer"].ID != refused || got["importer"].From != "Логист" || got["importer"].To != "Прежний" || got["importer"].Note != "Не наш товар" || !sameTime(got["importer"].DecidedAt, recordsDay(5)) ||
		got["client"].ID != short || got["client"].From != "Импортёр" || got["client"].To != "Клиент" || got["client"].Items[0].Missing != 1 || got["client"].CodeCount != 4 {
		t.Errorf("накладные: %+v", got)
	}
	f.put("UPDATE marking_importer_shipments SET decided_at = ? WHERE id = ?", recordsFrom.Add(-time.Second), refused)
	f.put("UPDATE marking_client_shipments SET created_at = ? WHERE id = ?", recordsTo, short)
	if got := bills(); len(got) != 1 {
		t.Errorf("другой месяц: %+v", got)
	}

	later := func(kind string, after time.Time) []MarkingBillRow {
		t.Helper()
		rows, err := f.repo.MarkingBillRowsAfter(f.ctx, kind, after, []int64{o.ID})
		must(err)
		return rows
	}
	direct, err := f.repo.CreateMarkingDirectShipment(f.ctx, client, importer, "", []MarkingShipmentItem{item(o.ID, 6, 2)})
	must(err)
	created("marking_shipments", direct, 20)
	if rows := later(MarkingBillImporter, recordsDay(5)); len(rows) != 1 || rows[0].BillID != again || rows[0].FileID != o.ID || rows[0].SourceRow != 5 || !rows[0].CreatedAt.Equal(recordsDay(6)) {
		t.Errorf("импортёру позже отказа: %+v", rows)
	}
	if rows := later(MarkingBillImporter, recordsDay(6)); len(rows) != 0 {
		t.Errorf("импортёру позже последней: %+v", rows)
	}
	if rows := later(MarkingBillCargo, recordsDay(3)); len(rows) != 1 || rows[0].BillID != direct || rows[0].SourceRow != 6 {
		t.Errorf("логистике: %+v", rows)
	}
	if rows, err := f.repo.MarkingBillRowsAfter(f.ctx, MarkingBillCargo, recordsFrom, nil); err != nil || len(rows) != 0 {
		t.Errorf("без заказов: %+v, %v", rows, err)
	}
}

// Строка, досланная в накладную, созданную раньше отказа, — тоже «позже»: её время — досылка. Лежавшая в накладной с самого
// начала — не в счёт.
func TestWarehouseBillRowsAdded(t *testing.T) {
	f := newShipmentsFixture(t)
	client, cargo := f.user("client", "Клиент", RoleClient).ID, f.user("cargo", "Логист", RoleCargo).ID
	o := f.order(client, true, map[int]int{5: 1, 6: 2})
	f.setClient(o.ID, client)
	early := f.ship(client, cargo, item(o.ID, 5, 1))
	f.put("UPDATE marking_shipments SET created_at = ? WHERE id = ?", recordsDay(2), early)
	before := time.Now().Add(-time.Minute)
	if err := f.repo.AddMarkingShipmentItems(f.ctx, early, client, []MarkingShipmentItem{item(o.ID, 6, 1)}); err != nil {
		t.Fatal(err)
	}
	rows, err := f.repo.MarkingBillRowsAfter(f.ctx, MarkingBillCargo, recordsDay(3), []int64{o.ID})
	if err != nil || len(rows) != 1 || rows[0].BillID != early || rows[0].SourceRow != 6 || rows[0].CreatedAt.Before(before) {
		t.Errorf("досланная строка: %+v, %v", rows, err)
	}
	// Логист принял накладную и отменил приёмку досланной строки: она по-прежнему досланная.
	if err := f.repo.AcceptMarkingShipment(f.ctx, early, cargo); err != nil {
		t.Fatal(err)
	}
	if err := f.repo.UndoMarkingShipmentRows(f.ctx, early, cargo, []MarkingShipmentRow{{FileID: o.ID, SourceRow: 6}}); err != nil {
		t.Fatal(err)
	}
	rows, err = f.repo.MarkingBillRowsAfter(f.ctx, MarkingBillCargo, recordsDay(3), []int64{o.ID})
	if err != nil || len(rows) != 1 || rows[0].SourceRow != 6 || rows[0].CreatedAt.Before(before) {
		t.Errorf("после отмены приёмки: %+v, %v", rows, err)
	}
}

// Путь живого кода по этапам: имена и время каждого шага; без логистики; без накладной клиенту. Код целиком: похожий не находится.
func TestWarehouseCodeTrail(t *testing.T) {
	f := newShipmentsFixture(t)
	client, cargo, importer, admin := f.user("client", "Клиент", RoleClient).ID, f.user("cargo", "Логист", RoleCargo).ID, f.user("importer", "Импортёр", RoleImporter).ID, f.user("admin", "Админ", RoleAdmin).ID
	o := f.order(client, true, map[int]int{5: 2, 6: 1})
	f.setClient(o.ID, client)
	f.put(`UPDATE marking_files SET assignee_id = ?, table_rows = '[{"sourceRow":6},{"sourceRow":5,"applied":true}]' WHERE id = ?`, importer, o.ID)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	trail := func(code string) MarkingCodeTrail {
		t.Helper()
		got, err := f.repo.MarkingCodeTrail(f.ctx, code)
		must(err)
		return got
	}
	code := o.codes[5][0]
	if got := trail(code); got.Written || got.Code != code || got.FileID != o.ID || got.FileName != "заказ.xlsx" || got.ClientName != "Клиент" || got.ImporterName != "Импортёр" || got.SourceRow != 5 || got.RowNo != 2 ||
		!strings.Contains(string(got.Row), "applied") || got.OwnerName != "Клиент" || got.IssuedAt.IsZero() || got.BillID != 0 || got.CargoAccepted || got.ImporterAccepted || got.HandedAt != nil {
		t.Errorf("у клиента: %+v", got)
	}

	sent := f.ship(client, cargo, item(o.ID, 5, 1), item(o.ID, 6, 1))
	must(f.repo.SetMarkingShipmentSender(f.ctx, sent, admin))
	if got := trail(code); got.BillID != sent || got.SentBy != "Админ" || got.SentAt == nil || got.CargoAccepted || got.CargoAt != nil || got.Direct {
		t.Errorf("отправлен: %+v", got)
	}
	must(f.repo.DecideMarkingShipmentRows(f.ctx, sent, cargo, []MarkingShipmentRow{{FileID: o.ID, SourceRow: 5}}, true, ""))
	if got := trail(code); !got.CargoAccepted || got.CargoAt == nil || got.CargoName != "Логист" || got.ImporterBillID != 0 {
		t.Errorf("у логиста: %+v", got)
	}
	if got := trail(o.codes[6][0]); got.CargoAccepted || got.CargoAt != nil {
		t.Errorf("строка ещё ждёт логиста: %+v", got)
	}
	must(f.repo.DecideMarkingShipmentRows(f.ctx, sent, cargo, nil, true, ""))
	toImporter := f.shipImporter(cargo, importer, item(o.ID, 5, 1))
	if got := trail(code); got.ImporterBillID != toImporter || got.ToImporterAt == nil || got.ToImporterBy != "Логист" || got.ImporterAccepted {
		t.Errorf("едет импортёру: %+v", got)
	}
	must(f.repo.AcceptMarkingImporterShipment(f.ctx, toImporter, importer, 1, nil, ""))
	f.operate(importer, MarkingOperationCirculate, item(o.ID, 5, 1))
	f.handOver(importer, item(o.ID, 5, 1))
	bill := f.toClient(o.ID, 5)[0]
	if got := trail(code); !got.ImporterAccepted || got.ImporterAt == nil || got.ImporterTo != "Импортёр" || got.CirculatedAt == nil || got.CirculatedBy != "Импортёр" ||
		got.HandedAt == nil || got.HandedBy != "Импортёр" || got.ClientBillID != bill || got.ClientAccepted || got.ClientTo != "Клиент" {
		t.Errorf("едет клиенту: %+v", got)
	}
	must(f.repo.AcceptMarkingClientShipment(f.ctx, bill, client, 1, nil, ""))
	if got := trail(code); !got.ClientAccepted || got.ClientAt == nil {
		t.Errorf("у клиента: %+v", got)
	}

	direct, err := f.repo.CreateMarkingDirectShipment(f.ctx, client, importer, "", []MarkingShipmentItem{item(o.ID, 5, 1)})
	must(err)
	if got := trail(o.codes[5][1]); got.BillID != direct || !got.Direct || got.SentBy != "Клиент" || got.ImporterBillID == 0 || !got.ImporterAccepted || got.ImporterTo != "Импортёр" {
		t.Errorf("без логистики: %+v", got)
	}

	for _, missing := range []string{code + "x", code[:len(code)-1], "%", "' OR 1=1 --"} {
		if _, err := f.repo.MarkingCodeTrail(f.ctx, missing); !errors.Is(err, ErrNotFound) {
			t.Errorf("%q: %v", missing, err)
		}
	}
}

// Списанный код: последнее из списаний, строка — из записи, у удалённого заказа — из снимка, без записи — нынешняя; тот же код,
// выданный снова, — живой.
func TestWarehouseWrittenCodeTrail(t *testing.T) {
	f := newShipmentsFixture(t)
	client, importer := f.user("client", "Клиент", RoleClient).ID, f.user("importer", "Импортёр", RoleImporter).ID
	o := f.order(importer, true, map[int]int{5: 1, 6: 1})
	f.setClient(o.ID, client)
	f.put(`UPDATE marking_files SET table_rows = '[{"sourceRow":5,"stageNote":"сейчас"},{"sourceRow":6,"stageNote":"шестая"}]' WHERE id = ?`, o.ID)
	trail := func(code string) MarkingCodeTrail {
		t.Helper()
		got, err := f.repo.MarkingCodeTrail(f.ctx, code)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	five, six := o.codes[5][0], o.codes[6][0]
	f.writeRow(o.ID, 5, 7, `{"sourceRow":5,"stageNote":"до"}`, MarkingWriteoffEdit, importer, 10)
	if got := trail(five); !got.Written || got.FileID != o.ID || got.FileName != "заказ.xlsx" || got.ClientName != "Клиент" || got.ImporterName != "Импортёр" || got.SourceRow != 5 || got.RowNo != 7 ||
		!strings.Contains(string(got.Row), "до") || !got.WrittenAt.Equal(recordsDay(10)) || got.WrittenBy != "Импортёр" || got.Reason != MarkingWriteoffEdit || got.DeletedID != 0 {
		t.Errorf("по записи: %+v %s", got, got.Row)
	}
	f.writeRow(o.ID, 6, 0, "", "", 0, 11)
	if got := trail(six); !got.Written || got.Reason != MarkingWriteoffUnknown || got.WrittenBy != "" || got.ImporterName != "Импортёр" || got.RowNo != 2 || !strings.Contains(string(got.Row), "шестая") {
		t.Errorf("без записи: %+v %s", got, got.Row)
	}

	f.put("INSERT INTO marking_codes (file_id, source_row, code) VALUES (?, 6, ?)", o.ID, five)
	if got := trail(five); got.Written || got.SourceRow != 6 {
		t.Errorf("выдан снова: %+v", got)
	}
	if err := f.repo.DeleteMarkingFile(f.ctx, o.ID, 0, importer); err != nil {
		t.Fatal(err)
	}
	if got := trail(five); !got.Written || got.Reason != MarkingWriteoffDeleted || got.DeletedID == 0 || got.SourceRow != 6 || got.RowNo != 2 || !strings.Contains(string(got.Row), "шестая") ||
		got.FileName != "заказ.xlsx" || got.ClientName != "Клиент" || got.ImporterName != "Импортёр" || got.WrittenBy != "Импортёр" {
		t.Errorf("удалённый заказ: %+v %s", got, got.Row)
	}
}
