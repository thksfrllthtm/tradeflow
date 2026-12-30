package repository

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"gorm.io/gorm"
)

// RecordMarkingWriteoffs — только для тестов (marking_warehouse_summary_test.go, marking_warehouse_records_test.go): удалить
// коды строк events и записать их списания одной транзакцией, как SaveMarkingStages.
func (r *Repository) RecordMarkingWriteoffs(ctx context.Context, events []MarkingWriteoff) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for _, event := range events {
			if err := (&Repository{db: tx}).deleteMarkingCodes(ctx, event.FileID, []int{*event.SourceRow}); err != nil {
				return err
			}
		}
		ids, err := insertMarkingWriteoffs(tx, events)
		if err != nil {
			return err
		}
		return bindMarkingWrittenCodes(tx, ids)
	})
}

// writtenCode — код в архиве списанных; WriteoffID nil — списание не записано.
type writtenCode struct {
	WriteoffID *int64
	SourceRow  int
	Code       string
	IssuedAt   time.Time
}

func (f *shipmentsFixture) written(fileID int64) []writtenCode {
	f.t.Helper()
	var out []writtenCode
	if err := f.repo.db.Raw("SELECT writeoff_id, source_row, code, issued_at FROM marking_written_codes WHERE file_id = ? ORDER BY id", fileID).Scan(&out).Error; err != nil {
		f.t.Fatal(err)
	}
	return out
}

// writeoffRow — запись marking_writeoffs.
type writeoffRow struct {
	ID                                int64
	FileName, ClientName              string
	ImporterName, Reason, ByName      string
	ClientID, ImporterID, ByID, RowNo *int64
	SourceRow                         *int
	RowBefore                         *string
	CodeCount                         int
	Ours                              bool
}

func (f *shipmentsFixture) writeoffs(fileID int64) []writeoffRow {
	f.t.Helper()
	var out []writeoffRow
	if err := f.repo.db.Raw(`SELECT id, file_name, client_name, importer_name, reason, by_name, client_id, importer_id, by_id, row_no, source_row,
		row_before::text AS row_before, code_count, ours FROM marking_writeoffs WHERE file_id = ? ORDER BY id`, fileID).Scan(&out).Error; err != nil {
		f.t.Fatal(err)
	}
	return out
}

// deletedFile — снимок marking_deleted_files.
type deletedFile struct {
	Name, Sheet, Stage, TableRows                       string
	ClientName, ImporterName, AuthorName, DeletedByName string
	ClientID, ImporterID, WriteoffID, DeletedBy         *int64
	RowCount, CodeCount                                 int
	FileCreatedAt                                       time.Time
	SentAt                                              *time.Time
}

func (f *shipmentsFixture) deletedFiles(fileID int64) []deletedFile {
	f.t.Helper()
	var out []deletedFile
	if err := f.repo.db.Raw(`SELECT name, sheet, stage, table_rows::text AS table_rows, client_name, importer_name, author_name, deleted_by_name,
		client_id, importer_id, writeoff_id, deleted_by, row_count, code_count, file_created_at, sent_at FROM marking_deleted_files WHERE file_id = ?`, fileID).Scan(&out).Error; err != nil {
		f.t.Fatal(err)
	}
	return out
}

func isUser(id *int64, want int64) bool { return id != nil && *id == want }

// Запись статусов со списаниями: коды строк уходят в архив с прежним временем выдачи, каждое списание привязывает коды своей
// строки и записывает имена и их число; строка без кодов, удалённый заказ и коды без события списания не оставляют. Импортёр —
// закреплённый, а без него — автор-импортёр. Новый код той же записи выдан сейчас и в списание не попадает.
func TestSaveMarkingStagesWriteoffs(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, importer, admin := f.user("client", "Клиент", RoleClient).ID, f.user("importer", "Импортёр", RoleImporter).ID, f.user("admin", "Админ", RoleAdmin).ID
	o := f.order(client, true, map[int]int{5: 2, 6: 1, 7: 3, 8: 1})
	f.setClient(o.ID, client)
	if err := repo.AssignMarkingFile(ctx, o.ID, importer); err != nil {
		t.Fatal(err)
	}
	issued := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	if err := repo.db.Exec("UPDATE marking_codes SET issued_at = ? WHERE file_id = ?", issued, o.ID).Error; err != nil {
		t.Fatal(err)
	}
	save := func(id int64, removed []int, codes []MarkingCode, written ...MarkingWriteoff) {
		t.Helper()
		file, err := repo.MarkingFile(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		if err := repo.SaveMarkingStages(ctx, &file, file.UpdatedAt, removed, codes, written...); err != nil {
			t.Fatal(err)
		}
	}
	five := MarkingWriteoff{FileID: o.ID, SourceRow: new(5), RowNo: new(1), RowBefore: JSON(`{"sourceRow":5}`), Reason: MarkingWriteoffStage, ByID: admin, Ours: true}
	six := MarkingWriteoff{FileID: o.ID, SourceRow: new(6), RowNo: new(2), RowBefore: JSON{}, Reason: MarkingWriteoffEdit, ByID: client}
	fresh := "fresh-" + f.suffix
	save(o.ID, []int{5, 6, 7}, []MarkingCode{{FileID: o.ID, SourceRow: 5, Code: fresh}}, five, six,
		MarkingWriteoff{FileID: o.ID, SourceRow: new(9), Reason: MarkingWriteoffStage}, MarkingWriteoff{FileID: -1, SourceRow: new(5), Reason: MarkingWriteoffStage})
	save(o.ID, []int{6}, nil, six) // кодов у строки уже нет

	events := f.writeoffs(o.ID)
	if len(events) != 2 || len(f.writeoffs(-1)) != 0 {
		t.Fatalf("списания: %+v", events)
	}
	slices.SortFunc(events, func(a, b writeoffRow) int { return *a.SourceRow - *b.SourceRow })
	if e := events[0]; e.FileName != "заказ.xlsx" || !isUser(e.ClientID, client) || e.ClientName != "Клиент" || !isUser(e.ImporterID, importer) || e.ImporterName != "Импортёр" ||
		!isUser(e.ByID, admin) || e.ByName != "Админ" || e.Reason != MarkingWriteoffStage || !e.Ours || e.CodeCount != 2 ||
		*e.SourceRow != 5 || !isUser(e.RowNo, 1) || e.RowBefore == nil || *e.RowBefore != `{"sourceRow": 5}` {
		t.Errorf("строка 5: %+v", e)
	}
	if e := events[1]; *e.SourceRow != 6 || !isUser(e.RowNo, 2) || e.Reason != MarkingWriteoffEdit || e.Ours || e.CodeCount != 1 || !isUser(e.ByID, client) || e.RowBefore != nil {
		t.Errorf("строка 6: %+v", e)
	}
	written := f.written(o.ID)
	if !slices.EqualFunc(written, slices.Concat(o.codes[5], o.codes[6], o.codes[7]), func(w writtenCode, code string) bool {
		event := map[int]*int64{5: &events[0].ID, 6: &events[1].ID}[w.SourceRow] // строку 7 никто не списал
		return w.Code == code && w.IssuedAt.Equal(issued) && (w.WriteoffID == nil) == (event == nil) && (event == nil || *w.WriteoffID == *event)
	}) {
		t.Errorf("архив: %+v", written)
	}
	if codes, _ := repo.MarkingCodes(ctx, o.ID, 5); !slices.Equal(codes, []string{fresh}) {
		t.Errorf("коды строки 5: %v", codes)
	}
	var at time.Time
	if err := repo.db.Raw("SELECT issued_at FROM marking_codes WHERE code = ?", fresh).Scan(&at).Error; err != nil || time.Since(at).Abs() > time.Minute {
		t.Errorf("новый код выдан %v, %v", at, err)
	}

	// Заказ импортёра без закрепления и клиента: импортёр — автор; кто списал — неизвестен, строки до — нет.
	own := f.order(importer, false, map[int]int{5: 1})
	save(own.ID, []int{5}, nil, MarkingWriteoff{FileID: own.ID, SourceRow: new(5), Reason: MarkingWriteoffEdit})
	if events := f.writeoffs(own.ID); len(events) != 1 || !isUser(events[0].ImporterID, importer) || events[0].ImporterName != "Импортёр" ||
		events[0].ClientID != nil || events[0].ClientName != "" || events[0].ByID != nil || events[0].ByName != "" || events[0].RowBefore != nil || events[0].Ours {
		t.Errorf("заказ импортёра: %+v", events)
	}
}

// Настоящие транзакции, как на проде: списание привязывает коды, которые удалила его же запись, а лежащие в архиве без
// списания с прежней записи той же строки не забирает — они остаются «причина не записана».
func TestSaveMarkingStagesWriteoffsOwnCodes(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	o := f.order(f.user("client", "Клиент", RoleClient).ID, true, map[int]int{7: 3})
	if err := repo.DeleteMarkingCodes(ctx, o.ID, []int{7}); err != nil {
		t.Fatal(err)
	}
	save := func(removed []int, codes []MarkingCode, written ...MarkingWriteoff) {
		t.Helper()
		file, err := repo.MarkingFile(ctx, o.ID)
		if err != nil {
			t.Fatal(err)
		}
		if err := repo.SaveMarkingStages(ctx, &file, file.UpdatedAt, removed, codes, written...); err != nil {
			t.Fatal(err)
		}
	}
	late := "late-" + f.suffix
	save(nil, []MarkingCode{{FileID: o.ID, SourceRow: 7, Code: late}})
	save([]int{7}, nil, MarkingWriteoff{FileID: o.ID, SourceRow: new(7), Reason: MarkingWriteoffEdit})
	events, written := f.writeoffs(o.ID), f.written(o.ID)
	if len(events) != 1 || events[0].CodeCount != 1 || len(written) != 4 {
		t.Fatalf("списания %+v, архив %+v", events, written)
	}
	for _, w := range written {
		if (w.Code == late) != isUser(w.WriteoffID, events[0].ID) || w.Code != late && w.WriteoffID != nil {
			t.Errorf("привязка: %+v", w)
		}
	}
}

// Запись статусов не прошла — ни списания, ни архива, коды целы.
func TestSaveMarkingStagesWriteoffsRollback(t *testing.T) {
	f := newShipmentsFixture(t)
	client, cargo := f.user("client", "", RoleClient).ID, f.user("cargo", "", RoleCargo).ID
	for _, tc := range []struct {
		name  string
		want  error
		stale time.Duration
		ship  bool
	}{
		{"заказ изменился", ErrMarkingChanged, time.Second, false},
		{"код в передаче", ErrMarkingCodesShipped, 0, true},
	} {
		o := f.order(client, true, map[int]int{5: 1, 6: 2})
		if tc.ship {
			f.ship(client, cargo, item(o.ID, 6, 1))
		}
		file, err := f.repo.MarkingFile(f.ctx, o.ID)
		if err != nil {
			t.Fatal(err)
		}
		if err := f.guarded(func() error {
			return f.repo.SaveMarkingStages(f.ctx, &file, file.UpdatedAt.Add(-tc.stale), []int{5, 6}, nil,
				MarkingWriteoff{FileID: o.ID, SourceRow: new(5), Reason: MarkingWriteoffStage}, MarkingWriteoff{FileID: o.ID, SourceRow: new(6), Reason: MarkingWriteoffStage})
		}); !errors.Is(err, tc.want) {
			t.Errorf("%s: %v, ждали %v", tc.name, err, tc.want)
		}
		five, _ := f.repo.MarkingCodes(f.ctx, o.ID, 5)
		six, _ := f.repo.MarkingCodes(f.ctx, o.ID, 6)
		if len(f.writeoffs(o.ID)) != 0 || len(f.written(o.ID)) != 0 || !slices.Equal(five, o.codes[5]) || !slices.Equal(six, o.codes[6]) {
			t.Errorf("%s: списания %+v, архив %+v, коды %v %v", tc.name, f.writeoffs(o.ID), f.written(o.ID), five, six)
		}
	}
}

// 5000 строк одного заказа по 10 кодов — запросами, время которых растёт не как «коды × строки» (так было бы 49 с): статистика
// таблиц собрана до списания, то есть новых строк база не ждёт.
func TestSaveMarkingStagesWriteoffsMany(t *testing.T) {
	f := newShipmentsFixture(t)
	const rows, perRow = 5000, 10
	o := f.order(f.user("client", "", RoleClient).ID, true, nil)
	for _, sql := range []string{
		"ANALYZE marking_writeoffs", "ANALYZE marking_written_codes",
		fmt.Sprintf(`INSERT INTO marking_codes (file_id, source_row, code) SELECT %d, r, 'many-%s-' || r || '-' || n FROM generate_series(1, %d) r, generate_series(1, %d) n`,
			o.ID, f.suffix, rows, perRow),
		"SET LOCAL statement_timeout = '15s'",
	} {
		if err := f.repo.db.Exec(sql).Error; err != nil {
			t.Fatal(err)
		}
	}
	file, err := f.repo.MarkingFile(f.ctx, o.ID)
	if err != nil {
		t.Fatal(err)
	}
	removed, events := make([]int, rows), make([]MarkingWriteoff, rows)
	for i := range rows {
		removed[i] = i + 1
		events[i] = MarkingWriteoff{FileID: o.ID, SourceRow: new(i + 1), RowNo: new(i + 1), RowBefore: JSON(`{"sourceRow":1}`), Reason: MarkingWriteoffStage, Ours: true}
	}
	start := time.Now()
	if err := f.repo.SaveMarkingStages(f.ctx, &file, file.UpdatedAt, removed, nil, events...); err != nil {
		t.Fatalf("за %v: %v", time.Since(start), err)
	}
	t.Logf("%d строк, %d кодов: %v", rows, rows*perRow, time.Since(start))
	got := f.writeoffs(o.ID)
	if len(got) != rows || slices.ContainsFunc(got, func(e writeoffRow) bool { return e.CodeCount != perRow }) {
		t.Errorf("списаний %d", len(got))
	}
}

// Удаление заказа: снимок (строки, имена, состояние, число кодов, кто удалил), коды — в архиве и в списании: заказ удалил
// автор-клиент или автор-поставщик — за счёт клиента, администратор или автор-сотрудник — компании; списанные раньше остаются в своём списании. Черновик без кодов — только снимок. Отказ — ни снимка, ни списания, ни архива.
func TestDeleteMarkingFileKeepsSnapshot(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client, author, cargo, admin := f.user("client", "Клиент", RoleClient).ID, f.user("author", "Автор", RoleImporter).ID, f.user("cargo", "", RoleCargo).ID, f.user("admin", "Админ", RoleAdmin).ID
	const table = `[{"sourceRow": 5}, {"sourceRow": 6}]`
	set := func(id int64, values map[string]any) {
		t.Helper()
		if err := repo.db.Model(&MarkingFile{}).Where("id = ?", id).Updates(values).Error; err != nil {
			t.Fatal(err)
		}
	}
	order := func() shipOrder {
		o := f.order(author, true, map[int]int{5: 2, 6: 1})
		f.setClient(o.ID, client)
		set(o.ID, map[string]any{"table_rows": JSON(table), "received_count": 2})
		return o
	}

	o := order()
	sent := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	set(o.ID, map[string]any{"sent_at": sent})
	file, err := repo.MarkingFile(ctx, o.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.SaveMarkingStages(ctx, &file, file.UpdatedAt, []int{6}, nil, MarkingWriteoff{FileID: o.ID, SourceRow: new(6), Reason: MarkingWriteoffEdit, ByID: author}); err != nil {
		t.Fatal(err)
	}
	if err := repo.DeleteMarkingFile(ctx, o.ID, 0, admin); err != nil {
		t.Fatal(err)
	}
	events, files, written := f.writeoffs(o.ID), f.deletedFiles(o.ID), f.written(o.ID)
	if len(events) != 2 || len(files) != 1 || len(written) != 3 {
		t.Fatalf("списания %+v, снимки %+v, архив %+v", events, files, written)
	}
	if e := events[1]; events[0].CodeCount != 1 || e.Reason != MarkingWriteoffDeleted || !e.Ours || e.CodeCount != 2 || e.SourceRow != nil || e.RowNo != nil || e.RowBefore != nil ||
		!isUser(e.ByID, admin) || e.ByName != "Админ" || e.ClientName != "Клиент" || e.ImporterName != "Автор" {
		t.Errorf("списание: %+v", events)
	}
	if d := files[0]; d.Name != "заказ.xlsx" || d.Sheet != "Sheet1" || d.Stage != "received" || d.TableRows != table || !isUser(d.ClientID, client) || d.ClientName != "Клиент" ||
		!isUser(d.ImporterID, author) || d.ImporterName != "Автор" || d.AuthorName != "Автор" || !isUser(d.DeletedBy, admin) || d.DeletedByName != "Админ" || d.RowCount != 2 || d.CodeCount != 2 ||
		d.FileCreatedAt.IsZero() || d.SentAt == nil || !d.SentAt.Equal(sent) || !isUser(d.WriteoffID, events[1].ID) {
		t.Errorf("снимок: %+v", d)
	}
	for _, w := range written {
		want := events[1].ID
		if w.SourceRow == 6 {
			want = events[0].ID
		}
		if !isUser(w.WriteoffID, want) {
			t.Errorf("привязка: %+v", w)
		}
	}

	// Кто платит за коды удалённого заказа.
	supplier := f.user("supplier", "", RoleSupplier).ID
	for _, tc := range []struct {
		name             string
		owner, by, actor int64
		ours             bool
	}{
		{"автор-клиент", client, client, client, false},
		{"автор-поставщик", supplier, supplier, supplier, false},
		{"автор-импортёр", author, author, author, true},
		{"администратор, заказ клиента", client, 0, admin, true},
	} {
		o := f.order(tc.owner, true, map[int]int{5: 2})
		if err := repo.DeleteMarkingFile(ctx, o.ID, tc.by, tc.actor); err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if events := f.writeoffs(o.ID); len(events) != 1 || events[0].Ours != tc.ours || events[0].CodeCount != 2 || events[0].Reason != MarkingWriteoffDeleted || !isUser(events[0].ByID, tc.actor) {
			t.Errorf("%s: %+v", tc.name, events)
		}
	}

	// Без кодов: списания нет, состояние — по счётчикам; импортёр записан в самом снимке.
	for stage, values := range map[string]map[string]any{"draft": {"sent_count": 0}, "moderation": {"sent_count": 2}} {
		o := f.order(author, false, nil)
		set(o.ID, values)
		if err := repo.DeleteMarkingFile(ctx, o.ID, author, author); err != nil {
			t.Fatal(err)
		}
		if files := f.deletedFiles(o.ID); len(files) != 1 || files[0].Stage != stage || files[0].CodeCount != 0 || files[0].WriteoffID != nil || !isUser(files[0].ImporterID, author) || files[0].SentAt != nil || len(f.writeoffs(o.ID)) != 0 {
			t.Errorf("%s: снимки %+v, списания %+v", stage, files, f.writeoffs(o.ID))
		}
	}

	for _, tc := range []struct {
		name string
		by   int64
		want error
		set  func(o shipOrder)
	}{
		{"чужой заказ", cargo, ErrMarkingOwnerChanged, func(shipOrder) {}},
		{"нанесены", author, ErrMarkingApplied, func(o shipOrder) { f.setApplied(o.ID, true) }},
		{"код в передаче, автор", author, ErrMarkingCodesShipped, func(o shipOrder) { f.ship(client, cargo, item(o.ID, 5, 1)) }},
		{"код в передаче, администратор", 0, ErrMarkingCodesShipped, func(o shipOrder) { f.ship(client, cargo, item(o.ID, 5, 1)) }},
	} {
		o := order()
		tc.set(o)
		if err := f.guarded(func() error { return repo.DeleteMarkingFile(ctx, o.ID, tc.by, tc.by) }); !errors.Is(err, tc.want) {
			t.Errorf("%s: %v, ждали %v", tc.name, err, tc.want)
		}
		codes, _ := repo.MarkingCodes(ctx, o.ID, 5)
		if len(f.deletedFiles(o.ID)) != 0 || len(f.writeoffs(o.ID)) != 0 || len(f.written(o.ID)) != 0 || !slices.Equal(codes, o.codes[5]) {
			t.Errorf("%s: отказ оставил след", tc.name)
		}
	}
}

// Код в передаче триггер удалить не даёт и прямым запросом: в архив не попадает и он, и свободный код той же команды.
func TestMarkingWrittenCodesKeepShipped(t *testing.T) {
	f := newShipmentsFixture(t)
	client, cargo := f.user("client", "", RoleClient).ID, f.user("cargo", "", RoleCargo).ID
	o := f.order(client, true, map[int]int{5: 2})
	f.ship(client, cargo, item(o.ID, 5, 1))
	err := f.guarded(func() error { return f.repo.db.Exec("DELETE FROM marking_codes WHERE file_id = ?", o.ID).Error })
	if !errors.Is(markingCodesShipped(err), ErrMarkingCodesShipped) {
		t.Errorf("удаление: %v", err)
	}
	if codes, _ := f.repo.MarkingCodes(f.ctx, o.ID, 5); len(codes) != 2 || len(f.written(o.ID)) != 0 {
		t.Errorf("коды %v, архив %+v", codes, f.written(o.ID))
	}
}

// sent_at: отправка ставит, возврат и отзыв не стирают, запись статусов меняет, только когда он задан (повторная отправка строк).
// У неотправленного заказа его ставит первая запись статусов, а вторая не меняет; запись таблицы без статусов (фото к строке
// черновика) — не ставит.
func TestMarkingSentAt(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client := f.user("client", "", RoleClient).ID
	o := f.order(client, false, nil)
	read := func() MarkingFile {
		t.Helper()
		file, err := repo.MarkingFile(ctx, o.ID)
		if err != nil {
			t.Fatal(err)
		}
		return file
	}
	if err := repo.db.Model(&MarkingFile{}).Where("id = ?", o.ID).Update("row_count", 1).Error; err != nil {
		t.Fatal(err)
	}
	if read().SentAt != nil {
		t.Fatal("sent_at у неотправленного")
	}
	if err := repo.MarkMarkingSent(ctx, o.ID, read().UpdatedAt, nil); err != nil {
		t.Fatal(err)
	}
	first := read()
	if first.SentAt == nil || time.Since(*first.SentAt) > time.Minute {
		t.Fatalf("после отправки: %v", first.SentAt)
	}
	kept := func(name string) {
		t.Helper()
		if got := read(); got.SentAt == nil || !got.SentAt.Equal(*first.SentAt) {
			t.Errorf("%s: %v, было %v", name, got.SentAt, first.SentAt)
		}
	}
	if err := repo.SaveMarkingStages(ctx, &MarkingFile{ID: o.ID, TableRows: JSON("[]"), ProcessingCount: 1}, first.UpdatedAt, nil, nil); err != nil {
		t.Fatal(err)
	}
	kept("запись статусов")
	if err := repo.MarkMarkingReturned(ctx, o.ID); err != nil {
		t.Fatal(err)
	}
	kept("возврат")
	if err := repo.MarkMarkingSent(ctx, o.ID, read().UpdatedAt, nil); err != nil {
		t.Fatal(err)
	}
	if first = read(); first.SentAt == nil {
		t.Fatal("sent_at после повторной отправки")
	}
	if err := repo.WithdrawMarkingFile(ctx, o.ID, client); err != nil {
		t.Fatal(err)
	}
	kept("отзыв")
	again := read()
	later := first.SentAt.Add(time.Hour)
	again.SentAt = &later
	if err := repo.SaveMarkingStages(ctx, &again, again.UpdatedAt, nil, nil); err != nil {
		t.Fatal(err)
	}
	if got := read(); got.SentAt == nil || !got.SentAt.Equal(later) {
		t.Errorf("повторная отправка строк: %v", got.SentAt)
	}

	o = f.order(f.user("importer", "", RoleImporter).ID, false, nil)
	save := func(processing, received int) {
		t.Helper()
		file := read()
		file.SentAt, file.ProcessingCount, file.ReceivedCount = nil, processing, received
		if err := repo.SaveMarkingStages(ctx, &file, file.UpdatedAt, nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	save(0, 0)
	if got := read(); got.SentAt != nil {
		t.Errorf("запись без статусов: %v", got.SentAt)
	}
	save(1, 0)
	if first = read(); first.SentAt == nil || time.Since(*first.SentAt) > time.Minute {
		t.Fatalf("первая запись статусов: %v", first.SentAt)
	}
	save(0, 1)
	kept("вторая запись статусов")
}
