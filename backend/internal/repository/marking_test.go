package repository

import (
	"context"
	"errors"
	"strings"
	"testing"

	"gorm.io/gorm"
)

// Список файлов — только свои, не читает jsonb таблицы: только счётчики, имя загрузившего — через LEFT JOIN users,
// новые сверху, 200.
// Записи меняют только свои колонки: сохранение без замечаний их не трогает, смена листа сбрасывает проверку и выгрузку.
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
	list := run(func() { _, _ = repo.MarkingFiles(ctx, 3) })
	if all := run(func() { _, _ = repo.MarkingFiles(ctx, AllUsers) }); len(all) != 1 || strings.Contains(all[0], "WHERE") {
		t.Errorf("администратору — файлы всех, без фильтра: %v", all)
	}
	one := run(func() { _, _ = repo.MarkingFile(ctx, 7) })
	file := &MarkingFile{ID: 7, TableRows: JSON("[]"), Remarks: JSON("[]"), CheckAI: JSON("{}"), Sheets: JSON(`["Лист1"]`), Sheet: "Лист1", RowCount: 2, ReadyCount: 1, AskCount: 3, RemarkCount: 4,
		CheckedCount: 5, CheckedRows: JSON(`{"2":"ab"}`)}
	created := run(func() {
		_ = repo.CreateMarkingFile(ctx, &MarkingFile{Name: "заказ.xlsx", Client: "ООО Ромашка"})
	})
	state := run(func() { _, _ = repo.MarkingFileCheckState(ctx, 7) })
	client := run(func() { _ = repo.SetMarkingFileClient(ctx, 7, "ООО Ромашка") })
	var tableErr error
	table := run(func() { tableErr = repo.SaveMarkingTable(ctx, file, false) })
	tableRemarks := run(func() { _ = repo.SaveMarkingTable(ctx, file, true) })
	sheet := run(func() { _ = repo.ReplaceMarkingSheet(ctx, file) })
	check := run(func() { _ = repo.SaveMarkingCheck(ctx, file) })
	exported := run(func() { _ = repo.MarkMarkingExported(ctx, 7) })
	deleted := run(func() { _ = repo.DeleteMarkingFile(ctx, 7) })
	empty := *file
	empty.RowCount = 0
	emptyTable := run(func() { _ = repo.SaveMarkingTable(ctx, &empty, false) })
	sources := run(func() { _, _ = repo.MarkingSourceKeys(ctx) })
	var ownerErr error
	owner := run(func() { _, ownerErr = repo.MarkingFileOwner(ctx, 7) })
	// В DryRun строк нет — как файла нет: ErrNotFound.
	if len(owner) != 1 || owner[0] != `SELECT "created_by" FROM "marking_files" WHERE id = 7` || !errors.Is(ownerErr, ErrNotFound) {
		t.Errorf("владелец файла: %v, %v", owner, ownerErr)
	}

	for name, got := range map[string][]string{"список": list, "файл": one, "смена листа": sheet, "выгрузка": exported, "удаление": deleted, "ключи": sources,
		"создание": created, "состояние проверки": state, "клиент": client} {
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
	for _, part := range []string{"LEFT JOIN users u ON u.id = f.created_by", "WHERE f.created_by = 3", "f.row_count AS rows", "f.checked_at IS NOT NULL AS checked",
		"f.source_key <> '' AS has_source", "ORDER BY f.created_at DESC, f.id DESC", "LIMIT 1000", "f.client",
		"f.checked_count AS checked_rows", "f.sent_count AS sent", "f.processing_count AS processing", "f.received_count AS received"} {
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
	for _, part := range []string{`"checked_at"=NULL`, `"exported_at"=NULL`, `"remark_count"=0`, `"sheet"='Лист1'`} {
		if !strings.Contains(sheet[0], part) {
			t.Errorf("смена листа без %q:\n%s", part, sheet[0])
		}
	}
	if !strings.Contains(check[0], `"checked_at"=`) || strings.Contains(check[0], `"checked_at"=NULL`) || strings.Contains(check[0], "table_rows") ||
		!strings.HasSuffix(check[0], `WHERE id = 7 AND sheet = 'Лист1'`) {
		t.Errorf("проверка:\n%s", check[0])
	}
	if !strings.Contains(exported[0], `"exported_at"=`) || strings.Contains(exported[0], `"exported_at"=NULL`) {
		t.Errorf("выгрузка:\n%s", exported[0])
	}
	if !strings.Contains(deleted[0], "DELETE FROM marking_files WHERE id = 7") {
		t.Errorf("удаление:\n%s", deleted[0])
	}
	// Новые колонки: клиент при создании (checked_rows — NULL по умолчанию), счётчик проверенных строк — с таблицей и
	// с итогом проверки, смена листа сбрасывает его, отпечатки и счётчики этапов.
	if !strings.Contains(created[0], `"client"`) || strings.Contains(created[0], "checked_rows") {
		t.Errorf("создание:\n%s", created[0])
	}
	if state[0] != `SELECT checked_at, checked_rows, remarks FROM "marking_files" WHERE id = 7 LIMIT 1` {
		t.Errorf("состояние проверки:\n%s", state[0])
	}
	if !strings.Contains(client[0], `"client"='ООО Ромашка'`) || !strings.HasSuffix(client[0], `WHERE id = 7`) {
		t.Errorf("клиент:\n%s", client[0])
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
