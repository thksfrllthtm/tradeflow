package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"reflect"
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
				// Удалённые заказы и коды остались складу администратора (миграция 000112).
				`DELETE FROM marking_deleted_files WHERE file_id IN (SELECT file_id FROM marking_written_codes WHERE position(@suffix IN code) > 0)`,
				`DELETE FROM marking_writeoffs WHERE file_id IN (SELECT file_id FROM marking_written_codes WHERE position(@suffix IN code) > 0)`,
				`DELETE FROM marking_written_codes WHERE position(@suffix IN code) > 0`,
				`DELETE FROM users WHERE id IN @ids`,
			} {
				if err := db.Exec(sql, map[string]any{"ids": f.users, "suffix": f.suffix}).Error; err != nil {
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
	t.Cleanup(func() {
		tx.Rollback()
		if sqlDB, err := base.db.DB(); err == nil {
			sqlDB.Close() // иначе соединения тестов копятся до конца пакета
		}
	})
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

// setApplied — таблица заказа: строка 5 с отметкой «Коды нанесены» или без неё.
func (f *shipmentsFixture) setApplied(id int64, applied bool) {
	f.t.Helper()
	table := JSON(fmt.Sprintf(`[{"sourceRow":5,"applied":%v},{"sourceRow":6}]`, applied))
	if err := f.repo.db.Model(&MarkingFile{}).Where("id = ?", id).Update("table_rows", table).Error; err != nil {
		f.t.Fatal(err)
	}
}

// setClient — клиент заказа (client_id).
func (f *shipmentsFixture) setClient(id, client int64) {
	f.t.Helper()
	if err := f.repo.db.Model(&MarkingFile{}).Where("id = ?", id).Update("client_id", client).Error; err != nil {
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
		!reflect.DeepEqual(snapshot, []MarkingShipmentItem{{FileID: a.ID, FileName: "заказ.xlsx", SourceRow: 5, Name: "Сапоги", Article: "A5", Sizes: "36-2", Count: 2, Status: MarkingShipmentSent}}) {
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

// Приёмка по строкам: принятая строка — коды cargo_accepted, сразу на складе карго, пока остальные ждут (передача
// sent, decided_at NULL); импортёру уходит, только когда решены все строки. Повтор решения строки —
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
	for _, source := range []int{5, 6} {
		if err := f.guarded(func() error {
			_, err := repo.CreateMarkingImporterShipment(ctx, cargo.ID, importer.ID, "", []MarkingShipmentItem{item(a.ID, source, 1)})
			return err
		}); !errors.Is(err, ErrMarkingCargoWaiting) {
			t.Errorf("импортёру строку %d, пока ждут другие: %v", source, err)
		}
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
	toImp := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 2))
	if got := f.toImporter(a.ID, 5); !slices.Equal(got, []int64{toImp, toImp}) {
		t.Errorf("строка 5 импортёру: %v", got)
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

// «Коды нанесены» в списке: строка с отметкой; без отметки — только когда у логистики все её коды (отправлены до появления
// отметки), часть кодов или ни одного — нет.
func TestMarkingRowsAppliedShipped(t *testing.T) {
	f := newShipmentsFixture(t)
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "Карго", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 2, 6: 2, 7: 1, 8: 1})
	if err := f.repo.db.Model(&MarkingFile{}).Where("id = ?", a.ID).Updates(map[string]any{"received_count": 4, "table_rows": JSON(
		`[{"sourceRow":5,"stage":"received"},{"sourceRow":6,"stage":"received"},{"sourceRow":7,"stage":"received"},{"sourceRow":8,"stage":"received","applied":true},{"sourceRow":9,"stage":"rejected"}]`)}).Error; err != nil {
		t.Fatal(err)
	}
	check := func(name string, want int) {
		t.Helper()
		if got, err := f.repo.MarkingRowsApplied(f.ctx, []int64{a.ID}); err != nil || got[a.ID] != want {
			t.Errorf("%s: %v, %v; ждали %d", name, got, err, want)
		}
	}
	check("до отправки", 1)
	f.ship(client.ID, cargo.ID, item(a.ID, 5, 2), item(a.ID, 6, 1))
	check("строка 5 ушла целиком, 6 — частью", 2)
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
			if got, err := repo.MarkingCodePaths(ctx, id, 0); err != nil || got == nil || !maps.Equal(pathCounts(got), want) {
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
	must(repo.AcceptMarkingImporterShipment(ctx, whole, importer.ID, 0, nil, ""))
	must(repo.RejectMarkingImporterShipment(ctx, f.shipImporter(cargo.ID, importer.ID, item(a.ID, 6, 1)), importer.ID, 0, "брак"))
	check("строка 5 у импортёра, передача строки 6 отклонена",
		map[int]path{5: {Shipped: 3, Accepted: 3, Importer: 3}, 6: {Shipped: 1, Accepted: 1}},
		map[int64]MarkingRowsProgress{a.ID: {Shipped: 1, ShippedPart: 1, Accepted: 1, AcceptedPart: 1, Importer: 1}})
	part := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 6, 1))
	must(repo.AcceptMarkingImporterShipment(ctx, part, importer.ID, 0, nil, ""))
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
		{"удаление заказа", func(id int64) error { return repo.DeleteMarkingFile(ctx, id, 0, 0) }},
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

// Удаление карго (принятое им — уже у импортёра: иначе не удалить): его передачи, ждущие приёмки, отклонены с причиной
// «Карго удалён», коды вернулись на склад; принятые
// и отклонённые — у наследника с прежним статусом и кодами. Во всех его передачах — его имя (без имени — email), а не
// имя наследника; удаление самого наследника сохранённое имя не перезаписывает. Удаление отправителя — поставщика, чей
// заказ дальше ведёт клиент (иначе с кодами не удалить): его передачи — у наследника, ждущая остаётся ждать.
func TestDeleteUserMarkingShipments(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	heir, heir2 := f.user("heir", "Наследник", RoleAdmin), f.user("heir2", "Второй наследник", RoleAdmin)
	supplier, client := f.user("supplier", "", RoleSupplier), f.user("client", "", RoleClient)
	cargo, cargo2 := f.user("cargo", "Урумчи Логистик", RoleCargo), f.user("cargo2", "", RoleCargo)
	a := f.order(supplier.ID, true, map[int]int{5: 4, 6: 1})
	f.setClient(a.ID, client.ID)
	accepted := f.ship(supplier.ID, cargo.ID, item(a.ID, 5, 1))
	if err := repo.AcceptMarkingShipment(ctx, accepted, cargo.ID); err != nil {
		t.Fatal(err)
	}
	importer := f.user("importer", "", RoleImporter)
	if err := repo.AcceptMarkingImporterShipment(ctx, f.shipImporter(cargo.ID, importer.ID, item(a.ID, 5, 1)), importer.ID, 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	waiting := f.ship(supplier.ID, cargo.ID, item(a.ID, 5, 2))
	rejected := f.ship(supplier.ID, cargo.ID, item(a.ID, 6, 1))
	if err := repo.RejectMarkingShipment(ctx, rejected, cargo.ID, "брак"); err != nil {
		t.Fatal(err)
	}
	elsewhere := f.ship(supplier.ID, cargo2.ID, item(a.ID, 5, 1))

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
	if list, err := repo.MarkingShipments(ctx, supplier.ID, false); err != nil || len(list) != 4 || list[0].ID != elsewhere || list[0].CargoName != cargo2.Email ||
		list[1].CargoName != "Урумчи Логистик" || list[1].ID != rejected {
		t.Errorf("список поставщика: %+v, %v", list, err)
	}
	rows, err := repo.MarkingStock(ctx, supplier.ID)
	if err != nil || len(rows) != 2 || rows[0].SourceRow != 5 || rows[0].Stock != 2 || rows[0].Sent != 1 || rows[0].Accepted != 1 {
		t.Errorf("склад: %+v, %v", rows, err)
	}

	if _, err := repo.DeleteUser(ctx, supplier.ID, heir.ID); err != nil {
		t.Fatalf("удаление поставщика: %v", err)
	}
	for _, id := range []int64{accepted, waiting, rejected, elsewhere} {
		// Отправитель — по-прежнему поставщик (без имени — email), а не наследник.
		if got := f.shipment(id); got.ClientID != heir.ID || got.ClientName != supplier.Email {
			t.Errorf("передача %d поставщика: %+v", id, got)
		}
	}
	if got := f.shipment(elsewhere); got.Status != MarkingShipmentSent {
		t.Errorf("ждущая приёмки другим карго после удаления поставщика: %+v", got)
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
		if got := f.shipment(id); got.ClientID != heir2.ID || got.CargoID != heir2.ID || got.ClientName != supplier.Email {
			t.Errorf("передача %d после удаления наследника: %+v", id, got)
		}
	}
}

// Два клиента с одинаковым ключом запроса, обоих удаляет один администратор: оба удаления проходят (ключи у наследника
// не сталкиваются по уникальному индексу), передачи — у наследника, ключи — NULL. Передачи приняты: со ждущими клиента
// не удалить.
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
		if err := f.repo.AcceptMarkingShipment(f.ctx, id, cargo.ID); err != nil {
			t.Fatal(err)
		}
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
	update(client.ID, map[string]any{"disabled_at": nil})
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
// до него — проходит, а возврат отказан (ErrMarkingCodesShipped).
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
		case errs[1] == nil:
			if got := f.shipped(returned.ID, 5); slices.Contains(got, 0) || !errors.Is(errs[0], ErrMarkingCodesShipped) {
				t.Errorf("передача до возврата: %v, возврат: %v", got, errs[0])
			}
		case errs[0] != nil:
			t.Fatalf("возврат: %v", errs[0])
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

// Удаление поставщика (заказы дальше ведёт их клиент: иначе с кодами не удалить) одновременно с его передачей из двух
// заказов — без взаимной блокировки: удаление проходит, передача либо успела (и перешла к наследнику), либо не создана;
// заказы — у наследника. Строка заказа a перезаписана после b — UPDATE без блокировки по id обходил бы их в порядке b, a, а передача берёт a, b.
func TestDeleteUserConcurrentShipment(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	heir, cargo, client := f.user("heir", "", RoleAdmin), f.user("cargo", "", RoleCargo), f.user("client", "", RoleClient)
	for i := range 20 {
		supplier := f.user(fmt.Sprintf("supplier%d", i), "", RoleSupplier)
		a := f.order(supplier.ID, true, map[int]int{5: 2})
		b := f.order(supplier.ID, true, map[int]int{5: 2})
		f.setClient(a.ID, client.ID)
		f.setClient(b.ID, client.ID)
		f.setOpened(a.ID, true)
		var created int64
		errs := together(t,
			func() error { _, err := f.repo.DeleteUser(f.ctx, supplier.ID, heir.ID); return err },
			func() (err error) {
				created, err = f.repo.CreateMarkingShipment(f.ctx, supplier.ID, cargo.ID, "", []MarkingShipmentItem{item(b.ID, 5, 1), item(a.ID, 5, 1)})
				return err
			})
		if errs[0] != nil || deadlocked(errs[1]) {
			t.Fatalf("удаление поставщика и передача: %v", errs)
		}
		if errs[1] == nil {
			if got := f.shipment(created); got.ClientID != heir.ID {
				t.Errorf("передача удалённого поставщика: %+v", got)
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

// Список передач логиста: ждущие приёмки — раньше решённых, внутри — новые сверху; у клиента — просто новые сверху.
func TestMarkingShipmentsWaitingFirst(t *testing.T) {
	f := newShipmentsFixture(t)
	client, cargo := f.user("client", "", RoleClient).ID, f.user("cargo", "", RoleCargo).ID
	o := f.order(client, true, map[int]int{5: 4})
	var ids [4]int64
	for i := range ids {
		ids[i] = f.ship(client, cargo, item(o.ID, 5, 1))
	}
	for _, id := range []int64{ids[1], ids[3]} {
		if err := f.repo.AcceptMarkingShipment(f.ctx, id, cargo); err != nil {
			t.Fatal(err)
		}
	}
	for isCargo, want := range map[bool][]int64{true: {ids[2], ids[0], ids[3], ids[1]}, false: {ids[3], ids[2], ids[1], ids[0]}} {
		user := client
		if isCargo {
			user = cargo
		}
		list, err := f.repo.MarkingShipments(f.ctx, user, isCargo)
		got := []int64{}
		for _, shipment := range list {
			got = append(got, shipment.ID)
		}
		if err != nil || !slices.Equal(got, want) {
			t.Errorf("логист %v: %v, %v; ждали %v", isCargo, got, err, want)
		}
	}
}

// Коробки и клиент заказов для передач логиста: клиент — как ClientName списка файлов; номер строки и «Коробок» — по
// строке, один sourceRow дважды — последняя; заказ без строк — одной строкой, заказа нет — ничего.
func TestMarkingOrderBoxes(t *testing.T) {
	f := newShipmentsFixture(t)
	owner, client := f.user("supplier", "Поставщик", RoleSupplier).ID, f.user("client", "Клиент Алия", RoleClient)
	file := func(clientID *int64, table string) int64 {
		t.Helper()
		file := MarkingFile{Name: "заказ.xlsx", Sheets: JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: JSON(table), Remarks: JSON("[]"), CheckAI: JSON("{}"), CreatedBy: &owner, ClientID: clientID}
		if err := f.repo.CreateMarkingFile(f.ctx, &file); err != nil {
			t.Fatal(err)
		}
		return file.ID
	}
	a := file(&client.ID, `[{"sourceRow":5,"boxNo":1,"cells":{"boxes":{"value":"1"}}},{"sourceRow":5,"boxNo":15271,"cells":{"boxes":{"value":"2"}}},{"sourceRow":6,"cells":null}]`)
	empty, unset := file(&client.ID, `[]`), file(nil, `[{"sourceRow":5,"cells":{}}]`)
	got, err := f.repo.MarkingOrderBoxes(f.ctx, []int64{a, empty, unset, -1})
	want := []MarkingOrderBox{{a, "Клиент Алия", 5, 15271, "2"}, {a, "Клиент Алия", 6, 0, ""}, {empty, "Клиент Алия", 0, 0, ""}, {unset, "", 5, 0, ""}}
	if err != nil || !slices.Equal(got, want) {
		t.Errorf("%+v, %v; ждали %+v", got, err, want)
	}
	items, err := f.repo.MarkingFilesByID(f.ctx, []int64{a})
	if err != nil || len(items) != 1 || items[0].ClientName != got[0].ClientName {
		t.Errorf("клиент в списке файлов: %+v, %v", items, err)
	}
}

// Строки и коды логиста на настоящей базе. MarkingCargoShipments — передачи логиста по id без отклонённых целиком
// (частично отклонённая остаётся, решение строки — в items), fileID — только передачи со строками заказа; чужие — нет.
// MarkingRowsCodes, MarkingCodePaths и MarkingRowsProgress с cargoID — только коды его передач (код другого логиста и
// отклонённой строки — нет), «всего» у строки — тоже его коды в ней (2 его из 6 — строка целиком); cargoID 0 — по
// всем кодам, «всего» — все коды строки (2 из 6 — «частью»); коды, переданные им импортёру, в ходе работы остаются его и
// принятыми, а сами (MarkingRowsCodes) — пока импортёр их не принял; импортёру они видны, пока ждут его или приняты. MarkingFilesByID — строки списка заказов ids, новые сверху.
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
		if got, err := repo.MarkingCodePaths(ctx, fileID, cargo); err != nil || got == nil || !maps.Equal(pathCounts(got), want) {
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
	held := func(name string, user int64, want map[int][]string) {
		t.Helper()
		if got := codes(user, a.ID, 5, 6, 7, 8); !maps.EqualFunc(got, want, slices.Equal) {
			t.Errorf("%s: %v, ждали %v", name, got, want)
		}
	}
	mine := map[int][]string{5: a.codes[5][:2], 8: a.codes[8]}
	bill := f.shipImporter(cargoA.ID, importer.ID, item(a.ID, 5, 2))
	held("импортёр, накладная ждёт", importer.ID, map[int][]string{5: a.codes[5][:2]})
	held("логист A, накладная ждёт", cargoA.ID, mine)
	must(repo.RejectMarkingImporterShipment(ctx, bill, importer.ID, 0, "брак"))
	held("импортёр отклонил", importer.ID, map[int][]string{})
	held("логист A, импортёр отклонил", cargoA.ID, mine)
	must(repo.AcceptMarkingImporterShipment(ctx, f.shipImporter(cargoA.ID, importer.ID, item(a.ID, 5, 2)), importer.ID, 0, nil, ""))
	held("импортёр принял", importer.ID, map[int][]string{5: a.codes[5][:2]})
	held("логист A, импортёр принял", cargoA.ID, map[int][]string{8: a.codes[8]})
	held("логист B, импортёр принял у A", cargoB.ID, map[int][]string{5: a.codes[5][2:3]})
	paths("логист A после импортёра", a.ID, cargoA.ID, map[int]path{5: {Shipped: 2, Accepted: 2, Importer: 2}, 8: {Shipped: 2, Accepted: 2}})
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
		if got, err := repo.MarkingCodePaths(ctx, fileID, cargo); err != nil || !maps.Equal(pathCounts(got), wantPaths) {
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

	must(repo.AcceptMarkingImporterShipment(ctx, f.shipImporter(cargoA.ID, importer.ID, item(b.ID, 5, 2)), importer.ID, 0, nil, ""))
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

// Передачи заказа администратору на настоящей базе: все передачи со строками заказа (общая с другим заказом — тоже,
// items — весь снимок), в том числе отклонённые, любой логистике; передачи только с другим заказом нет; новые сверху —
// по created_at, при равенстве по id. Удалённая логистика — сохранённое имя. Нет передач или заказа — пусто, не nil.
func TestMarkingFileShipments(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, heir := f.user("client", "Клиент", RoleClient), f.user("heir", "Наследник", RoleAdmin)
	cargoA, cargoB := f.user("cargo-a", "Логист A", RoleCargo), f.user("cargo-b", "Логист B", RoleCargo)
	a, b := f.order(client.ID, true, map[int]int{5: 6, 6: 4}), f.order(client.ID, true, map[int]int{5: 4})
	idle := f.order(client.ID, true, map[int]int{5: 1})
	mixed := f.ship(client.ID, cargoA.ID, item(a.ID, 5, 2), item(b.ID, 5, 1))
	onlyB := f.ship(client.ID, cargoA.ID, item(b.ID, 5, 1))
	rejected := f.ship(client.ID, cargoB.ID, item(a.ID, 6, 1))
	last := f.ship(client.ID, cargoB.ID, item(a.ID, 6, 2))
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(repo.RejectMarkingShipment(ctx, rejected, cargoB.ID, "брак"))
	// Общая передача — самая новая по дате, хотя id у неё меньше; у остальных даты равны.
	created := time.Now().Add(-time.Hour)
	must(repo.db.Exec(`UPDATE marking_shipments SET created_at = ? WHERE id IN ?`, created, []int64{onlyB, rejected, last}).Error)

	list := func(file int64) []MarkingShipment {
		t.Helper()
		got, err := repo.MarkingFileShipments(ctx, file)
		if err != nil || got == nil {
			t.Fatalf("MarkingFileShipments(%d): %v, %v", file, got, err)
		}
		return got
	}
	for _, c := range []struct {
		name string
		file int64
		want []int64
	}{
		{"заказ a", a.ID, []int64{mixed, last, rejected}},
		{"заказ b", b.ID, []int64{mixed, onlyB}},
		{"без передач", idle.ID, []int64{}},
		{"заказа нет", 1 << 40, []int64{}},
	} {
		ids := []int64{}
		for _, shipment := range list(c.file) {
			ids = append(ids, shipment.ID)
		}
		if !slices.Equal(ids, c.want) {
			t.Errorf("%s: %v, ждали %v", c.name, ids, c.want)
		}
	}
	got := list(a.ID)
	if got[0].Status != MarkingShipmentSent || got[0].ClientName != "Клиент" || got[0].CargoID != cargoA.ID || got[0].CargoName != "Логист A" ||
		got[0].CargoDeleted || got[0].CodeCount != 3 {
		t.Errorf("общая передача: %+v", got[0])
	}
	var items []MarkingShipmentItem
	must(json.Unmarshal(got[0].Items, &items))
	if len(items) != 2 || items[0].FileID != a.ID || items[1].FileID != b.ID {
		t.Errorf("снимок общей передачи: %+v", items)
	}
	if got[2].Status != MarkingShipmentRejected || got[2].Note != "брак" || got[2].DecidedAt == nil {
		t.Errorf("отклонённая: %+v", got[2])
	}

	if _, err := repo.DeleteUser(ctx, cargoA.ID, heir.ID); err != nil {
		t.Fatalf("удаление логистики: %v", err)
	}
	if got := list(a.ID); len(got) != 3 || !got[0].CargoDeleted || got[0].CargoName != "Логист A" || got[0].Status != MarkingShipmentRejected ||
		got[1].CargoDeleted || got[1].CargoName != "Логист B" {
		t.Errorf("после удаления логистики: %+v", got)
	}
}

// shipmentRows — снимок items передачи id по позициям: «строка:count:status» (заказ — по порядку в ids, с 0).
func (f *shipmentsFixture) shipmentRows(id int64, ids ...int64) []string {
	f.t.Helper()
	out := []string{}
	for _, item := range f.shipmentItems(id) {
		out = append(out, fmt.Sprintf("%d/%d:%d:%s", slices.Index(ids, item.FileID), item.SourceRow, item.Count, item.Status))
	}
	return out
}

// shipmentState — передача id (статус, code_count, снимок) и коды строк rows заказа fileID: запрос с ошибкой ничего
// не меняет.
func (f *shipmentsFixture) shipmentState(id, fileID int64, rows ...int) string {
	f.t.Helper()
	shipment := f.shipment(id)
	state := fmt.Sprintf("%s %d %s %v", shipment.Status, shipment.CodeCount, shipment.Items, shipment.DecidedAt)
	for _, row := range rows {
		state += fmt.Sprintf(" %d:%v", row, f.shipped(fileID, row))
	}
	return state
}

// Досылка в свою ждущую передачу: новая строка — новая позиция sent, ждущая строка — её count растёт (позиция одна), в
// одном запросе — и то и другое; коды — самые ранние свободные, code_count — плюс добавленное, передача — sent. Ничего
// не изменено: передачи нет или чужая — ErrNotFound; свободных кодов меньше (у любой позиции, чужой и закрытый заказ —
// 0) — *MarkingStockShortError; строка в передаче уже принята или отклонена — ErrMarkingShipmentRowDecided; передача
// уже решена — ErrMarkingShipmentDecided.
func TestAddMarkingShipmentItems(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, other := f.user("client", "", RoleClient), f.user("other", "", RoleClient)
	cargo := f.user("cargo", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 4, 6: 3, 7: 2, 8: 2})
	b := f.order(other.ID, true, map[int]int{5: 1})
	closed := f.order(client.ID, false, map[int]int{5: 1})
	s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 1))
	row := func(source int) []MarkingShipmentRow { return []MarkingShipmentRow{{FileID: a.ID, SourceRow: source}} }

	if err := repo.AddMarkingShipmentItems(ctx, s, client.ID, []MarkingShipmentItem{item(a.ID, 6, 2)}); err != nil {
		t.Fatal(err)
	}
	if got := f.shipped(a.ID, 6); !slices.Equal(got, []int64{s, s, 0}) {
		t.Errorf("коды новой строки 6: %v", got)
	}
	if got := f.shipment(s); got.Status != MarkingShipmentSent || got.CodeCount != 3 || got.DecidedAt != nil {
		t.Errorf("после новой строки: %+v", got)
	}
	if got := f.shipmentRows(s, a.ID); !slices.Equal(got, []string{"0/5:1:sent", "0/6:2:sent"}) {
		t.Errorf("снимок после новой строки: %v", got)
	}
	if items := f.shipmentItems(s); items[1].FileName != "заказ.xlsx" || items[1].Name != "Строка 6" || items[1].DecidedAt != nil {
		t.Errorf("позиция новой строки: %+v", items[1])
	}

	if err := repo.AddMarkingShipmentItems(ctx, s, client.ID, []MarkingShipmentItem{item(a.ID, 5, 2)}); err != nil {
		t.Fatal(err)
	}
	if got := f.shipped(a.ID, 5); !slices.Equal(got, []int64{s, s, s, 0}) {
		t.Errorf("коды ждущей строки 5: %v", got)
	}
	if got := f.shipment(s); got.Status != MarkingShipmentSent || got.CodeCount != 5 {
		t.Errorf("после досылки к строке 5: %+v", got)
	}
	if got := f.shipmentRows(s, a.ID); !slices.Equal(got, []string{"0/5:3:sent", "0/6:2:sent"}) {
		t.Errorf("снимок после досылки к строке 5: %v", got)
	}

	if err := repo.AddMarkingShipmentItems(ctx, s, client.ID, []MarkingShipmentItem{item(a.ID, 7, 1), item(a.ID, 5, 1)}); err != nil {
		t.Fatal(err)
	}
	if five, seven := f.shipped(a.ID, 5), f.shipped(a.ID, 7); !slices.Equal(five, []int64{s, s, s, s}) || !slices.Equal(seven, []int64{s, 0}) {
		t.Errorf("коды после двух позиций: %v %v", five, seven)
	}
	if got := f.shipment(s); got.Status != MarkingShipmentSent || got.CodeCount != 7 {
		t.Errorf("после двух позиций: %+v", got)
	}
	if got := f.shipmentRows(s, a.ID); !slices.Equal(got, []string{"0/5:4:sent", "0/6:2:sent", "0/7:1:sent"}) {
		t.Errorf("снимок после двух позиций: %v", got)
	}

	failed := func(name string, id, clientID int64, items []MarkingShipmentItem, want error, short []MarkingStockShort) {
		t.Helper()
		before, closedCodes, foreign := f.shipmentState(s, a.ID, 5, 6, 7, 8), f.shipped(closed.ID, 5), f.shipped(b.ID, 5)
		err := f.guarded(func() error { return repo.AddMarkingShipmentItems(ctx, id, clientID, items) })
		if !errors.Is(err, want) {
			t.Errorf("%s: %v, ждали %v", name, err, want)
		}
		var got *MarkingStockShortError
		if short != nil && (!errors.As(err, &got) || !slices.Equal(got.Short, short)) {
			t.Errorf("%s: нехватка %+v", name, got)
		}
		if after := f.shipmentState(s, a.ID, 5, 6, 7, 8); after != before || !slices.Equal(f.shipped(closed.ID, 5), closedCodes) ||
			!slices.Equal(f.shipped(b.ID, 5), foreign) {
			t.Errorf("%s: изменено\nбыло  %s\nстало %s", name, before, after)
		}
	}
	failed("чужая передача", s, other.ID, []MarkingShipmentItem{item(a.ID, 8, 1)}, ErrNotFound, nil)
	failed("нет передачи", -1, client.ID, []MarkingShipmentItem{item(a.ID, 8, 1)}, ErrNotFound, nil)
	failed("свободных меньше", s, client.ID, []MarkingShipmentItem{item(a.ID, 6, 2)}, ErrMarkingStockShort, []MarkingStockShort{{a.ID, 6, 1}})
	failed("второй позиции не хватает", s, client.ID, []MarkingShipmentItem{item(a.ID, 8, 1), item(a.ID, 7, 2)}, ErrMarkingStockShort,
		[]MarkingStockShort{{a.ID, 7, 1}})
	failed("чужой заказ", s, client.ID, []MarkingShipmentItem{item(b.ID, 5, 1)}, ErrMarkingStockShort, []MarkingStockShort{{b.ID, 5, 0}})
	failed("заказ не открыт", s, client.ID, []MarkingShipmentItem{item(closed.ID, 5, 1)}, ErrMarkingStockShort, []MarkingStockShort{{closed.ID, 5, 0}})

	// Принятая и отклонённая строки этой передачи — уже не дослать (у строки 6 есть свободный код, у 7 — оба).
	if err := repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, row(6), true, ""); err != nil {
		t.Fatal(err)
	}
	if err := repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, row(7), false, "брак"); err != nil {
		t.Fatal(err)
	}
	failed("строка принята", s, client.ID, []MarkingShipmentItem{item(a.ID, 6, 1)}, ErrMarkingShipmentRowDecided, nil)
	failed("строка отклонена", s, client.ID, []MarkingShipmentItem{item(a.ID, 7, 1)}, ErrMarkingShipmentRowDecided, nil)
	failed("новая вместе с принятой", s, client.ID, []MarkingShipmentItem{item(a.ID, 8, 1), item(a.ID, 6, 1)}, ErrMarkingShipmentRowDecided, nil)

	// Решённая целиком передача — ErrMarkingShipmentDecided, хотя строки 8 в ней нет и коды есть.
	if err := repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, nil, true, ""); err != nil {
		t.Fatal(err)
	}
	failed("передача решена", s, client.ID, []MarkingShipmentItem{item(a.ID, 8, 1)}, ErrMarkingShipmentDecided, nil)
	if got := f.shipment(s); got.Status != MarkingShipmentAccepted || got.CodeCount != 7 {
		t.Errorf("решённая: %+v", got)
	}
}

// Отзыв ждущих строк своей передачи: коды — на склад (shipment_id NULL), позиции удаляются из снимка, code_count — минус
// их count; пока ждёт хоть одна строка — sent, остались только решённые — передача решена (accepted с принятой строкой,
// decided_at). Ничего не изменено: передачи нет или чужая — ErrNotFound, строки нет в передаче (в том числе вместе с
// ждущей) — ErrMarkingShipmentRowMissing, строка уже решена (в том числе вместе с ждущей) — ErrMarkingShipmentRowDecided,
// передача решена — ErrMarkingShipmentDecided. Отозванную строку можно отправить заново.
func TestRecallMarkingShipmentRows(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, other := f.user("client", "", RoleClient), f.user("other", "", RoleClient)
	cargo := f.user("cargo", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 3, 6: 2, 7: 1})
	b := f.order(client.ID, true, map[int]int{5: 1})
	s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 2), item(a.ID, 6, 2), item(a.ID, 7, 1))
	rows := func(pairs ...[2]int64) []MarkingShipmentRow {
		out := []MarkingShipmentRow{}
		for _, p := range pairs {
			out = append(out, MarkingShipmentRow{FileID: p[0], SourceRow: int(p[1])})
		}
		return out
	}
	r5, r6, r7, r8 := [2]int64{a.ID, 5}, [2]int64{a.ID, 6}, [2]int64{a.ID, 7}, [2]int64{a.ID, 8}

	failed := func(name string, id, clientID int64, list []MarkingShipmentRow, want error) {
		t.Helper()
		before := f.shipmentState(s, a.ID, 5, 6, 7)
		var deleted bool
		err := f.guarded(func() (err error) { deleted, err = repo.RecallMarkingShipmentRows(ctx, id, clientID, list); return err })
		if !errors.Is(err, want) || deleted {
			t.Errorf("%s: %v (удалена %v), ждали %v", name, err, deleted, want)
		}
		if after := f.shipmentState(s, a.ID, 5, 6, 7); after != before {
			t.Errorf("%s: изменено\nбыло  %s\nстало %s", name, before, after)
		}
	}
	failed("чужая", s, other.ID, rows(r5), ErrNotFound)
	failed("нет передачи", -1, client.ID, rows(r5), ErrNotFound)
	failed("строки нет", s, client.ID, rows(r8), ErrMarkingShipmentRowMissing)
	failed("строка другого заказа", s, client.ID, rows([2]int64{b.ID, 5}), ErrMarkingShipmentRowMissing)
	failed("ждущая вместе с отсутствующей", s, client.ID, rows(r5, r8), ErrMarkingShipmentRowMissing)

	if err := repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, rows(r6), true, ""); err != nil {
		t.Fatal(err)
	}
	failed("принятая", s, client.ID, rows(r6), ErrMarkingShipmentRowDecided)
	failed("ждущая вместе с принятой", s, client.ID, rows(r5, r6), ErrMarkingShipmentRowDecided)

	deleted, err := repo.RecallMarkingShipmentRows(ctx, s, client.ID, rows(r5))
	if err != nil || deleted {
		t.Fatalf("отзыв строки 5: %v, удалена %v", err, deleted)
	}
	if got := f.shipped(a.ID, 5); !slices.Equal(got, []int64{0, 0, 0}) {
		t.Errorf("коды строки 5 не вернулись: %v", got)
	}
	if got := f.shipment(s); got.Status != MarkingShipmentSent || got.CodeCount != 3 || got.DecidedAt != nil {
		t.Errorf("после отзыва строки 5: %+v", got)
	}
	if got := f.shipmentRows(s, a.ID); !slices.Equal(got, []string{"0/6:2:accepted", "0/7:1:sent"}) {
		t.Errorf("снимок после отзыва строки 5: %v", got)
	}

	// Последняя ждущая — передача решена: осталась только принятая строка 6, она у логиста.
	if deleted, err := repo.RecallMarkingShipmentRows(ctx, s, client.ID, rows(r7)); err != nil || deleted {
		t.Fatalf("отзыв строки 7: %v, удалена %v", err, deleted)
	}
	got := f.shipment(s)
	if got.Status != MarkingShipmentAccepted || got.DecidedAt == nil || got.Note != "" || got.CodeCount != 2 {
		t.Errorf("остались решённые: %+v", got)
	}
	if rest := f.shipmentRows(s, a.ID); !slices.Equal(rest, []string{"0/6:2:accepted"}) {
		t.Errorf("снимок решённой: %v", rest)
	}
	if seven, six := f.shipped(a.ID, 7), f.shipped(a.ID, 6); !slices.Equal(seven, []int64{0}) || !slices.Equal(six, []int64{s, s}) ||
		!slices.Equal(f.cargoAccepted(a.ID, 6), []bool{true, true}) {
		t.Errorf("коды: 7 %v, 6 %v", seven, six)
	}
	failed("передача решена", s, client.ID, rows(r6), ErrMarkingShipmentDecided)

	// Отозванные строки снова на складе: уходят новой передачей.
	again := f.ship(client.ID, cargo.ID, item(a.ID, 5, 3), item(a.ID, 7, 1))
	if five, seven := f.shipped(a.ID, 5), f.shipped(a.ID, 7); !slices.Equal(five, []int64{again, again, again}) || !slices.Equal(seven, []int64{again}) {
		t.Errorf("повторная отправка: %v %v", five, seven)
	}
}

// Отзыв последних строк передачи удаляет её (deleted, MarkingShipment — ErrNotFound, у клиента её нет в списке), коды —
// на склад; несколько строк — одним запросом. Отозванную строку можно дослать обратно в ждущую передачу.
func TestRecallMarkingShipmentRowsDeletes(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 2, 6: 1})
	r5, r6 := MarkingShipmentRow{FileID: a.ID, SourceRow: 5}, MarkingShipmentRow{FileID: a.ID, SourceRow: 6}

	for name, tc := range map[string]struct {
		items []MarkingShipmentItem
		rows  []MarkingShipmentRow
	}{
		"одна строка": {[]MarkingShipmentItem{item(a.ID, 5, 2)}, []MarkingShipmentRow{r5}},
		"обе строки":  {[]MarkingShipmentItem{item(a.ID, 5, 1), item(a.ID, 6, 1)}, []MarkingShipmentRow{r6, r5}},
	} {
		s := f.ship(client.ID, cargo.ID, tc.items...)
		deleted, err := repo.RecallMarkingShipmentRows(ctx, s, client.ID, tc.rows)
		if err != nil || !deleted {
			t.Fatalf("%s: %v, удалена %v", name, err, deleted)
		}
		if _, err := repo.MarkingShipment(ctx, s); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: передача осталась: %v", name, err)
		}
		if five, six := f.shipped(a.ID, 5), f.shipped(a.ID, 6); !slices.Equal(five, []int64{0, 0}) || !slices.Equal(six, []int64{0}) {
			t.Errorf("%s: коды не вернулись: %v %v", name, five, six)
		}
		if list, err := repo.MarkingShipments(ctx, client.ID, false); err != nil || len(list) != 0 {
			t.Errorf("%s: передачи клиента %+v, %v", name, list, err)
		}
	}

	s := f.ship(client.ID, cargo.ID, item(a.ID, 6, 1), item(a.ID, 5, 1))
	if deleted, err := repo.RecallMarkingShipmentRows(ctx, s, client.ID, []MarkingShipmentRow{r5}); err != nil || deleted {
		t.Fatalf("отзыв строки 5: %v, удалена %v", err, deleted)
	}
	if err := repo.AddMarkingShipmentItems(ctx, s, client.ID, []MarkingShipmentItem{item(a.ID, 5, 2)}); err != nil {
		t.Fatalf("досылка отозванной строки: %v", err)
	}
	if got := f.shipped(a.ID, 5); !slices.Equal(got, []int64{s, s}) {
		t.Errorf("коды строки 5 после досылки: %v", got)
	}
	if got := f.shipment(s); got.Status != MarkingShipmentSent || got.CodeCount != 3 {
		t.Errorf("после досылки: %+v", got)
	}
	if got := f.shipmentRows(s, a.ID); !slices.Equal(got, []string{"0/6:1:sent", "0/5:2:sent"}) {
		t.Errorf("снимок после досылки: %v", got)
	}
}

// Остались только отклонённые строки — передача rejected, причина — последнего отказа, decided_at; code_count — минус
// отозванное (коды отклонённых уже на складе).
func TestRecallMarkingShipmentRowsRejectedRest(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 1, 6: 1, 7: 1})
	s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 1), item(a.ID, 6, 1), item(a.ID, 7, 1))
	if err := repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, []MarkingShipmentRow{{FileID: a.ID, SourceRow: 5}}, false, "брак"); err != nil {
		t.Fatal(err)
	}
	if err := repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, []MarkingShipmentRow{{FileID: a.ID, SourceRow: 6}}, false, "нет коробки"); err != nil {
		t.Fatal(err)
	}
	if deleted, err := repo.RecallMarkingShipmentRows(ctx, s, client.ID, []MarkingShipmentRow{{FileID: a.ID, SourceRow: 7}}); err != nil || deleted {
		t.Fatalf("отзыв строки 7: %v, удалена %v", err, deleted)
	}
	got := f.shipment(s)
	if got.Status != MarkingShipmentRejected || got.Note != "нет коробки" || got.DecidedAt == nil || got.CodeCount != 2 || got.RejectedBySystem {
		t.Errorf("остались отклонённые: %+v", got)
	}
	if rows := f.shipmentRows(s, a.ID); !slices.Equal(rows, []string{"0/5:1:rejected", "0/6:1:rejected"}) {
		t.Errorf("снимок: %v", rows)
	}
	if got := f.shipped(a.ID, 7); !slices.Equal(got, []int64{0}) {
		t.Errorf("коды строки 7: %v", got)
	}
}

// Одновременно клиент отзывает строку, а логист её принимает: проходит ровно один, второй — «строки нет»
// (ErrMarkingShipmentRowMissing) или «уже решена» (ErrMarkingShipmentRowDecided); коды строки — либо все на складе без
// cargo_accepted, либо все в передаче и приняты; другая ждущая строка не тронута.
func TestRecallMarkingShipmentConcurrentAccept(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	for range 20 {
		o := f.order(client.ID, true, map[int]int{5: 2, 6: 1})
		s := f.ship(client.ID, cargo.ID, item(o.ID, 5, 2), item(o.ID, 6, 1))
		row := []MarkingShipmentRow{{FileID: o.ID, SourceRow: 5}}
		errs := together(t,
			func() error { _, err := f.repo.RecallMarkingShipmentRows(f.ctx, s, client.ID, row); return err },
			func() error { return f.repo.DecideMarkingShipmentRows(f.ctx, s, cargo.ID, row, true, "") })
		five, accepted := f.shipped(o.ID, 5), f.cargoAccepted(o.ID, 5)
		switch {
		case errs[0] == nil && errors.Is(errs[1], ErrMarkingShipmentRowMissing):
			if !slices.Equal(five, []int64{0, 0}) || slices.Contains(accepted, true) {
				t.Errorf("отзыв первым: коды %v, приняты %v", five, accepted)
			}
		case errs[1] == nil && errors.Is(errs[0], ErrMarkingShipmentRowDecided):
			if !slices.Equal(five, []int64{s, s}) || !slices.Equal(accepted, []bool{true, true}) {
				t.Errorf("приёмка первой: коды %v, приняты %v", five, accepted)
			}
		default:
			t.Fatalf("ровно один должен пройти: отзыв %v, приёмка %v", errs[0], errs[1])
		}
		if six := f.shipped(o.ID, 6); !slices.Equal(six, []int64{s}) || f.shipment(s).Status != MarkingShipmentSent {
			t.Errorf("ждущая строка 6: %v, передача %+v", six, f.shipment(s))
		}
	}
}

// Сверка количества при решении логиста: Count строки совпал с позицией — решение проходит, не совпал —
// ErrMarkingShipmentRowChanged и ничего не изменено (в том числе вместе с верной строкой), 0 — без сверки; для
// приёмки и отклонения одинаково. Строки нет в передаче — ErrMarkingShipmentRowMissing, хоть Count и задан.
func TestDecideMarkingShipmentRowsCount(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	for _, tc := range []struct {
		name   string
		accept bool
		rows   []MarkingShipmentRow // FileID подставляется
		want   error
	}{
		{"принять, верный", true, []MarkingShipmentRow{{SourceRow: 5, Count: 2}}, nil},
		{"принять, неверный", true, []MarkingShipmentRow{{SourceRow: 5, Count: 1}}, ErrMarkingShipmentRowChanged},
		{"принять, без count", true, []MarkingShipmentRow{{SourceRow: 5}}, nil},
		{"принять, верная и неверная", true, []MarkingShipmentRow{{SourceRow: 6, Count: 1}, {SourceRow: 5, Count: 3}}, ErrMarkingShipmentRowChanged},
		{"отклонить, верный", false, []MarkingShipmentRow{{SourceRow: 5, Count: 2}}, nil},
		{"отклонить, неверный", false, []MarkingShipmentRow{{SourceRow: 5, Count: 3}}, ErrMarkingShipmentRowChanged},
		{"отклонить, без count", false, []MarkingShipmentRow{{SourceRow: 5}}, nil},
		{"строки нет, с count", true, []MarkingShipmentRow{{SourceRow: 8, Count: 2}}, ErrMarkingShipmentRowMissing},
	} {
		a := f.order(client.ID, true, map[int]int{5: 2, 6: 1})
		s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 2), item(a.ID, 6, 1))
		rows := slices.Clone(tc.rows)
		for i := range rows {
			rows[i].FileID = a.ID
		}
		before := f.shipmentState(s, a.ID, 5, 6)
		err := f.guarded(func() error { return repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, rows, tc.accept, "брак") })
		if !errors.Is(err, tc.want) {
			t.Errorf("%s: %v, ждали %v", tc.name, err, tc.want)
			continue
		}
		five, accepted := f.shipped(a.ID, 5), f.cargoAccepted(a.ID, 5)
		switch {
		case tc.want != nil:
			if after := f.shipmentState(s, a.ID, 5, 6); after != before || slices.Contains(accepted, true) {
				t.Errorf("%s: изменено\nбыло  %s\nстало %s", tc.name, before, after)
			}
		case tc.accept:
			if !slices.Equal(five, []int64{s, s}) || !slices.Equal(accepted, []bool{true, true}) ||
				!slices.Equal(f.shipmentRows(s, a.ID), []string{"0/5:2:accepted", "0/6:1:sent"}) {
				t.Errorf("%s: коды %v, приняты %v, снимок %v", tc.name, five, accepted, f.shipmentRows(s, a.ID))
			}
		default:
			if !slices.Equal(five, []int64{0, 0}) || !slices.Equal(f.shipmentRows(s, a.ID), []string{"0/5:2:rejected", "0/6:1:sent"}) {
				t.Errorf("%s: коды %v, снимок %v", tc.name, five, f.shipmentRows(s, a.ID))
			}
		}
	}
}

// Клиент дослал +1 в ждущую строку: приёмка со старым количеством — ErrMarkingShipmentRowChanged, ничего не изменено;
// с новым — приняты все три кода. Решённая строка с неверным количеством — «уже решена», а не «изменено».
func TestDecideMarkingShipmentRowsAfterAdd(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 4})
	s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 2))
	if err := repo.AddMarkingShipmentItems(ctx, s, client.ID, []MarkingShipmentItem{item(a.ID, 5, 1)}); err != nil {
		t.Fatal(err)
	}
	stale := []MarkingShipmentRow{{FileID: a.ID, SourceRow: 5, Count: 2}}
	before := f.shipmentState(s, a.ID, 5)
	if err := f.guarded(func() error { return repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, stale, true, "") }); !errors.Is(err, ErrMarkingShipmentRowChanged) {
		t.Errorf("старое количество: %v", err)
	}
	if after := f.shipmentState(s, a.ID, 5); after != before || slices.Contains(f.cargoAccepted(a.ID, 5), true) {
		t.Errorf("старое количество: изменено\nбыло  %s\nстало %s", before, after)
	}
	if err := repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, []MarkingShipmentRow{{FileID: a.ID, SourceRow: 5, Count: 3}}, true, ""); err != nil {
		t.Fatalf("новое количество: %v", err)
	}
	if got, accepted := f.shipped(a.ID, 5), f.cargoAccepted(a.ID, 5); !slices.Equal(got, []int64{s, s, s, 0}) || !slices.Equal(accepted, []bool{true, true, true, false}) {
		t.Errorf("коды %v, приняты %v", got, accepted)
	}
	if got := f.shipment(s); got.Status != MarkingShipmentAccepted || got.CodeCount != 3 {
		t.Errorf("передача: %+v", got)
	}
	// Порядок проверок: решённая строка с неверным количеством — ErrMarkingShipmentRowDecided.
	b := f.order(client.ID, true, map[int]int{5: 1, 6: 1})
	s2 := f.ship(client.ID, cargo.ID, item(b.ID, 5, 1), item(b.ID, 6, 1))
	if err := repo.DecideMarkingShipmentRows(ctx, s2, cargo.ID, []MarkingShipmentRow{{FileID: b.ID, SourceRow: 5, Count: 1}}, true, ""); err != nil {
		t.Fatal(err)
	}
	if err := f.guarded(func() error {
		return repo.DecideMarkingShipmentRows(ctx, s2, cargo.ID, []MarkingShipmentRow{{FileID: b.ID, SourceRow: 5, Count: 9}}, false, "брак")
	}); !errors.Is(err, ErrMarkingShipmentRowDecided) {
		t.Errorf("решённая строка с неверным количеством: %v", err)
	}
}

// Отзыв не сверяет Count: строка с любым count (больше и меньше настоящего) убирается целиком, коды — на склад.
func TestRecallMarkingShipmentRowsIgnoresCount(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 2, 6: 1, 7: 1})
	s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 2), item(a.ID, 6, 1), item(a.ID, 7, 1))
	if deleted, err := repo.RecallMarkingShipmentRows(ctx, s, client.ID, []MarkingShipmentRow{{FileID: a.ID, SourceRow: 5, Count: 9}, {FileID: a.ID, SourceRow: 6, Count: 1}}); err != nil || deleted {
		t.Fatalf("отзыв: %v, удалена %v", err, deleted)
	}
	if five, six := f.shipped(a.ID, 5), f.shipped(a.ID, 6); !slices.Equal(five, []int64{0, 0}) || !slices.Equal(six, []int64{0}) {
		t.Errorf("коды: %v %v", five, six)
	}
	if got := f.shipment(s); got.Status != MarkingShipmentSent || got.CodeCount != 1 || !slices.Equal(f.shipmentRows(s, a.ID), []string{"0/7:1:sent"}) {
		t.Errorf("после отзыва: %+v %v", got, f.shipmentRows(s, a.ID))
	}
}

// Одновременно клиент досылает +1 в ждущую строку, а логист принимает её с количеством, которое видел до досылки:
// либо приёмка первой (приняты 2 кода, досылка — «строка решена» или «передача решена»), либо досылка первой (3 кода
// ждут, приёмка — ErrMarkingShipmentRowChanged). В обоих случаях коды строки в передаче — ровно count позиции,
// code_count — сумма позиций, принятых кодов — 0 или ровно 2.
func TestAddMarkingShipmentConcurrentAccept(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	for range 20 {
		o := f.order(client.ID, true, map[int]int{5: 3, 6: 1})
		s := f.ship(client.ID, cargo.ID, item(o.ID, 5, 2), item(o.ID, 6, 1))
		errs := together(t,
			func() error {
				return f.repo.AddMarkingShipmentItems(f.ctx, s, client.ID, []MarkingShipmentItem{item(o.ID, 5, 1)})
			},
			func() error {
				return f.repo.DecideMarkingShipmentRows(f.ctx, s, cargo.ID, []MarkingShipmentRow{{FileID: o.ID, SourceRow: 5, Count: 2}}, true, "")
			})
		items := f.shipmentItems(s)
		inShipment, accepted := 0, 0
		flags := f.cargoAccepted(o.ID, 5)
		for i, id := range f.shipped(o.ID, 5) {
			if id == s {
				inShipment++
			}
			if flags[i] {
				accepted++
			}
		}
		switch {
		case errs[1] == nil && (errors.Is(errs[0], ErrMarkingShipmentRowDecided) || errors.Is(errs[0], ErrMarkingShipmentDecided)):
			if inShipment != 2 || accepted != 2 || !slices.Equal(f.shipmentRows(s, o.ID), []string{"0/5:2:accepted", "0/6:1:sent"}) {
				t.Errorf("приёмка первой: в передаче %d, принято %d, снимок %v", inShipment, accepted, f.shipmentRows(s, o.ID))
			}
		case errs[0] == nil && errors.Is(errs[1], ErrMarkingShipmentRowChanged):
			if inShipment != 3 || accepted != 0 || !slices.Equal(f.shipmentRows(s, o.ID), []string{"0/5:3:sent", "0/6:1:sent"}) {
				t.Errorf("досылка первой: в передаче %d, принято %d, снимок %v", inShipment, accepted, f.shipmentRows(s, o.ID))
			}
		default:
			t.Fatalf("ровно один должен пройти: досылка %v, приёмка %v", errs[0], errs[1])
		}
		total := 0
		for _, it := range items {
			total += it.Count
		}
		if got := f.shipment(s); got.CodeCount != total || got.Status != MarkingShipmentSent {
			t.Errorf("code_count %d, сумма позиций %d, статус %s", got.CodeCount, total, got.Status)
		}
	}
}

// codesState — где коды строк rows заказа fileID: передача клиента, cargo_accepted, передача импортёру.
func (f *shipmentsFixture) codesState(fileID int64, rows ...int) string {
	f.t.Helper()
	state := ""
	for _, row := range rows {
		state += fmt.Sprintf(" %d:%v%v%v", row, f.shipped(fileID, row), f.cargoAccepted(fileID, row), f.toImporter(fileID, row))
	}
	return state
}

// clientStock — склад клиента по строкам заказа fileID: [на складе, отправлены, у карго].
func (f *shipmentsFixture) clientStock(client, fileID int64) map[int][3]int {
	f.t.Helper()
	rows, err := f.repo.MarkingStock(f.ctx, client)
	if err != nil {
		f.t.Fatal(err)
	}
	out := map[int][3]int{}
	for _, row := range rows {
		if row.FileID == fileID {
			out[row.SourceRow] = [3]int{row.Stock, row.Sent, row.Accepted}
		}
	}
	return out
}

// pathCounts — paths без номеров накладных и держателя: их проверяет TestMarkingCodePathBills.
func pathCounts(paths map[int]MarkingRowCodePath) map[int]MarkingRowCodePath {
	out := make(map[int]MarkingRowCodePath, len(paths))
	for row, path := range paths {
		path.ImporterBills, path.ClientBills, path.Holder = "", "", ""
		out[row] = path
	}
	return out
}

// codePaths — MarkingCodePaths заказа fileID по всем кодам, без номеров накладных и держателя (pathCounts).
func (f *shipmentsFixture) codePaths(fileID int64) map[int]MarkingRowCodePath {
	f.t.Helper()
	paths, err := f.repo.MarkingCodePaths(f.ctx, fileID, 0)
	if err != nil {
		f.t.Fatal(err)
	}
	return pathCounts(paths)
}

// Номера накладных в группе — без повторов, по возрастанию как числа, через «, »; нет ни одной — "".
func TestMarkingBillNumbers(t *testing.T) {
	f := newShipmentsFixture(t)
	for where, want := range map[string]string{"": "9, 10, 100", "i.id < 100": "9, 10", "i.id < 0": ""} {
		var got string
		if err := f.repo.db.Raw(`SELECT ` + markingBillNumbers("i.id", where) + ` FROM (VALUES (100), (10), (9), (10), (NULL)) AS i(id)`).Scan(&got).Error; err != nil || got != want {
			t.Errorf("%q: %q, %v; ждали %q", where, got, err, want)
		}
	}
}

// Номера накладных и держатель в пути кодов: ImporterBills — ждущие и принятые накладные импортёрам (отклонённая — нет: коды из
// неё ушли), ClientBills — накладные клиенту, Holder — импортёры, принявшие коды, кроме закреплённого и автора заказа; ждущая
// накладная держателя не даёт. По кодам логиста — только его накладные.
func TestMarkingCodePathBills(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	client, cargo, cargo2 := f.user("client", "", RoleClient).ID, f.user("cargo", "", RoleCargo).ID, f.user("cargo2", "", RoleCargo).ID
	lead, other, third := f.user("lead", "Ведущий", RoleImporter).ID, f.user("other", "Второй", RoleImporter).ID, f.user("third", "Третий", RoleImporter).ID
	o := f.order(client, true, map[int]int{5: 6, 6: 1})
	f.setClient(o.ID, client)
	must(repo.db.Model(&MarkingFile{}).Where("id = ?", o.ID).Update("assignee_id", lead).Error)
	must(repo.AcceptMarkingShipment(ctx, f.ship(client, cargo, item(o.ID, 5, 5), item(o.ID, 6, 1)), cargo))
	must(repo.AcceptMarkingShipment(ctx, f.ship(client, cargo2, item(o.ID, 5, 1)), cargo2))
	bills := func(ids ...int64) string { return strings.Trim(strings.ReplaceAll(fmt.Sprint(ids), " ", ", "), "[]") }
	check := func(name string, cargoID int64, importerBills, clientBills, holder string) {
		t.Helper()
		paths, err := repo.MarkingCodePaths(ctx, o.ID, cargoID)
		must(err)
		if got := paths[5]; got.ImporterBills != importerBills || got.ClientBills != clientBills || got.Holder != holder {
			t.Errorf("%s: %q %q %q, ждали %q %q %q", name, got.ImporterBills, got.ClientBills, got.Holder, importerBills, clientBills, holder)
		}
		if got := paths[6]; got.ImporterBills != "" || got.ClientBills != "" || got.Holder != "" {
			t.Errorf("%s, строка 6: %+v", name, got)
		}
	}
	check("у логиста", 0, "", "", "")
	first, second := f.shipImporter(cargo, lead, item(o.ID, 5, 1)), f.shipImporter(cargo, other, item(o.ID, 5, 2))
	check("ждут", 0, bills(first, second), "", "")
	must(repo.AcceptMarkingImporterShipment(ctx, first, lead, 0, nil, ""))
	check("принял ведущий", 0, bills(first, second), "", "")
	must(repo.AcceptMarkingImporterShipment(ctx, second, other, 0, nil, ""))
	check("принял не ведущий", 0, bills(first, second), "", "Второй")
	refused := f.shipImporter(cargo, other, item(o.ID, 5, 1))
	must(repo.RejectMarkingImporterShipment(ctx, refused, other, 0, "нет"))
	check("отклонённая", 0, bills(first, second), "", "Второй")
	foreign := f.shipImporter(cargo2, third, item(o.ID, 5, 1))
	must(repo.AcceptMarkingImporterShipment(ctx, foreign, third, 0, nil, ""))
	check("все", 0, bills(first, second, foreign), "", "Второй, Третий")
	check("логист 1", cargo, bills(first, second), "", "Второй")
	check("логист 2", cargo2, bills(foreign), "", "Третий")

	f.operate(other, MarkingOperationCirculate, item(o.ID, 5, 2))
	one, two := f.handOver(other, item(o.ID, 5, 1)), f.handOver(other, item(o.ID, 5, 1))
	check("переданы клиенту", 0, bills(first, second, foreign), bills(one, two), "Второй, Третий")
	must(repo.RecallMarkingClientShipment(ctx, one, other))
	check("одну отозвали", 0, bills(first, second, foreign), bills(two), "Второй, Третий")

	must(repo.db.Model(&MarkingFile{}).Where("id = ?", o.ID).Updates(map[string]any{"assignee_id": nil, "created_by": third}).Error)
	check("автор — импортёр", 0, bills(first, second, foreign), bills(two), "Ведущий, Второй")

	stock, err := repo.MarkingCargoStock(ctx, cargo)
	must(err)
	waiting := f.shipImporter(cargo, third, item(o.ID, 5, 1))
	after, err := repo.MarkingCargoStock(ctx, cargo)
	must(err)
	if stock[0].SentBills != "" || stock[0].AcceptedBills != bills(first, second) || after[0].SentBills != bills(waiting) || after[0].AcceptedBills != bills(first, second) ||
		after[1].SentBills != "" || after[1].AcceptedBills != "" {
		t.Errorf("склад логиста: %+v, затем %+v", stock, after)
	}
}

// rowsOf — строки sources заказа fileID без Count.
func rowsOf(fileID int64, sources ...int) []MarkingShipmentRow {
	out := []MarkingShipmentRow{}
	for _, source := range sources {
		out = append(out, MarkingShipmentRow{FileID: fileID, SourceRow: source})
	}
	return out
}

// Приёмка с недостачей: ровно коды недостачи — на складе клиента, остальные коды строки — у карго; позиция — accepted с
// Missing, коробками и причиной, Count и code_count передачи прежние; другая ждущая строка не тронута. Ничего не
// изменено: коды не из этой передачи (другая передача, склад, чужая строка, повтор, пусто) или все коды строки, неверный
// Count — ErrMarkingShipmentRowChanged; чужая передача — ErrNotFound; строки нет — ErrMarkingShipmentRowMissing.
// Недостающие коды уходят новой накладной, склады и ход работы сходятся.
func TestAcceptMarkingShipmentMissing(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client := f.user("client", "", RoleClient)
	cargo, cargo2 := f.user("cargo", "", RoleCargo), f.user("cargo2", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 6, 6: 2})
	s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 4), item(a.ID, 6, 2))
	other := f.ship(client.ID, cargo.ID, item(a.ID, 5, 1))
	row := func(source, count int) MarkingShipmentRow {
		return MarkingShipmentRow{FileID: a.ID, SourceRow: source, Count: count}
	}
	short := func(source int, codes ...string) MarkingShipmentMissing {
		return MarkingShipmentMissing{FileID: a.ID, SourceRow: source, Boxes: []string{"1-003-002"}, Codes: codes}
	}
	five, six := a.codes[5], a.codes[6]

	for _, tc := range []struct {
		name    string
		cargo   int64
		rows    []MarkingShipmentRow
		missing []MarkingShipmentMissing
		want    error
	}{
		{"код другой передачи", cargo.ID, []MarkingShipmentRow{row(5, 4)}, []MarkingShipmentMissing{short(5, five[1], five[4])}, ErrMarkingShipmentRowChanged},
		{"код со склада", cargo.ID, []MarkingShipmentRow{row(5, 4)}, []MarkingShipmentMissing{short(5, five[5])}, ErrMarkingShipmentRowChanged},
		{"код другой строки", cargo.ID, []MarkingShipmentRow{row(5, 4)}, []MarkingShipmentMissing{short(5, six[0])}, ErrMarkingShipmentRowChanged},
		{"код дважды", cargo.ID, []MarkingShipmentRow{row(5, 4)}, []MarkingShipmentMissing{short(5, five[1], five[1])}, ErrMarkingShipmentRowChanged},
		{"без кодов", cargo.ID, []MarkingShipmentRow{row(5, 4)}, []MarkingShipmentMissing{short(5)}, ErrMarkingShipmentRowChanged},
		{"все коды строки", cargo.ID, []MarkingShipmentRow{row(5, 4)}, []MarkingShipmentMissing{short(5, five[:4]...)}, ErrMarkingShipmentRowChanged},
		{"неверный count", cargo.ID, []MarkingShipmentRow{row(5, 3)}, []MarkingShipmentMissing{short(5, five[1])}, ErrMarkingShipmentRowChanged},
		{"верная и неверная", cargo.ID, []MarkingShipmentRow{row(5, 4), row(6, 2)}, []MarkingShipmentMissing{short(5, five[1]), short(6, six...)}, ErrMarkingShipmentRowChanged},
		{"строки нет", cargo.ID, []MarkingShipmentRow{row(5, 4), row(7, 0)}, []MarkingShipmentMissing{short(5, five[1])}, ErrMarkingShipmentRowMissing},
		{"чужой карго", cargo2.ID, []MarkingShipmentRow{row(5, 4)}, []MarkingShipmentMissing{short(5, five[1])}, ErrNotFound},
	} {
		before := f.shipmentState(s, a.ID) + f.codesState(a.ID, 5, 6)
		err := f.guarded(func() error {
			return repo.AcceptMarkingShipmentMissing(ctx, s, tc.cargo, tc.rows, tc.missing, "нет коробки")
		})
		if !errors.Is(err, tc.want) {
			t.Errorf("%s: %v, ждали %v", tc.name, err, tc.want)
		}
		if after := f.shipmentState(s, a.ID) + f.codesState(a.ID, 5, 6); after != before {
			t.Errorf("%s: изменено\nбыло  %s\nстало %s", tc.name, before, after)
		}
	}

	if err := repo.AcceptMarkingShipmentMissing(ctx, s, cargo.ID, []MarkingShipmentRow{row(5, 4)},
		[]MarkingShipmentMissing{short(5, five[1], five[2])}, "нет коробки"); err != nil {
		t.Fatal(err)
	}
	if got, accepted := f.shipped(a.ID, 5), f.cargoAccepted(a.ID, 5); !slices.Equal(got, []int64{s, 0, 0, s, other, 0}) ||
		!slices.Equal(accepted, []bool{true, false, false, true, false, false}) {
		t.Errorf("коды строки 5: %v, приняты %v", got, accepted)
	}
	if got := f.shipment(s); got.Status != MarkingShipmentSent || got.CodeCount != 6 || got.DecidedAt != nil || got.Note != "" {
		t.Errorf("передача, строка 6 ждёт: %+v", got)
	}
	items := f.shipmentItems(s)
	if got := items[0]; got.Status != MarkingShipmentAccepted || got.Count != 4 || got.Missing != 2 || got.Note != "нет коробки" ||
		!slices.Equal(got.MissingBoxes, []string{"1-003-002"}) || got.DecidedAt == nil || got.BySystem {
		t.Errorf("позиция с недостачей: %+v", got)
	}
	if got := items[1]; got.Status != MarkingShipmentSent || got.Missing != 0 || got.MissingBoxes != nil || got.Note != "" || got.DecidedAt != nil {
		t.Errorf("ждущая позиция: %+v", got)
	}
	if err := f.guarded(func() error {
		return repo.AcceptMarkingShipmentMissing(ctx, s, cargo.ID, []MarkingShipmentRow{row(5, 0)}, []MarkingShipmentMissing{short(5, five[0])}, "ещё")
	}); !errors.Is(err, ErrMarkingShipmentRowDecided) {
		t.Errorf("повторная приёмка строки: %v", err)
	}
	if err := repo.AcceptMarkingShipment(ctx, s, cargo.ID); err != nil {
		t.Fatal(err)
	}
	if got := f.shipment(s); got.Status != MarkingShipmentAccepted || got.CodeCount != 6 || got.DecidedAt == nil || got.Note != "" {
		t.Errorf("принятая передача: %+v", got)
	}
	if got := f.shipmentItems(s)[0]; got.Missing != 2 || got.Note != "нет коробки" {
		t.Errorf("недостача после приёмки остального: %+v", got)
	}

	if got := f.clientStock(client.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {3, 1, 2}, 6: {0, 0, 2}}) {
		t.Errorf("склад клиента: %v", got)
	}
	if got := f.cargoStock(cargo.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {2, 0, 0}, 6: {2, 0, 0}}) {
		t.Errorf("склад карго: %v", got)
	}
	if got := f.codePaths(a.ID); !maps.Equal(got, map[int]MarkingRowCodePath{5: {Shipped: 3, Accepted: 2}, 6: {Shipped: 2, Accepted: 2}}) {
		t.Errorf("ход работы: %v", got)
	}

	// Недостающие коды (и последний со склада) — новой накладной.
	again := f.ship(client.ID, cargo.ID, item(a.ID, 5, 3))
	if got := f.shipped(a.ID, 5); !slices.Equal(got, []int64{s, again, again, s, other, again}) {
		t.Errorf("новая накладная: %v", got)
	}
	if err := repo.AcceptMarkingShipment(ctx, again, cargo.ID); err != nil {
		t.Fatal(err)
	}
	if got := f.clientStock(client.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {0, 1, 5}, 6: {0, 0, 2}}) {
		t.Errorf("склад клиента после новой накладной: %v", got)
	}
	if got := f.cargoStock(cargo.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {5, 0, 0}, 6: {2, 0, 0}}) {
		t.Errorf("склад карго после новой накладной: %v", got)
	}
	if got := f.codePaths(a.ID); !maps.Equal(got, map[int]MarkingRowCodePath{5: {Shipped: 6, Accepted: 5}, 6: {Shipped: 2, Accepted: 2}}) {
		t.Errorf("ход работы после новой накладной: %v", got)
	}
}

// changed_at передачи клиента: у новой — NULL, досылка и отзыв ставят его, решения карго и отмена приёмки не меняют.
func TestMarkingShipmentChangedAt(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 2, 6: 1, 7: 1})
	s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 1), item(a.ID, 6, 1))
	if got := f.shipment(s).ChangedAt; got != nil {
		t.Errorf("новая: %v", got)
	}
	if err := repo.AddMarkingShipmentItems(ctx, s, client.ID, []MarkingShipmentItem{item(a.ID, 5, 1), item(a.ID, 7, 1)}); err != nil {
		t.Fatal(err)
	}
	added := f.shipment(s).ChangedAt
	if added == nil || time.Since(*added).Abs() > time.Minute {
		t.Fatalf("досылка: %v", added)
	}
	if _, err := repo.RecallMarkingShipmentRows(ctx, s, client.ID, rowsOf(a.ID, 6)); err != nil {
		t.Fatal(err)
	}
	recalled := f.shipment(s).ChangedAt
	if recalled == nil || !recalled.After(*added) {
		t.Fatalf("отзыв: %v, досылка %v", recalled, added)
	}
	for name, change := range map[string]func() error{
		"приёмка с недостачей и отмена": func() error {
			if err := repo.AcceptMarkingShipmentMissing(ctx, s, cargo.ID, rowsOf(a.ID, 5),
				[]MarkingShipmentMissing{{FileID: a.ID, SourceRow: 5, Boxes: []string{"1"}, Codes: a.codes[5][:1]}}, "нет"); err != nil {
				return err
			}
			return repo.UndoMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(a.ID, 5))
		},
		"отказ": func() error {
			return repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(a.ID, 7), false, "брак")
		},
	} {
		if err := change(); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if got := f.shipment(s).ChangedAt; got == nil || !got.Equal(*recalled) {
			t.Errorf("%s: changed_at %v, ждали %v", name, got, recalled)
		}
	}
}

// Отмена приёмки: строка снова ждёт (коды без cargo_accepted, решения в снимке нет), передача — sent без decided_at и
// note, вторая принятая строка остаётся у карго, отклонённая — отклонённой. Ничего не изменено: строка отклонена или
// ждёт — ErrMarkingShipmentRowNotAccepted, строки нет — ErrMarkingShipmentRowMissing, чужая или нет — ErrNotFound, код в
// передаче импортёру (ждёт или принята) — ErrMarkingShipmentRowAtImporter; после отказа импортёра отменить можно.
// Строку снова можно принять, а после отмены клиент может её отозвать.
func TestUndoMarkingShipmentRows(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, importer := f.user("client", "", RoleClient), f.user("importer", "", RoleImporter)
	cargo, cargo2 := f.user("cargo", "", RoleCargo), f.user("cargo2", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 3, 6: 2, 7: 1, 8: 1})
	s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 3), item(a.ID, 6, 2), item(a.ID, 7, 1))
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	refused := func(name string, id, cargo int64, rows []MarkingShipmentRow, want error) {
		t.Helper()
		before := f.shipmentState(s, a.ID) + f.codesState(a.ID, 5, 6, 7)
		if err := f.guarded(func() error { return repo.UndoMarkingShipmentRows(ctx, id, cargo, rows) }); !errors.Is(err, want) {
			t.Errorf("%s: %v, ждали %v", name, err, want)
		}
		if after := f.shipmentState(s, a.ID) + f.codesState(a.ID, 5, 6, 7); after != before {
			t.Errorf("%s: изменено\nбыло  %s\nстало %s", name, before, after)
		}
	}

	refused("ещё не решена", s, cargo.ID, rowsOf(a.ID, 5), ErrMarkingShipmentRowNotAccepted)
	must(repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(a.ID, 7), false, "брак"))
	must(repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(a.ID, 5, 6), true, ""))
	refused("отклонена", s, cargo.ID, rowsOf(a.ID, 7), ErrMarkingShipmentRowNotAccepted)
	refused("принятая и отклонённая", s, cargo.ID, rowsOf(a.ID, 5, 7), ErrMarkingShipmentRowNotAccepted)
	refused("строки нет", s, cargo.ID, rowsOf(a.ID, 8), ErrMarkingShipmentRowMissing)
	refused("принятая и которой нет", s, cargo.ID, rowsOf(a.ID, 5, 8), ErrMarkingShipmentRowMissing)
	refused("чужой карго", s, cargo2.ID, rowsOf(a.ID, 5), ErrNotFound)
	refused("клиент", s, client.ID, rowsOf(a.ID, 5), ErrNotFound)
	refused("передачи нет", -1, cargo.ID, rowsOf(a.ID, 5), ErrNotFound)

	accepted := f.shipmentItems(s)[1]
	// Повтор строки — один раз, Count не сверяется.
	must(repo.UndoMarkingShipmentRows(ctx, s, cargo.ID, []MarkingShipmentRow{{FileID: a.ID, SourceRow: 5, Count: 99}, {FileID: a.ID, SourceRow: 5}}))
	if got := f.shipment(s); got.Status != MarkingShipmentSent || got.DecidedAt != nil || got.Note != "" || got.CodeCount != 6 {
		t.Errorf("передача после отмены: %+v", got)
	}
	want := item(a.ID, 5, 3)
	want.Status = MarkingShipmentSent
	items := f.shipmentItems(s)
	if !reflect.DeepEqual(items[0], want) || !reflect.DeepEqual(items[1], accepted) || items[2].Status != MarkingShipmentRejected || items[2].Note != "брак" {
		t.Errorf("снимок после отмены: %+v", items)
	}
	if five, six := f.cargoAccepted(a.ID, 5), f.cargoAccepted(a.ID, 6); !slices.Equal(five, []bool{false, false, false}) || !slices.Equal(six, []bool{true, true}) {
		t.Errorf("cargo_accepted: %v %v", five, six)
	}
	if got := f.shipped(a.ID, 5); !slices.Equal(got, []int64{s, s, s}) {
		t.Errorf("коды строки 5: %v", got)
	}
	if got := f.cargoStock(cargo.ID, a.ID); !maps.Equal(got, map[int][3]int{6: {2, 0, 0}}) {
		t.Errorf("склад карго: %v", got)
	}
	if got := f.clientStock(client.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {0, 3, 0}, 6: {0, 0, 2}, 7: {1, 0, 0}, 8: {1, 0, 0}}) {
		t.Errorf("склад клиента: %v", got)
	}
	if got := f.codePaths(a.ID); !maps.Equal(got, map[int]MarkingRowCodePath{5: {Shipped: 3}, 6: {Shipped: 2, Accepted: 2}}) {
		t.Errorf("ход работы: %v", got)
	}
	refused("уже отменена", s, cargo.ID, rowsOf(a.ID, 5), ErrMarkingShipmentRowNotAccepted)

	// Один код строки у импортёра — нельзя ни её, ни вместе с другой.
	must(repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(a.ID, 5), true, ""))
	if got := f.shipment(s); got.Status != MarkingShipmentAccepted || got.DecidedAt == nil {
		t.Errorf("принята снова: %+v", got)
	}
	waiting := f.shipImporter(cargo.ID, importer.ID, item(a.ID, 6, 1))
	refused("ждёт импортёра", s, cargo.ID, rowsOf(a.ID, 6), ErrMarkingShipmentRowAtImporter)
	refused("вместе с ушедшей импортёру", s, cargo.ID, rowsOf(a.ID, 5, 6), ErrMarkingShipmentRowAtImporter)
	must(repo.AcceptMarkingImporterShipment(ctx, waiting, importer.ID, 0, nil, ""))
	refused("принята импортёром", s, cargo.ID, rowsOf(a.ID, 6), ErrMarkingShipmentRowAtImporter)

	// После отмены клиент отзывает строку: осталась принятая — передача решена.
	must(repo.UndoMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(a.ID, 5)))
	if deleted, err := repo.RecallMarkingShipmentRows(ctx, s, client.ID, rowsOf(a.ID, 5)); err != nil || deleted {
		t.Fatalf("отзыв после отмены: удалена %v, %v", deleted, err)
	}
	if got := f.shipment(s); got.Status != MarkingShipmentAccepted || got.CodeCount != 3 {
		t.Errorf("после отзыва: %+v", got)
	}
	if got := f.shipped(a.ID, 5); !slices.Equal(got, []int64{0, 0, 0}) {
		t.Errorf("коды после отзыва: %v", got)
	}

	// Импортёр отклонил — коды снова у карго, отмена проходит.
	b := f.order(client.ID, true, map[int]int{5: 1})
	s2 := f.ship(client.ID, cargo.ID, item(b.ID, 5, 1))
	must(repo.AcceptMarkingShipment(ctx, s2, cargo.ID))
	must(repo.RejectMarkingImporterShipment(ctx, f.shipImporter(cargo.ID, importer.ID, item(b.ID, 5, 1)), importer.ID, 0, "брак"))
	must(repo.UndoMarkingShipmentRows(ctx, s2, cargo.ID, rowsOf(b.ID, 5)))
	if got := f.codesState(b.ID, 5); got != fmt.Sprintf(" 5:[%d][false][0]", s2) {
		t.Errorf("отмена после отказа импортёра: %s", got)
	}
}

// Отмена приёмки с недостачей: недостающие коды остаются у клиента, Count позиции и code_count — без них, следов
// недостачи нет; клиент может дослать недостающее в ту же строку, и её снова можно принять.
func TestUndoMarkingShipmentRowsMissing(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 4, 6: 1})
	s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 4), item(a.ID, 6, 1))
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(repo.AcceptMarkingShipmentMissing(ctx, s, cargo.ID, rowsOf(a.ID, 5, 6),
		[]MarkingShipmentMissing{{FileID: a.ID, SourceRow: 5, Boxes: []string{"1-002-001"}, Codes: a.codes[5][:3]}}, "нет коробки"))
	if got := f.shipment(s); got.Status != MarkingShipmentAccepted || got.CodeCount != 5 {
		t.Fatalf("принята: %+v", got)
	}
	must(repo.UndoMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(a.ID, 5)))
	want := item(a.ID, 5, 1)
	want.Status = MarkingShipmentSent
	if got := f.shipmentItems(s); !reflect.DeepEqual(got[0], want) || got[1].Status != MarkingShipmentAccepted {
		t.Errorf("снимок: %+v", got)
	}
	if got := f.shipment(s); got.Status != MarkingShipmentSent || got.CodeCount != 2 || got.DecidedAt != nil {
		t.Errorf("передача: %+v", got)
	}
	if got, accepted := f.shipped(a.ID, 5), f.cargoAccepted(a.ID, 5); !slices.Equal(got, []int64{0, 0, 0, s}) || slices.Contains(accepted, true) {
		t.Errorf("коды: %v, приняты %v", got, accepted)
	}

	must(repo.AddMarkingShipmentItems(ctx, s, client.ID, []MarkingShipmentItem{item(a.ID, 5, 2)}))
	must(repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, []MarkingShipmentRow{{FileID: a.ID, SourceRow: 5, Count: 3}}, true, ""))
	if got := f.shipment(s); got.Status != MarkingShipmentAccepted || got.CodeCount != 4 {
		t.Errorf("принята снова: %+v", got)
	}
	if got := f.shipmentItems(s)[0]; got.Count != 3 || got.Missing != 0 || got.MissingBoxes != nil || got.Note != "" {
		t.Errorf("позиция принята снова: %+v", got)
	}
	if got := f.cargoStock(cargo.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {3, 0, 0}, 6: {1, 0, 0}}) {
		t.Errorf("склад карго: %v", got)
	}
	if got := f.clientStock(client.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {1, 0, 3}, 6: {0, 0, 1}}) {
		t.Errorf("склад клиента: %v", got)
	}
}

// Старые данные (до 000096): передача принята целиком, у кодов cargo_accepted false, у позиций статуса нет или остался
// sent. Отмена одной строки: она ждёт, остальные становятся принятыми явно (позиция и коды) и не пропадают у карго.
func TestUndoMarkingShipmentRowsOldCode(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo, importer := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	for name, items := range map[string]string{
		"без статуса": `jsonb_build_array((items->0) - 'status', (items->1) - 'status')`,
		"sent":        `items`,
	} {
		a := f.order(client.ID, true, map[int]int{5: 2, 6: 1})
		s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 2), item(a.ID, 6, 1))
		if err := repo.db.Exec(`UPDATE marking_shipments SET status = 'accepted', decided_at = now(), items = `+items+` WHERE id = ?`, s).Error; err != nil {
			t.Fatal(err)
		}
		decided := f.shipment(s).DecidedAt
		if err := repo.UndoMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(a.ID, 5)); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if got := f.shipment(s); got.Status != MarkingShipmentSent || got.DecidedAt != nil || got.CodeCount != 3 {
			t.Errorf("%s: передача %+v", name, got)
		}
		if got := f.shipmentItems(s); got[0].Status != MarkingShipmentSent || got[0].DecidedAt != nil || got[1].Status != MarkingShipmentAccepted ||
			got[1].DecidedAt == nil || !got[1].DecidedAt.Equal(*decided) {
			t.Errorf("%s: снимок %+v", name, got)
		}
		if five, six := f.cargoAccepted(a.ID, 5), f.cargoAccepted(a.ID, 6); !slices.Equal(five, []bool{false, false}) || !slices.Equal(six, []bool{true}) {
			t.Errorf("%s: cargo_accepted %v %v", name, five, six)
		}
		if got := f.cargoStock(cargo.ID, a.ID); !maps.Equal(got, map[int][3]int{6: {1, 0, 0}}) {
			t.Errorf("%s: склад карго %v", name, got)
		}
		if got := f.clientStock(client.ID, a.ID); !maps.Equal(got, map[int][3]int{5: {0, 2, 0}, 6: {0, 0, 1}}) {
			t.Errorf("%s: склад клиента %v", name, got)
		}
		if err := repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(a.ID, 5), false, "брак"); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		f.shipImporter(cargo.ID, importer.ID, item(a.ID, 6, 1))
	}
}

// Одновременно карго отменяет приёмку строки и отправляет её импортёру: проходит ровно одно. Отмена первой — отправка
// отказана (ErrMarkingCargoWaiting), строка ждёт; отправка первой — ErrMarkingShipmentRowAtImporter, строка принята. Вторая принятая
// строка — у карго. Через раз передача принята старым кодом (cargo_accepted false).
func TestUndoMarkingShipmentConcurrentImporter(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	f.cleanImporterShipments()
	client, cargo, importer := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	for i := range 20 {
		o := f.order(client.ID, true, map[int]int{5: 2, 6: 1})
		s := f.ship(client.ID, cargo.ID, item(o.ID, 5, 2), item(o.ID, 6, 1))
		if i%2 == 0 {
			if err := f.repo.AcceptMarkingShipment(f.ctx, s, cargo.ID); err != nil {
				t.Fatal(err)
			}
		} else if err := f.repo.db.Exec(`UPDATE marking_shipments SET status = 'accepted', decided_at = now() WHERE id = ?`, s).Error; err != nil {
			t.Fatal(err)
		}
		var sent int64
		errs := together(t,
			func() error { return f.repo.UndoMarkingShipmentRows(f.ctx, s, cargo.ID, rowsOf(o.ID, 5)) },
			func() (err error) {
				sent, err = f.repo.CreateMarkingImporterShipment(f.ctx, cargo.ID, importer.ID, "", []MarkingShipmentItem{item(o.ID, 5, 2)})
				return err
			})
		switch {
		case errs[0] == nil && errors.Is(errs[1], ErrMarkingCargoWaiting):
			if got := f.codesState(o.ID, 5); got != fmt.Sprintf(" 5:[%d %d][false false][0 0]", s, s) || f.shipment(s).Status != MarkingShipmentSent ||
				!slices.Equal(f.shipmentRows(s, o.ID), []string{"0/5:2:sent", "0/6:1:accepted"}) {
				t.Errorf("отмена первой: %s, %v", got, f.shipmentRows(s, o.ID))
			}
		case errs[1] == nil && errors.Is(errs[0], ErrMarkingShipmentRowAtImporter):
			if got := f.cargoStock(cargo.ID, o.ID); f.shipment(s).Status != MarkingShipmentAccepted || got[5] != [3]int{0, 2, 0} ||
				!slices.Equal(f.toImporter(o.ID, 5), []int64{sent, sent}) {
				t.Errorf("отправка первой: %v, передача %+v", got, f.shipment(s))
			}
		default:
			t.Fatalf("ровно одно должно пройти: отмена %v, отправка %v", errs[0], errs[1])
		}
		if got := f.cargoStock(cargo.ID, o.ID); got[6] != [3]int{1, 0, 0} {
			t.Errorf("вторая принятая строка: %v", got)
		}
	}
}

// Отмена приёмки отключённым логистом или уже не логистом — ErrNotFound, ничего не изменено; после включения — проходит.
// rejected_by_system: строку отклонила система (BySystem) — отметка передачи остаётся, таких строк нет — снимается.
func TestUndoMarkingShipmentRowsCargoLeft(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 1, 6: 1})
	s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 1), item(a.ID, 6, 1))
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	update := func(changes map[string]any) {
		t.Helper()
		if role, ok := changes["role"]; ok { // UpdateUser роль с кодами не сменит (MarkingCodesHeldError): так могло остаться от прежних смен
			must(repo.db.Exec(`UPDATE users SET role = ? WHERE id = ?`, role, cargo.ID).Error)
			return
		}
		_, err := repo.UpdateUser(ctx, cargo.ID, changes)
		must(err)
	}
	must(repo.DecideMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(a.ID, 5), true, ""))
	for name, changes := range map[string][2]map[string]any{
		"отключён":    {{"disabled_at": time.Now()}, {"disabled_at": nil}},
		"другая роль": {{"role": RoleClient}, {"role": RoleCargo}},
	} {
		update(changes[0]) // отключение отклоняет ждущую строку 6
		before := f.shipmentState(s, a.ID) + f.codesState(a.ID, 5, 6)
		if err := f.guarded(func() error { return repo.UndoMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(a.ID, 5)) }); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: %v", name, err)
		}
		if after := f.shipmentState(s, a.ID) + f.codesState(a.ID, 5, 6); after != before {
			t.Errorf("%s: изменено\nбыло  %s\nстало %s", name, before, after)
		}
		update(changes[1])
	}
	if got := f.shipment(s); got.Status != MarkingShipmentAccepted || !got.RejectedBySystem {
		t.Fatalf("после отключения: %+v", got)
	}
	must(repo.UndoMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(a.ID, 5)))
	if got := f.shipment(s); got.Status != MarkingShipmentSent || !got.RejectedBySystem || !f.shipmentItems(s)[1].BySystem {
		t.Errorf("отметка при строке, отклонённой системой: %+v", got)
	}

	// Отметка есть, а строк, отклонённых системой, нет.
	b := f.order(client.ID, true, map[int]int{5: 1, 6: 1})
	s2 := f.ship(client.ID, cargo.ID, item(b.ID, 5, 1), item(b.ID, 6, 1))
	must(repo.DecideMarkingShipmentRows(ctx, s2, cargo.ID, rowsOf(b.ID, 5), true, ""))
	must(repo.DecideMarkingShipmentRows(ctx, s2, cargo.ID, rowsOf(b.ID, 6), false, "брак"))
	must(repo.db.Exec(`UPDATE marking_shipments SET rejected_by_system = true WHERE id = ?`, s2).Error)
	must(repo.UndoMarkingShipmentRows(ctx, s2, cargo.ID, rowsOf(b.ID, 5)))
	if got := f.shipment(s2); got.Status != MarkingShipmentSent || got.RejectedBySystem {
		t.Errorf("отметка без строк, отклонённых системой: %+v", got)
	}
}

// Старый код (до 000097) переписал снимок и стёр missing и missingBoxes: отмена всё равно ставит позиции и передаче
// столько кодов, сколько в передаче осталось.
func TestUndoMarkingShipmentRowsMissingErased(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	a := f.order(client.ID, true, map[int]int{5: 4, 6: 3})
	s := f.ship(client.ID, cargo.ID, item(a.ID, 5, 4), item(a.ID, 6, 3))
	if err := repo.AcceptMarkingShipmentMissing(ctx, s, cargo.ID, rowsOf(a.ID, 5, 6), []MarkingShipmentMissing{
		{FileID: a.ID, SourceRow: 5, Boxes: []string{"1"}, Codes: a.codes[5][:3]}, {FileID: a.ID, SourceRow: 6, Boxes: []string{"2"}, Codes: a.codes[6][:1]}}, "нет"); err != nil {
		t.Fatal(err)
	}
	if err := repo.db.Exec(`UPDATE marking_shipments SET items = jsonb_build_array((items->0) - 'missing' - 'missingBoxes', items->1) WHERE id = ?`, s).Error; err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ row, count, total int }{{5, 1, 4}, {6, 2, 3}} { // 7 отправленных минус 3, затем минус 1
		if err := repo.UndoMarkingShipmentRows(ctx, s, cargo.ID, rowsOf(a.ID, tc.row)); err != nil {
			t.Fatal(err)
		}
		if got := f.shipmentItems(s)[tc.row-5]; got.Count != tc.count || got.Missing != 0 || got.MissingBoxes != nil || got.Status != MarkingShipmentSent {
			t.Errorf("строка %d: %+v, ждали count %d", tc.row, got, tc.count)
		}
		if got := f.shipment(s).CodeCount; got != tc.total {
			t.Errorf("строка %d: code_count %d, ждали %d", tc.row, got, tc.total)
		}
	}
}

// Отмена приёмки одновременно с удалением логиста, отключением и сменой роли — без взаимной блокировки; ждущих передач у
// выбывшего (и у наследника) нет: отмена прошла — снова ждущую строку отклонила система, коды у клиента, или не прошла
// (ErrNotFound) — строка осталась принятой. Вторая принятая строка на месте, другая ждущая передача отклонена. Удаление и смена роли
// раньше отмены — отказ (принятые коды за логистом), ничего не изменено; после отмены — проходит.
func TestUndoMarkingShipmentConcurrentCargoLeft(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	f.cleanImporterShipments()
	heir, client, importer := f.user("heir", "", RoleAdmin), f.user("client", "", RoleClient), f.user("importer", "", RoleImporter)
	for i := range 30 {
		cargo := f.user(fmt.Sprintf("cargo%d", i), "", RoleCargo)
		o := f.order(client.ID, true, map[int]int{5: 2, 6: 1, 7: 1})
		s := f.ship(client.ID, cargo.ID, item(o.ID, 5, 2), item(o.ID, 6, 1))
		if err := f.repo.AcceptMarkingShipment(f.ctx, s, cargo.ID); err != nil {
			t.Fatal(err)
		}
		left := func() error { _, err := f.repo.DeleteUser(f.ctx, cargo.ID, heir.ID); return err }
		if i%3 > 0 {
			change := map[string]any{"disabled_at": time.Now()}
			if i%3 == 2 {
				change = map[string]any{"role": RoleClient}
			}
			left = func() error { _, err := f.repo.UpdateUser(f.ctx, cargo.ID, change); return err }
		}
		if i%3 != 1 { // удаляемый и меняющий роль: за ним — только коды отменяемой строки 5
			if err := f.repo.AcceptMarkingImporterShipment(f.ctx, f.shipImporter(cargo.ID, importer.ID, item(o.ID, 6, 1)), importer.ID, 0, nil, ""); err != nil {
				t.Fatal(err)
			}
		}
		waiting := f.ship(client.ID, cargo.ID, item(o.ID, 7, 1))
		errs := together(t,
			func() error { return f.repo.UndoMarkingShipmentRows(f.ctx, s, cargo.ID, rowsOf(o.ID, 5)) }, left)
		var held *MarkingCodesHeldError
		if i%3 != 1 && errors.As(errs[1], &held) {
			if got := f.shipment(waiting); held.Count != 2 || errs[0] != nil || got.Status != MarkingShipmentSent || got.CargoID != cargo.ID {
				t.Fatalf("отказ в удалении или смене роли: %v, ждущая передача %+v", errs, got)
			}
			errs[1] = left()
		}
		if errs[1] != nil || errs[0] != nil && !errors.Is(errs[0], ErrNotFound) {
			t.Fatalf("отмена и выбытие логиста (%d): %v", i%3, errs)
		}
		codes, want := []int64{s, s}, []string{"0/5:2:accepted", "0/6:1:accepted"}
		if errs[0] == nil {
			codes, want = []int64{0, 0}, []string{"0/5:2:rejected", "0/6:1:accepted"}
		}
		if got := f.shipment(s); got.Status != MarkingShipmentAccepted || got.RejectedBySystem != (errs[0] == nil) || !slices.Equal(f.shipmentRows(s, o.ID), want) ||
			!slices.Equal(f.shipped(o.ID, 5), codes) || !slices.Equal(f.shipped(o.ID, 6), []int64{s}) {
			t.Errorf("отмена %v: передача %+v, коды %v", errs[0], got, f.shipped(o.ID, 5))
		}
		if got := f.shipment(waiting); got.Status != MarkingShipmentRejected || !got.RejectedBySystem {
			t.Errorf("ждущая передача: %+v", got)
		}
	}
	var sent int64
	if err := f.repo.db.Model(&MarkingShipment{}).Where("client_id = ? AND status = ?", client.ID, MarkingShipmentSent).Count(&sent).Error; err != nil || sent != 0 {
		t.Errorf("ждущих передач: %d, %v", sent, err)
	}
}

// Заказ сотрудника с клиентом (markingHolder) на настоящей базе: закрытый клиент не видит (список, доступ, склад) и
// отправить коды не может; открытый — видит, коды ведёт он, но не создатель, не чужой клиент и не поставщик; закрытый
// снова — виден, пока его коды в передаче. Логисту клиент заказа назван клиентом. Заказ поставщика ведёт поставщик, его
// клиенту он закрыт. Клиент сменил роль — владельца кодов нет.
func TestMarkingStaffOrderHolder(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	importer, client, other := f.user("importer", "Импортёр", RoleImporter), f.user("client", "Клиент Алия", RoleClient), f.user("other", "", RoleClient)
	supplier, cargo := f.user("supplier", "Поставщик", RoleSupplier), f.user("cargo", "", RoleCargo)
	setClient := func(id int64) {
		t.Helper()
		if err := repo.db.Model(&MarkingFile{}).Where("id = ?", id).Update("client_id", client.ID).Error; err != nil {
			t.Fatal(err)
		}
	}
	o := f.order(importer.ID, false, map[int]int{5: 3, 6: 1})
	setClient(o.ID)
	sees := func(name string, fileID int64, holder *int64, users map[int64]bool) {
		t.Helper()
		access, err := repo.MarkingFileAccess(ctx, fileID)
		file, fileErr := repo.MarkingFile(ctx, fileID)
		if err != nil || fileErr != nil || !reflect.DeepEqual(access.Holder, holder) || !reflect.DeepEqual(file.HolderID, holder) {
			t.Errorf("%s: владелец кодов %v %v, %v %v", name, access.Holder, file.HolderID, err, fileErr)
		}
		for user, want := range users {
			items, err := repo.MarkingFiles(ctx, user, false)
			if got := slices.ContainsFunc(items, func(item MarkingFileSummary) bool { return item.ID == fileID }); err != nil || got != want {
				t.Errorf("%s: в списке %d — %v, %v", name, user, got, err)
			}
		}
	}
	short := func(name string, user, fileID int64) {
		t.Helper()
		if err := f.guarded(func() error {
			_, err := repo.CreateMarkingShipment(ctx, user, cargo.ID, "", []MarkingShipmentItem{item(fileID, 5, 1)})
			return err
		}); !errors.Is(err, ErrMarkingStockShort) {
			t.Errorf("%s: %v", name, err)
		}
	}

	sees("закрыт", o.ID, nil, map[int64]bool{client.ID: false, importer.ID: true, other.ID: false})
	if got := f.clientStock(client.ID, o.ID); len(got) != 0 {
		t.Errorf("склад, закрыт: %v", got)
	}
	short("закрыт", client.ID, o.ID)

	f.setOpened(o.ID, true)
	sees("открыт", o.ID, &client.ID, map[int64]bool{client.ID: true, importer.ID: true, other.ID: false, supplier.ID: false})
	for name, user := range map[string]int64{"создатель": importer.ID, "чужой клиент": other.ID, "поставщик": supplier.ID} {
		short(name, user, o.ID)
		if got := f.clientStock(user, o.ID); len(got) != 0 {
			t.Errorf("склад, %s: %v", name, got)
		}
	}
	s := f.ship(client.ID, cargo.ID, item(o.ID, 5, 2))
	if err := repo.AddMarkingShipmentItems(ctx, s, client.ID, []MarkingShipmentItem{item(o.ID, 6, 1)}); err != nil {
		t.Fatalf("досылка: %v", err)
	}
	if got := f.clientStock(client.ID, o.ID); !maps.Equal(got, map[int][3]int{5: {1, 2, 0}, 6: {0, 1, 0}}) {
		t.Errorf("склад клиента: %v", got)
	}
	if err := repo.AcceptMarkingShipment(ctx, s, cargo.ID); err != nil {
		t.Fatal(err)
	}
	stock, err := repo.MarkingCargoStock(ctx, cargo.ID)
	if err != nil || len(stock) != 2 || stock[0].ClientName != "Клиент Алия" || stock[1].ClientName != "Клиент Алия" {
		t.Errorf("склад логиста: %+v, %v", stock, err)
	}

	f.setOpened(o.ID, false)
	sees("закрыт, коды в передаче", o.ID, &client.ID, map[int64]bool{client.ID: true, other.ID: false})
	short("закрыт, коды в передаче", client.ID, o.ID)

	bySupplier := f.order(supplier.ID, true, map[int]int{5: 2})
	setClient(bySupplier.ID)
	sees("заказ поставщика", bySupplier.ID, &supplier.ID, map[int64]bool{supplier.ID: true, client.ID: false})
	short("клиент заказа поставщика", client.ID, bySupplier.ID)
	if err := repo.AcceptMarkingShipment(ctx, f.ship(supplier.ID, cargo.ID, item(bySupplier.ID, 5, 1)), cargo.ID); err != nil {
		t.Fatal(err)
	}
	if stock, err = repo.MarkingCargoStock(ctx, cargo.ID); err != nil || len(stock) != 3 || stock[0].ClientName != "Поставщик" {
		t.Errorf("склад логиста, заказ поставщика: %+v, %v", stock, err)
	}

	f.setOpened(o.ID, true)
	if err := repo.db.Exec(`UPDATE users SET role = ? WHERE id = ?`, RoleModerator, client.ID).Error; err != nil {
		t.Fatal(err)
	}
	sees("клиент сменил роль", o.ID, nil, map[int64]bool{client.ID: false})
}

// Возврат на доработку, когда хоть один код заказа в передаче логистике, — ErrMarkingCodesShipped (и со строкой «Коды
// нанесены»), заказ не тронут; коды вернулись (отзыв) — ErrMarkingApplied, пока отметка стоит, без неё — возвращается.
func TestMarkMarkingReturnedShipped(t *testing.T) {
	f := newShipmentsFixture(t)
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	o := f.order(client.ID, true, map[int]int{5: 2})
	f.setApplied(o.ID, true)
	shipment := f.ship(client.ID, cargo.ID, item(o.ID, 5, 1))
	state := func() MarkingFile {
		file, err := f.repo.MarkingFile(f.ctx, o.ID)
		if err != nil {
			t.Fatal(err)
		}
		return file
	}
	refused := func(name string, want error) {
		t.Helper()
		if err := f.guarded(func() error { return f.repo.MarkMarkingReturned(f.ctx, o.ID) }); !errors.Is(err, want) {
			t.Errorf("%s: %v", name, err)
		}
		if file := state(); file.SentCount == 0 || file.MarksOpenedAt == nil || file.ReturnedAt != nil {
			t.Errorf("%s: заказ изменён: %+v", name, file)
		}
	}
	refused("код в передаче", ErrMarkingCodesShipped)
	if _, err := f.repo.RecallMarkingShipmentRows(f.ctx, shipment, client.ID, []MarkingShipmentRow{{FileID: o.ID, SourceRow: 5}}); err != nil {
		t.Fatal(err)
	}
	refused("строка нанесена", ErrMarkingApplied)
	f.setApplied(o.ID, false)
	if err := f.repo.MarkMarkingReturned(f.ctx, o.ID); err != nil {
		t.Errorf("коды на складе: %v", err)
	}
	if file := state(); file.SentCount != 0 || file.MarksOpenedAt != nil || file.ReturnedAt == nil {
		t.Errorf("заказ не возвращён: %+v", file)
	}
}

// Запись таблицы с UpdatedAt — только поверх прочитанного: заказ изменился — ErrMarkingChanged, ничего не записано.
// «Клиент без входа» — без настоящего email или заблокирован — в файле, списке и доступе.
func TestSaveMarkingTableUnchangedAndNoLogin(t *testing.T) {
	f := newShipmentsFixture(t)
	staff, client := f.user("staff", "", RoleModerator), f.user("client", "", RoleClient)
	o := f.order(staff.ID, false, map[int]int{5: 1})
	f.setClient(o.ID, client.ID)
	read, err := f.repo.MarkingFile(f.ctx, o.ID)
	if err != nil {
		t.Fatal(err)
	}
	save := func(updatedAt time.Time, unsent bool) error {
		return f.repo.SaveMarkingTable(f.ctx, &MarkingFile{ID: o.ID, Sheet: "Sheet1", TableRows: JSON("[]"), RowCount: 1, UpdatedAt: updatedAt}, false, unsent)
	}
	if err := save(read.UpdatedAt.Add(-time.Second), true); !errors.Is(err, ErrMarkingChanged) {
		t.Errorf("заказ изменился: %v", err)
	}
	if err := save(read.UpdatedAt, true); !errors.Is(err, ErrMarkingSent) {
		t.Errorf("не менялся, но на модерации: %v", err)
	}
	if err := save(read.UpdatedAt, false); err != nil {
		t.Errorf("не менялся: %v", err)
	}
	for _, tc := range []struct {
		name string
		set  map[string]any
		want bool
	}{
		{"входит сам", map[string]any{"name": "Клиент"}, false},
		{"заблокирован", map[string]any{"disabled_at": time.Now()}, true},
		{"без email", map[string]any{"disabled_at": nil, "email": f.suffix + "@clients.invalid"}, true},
	} {
		if err := f.repo.db.Model(&User{}).Where("id = ?", client.ID).Updates(tc.set).Error; err != nil {
			t.Fatal(err)
		}
		file, err := f.repo.MarkingFile(f.ctx, o.ID)
		if err != nil {
			t.Fatal(err)
		}
		access, err := f.repo.MarkingFileAccess(f.ctx, o.ID)
		if err != nil {
			t.Fatal(err)
		}
		list, err := f.repo.MarkingFilesByID(f.ctx, []int64{o.ID})
		if err != nil || len(list) != 1 {
			t.Fatal(list, err)
		}
		if file.ClientNoLogin != tc.want || access.ClientNoLogin != tc.want || list[0].ClientNoLogin != tc.want {
			t.Errorf("%s: файл %v, доступ %v, список %v", tc.name, file.ClientNoLogin, access.ClientNoLogin, list[0].ClientNoLogin)
		}
	}
}

// ClientWaiting хода работы — строк, у которых хоть один код ждёт приёмки клиентом; клиент принял — уже не ждут.
func TestMarkingRowsProgressClientWaiting(t *testing.T) {
	f := newShipmentsFixture(t)
	client, cargo, importer := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo), f.user("importer", "", RoleImporter)
	o := f.clientOrder(client.ID, client.ID, cargo.ID, importer.ID, map[int]int{5: 3, 6: 2, 7: 1})
	waiting := func(want int) {
		t.Helper()
		got, err := f.repo.MarkingRowsProgress(f.ctx, []int64{o.ID}, 0)
		if err != nil || got[o.ID].ClientWaiting != want {
			t.Errorf("ждут приёмки клиентом: %+v, %v, ждали %d", got[o.ID], err, want)
		}
	}
	waiting(0)
	shipment := f.handOver(importer.ID, item(o.ID, 5, 1), item(o.ID, 6, 2))
	waiting(2)
	if err := f.repo.AcceptMarkingClientShipment(f.ctx, shipment, client.ID, 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	waiting(0)
}
