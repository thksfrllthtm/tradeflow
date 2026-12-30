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
	table := run(func() { tableErr = repo.saveMarkingTable(ctx, file, false, false) })
	tableRemarks := run(func() { _ = repo.saveMarkingTable(ctx, file, true, false) })
	var clientErr error
	clientTable := run(func() { clientErr = repo.saveMarkingTable(ctx, file, false, true) })
	// Смена листа — транзакция (в DryRun не открывается): её записи — без неё; файла нет — до удаления кодов не доходит
	// (удаление кодов — TestSaveMarkingStages).
	var sheetErr error
	sheet := run(func() { sheetErr = repo.replaceMarkingSheet(ctx, file) })
	check := run(func() { _ = repo.SaveMarkingCheck(ctx, file) })
	// Снимок и списание кодов — в той же транзакции (TestDeleteMarkingFileKeepsSnapshot).
	deleted := run(func() { _ = repo.deleteMarkingFile(ctx, 7, 0) })
	empty := *file
	empty.RowCount = 0
	emptyTable := run(func() { _ = repo.saveMarkingTable(ctx, &empty, false, false) })
	sources := run(func() { _, _ = repo.MarkingSourceKeys(ctx) })
	var accessErr error
	access := run(func() { _, accessErr = repo.MarkingFileAccess(ctx, 7) })
	// В DryRun строк нет — как файла нет: ErrNotFound. Доступу нужны ещё роль владельца и за кем закреплён заказ.
	if len(access) != 1 || access[0] != `SELECT f.created_by, COALESCE(u.role, '') AS owner_role, f.sent_count, f.returned_at IS NOT NULL AS returned, f.assignee_id, `+markingHolder+` AS holder_id, COALESCE(`+markingNoLogin("cl")+`, false) AS client_no_login, f.edit_open_count > 0 AS edit_open, f.marks_opened_at IS NOT NULL AS marks_opened, f.rows_asked, f.edit_asked_count AS edit_asked FROM marking_files AS f `+
		`LEFT JOIN users u ON u.id = f.created_by LEFT JOIN users cl ON cl.id = f.client_id WHERE f.id = 7` || !errors.Is(accessErr, ErrNotFound) {
		t.Errorf("владелец файла: %v, %v", access, accessErr)
	}
	if !strings.Contains(one[0], markingHolder+" AS holder_id") || strings.Contains(created[0], "holder_id") {
		t.Errorf("владелец кодов — только в чтении файла: %s\n%s", one[0], created[0])
	}
	// Импортеру — свои, закреплённые за ним возвращённые, все отправленные и все заказы импортеров.
	listSent := run(func() { _, _ = repo.MarkingFiles(ctx, 3, true) })
	if len(listSent) != 1 || !strings.Contains(listSent[0], "WHERE f.created_by = 3 OR f.sent_count > 0 OR f.assignee_id = 3 AND f.returned_at IS NOT NULL OR u.role = 'importer' OR EXISTS (SELECT 1 FROM marking_codes ic") ||
		strings.Contains(list[0], "sent_count > 0") || strings.Contains(listSent[0], markingHolder) || strings.Contains(list[0], "assignee_id = 3") {
		t.Errorf("импортеру — свои, закреплённые, отправленные и заказы импортеров: %v", listSent)
	}
	// Импортер заказа считает сервис: список и файл отдают роль владельца, закрепление и имя принявшего.
	for name, got := range map[string]string{"список": list[0], "файл": one[0]} {
		for _, part := range []string{"LEFT JOIN users a ON a.id = f.assignee_id", "COALESCE(u.role, '') AS created_by_role",
			"COALESCE(NULLIF(a.company, ''), NULLIF(a.name, ''), a.email, '') AS assignee_name"} {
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
		"снять": {release, releaseErr, `UPDATE "marking_files" SET "assignee_id"=NULL WHERE id = 7 AND (assignee_id = 3 AND (sent_count > 0 OR returned_at IS NOT NULL))`},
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
	// Возврат — транзакция (в DryRun не открывается): TestMarkMarkingReturnedShipped. Отправка, таблица и клиент заказа — тоже
	// (открытие маркировок той же транзакцией — TestReadyMarksWrites): здесь — только их записи.
	var sentErr error
	at := time.Date(2026, 12, 9, 10, 11, 12, 345678000, time.UTC)
	sent := run(func() { sentErr = repo.markMarkingSent(ctx, 7, at, nil) })
	if len(sent) != 1 || !strings.Contains(sent[0], `"sent_count"=row_count`) || !strings.Contains(sent[0], `"returned_at"=NULL`) ||
		!strings.Contains(sent[0], `WHERE id = 7 AND updated_at = '2026-12-09 10:11:12.345`) || !errors.Is(sentErr, ErrMarkingChanged) {
		t.Errorf("отправка: %v, %v", sent, sentErr)
	}

	// Смена листа — только пока у строк нет кодов (условие в самом UPDATE: коды могли выдать, пока лист разбирался); в
	// DryRun строк нет — второй запрос ищет файл, чтобы назвать причину.
	if len(sheet) != 2 || !strings.HasSuffix(sheet[0], `WHERE id = 7 AND received_count = 0`) || sheet[1] != `SELECT "id" FROM "marking_files" WHERE id = 7` ||
		!errors.Is(sheetErr, ErrNotFound) {
		t.Errorf("смена листа: %v, %v", sheet, sheetErr)
	}
	// Удаление — с проверкой автора, а у автора — и отметок «Коды нанесены» (администратору отметка не мешает; на коды в
	// передаче откажет триггер); в DryRun строк нет — второй запрос ищет заказ: нет его, сменился автор, коды в передаче или
	// стоит отметка.
	if len(deleted) != 2 || deleted[0] != `DELETE FROM marking_files WHERE id = 7 AND (0 = 0 OR created_by = 0 AND NOT table_rows @> '[{"applied": true}]')` ||
		deleted[1] != `SELECT 0 = 0 OR COALESCE(created_by = 0, false) AS own, `+
			`EXISTS (SELECT 1 FROM marking_codes c WHERE c.file_id = marking_files.id AND c.shipment_id IS NOT NULL) AS shipped FROM marking_files WHERE id = 7` {
		t.Errorf("удаление: %v", deleted)
	}
	for name, got := range map[string][]string{"список": list, "файл": one,
		"создание": created, "состояние проверки": state} {
		if len(got) != 1 {
			t.Fatalf("%s: запросов %d: %v", name, len(got), got)
		}
	}
	for name, got := range map[string][]string{"таблица": table, "таблица с замечаниями": tableRemarks, "проверка": check, "пустая таблица": emptyTable} {
		// В DryRun UPDATE не меняет строк — второй запрос читает лист файла, чтобы назвать причину.
		if len(got) != 2 || !strings.Contains(got[1], `SELECT "sheet","updated_at" FROM "marking_files" WHERE id = 7`) {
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
		_ = repo.saveMarkingTable(ctx, &MarkingFile{ID: 7, Sheet: "Лист1", TableRows: JSON("[]")}, false, true)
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
	if !strings.Contains(table[0], `"checked_count"=5`) || !strings.Contains(table[0], `"checked_rows"='{"2":"ab"}'`) {
		t.Errorf("таблица без счётчика проверенных или отпечатков:\n%s", table[0])
	}
	// Отпечатков в заказе нет — сохранённые запись таблицы не трогает.
	for _, prints := range []JSON{nil, JSON("null")} {
		bare := *file
		bare.CheckedRows = prints
		if got := run(func() { _ = repo.saveMarkingTable(ctx, &bare, false, false) }); !strings.Contains(got[0], `"checked_count"=5`) || strings.Contains(got[0], "checked_rows") {
			t.Errorf("таблица без отпечатков %q:\n%s", prints, got[0])
		}
	}
	if !strings.Contains(check[0], `"checked_count"=5`) || !strings.Contains(check[0], `"checked_rows"='{"2":"ab"}'`) {
		t.Errorf("проверка без отпечатков:\n%s", check[0])
	}
	for _, part := range []string{`"checked_count"=0`, `"checked_rows"=NULL`, `"sent_count"=0`, `"processing_count"=0`, `"received_count"=0`, `"rules_applied_at"=NULL`, `"marks_opened_at"=NULL`} {
		if !strings.Contains(sheet[0], part) {
			t.Errorf("смена листа без %q:\n%s", part, sheet[0])
		}
	}
	// Ключи для сборки мусора — исходники и фото добавленных строк: без вторых она удалила бы фото, на которые ссылаются
	// строки (на данных — TestMarkingSourceKeysPhotos).
	if len(sources) != 2 || sources[0] != `SELECT "source_key" FROM "marking_files" WHERE source_key <> ''` ||
		!strings.Contains(sources[1], "FROM marking_files f") || !strings.Contains(sources[1], `jsonb_path_query(f.table_rows, '$[*].photo')`) ||
		strings.Contains(sources[1], "WHERE") {
		t.Errorf("ключи исходников и фото строк: %v", sources)
	}
	// Счётчики правок пишутся с таблицей, сбрасываются сменой листа и отправкой с таблицей; просьба о строках — сменой листа.
	for _, part := range []string{`"edit_asked_count"=0`, `"edit_open_count"=0`, `"rows_asked"=0`, `"rows_note"=''`} {
		if !strings.Contains(sheet[0], part) {
			t.Errorf("смена листа без %q:\n%s", part, sheet[0])
		}
	}
	edits := *file
	edits.EditAskedCount, edits.EditOpenCount = 6, 7
	if got := run(func() { _ = repo.saveMarkingTable(ctx, &edits, false, false) }); !strings.Contains(got[0], `"edit_asked_count"=6`) ||
		!strings.Contains(got[0], `"edit_open_count"=7`) || strings.Contains(got[0], "rows_asked") {
		t.Errorf("счётчики правок с таблицей:\n%s", got[0])
	}
	for _, part := range []string{"f.edit_asked_count AS edit_asked", "f.edit_open_count AS edit_open", "f.rows_asked"} {
		if !strings.Contains(list[0], part) {
			t.Errorf("в списке нет %q:\n%s", part, list[0])
		}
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
	// Отправка с таблицей (снято открытие для правки) — та же условная запись ставит таблицу, rejected_count — по ней и закрывает маркировки.
	withRows := run(func() { _ = repo.markMarkingSent(ctx, 7, at, JSON(`[{"sourceRow":2}]`)) })
	if len(withRows) != 1 || !strings.Contains(withRows[0], `"table_rows"='[{"sourceRow":2}]'`) || !strings.Contains(withRows[0], `"rejected_count"=(SELECT count(*)`) ||
		!strings.Contains(withRows[0], `"marks_opened_at"=NULL`) || strings.Contains(sent[0], "marks_opened_at") ||
		!strings.Contains(withRows[0], `"edit_open_count"=0`) || strings.Contains(sent[0], "edit_open_count") ||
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
	// Смена листа заказа с кодами — ErrMarkingReceived, ничего не записано; сняли статусы (кодов нет) — лист меняется,
	// счётчики — 0; файла нет — ErrNotFound.
	sheet := MarkingFile{ID: file.ID, Sheets: JSON(`["Sheet1","Второй"]`), Sheet: "Второй", TableRows: JSON("[]")}
	if err := repo.ReplaceMarkingSheet(ctx, &sheet); !errors.Is(err, ErrMarkingReceived) {
		t.Fatalf("смена листа с кодами: %v", err)
	}
	if kept, err := repo.MarkingFile(ctx, file.ID); err != nil || kept.Sheet != "Sheet1" || !kept.UpdatedAt.Equal(after.UpdatedAt) {
		t.Errorf("смена листа с кодами записала: лист %q, updated_at %v → %v, %v", kept.Sheet, after.UpdatedAt, kept.UpdatedAt, err)
	}
	if six, _ = repo.MarkingCodes(ctx, file.ID, 6); len(six) != 1 {
		t.Errorf("смена листа с кодами удалила коды: %v", six)
	}
	stale.ReceivedCount = 0
	if err := repo.SaveMarkingStages(ctx, &stale, after.UpdatedAt, []int{6, 7}, nil); err != nil {
		t.Fatalf("снятие статусов: %v", err)
	}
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

// readyMarksCase — заказ и открываются ли его маркировки клиенту по правилу markingMarksReady.
type readyMarksCase struct {
	name                           string
	role                           string // роль создателя; "" — создатель неизвестен
	rows, received, rejected, sent int
	client                         string // роль клиента заказа сейчас; "" — клиента нет
	returned, open                 bool
}

// readyMarksCases — одни и те же для правила (TestOpenReadyMarks) и миграции 000101: условие в них записано дважды.
var readyMarksCases = []readyMarksCase{
	{"клиент: все с маркировкой", RoleClient, 3, 3, 0, 3, RoleClient, false, true},
	{"клиент: маркировка и отказ", RoleClient, 3, 1, 2, 3, RoleClient, false, true},
	{"клиент: одна строка без решения", RoleClient, 3, 1, 1, 3, RoleClient, false, false},
	{"клиент: все отклонены", RoleClient, 3, 0, 3, 3, RoleClient, false, false},
	{"клиент: таблица пустая", RoleClient, 0, 0, 0, 0, RoleClient, false, false},
	{"клиент: не на модерации", RoleClient, 3, 3, 0, 0, RoleClient, false, false},
	{"клиент: возвращён", RoleClient, 3, 3, 0, 0, RoleClient, true, false},
	{"поставщик без клиента", RoleSupplier, 3, 2, 1, 3, "", false, true},
	{"поставщик: не на модерации, клиент указан", RoleSupplier, 3, 3, 0, 0, RoleClient, false, false},
	{"сотрудник без клиента", RoleImporter, 3, 3, 0, 3, "", false, false},
	{"сотрудник с клиентом, не отправлен", RoleImporter, 3, 2, 1, 0, RoleClient, false, true},
	{"сотрудник с клиентом, отправлен", RoleModerator, 3, 3, 0, 3, RoleClient, false, true},
	{"сотрудник: одна строка без решения", RoleImporter, 3, 2, 0, 0, RoleClient, false, false},
	{"сотрудник: все отклонены", RoleAdmin, 3, 0, 3, 0, RoleClient, false, false},
	{"сотрудник: возвращён", RoleImporter, 3, 3, 0, 0, RoleClient, true, false},
	{"создатель неизвестен, с клиентом", "", 3, 3, 0, 0, RoleClient, false, true},
	{"создатель неизвестен, без клиента", "", 3, 3, 0, 3, "", false, false},
	{"сотрудник: у клиента сменили роль", RoleImporter, 3, 3, 0, 3, RoleSupplier, false, false},
}

// readyMarksOld — updated_at заказов readyOrder.
var readyMarksOld = time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)

// readyOrder — закрытый клиенту заказ tc (создатель и клиент — новые сотрудники, у заказа клиента это один человек).
func (f *shipmentsFixture) readyOrder(tc readyMarksCase) MarkingFile {
	f.t.Helper()
	n := strconv.Itoa(len(f.users))
	file := MarkingFile{Name: "заказ.xlsx", Sheets: JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: JSON("[]"), Remarks: JSON("[]"), CheckAI: JSON("{}"),
		RowCount: tc.rows, ReceivedCount: tc.received, RejectedCount: tc.rejected, SentCount: tc.sent, UpdatedAt: readyMarksOld}
	if tc.role != "" {
		file.CreatedBy = new(f.user("ready-owner"+n, "", tc.role).ID)
	}
	switch {
	case tc.client != "" && tc.role == RoleClient:
		file.ClientID = file.CreatedBy
	case tc.client != "":
		file.ClientID = new(f.user("ready-client"+n, "", tc.client).ID)
	}
	if tc.returned {
		file.ReturnedAt = new(readyMarksOld)
	}
	if err := f.repo.CreateMarkingFile(f.ctx, &file); err != nil {
		f.t.Fatal(err)
	}
	return file
}

// read — заказ id из базы.
func (f *shipmentsFixture) read(id int64) MarkingFile {
	f.t.Helper()
	file, err := f.repo.MarkingFile(f.ctx, id)
	if err != nil {
		f.t.Fatal(err)
	}
	return file
}

// Правило открытия маркировок клиенту (на настоящей базе): по случаям; updated_at не меняется, остальные заказы не тронуты,
// уже открытый остаётся с прежним временем.
func TestOpenReadyMarks(t *testing.T) {
	f := newShipmentsFixture(t)
	other := f.readyOrder(readyMarksCases[0])
	for _, tc := range readyMarksCases {
		file := f.readyOrder(tc)
		if err := openReadyMarks(f.repo.db, file.ID); err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		after := f.read(file.ID)
		if (after.MarksOpenedAt != nil) != tc.open || !after.UpdatedAt.Equal(readyMarksOld) {
			t.Errorf("%s: marks_opened_at %v, updated_at %v", tc.name, after.MarksOpenedAt, after.UpdatedAt)
		}
		if err := openReadyMarks(f.repo.db, file.ID); err != nil {
			t.Fatalf("%s, повтор: %v", tc.name, err)
		}
		if again := f.read(file.ID); tc.open && !again.MarksOpenedAt.Equal(*after.MarksOpenedAt) {
			t.Errorf("%s, повтор: %v, было %v", tc.name, again.MarksOpenedAt, after.MarksOpenedAt)
		}
	}
	if f.read(other.ID).MarksOpenedAt != nil {
		t.Error("открыт другой заказ")
	}
}

// Миграция 000101 на заказах во всех состояниях: открылись только готовые, updated_at прежний, открытый раньше — с прежним
// временем; повторный запуск ничего не меняет.
func TestMarkingOpenReadyMigration(t *testing.T) {
	f := newShipmentsFixture(t)
	up, err := os.ReadFile("../../migrations/000101_marking_open_ready.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	var files []MarkingFile
	for _, tc := range readyMarksCases {
		files = append(files, f.readyOrder(tc))
	}
	opened := f.readyOrder(readyMarksCases[0])
	if err := f.repo.db.Model(&MarkingFile{}).Where("id = ?", opened.ID).UpdateColumn("marks_opened_at", readyMarksOld).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.repo.db.Exec(string(up)).Error; err != nil {
		t.Fatal(err)
	}
	for i, tc := range readyMarksCases {
		if after := f.read(files[i].ID); (after.MarksOpenedAt != nil) != tc.open || !after.UpdatedAt.Equal(readyMarksOld) {
			t.Errorf("%s: marks_opened_at %v, updated_at %v", tc.name, after.MarksOpenedAt, after.UpdatedAt)
		}
	}
	if after := f.read(opened.ID); after.MarksOpenedAt == nil || !after.MarksOpenedAt.Equal(readyMarksOld) {
		t.Errorf("открытый раньше: %v", after.MarksOpenedAt)
	}
	if again := f.repo.db.Exec(string(up)); again.Error != nil || again.RowsAffected != 0 {
		t.Errorf("повторный запуск: %v, изменено %d", again.Error, again.RowsAffected)
	}
}

// Записи заказа (на настоящей базе) сами открывают маркировки, когда пора, — статусы, таблица, отправка, клиент — и
// закрывают, только когда маркировок не осталось (строка без решения открытый доступ не закрывает); отметка видна в файле, состоянии и списке. Отклонённая запись ничего не открывает.
func TestReadyMarksWrites(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	pending := readyMarksCase{role: RoleClient, rows: 2, received: 1, sent: 2, client: RoleClient} // одна строка без решения
	code := func(file *MarkingFile, row int) []MarkingCode {
		return []MarkingCode{{FileID: file.ID, SourceRow: row, Code: "ready-" + strconv.FormatInt(file.ID, 10) + "-" + strconv.Itoa(row) + "-" + f.suffix}}
	}
	stale := readyMarksOld.Add(time.Second)
	for _, tc := range []struct {
		name  string
		order readyMarksCase
		open  bool // открыт до записи
		write func(file *MarkingFile) error
		err   error
		want  bool
	}{
		{"статусы: последняя маркировка", pending, false, func(file *MarkingFile) error {
			file.ReceivedCount = 2
			return repo.SaveMarkingStages(ctx, file, readyMarksOld, []int{6}, code(file, 6))
		}, nil, true},
		{"статусы: последний отказ", pending, false, func(file *MarkingFile) error {
			file.RejectedCount = 1
			return repo.SaveMarkingStages(ctx, file, readyMarksOld, []int{6}, nil)
		}, nil, true},
		{"статусы: получена → на обработке", readyMarksCases[1], true, func(file *MarkingFile) error {
			file.ProcessingCount, file.RejectedCount = 1, 1
			return repo.SaveMarkingStages(ctx, file, readyMarksOld, []int{6}, nil)
		}, nil, true},
		{"статусы: последняя маркировка снята", readyMarksCases[1], true, func(file *MarkingFile) error {
			file.ReceivedCount = 0
			return repo.SaveMarkingStages(ctx, file, readyMarksOld, []int{6}, nil)
		}, nil, false},
		{"статусы: получена → отклонена, остальные решены", readyMarksCases[0], true, func(file *MarkingFile) error {
			file.ReceivedCount, file.RejectedCount = 2, 1
			return repo.SaveMarkingStages(ctx, file, readyMarksOld, []int{6}, nil)
		}, nil, true},
		{"статусы: отклонена последняя маркировка", readyMarksCases[1], true, func(file *MarkingFile) error {
			file.ReceivedCount, file.RejectedCount = 0, 3
			return repo.SaveMarkingStages(ctx, file, readyMarksOld, []int{6}, nil)
		}, nil, false},
		{"статусы: заказ изменился", pending, false, func(file *MarkingFile) error {
			file.ReceivedCount = 2
			return repo.SaveMarkingStages(ctx, file, stale, []int{6}, code(file, 6))
		}, ErrMarkingChanged, false},
		{"таблица: удалили последнюю без решения", pending, false, func(file *MarkingFile) error {
			file.RowCount = 1
			return repo.SaveMarkingTable(ctx, file, false, false)
		}, nil, true},
		{"таблица: новая строка", readyMarksCases[0], true, func(file *MarkingFile) error {
			file.RowCount = 4
			return repo.SaveMarkingTable(ctx, file, false, false)
		}, nil, true},
		{"таблица: удалили все маркировки, остались отказы", readyMarksCases[1], true, func(file *MarkingFile) error {
			file.RowCount, file.ReceivedCount = 2, 0
			return repo.SaveMarkingTable(ctx, file, false, false)
		}, nil, false},
		{"таблица: клиент правит возвращённый", readyMarksCase{role: RoleClient, rows: 2, received: 1, client: RoleClient, returned: true}, false, func(file *MarkingFile) error {
			file.RowCount = 1
			return repo.SaveMarkingTable(ctx, file, false, true)
		}, nil, false},
		{"таблица: сотрудник правит возвращённый", readyMarksCase{role: RoleImporter, rows: 2, received: 1, client: RoleClient, returned: true}, false, func(file *MarkingFile) error {
			file.RowCount = 1
			return repo.SaveMarkingTable(ctx, file, false, false)
		}, nil, false},
		{"таблица: заказ изменился", pending, false, func(file *MarkingFile) error {
			file.RowCount, file.UpdatedAt = 1, stale
			return repo.SaveMarkingTable(ctx, file, false, false)
		}, ErrMarkingChanged, false},
		{"отправка: возвращённый заказ клиента", readyMarksCases[6], false, func(file *MarkingFile) error {
			return repo.MarkMarkingSent(ctx, file.ID, readyMarksOld, nil)
		}, nil, true},
		{"отправка: возвращённый заказ сотрудника", readyMarksCases[14], false, func(file *MarkingFile) error {
			return repo.MarkMarkingSent(ctx, file.ID, readyMarksOld, nil)
		}, nil, true},
		{"отправка: отклонение снято", readyMarksCase{role: RoleClient, rows: 2, received: 1, rejected: 1, client: RoleClient, returned: true}, false, func(file *MarkingFile) error {
			return repo.MarkMarkingSent(ctx, file.ID, readyMarksOld, JSON("[]"))
		}, nil, false},
		{"отправка: отклонение осталось", readyMarksCase{role: RoleClient, rows: 2, received: 1, rejected: 1, client: RoleClient, returned: true}, false, func(file *MarkingFile) error {
			return repo.MarkMarkingSent(ctx, file.ID, readyMarksOld, JSON(`[{"sourceRow":5,"stage":"received"},{"sourceRow":6,"stage":"rejected","stageNote":"брак"}]`))
		}, nil, true},
		{"отправка: заказ изменился", readyMarksCases[6], false, func(file *MarkingFile) error {
			return repo.MarkMarkingSent(ctx, file.ID, stale, nil)
		}, ErrMarkingChanged, false},
		{"клиент указан", readyMarksCases[9], false, func(file *MarkingFile) error {
			return repo.SetMarkingClient(ctx, file.ID, f.user("ready-set", "", RoleClient).ID)
		}, nil, true},
		{"клиент указан, строка без решения", readyMarksCase{role: RoleImporter, rows: 2, received: 1}, false, func(file *MarkingFile) error {
			return repo.SetMarkingClient(ctx, file.ID, f.user("ready-set2", "", RoleClient).ID)
		}, nil, false},
		{"возврат", readyMarksCases[0], true, func(file *MarkingFile) error { return repo.MarkMarkingReturned(ctx, file.ID) }, nil, false},
		{"возврат заказа сотрудника", readyMarksCases[11], true, func(file *MarkingFile) error { return repo.MarkMarkingReturned(ctx, file.ID) }, nil, false},
		{"смена листа: коды выданы", readyMarksCases[10], true, func(file *MarkingFile) error {
			return repo.ReplaceMarkingSheet(ctx, &MarkingFile{ID: file.ID, Sheets: JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: JSON("[]"), RowCount: 3})
		}, ErrMarkingReceived, true},
	} {
		file := f.readyOrder(tc.order)
		if tc.open {
			if err := openReadyMarks(repo.db, file.ID); err != nil || f.read(file.ID).MarksOpenedAt == nil {
				t.Fatalf("%s: не открыт до записи: %v", tc.name, err)
			}
		}
		if err := tc.write(&file); !errors.Is(err, tc.err) {
			t.Fatalf("%s: %v, ждали %v", tc.name, err, tc.err)
		}
		after := f.read(file.ID)
		if (after.MarksOpenedAt != nil) != tc.want {
			t.Errorf("%s: marks_opened_at %v", tc.name, after.MarksOpenedAt)
		}
		if tc.err != nil && !after.UpdatedAt.Equal(readyMarksOld) {
			t.Errorf("%s: заказ записан", tc.name)
		}
		if state, err := repo.MarkingFileCheckState(ctx, file.ID); err != nil || (state.MarksOpenedAt != nil) != tc.want {
			t.Errorf("%s: состояние %v, %v", tc.name, state.MarksOpenedAt, err)
		}
		items, err := repo.MarkingFilesByID(ctx, []int64{file.ID})
		if err != nil || len(items) != 1 || (items[0].MarksOpenedAt != nil) != tc.want {
			t.Errorf("%s: список %+v, %v", tc.name, items, err)
		}
	}

	// Запись статусов без изменений («Коды нанесены») время открытия не меняет.
	file := f.readyOrder(readyMarksCases[0])
	if err := openReadyMarks(repo.db, file.ID); err != nil {
		t.Fatal(err)
	}
	before := f.read(file.ID)
	if err := repo.SaveMarkingStages(ctx, &file, readyMarksOld, nil, nil); err != nil {
		t.Fatal(err)
	}
	if after := f.read(file.ID); after.MarksOpenedAt == nil || !after.MarksOpenedAt.Equal(*before.MarksOpenedAt) || !after.UpdatedAt.After(readyMarksOld) {
		t.Errorf("статусы без изменений: открыт %v → %v", before.MarksOpenedAt, after.MarksOpenedAt)
	}
}

// Код строки уже в передаче логистике: запись статусов, после которой решение было бы у каждой строки, откатывается
// (ErrMarkingCodesShipped) вместе с открытием.
func TestReadyMarksShippedRollback(t *testing.T) {
	f := newShipmentsFixture(t)
	client, cargo := f.user("client", "", RoleClient), f.user("cargo", "", RoleCargo)
	o := f.order(client.ID, true, map[int]int{5: 1, 6: 1})
	f.ship(client.ID, cargo.ID, item(o.ID, 5, 1))
	f.setOpened(o.ID, false)
	before := f.read(o.ID)
	file := before
	file.ReceivedCount, file.RejectedCount = 1, 1
	if err := f.repo.SaveMarkingStages(f.ctx, &file, before.UpdatedAt, []int{5}, nil); !errors.Is(err, ErrMarkingCodesShipped) {
		t.Fatalf("снять отправленную: %v", err)
	}
	if after := f.read(o.ID); after.MarksOpenedAt != nil || after.ReceivedCount != before.ReceivedCount || !after.UpdatedAt.Equal(before.UpdatedAt) {
		t.Errorf("записано: открыт %v, получено %d", after.MarksOpenedAt, after.ReceivedCount)
	}
}

// Отозвать с модерации — одним условным UPDATE (владелец, отправлен, никем не взят): sent_count = 0, marks_opened_at = NULL, updated_at
// и закрытие просьб владельца (closeMarkingRequests; что оно делает с таблицей — TestMarkingRequestsClosed),
// returned_at и assignee_id не трогает. Не изменено — второй запрос: есть ли файл этого владельца (в DryRun нет —
// ErrNotFound).
func TestWithdrawMarkingFileQuery(t *testing.T) {
	repo, recorder := dryRunRepository(t)
	repo.db = repo.db.Session(&gorm.Session{SkipDefaultTransaction: true})
	err := repo.WithdrawMarkingFile(context.Background(), 7, 3)
	got := recorder.sql
	if len(got) != 2 || !strings.HasPrefix(got[0], `UPDATE "marking_files" SET "edit_asked_count"=(SELECT count(*) FROM jsonb_array_elements(`) ||
		!strings.Contains(got[0], `,"marks_opened_at"=NULL,"rows_asked"=0,"rows_note"='',"sent_count"=0,"table_rows"=CASE WHEN edit_asked_count > 0 THEN`) ||
		!strings.Contains(got[0], `,"updated_at"=`) ||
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
		!strings.Contains(got[1], `SELECT "sheet","updated_at" FROM "marking_files" WHERE id = 7`) || !errors.Is(err, ErrNotFound) {
		t.Errorf("отметка правила: %v, %v", got, err)
	}
}

// Клиент заказа (на настоящей базе: TEST_DATABASE_URL): client_id пишется той же вставкой, файл и список отдают его имя
// (пустое — email); выбор клиента — только действующие клиенты по имени, затем id, у клиента без входа — NoLogin; удаление клиента обнуляет client_id,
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
	noLogin := user("Юна "+suffix, RoleClient)
	if err := tx.Exec(`UPDATE users SET email = 'order-client-' || id || '@clients.invalid' WHERE id = ?`, noLogin.ID).Error; err != nil {
		t.Fatal(err)
	}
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
		if slices.Contains([]int64{admin.ID, importer.ID, unnamed.ID, named.ID, twin.ID, blocked.ID, noLogin.ID}, client.ID) {
			ours = append(ours, client)
		}
	}
	// Имя без имени — email («order-client-client-…» латиницей — раньше кириллицы «Яна»), одинаковые имена — по id.
	want := []MarkingClient{{ID: unnamed.ID, Name: unnamed.Email}, {ID: noLogin.ID, Name: noLogin.Name, NoLogin: true}, {ID: named.ID, Name: named.Name}, {ID: twin.ID, Name: twin.Name}}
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
