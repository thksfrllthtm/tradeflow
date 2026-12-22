package repository

import (
	"context"
	"errors"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"
)

// Список файлов — только свои (импортеру — и отправленные на модерацию), не читает jsonb таблицы: только счётчики, имя загрузившего — через LEFT JOIN users,
// новые сверху, 200.
// Записи меняют только свои колонки: сохранение без замечаний их не трогает, смена листа сбрасывает проверку.
// Сохранение таблицы и итога проверки — только на том же листе (условие в самом UPDATE), пустая таблица — только
// поверх пустой; не изменено — причина читается вторым запросом.
func TestMarkingFileQueries(t *testing.T) {
	ctx := context.Background()
	repo, recorder := dryRunRepository(t)
	// Updates открывает транзакцию, а в DryRun соединения нет.
	repo.db = repo.db.Session(&gorm.Session{SkipDefaultTransaction: true})
	// run — SQL, выполненный f.
	run := func(f func()) []string {
		from := len(recorder.sql)
		f()
		return recorder.sql[from:]
	}
	list := run(func() { _, _ = repo.MarkingFiles(ctx, 3, false) })
	if all := run(func() { _, _ = repo.MarkingFiles(ctx, AllUsers, true) }); len(all) != 1 || strings.Contains(all[0], "WHERE") {
		t.Errorf("администратору — файлы всех, без фильтра: %v", all)
	}
	one := run(func() { _, _ = repo.MarkingFile(ctx, 7) })
	file := &MarkingFile{ID: 7, TableRows: JSON("[]"), Remarks: JSON("[]"), CheckAI: JSON("{}"), Sheets: JSON(`["Лист1"]`), Sheet: "Лист1", RowCount: 2, ReadyCount: 1, AskCount: 3, RemarkCount: 4,
		CheckedCount: 5, CheckedRows: JSON(`{"2":"ab"}`)}
	created := run(func() {
		_ = repo.CreateMarkingFile(ctx, &MarkingFile{Name: "заказ.xlsx"})
	})
	state := run(func() { _, _ = repo.MarkingFileCheckState(ctx, 7) })
	var tableErr error
	table := run(func() { tableErr = repo.SaveMarkingTable(ctx, file, false, false) })
	tableRemarks := run(func() { _ = repo.SaveMarkingTable(ctx, file, true, false) })
	var clientErr error
	clientTable := run(func() { clientErr = repo.SaveMarkingTable(ctx, file, false, true) })
	// Смена листа — транзакция (в DryRun не открывается): её записи — без неё; файла нет — до удаления кодов не доходит
	// (удаление кодов — TestSaveMarkingStages).
	sheet := run(func() { _ = repo.replaceMarkingSheet(ctx, file) })
	check := run(func() { _ = repo.SaveMarkingCheck(ctx, file) })
	deleted := run(func() { _ = repo.DeleteMarkingFile(ctx, 7) })
	empty := *file
	empty.RowCount = 0
	emptyTable := run(func() { _ = repo.SaveMarkingTable(ctx, &empty, false, false) })
	sources := run(func() { _, _ = repo.MarkingSourceKeys(ctx) })
	var accessErr error
	access := run(func() { _, accessErr = repo.MarkingFileAccess(ctx, 7) })
	// В DryRun строк нет — как файла нет: ErrNotFound. Доступу нужны ещё роль владельца и за кем закреплён заказ.
	if len(access) != 1 || access[0] != `SELECT f.created_by, COALESCE(u.role, '') AS owner_role, f.sent_count, f.assignee_id, `+markingHolder+` AS holder_id FROM marking_files AS f `+
		`LEFT JOIN users u ON u.id = f.created_by WHERE f.id = 7` || !errors.Is(accessErr, ErrNotFound) {
		t.Errorf("владелец файла: %v, %v", access, accessErr)
	}
	if !strings.Contains(one[0], markingHolder+" AS holder_id") || strings.Contains(created[0], "holder_id") {
		t.Errorf("владелец кодов — только в чтении файла: %s\n%s", one[0], created[0])
	}
	// Импортеру — свои, закреплённые за ним, все отправленные и все заказы импортеров.
	listSent := run(func() { _, _ = repo.MarkingFiles(ctx, 3, true) })
	if len(listSent) != 1 || !strings.Contains(listSent[0], "WHERE f.created_by = 3 OR f.assignee_id = 3 OR f.sent_count > 0 OR u.role = 'importer' OR EXISTS (SELECT 1 FROM marking_codes ic") ||
		strings.Contains(list[0], "sent_count > 0") || strings.Contains(listSent[0], markingHolder) || strings.Contains(list[0], "assignee_id = 3") {
		t.Errorf("импортеру — свои, закреплённые, отправленные и заказы импортеров: %v", listSent)
	}
	// Импортер заказа считает сервис: список и файл отдают роль владельца, закрепление и имя принявшего.
	for name, got := range map[string]string{"список": list[0], "файл": one[0]} {
		for _, part := range []string{"LEFT JOIN users a ON a.id = f.assignee_id", "COALESCE(u.role, '') AS created_by_role",
			"COALESCE(NULLIF(a.name, ''), a.email, '') AS assignee_name"} {
			if !strings.Contains(got, part) {
				t.Errorf("%s без %q:\n%s", name, part, got)
			}
		}
	}
	if !strings.Contains(list[0], "f.assignee_id") {
		t.Errorf("список без закрепления:\n%s", list[0])
	}
	// Взять — одним условным UPDATE (из двух одновременных пройдёт один), снять и закрепить — тоже; updated_at не меняется
	// (отправка сравнивает его, чтобы не отправить изменённую таблицу). Не изменено — второй запрос: есть ли файл.
	var takeErr, releaseErr, adminReleaseErr, assignErr error
	take := run(func() { takeErr = repo.TakeMarkingFile(ctx, 7, 3) })
	release := run(func() { releaseErr = repo.ReleaseMarkingFile(ctx, 7, 3) })
	adminRelease := run(func() { adminReleaseErr = repo.ReleaseMarkingFile(ctx, 7, AllUsers) })
	assign := run(func() { assignErr = repo.AssignMarkingFile(ctx, 7, 3) })
	for name, tc := range map[string]struct {
		got  []string
		err  error
		want string
	}{
		"взять": {take, takeErr, `UPDATE "marking_files" SET "assignee_id"=3 WHERE id = 7 AND (sent_count > 0 AND assignee_id IS NULL AND ` +
			`EXISTS (SELECT 1 FROM users u WHERE u.id = marking_files.created_by AND u.role <> 'importer'))`},
		"снять": {release, releaseErr, `UPDATE "marking_files" SET "assignee_id"=NULL WHERE id = 7 AND assignee_id = 3`},
		"снять администратором": {adminRelease, adminReleaseErr, `UPDATE "marking_files" SET "assignee_id"=NULL WHERE id = 7`},
		"закрепить": {assign, assignErr, `UPDATE "marking_files" SET "assignee_id"=3 WHERE id = 7 AND ` +
			`(created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = marking_files.created_by AND u.role = 'importer'))`},
	} {
		if len(tc.got) != 2 || tc.got[0] != tc.want || tc.got[1] != `SELECT "id" FROM "marking_files" WHERE id = 7` ||
			strings.Contains(tc.got[0], "updated_at") || !errors.Is(tc.err, ErrNotFound) {
			t.Errorf("%s: %v, %v", name, tc.got, tc.err)
		}
	}
	// Отправка — только если заказ не менялся с чтения (updated_at — как прочитали); в DryRun строк нет — ErrMarkingChanged.
	// Возврат — только если заказ на модерации; в DryRun строк нет — ErrMarkingNotSent.
	var sentErr, returnedErr error
	at := time.Date(2026, 12, 9, 10, 11, 12, 345678000, time.UTC)
	sent := run(func() { sentErr = repo.MarkMarkingSent(ctx, 7, at, nil) })
	returned := run(func() { returnedErr = repo.MarkMarkingReturned(ctx, 7) })
	if len(sent) != 1 || !strings.Contains(sent[0], `"sent_count"=row_count`) || !strings.Contains(sent[0], `"returned_at"=NULL`) ||
		!strings.Contains(sent[0], `WHERE id = 7 AND updated_at = '2026-12-09 10:11:12.345`) || !errors.Is(sentErr, ErrMarkingChanged) {
		t.Errorf("отправка: %v, %v", sent, sentErr)
	}
	if len(returned) != 1 || !strings.Contains(returned[0], `"sent_count"=0`) || !strings.Contains(returned[0], `"returned_at"=`) ||
		!strings.Contains(returned[0], `"marks_opened_at"=NULL`) || strings.Contains(returned[0], `"returned_at"=NULL`) || !strings.HasSuffix(returned[0], "WHERE id = 7 AND sent_count > 0") ||
		!errors.Is(returnedErr, ErrMarkingNotSent) {
		t.Errorf("возврат: %v, %v", returned, returnedErr)
	}

	for name, got := range map[string][]string{"список": list, "файл": one, "смена листа": sheet, "удаление": deleted, "ключи": sources,
		"создание": created, "состояние проверки": state} {
		if len(got) != 1 {
			t.Fatalf("%s: запросов %d: %v", name, len(got), got)
		}
	}
	for name, got := range map[string][]string{"таблица": table, "таблица с замечаниями": tableRemarks, "проверка": check, "пустая таблица": emptyTable} {
		// В DryRun UPDATE не меняет строк — второй запрос читает лист файла, чтобы назвать причину.
		if len(got) != 2 || !strings.Contains(got[1], `SELECT "sheet" FROM "marking_files" WHERE id = 7`) {
			t.Fatalf("%s: запросы %v", name, got)
		}
	}
	if !errors.Is(tableErr, ErrNotFound) {
		t.Errorf("файла нет: %v", tableErr)
	}
	// Сохранение клиентом — только неотправленного на модерацию заказа (условие в самом UPDATE); остальным — без условия.
	if len(clientTable) != 2 || !strings.HasSuffix(clientTable[0], `WHERE (id = 7 AND sheet = 'Лист1') AND sent_count = 0`) ||
		!errors.Is(clientErr, ErrNotFound) || strings.Contains(table[0], "sent_count") || strings.Contains(emptyTable[0], "sent_count") {
		t.Errorf("сохранение клиентом: %v, %v", clientTable, clientErr)
	}
	emptyClient := run(func() {
		_ = repo.SaveMarkingTable(ctx, &MarkingFile{ID: 7, Sheet: "Лист1", TableRows: JSON("[]")}, false, true)
	})
	if !strings.HasSuffix(emptyClient[0], `WHERE (id = 7 AND sheet = 'Лист1') AND (row_count = 0 AND sent_count = 0)`) {
		t.Errorf("пустая таблица клиентом:\n%s", emptyClient[0])
	}
	for _, part := range []string{"LEFT JOIN users u ON u.id = f.created_by", "WHERE f.created_by = 3 OR " + markingHolder + " = 3", "f.row_count AS rows", "f.checked_at IS NOT NULL AS checked",
		"f.source_key <> '' AS has_source", "ORDER BY f.created_at DESC, f.id DESC", "LIMIT 1000",
		"f.marks_opened_at", "f.checked_count AS checked_rows", "f.sent_count AS sent", "f.created_by,", "f.returned_at", "f.processing_count AS processing", "f.received_count AS received"} {
		if !strings.Contains(list[0], part) {
			t.Errorf("в списке нет %q:\n%s", part, list[0])
		}
	}
	if strings.Contains(list[0], "table_rows") || strings.Contains(list[0], "f.*") {
		t.Errorf("список читает таблицу:\n%s", list[0])
	}
	if !strings.Contains(one[0], "LEFT JOIN users u") || !strings.Contains(one[0], "f.id = 7") {
		t.Errorf("один файл:\n%s", one[0])
	}
	if !strings.Contains(table[0], `"ask_count"=3`) || !strings.Contains(table[0], `"ready_count"=1`) || strings.Contains(table[0], "remarks") ||
		!strings.HasSuffix(table[0], `WHERE id = 7 AND sheet = 'Лист1'`) {
		t.Errorf("таблица без замечаний:\n%s", table[0])
	}
	if !strings.Contains(tableRemarks[0], `"remark_count"=4`) || !strings.HasSuffix(tableRemarks[0], `WHERE id = 7 AND sheet = 'Лист1'`) {
		t.Errorf("таблица с замечаниями:\n%s", tableRemarks[0])
	}
	if !strings.HasSuffix(emptyTable[0], `WHERE (id = 7 AND sheet = 'Лист1') AND row_count = 0`) {
		t.Errorf("пустая таблица:\n%s", emptyTable[0])
	}
	for _, part := range []string{`"checked_at"=NULL`, `"remark_count"=0`, `"sheet"='Лист1'`} {
		if !strings.Contains(sheet[0], part) {
			t.Errorf("смена листа без %q:\n%s", part, sheet[0])
		}
	}
	if !strings.Contains(check[0], `"checked_at"=`) || strings.Contains(check[0], `"checked_at"=NULL`) || strings.Contains(check[0], "table_rows") ||
		!strings.HasSuffix(check[0], `WHERE id = 7 AND sheet = 'Лист1'`) {
		t.Errorf("проверка:\n%s", check[0])
	}
	if !strings.Contains(deleted[0], "DELETE FROM marking_files WHERE id = 7") {
		t.Errorf("удаление:\n%s", deleted[0])
	}
	// Новые колонки: при создании нет client (не используется, в базе DEFAULT '') и checked_rows (NULL по умолчанию), а
	// client_id (миграция 000094) — есть,
	// счётчик проверенных строк — с таблицей и с итогом проверки, смена листа сбрасывает его, отпечатки и счётчики этапов.
	if strings.Contains(created[0], `"client"`) || !strings.Contains(created[0], `"client_id"`) || strings.Contains(created[0], "checked_rows") {
		t.Errorf("создание:\n%s", created[0])
	}
	if state[0] != `SELECT checked_at, checked_rows, remarks, rules_applied_at, marks_opened_at FROM "marking_files" WHERE id = 7 LIMIT 1` {
		t.Errorf("состояние проверки:\n%s", state[0])
	}
	if !strings.Contains(table[0], `"checked_count"=5`) || strings.Contains(table[0], "checked_rows") {
		t.Errorf("таблица без счётчика проверенных:\n%s", table[0])
	}
	if !strings.Contains(check[0], `"checked_count"=5`) || !strings.Contains(check[0], `"checked_rows"='{"2":"ab"}'`) {
		t.Errorf("проверка без отпечатков:\n%s", check[0])
	}
	for _, part := range []string{`"checked_count"=0`, `"checked_rows"=NULL`, `"sent_count"=0`, `"processing_count"=0`, `"received_count"=0`, `"rules_applied_at"=NULL`, `"marks_opened_at"=NULL`} {
		if !strings.Contains(sheet[0], part) {
			t.Errorf("смена листа без %q:\n%s", part, sheet[0])
		}
	}
	if sources[0] != `SELECT "source_key" FROM "marking_files" WHERE source_key <> ''` {
		t.Errorf("ключи исходников:\n%s", sources[0])
	}
	// Счётчики статусов строк пишутся с таблицей и сбрасываются сменой листа; в списке — отклонённые.
	if !strings.Contains(list[0], "f.rejected_count AS rejected") {
		t.Errorf("в списке нет отклонённых:\n%s", list[0])
	}
	for _, part := range []string{`"processing_count"=0`, `"received_count"=0`, `"rejected_count"=0`} {
		if !strings.Contains(table[0], part) || !strings.Contains(sheet[0], part) {
			t.Errorf("таблица или смена листа без %q:\n%s\n%s", part, table[0], sheet[0])
		}
	}
	// Отправка с таблицей (снято отклонение строк) — та же условная запись ставит таблицу, rejected_count = 0 и закрывает маркировки.
	withRows := run(func() { _ = repo.MarkMarkingSent(ctx, 7, at, JSON(`[{"sourceRow":2}]`)) })
	if len(withRows) != 1 || !strings.Contains(withRows[0], `"table_rows"='[{"sourceRow":2}]'`) || !strings.Contains(withRows[0], `"rejected_count"=0`) ||
		!strings.Contains(withRows[0], `"marks_opened_at"=NULL`) || strings.Contains(sent[0], "marks_opened_at") ||
		!strings.Contains(withRows[0], "WHERE id = 7 AND updated_at = ") || strings.Contains(sent[0], "table_rows") || strings.Contains(sent[0], "rejected_count") {
		t.Errorf("отправка с таблицей: %v; без таблицы: %v", withRows, sent)
	}
	codes := run(func() { _, _ = repo.MarkingCodes(ctx, 7, 5) })
	rowsCodes := run(func() { _, _ = repo.MarkingRowsCodes(ctx, 7, []int{5, 6}, 0) })
	if len(rowsCodes) != 1 || rowsCodes[0] != `SELECT "source_row","code" FROM "marking_codes" WHERE file_id = 7 AND source_row IN (5,6) ORDER BY id` {
		t.Errorf("коды строк: %v", rowsCodes)
	}
	// Удаление кодов — транзакция (в DryRun не открывается): её записи — без неё; сначала блокируется заказ.
	deleteRows := run(func() { _ = repo.deleteMarkingCodes(ctx, 7, []int{5, 6}) })
	deleteNone := run(func() { _ = repo.DeleteMarkingCodes(ctx, 7, nil) })
	if len(codes) != 1 || codes[0] != `SELECT "code" FROM "marking_codes" WHERE file_id = 7 AND source_row = 5 ORDER BY id` {
		t.Errorf("коды строки: %v", codes)
	}
	if len(deleteRows) != 2 || deleteRows[0] != `SELECT "id" FROM "marking_files" WHERE id = 7 FOR NO KEY UPDATE` ||
		deleteRows[1] != `DELETE FROM "marking_codes" WHERE file_id = 7 AND source_row IN (5,6)` || len(deleteNone) != 0 {
		t.Errorf("удаление кодов: %v %v", deleteRows, deleteNone)
	}
}

// Статусы строк на настоящей базе (TEST_DATABASE_URL, иначе тест пропускается; всё — в транзакции, которая
// откатывается): updated_at не как прочитали — ErrMarkingChanged, ничего не записано; как прочитали — таблица, счётчики
// и updated_at новые, коды строк removed удалены, новые вставлены (по порядку id); повтор кода — ошибка, ничего не
// записано.
// Номера коробки: n штук по возрастанию, не меньше 15271, следующий вызов — только большие (последовательность не
// откатывается с транзакцией: номера теста пропадают, пропуски допустимы).
func TestNextMarkingBoxNumbers(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL не задан")
	}
	repo, err := Open(url)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	first, err := repo.NextMarkingBoxNumbers(ctx, 3)
	if err != nil {
		t.Fatal(err)
	}
	if len(first) != 3 || first[0] < 15271 || !slices.IsSorted(first) || len(slices.Compact(slices.Clone(first))) != 3 {
		t.Fatalf("номера %v", first)
	}
	next, err := repo.NextMarkingBoxNumbers(ctx, 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(next) != 1 || next[0] <= first[2] {
		t.Errorf("следующий %v после %v", next, first)
	}
}

func TestSaveMarkingStages(t *testing.T) {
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
	defer tx.Rollback()
	repo := &Repository{db: tx}
	ctx := context.Background()
	old := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	file := MarkingFile{Name: "заказ.xlsx", Sheets: JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: JSON("[]"), Remarks: JSON("[]"), CheckAI: JSON("{}"), UpdatedAt: old}
	if err := repo.CreateMarkingFile(ctx, &file); err != nil {
		t.Fatal(err)
	}
	suffix := time.Now().Format("20060102150405.000000000")
	code := func(row int, name string) MarkingCode {
		return MarkingCode{FileID: file.ID, SourceRow: row, Code: name + "-" + suffix}
	}
	if err := repo.SaveMarkingStages(ctx, &file, old, nil, []MarkingCode{code(5, "a"), code(5, "b"), code(6, "c")}); err != nil {
		t.Fatalf("выдача: %v", err)
	}
	read, err := repo.MarkingFile(ctx, file.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !read.UpdatedAt.After(old) {
		t.Errorf("updated_at не изменился: %v", read.UpdatedAt)
	}
	if codes, err := repo.MarkingCodes(ctx, file.ID, 5); err != nil || !slices.Equal(codes, []string{"a-" + suffix, "b-" + suffix}) {
		t.Errorf("коды строки 5: %v, %v", codes, err)
	}
	stale := file
	stale.TableRows, stale.ReceivedCount = JSON(`[{"sourceRow":5}]`), 2
	if err := repo.SaveMarkingStages(ctx, &stale, old, []int{5}, nil); !errors.Is(err, ErrMarkingChanged) {
		t.Errorf("устаревшее чтение: %v", err)
	}
	if codes, _ := repo.MarkingCodes(ctx, file.ID, 5); len(codes) != 2 {
		t.Errorf("устаревшее чтение удалило коды: %v", codes)
	}
	if err := repo.SaveMarkingStages(ctx, &stale, read.UpdatedAt, []int{6}, []MarkingCode{code(7, "a")}); err == nil {
		t.Error("повтор кода без ошибки")
	}
	if err := repo.SaveMarkingStages(ctx, &stale, read.UpdatedAt, []int{5}, []MarkingCode{code(7, "d")}); err != nil {
		t.Fatalf("снятие: %v", err)
	}
	after, err := repo.MarkingFile(ctx, file.ID)
	if err != nil {
		t.Fatal(err)
	}
	five, _ := repo.MarkingCodes(ctx, file.ID, 5)
	six, _ := repo.MarkingCodes(ctx, file.ID, 6)
	seven, _ := repo.MarkingCodes(ctx, file.ID, 7)
	if after.ReceivedCount != 2 || string(after.TableRows) != `[{"sourceRow": 5}]` || len(five) != 0 || len(six) != 1 || len(seven) != 1 {
		t.Errorf("после снятия: received %d, таблица %s, коды %v %v %v", after.ReceivedCount, after.TableRows, five, six, seven)
	}
	// Смена листа той же транзакцией удаляет все коды файла и обнуляет счётчики; файла нет — ErrNotFound.
	sheet := MarkingFile{ID: file.ID, Sheets: JSON(`["Sheet1","Второй"]`), Sheet: "Второй", TableRows: JSON("[]")}
	if err := repo.ReplaceMarkingSheet(ctx, &sheet); err != nil {
		t.Fatalf("смена листа: %v", err)
	}
	changed, err := repo.MarkingFile(ctx, file.ID)
	if err != nil {
		t.Fatal(err)
	}
	six, _ = repo.MarkingCodes(ctx, file.ID, 6)
	seven, _ = repo.MarkingCodes(ctx, file.ID, 7)
	if changed.Sheet != "Второй" || changed.ReceivedCount != 0 || changed.RejectedCount != 0 || len(six) != 0 || len(seven) != 0 {
		t.Errorf("после смены листа: лист %q, received %d, коды %v %v", changed.Sheet, changed.ReceivedCount, six, seven)
	}
	if err := repo.ReplaceMarkingSheet(ctx, &MarkingFile{ID: -1, Sheets: JSON("[]"), TableRows: JSON("[]")}); !errors.Is(err, ErrNotFound) {
		t.Errorf("смена листа без файла: %v", err)
	}
}

// Открыть маркировки клиенту — одним условным UPDATE только marks_opened_at (время, не NULL): заказ не менялся с чтения
// (отправку на модерацию проверяет сервис: заказу сотрудника она не нужна); updated_at не записывается. Не изменено (в DryRun строк нет) — ErrMarkingChanged.
func TestOpenMarkingMarksQuery(t *testing.T) {
	repo, recorder := dryRunRepository(t)
	repo.db = repo.db.Session(&gorm.Session{SkipDefaultTransaction: true})
	at := time.Date(2026, 12, 9, 10, 11, 12, 345678000, time.UTC)
	err := repo.OpenMarkingMarks(context.Background(), 7, at)
	got := recorder.sql
	if len(got) != 1 || !strings.HasPrefix(got[0], `UPDATE "marking_files" SET "marks_opened_at"='`) || strings.Contains(got[0], `"updated_at"`) ||
		!strings.Contains(got[0], `WHERE id = 7 AND updated_at = '2026-12-09 10:11:12.345`) || strings.Contains(got[0], "sent_count") ||
		!errors.Is(err, ErrMarkingChanged) {
		t.Errorf("открыть маркировки: %v, %v", got, err)
	}
}

// Доступ клиента к маркировкам на настоящей базе (TEST_DATABASE_URL, иначе тест пропускается; всё — в транзакции, которая
// откатывается): открывается только заказ с прочитанным updated_at, updated_at тот же, отметка видна в
// файле, состоянии и списке; запись статусов без изменений доступ оставляет, а смена статусов, выдача, возврат, отзыв и
// смена листа — закрывают.
func TestOpenMarkingMarks(t *testing.T) {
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
	defer tx.Rollback()
	repo := &Repository{db: tx}
	ctx := context.Background()
	suffix := time.Now().Format("20060102150405.000000000")
	client, err := repo.CreateUserWithRole(ctx, "open-marks-"+suffix+"@test.kz", "hash", "", RoleClient)
	if err != nil {
		t.Fatal(err)
	}
	old := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	add := func(sent int) MarkingFile {
		t.Helper()
		file := MarkingFile{Name: "заказ.xlsx", Sheets: JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: JSON("[]"), Remarks: JSON("[]"),
			CheckAI: JSON("{}"), RowCount: 1, SentCount: sent, CreatedBy: &client.ID, UpdatedAt: old}
		if err := repo.CreateMarkingFile(ctx, &file); err != nil {
			t.Fatal(err)
		}
		return file
	}
	read := func(id int64) MarkingFile {
		t.Helper()
		file, err := repo.MarkingFile(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		return file
	}

	add(0)
	file := add(1)
	if err := repo.OpenMarkingMarks(ctx, file.ID, old.Add(time.Second)); !errors.Is(err, ErrMarkingChanged) || read(file.ID).MarksOpenedAt != nil {
		t.Errorf("устаревшее чтение: %v", err)
	}
	if err := repo.OpenMarkingMarks(ctx, file.ID, old); err != nil {
		t.Fatalf("открыть: %v", err)
	}
	if after := read(file.ID); after.MarksOpenedAt == nil || !after.UpdatedAt.Equal(old) {
		t.Errorf("после открытия: marks_opened_at %v, updated_at %v", after.MarksOpenedAt, after.UpdatedAt)
	}
	if state, err := repo.MarkingFileCheckState(ctx, file.ID); err != nil || state.MarksOpenedAt == nil {
		t.Errorf("состояние: %v, %v", state.MarksOpenedAt, err)
	}
	items, err := repo.MarkingFiles(ctx, client.ID, false)
	if err != nil || len(items) != 2 {
		t.Fatalf("список: %d, %v", len(items), err)
	}
	for _, item := range items {
		if (item.MarksOpenedAt != nil) != (item.ID == file.ID) {
			t.Errorf("список, заказ %d: marks_opened_at %v", item.ID, item.MarksOpenedAt)
		}
		if item.UpdatedAt.IsZero() {
			t.Errorf("список, заказ %d: updated_at пустой", item.ID)
		}
	}

	for _, tc := range []struct {
		name string
		open bool
		act  func(file *MarkingFile) error
	}{
		{"статусы без изменений", true, func(f *MarkingFile) error { return repo.SaveMarkingStages(ctx, f, old, nil, nil) }},
		{"смена статуса", false, func(f *MarkingFile) error { return repo.SaveMarkingStages(ctx, f, old, []int{5}, nil) }},
		{"выдача", false, func(f *MarkingFile) error {
			return repo.SaveMarkingStages(ctx, f, old, nil, []MarkingCode{{FileID: f.ID, SourceRow: 5, Code: "open-" + suffix}})
		}},
		{"возврат", false, func(f *MarkingFile) error { return repo.MarkMarkingReturned(ctx, f.ID) }},
		{"отзыв", false, func(f *MarkingFile) error { return repo.WithdrawMarkingFile(ctx, f.ID, client.ID) }},
		{"смена листа", false, func(f *MarkingFile) error { return repo.ReplaceMarkingSheet(ctx, f) }},
		{"таблица, строка без маркировки", false, func(f *MarkingFile) error { return repo.SaveMarkingTable(ctx, f, false, false) }},
		{"таблица, все с маркировкой", true, func(f *MarkingFile) error {
			f.ReceivedCount = f.RowCount
			return repo.SaveMarkingTable(ctx, f, false, false)
		}},
	} {
		file := add(1)
		if err := repo.OpenMarkingMarks(ctx, file.ID, old); err != nil {
			t.Fatalf("%s: открыть: %v", tc.name, err)
		}
		if err := tc.act(&file); err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if after := read(file.ID); (after.MarksOpenedAt != nil) != tc.open {
			t.Errorf("%s: marks_opened_at %v", tc.name, after.MarksOpenedAt)
		}
	}
}

// Отозвать с модерации — одним условным UPDATE (владелец, отправлен, никем не взят): sent_count = 0, marks_opened_at = NULL и updated_at,
// returned_at и assignee_id не трогает. Не изменено — второй запрос: есть ли файл этого владельца (в DryRun нет —
// ErrNotFound).
func TestWithdrawMarkingFileQuery(t *testing.T) {
	repo, recorder := dryRunRepository(t)
	repo.db = repo.db.Session(&gorm.Session{SkipDefaultTransaction: true})
	err := repo.WithdrawMarkingFile(context.Background(), 7, 3)
	got := recorder.sql
	if len(got) != 2 || !strings.HasPrefix(got[0], `UPDATE "marking_files" SET "marks_opened_at"=NULL,"sent_count"=0,"updated_at"=`) ||
		!strings.HasSuffix(got[0], `WHERE id = 7 AND created_by = 3 AND sent_count > 0 AND assignee_id IS NULL AND received_count = 0`) ||
		strings.Contains(got[0], "returned_at") || strings.Contains(got[0], `"assignee_id"=`) ||
		got[1] != `SELECT "id" FROM "marking_files" WHERE id = 7 AND created_by = 3` || !errors.Is(err, ErrNotFound) {
		t.Errorf("отозвать: %v, %v", got, err)
	}
}

// Отозвать с модерации на настоящей базе (TEST_DATABASE_URL, иначе тест пропускается; всё — в транзакции, которая
// откатывается): свой отправленный свободный — sent_count = 0, updated_at новый, returned_at и закрепление не тронуты;
// чужой и несуществующий — ErrNotFound; взятый импортером и неотправленный — ErrMarkingNotFree, не изменены. Возврат
// (MarkMarkingReturned) отозванного — ErrMarkingNotSent, не изменён; отправленного — sent_count = 0, returned_at новый.
func TestWithdrawMarkingFile(t *testing.T) {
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
	defer tx.Rollback()
	repo := &Repository{db: tx}
	ctx := context.Background()
	suffix := time.Now().Format("20060102150405.000000000")
	user := func(name, role string) int64 {
		created, err := repo.CreateUserWithRole(ctx, "withdraw-"+name+"-"+suffix+"@test.kz", "hash", "", role)
		if err != nil {
			t.Fatal(err)
		}
		return created.ID
	}
	client, other, importer := user("client", RoleClient), user("other", RoleClient), user("importer", RoleImporter)
	old := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	returned := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	add := func(sent int, assignee *int64) int64 {
		file := MarkingFile{Name: "заказ.xlsx", Sheets: JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: JSON("[]"), Remarks: JSON("[]"),
			CheckAI: JSON("{}"), RowCount: 1, SentCount: sent, CreatedBy: &client, AssigneeID: assignee, ReturnedAt: &returned, UpdatedAt: old}
		if err := repo.CreateMarkingFile(ctx, &file); err != nil {
			t.Fatal(err)
		}
		return file.ID
	}
	free, taken, draft := add(1, nil), add(1, &importer), add(0, nil)
	read := func(id int64) MarkingFile {
		t.Helper()
		file, err := repo.MarkingFile(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		return file
	}

	if err := repo.WithdrawMarkingFile(ctx, free, other); !errors.Is(err, ErrNotFound) || read(free).SentCount != 1 {
		t.Errorf("чужой: %v, sent %d", err, read(free).SentCount)
	}
	if err := repo.WithdrawMarkingFile(ctx, -1, client); !errors.Is(err, ErrNotFound) {
		t.Errorf("нет заказа: %v", err)
	}
	for name, id := range map[string]int64{"взят импортером": taken, "не отправлен": draft} {
		before := read(id)
		if err := repo.WithdrawMarkingFile(ctx, id, client); !errors.Is(err, ErrMarkingNotFree) {
			t.Errorf("%s: %v", name, err)
		}
		if after := read(id); after.SentCount != before.SentCount || !after.UpdatedAt.Equal(before.UpdatedAt) {
			t.Errorf("%s: изменён: sent %d → %d, updated_at %v → %v", name, before.SentCount, after.SentCount, before.UpdatedAt, after.UpdatedAt)
		}
	}
	if err := repo.WithdrawMarkingFile(ctx, free, client); err != nil {
		t.Fatalf("свой свободный: %v", err)
	}
	if after := read(free); after.SentCount != 0 || !after.UpdatedAt.After(old) || after.ReturnedAt == nil || !after.ReturnedAt.Equal(returned) ||
		after.AssigneeID != nil {
		t.Errorf("после отзыва: sent %d, updated_at %v, returned_at %v, assignee %v", after.SentCount, after.UpdatedAt, after.ReturnedAt, after.AssigneeID)
	}
	if err := repo.WithdrawMarkingFile(ctx, free, client); !errors.Is(err, ErrMarkingNotFree) {
		t.Errorf("повторный отзыв: %v", err)
	}

	// Возврат после отзыва (гонка «вернуть ↔ отозвать») — ErrMarkingNotSent, заказ не тронут; отправленный — возвращён.
	before := read(free)
	if err := repo.MarkMarkingReturned(ctx, free); !errors.Is(err, ErrMarkingNotSent) {
		t.Errorf("возврат отозванного: %v", err)
	}
	if after := read(free); after.ReturnedAt == nil || !after.ReturnedAt.Equal(returned) || !after.UpdatedAt.Equal(before.UpdatedAt) || after.SentCount != 0 {
		t.Errorf("отозванный после возврата: sent %d, updated_at %v → %v, returned_at %v", after.SentCount, before.UpdatedAt, after.UpdatedAt, after.ReturnedAt)
	}
	if err := repo.MarkMarkingReturned(ctx, taken); err != nil {
		t.Fatalf("возврат отправленного: %v", err)
	}
	if after := read(taken); after.SentCount != 0 || after.ReturnedAt == nil || !after.ReturnedAt.After(returned) || !after.UpdatedAt.After(old) {
		t.Errorf("отправленный после возврата: sent %d, updated_at %v, returned_at %v", after.SentCount, after.UpdatedAt, after.ReturnedAt)
	}
}

// Отметка «Заполнить по правилу» — одним условным UPDATE только rules_applied_at (время, не NULL) и только на том же
// листе; не изменено — второй запрос читает лист файла, чтобы назвать причину (в DryRun строк нет — ErrNotFound).
func TestMarkMarkingRulesAppliedQuery(t *testing.T) {
	ctx := context.Background()
	repo, recorder := dryRunRepository(t)
	repo.db = repo.db.Session(&gorm.Session{SkipDefaultTransaction: true})
	err := repo.MarkMarkingRulesApplied(ctx, 7, "Лист1")
	got := recorder.sql
	if len(got) != 2 || !strings.HasPrefix(got[0], `UPDATE "marking_files" SET "rules_applied_at"='`) ||
		!strings.HasSuffix(got[0], `WHERE id = 7 AND sheet = 'Лист1'`) || strings.Contains(got[0], "table_rows") ||
		!strings.Contains(got[1], `SELECT "sheet" FROM "marking_files" WHERE id = 7`) || !errors.Is(err, ErrNotFound) {
		t.Errorf("отметка правила: %v, %v", got, err)
	}
}

// Клиент заказа (на настоящей базе: TEST_DATABASE_URL): client_id пишется той же вставкой, файл и список отдают его имя
// (пустое — email); выбор клиента — только действующие клиенты по имени, затем id; удаление клиента обнуляет client_id,
// а создатель-сотрудник при этом остаётся.
func TestMarkingFileClient(t *testing.T) {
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
	defer tx.Rollback()
	repo := &Repository{db: tx}
	ctx := context.Background()
	suffix := time.Now().Format("20060102150405.000000000")
	n := 0
	user := func(name, role string) User {
		t.Helper()
		n++
		created, err := repo.CreateUserWithRole(ctx, "order-client-"+role+strconv.Itoa(n)+"-"+suffix+"@test.kz", "hash", name, role)
		if err != nil {
			t.Fatal(err)
		}
		return created
	}
	admin, importer := user("Админ", RoleAdmin), user("Импортер", RoleImporter)
	unnamed, named, twin, blocked := user("", RoleClient), user("Яна "+suffix, RoleClient), user("Яна "+suffix, RoleClient), user("Блок", RoleClient)
	if _, err := repo.UpdateUser(ctx, blocked.ID, map[string]any{"disabled_at": time.Now()}); err != nil {
		t.Fatal(err)
	}

	file := MarkingFile{Name: "заказ.xlsx", Sheets: JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: JSON("[]"), Remarks: JSON("[]"),
		CheckAI: JSON("{}"), CreatedBy: &importer.ID, ClientID: &named.ID}
	if err := repo.CreateMarkingFile(ctx, &file); err != nil {
		t.Fatal(err)
	}
	other := MarkingFile{Name: "второй.xlsx", Sheets: JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: JSON("[]"), Remarks: JSON("[]"),
		CheckAI: JSON("{}"), CreatedBy: &importer.ID, ClientID: &unnamed.ID}
	if err := repo.CreateMarkingFile(ctx, &other); err != nil {
		t.Fatal(err)
	}
	if read, err := repo.MarkingFile(ctx, file.ID); err != nil || read.ClientID == nil || *read.ClientID != named.ID || read.ClientName != named.Name {
		t.Errorf("файл: %v %v %q", err, read.ClientID, read.ClientName)
	}
	items, err := repo.MarkingFiles(ctx, importer.ID, false)
	if err != nil || len(items) != 2 || items[0].ID != other.ID || items[0].ClientName != unnamed.Email || items[1].ClientName != named.Name ||
		items[1].ClientID == nil || *items[1].ClientID != named.ID {
		t.Errorf("список: %v %+v", err, items)
	}

	clients, err := repo.MarkingClients(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var ours []MarkingClient
	for _, client := range clients {
		if slices.Contains([]int64{admin.ID, importer.ID, unnamed.ID, named.ID, twin.ID, blocked.ID}, client.ID) {
			ours = append(ours, client)
		}
	}
	// Имя без имени — email («order-client-client-…» латиницей — раньше кириллицы «Яна»), одинаковые имена — по id.
	want := []MarkingClient{{unnamed.ID, unnamed.Email}, {named.ID, named.Name}, {twin.ID, twin.Name}}
	if !slices.Equal(ours, want) {
		t.Errorf("клиенты %+v, ждали %+v", ours, want)
	}

	if _, err := repo.DeleteUser(ctx, named.ID, admin.ID); err != nil {
		t.Fatal(err)
	}
	if read, err := repo.MarkingFile(ctx, file.ID); err != nil || read.ClientID != nil || read.ClientName != "" || read.CreatedBy == nil ||
		*read.CreatedBy != importer.ID {
		t.Errorf("после удаления клиента: %v клиент %v %q, создатель %v", err, read.ClientID, read.ClientName, read.CreatedBy)
	}
}

// Клиент созданного заказа (на настоящей базе): не указанного ставит всегда; другого — пока заказ с прежним не связан.
func TestSetMarkingClient(t *testing.T) {
	f := newShipmentsFixture(t)
	staff, supplier, cargo := f.user("staff", "Модератор", RoleModerator), f.user("supplier", "Поставщик", RoleSupplier), f.user("cargo", "Карго", RoleCargo)
	first, second := f.user("first", "L044", RoleClient), f.user("second", "L577", RoleClient)
	set := func(name string, id int64, client User, want error) {
		t.Helper()
		before, _ := f.repo.MarkingFile(f.ctx, id)
		if err := f.repo.SetMarkingClient(f.ctx, id, client.ID); !errors.Is(err, want) {
			t.Fatalf("%s: %v, ждали %v", name, err, want)
		}
		after, _ := f.repo.MarkingFile(f.ctx, id)
		if want == nil && (after.ClientID == nil || *after.ClientID != client.ID || !after.UpdatedAt.After(before.UpdatedAt)) {
			t.Errorf("%s: клиент %v, изменён %v", name, after.ClientID, after.UpdatedAt)
		}
		if want != nil && after.ClientName != before.ClientName {
			t.Errorf("%s: клиент изменился: %q", name, after.ClientName)
		}
	}
	order := f.order(staff.ID, false, map[int]int{2: 1})
	set("не указан", order.ID, first, nil)
	set("сменить", order.ID, second, nil)
	f.setOpened(order.ID, true)
	set("маркировки открыты", order.ID, first, ErrMarkingClientFixed)

	unset := f.order(staff.ID, true, map[int]int{2: 1})
	set("открыт, но клиента нет", unset.ID, first, nil)

	own := f.order(first.ID, false, map[int]int{2: 1})
	set("заказ клиента без клиента", own.ID, first, nil)
	set("создал сам клиент", own.ID, second, ErrMarkingClientFixed)

	sent := f.order(supplier.ID, true, map[int]int{2: 1})
	f.ship(supplier.ID, cargo.ID, MarkingShipmentItem{FileID: sent.ID, SourceRow: 2, Count: 1})
	set("коды отправлены, клиента нет", sent.ID, first, nil)
	f.setOpened(sent.ID, false)
	set("коды отправлены", sent.ID, second, ErrMarkingClientFixed)
	set("нет заказа", -1, first, ErrNotFound)
}
