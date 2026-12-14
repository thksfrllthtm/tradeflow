package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"slices"
	"testing"
	"time"
)

// shipmentsFixture — склад и передачи на настоящей базе (TEST_DATABASE_URL, иначе тест пропускается): всё — в
// транзакции, которая откатывается в конце теста.
type shipmentsFixture struct {
	t      *testing.T
	repo   *Repository
	ctx    context.Context
	suffix string
	points int
}

func newShipmentsFixture(t *testing.T) *shipmentsFixture {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL не задан")
	}
	base, err := Open(url)
	if err != nil {
		t.Fatal(err)
	}
	tx := base.db.Begin()
	if tx.Error != nil {
		t.Fatal(tx.Error)
	}
	t.Cleanup(func() { tx.Rollback() })
	return &shipmentsFixture{t: t, repo: &Repository{db: tx}, ctx: context.Background(), suffix: time.Now().Format("20060102150405.000000000")}
}

func (f *shipmentsFixture) user(label, name, role string) User {
	f.t.Helper()
	user, err := f.repo.CreateUserWithRole(f.ctx, "ship-"+label+"-"+f.suffix+"@test.kz", "hash", name, role)
	if err != nil {
		f.t.Fatal(err)
	}
	return user
}

// shipOrder — заказ и коды его строк (номер строки → коды по порядку выдачи).
type shipOrder struct {
	MarkingFile
	codes map[int][]string
}

// order — заказ owner на листе Sheet1 (opened — открыт клиенту) и коды строк: rows — номер строки → сколько кодов;
// вставляются по возрастанию строки, внутри строки — по порядку.
func (f *shipmentsFixture) order(owner int64, opened bool, rows map[int]int) shipOrder {
	f.t.Helper()
	file := MarkingFile{Name: "заказ.xlsx", Sheets: JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: JSON("[]"), Remarks: JSON("[]"), CheckAI: JSON("{}"),
		RowCount: len(rows), SentCount: len(rows), CreatedBy: &owner}
	if err := f.repo.CreateMarkingFile(f.ctx, &file); err != nil {
		f.t.Fatal(err)
	}
	if opened {
		f.setOpened(file.ID, true)
	}
	out := shipOrder{MarkingFile: file, codes: map[int][]string{}}
	var codes []MarkingCode
	for _, row := range slices.Sorted(maps.Keys(rows)) {
		for i := range rows[row] {
			code := fmt.Sprintf("ship-%s-%d-%d-%d", f.suffix, file.ID, row, i)
			out.codes[row] = append(out.codes[row], code)
			codes = append(codes, MarkingCode{FileID: file.ID, SourceRow: row, Code: code})
		}
	}
	if len(codes) > 0 {
		if err := f.repo.db.Create(&codes).Error; err != nil {
			f.t.Fatal(err)
		}
	}
	return out
}

// setOpened — открыть заказ клиенту (marks_opened_at — сейчас) или закрыть (NULL).
func (f *shipmentsFixture) setOpened(id int64, opened bool) {
	f.t.Helper()
	var at *time.Time
	if opened {
		now := time.Now()
		at = &now
	}
	if err := f.repo.db.Model(&MarkingFile{}).Where("id = ?", id).Update("marks_opened_at", at).Error; err != nil {
		f.t.Fatal(err)
	}
}

// shipped — shipment_id кодов строки row заказа fileID по порядку выдачи (0 — на складе).
func (f *shipmentsFixture) shipped(fileID int64, row int) []int64 {
	f.t.Helper()
	ids := []int64{}
	if err := f.repo.db.Model(&MarkingCode{}).Where("file_id = ? AND source_row = ?", fileID, row).Order("id").
		Pluck("COALESCE(shipment_id, 0)", &ids).Error; err != nil {
		f.t.Fatal(err)
	}
	return ids
}

// ship — передача клиента client карго cargo; ошибка — сбой теста.
func (f *shipmentsFixture) ship(client, cargo int64, items ...MarkingShipmentItem) int64 {
	f.t.Helper()
	id, err := f.repo.CreateMarkingShipment(f.ctx, client, cargo, items)
	if err != nil {
		f.t.Fatalf("передача %+v: %v", items, err)
	}
	return id
}

func (f *shipmentsFixture) shipment(id int64) MarkingShipment {
	f.t.Helper()
	shipment, err := f.repo.MarkingShipment(f.ctx, id)
	if err != nil {
		f.t.Fatal(err)
	}
	return shipment
}

// guarded — fn в точке сохранения: ошибка базы (триггер) откатывает только её, а не всю транзакцию теста (как отдельный
// запрос без транзакции на проде).
func (f *shipmentsFixture) guarded(fn func() error) error {
	f.t.Helper()
	f.points++
	name := fmt.Sprintf("ship_test_%d", f.points)
	if err := f.repo.db.SavePoint(name).Error; err != nil {
		f.t.Fatal(err)
	}
	err := fn()
	if err != nil {
		if rollback := f.repo.db.RollbackTo(name).Error; rollback != nil {
			f.t.Fatal(rollback)
		}
	}
	return err
}

func item(file int64, row, count int) MarkingShipmentItem {
	return MarkingShipmentItem{FileID: file, FileName: "заказ.xlsx", SourceRow: row, Name: fmt.Sprintf("Строка %d", row), Count: count}
}

// Передача помечает ровно count самых ранних свободных кодов строки, те же коды второй раз не уходят; нехватки по любой
// позиции — ErrMarkingStockShort и ничего не записано (ни передачи, ни кодов других позиций); чужой и закрытый
// клиенту заказ — ErrMarkingStockShort. Передача — sent, код и состав — как отправили.
func TestCreateMarkingShipment(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, other := f.user("client", "Клиент Склад", RoleClient), f.user("other", "", RoleClient)
	cargo := f.user("cargo", "Карго Восток", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 4, 6: 2})
	count := func() int {
		t.Helper()
		shipments, err := repo.MarkingShipments(ctx, client.ID, false)
		if err != nil {
			t.Fatal(err)
		}
		return len(shipments)
	}

	items := []MarkingShipmentItem{{FileID: a.ID, FileName: "заказ.xlsx", SourceRow: 5, Name: "Сапоги", Article: "A5", Sizes: "36-2", Count: 2}}
	first := f.ship(client.ID, cargo.ID, items...)
	if got := f.shipped(a.ID, 5); !slices.Equal(got, []int64{first, first, 0, 0}) {
		t.Errorf("строка 5 после первой передачи: %v", got)
	}
	shipment := f.shipment(first)
	var snapshot []MarkingShipmentItem
	if err := json.Unmarshal(shipment.Items, &snapshot); err != nil {
		t.Fatal(err)
	}
	if shipment.Status != MarkingShipmentSent || shipment.CodeCount != 2 || shipment.ClientID != client.ID || shipment.ClientName != "Клиент Склад" ||
		shipment.CargoID != cargo.ID || shipment.CargoName != "Карго Восток" || shipment.Note != "" || shipment.DecidedAt != nil || shipment.CreatedAt.IsZero() ||
		!slices.Equal(snapshot, items) {
		t.Errorf("передача: %+v, состав %+v", shipment, snapshot)
	}

	for name, items := range map[string][]MarkingShipmentItem{
		"свободных меньше":          {item(a.ID, 5, 3)},
		"второй позиции не хватает": {item(a.ID, 6, 2), item(a.ID, 5, 3)},
		"строки нет":                {item(a.ID, 7, 1)},
		"первой позиции не хватает": {item(a.ID, 5, 3), item(a.ID, 6, 1)},
	} {
		err := f.guarded(func() error { _, err := repo.CreateMarkingShipment(ctx, client.ID, cargo.ID, items); return err })
		if !errors.Is(err, ErrMarkingStockShort) {
			t.Errorf("%s: %v", name, err)
		}
		if five, six := f.shipped(a.ID, 5), f.shipped(a.ID, 6); !slices.Equal(five, []int64{first, first, 0, 0}) || !slices.Equal(six, []int64{0, 0}) || count() != 1 {
			t.Errorf("%s: записано: %v %v, передач %d", name, five, six, count())
		}
	}

	second := f.ship(client.ID, cargo.ID, item(a.ID, 5, 2), item(a.ID, 6, 1))
	if five, six := f.shipped(a.ID, 5), f.shipped(a.ID, 6); !slices.Equal(five, []int64{first, first, second, second}) || !slices.Equal(six, []int64{second, 0}) {
		t.Errorf("вторая передача: %v %v", five, six)
	}
	if got := f.shipment(second); got.CodeCount != 3 || got.Status != MarkingShipmentSent {
		t.Errorf("вторая передача: %+v", got)
	}
	if err := f.guarded(func() error {
		_, err := repo.CreateMarkingShipment(ctx, client.ID, cargo.ID, []MarkingShipmentItem{item(a.ID, 5, 1)})
		return err
	}); !errors.Is(err, ErrMarkingStockShort) {
		t.Errorf("строка 5 разобрана: %v", err)
	}

	// Чужой заказ и заказ, не открытый клиенту.
	b := f.order(other.ID, true, map[int]int{5: 2})
	closed := f.order(client.ID, false, map[int]int{5: 2})
	for name, file := range map[string]int64{"чужой": b.ID, "не открыт": closed.ID} {
		if err := f.guarded(func() error {
			_, err := repo.CreateMarkingShipment(ctx, client.ID, cargo.ID, []MarkingShipmentItem{item(file, 5, 1)})
			return err
		}); !errors.Is(err, ErrMarkingStockShort) {
			t.Errorf("%s: %v", name, err)
		}
		if got := f.shipped(file, 5); !slices.Equal(got, []int64{0, 0}) || count() != 2 {
			t.Errorf("%s: записано %v", name, got)
		}
	}
	// Владелец чужого заказа — может.
	if own := f.ship(other.ID, cargo.ID, item(b.ID, 5, 2)); !slices.Equal(f.shipped(b.ID, 5), []int64{own, own}) {
		t.Errorf("владелец: %v", f.shipped(b.ID, 5))
	}
}

// Склад: по строке на строку заказов клиента с кодами — на складе, отправлены, у карго; чужие заказы — нет; закрытый
// заказ — только строки с кодами в передачах и на складе 0, без передач — не виден; отклонение возвращает коды на склад.
func TestMarkingStock(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, other := f.user("client", "", RoleClient), f.user("other", "", RoleClient)
	cargo := f.user("cargo", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 3, 6: 2})
	f.order(client.ID, false, map[int]int{5: 2}) // закрыт, без передач
	c := f.order(client.ID, true, map[int]int{5: 2})
	d := f.order(other.ID, true, map[int]int{5: 2})
	sent := f.ship(client.ID, cargo.ID, item(a.ID, 5, 2))
	accepted := f.ship(client.ID, cargo.ID, item(a.ID, 6, 1), item(c.ID, 5, 1))
	if err := repo.AcceptMarkingShipment(ctx, accepted, cargo.ID); err != nil {
		t.Fatal(err)
	}
	f.setOpened(c.ID, false)

	type counts struct {
		file                   int64
		row, stock, sent, have int
	}
	stock := func(user int64) []counts {
		t.Helper()
		rows, err := repo.MarkingStock(ctx, user)
		if err != nil {
			t.Fatal(err)
		}
		out := []counts{}
		for _, row := range rows {
			if row.FileName != "заказ.xlsx" || row.FileCreatedAt.IsZero() || row.Name != "" {
				t.Errorf("строка склада: %+v", row)
			}
			out = append(out, counts{row.FileID, row.SourceRow, row.Stock, row.Sent, row.Accepted})
		}
		return out
	}
	// Новые заказы сверху: c, затем a по строкам.
	if got := stock(client.ID); !slices.Equal(got, []counts{{c.ID, 5, 0, 0, 1}, {a.ID, 5, 1, 2, 0}, {a.ID, 6, 1, 0, 1}}) {
		t.Errorf("склад: %+v", got)
	}
	if got := stock(other.ID); !slices.Equal(got, []counts{{d.ID, 5, 2, 0, 0}}) {
		t.Errorf("склад другого клиента: %+v", got)
	}
	if err := repo.RejectMarkingShipment(ctx, sent, cargo.ID, "брак"); err != nil {
		t.Fatal(err)
	}
	if got := stock(client.ID); !slices.Equal(got, []counts{{c.ID, 5, 0, 0, 1}, {a.ID, 5, 3, 0, 0}, {a.ID, 6, 1, 0, 1}}) {
		t.Errorf("склад после отклонения: %+v", got)
	}
	if got := stock(cargo.ID); len(got) != 0 {
		t.Errorf("склад карго: %+v", got)
	}
}

// Принять и отклонить: чужая или несуществующая — ErrNotFound, не тронута; уже решённая — ErrMarkingShipmentDecided,
// не тронута (коды принятой у карго); отклонение возвращает коды на склад. Коды передачи — по заказу, строке и выдаче;
// списки — клиенту свои, карго адресованные, новые сверху.
func TestDecideMarkingShipment(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client := f.user("client", "", RoleClient)
	cargo, cargo2 := f.user("cargo", "Карго", RoleCargo), f.user("cargo2", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 3, 6: 2})
	s1 := f.ship(client.ID, cargo.ID, item(a.ID, 6, 2), item(a.ID, 5, 1))
	s2 := f.ship(client.ID, cargo.ID, item(a.ID, 5, 2))

	for name, err := range map[string]error{
		"принять чужую":            f.guarded(func() error { return repo.AcceptMarkingShipment(ctx, s1, cargo2.ID) }),
		"отклонить чужую":          f.guarded(func() error { return repo.RejectMarkingShipment(ctx, s1, cargo2.ID, "не моё") }),
		"принять несуществующую":   f.guarded(func() error { return repo.AcceptMarkingShipment(ctx, -1, cargo.ID) }),
		"отклонить несуществующую": f.guarded(func() error { return repo.RejectMarkingShipment(ctx, -1, cargo.ID, "нет") }),
	} {
		if !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if got := f.shipment(s1); got.Status != MarkingShipmentSent || got.DecidedAt != nil || !slices.Equal(f.shipped(a.ID, 6), []int64{s1, s1}) {
		t.Errorf("чужой карго изменил передачу: %+v", got)
	}

	if err := repo.AcceptMarkingShipment(ctx, s1, cargo.ID); err != nil {
		t.Fatal(err)
	}
	if got := f.shipment(s1); got.Status != MarkingShipmentAccepted || got.DecidedAt == nil || got.Note != "" {
		t.Errorf("принята: %+v", got)
	}
	decided := f.shipment(s1)
	for name, err := range map[string]error{
		"принять принятую":   f.guarded(func() error { return repo.AcceptMarkingShipment(ctx, s1, cargo.ID) }),
		"отклонить принятую": f.guarded(func() error { return repo.RejectMarkingShipment(ctx, s1, cargo.ID, "передумал") }),
	} {
		if !errors.Is(err, ErrMarkingShipmentDecided) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if got := f.shipment(s1); got.Status != MarkingShipmentAccepted || got.Note != "" || !got.DecidedAt.Equal(*decided.DecidedAt) ||
		!slices.Equal(f.shipped(a.ID, 6), []int64{s1, s1}) || !slices.Equal(f.shipped(a.ID, 5), []int64{s1, s2, s2}) {
		t.Errorf("принятая после повторного решения: %+v", got)
	}

	if err := repo.RejectMarkingShipment(ctx, s2, cargo.ID, "брак"); err != nil {
		t.Fatal(err)
	}
	if got := f.shipment(s2); got.Status != MarkingShipmentRejected || got.Note != "брак" || got.DecidedAt == nil || got.CodeCount != 2 {
		t.Errorf("отклонена: %+v", got)
	}
	if got := f.shipped(a.ID, 5); !slices.Equal(got, []int64{s1, 0, 0}) {
		t.Errorf("коды отклонённой не вернулись: %v", got)
	}
	for name, err := range map[string]error{
		"принять отклонённую":   f.guarded(func() error { return repo.AcceptMarkingShipment(ctx, s2, cargo.ID) }),
		"отклонить отклонённую": f.guarded(func() error { return repo.RejectMarkingShipment(ctx, s2, cargo.ID, "ещё") }),
	} {
		if !errors.Is(err, ErrMarkingShipmentDecided) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if got := f.shipment(s2); got.Note != "брак" {
		t.Errorf("причина изменена: %q", got.Note)
	}

	codes, err := repo.MarkingShipmentCodes(ctx, s1)
	var got []string
	for _, code := range codes {
		got = append(got, code.Code)
		if code.FileID != a.ID {
			t.Errorf("код другого заказа: %+v", code)
		}
	}
	if err != nil || !slices.Equal(got, []string{a.codes[5][0], a.codes[6][0], a.codes[6][1]}) {
		t.Errorf("коды принятой: %v, %v", got, err)
	}
	if codes, err := repo.MarkingShipmentCodes(ctx, s2); err != nil || codes == nil || len(codes) != 0 {
		t.Errorf("коды отклонённой: %v, %v", codes, err)
	}

	ids := func(user int64, isCargo bool) []int64 {
		t.Helper()
		shipments, err := repo.MarkingShipments(ctx, user, isCargo)
		if err != nil {
			t.Fatal(err)
		}
		out := []int64{}
		for _, shipment := range shipments {
			out = append(out, shipment.ID)
		}
		return out
	}
	for name, tc := range map[string]struct {
		got, want []int64
	}{
		"клиент":           {ids(client.ID, false), []int64{s2, s1}},
		"карго":            {ids(cargo.ID, true), []int64{s2, s1}},
		"другой карго":     {ids(cargo2.ID, true), []int64{}},
		"карго как клиент": {ids(cargo.ID, false), []int64{}},
		"клиент как карго": {ids(client.ID, true), []int64{}},
	} {
		if !slices.Equal(tc.got, tc.want) {
			t.Errorf("список, %s: %v, ждали %v", name, tc.got, tc.want)
		}
	}

	for name, tc := range map[string]struct {
		rows []int
		want bool
	}{"строка 5": {[]int{5}, true}, "строка 6": {[]int{6}, true}, "строка 7": {[]int{7}, false}, "нет строк": {nil, false}, "5 и 7": {[]int{7, 5}, true}} {
		if got, err := repo.MarkingRowsShipped(ctx, a.ID, tc.rows); err != nil || got != tc.want {
			t.Errorf("MarkingRowsShipped, %s: %v, %v", name, got, err)
		}
	}
	if got, err := repo.MarkingRowsShipped(ctx, -1, []int{5}); err != nil || got {
		t.Errorf("MarkingRowsShipped, нет заказа: %v, %v", got, err)
	}
}

// Код в передаче не удаляется: удаление кодов строки, заказа (каскад), смена листа и снятие статуса строки —
// ErrMarkingCodesShipped, ничего не записано (ни коды, ни заказ, ни updated_at); после отклонения передачи — проходят.
func TestMarkingCodesShippedTrigger(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	for _, tc := range []struct {
		name string
		act  func(id int64) error
	}{
		{"удаление кодов строк", func(id int64) error { return repo.DeleteMarkingCodes(ctx, id, []int{6, 5}) }},
		{"удаление заказа", func(id int64) error { return repo.DeleteMarkingFile(ctx, id) }},
		{"смена листа", func(id int64) error {
			return repo.ReplaceMarkingSheet(ctx, &MarkingFile{ID: id, Sheets: JSON(`["Sheet1","Второй"]`), Sheet: "Второй", TableRows: JSON("[]")})
		}},
		{"снятие статуса строк", func(id int64) error {
			file, err := repo.MarkingFile(ctx, id)
			if err != nil {
				return err
			}
			return repo.SaveMarkingStages(ctx, &file, file.UpdatedAt, []int{6, 5}, nil)
		}},
	} {
		o := f.order(client.ID, true, map[int]int{5: 2, 6: 1})
		shipment := f.ship(client.ID, cargo.ID, item(o.ID, 5, 1))
		before, err := repo.MarkingFile(ctx, o.ID)
		if err != nil {
			t.Fatal(err)
		}
		if err := f.guarded(func() error { return tc.act(o.ID) }); !errors.Is(err, ErrMarkingCodesShipped) {
			t.Errorf("%s: %v", tc.name, err)
		}
		after, err := repo.MarkingFile(ctx, o.ID)
		if err != nil {
			t.Fatalf("%s: заказ удалён: %v", tc.name, err)
		}
		five, _ := repo.MarkingCodes(ctx, o.ID, 5)
		six, _ := repo.MarkingCodes(ctx, o.ID, 6)
		if after.Sheet != "Sheet1" || after.MarksOpenedAt == nil || !after.UpdatedAt.Equal(before.UpdatedAt) || !slices.Equal(five, o.codes[5]) || !slices.Equal(six, o.codes[6]) {
			t.Errorf("%s: записано: лист %q, открыт %v, updated_at %v → %v, коды %v %v", tc.name, after.Sheet, after.MarksOpenedAt, before.UpdatedAt, after.UpdatedAt, five, six)
		}
		if err := repo.RejectMarkingShipment(ctx, shipment, cargo.ID, "брак"); err != nil {
			t.Fatal(err)
		}
		if err := f.guarded(func() error { return tc.act(o.ID) }); err != nil {
			t.Errorf("%s после отклонения: %v", tc.name, err)
		}
		if five, _ := repo.MarkingCodes(ctx, o.ID, 5); len(five) != 0 {
			t.Errorf("%s после отклонения: коды остались %v", tc.name, five)
		}
	}
}

// Удаление карго: его передачи, ждущие приёмки, отклонены с причиной «Карго удалён», коды вернулись на склад; принятые
// и отклонённые — у наследника с прежним статусом и кодами. Удаление клиента: его передачи — у наследника.
func TestDeleteUserMarkingShipments(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	heir := f.user("heir", "", RoleAdmin)
	client := f.user("client", "", RoleClient)
	cargo, cargo2 := f.user("cargo", "", RoleCargo), f.user("cargo2", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 4, 6: 1})
	accepted := f.ship(client.ID, cargo.ID, item(a.ID, 5, 1))
	if err := repo.AcceptMarkingShipment(ctx, accepted, cargo.ID); err != nil {
		t.Fatal(err)
	}
	waiting := f.ship(client.ID, cargo.ID, item(a.ID, 5, 2))
	rejected := f.ship(client.ID, cargo.ID, item(a.ID, 6, 1))
	if err := repo.RejectMarkingShipment(ctx, rejected, cargo.ID, "брак"); err != nil {
		t.Fatal(err)
	}
	elsewhere := f.ship(client.ID, cargo2.ID, item(a.ID, 5, 1))

	if _, err := repo.DeleteUser(ctx, cargo.ID, heir.ID); err != nil {
		t.Fatalf("удаление карго: %v", err)
	}
	if _, err := repo.UserByID(ctx, cargo.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("карго не удалён: %v", err)
	}
	if got := f.shipment(waiting); got.Status != MarkingShipmentRejected || got.Note != "Карго удалён" || got.DecidedAt == nil || got.CargoID != heir.ID {
		t.Errorf("ждущая приёмки: %+v", got)
	}
	if got := f.shipped(a.ID, 5); !slices.Equal(got, []int64{accepted, 0, 0, elsewhere}) {
		t.Errorf("коды строки 5: %v", got)
	}
	if got := f.shipment(accepted); got.Status != MarkingShipmentAccepted || got.CargoID != heir.ID || got.Note != "" {
		t.Errorf("принятая: %+v", got)
	}
	if codes, err := repo.MarkingShipmentCodes(ctx, accepted); err != nil || len(codes) != 1 || codes[0].Code != a.codes[5][0] {
		t.Errorf("коды принятой: %v, %v", codes, err)
	}
	if got := f.shipment(rejected); got.Status != MarkingShipmentRejected || got.Note != "брак" || got.CargoID != heir.ID {
		t.Errorf("отклонённая: %+v", got)
	}
	if got := f.shipment(elsewhere); got.Status != MarkingShipmentSent || got.CargoID != cargo2.ID {
		t.Errorf("передача другому карго: %+v", got)
	}
	rows, err := repo.MarkingStock(ctx, client.ID)
	if err != nil || len(rows) != 2 || rows[0].SourceRow != 5 || rows[0].Stock != 2 || rows[0].Sent != 1 || rows[0].Accepted != 1 {
		t.Errorf("склад: %+v, %v", rows, err)
	}

	if _, err := repo.DeleteUser(ctx, client.ID, heir.ID); err != nil {
		t.Fatalf("удаление клиента: %v", err)
	}
	for _, id := range []int64{accepted, waiting, rejected, elsewhere} {
		if got := f.shipment(id); got.ClientID != heir.ID {
			t.Errorf("передача %d клиента: %+v", id, got)
		}
	}
	if got := f.shipment(elsewhere); got.Status != MarkingShipmentSent {
		t.Errorf("ждущая приёмки другим карго после удаления клиента: %+v", got)
	}
}

// Блокировка карго и смена его роли отклоняют его передачи, ждущие приёмки («Карго отключён», «Сотрудник больше не
// карго»), коды возвращаются на склад; принятые не трогаются. Смена имени, разблокировка, изменения клиента и
// передачи другому карго — не трогают.
func TestUpdateUserMarkingShipments(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client := f.user("client", "", RoleClient)
	cargo, cargo2, other := f.user("cargo", "", RoleCargo), f.user("cargo2", "", RoleCargo), f.user("cargo3", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 4, 6: 2})
	accepted := f.ship(client.ID, cargo.ID, item(a.ID, 5, 1))
	if err := repo.AcceptMarkingShipment(ctx, accepted, cargo.ID); err != nil {
		t.Fatal(err)
	}
	waiting := f.ship(client.ID, cargo.ID, item(a.ID, 5, 2))
	waiting2 := f.ship(client.ID, cargo2.ID, item(a.ID, 6, 1))
	elsewhere := f.ship(client.ID, other.ID, item(a.ID, 5, 1))
	update := func(id int64, changes map[string]any) {
		t.Helper()
		if _, err := repo.UpdateUser(ctx, id, changes); err != nil {
			t.Fatalf("изменение %d %v: %v", id, changes, err)
		}
	}
	status := func(id int64, want, note string) {
		t.Helper()
		if got := f.shipment(id); got.Status != want || got.Note != note || (want == MarkingShipmentSent) != (got.DecidedAt == nil) {
			t.Errorf("передача %d: %+v, ждали %s %q", id, got, want, note)
		}
	}

	update(cargo.ID, map[string]any{"name": "Карго Восток"})
	update(client.ID, map[string]any{"disabled_at": time.Now()})
	update(client.ID, map[string]any{"role": RoleImporter, "disabled_at": nil})
	status(waiting, MarkingShipmentSent, "")
	status(waiting2, MarkingShipmentSent, "")

	update(cargo.ID, map[string]any{"disabled_at": time.Now()})
	status(waiting, MarkingShipmentRejected, "Карго отключён")
	status(accepted, MarkingShipmentAccepted, "")
	status(waiting2, MarkingShipmentSent, "")
	status(elsewhere, MarkingShipmentSent, "")
	if got := f.shipped(a.ID, 5); !slices.Equal(got, []int64{accepted, 0, 0, elsewhere}) {
		t.Errorf("коды строки 5 после блокировки: %v", got)
	}

	// Разблокировка и смена имени заблокированного не трогают передачу, ждущую приёмки.
	again := f.ship(client.ID, cargo.ID, item(a.ID, 5, 1))
	update(cargo.ID, map[string]any{"name": "Карго Запад"})
	update(cargo.ID, map[string]any{"disabled_at": nil})
	status(again, MarkingShipmentSent, "")

	update(cargo2.ID, map[string]any{"role": RoleClient})
	status(waiting2, MarkingShipmentRejected, "Сотрудник больше не карго")
	status(again, MarkingShipmentSent, "")
	status(elsewhere, MarkingShipmentSent, "")
	if got := f.shipped(a.ID, 6); !slices.Equal(got, []int64{0, 0}) {
		t.Errorf("коды строки 6 после смены роли: %v", got)
	}

	if _, err := repo.UpdateUser(ctx, -1, map[string]any{"name": "Нет"}); !errors.Is(err, ErrNotFound) {
		t.Errorf("нет сотрудника: %v", err)
	}
}

// Список карго — только роль cargo и только не заблокированные; имя, а без имени — email.
func TestMarkingCargos(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	named := f.user("named", "Карго "+f.suffix, RoleCargo)
	nameless := f.user("nameless", "", RoleCargo)
	disabled := f.user("disabled", "Заблокирован "+f.suffix, RoleCargo)
	if _, err := repo.UpdateUser(ctx, disabled.ID, map[string]any{"disabled_at": time.Now()}); err != nil {
		t.Fatal(err)
	}
	client := f.user("client", "Клиент "+f.suffix, RoleClient)
	admin := f.user("admin", "Админ "+f.suffix, RoleAdmin)
	cargos, err := repo.MarkingCargos(ctx)
	if err != nil {
		t.Fatal(err)
	}
	got := map[int64]string{}
	for _, cargo := range cargos {
		got[cargo.ID] = cargo.Name
	}
	if got[named.ID] != "Карго "+f.suffix || got[nameless.ID] != nameless.Email {
		t.Errorf("действующие карго: %v", got)
	}
	for name, id := range map[string]int64{"заблокированный": disabled.ID, "клиент": client.ID, "администратор": admin.ID} {
		if _, ok := got[id]; ok {
			t.Errorf("%s в списке карго", name)
		}
	}
}
