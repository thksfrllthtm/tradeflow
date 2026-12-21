package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"slices"
	"strings"
	"sync"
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
	users  []int64
}

// newCommittedShipmentsFixture — как newShipmentsFixture, но без общей транзакции: каждый запрос — отдельно, как на
// проде (одновременные запросы из горутин видят записи друг друга и ждут блокировок). Созданное — сотрудники, их
// заказы с кодами и передачи — удаляется в конце теста. guarded не годится: точек сохранения вне транзакции нет.
func newCommittedShipmentsFixture(t *testing.T) *shipmentsFixture {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL не задан")
	}
	base, err := Open(url)
	if err != nil {
		t.Fatal(err)
	}
	f := &shipmentsFixture{t: t, repo: base, ctx: context.Background(), suffix: "c" + time.Now().Format("20060102150405.000000000")}
	t.Cleanup(func() {
		if len(f.users) > 0 {
			db := base.db
			for _, sql := range []string{
				// Коды в передачах триггер не даст удалить: сначала — на склад.
				`UPDATE marking_codes SET shipment_id = NULL WHERE shipment_id IN (SELECT id FROM marking_shipments WHERE client_id IN @ids OR cargo_id IN @ids)`,
				`DELETE FROM marking_shipments WHERE client_id IN @ids OR cargo_id IN @ids`,
				`DELETE FROM marking_files WHERE created_by IN @ids`,
				`DELETE FROM users WHERE id IN @ids`,
			} {
				if err := db.Exec(sql, map[string]any{"ids": f.users}).Error; err != nil {
					t.Errorf("уборка: %v", err)
				}
			}
		}
		if sqlDB, err := base.db.DB(); err == nil {
			sqlDB.Close()
		}
	})
	return f
}

// together — fns одновременно (общий старт), ошибки — по порядку fns. Не закончились за 20 с — взаимная блокировка,
// сбой теста (найденную PostgreSQL взаимную блокировку он сам прерывает ошибкой — она тоже в ответе).
func together(t *testing.T, fns ...func() error) []error {
	t.Helper()
	errs := make([]error, len(fns))
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i, fn := range fns {
		wg.Go(func() {
			<-start
			errs[i] = fn()
		})
	}
	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()
	close(start)
	select {
	case <-done:
	case <-time.After(20 * time.Second):
		t.Fatal("запросы не закончились за 20 с: взаимная блокировка")
	}
	return errs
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
	f.users = append(f.users, user.ID)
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
	id, err := f.repo.CreateMarkingShipment(f.ctx, client, cargo, "", items)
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
// клиенту заказ — ErrMarkingStockShort. Передача — sent, код и состав — как отправили (строки — sent).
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
		!slices.Equal(snapshot, []MarkingShipmentItem{{FileID: a.ID, FileName: "заказ.xlsx", SourceRow: 5, Name: "Сапоги", Article: "A5", Sizes: "36-2", Count: 2, Status: MarkingShipmentSent}}) {
		t.Errorf("передача: %+v, состав %+v", shipment, snapshot)
	}

	for name, items := range map[string][]MarkingShipmentItem{
		"свободных меньше":          {item(a.ID, 5, 3)},
		"второй позиции не хватает": {item(a.ID, 6, 2), item(a.ID, 5, 3)},
		"строки нет":                {item(a.ID, 7, 1)},
		"первой позиции не хватает": {item(a.ID, 5, 3), item(a.ID, 6, 1)},
	} {
		err := f.guarded(func() error { _, err := repo.CreateMarkingShipment(ctx, client.ID, cargo.ID, "", items); return err })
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
		_, err := repo.CreateMarkingShipment(ctx, client.ID, cargo.ID, "", []MarkingShipmentItem{item(a.ID, 5, 1)})
		return err
	}); !errors.Is(err, ErrMarkingStockShort) {
		t.Errorf("строка 5 разобрана: %v", err)
	}

	// Чужой заказ и заказ, не открытый клиенту.
	b := f.order(other.ID, true, map[int]int{5: 2})
	closed := f.order(client.ID, false, map[int]int{5: 2})
	for name, file := range map[string]int64{"чужой": b.ID, "не открыт": closed.ID} {
		if err := f.guarded(func() error {
			_, err := repo.CreateMarkingShipment(ctx, client.ID, cargo.ID, "", []MarkingShipmentItem{item(file, 5, 1)})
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
	if got := f.shipment(s2); got.Status != MarkingShipmentRejected || got.Note != "брак" || got.DecidedAt == nil || got.CodeCount != 2 ||
		got.RejectedBySystem || got.CargoDeleted || got.CargoName != "Карго" {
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

// cargoAccepted — cargo_accepted кодов строки row заказа fileID по порядку выдачи.
func (f *shipmentsFixture) cargoAccepted(fileID int64, row int) []bool {
	f.t.Helper()
	out := []bool{}
	if err := f.repo.db.Model(&MarkingCode{}).Where("file_id = ? AND source_row = ?", fileID, row).Order("id").
		Pluck("cargo_accepted", &out).Error; err != nil {
		f.t.Fatal(err)
	}
	return out
}

// shipmentItems — снимок items передачи id.
func (f *shipmentsFixture) shipmentItems(id int64) []MarkingShipmentItem {
	f.t.Helper()
	var items []MarkingShipmentItem
	if err := json.Unmarshal(f.shipment(id).Items, &items); err != nil {
		f.t.Fatal(err)
	}
	return items
}

// Приёмка по строкам: принятая строка — коды cargo_accepted, сразу на складе карго и уходят импортёру, пока остальные
// ждут (передача sent, decided_at NULL); ждущая строка импортёру не уходит. Повтор решения строки —
// ErrMarkingShipmentRowDecided, строки нет в передаче (в том числе вместе с верной) — ErrMarkingShipmentRowMissing,
// ничего не изменено. Отклонённая строка — коды на склад клиента. Решены все — accepted с decided_at, у строк —
// status, note, decidedAt (у ранее решённой — прежнее время); дальше — ErrMarkingShipmentDecided.
func TestDecideMarkingShipmentRows(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	importer := f.user("importer", "", RoleImporter)
	a := f.order(client.ID, true, map[int]int{5: 2, 6: 2, 7: 1})
	b := f.order(client.ID, true, map[int]int{5: 1})
	s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 2), item(a.ID, 6, 2), item(a.ID, 7, 1))
	row := func(file int64, source int) []MarkingShipmentRow {
		return []MarkingShipmentRow{{FileID: file, SourceRow: source}}
	}

	if err := repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, row(a.ID, 5), true, ""); err != nil {
		t.Fatal(err)
	}
	if got := f.shipment(s); got.Status != MarkingShipmentSent || got.DecidedAt != nil || got.Note != "" {
		t.Errorf("принята строка 5: %+v", got)
	}
	first := f.shipmentItems(s)
	if first[0].Status != MarkingShipmentAccepted || first[0].DecidedAt == nil || first[1].Status != MarkingShipmentSent || first[1].DecidedAt != nil ||
		first[2].Status != MarkingShipmentSent {
		t.Errorf("строки после первой приёмки: %+v", first)
	}
	if five, six := f.cargoAccepted(a.ID, 5), f.cargoAccepted(a.ID, 6); !slices.Equal(five, []bool{true, true}) || !slices.Equal(six, []bool{false, false}) {
		t.Errorf("cargo_accepted: %v %v", five, six)
	}
	if got := f.cargoStock(cargo.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {2, 0, 0}}) {
		t.Errorf("склад карго после строки 5: %v", got)
	}
	if err := f.guarded(func() error {
		_, err := repo.CreateMarkingImporterShipment(ctx, cargo.ID, importer.ID, "", []MarkingShipmentItem{item(a.ID, 6, 1)})
		return err
	}); !errors.Is(err, ErrMarkingStockShort) {
		t.Errorf("импортёру ждущую строку 6: %v", err)
	}
	toImp := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 2))
	if got := f.toImporter(a.ID, 5); !slices.Equal(got, []int64{toImp, toImp}) {
		t.Errorf("строка 5 импортёру: %v", got)
	}

	for name, tc := range map[string]struct {
		rows   []MarkingShipmentRow
		accept bool
		want   error
	}{
		"принять принятую":         {row(a.ID, 5), true, ErrMarkingShipmentRowDecided},
		"отклонить принятую":       {row(a.ID, 5), false, ErrMarkingShipmentRowDecided},
		"нет строки в заказе":      {row(a.ID, 8), true, ErrMarkingShipmentRowMissing},
		"другой заказ":             {row(b.ID, 5), false, ErrMarkingShipmentRowMissing},
		"ждущая вместе с чужой":    {[]MarkingShipmentRow{{FileID: a.ID, SourceRow: 6}, {FileID: a.ID, SourceRow: 8}}, true, ErrMarkingShipmentRowMissing},
		"ждущая вместе с принятой": {[]MarkingShipmentRow{{FileID: a.ID, SourceRow: 6}, {FileID: a.ID, SourceRow: 5}}, false, ErrMarkingShipmentRowDecided},
	} {
		err := f.guarded(func() error { return repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, tc.rows, tc.accept, "брак") })
		if !errors.Is(err, tc.want) {
			t.Errorf("%s: %v, ждали %v", name, err, tc.want)
		}
		if got := f.shipmentItems(s); !slices.EqualFunc(got, first, func(x, y MarkingShipmentItem) bool {
			return x.Status == y.Status && x.Note == y.Note
		}) || !slices.Equal(f.cargoAccepted(a.ID, 6), []bool{false, false}) || !slices.Equal(f.shipped(a.ID, 6), []int64{s, s}) {
			t.Errorf("%s: изменено %+v", name, got)
		}
	}

	if err := repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, row(a.ID, 6), false, "брак"); err != nil {
		t.Fatal(err)
	}
	if got := f.shipped(a.ID, 6); !slices.Equal(got, []int64{0, 0}) {
		t.Errorf("коды отклонённой строки 6: %v", got)
	}
	if got := f.shipment(s); got.Status != MarkingShipmentSent || got.DecidedAt != nil {
		t.Errorf("после отклонения строки 6: %+v", got)
	}
	stock, err := repo.MarkingStock(ctx, client.ID)
	if err != nil {
		t.Fatal(err)
	}
	counts := map[int][3]int{}
	for _, r := range stock {
		if r.FileID == a.ID {
			counts[r.SourceRow] = [3]int{r.Stock, r.Sent, r.Accepted}
		}
	}
	if !maps.Equal(counts, map[int][3]int{5: {0, 0, 2}, 6: {2, 0, 0}, 7: {0, 1, 0}}) {
		t.Errorf("склад клиента: %v", counts)
	}

	if err := repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, nil, true, ""); err != nil {
		t.Fatal(err)
	}
	got := f.shipment(s)
	if got.Status != MarkingShipmentAccepted || got.DecidedAt == nil || got.Note != "" || got.RejectedBySystem {
		t.Errorf("решены все: %+v", got)
	}
	items := f.shipmentItems(s)
	if len(items) != 3 || items[0].Status != MarkingShipmentAccepted || items[0].Note != "" || !items[0].DecidedAt.Equal(*first[0].DecidedAt) ||
		items[1].Status != MarkingShipmentRejected || items[1].Note != "брак" || items[1].DecidedAt == nil ||
		items[2].Status != MarkingShipmentAccepted || items[2].Note != "" || items[2].DecidedAt == nil {
		t.Errorf("строки решённой: %+v", items)
	}
	if got := f.cargoAccepted(a.ID, 7); !slices.Equal(got, []bool{true}) {
		t.Errorf("строка 7 принята «все ждущие»: %v", got)
	}
	for name, tc := range map[string]struct {
		rows   []MarkingShipmentRow
		accept bool
	}{"принять все": {nil, true}, "отклонить все": {nil, false}, "строку": {row(a.ID, 6), true}, "нет строки": {row(a.ID, 8), false}} {
		if err := f.guarded(func() error { return repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, tc.rows, tc.accept, "ещё") }); !errors.Is(err, ErrMarkingShipmentDecided) {
			t.Errorf("решённая, %s: %v", name, err)
		}
	}
}

// Все строки отклонены по одной: пока ждёт хоть одна — sent; затем rejected, причина — последнего отказа, не система.
func TestDecideMarkingShipmentRowsAllRejected(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 1, 6: 1})
	s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 1), item(a.ID, 6, 1))
	if err := repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, []MarkingShipmentRow{{FileID: a.ID, SourceRow: 5}}, false, "первая"); err != nil {
		t.Fatal(err)
	}
	if got := f.shipment(s); got.Status != MarkingShipmentSent || got.DecidedAt != nil || got.Note != "" {
		t.Errorf("после первой: %+v", got)
	}
	if err := repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, []MarkingShipmentRow{{FileID: a.ID, SourceRow: 6}}, false, "вторая"); err != nil {
		t.Fatal(err)
	}
	if got := f.shipment(s); got.Status != MarkingShipmentRejected || got.DecidedAt == nil || got.Note != "вторая" || got.RejectedBySystem {
		t.Errorf("отклонены все: %+v", got)
	}
	if items := f.shipmentItems(s); items[0].Note != "первая" || items[1].Note != "вторая" || items[0].Status != MarkingShipmentRejected ||
		items[1].Status != MarkingShipmentRejected {
		t.Errorf("строки: %+v", items)
	}
	if five, six := f.shipped(a.ID, 5), f.shipped(a.ID, 6); !slices.Equal(five, []int64{0}) || !slices.Equal(six, []int64{0}) {
		t.Errorf("коды: %v %v", five, six)
	}
}

// Блокировка карго при частично принятой передаче: ждущая строка отклонена системой («Логистика отключена»), её коды —
// клиенту; принятая остаётся у карго; итог — accepted с отметкой rejected_by_system.
func TestDecideMarkingShipmentRowsSystem(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 1, 6: 1})
	s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 1), item(a.ID, 6, 1))
	if err := repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, []MarkingShipmentRow{{FileID: a.ID, SourceRow: 5}}, true, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.UpdateUser(ctx, cargo.ID, map[string]any{"disabled_at": time.Now()}); err != nil {
		t.Fatal(err)
	}
	if got := f.shipment(s); got.Status != MarkingShipmentAccepted || !got.RejectedBySystem || got.DecidedAt == nil || got.Note != "" {
		t.Errorf("передача: %+v", got)
	}
	items := f.shipmentItems(s)
	if items[0].Status != MarkingShipmentAccepted || items[0].Note != "" || items[1].Status != MarkingShipmentRejected ||
		items[1].Note != "Логистика отключена" || items[1].DecidedAt == nil || items[0].BySystem || !items[1].BySystem {
		t.Errorf("строки: %+v", items)
	}
	if five, six := f.shipped(a.ID, 5), f.shipped(a.ID, 6); !slices.Equal(five, []int64{s}) || !slices.Equal(six, []int64{0}) {
		t.Errorf("коды: %v %v", five, six)
	}
	if got := f.cargoStock(cargo.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {1, 0, 0}}) {
		t.Errorf("склад карго: %v", got)
	}
}

// Окно деплоя (старый код до 000096 рядом с новым): строка без статуса — ждущая; передача, принятая старым кодом целиком
// (status accepted, cargo_accepted false), — у карго и на складе клиента «принято», её коды уходят импортёру;
// передача sent без ждущих строк не срывает блокировку карго. Входные поля решения в передаче импортёру отбрасываются.
func TestDecideMarkingShipmentRowsOldCode(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx, db := f.repo, f.ctx, f.repo.db
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	importer := f.user("importer", "", RoleImporter)
	a := f.order(client.ID, true, map[int]int{5: 1, 6: 1, 7: 1})
	exec := func(sql string, args ...any) {
		t.Helper()
		if err := db.Exec(sql, args...).Error; err != nil {
			t.Fatal(err)
		}
	}

	blank := f.ship(client.ID, cargo.ID, item(a.ID, 5, 1))
	exec(`UPDATE marking_shipments SET items = jsonb_build_array((items->0) - 'status') WHERE id = ?`, blank)
	if err := repo.AcceptMarkingShipment(ctx, blank, cargo.ID); err != nil {
		t.Fatal(err)
	}
	if got := f.shipmentItems(blank); got[0].Status != MarkingShipmentAccepted {
		t.Errorf("строка без статуса: %+v", got)
	}

	old := f.ship(client.ID, cargo.ID, item(a.ID, 6, 1))
	exec(`UPDATE marking_shipments SET status = 'accepted', decided_at = now() WHERE id = ?`, old)
	if got := f.cargoStock(cargo.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {1, 0, 0}, 6: {1, 0, 0}}) {
		t.Errorf("склад карго: %v", got)
	}
	stock, err := repo.MarkingStock(ctx, client.ID)
	if err != nil || len(stock) != 3 || stock[1].SourceRow != 6 || stock[1].Accepted != 1 || stock[1].Sent != 0 {
		t.Errorf("склад клиента: %+v, %v", stock, err)
	}
	in := item(a.ID, 6, 1)
	now := time.Now()
	in.Status, in.Note, in.DecidedAt, in.BySystem = MarkingShipmentAccepted, "x", &now, true
	id, err := repo.CreateMarkingImporterShipment(ctx, cargo.ID, importer.ID, "", []MarkingShipmentItem{in})
	if err != nil {
		t.Fatal(err)
	}
	var shipment MarkingImporterShipment
	if err := db.First(&shipment, id).Error; err != nil {
		t.Fatal(err)
	}
	var items []MarkingShipmentItem
	if err := json.Unmarshal(shipment.Items, &items); err != nil || len(items) != 1 || items[0].Status != "" || items[0].Note != "" ||
		items[0].DecidedAt != nil || items[0].BySystem {
		t.Errorf("позиции передачи импортёру: %+v, %v", items, err)
	}

	stuck := f.ship(client.ID, cargo.ID, item(a.ID, 7, 1))
	exec(`UPDATE marking_shipments SET items = jsonb_build_array(jsonb_set((items->0), '{status}', '"accepted"')) WHERE id = ?`, stuck)
	if _, err := repo.UpdateUser(ctx, cargo.ID, map[string]any{"disabled_at": time.Now()}); err != nil {
		t.Fatalf("блокировка карго: %v", err)
	}
	if got := f.shipment(stuck); got.Status != MarkingShipmentSent {
		t.Errorf("передача без ждущих строк: %+v", got)
	}
}

// «Ход работы» на настоящей базе: MarkingCodePaths — по строке число её кодов в передачах карго (отправленных и
// принятых), принятых логистикой (cargo_accepted, и после передачи импортёру), у импортёра (только в принятых им
// передачах), в обороте и переданных клиенту, строк без кодов в передачах карго нет; MarkingRowsProgress — по заказу строк целиком и частью на этапах карго, импортёра и передачи клиенту,
// заказа без таких строк в карте нет, пустой список id — пустая карта. Отклонение передачи карго возвращает коды и
// меняет цифры, ждущая и отклонённая передачи импортёру в «у импортёра» не считаются; заказ без кодов — пустая карта,
// а не ошибка.
func TestMarkingShippedCounts(t *testing.T) {
	type path = MarkingRowCodePath
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "Карго", RoleCargo)
	importer := f.user("importer", "Импортёр", RoleImporter)
	a := f.order(client.ID, true, map[int]int{5: 3, 6: 2, 7: 1})
	empty := f.order(client.ID, true, map[int]int{})
	s1 := f.ship(client.ID, cargo.ID, item(a.ID, 5, 2), item(a.ID, 6, 1))
	s2 := f.ship(client.ID, cargo.ID, item(a.ID, 5, 1))
	if err := repo.AcceptMarkingShipment(ctx, s1, cargo.ID); err != nil {
		t.Fatal(err)
	}
	check := func(name string, wantA map[int]path, wantRows map[int64]MarkingRowsProgress) {
		t.Helper()
		for id, want := range map[int64]map[int]path{a.ID: wantA, empty.ID: {}, -1: {}} {
			if got, err := repo.MarkingCodePaths(ctx, id, 0); err != nil || got == nil || !maps.Equal(got, want) {
				t.Errorf("%s: MarkingCodePaths(%d) %v, %v; ждали %v", name, id, got, err, want)
			}
		}
		if got, err := repo.MarkingRowsProgress(ctx, []int64{a.ID, empty.ID, -1}, 0); err != nil || !maps.Equal(got, wantRows) {
			t.Errorf("%s: MarkingRowsProgress %v, %v; ждали %v", name, got, err, wantRows)
		}
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check("строка 5 целиком, 6 частью", map[int]path{5: {Shipped: 3, Accepted: 2}, 6: {Shipped: 1, Accepted: 1}},
		map[int64]MarkingRowsProgress{a.ID: {Shipped: 1, ShippedPart: 1, AcceptedPart: 2}})

	must(repo.RejectMarkingShipment(ctx, s2, cargo.ID, "брак"))
	check("после отклонения второй", map[int]path{5: {Shipped: 2, Accepted: 2}, 6: {Shipped: 1, Accepted: 1}},
		map[int64]MarkingRowsProgress{a.ID: {ShippedPart: 2, AcceptedPart: 2}})
	if got, err := repo.MarkingRowsProgress(ctx, nil, 0); err != nil || got == nil || len(got) != 0 {
		t.Errorf("пустой список id: %v, %v", got, err)
	}

	must(repo.AcceptMarkingShipment(ctx, f.ship(client.ID, cargo.ID, item(a.ID, 5, 1)), cargo.ID))
	whole := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 3))
	check("ждёт приёмки импортёром", map[int]path{5: {Shipped: 3, Accepted: 3}, 6: {Shipped: 1, Accepted: 1}},
		map[int64]MarkingRowsProgress{a.ID: {Shipped: 1, ShippedPart: 1, Accepted: 1, AcceptedPart: 1}})
	must(repo.AcceptMarkingImporterShipment(ctx, whole, importer.ID))
	must(repo.RejectMarkingImporterShipment(ctx, f.shipImporter(cargo.ID, importer.ID, item(a.ID, 6, 1)), importer.ID, "брак"))
	check("строка 5 у импортёра, передача строки 6 отклонена",
		map[int]path{5: {Shipped: 3, Accepted: 3, Importer: 3}, 6: {Shipped: 1, Accepted: 1}},
		map[int64]MarkingRowsProgress{a.ID: {Shipped: 1, ShippedPart: 1, Accepted: 1, AcceptedPart: 1, Importer: 1}})
	part := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 6, 1))
	must(repo.AcceptMarkingImporterShipment(ctx, part, importer.ID))
	check("строка 6 у импортёра частью",
		map[int]path{5: {Shipped: 3, Accepted: 3, Importer: 3}, 6: {Shipped: 1, Accepted: 1, Importer: 1}},
		map[int64]MarkingRowsProgress{a.ID: {Shipped: 1, ShippedPart: 1, Accepted: 1, AcceptedPart: 1, Importer: 1, ImporterPart: 1}})

	f.operate(importer.ID, MarkingOperationCirculate, item(a.ID, 5, 3), item(a.ID, 6, 1))
	f.operate(importer.ID, MarkingOperationHandover, item(a.ID, 5, 1))
	check("клиенту передана часть строки 5", map[int]path{5: {Shipped: 3, Accepted: 3, Importer: 3, Circulated: 3, Handed: 1},
		6: {Shipped: 1, Accepted: 1, Importer: 1, Circulated: 1}},
		map[int64]MarkingRowsProgress{a.ID: {Shipped: 1, ShippedPart: 1, Accepted: 1, AcceptedPart: 1, Importer: 1, ImporterPart: 1,
			Circulated: 1, CirculatedPart: 1, HandedPart: 1}})
	f.operate(importer.ID, MarkingOperationHandover, item(a.ID, 5, 2), item(a.ID, 6, 1))
	check("строка 5 передана клиенту целиком, 6 частью", map[int]path{5: {Shipped: 3, Accepted: 3, Importer: 3, Circulated: 3, Handed: 3},
		6: {Shipped: 1, Accepted: 1, Importer: 1, Circulated: 1, Handed: 1}},
		map[int64]MarkingRowsProgress{a.ID: {Shipped: 1, ShippedPart: 1, Accepted: 1, AcceptedPart: 1, Importer: 1, ImporterPart: 1,
			Circulated: 1, CirculatedPart: 1, Handed: 1, HandedPart: 1}})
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
// и отклонённые — у наследника с прежним статусом и кодами. Во всех его передачах — его имя (без имени — email), а не
// имя наследника; удаление самого наследника сохранённое имя не перезаписывает. Удаление клиента: его передачи — у
// наследника.
func TestDeleteUserMarkingShipments(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	heir, heir2 := f.user("heir", "Наследник", RoleAdmin), f.user("heir2", "Второй наследник", RoleAdmin)
	client := f.user("client", "", RoleClient)
	cargo, cargo2 := f.user("cargo", "Урумчи Логистик", RoleCargo), f.user("cargo2", "", RoleCargo)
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
	if got := f.shipment(waiting); got.Status != MarkingShipmentRejected || got.Note != "Логистика удалена" || got.DecidedAt == nil || got.CargoID != heir.ID {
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
	// «Отклонено системой» — только у отклонённой удалением; «карго удалён» и имя удалённого карго (не наследника) — у
	// всех его передач, в том числе принятой; у передачи другому карго — его имя (email) и без признаков.
	deletedCargo := func(id int64, system bool, name string) {
		t.Helper()
		if got := f.shipment(id); got.RejectedBySystem != system || !got.CargoDeleted || got.CargoName != name || got.CargoDeletedName == nil || *got.CargoDeletedName != name {
			t.Errorf("передача %d удалённого карго: %+v", id, got)
		}
	}
	for id, system := range map[int64]bool{waiting: true, accepted: false, rejected: false} {
		deletedCargo(id, system, "Урумчи Логистик")
	}
	if got := f.shipment(elsewhere); got.RejectedBySystem || got.CargoDeleted || got.CargoDeletedName != nil || got.CargoName != cargo2.Email {
		t.Errorf("передача другому карго, признаки: %+v", got)
	}
	if list, err := repo.MarkingShipments(ctx, client.ID, false); err != nil || len(list) != 4 || list[0].ID != elsewhere || list[0].CargoName != cargo2.Email ||
		list[1].CargoName != "Урумчи Логистик" || list[1].ID != rejected {
		t.Errorf("список клиента: %+v, %v", list, err)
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

	// Карго без имени — сохраняется email.
	if _, err := repo.DeleteUser(ctx, cargo2.ID, heir.ID); err != nil {
		t.Fatalf("удаление карго без имени: %v", err)
	}
	deletedCargo(elsewhere, true, cargo2.Email)
	// Удаление наследника, на которого переписаны передачи (и как клиента, и как карго): они — у второго наследника,
	// сохранённые имена карго — прежние, не имя первого наследника.
	if _, err := repo.DeleteUser(ctx, heir.ID, heir2.ID); err != nil {
		t.Fatalf("удаление наследника: %v", err)
	}
	for id, system := range map[int64]bool{waiting: true, accepted: false, rejected: false} {
		deletedCargo(id, system, "Урумчи Логистик")
	}
	deletedCargo(elsewhere, true, cargo2.Email)
	for _, id := range []int64{accepted, waiting, rejected, elsewhere} {
		if got := f.shipment(id); got.ClientID != heir2.ID || got.CargoID != heir2.ID {
			t.Errorf("передача %d после удаления наследника: %+v", id, got)
		}
	}
}

// Два клиента с одинаковым ключом запроса, обоих удаляет один администратор: оба удаления проходят (ключи у наследника
// не сталкиваются по уникальному индексу), передачи — у наследника, ключи — NULL.
func TestDeleteUserMarkingShipmentKeys(t *testing.T) {
	f := newShipmentsFixture(t)
	heir, cargo := f.user("heir", "", RoleAdmin), f.user("cargo", "", RoleCargo)
	var ids []int64
	for _, label := range []string{"client1", "client2"} {
		client := f.user(label, "", RoleClient)
		o := f.order(client.ID, true, map[int]int{5: 1})
		id, err := f.repo.CreateMarkingShipment(f.ctx, client.ID, cargo.ID, "1", []MarkingShipmentItem{item(o.ID, 5, 1)})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
		if err := f.guarded(func() error { _, err := f.repo.DeleteUser(f.ctx, client.ID, heir.ID); return err }); err != nil {
			t.Fatalf("удаление %s: %v", label, err)
		}
	}
	for _, id := range ids {
		if got := f.shipment(id); got.ClientID != heir.ID || got.RequestKey != nil {
			t.Errorf("передача %d: клиент %d, ключ %v", id, got.ClientID, got.RequestKey)
		}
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
	status(waiting, MarkingShipmentRejected, "Логистика отключена")
	status(accepted, MarkingShipmentAccepted, "")
	status(waiting2, MarkingShipmentSent, "")
	status(elsewhere, MarkingShipmentSent, "")
	if got := f.shipped(a.ID, 5); !slices.Equal(got, []int64{accepted, 0, 0, elsewhere}) {
		t.Errorf("коды строки 5 после блокировки: %v", got)
	}

	// Заблокированному карго передача не создаётся; после разблокировки — создаётся, смена имени её не трогает.
	if err := f.guarded(func() error {
		_, err := repo.CreateMarkingShipment(ctx, client.ID, cargo.ID, "", []MarkingShipmentItem{item(a.ID, 5, 1)})
		return err
	}); !errors.Is(err, ErrMarkingCargoGone) {
		t.Errorf("передача заблокированному карго: %v", err)
	}
	update(cargo.ID, map[string]any{"name": "Карго Запад"})
	update(cargo.ID, map[string]any{"disabled_at": nil})
	again := f.ship(client.ID, cargo.ID, item(a.ID, 5, 1))
	update(cargo.ID, map[string]any{"name": "Карго Север"})
	status(again, MarkingShipmentSent, "")

	update(cargo2.ID, map[string]any{"role": RoleClient})
	status(waiting2, MarkingShipmentRejected, "Сотрудник больше не логистика")
	status(again, MarkingShipmentSent, "")
	status(elsewhere, MarkingShipmentSent, "")
	if got := f.shipped(a.ID, 6); !slices.Equal(got, []int64{0, 0}) {
		t.Errorf("коды строки 6 после смены роли: %v", got)
	}
	// Отклонённые блокировкой и сменой роли — «отклонено системой», карго не удалён; остальные — без признаков.
	for id, system := range map[int64]bool{waiting: true, waiting2: true, accepted: false, again: false, elsewhere: false} {
		if got := f.shipment(id); got.RejectedBySystem != system || got.CargoDeleted || got.CargoName == "" {
			t.Errorf("передача %d, признаки: %+v", id, got)
		}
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

// Нехватка: в ошибке — все позиции, которым не хватило, по заказу и строке, с остатком (0 — строки нет, чужой заказ),
// позиции, которым хватило, — нет; ничего не записано. Ошибка — *MarkingStockShortError и ErrMarkingStockShort.
func TestCreateMarkingShipmentShort(t *testing.T) {
	f := newShipmentsFixture(t)
	client, other, cargo := f.user("client", "", RoleClient), f.user("other", "", RoleClient), f.user("cargo", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 4, 6: 2})
	b := f.order(other.ID, true, map[int]int{5: 2})
	first := f.ship(client.ID, cargo.ID, item(a.ID, 5, 1))
	err := f.guarded(func() error {
		_, err := f.repo.CreateMarkingShipment(f.ctx, client.ID, cargo.ID, "", []MarkingShipmentItem{
			item(b.ID, 5, 1), item(a.ID, 7, 1), item(a.ID, 6, 2), item(a.ID, 5, 10)})
		return err
	})
	var short *MarkingStockShortError
	want := []MarkingStockShort{{a.ID, 5, 3}, {a.ID, 7, 0}, {b.ID, 5, 0}}
	if !errors.As(err, &short) || !errors.Is(err, ErrMarkingStockShort) || !slices.Equal(short.Short, want) {
		t.Errorf("нехватка: %v %+v, ждали %+v", err, short, want)
	}
	if five, six, foreign := f.shipped(a.ID, 5), f.shipped(a.ID, 6), f.shipped(b.ID, 5); !slices.Equal(five, []int64{first, 0, 0, 0}) ||
		!slices.Equal(six, []int64{0, 0}) || !slices.Equal(foreign, []int64{0, 0}) {
		t.Errorf("записано: %v %v %v", five, six, foreign)
	}
	if list, err := f.repo.MarkingShipments(f.ctx, client.ID, false); err != nil || len(list) != 1 {
		t.Errorf("передачи: %+v, %v", list, err)
	}
}

// Ключ запроса: повтор с тем же ключом — ErrMarkingShipmentKeyTaken, ничего не записано, MarkingShipmentByKey — первая;
// ключ чужого клиента не находится, у другого клиента тот же ключ — своя передача; неудачная (нехватка) попытка ключ не
// занимает; без ключа — сколько угодно передач.
func TestCreateMarkingShipmentRequestKey(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, other, cargo := f.user("client", "", RoleClient), f.user("other", "", RoleClient), f.user("cargo", "Карго", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 4, 6: 2})
	b := f.order(other.ID, true, map[int]int{5: 2})
	create := func(client int64, key string, items ...MarkingShipmentItem) (int64, error) {
		var id int64
		err := f.guarded(func() (err error) {
			id, err = repo.CreateMarkingShipment(ctx, client, cargo.ID, key, items)
			return err
		})
		return id, err
	}
	first, err := create(client.ID, "key-1", item(a.ID, 5, 2))
	if err != nil {
		t.Fatal(err)
	}
	for name, items := range map[string][]MarkingShipmentItem{"то же": {item(a.ID, 5, 2)}, "другое": {item(a.ID, 6, 1)}} {
		if _, err := create(client.ID, "key-1", items...); !errors.Is(err, ErrMarkingShipmentKeyTaken) {
			t.Errorf("повтор, %s: %v", name, err)
		}
	}
	if five, six := f.shipped(a.ID, 5), f.shipped(a.ID, 6); !slices.Equal(five, []int64{first, first, 0, 0}) || !slices.Equal(six, []int64{0, 0}) {
		t.Errorf("повтор записал коды: %v %v", five, six)
	}
	if got, err := repo.MarkingShipmentByKey(ctx, client.ID, "key-1"); err != nil || got.ID != first || got.CargoName != "Карго" || got.RequestKey == nil || *got.RequestKey != "key-1" {
		t.Errorf("по ключу: %+v, %v", got, err)
	}
	for name, tc := range map[string]struct {
		client int64
		key    string
	}{"чужой клиент": {other.ID, "key-1"}, "нет ключа": {client.ID, "key-2"}, "регистр": {client.ID, "KEY-1"}} {
		if _, err := repo.MarkingShipmentByKey(ctx, tc.client, tc.key); !errors.Is(err, ErrNotFound) {
			t.Errorf("по ключу, %s: %v", name, err)
		}
	}
	own, err := create(other.ID, "key-1", item(b.ID, 5, 1))
	if err != nil || f.shipment(own).ClientID != other.ID || !slices.Equal(f.shipped(b.ID, 5), []int64{own, 0}) {
		t.Errorf("тот же ключ у другого клиента: %v", err)
	}
	if got, err := repo.MarkingShipmentByKey(ctx, other.ID, "key-1"); err != nil || got.ID != own {
		t.Errorf("по ключу другого клиента: %+v, %v", got, err)
	}
	if _, err := create(client.ID, "key-3", item(a.ID, 6, 3)); !errors.Is(err, ErrMarkingStockShort) {
		t.Errorf("нехватка с ключом: %v", err)
	}
	if third, err := create(client.ID, "key-3", item(a.ID, 6, 2)); err != nil || !slices.Equal(f.shipped(a.ID, 6), []int64{third, third}) {
		t.Errorf("ключ после неудачной попытки: %v", err)
	}
	for range 2 {
		if _, err := create(client.ID, "", item(a.ID, 5, 1)); err != nil {
			t.Errorf("без ключа: %v", err)
		}
	}
}

// Два одновременных запроса на одни коды (в строке 4, оба просят 3): ровно один проходит, второй — нехватка с остатком
// 1, ничего не записав; в передаче ровно 3 кода. Без блокировки заказа второй мог бы взять оставшийся код или выйти с
// «нехваткой» вслепую.
func TestCreateMarkingShipmentConcurrentSameCodes(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	const rounds = 30
	for range rounds {
		o := f.order(client.ID, true, map[int]int{5: 4})
		var ids [2]int64
		send := func(i int) func() error {
			return func() (err error) {
				ids[i], err = f.repo.CreateMarkingShipment(f.ctx, client.ID, cargo.ID, "", []MarkingShipmentItem{item(o.ID, 5, 3)})
				return err
			}
		}
		errs := together(t, send(0), send(1))
		won := slices.IndexFunc(errs, func(err error) bool { return err == nil })
		if won < 0 || errs[1-won] == nil {
			t.Fatalf("ровно один должен пройти: %v", errs)
		}
		var short *MarkingStockShortError
		if !errors.As(errs[1-won], &short) || !slices.Equal(short.Short, []MarkingStockShort{{o.ID, 5, 1}}) {
			t.Errorf("второй: %v %+v", errs[1-won], short)
		}
		if got := f.shipped(o.ID, 5); !slices.Equal(got, []int64{ids[won], ids[won], ids[won], 0}) {
			t.Errorf("коды: %v, передача %d", got, ids[won])
		}
	}
	if list, err := f.repo.MarkingShipments(f.ctx, client.ID, false); err != nil || len(list) != rounds {
		t.Errorf("передач %d, ждали %d: %v", len(list), rounds, err)
	}
}

// Два одновременных запроса на разные коды одной строки (2 и 2 из 4) — оба проходят: нет ложной нехватки.
func TestCreateMarkingShipmentConcurrentDifferentCodes(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	for range 30 {
		o := f.order(client.ID, true, map[int]int{5: 4})
		var ids [2]int64
		send := func(i int) func() error {
			return func() (err error) {
				ids[i], err = f.repo.CreateMarkingShipment(f.ctx, client.ID, cargo.ID, "", []MarkingShipmentItem{item(o.ID, 5, 2)})
				return err
			}
		}
		if errs := together(t, send(0), send(1)); errs[0] != nil || errs[1] != nil {
			t.Fatalf("ложная нехватка: %v", errs)
		}
		got := f.shipped(o.ID, 5)
		for _, id := range ids {
			if n := len(slices.DeleteFunc(slices.Clone(got), func(s int64) bool { return s != id })); n != 2 {
				t.Errorf("передача %d: кодов %d (%v)", id, n, got)
			}
		}
	}
}

// Две одновременные передачи из двух заказов с позициями в разном порядке (A, B и B, A) — без взаимной блокировки, обе
// проходят.
func TestCreateMarkingShipmentConcurrentOrders(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	for range 30 {
		a, b := f.order(client.ID, true, map[int]int{5: 4, 6: 4}), f.order(client.ID, true, map[int]int{5: 4})
		send := func(items ...MarkingShipmentItem) func() error {
			return func() error {
				_, err := f.repo.CreateMarkingShipment(f.ctx, client.ID, cargo.ID, "", items)
				return err
			}
		}
		if errs := together(t, send(item(a.ID, 5, 2), item(a.ID, 6, 2), item(b.ID, 5, 2)), send(item(b.ID, 5, 2), item(a.ID, 6, 2), item(a.ID, 5, 2))); errs[0] != nil || errs[1] != nil {
			t.Fatalf("передачи из двух заказов: %v", errs)
		}
		for _, codes := range [][]int64{f.shipped(a.ID, 5), f.shipped(a.ID, 6), f.shipped(b.ID, 5)} {
			if slices.Contains(codes, 0) {
				t.Errorf("остались свободные коды: %v", codes)
			}
		}
	}
}

// Чужой заказ передача не блокирует и не трогает: строка чужого заказа заблокирована другим запросом — передача с ней не
// ждёт, выходит нехваткой по ней (остаток 0), коды чужого заказа не тронуты.
func TestCreateMarkingShipmentForeignNotLocked(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	client, other, cargo := f.user("client", "", RoleClient), f.user("other", "", RoleClient), f.user("cargo", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 2})
	b := f.order(other.ID, true, map[int]int{5: 2})
	holder := f.repo.db.Begin()
	defer holder.Rollback()
	var locked []int64
	if err := holder.Raw(`SELECT id FROM marking_files WHERE id = ? FOR UPDATE`, b.ID).Scan(&locked).Error; err != nil || len(locked) != 1 {
		t.Fatalf("блокировка чужого заказа: %v %v", locked, err)
	}
	errs := together(t, func() error {
		_, err := f.repo.CreateMarkingShipment(f.ctx, client.ID, cargo.ID, "", []MarkingShipmentItem{item(a.ID, 5, 1), item(b.ID, 5, 1)})
		return err
	})
	var short *MarkingStockShortError
	if !errors.As(errs[0], &short) || !slices.Equal(short.Short, []MarkingStockShort{{b.ID, 5, 0}}) {
		t.Errorf("чужой заказ: %v %+v", errs[0], short)
	}
	if mine, foreign := f.shipped(a.ID, 5), f.shipped(b.ID, 5); !slices.Equal(mine, []int64{0, 0}) || !slices.Equal(foreign, []int64{0, 0}) {
		t.Errorf("записано: %v %v", mine, foreign)
	}
}

// Одновременные запросы с одним ключом: создаёт один, второй — ErrMarkingShipmentKeyTaken (и с тем же, и с другим
// содержимым), коды помечены один раз; по ключу — передача победителя.
func TestCreateMarkingShipmentConcurrentKey(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	for i := range 20 {
		o := f.order(client.ID, true, map[int]int{5: 4})
		key := fmt.Sprintf("race-%s-%d", f.suffix[len(f.suffix)-9:], i)
		counts := [2]int{2, 2}
		if i%2 == 1 {
			counts[1] = 1 // другое содержимое
		}
		var ids [2]int64
		send := func(n int) func() error {
			return func() (err error) {
				ids[n], err = f.repo.CreateMarkingShipment(f.ctx, client.ID, cargo.ID, key, []MarkingShipmentItem{item(o.ID, 5, counts[n])})
				return err
			}
		}
		errs := together(t, send(0), send(1))
		won := slices.IndexFunc(errs, func(err error) bool { return err == nil })
		if won < 0 || !errors.Is(errs[1-won], ErrMarkingShipmentKeyTaken) {
			t.Fatalf("ключ %s: %v", key, errs)
		}
		if got, err := f.repo.MarkingShipmentByKey(f.ctx, client.ID, key); err != nil || got.ID != ids[won] {
			t.Errorf("по ключу: %+v, %v", got, err)
		}
		marked := len(slices.DeleteFunc(f.shipped(o.ID, 5), func(s int64) bool { return s == 0 }))
		if marked != counts[won] {
			t.Errorf("помечено %d, ждали %d", marked, counts[won])
		}
	}
}

// Чтение по ключу ждёт идущее создание передачи клиента (замок клиента в БД — как у другого экземпляра backend): пока
// транзакция с CreateMarkingShipment не закоммичена, MarkingShipmentByKey этого клиента не возвращается, после коммита —
// находит созданную передачу; другой клиент не ждёт.
func TestMarkingShipmentByKeyWaitsForCreate(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	client, other, cargo := f.user("client", "", RoleClient), f.user("other", "", RoleClient), f.user("cargo", "", RoleCargo)
	o := f.order(client.ID, true, map[int]int{5: 2})
	key := "wait-" + f.suffix[len(f.suffix)-9:]
	holder := f.repo.db.Begin()
	defer holder.Rollback()
	created, err := (&Repository{db: holder}).CreateMarkingShipment(f.ctx, client.ID, cargo.ID, key, []MarkingShipmentItem{item(o.ID, 5, 1)})
	if err != nil {
		t.Fatal(err)
	}
	type result struct {
		shipment MarkingShipment
		err      error
	}
	byKey := func(clientID int64) <-chan result {
		out := make(chan result, 1)
		go func() {
			shipment, err := f.repo.MarkingShipmentByKey(f.ctx, clientID, key)
			out <- result{shipment, err}
		}()
		return out
	}
	select {
	case r := <-byKey(other.ID):
		if !errors.Is(r.err, ErrNotFound) {
			t.Errorf("другой клиент: %+v, %v", r.shipment, r.err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("другой клиент ждёт замок чужого клиента")
	}
	waiting := byKey(client.ID)
	select {
	case r := <-waiting:
		t.Fatalf("вернулся до коммита создания: %+v, %v", r.shipment, r.err)
	case <-time.After(300 * time.Millisecond):
	}
	if err := holder.Commit().Error; err != nil {
		t.Fatal(err)
	}
	select {
	case r := <-waiting:
		if r.err != nil || r.shipment.ID != created {
			t.Errorf("после коммита: %+v, %v, ждали %d", r.shipment, r.err, created)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("не вернулся после коммита")
	}
}

// Передача одновременно с отказом карго по другой передаче того же заказа и с возвратом заказа на доработку (маркировки
// закрываются) — без взаимной блокировки. Отказ возвращает свои коды; передача после возврата — нехватка с остатком 0,
// до него — проходит.
func TestCreateMarkingShipmentConcurrentDecisions(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	for range 20 {
		o := f.order(client.ID, true, map[int]int{5: 4, 6: 2})
		rejected := f.ship(client.ID, cargo.ID, item(o.ID, 6, 2), item(o.ID, 5, 1))
		var created int64
		errs := together(t,
			func() error { return f.repo.RejectMarkingShipment(f.ctx, rejected, cargo.ID, "брак") },
			func() (err error) {
				created, err = f.repo.CreateMarkingShipment(f.ctx, client.ID, cargo.ID, "", []MarkingShipmentItem{item(o.ID, 5, 3)})
				return err
			})
		if errs[0] != nil || errs[1] != nil {
			t.Fatalf("отказ и передача: %v", errs)
		}
		if five, six := f.shipped(o.ID, 5), f.shipped(o.ID, 6); !slices.Equal(six, []int64{0, 0}) ||
			len(slices.DeleteFunc(slices.Clone(five), func(s int64) bool { return s != created })) != 3 {
			t.Errorf("коды после отказа и передачи: %v %v", five, six)
		}

		returned := f.order(client.ID, true, map[int]int{5: 2})
		errs = together(t,
			func() error { return f.repo.MarkMarkingReturned(f.ctx, returned.ID) },
			func() error {
				_, err := f.repo.CreateMarkingShipment(f.ctx, client.ID, cargo.ID, "", []MarkingShipmentItem{item(returned.ID, 5, 2)})
				return err
			})
		var short *MarkingStockShortError
		switch {
		case errs[0] != nil:
			t.Fatalf("возврат: %v", errs[0])
		case errs[1] == nil:
			if got := f.shipped(returned.ID, 5); slices.Contains(got, 0) {
				t.Errorf("передача до возврата: %v", got)
			}
		case !errors.As(errs[1], &short) || !slices.Equal(short.Short, []MarkingStockShort{{returned.ID, 5, 0}}) ||
			!slices.Equal(f.shipped(returned.ID, 5), []int64{0, 0}):
			t.Errorf("передача после возврата: %v", errs[1])
		}
	}
}

// deadlocked — ошибка — взаимная блокировка, найденная PostgreSQL (SQLSTATE 40P01).
func deadlocked(err error) bool { return err != nil && strings.Contains(err.Error(), "SQLSTATE 40P01") }

// Передача карго одновременно с его отключением или сменой роли (UpdateUser): после обоих у карго нет передач, ждущих
// приёмки, — передача либо не создана (ErrMarkingCargoGone, ничего не записано), либо создана и отклонена системой с
// возвратом кодов. Передача уже отключённому карго — ErrMarkingCargoGone.
func TestCreateMarkingShipmentConcurrentCargoLeft(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	client := f.user("client", "", RoleClient)
	var cargo User
	for i := range 30 {
		cargo = f.user(fmt.Sprintf("cargo%d", i), "", RoleCargo)
		o := f.order(client.ID, true, map[int]int{5: 2})
		change := map[string]any{"disabled_at": time.Now()}
		if i%2 == 1 {
			change = map[string]any{"role": RoleClient}
		}
		var created int64
		errs := together(t,
			func() (err error) {
				created, err = f.repo.CreateMarkingShipment(f.ctx, client.ID, cargo.ID, "", []MarkingShipmentItem{item(o.ID, 5, 2)})
				return err
			},
			func() error { _, err := f.repo.UpdateUser(f.ctx, cargo.ID, change); return err })
		if errs[1] != nil || errs[0] != nil && !errors.Is(errs[0], ErrMarkingCargoGone) {
			t.Fatalf("передача и %v: %v", change, errs)
		}
		list, err := f.repo.MarkingShipments(f.ctx, cargo.ID, true)
		if err != nil {
			t.Fatal(err)
		}
		switch {
		case errs[0] != nil && len(list) != 0:
			t.Errorf("не создана, а передачи есть: %+v", list)
		case errs[0] == nil && (len(list) != 1 || list[0].ID != created || list[0].Status != MarkingShipmentRejected || !list[0].RejectedBySystem):
			t.Errorf("создана и не отклонена: %+v", list)
		}
		if got := f.shipped(o.ID, 5); !slices.Equal(got, []int64{0, 0}) {
			t.Errorf("коды не на складе: %v", got)
		}
	}
	o := f.order(client.ID, true, map[int]int{5: 1})
	for name, id := range map[string]int64{"бывший карго": cargo.ID, "клиент": client.ID, "нет": -1} {
		if _, err := f.repo.CreateMarkingShipment(f.ctx, client.ID, id, "", []MarkingShipmentItem{item(o.ID, 5, 1)}); !errors.Is(err, ErrMarkingCargoGone) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if got := f.shipped(o.ID, 5); !slices.Equal(got, []int64{0}) {
		t.Errorf("записано: %v", got)
	}
}

// Удаление кодов строки (DeleteMarkingCodes) одновременно с передачей из неё — без взаимной блокировки: либо коды
// удалены и передача — нехватка с остатком 0, либо передача прошла и удаление — ErrMarkingCodesShipped, коды на месте.
func TestDeleteMarkingCodesConcurrentShipment(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	for range 30 {
		o := f.order(client.ID, true, map[int]int{5: 4})
		var created int64
		errs := together(t,
			func() error { return f.repo.DeleteMarkingCodes(f.ctx, o.ID, []int{5}) },
			func() (err error) {
				created, err = f.repo.CreateMarkingShipment(f.ctx, client.ID, cargo.ID, "", []MarkingShipmentItem{item(o.ID, 5, 2)})
				return err
			})
		var short *MarkingStockShortError
		got := f.shipped(o.ID, 5)
		switch {
		case errs[0] == nil:
			if !errors.As(errs[1], &short) || !slices.Equal(short.Short, []MarkingStockShort{{o.ID, 5, 0}}) || len(got) != 0 {
				t.Errorf("удаление первым: %v, коды %v", errs, got)
			}
		case errors.Is(errs[0], ErrMarkingCodesShipped):
			if errs[1] != nil || !slices.Equal(got, []int64{created, created, 0, 0}) {
				t.Errorf("передача первой: %v, коды %v", errs, got)
			}
		default:
			t.Fatalf("удаление и передача: %v", errs)
		}
	}
}

// Удаление клиента одновременно с его передачей из двух заказов — без взаимной блокировки: удаление проходит, передача
// либо успела (и перешла к наследнику), либо не создана; заказы — у наследника. Строка заказа a перезаписана после b —
// UPDATE без блокировки по id обходил бы их в порядке b, a, а передача берёт a, b.
func TestDeleteUserConcurrentShipment(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	heir, cargo := f.user("heir", "", RoleAdmin), f.user("cargo", "", RoleCargo)
	for i := range 20 {
		client := f.user(fmt.Sprintf("client%d", i), "", RoleClient)
		a := f.order(client.ID, true, map[int]int{5: 2})
		b := f.order(client.ID, true, map[int]int{5: 2})
		f.setOpened(a.ID, true)
		var created int64
		errs := together(t,
			func() error { _, err := f.repo.DeleteUser(f.ctx, client.ID, heir.ID); return err },
			func() (err error) {
				created, err = f.repo.CreateMarkingShipment(f.ctx, client.ID, cargo.ID, "", []MarkingShipmentItem{item(b.ID, 5, 1), item(a.ID, 5, 1)})
				return err
			})
		if errs[0] != nil || deadlocked(errs[1]) {
			t.Fatalf("удаление клиента и передача: %v", errs)
		}
		if errs[1] == nil {
			if got := f.shipment(created); got.ClientID != heir.ID {
				t.Errorf("передача удалённого клиента: %+v", got)
			}
		} else if a, b := f.shipped(a.ID, 5), f.shipped(b.ID, 5); !slices.Equal(a, []int64{0, 0}) || !slices.Equal(b, []int64{0, 0}) {
			t.Errorf("передача не создана, а коды помечены: %v %v", a, b)
		}
		var owners []int64
		if err := f.repo.db.Model(&MarkingFile{}).Where("id IN ?", []int64{a.ID, b.ID}).Pluck("created_by", &owners).Error; err != nil ||
			!slices.Equal(owners, []int64{heir.ID, heir.ID}) {
			t.Errorf("заказы после удаления: %v, %v", owners, err)
		}
	}
}

// Ячейки склада: по строке таблицы — значения наименования (ключ — параметр), артикула и размерного ряда; нет ячейки,
// значения или cells — ""; строка с одним sourceRow дважды — последняя; без sourceRow — нет; таблица не массив, заказа
// нет — ничего; несколько заказов — каждый со своими строками; пустой список — пусто.
func TestMarkingStockCells(t *testing.T) {
	f := newShipmentsFixture(t)
	owner := f.user("client", "", RoleClient).ID
	file := func(table string) int64 {
		t.Helper()
		file := MarkingFile{Name: "заказ.xlsx", Sheets: JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: JSON(table), Remarks: JSON("[]"), CheckAI: JSON("{}"), CreatedBy: &owner}
		if err := f.repo.CreateMarkingFile(f.ctx, &file); err != nil {
			t.Fatal(err)
		}
		return file.ID
	}
	a := file(`[{"sourceRow":5,"cells":{"name":{"value":"Сапоги","status":"ok"},"article":{"value":"A5"},"sizes":{"value":"36-2, 37-4"},"color":{"value":"x"}}},
		{"sourceRow":6,"cells":{"article":{"value":"A6"}}},
		{"sourceRow":7,"cells":null},
		{"sourceRow":8,"cells":{"name":{"status":"ok"}}},
		{"sourceRow":9,"cells":{"name":{"value":"старое"}}},
		{"sourceRow":9,"cells":{"name":{"value":"новое"}}},
		{"cells":{"name":{"value":"без строки"}}}]`)
	b := file(`[{"sourceRow":5,"cells":{"title":{"value":"Туфли"}}}]`)
	broken := file(`{"rows":[]}`)
	got, err := f.repo.MarkingStockCells(f.ctx, []int64{b, a, broken, -1}, "title")
	if err != nil {
		t.Fatal(err)
	}
	want := []MarkingStockCells{{a, 5, "", "A5", "36-2, 37-4"}, {a, 6, "", "A6", ""}, {a, 7, "", "", ""}, {a, 8, "", "", ""}, {a, 9, "", "", ""}, {b, 5, "Туфли", "", ""}}
	if !slices.Equal(got, want) {
		t.Errorf("ключ title:\n%+v\nждали\n%+v", got, want)
	}
	got, err = f.repo.MarkingStockCells(f.ctx, []int64{a}, "name")
	want = []MarkingStockCells{{a, 5, "Сапоги", "A5", "36-2, 37-4"}, {a, 6, "", "A6", ""}, {a, 7, "", "", ""}, {a, 8, "", "", ""}, {a, 9, "новое", "", ""}}
	if err != nil || !slices.Equal(got, want) {
		t.Errorf("ключ name: %+v, %v", got, err)
	}
	if got, err := f.repo.MarkingStockCells(f.ctx, nil, "name"); err != nil || got == nil || len(got) != 0 {
		t.Errorf("пустой список: %+v, %v", got, err)
	}
}

// Строки и коды логиста на настоящей базе. MarkingCargoShipments — передачи логиста по id без отклонённых целиком
// (частично отклонённая остаётся, решение строки — в items), fileID — только передачи со строками заказа; чужие — нет.
// MarkingRowsCodes, MarkingCodePaths и MarkingRowsProgress с cargoID — только коды его передач (код другого логиста и
// отклонённой строки — нет), «всего» у строки — тоже его коды в ней (2 его из 6 — строка целиком); cargoID 0 — по
// всем кодам, «всего» — все коды строки (2 из 6 — «частью»); коды, переданные им импортёру, остаются его и принятыми. MarkingFilesByID — строки списка заказов ids, новые сверху.
func TestMarkingCargoRows(t *testing.T) {
	type path = MarkingRowCodePath
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client := f.user("client", "Клиент логиста", RoleClient)
	cargoA, cargoB := f.user("cargo-a", "Логист A", RoleCargo), f.user("cargo-b", "Логист B", RoleCargo)
	idle := f.user("cargo-idle", "Логист без передач", RoleCargo)
	importer := f.user("importer", "Импортёр", RoleImporter)
	a := f.order(client.ID, true, map[int]int{5: 6, 6: 4, 7: 2, 8: 2})
	b := f.order(client.ID, true, map[int]int{5: 1})
	s1 := f.ship(client.ID, cargoA.ID, item(a.ID, 5, 2), item(a.ID, 6, 1), item(a.ID, 8, 2))
	s2 := f.ship(client.ID, cargoB.ID, item(a.ID, 5, 1))
	s3 := f.ship(client.ID, cargoA.ID, item(b.ID, 5, 1))
	s4 := f.ship(client.ID, cargoA.ID, item(a.ID, 7, 1))
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(repo.RejectMarkingShipment(ctx, s4, cargoA.ID, "не наш"))
	must(repo.DecideMarkingShipmentRows(ctx, s1, cargoA.ID, []MarkingShipmentRow{{FileID: a.ID, SourceRow: 6}}, false, "брак"))

	shipments := func(cargo, fileID int64) []int64 {
		t.Helper()
		got, err := repo.MarkingCargoShipments(ctx, cargo, fileID)
		if err != nil || got == nil {
			t.Fatalf("MarkingCargoShipments(%d, %d): %v, %v", cargo, fileID, got, err)
		}
		ids := []int64{}
		for _, shipment := range got {
			ids = append(ids, shipment.ID)
		}
		return ids
	}
	for _, c := range []struct {
		name          string
		cargo, fileID int64
		want          []int64
	}{
		{"логист A, все", cargoA.ID, 0, []int64{s1, s3}},
		{"логист A, заказ a", cargoA.ID, a.ID, []int64{s1}},
		{"логист A, заказ b", cargoA.ID, b.ID, []int64{s3}},
		{"логист B, все", cargoB.ID, 0, []int64{s2}},
		{"логист B, заказ b", cargoB.ID, b.ID, []int64{}},
		{"без передач", idle.ID, 0, []int64{}},
		{"заказа нет", cargoA.ID, 1 << 40, []int64{}},
	} {
		if got := shipments(c.cargo, c.fileID); !slices.Equal(got, c.want) {
			t.Errorf("%s: %v, ждали %v", c.name, got, c.want)
		}
	}
	got, err := repo.MarkingCargoShipments(ctx, cargoA.ID, a.ID)
	if err != nil || len(got) != 1 || got[0].Status != MarkingShipmentSent {
		t.Fatalf("передача s1: %+v, %v", got, err)
	}
	var items []MarkingShipmentItem
	must(json.Unmarshal(got[0].Items, &items))
	status := map[int]string{}
	for _, it := range items {
		status[it.SourceRow] = it.Status
	}
	if !maps.Equal(status, map[int]string{5: MarkingShipmentSent, 6: MarkingShipmentRejected, 8: MarkingShipmentSent}) {
		t.Errorf("строки s1: %v", status)
	}

	codes := func(cargo int64, fileID int64, rows ...int) map[int][]string {
		t.Helper()
		got, err := repo.MarkingRowsCodes(ctx, fileID, rows, cargo)
		if err != nil || got == nil {
			t.Fatalf("MarkingRowsCodes(%d, %v, %d): %v, %v", fileID, rows, cargo, got, err)
		}
		return got
	}
	for _, c := range []struct {
		name string
		got  map[int][]string
		want map[int][]string
	}{
		{"логист A", codes(cargoA.ID, a.ID, 5, 6, 7, 8), map[int][]string{5: a.codes[5][:2], 8: a.codes[8]}},
		{"логист B", codes(cargoB.ID, a.ID, 5, 6, 7, 8), map[int][]string{5: a.codes[5][2:3]}},
		{"логист A, заказ b", codes(cargoA.ID, b.ID, 5), map[int][]string{5: b.codes[5]}},
		{"без передач", codes(idle.ID, a.ID, 5, 6, 7, 8), map[int][]string{}},
		{"все коды", codes(0, a.ID, 5, 6, 7, 8), a.codes},
		{"строки не указаны", codes(cargoA.ID, a.ID), map[int][]string{}},
	} {
		if !maps.EqualFunc(c.got, c.want, slices.Equal) {
			t.Errorf("MarkingRowsCodes, %s: %v, ждали %v", c.name, c.got, c.want)
		}
	}

	paths := func(name string, fileID, cargo int64, want map[int]path) {
		t.Helper()
		if got, err := repo.MarkingCodePaths(ctx, fileID, cargo); err != nil || got == nil || !maps.Equal(got, want) {
			t.Errorf("MarkingCodePaths, %s: %v, %v; ждали %v", name, got, err, want)
		}
	}
	progress := func(name string, cargo int64, want map[int64]MarkingRowsProgress) {
		t.Helper()
		if got, err := repo.MarkingRowsProgress(ctx, []int64{a.ID, b.ID}, cargo); err != nil || !maps.Equal(got, want) {
			t.Errorf("MarkingRowsProgress, %s: %v, %v; ждали %v", name, got, err, want)
		}
	}
	paths("логист A", a.ID, cargoA.ID, map[int]path{5: {Shipped: 2}, 8: {Shipped: 2}})
	paths("логист B", a.ID, cargoB.ID, map[int]path{5: {Shipped: 1}})
	paths("без передач", a.ID, idle.ID, map[int]path{})
	paths("все", a.ID, 0, map[int]path{5: {Shipped: 3}, 8: {Shipped: 2}})
	paths("логист A, заказ b", b.ID, cargoA.ID, map[int]path{5: {Shipped: 1}})
	progress("логист A", cargoA.ID, map[int64]MarkingRowsProgress{a.ID: {Shipped: 2}, b.ID: {Shipped: 1}})
	progress("логист B", cargoB.ID, map[int64]MarkingRowsProgress{a.ID: {Shipped: 1}})
	progress("без передач", idle.ID, map[int64]MarkingRowsProgress{})
	progress("все", 0, map[int64]MarkingRowsProgress{a.ID: {Shipped: 1, ShippedPart: 1}, b.ID: {Shipped: 1}})

	// Принятые логистом A коды строки 5, переданные импортёру и принятые им, — по-прежнему его.
	must(repo.AcceptMarkingShipment(ctx, s1, cargoA.ID))
	must(repo.AcceptMarkingImporterShipment(ctx, f.shipImporter(cargoA.ID, importer.ID, item(a.ID, 5, 2)), importer.ID))
	paths("логист A после импортёра", a.ID, cargoA.ID, map[int]path{5: {Shipped: 2, Accepted: 2, Importer: 2}, 8: {Shipped: 2, Accepted: 2}})
	if got := codes(cargoA.ID, a.ID, 5); !slices.Equal(got[5], a.codes[5][:2]) {
		t.Errorf("коды логиста A после импортёра: %v", got)
	}
	progress("логист A после импортёра", cargoA.ID, map[int64]MarkingRowsProgress{a.ID: {Shipped: 2, Accepted: 2, Importer: 1}, b.ID: {Shipped: 1}})

	list, err := repo.MarkingFilesByID(ctx, []int64{a.ID, b.ID, -1})
	if err != nil || len(list) != 2 || list[0].ID != b.ID || list[1].ID != a.ID || list[1].Rows != 4 || list[1].Name != "заказ.xlsx" ||
		list[1].CreatedByName != "Клиент логиста" || list[1].Sent != 4 {
		t.Errorf("MarkingFilesByID: %+v, %v", list, err)
	}
	if empty, err := repo.MarkingFilesByID(ctx, nil); err != nil || empty == nil || len(empty) != 0 {
		t.Errorf("MarkingFilesByID(nil): %v, %v", empty, err)
	}
}

// «Принято логистикой» (Accepted) на настоящей базе. Строка принята целиком — в Accepted; вторая строка той же передачи
// ещё ждёт — у неё 0 и не «частью». Отклонённая логистом строка выпадает из хода работы; код с флагом cargo_accepted,
// оставшийся на складе клиента (как после старого кода до 000096), при повторной отправке флаг теряет — до приёмки не
// принят. cargoID > 0: строка из 6 кодов поделена между логистами A (2) и B (4) — у каждого «всего» свои коды: у A
// после приёмки и передачи импортёру, принятой им, строка целиком в Accepted и Importer, у B — только в Shipped, пока
// он не принял; по всем кодам (cargoID 0) — «частью». Передача, принятая старым кодом целиком (cargo_accepted false), —
// тоже принята.
func TestMarkingAcceptedProgress(t *testing.T) {
	type path = MarkingRowCodePath
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client := f.user("client", "", RoleClient)
	cargoA, cargoB := f.user("cargo-a", "Логист A", RoleCargo), f.user("cargo-b", "Логист B", RoleCargo)
	importer := f.user("importer", "Импортёр", RoleImporter)
	a := f.order(client.ID, true, map[int]int{5: 2, 6: 2})
	b := f.order(client.ID, true, map[int]int{5: 6})
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check := func(name string, fileID, cargo int64, wantPaths map[int]path, want MarkingRowsProgress) {
		t.Helper()
		if got, err := repo.MarkingCodePaths(ctx, fileID, cargo); err != nil || !maps.Equal(got, wantPaths) {
			t.Errorf("%s: MarkingCodePaths %v, %v; ждали %v", name, got, err, wantPaths)
		}
		if got, err := repo.MarkingRowsProgress(ctx, []int64{fileID}, cargo); err != nil || got[fileID] != want {
			t.Errorf("%s: MarkingRowsProgress %+v, %v; ждали %+v", name, got[fileID], err, want)
		}
	}
	rows := func(row int) []MarkingShipmentRow { return []MarkingShipmentRow{{FileID: a.ID, SourceRow: row}} }

	s1 := f.ship(client.ID, cargoA.ID, item(a.ID, 5, 2), item(a.ID, 6, 2))
	check("ждут приёмки", a.ID, 0, map[int]path{5: {Shipped: 2}, 6: {Shipped: 2}}, MarkingRowsProgress{Shipped: 2})
	must(repo.DecideMarkingShipmentRows(ctx, s1, cargoA.ID, rows(5), true, ""))
	check("строка 5 принята, 6 ждёт", a.ID, 0, map[int]path{5: {Shipped: 2, Accepted: 2}, 6: {Shipped: 2}},
		MarkingRowsProgress{Shipped: 2, Accepted: 1})
	check("строка 5 принята, 6 ждёт, логист A", a.ID, cargoA.ID, map[int]path{5: {Shipped: 2, Accepted: 2}, 6: {Shipped: 2}},
		MarkingRowsProgress{Shipped: 2, Accepted: 1})

	must(repo.DecideMarkingShipmentRows(ctx, s1, cargoA.ID, rows(6), false, "брак"))
	check("строка 6 отклонена", a.ID, 0, map[int]path{5: {Shipped: 2, Accepted: 2}}, MarkingRowsProgress{Shipped: 1, Accepted: 1})
	if got := f.cargoAccepted(a.ID, 6); !slices.Equal(got, []bool{false, false}) {
		t.Errorf("cargo_accepted отклонённой строки: %v", got)
	}
	// Флаг на складе клиента (как после старого кода): повторная отправка его сбрасывает.
	must(repo.db.Model(&MarkingCode{}).Where("file_id = ? AND source_row = 6", a.ID).Update("cargo_accepted", true).Error)
	s2 := f.ship(client.ID, cargoA.ID, item(a.ID, 6, 2))
	check("строка 6 отправлена снова", a.ID, 0, map[int]path{5: {Shipped: 2, Accepted: 2}, 6: {Shipped: 2}},
		MarkingRowsProgress{Shipped: 2, Accepted: 1})
	must(repo.AcceptMarkingShipment(ctx, s2, cargoA.ID))
	check("строка 6 принята", a.ID, 0, map[int]path{5: {Shipped: 2, Accepted: 2}, 6: {Shipped: 2, Accepted: 2}},
		MarkingRowsProgress{Shipped: 2, Accepted: 2})

	// Строка b:5 из 6 кодов: логисту A — 2, логисту B — 4.
	s3 := f.ship(client.ID, cargoA.ID, item(b.ID, 5, 2))
	s4 := f.ship(client.ID, cargoB.ID, item(b.ID, 5, 4))
	must(repo.AcceptMarkingShipment(ctx, s3, cargoA.ID))
	check("A принял, логист A", b.ID, cargoA.ID, map[int]path{5: {Shipped: 2, Accepted: 2}}, MarkingRowsProgress{Shipped: 1, Accepted: 1})
	check("A принял, логист B", b.ID, cargoB.ID, map[int]path{5: {Shipped: 4}}, MarkingRowsProgress{Shipped: 1})
	check("A принял, все коды", b.ID, 0, map[int]path{5: {Shipped: 6, Accepted: 2}}, MarkingRowsProgress{Shipped: 1, AcceptedPart: 1})

	must(repo.AcceptMarkingImporterShipment(ctx, f.shipImporter(cargoA.ID, importer.ID, item(b.ID, 5, 2)), importer.ID))
	check("A — у импортёра, логист A", b.ID, cargoA.ID, map[int]path{5: {Shipped: 2, Accepted: 2, Importer: 2}},
		MarkingRowsProgress{Shipped: 1, Accepted: 1, Importer: 1})
	check("A — у импортёра, логист B", b.ID, cargoB.ID, map[int]path{5: {Shipped: 4}}, MarkingRowsProgress{Shipped: 1})
	check("A — у импортёра, все коды", b.ID, 0, map[int]path{5: {Shipped: 6, Accepted: 2, Importer: 2}},
		MarkingRowsProgress{Shipped: 1, AcceptedPart: 1, ImporterPart: 1})

	must(repo.AcceptMarkingShipment(ctx, s4, cargoB.ID))
	check("B принял, логист B", b.ID, cargoB.ID, map[int]path{5: {Shipped: 4, Accepted: 4}}, MarkingRowsProgress{Shipped: 1, Accepted: 1})
	check("B принял, все коды", b.ID, 0, map[int]path{5: {Shipped: 6, Accepted: 6, Importer: 2}},
		MarkingRowsProgress{Shipped: 1, Accepted: 1, ImporterPart: 1})

	// Передача, принятая старым кодом (до 000096) целиком: status accepted, у кодов cargo_accepted false — приняты.
	c := f.order(client.ID, true, map[int]int{5: 3})
	s5 := f.ship(client.ID, cargoB.ID, item(c.ID, 5, 3))
	must(repo.db.Exec(`UPDATE marking_shipments SET status = 'accepted', decided_at = now() WHERE id = ?`, s5).Error)
	if got := f.cargoAccepted(c.ID, 5); !slices.Equal(got, []bool{false, false, false}) {
		t.Errorf("cargo_accepted передачи старого кода: %v", got)
	}
	check("принято старым кодом, логист B", c.ID, cargoB.ID, map[int]path{5: {Shipped: 3, Accepted: 3}},
		MarkingRowsProgress{Shipped: 1, Accepted: 1})
	check("принято старым кодом, все коды", c.ID, 0, map[int]path{5: {Shipped: 3, Accepted: 3}},
		MarkingRowsProgress{Shipped: 1, Accepted: 1})
}
