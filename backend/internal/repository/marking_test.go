package repository

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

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
	file := &MarkingFile{ID: 7, TableRows: JSON("[]"), Remarks: JSON("[]"), CheckAI: JSON("{}"), Sheets: JSON(`["Лист1"]`), Sheet: "Лист1", RowCount: 2, ReadyCount: 1, AskCount: 3, RemarkCount: 4}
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

	for name, got := range map[string][]string{"список": list, "файл": one, "смена листа": sheet, "выгрузка": exported, "удаление": deleted, "ключи": sources} {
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
		"f.source_key <> '' AS has_source", "ORDER BY f.created_at DESC, f.id DESC", "LIMIT 200"} {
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
	if sources[0] != `SELECT "source_key" FROM "marking_files" WHERE source_key <> ''` {
		t.Errorf("ключи исходников:\n%s", sources[0])
	}
}

// Список решений: автор — имя, иначе email, удалён — NULL (LEFT JOIN users); недавно изменённые сверху.
func TestListMarkingDecisionsQuery(t *testing.T) {
	repo, recorder := dryRunRepository(t)
	_, _ = repo.ListMarkingDecisions(context.Background())
	if len(recorder.sql) != 1 {
		t.Fatalf("запросы %v", recorder.sql)
	}
	for _, part := range []string{"LEFT JOIN users u ON u.id = d.created_by", "COALESCE(NULLIF(u.name, ''), u.email) AS created_by",
		"ORDER BY d.updated_at DESC"} {
		if !strings.Contains(recorder.sql[0], part) {
			t.Errorf("в запросе нет %q:\n%s", part, recorder.sql[0])
		}
	}
}

// Правка решения (на настоящей базе: TEST_DATABASE_URL, иначе тест пропускается): тот же ключ — меняются текст и
// значение; другой ключ — старая строка заменена новой с прежним автором и датой создания; нет решения — ErrNotFound;
// ключ занят — ErrMarkingDecisionExists и ничего не изменено.
func TestUpdateMarkingDecision(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL не задан")
	}
	repo, err := Open(url)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	var userID int64
	repo.db.Raw("SELECT id FROM users ORDER BY id LIMIT 1").Scan(&userID)
	if userID == 0 {
		t.Skip("в базе нет сотрудников")
	}
	const field = "test_marking_field"
	defer repo.db.Exec("DELETE FROM marking_decisions WHERE field = ?", field)
	for _, key := range []string{"a", "b"} {
		if err := repo.SaveMarkingDecision(ctx, field, key, strings.ToUpper(key), "v", userID); err != nil {
			t.Fatal(err)
		}
	}
	find := func(key string) (row struct {
		Source, Value string
		CreatedBy     *int64
		CreatedAt     time.Time
	}, ok bool) {
		ok = repo.db.Raw("SELECT source, value, created_by, created_at FROM marking_decisions WHERE field = ? AND source_key = ?", field, key).Scan(&row).RowsAffected == 1
		return row, ok
	}
	before, _ := find("a")

	if err := repo.UpdateMarkingDecision(ctx, field, "a", "a", " A ", "w"); err != nil {
		t.Fatal(err)
	}
	if row, ok := find("a"); !ok || row.Source != " A " || row.Value != "w" {
		t.Errorf("тот же ключ: %+v %v", row, ok)
	}
	if err := repo.UpdateMarkingDecision(ctx, field, "a", "b", "B", "x"); !errors.Is(err, ErrMarkingDecisionExists) {
		t.Errorf("ключ занят: %v", err)
	}
	if row, ok := find("a"); !ok || row.Value != "w" {
		t.Errorf("после конфликта старая строка: %+v %v", row, ok)
	}
	if err := repo.UpdateMarkingDecision(ctx, field, "nope", "c", "C", "x"); !errors.Is(err, ErrNotFound) {
		t.Errorf("нет решения: %v", err)
	}
	if err := repo.UpdateMarkingDecision(ctx, field, "nope", "nope", "C", "x"); !errors.Is(err, ErrNotFound) {
		t.Errorf("нет решения, тот же ключ: %v", err)
	}
	if err := repo.UpdateMarkingDecision(ctx, field, "a", "c", "C", "x"); err != nil {
		t.Fatal(err)
	}
	if _, ok := find("a"); ok {
		t.Error("старая строка осталась")
	}
	if row, ok := find("c"); !ok || row.Source != "C" || row.Value != "x" || row.CreatedBy == nil || *row.CreatedBy != userID ||
		!row.CreatedAt.Equal(before.CreatedAt) {
		t.Errorf("новая строка: %+v %v, было %+v", row, ok, before)
	}

	items, err := repo.ListMarkingDecisions(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var mine []MarkingDecision
	for _, item := range items {
		if item.Field == field {
			mine = append(mine, item)
		}
	}
	if len(mine) != 2 || mine[0].Source != "C" || mine[0].CreatedBy == nil || *mine[0].CreatedBy == "" {
		t.Errorf("список: %+v", mine)
	}
}
