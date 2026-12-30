package repository

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

// exec — запрос теста; ошибка — сбой.
func (f *shipmentsFixture) exec(sql string, args ...any) {
	f.t.Helper()
	if err := f.repo.db.Exec(sql, args...).Error; err != nil {
		f.t.Fatal(err)
	}
}

// warehouseStages — заказ клиента, коды которого стоят на всех шагах: 5 — нанесены (4), 6 — у клиента (3), 7 — отправлены (2),
// 8 — у логистики (3), 9 — ждут импортёра (2), 10 — у импортёра (5, введено 2), 11 — едут клиенту (3), 12 — у клиента (2).
func (f *shipmentsFixture) warehouseStages(client, cargo, importer int64) shipOrder {
	f.t.Helper()
	o := f.order(client, true, map[int]int{5: 4, 6: 3, 7: 2, 8: 3, 9: 2, 10: 5, 11: 3, 12: 2})
	f.setClient(o.ID, client)
	f.setApplied(o.ID, true)
	if err := f.repo.AssignMarkingFile(f.ctx, o.ID, importer); err != nil {
		f.t.Fatal(err)
	}
	for _, one := range []MarkingShipmentItem{item(o.ID, 8, 3), item(o.ID, 9, 2), item(o.ID, 10, 5), item(o.ID, 11, 3), item(o.ID, 12, 2)} {
		if err := f.repo.AcceptMarkingShipment(f.ctx, f.ship(client, cargo, one), cargo); err != nil {
			f.t.Fatal(err)
		}
	}
	f.shipImporter(cargo, importer, item(o.ID, 9, 2))
	accepted := []MarkingShipmentItem{item(o.ID, 10, 5), item(o.ID, 11, 3), item(o.ID, 12, 2)}
	if err := f.repo.AcceptMarkingImporterShipment(f.ctx, f.shipImporter(cargo, importer, accepted...), importer, 0, nil, ""); err != nil {
		f.t.Fatal(err)
	}
	f.operate(importer, MarkingOperationCirculate, item(o.ID, 10, 2), item(o.ID, 11, 3), item(o.ID, 12, 2))
	f.handOver(importer, item(o.ID, 11, 3))
	if err := f.repo.AcceptMarkingClientShipment(f.ctx, f.handOver(importer, item(o.ID, 12, 2)), client, 0, nil, ""); err != nil {
		f.t.Fatal(err)
	}
	f.ship(client, cargo, item(o.ID, 7, 2)) // последней: пока строка ждёт логиста, заказ импортёру не отправить
	return o
}

// direct — заказ поставщика supplier для client: единственный код ушёл импортёру без логистики.
func (f *shipmentsFixture) direct(supplier, client, importer int64) shipOrder {
	f.t.Helper()
	o := f.order(supplier, true, map[int]int{5: 1})
	f.setClient(o.ID, client)
	if _, err := f.repo.CreateMarkingDirectShipment(f.ctx, supplier, importer, "", []MarkingShipmentItem{item(o.ID, 5, 1)}); err != nil {
		f.t.Fatal(err)
	}
	return o
}

// Каждый код — ровно в одном месте; накладные и строки — разные. Чужие коды базы — вычитаются.
func TestWarehousePlaces(t *testing.T) {
	f := newShipmentsFixture(t)
	read := func() map[string]MarkingPlace {
		t.Helper()
		places, err := f.repo.MarkingPlaces(f.ctx)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]MarkingPlace{}
		for _, p := range places {
			out[p.Place] = p
		}
		return out
	}
	before := read()
	client, supplier := f.user("client", "", RoleClient).ID, f.user("supplier", "", RoleSupplier).ID
	cargo, importer := f.user("cargo", "", RoleCargo).ID, f.user("importer", "", RoleImporter).ID
	f.warehouseStages(client, cargo, importer)
	f.direct(supplier, client, importer)
	after := read()
	for place, want := range map[string]MarkingPlace{
		"clients":   {Codes: 7, Rows: 2, Applied: 4},
		"cargo":     {Codes: 7, Rows: 3, Bills: 3},
		"importers": {Codes: 6, Rows: 2, Waiting: 4},
		"transit":   {Codes: 3, Rows: 1, Bills: 1},
		"client":    {Codes: 2, Rows: 1},
	} {
		a, b := after[place], before[place]
		got := MarkingPlace{Codes: a.Codes - b.Codes, Rows: a.Rows - b.Rows, Applied: a.Applied - b.Applied}
		if want.Bills > 0 {
			got.Bills = a.Bills - b.Bills
		}
		if place == "importers" {
			got.Waiting = a.Waiting - b.Waiting
		}
		if got != want {
			t.Errorf("%s: %+v, ждали %+v", place, got, want)
		}
	}
}

// Итоги марта 2031 (по времени Казахстана): живые коды — по шагам, списанные — в «выдано» и «списано»: по записи о списании —
// за прежним клиентом, без записи — за нынешним клиентом заказа, а заказа нет — за 0. Коды до начала месяца — в феврале.
func TestWarehouseTotals(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, other, supplier := f.user("client", "Клиент", RoleClient).ID, f.user("other", "", RoleClient).ID, f.user("supplier", "", RoleSupplier).ID
	cargo, importer := f.user("cargo", "", RoleCargo).ID, f.user("importer", "Импортёр", RoleImporter).ID
	from := time.Date(2031, 3, 1, 0, 0, 0, 0, time.FixedZone("UTC+5", 5*60*60))
	to := from.AddDate(0, 1, 0)

	a, b := f.warehouseStages(client, cargo, importer), f.direct(supplier, other, importer)
	d := f.order(client, true, map[int]int{5: 2, 6: 1})
	f.setClient(d.ID, client)
	if err := repo.AssignMarkingFile(ctx, d.ID, importer); err != nil {
		t.Fatal(err)
	}
	f.exec("UPDATE marking_codes SET issued_at = ? WHERE file_id IN ?", from, []int64{a.ID, b.ID, d.ID})
	f.exec("UPDATE marking_codes SET issued_at = ? WHERE code IN ?", from.Add(-time.Second), []string{a.codes[6][0], d.codes[5][0]})
	if err := repo.DeleteMarkingCodes(ctx, d.ID, []int{6}); err != nil {
		t.Fatal(err)
	}
	five := 5
	if err := repo.RecordMarkingWriteoffs(ctx, []MarkingWriteoff{{FileID: d.ID, SourceRow: &five, Reason: MarkingWriteoffEdit}}); err != nil {
		t.Fatal(err)
	}
	f.setClient(d.ID, other)
	f.exec("INSERT INTO marking_written_codes (file_id, source_row, code, issued_at) VALUES (-1, 5, 'gone', ?)", from)
	f.exec("UPDATE marking_written_codes SET written_at = ? WHERE file_id IN ?", to.Add(-time.Second), []int64{d.ID, -1})

	check := func(name string, byImporter bool, from, to time.Time, want ...MarkingTotal) {
		t.Helper()
		got, err := repo.MarkingTotals(ctx, byImporter, from, to)
		if err != nil {
			t.Fatal(err)
		}
		for _, total := range got {
			if steps := []int{total.Applied, total.Sent, total.Cargo, total.Importer, total.Circulated, total.Client}; !slices.IsSortedFunc(steps, func(a, b int) int { return b - a }) {
				t.Errorf("%s: воронка возрастает: %+v", name, total)
			}
		}
		slices.SortFunc(got, func(a, b MarkingTotal) int { return int(a.ID - b.ID) })
		slices.SortFunc(want, func(a, b MarkingTotal) int { return int(a.ID - b.ID) })
		if !slices.Equal(got, want) {
			t.Errorf("%s:\n%+v, ждали\n%+v", name, got, want)
		}
	}
	mine := MarkingTotal{ID: client, Issued: 24, Applied: 21, Sent: 17, Cargo: 15, Importer: 10, Circulated: 7, Client: 2, Written: 2}
	check("клиенты", false, from, to, mine,
		MarkingTotal{ID: other, Issued: 2, Applied: 1, Sent: 1, Cargo: 1, Importer: 1, Written: 1, Ours: 1},
		MarkingTotal{Issued: 1, Written: 1, Ours: 1})
	check("импортёры", true, from, to,
		MarkingTotal{ID: importer, Issued: 25, Applied: 21, Sent: 17, Cargo: 15, Importer: 10, Circulated: 7, Client: 2, Written: 3, Ours: 1},
		MarkingTotal{Issued: 2, Applied: 1, Sent: 1, Cargo: 1, Importer: 1, Written: 1, Ours: 1})
	check("февраль", false, from.AddDate(0, -1, 0), from, MarkingTotal{ID: client, Issued: 2})
	check("апрель", false, to, to.AddDate(0, 1, 0))

	people, err := repo.MarkingPeople(ctx, []int64{0, importer})
	if err != nil || len(people) != 1 || people[0] != (MarkingPerson{ID: importer, Name: "Импортёр", Role: RoleImporter}) {
		t.Errorf("люди: %+v, %v", people, err)
	}
	if people, err := repo.MarkingPeople(ctx, nil); err != nil || people == nil || len(people) != 0 {
		t.Errorf("никого: %+v, %v", people, err)
	}
}

// Заказы, ждущие решения, и отправленные в месяце: из таблицы — только нужные складу поля, порядок строк прежний.
func TestWarehouseOrders(t *testing.T) {
	f := newShipmentsFixture(t)
	client, importer := f.user("client", "Клиент", RoleClient).ID, f.user("importer", "Импортёр", RoleImporter).ID
	from := time.Date(2031, 3, 1, 0, 0, 0, 0, time.UTC)
	to := from.AddDate(0, 1, 0)
	order := func(set string, args ...any) int64 {
		t.Helper()
		id := f.order(client, false, nil).ID
		f.setClient(id, client)
		f.exec("UPDATE marking_files SET row_count = 2, "+set+" WHERE id = ?", append(args, id)...)
		return id
	}
	waiting := order(`sent_count = 2, sent_at = ?, received_count = 1, assignee_id = ?, table_rows = '[{"sourceRow":9,"stage":"received","marks":3,"edit":"asked","editAt":"2031-03-02T00:00:00Z",
		"cells":{"totalPairs":{"value":"1 200","status":"ok"},"brand":{"value":"X"}}},{"sourceRow":5,"cells":{}}]'`, from, importer)
	decided := order("sent_count = 2, sent_at = ?, received_count = 1, rejected_count = 1", to.Add(-time.Second))
	asked := order("sent_count = 2, sent_at = ?, received_count = 2, edit_asked_count = 1", to)
	draft := order("sent_count = 0")
	// Решено по всем строкам, но владелец просит добавить ещё.
	more := order("sent_count = 2, sent_at = ?, received_count = 2, rows_asked = 3, rows_asked_at = ?", to, from)
	// Заказ вернули на доработку, не ответив на просьбы: ход у владельца, решения сотрудника никто не ждёт.
	back := order("sent_count = 0, received_count = 2, rows_asked = 3, rows_asked_at = ?, edit_asked_count = 1, returned_at = ?", from, from)
	// Заказ завёл импортёр: на модерацию его не отправляют, кодов он ждёт с первой записи статусов. Отозванный клиентом — не ждёт.
	own := f.order(importer, false, nil).ID
	f.exec("UPDATE marking_files SET row_count = 2, sent_count = 0, received_count = 1, sent_at = ? WHERE id = ?", from, own)
	recalled := order("sent_count = 0, sent_at = ?", from)
	// Заказ сотрудника вернули на доработку или отозвали до первого статуса — он у автора, кодов не ждёт.
	staff := func(set string, args ...any) int64 {
		t.Helper()
		id := f.order(importer, false, nil).ID
		f.exec("UPDATE marking_files SET row_count = 2, sent_count = 0, sent_at = ?, "+set+" WHERE id = ?", append(append([]any{from}, args...), id)...)
		return id
	}
	returnedOwn, recalledOwn := staff("received_count = 1, returned_at = ?", from), staff("received_count = 0")
	// Удалённый потом заказ — тоже заказан в этом месяце: его снимок.
	gone := waiting + 9_000_000_000
	f.exec(`INSERT INTO marking_deleted_files (file_id, name, client_id, client_name, importer_id, file_created_at, sent_at, table_rows)
		VALUES (?, 'удалён.xlsx', ?, 'Клиент', ?, ?, ?, '[{"sourceRow":5,"cells":{"totalPairs":{"value":"7"}}}]')`, gone, client, importer, from, from)
	t.Cleanup(func() { f.repo.db.Exec("DELETE FROM marking_deleted_files WHERE file_id = ?", gone) })

	ids := func(orders []MarkingWarehouseOrder, err error) []int64 {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		out := []int64{}
		for _, o := range orders {
			if slices.Contains([]int64{waiting, decided, asked, draft, more, back, own, recalled, returnedOwn, recalledOwn, gone}, o.ID) {
				out = append(out, o.ID)
			}
		}
		return out
	}
	open, err := f.repo.MarkingOpenOrders(f.ctx)
	if got := ids(open, err); !slices.Equal(got, []int64{waiting, asked, more, own}) {
		t.Errorf("ждут решения: %v", got)
	}
	for _, o := range open {
		if asks := o.ID == more; (o.RowsAsked == 3) != asks || (o.RowsAskedAt != nil && o.RowsAskedAt.Equal(from)) != asks {
			t.Errorf("просьба о строках, заказ %d: %d с %v", o.ID, o.RowsAsked, o.RowsAskedAt)
		}
	}
	sent, err := f.repo.MarkingSentOrders(f.ctx, from, to)
	if got := ids(sent, err); !slices.Equal(got, []int64{waiting, decided, own, recalled, returnedOwn, recalledOwn, gone}) || len(sent) != 7 || !sent[2].Sent || sent[3].Sent || sent[4].Sent || sent[5].Sent ||
		sent[6].ClientID == nil || *sent[6].ClientID != client || sent[6].ImporterID == nil || *sent[6].ImporterID != importer || !strings.Contains(string(sent[6].TableRows), `"value": "7"`) {
		t.Fatalf("отправленные в месяце: %v", got)
	}
	var rows []struct {
		SourceRow int
		Stage     string
		Marks     int
		Edit      string
		EditAt    *time.Time
		Cells     map[string]struct{ Value string }
	}
	if err := json.Unmarshal(sent[0].TableRows, &rows); err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 || rows[0].SourceRow != 9 || rows[0].Stage != "received" || rows[0].Marks != 3 || rows[0].Edit != "asked" || rows[0].EditAt == nil ||
		len(rows[0].Cells) != 1 || rows[0].Cells["totalPairs"].Value != "1 200" || rows[1].SourceRow != 5 || rows[1].Stage != "" || rows[1].EditAt != nil {
		t.Errorf("строки: %s", sent[0].TableRows)
	}
	if o := sent[0]; !o.Sent || o.ClientName != "Клиент" || o.ClientID == nil || *o.ClientID != client || o.ImporterName != "Импортёр" || o.ImporterID == nil || *o.ImporterID != importer ||
		o.SentAt == nil || !o.SentAt.Equal(from) || sent[1].ImporterID != nil || sent[1].ImporterName != "" || string(sent[1].TableRows) != "[]" {
		t.Errorf("заказы: %+v", sent)
	}
}

// Что ждёт шага с товаром: не нанесённые и не отправленные коды, накладные трёх видов, коды у отключённых логиста и импортёра.
func TestWarehouseStuck(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, other, supplier := f.user("client", "Клиент", RoleClient).ID, f.user("other", "Второй", RoleClient).ID, f.user("supplier", "Поставщик", RoleSupplier).ID
	cargo, importer := f.user("cargo", "Логист", RoleCargo).ID, f.user("importer", "Импортёр", RoleImporter).ID
	files, start := []int64{}, time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)

	a := f.warehouseStages(client, cargo, importer)
	f.exec("UPDATE marking_codes SET issued_at = ? WHERE code = ?", start, a.codes[6][1])
	f.exec("UPDATE marking_codes SET issued_at = ? WHERE code = ?", start.AddDate(-1, 0, 0), a.codes[5][0]) // нанесён — не в счёт
	s := f.order(supplier, true, map[int]int{5: 1, 6: 2})
	f.setClient(s.ID, client)
	done := f.order(client, true, map[int]int{5: 1})
	f.setApplied(done.ID, true)
	acts := f.order(importer, true, map[int]int{5: 1}) // в своём заказе импортёр наносит коды сам
	f.setClient(acts.ID, client)
	closed := f.order(client, false, map[int]int{5: 1}) // маркировки ещё не открыты: отметку не поставить
	files = append(files, a.ID, s.ID, done.ID, acts.ID, closed.ID)
	// Срок — не раньше открытия маркировок: у заказа a они открыты давно.
	f.exec("UPDATE marking_files SET marks_opened_at = ? WHERE id = ?", start.AddDate(-2, 0, 0), a.ID)

	// Накладная импортёру с заказами разных клиентов.
	var both []MarkingShipmentItem
	for _, owner := range []int64{client, other} {
		o := f.order(owner, true, map[int]int{5: 1})
		f.setClient(o.ID, owner)
		both = append(both, item(o.ID, 5, 1))
		if err := repo.AcceptMarkingShipment(ctx, f.ship(owner, cargo, item(o.ID, 5, 1)), cargo); err != nil {
			t.Fatal(err)
		}
	}
	mixed := f.shipImporter(cargo, importer, both...)

	read := func() map[string]MarkingStuck {
		t.Helper()
		stuck, err := repo.MarkingStuck(ctx)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]MarkingStuck{}
		for _, e := range stuck {
			if e.FileID != 0 && !slices.Contains(files, e.FileID) {
				continue
			}
			key := fmt.Sprintf("%s %s %d", e.Kind, e.BillKind, e.FileID+e.BillID)
			if _, twice := out[key]; twice {
				t.Errorf("дважды: %s", key)
			}
			out[key] = e
		}
		return out
	}
	bill := func(column string, row int) int64 {
		t.Helper()
		var id int64
		if err := repo.db.Raw("SELECT "+column+" FROM marking_codes WHERE file_id = ? AND source_row = ? ORDER BY id DESC LIMIT 1", a.ID, row).Scan(&id).Error; err != nil {
			t.Fatal(err)
		}
		return id
	}
	check := func(stuck map[string]MarkingStuck, key string, want MarkingStuck) {
		t.Helper()
		got, ok := stuck[key]
		if want.Since.IsZero() {
			got.Since = time.Time{}
		}
		if !ok || !got.Since.Equal(want.Since) {
			t.Errorf("%s: нет или время: %+v", key, got)
		}
		got.Since = want.Since
		if got != want {
			t.Errorf("%s:\n%+v, ждали\n%+v", key, got, want)
		}
	}
	stuck := read()
	check(stuck, fmt.Sprintf("unapplied  %d", a.ID), MarkingStuck{Kind: "unapplied", Client: "Клиент", FileID: a.ID, FileName: "заказ.xlsx", Since: start, Codes: 3, Rows: 1, Turn: "Клиент"})
	check(stuck, fmt.Sprintf("unapplied  %d", s.ID), MarkingStuck{Kind: "unapplied", Client: "Клиент", FileID: s.ID, FileName: "заказ.xlsx", Codes: 3, Rows: 2, Turn: "Поставщик"})
	check(stuck, fmt.Sprintf("unapplied  %d", acts.ID), MarkingStuck{Kind: "unapplied", Client: "Клиент", FileID: acts.ID, FileName: "заказ.xlsx", Codes: 1, Rows: 1, Turn: "Импортёр"})
	if e, ok := stuck[fmt.Sprintf("unapplied  %d", done.ID)]; ok {
		t.Errorf("нанесённые: %+v", e)
	}
	if e, ok := stuck[fmt.Sprintf("unapplied  %d", closed.ID)]; ok {
		t.Errorf("маркировки не открыты: %+v", e)
	}
	if e := stuck[fmt.Sprintf("unapplied  %d", s.ID)]; time.Since(e.Since) > time.Minute {
		t.Errorf("срок — с открытия маркировок: %+v", e)
	}
	sent, waiting, transit := bill("shipment_id", 7), bill("importer_shipment_id", 9), bill("client_shipment_id", 11)
	check(stuck, fmt.Sprintf("bill cargo %d", sent), MarkingStuck{Kind: "bill", Client: "Клиент", BillKind: "cargo", BillID: sent, Codes: 2, Rows: 1, Turn: "Логист"})
	check(stuck, fmt.Sprintf("bill importer %d", waiting), MarkingStuck{Kind: "bill", Client: "Клиент", BillKind: "importer", BillID: waiting, Codes: 2, Rows: 1, Turn: "Импортёр"})
	check(stuck, fmt.Sprintf("bill importer %d", mixed), MarkingStuck{Kind: "bill", BillKind: "importer", BillID: mixed, Codes: 2, Rows: 2, Turn: "Импортёр"})
	check(stuck, fmt.Sprintf("bill client %d", transit), MarkingStuck{Kind: "bill", Client: "Клиент", BillKind: "client", BillID: transit, Codes: 3, Rows: 1, Turn: "Клиент"})
	// Принятые накладные и действующие сотрудники — ничего.
	own := bill("importer_shipment_id", 10)
	for _, key := range []string{fmt.Sprintf("bill importer %d", own), fmt.Sprintf("bill cargo %d", bill("shipment_id", 8)), fmt.Sprintf("disabled importer %d", own),
		fmt.Sprintf("bill client %d", bill("client_shipment_id", 12))} {
		if e, ok := stuck[key]; ok {
			t.Errorf("%s: %+v", key, e)
		}
	}

	f.exec("UPDATE users SET disabled_at = ? WHERE id IN ?", start, []int64{cargo, importer})
	stuck = read()
	eight := bill("shipment_id", 8)
	check(stuck, fmt.Sprintf("disabled cargo %d", eight), MarkingStuck{Kind: "disabled", Client: "Клиент", BillKind: "cargo", BillID: eight, Since: start, Codes: 3, Rows: 1,
		Turn: "Администратор", TurnNote: "Логист отключён"})
	check(stuck, fmt.Sprintf("disabled importer %d", own), MarkingStuck{Kind: "disabled", Client: "Клиент", BillKind: "importer", BillID: own, Since: start, Codes: 5, Rows: 1,
		Turn: "Администратор", TurnNote: "Импортёр отключён"})
	// Не принятая логистом, а также уже у импортёра — не у логиста.
	for _, row := range []int{7, 10} {
		if e, ok := stuck[fmt.Sprintf("disabled cargo %d", bill("shipment_id", row))]; ok {
			t.Errorf("строка %d: %+v", row, e)
		}
	}
}

// Отправителя удалили: его накладные логистике в «Зависло» и в пути кода — по-прежнему с его именем, а не наследника.
// Отправитель — поставщик заказа другого клиента: самого владельца кодов с неотправленным и непринятым не удалить.
func TestWarehouseDeletedClientName(t *testing.T) {
	f := newShipmentsFixture(t)
	sender, heir := f.user("supplier", "Поставщик", RoleSupplier).ID, f.user("heir", "Наследник", RoleAdmin).ID
	cargo, off := f.user("cargo", "Логист", RoleCargo).ID, f.user("off", "Отключённый", RoleCargo).ID
	o := f.order(sender, true, map[int]int{5: 1, 6: 1})
	f.setClient(o.ID, f.user("client", "Клиент", RoleClient).ID)
	waiting, held := f.ship(sender, cargo, item(o.ID, 5, 1)), f.ship(sender, off, item(o.ID, 6, 1))
	if err := f.repo.AcceptMarkingShipment(f.ctx, held, off); err != nil {
		t.Fatal(err)
	}
	f.exec("UPDATE users SET disabled_at = now() WHERE id = ?", off)
	if _, err := f.repo.DeleteUser(f.ctx, sender, heir); err != nil {
		t.Fatal(err)
	}
	stuck, err := f.repo.MarkingStuck(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]string{}
	for _, e := range stuck {
		if e.BillID == waiting || e.BillID == held {
			found[e.Kind] = e.Client
		}
	}
	if found["bill"] != "Поставщик" || found["disabled"] != "Поставщик" {
		t.Errorf("зависло: %v", found)
	}
	if trail, err := f.repo.MarkingCodeTrail(f.ctx, o.codes[5][0]); err != nil || trail.BillID != waiting || trail.SentBy != "Поставщик" {
		t.Errorf("путь кода: %+v, %v", trail, err)
	}
}
