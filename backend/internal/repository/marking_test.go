package repository

import (
	"context"
	"errors"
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
	sheet := run(func() { _ = repo.ReplaceMarkingSheet(ctx, file) })
	check := run(func() { _ = repo.SaveMarkingCheck(ctx, file) })
	deleted := run(func() { _ = repo.DeleteMarkingFile(ctx, 7) })
	empty := *file
	empty.RowCount = 0
	emptyTable := run(func() { _ = repo.SaveMarkingTable(ctx, &empty, false, false) })
	sources := run(func() { _, _ = repo.MarkingSourceKeys(ctx) })
	var accessErr error
	access := run(func() { _, accessErr = repo.MarkingFileAccess(ctx, 7) })
	// В DryRun строк нет — как файла нет: ErrNotFound. Доступу нужны ещё роль владельца и за кем закреплён заказ.
	if len(access) != 1 || access[0] != `SELECT f.created_by, COALESCE(u.role, '') AS owner_role, f.sent_count, f.assignee_id FROM marking_files AS f `+
		`LEFT JOIN users u ON u.id = f.created_by WHERE f.id = 7` || !errors.Is(accessErr, ErrNotFound) {
		t.Errorf("владелец файла: %v, %v", access, accessErr)
	}
	// Импортеру — свои, закреплённые за ним, все отправленные и все заказы импортеров.
	listSent := run(func() { _, _ = repo.MarkingFiles(ctx, 3, true) })
	if len(listSent) != 1 || !strings.Contains(listSent[0], "WHERE f.created_by = 3 OR f.assignee_id = 3 OR f.sent_count > 0 OR u.role = 'importer'") ||
		strings.Contains(list[0], "sent_count > 0") || strings.Contains(list[0], "assignee_id = 3") {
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
	var sentErr error
	at := time.Date(2026, 12, 9, 10, 11, 12, 345678000, time.UTC)
	sent := run(func() { sentErr = repo.MarkMarkingSent(ctx, 7, at) })
	returned := run(func() { _ = repo.MarkMarkingReturned(ctx, 7) })
	if len(sent) != 1 || !strings.Contains(sent[0], `"sent_count"=row_count`) || !strings.Contains(sent[0], `"returned_at"=NULL`) ||
		!strings.Contains(sent[0], `WHERE id = 7 AND updated_at = '2026-12-09 10:11:12.345`) || !errors.Is(sentErr, ErrMarkingChanged) {
		t.Errorf("отправка: %v, %v", sent, sentErr)
	}
	if len(returned) != 1 || !strings.Contains(returned[0], `"sent_count"=0`) || !strings.Contains(returned[0], `"returned_at"=`) ||
		strings.Contains(returned[0], `"returned_at"=NULL`) || !strings.HasSuffix(returned[0], "WHERE id = 7") {
		t.Errorf("возврат: %v", returned)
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
	for _, part := range []string{"LEFT JOIN users u ON u.id = f.created_by", "WHERE f.created_by = 3", "f.row_count AS rows", "f.checked_at IS NOT NULL AS checked",
		"f.source_key <> '' AS has_source", "ORDER BY f.created_at DESC, f.id DESC", "LIMIT 1000",
		"f.checked_count AS checked_rows", "f.sent_count AS sent", "f.created_by,", "f.returned_at", "f.processing_count AS processing", "f.received_count AS received"} {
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
	// Новые колонки: при создании нет client (не используется, в базе DEFAULT '') и checked_rows (NULL по умолчанию),
	// счётчик проверенных строк — с таблицей и с итогом проверки, смена листа сбрасывает его, отпечатки и счётчики этапов.
	if strings.Contains(created[0], "client") || strings.Contains(created[0], "checked_rows") {
		t.Errorf("создание:\n%s", created[0])
	}
	if state[0] != `SELECT checked_at, checked_rows, remarks FROM "marking_files" WHERE id = 7 LIMIT 1` {
		t.Errorf("состояние проверки:\n%s", state[0])
	}
	if !strings.Contains(table[0], `"checked_count"=5`) || strings.Contains(table[0], "checked_rows") {
		t.Errorf("таблица без счётчика проверенных:\n%s", table[0])
	}
	if !strings.Contains(check[0], `"checked_count"=5`) || !strings.Contains(check[0], `"checked_rows"='{"2":"ab"}'`) {
		t.Errorf("проверка без отпечатков:\n%s", check[0])
	}
	for _, part := range []string{`"checked_count"=0`, `"checked_rows"=NULL`, `"sent_count"=0`, `"processing_count"=0`, `"received_count"=0`} {
		if !strings.Contains(sheet[0], part) {
			t.Errorf("смена листа без %q:\n%s", part, sheet[0])
		}
	}
	if sources[0] != `SELECT "source_key" FROM "marking_files" WHERE source_key <> ''` {
		t.Errorf("ключи исходников:\n%s", sources[0])
	}
}
