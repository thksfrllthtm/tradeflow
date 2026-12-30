package repository

import (
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"
)

// Просьба о новых строках пишет только себя, а с добавленными строками — и таблицу со счётчиками; маркировки не трогает, условие —
// updated_at в самом UPDATE.
func TestSaveMarkingRowsRequestQuery(t *testing.T) {
	repo, recorder := dryRunRepository(t)
	repo.db = repo.db.Session(&gorm.Session{SkipDefaultTransaction: true})
	at := time.Date(2026, 12, 9, 10, 11, 12, 345678000, time.UTC)
	file := &MarkingFile{ID: 7, RowsAsked: 3, RowsNote: "много", TableRows: JSON("[]"), RowCount: 5, EditOpenCount: 4, UpdatedAt: at}
	for _, withTable := range []bool{false, true} {
		from := len(recorder.sql)
		if err := repo.SaveMarkingRowsRequest(t.Context(), file, withTable); !errors.Is(err, ErrMarkingChanged) {
			t.Errorf("строк не изменено: %v", err)
		}
		got := recorder.sql[from:]
		if len(got) != 1 || !strings.Contains(got[0], `"rows_asked"=3`) || !strings.Contains(got[0], `"rows_note"='много'`) ||
			!strings.Contains(got[0], "WHERE id = 7 AND updated_at = '2026-12-09 10:11:12.345") || strings.Contains(got[0], "marks_opened_at") {
			t.Fatalf("с таблицей %v: %v", withTable, got)
		}
		for _, part := range []string{`"table_rows"`, `"row_count"=5`, `"edit_open_count"=4`, `"ask_count"`, `"ready_count"`, `"checked_count"`, `"edit_asked_count"`} {
			if strings.Contains(got[0], part) != withTable {
				t.Errorf("с таблицей %v: %q в запросе — %v", withTable, part, !withTable)
			}
		}
		// Отпечатки проверки — только с таблицей и только если они в заказе есть.
		for prints, want := range map[string]bool{"": false, "null": false, "{}": withTable, `{"2":"ab"}`: withTable} {
			checked := *file
			checked.CheckedRows = JSON(prints)
			from := len(recorder.sql)
			_ = repo.SaveMarkingRowsRequest(t.Context(), &checked, withTable)
			if got := recorder.sql[from]; strings.Contains(got, `"checked_rows"='`+prints+"'") != want || strings.Contains(got, "checked_rows") != want {
				t.Errorf("с таблицей %v, отпечатки %q:\n%s", withTable, prints, got)
			}
		}
	}
	// Любая отправка на модерацию снимает просьбу о строках и отказ.
	for _, rows := range []JSON{nil, JSON("[]")} {
		from := len(recorder.sql)
		_ = repo.markMarkingSent(t.Context(), 7, at, rows)
		if got := recorder.sql[from]; !strings.Contains(got, `"rows_asked"=0`) || !strings.Contains(got, `"rows_note"=''`) {
			t.Errorf("отправка, таблица %q:\n%s", rows, got)
		}
	}
}

// editsOrder — заказ с таблицей rows и исходником source (на настоящей базе).
func (f *shipmentsFixture) editsOrder(rows, source string) MarkingFile {
	f.t.Helper()
	file := MarkingFile{Name: "заказ.xlsx", Sheets: JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: JSON(rows), Remarks: JSON("[]"), CheckAI: JSON("{}"), SourceKey: source}
	if err := f.repo.CreateMarkingFile(f.ctx, &file); err != nil {
		f.t.Fatal(err)
	}
	return f.read(file.ID)
}

// Ключи для сборки мусора на настоящей базе: исходники и фото строк всех заказов, в том числе у заказа без исходника; строки без
// фото, пустая таблица и null запрос не ломают. Строку убрали или фото заменили — прежнего ключа нет.
func TestMarkingSourceKeysPhotos(t *testing.T) {
	f := newShipmentsFixture(t)
	key := func(name string) string { return "marking/" + name + "-" + f.suffix }
	own := func() []string {
		t.Helper()
		keys, err := f.repo.MarkingSourceKeys(f.ctx)
		if err != nil {
			t.Fatal(err)
		}
		maps.DeleteFunc(keys, func(k string, _ bool) bool { return !strings.HasSuffix(k, f.suffix) }) // в базе могут быть чужие заказы
		return slices.Sorted(maps.Keys(keys))
	}
	f.editsOrder("null", "")
	f.editsOrder("[]", key("a-source"))
	f.editsOrder(`[{"sourceRow":1,"photo":"`+key("b-photo")+`"}]`, "")
	file := f.editsOrder(`[{"sourceRow":1,"cells":{"photo":{"value":"не ключ"}}},{"sourceRow":2,"photo":"`+key("c-photo")+`"},{"sourceRow":3,"photo":"`+key("d-photo")+`"}]`, key("e-source"))
	if got, want := own(), []string{key("a-source"), key("b-photo"), key("c-photo"), key("d-photo"), key("e-source")}; !slices.Equal(got, want) {
		t.Fatalf("ключи %v, ждали %v", got, want)
	}
	file.TableRows, file.RowCount = JSON(`[{"sourceRow":2,"photo":"`+key("f-photo")+`"}]`), 1
	if err := f.repo.SaveMarkingTable(f.ctx, &file, false, false); err != nil {
		t.Fatal(err)
	}
	if got, want := own(), []string{key("a-source"), key("b-photo"), key("e-source"), key("f-photo")}; !slices.Equal(got, want) {
		t.Errorf("после замены: %v, ждали %v", got, want)
	}
}

// Счётчики правок и просьба о строках на настоящей базе: пишутся записью статусов, таблицей и просьбой (только поверх
// прочитанного), читаются в файле, списке и доступе; отправка с таблицей и смена листа их сбрасывают.
func TestMarkingEditCounts(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client := f.user("edit-client", "", RoleClient)
	file := f.editsOrder(`[{"sourceRow":5}]`, "")
	if err := repo.db.Model(&MarkingFile{}).Where("id = ?", file.ID).UpdateColumns(map[string]any{"created_by": client.ID, "row_count": 3, "sent_count": 3}).Error; err != nil {
		t.Fatal(err)
	}
	expect := func(name string, asked, open, rows int, note string) MarkingFile {
		t.Helper()
		got := f.read(file.ID)
		if got.EditAskedCount != asked || got.EditOpenCount != open || got.RowsAsked != rows || got.RowsNote != note {
			t.Errorf("%s: файл %d %d %d %q", name, got.EditAskedCount, got.EditOpenCount, got.RowsAsked, got.RowsNote)
		}
		items, err := repo.MarkingFilesByID(ctx, []int64{file.ID})
		if err != nil || len(items) != 1 || items[0].EditAsked != asked || items[0].EditOpen != open || items[0].RowsAsked != rows {
			t.Errorf("%s: список %+v, %v", name, items, err)
		}
		if access, err := repo.MarkingFileAccess(ctx, file.ID); err != nil || access.EditOpen != (open > 0) {
			t.Errorf("%s: доступ %+v, %v", name, access, err)
		}
		return got
	}
	current := expect("новый", 0, 0, 0, "")

	code := MarkingCode{FileID: file.ID, SourceRow: 5, Code: "edit-" + strconv.FormatInt(file.ID, 10) + "-" + f.suffix}
	current.ReceivedCount, current.EditAskedCount, current.EditOpenCount, current.ReadyCount, current.AskCount = 1, 2, 0, 3, 4
	if err := repo.SaveMarkingStages(ctx, &current, current.UpdatedAt, nil, []MarkingCode{code}); err != nil {
		t.Fatal(err)
	}
	if current = expect("просьбы", 2, 0, 0, ""); current.ReadyCount != 3 || current.AskCount != 4 {
		t.Errorf("запись статусов: готово %d, вопросов %d", current.ReadyCount, current.AskCount)
	}

	stale := current
	current.RowsAsked, current.RowsNote = 3, ""
	if err := repo.SaveMarkingRowsRequest(ctx, &current, false); err != nil {
		t.Fatal(err)
	}
	// Время просьбы — для «Склада» администратора («Зависло»).
	var askedAt *time.Time
	if err := repo.db.Raw("SELECT rows_asked_at FROM marking_files WHERE id = ?", file.ID).Scan(&askedAt).Error; err != nil || askedAt == nil || time.Since(*askedAt).Abs() > time.Minute {
		t.Errorf("время просьбы о строках: %v, %v", askedAt, err)
	}
	stale.RowsAsked, stale.RowsNote = 9, "устарело"
	if err := repo.SaveMarkingRowsRequest(ctx, &stale, true); !errors.Is(err, ErrMarkingChanged) {
		t.Errorf("устаревшее чтение: %v", err)
	}
	current = expect("просьба о строках", 2, 0, 3, "")
	current.RowsAsked, current.RowCount, current.EditAskedCount, current.EditOpenCount, current.TableRows = 0, 6, 1, 3, JSON(`[{"sourceRow":5},{"sourceRow":8}]`)
	if err := repo.SaveMarkingRowsRequest(ctx, &current, true); err != nil {
		t.Fatal(err)
	}
	if current = expect("строки добавлены", 1, 3, 0, ""); current.RowCount != 6 || string(current.TableRows) != `[{"sourceRow": 5}, {"sourceRow": 8}]` {
		t.Errorf("таблица: строк %d, %s", current.RowCount, current.TableRows)
	}

	current.EditAskedCount, current.EditOpenCount = 1, 2
	if err := repo.SaveMarkingTable(ctx, &current, false, false); err != nil {
		t.Fatal(err)
	}
	current = expect("таблица", 1, 2, 0, "")
	if err := repo.MarkMarkingSent(ctx, file.ID, current.UpdatedAt, nil); err != nil {
		t.Fatal(err)
	}
	current = expect("отправка без таблицы", 1, 2, 0, "")
	if err := repo.MarkMarkingSent(ctx, file.ID, current.UpdatedAt, JSON(`[{"sourceRow":5}]`)); err != nil {
		t.Fatal(err)
	}
	current = expect("отправка с таблицей", 1, 0, 0, "")
	current.RowsNote, current.EditOpenCount = "отказ", 1
	if err := repo.SaveMarkingRowsRequest(ctx, &current, true); err != nil {
		t.Fatal(err)
	}
	current = expect("отказ", 1, 1, 0, "отказ")
	current.ReceivedCount = 0
	if err := repo.SaveMarkingStages(ctx, &current, current.UpdatedAt, []int{5}, nil); err != nil {
		t.Fatal(err)
	}
	if err := repo.ReplaceMarkingSheet(ctx, &MarkingFile{ID: file.ID, Sheets: JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: JSON("[]")}); err != nil {
		t.Fatal(err)
	}
	expect("смена листа", 0, 0, 0, "")
}

// Отпечатки проверки на настоящей базе: записи таблицы, статусов и новых строк пишут их вместе с числом проверенных — только
// поверх прочитанного; заказ без проверки остаётся с NULL (не jsonb null). Отправка снимает просьбу о строках и отпечатки не трогает.
func TestMarkingCheckedRowsWrites(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client := f.user("prints-client", "", RoleClient)
	file := f.editsOrder(`[{"sourceRow":5}]`, "")
	if err := repo.db.Model(&MarkingFile{}).Where("id = ?", file.ID).UpdateColumns(map[string]any{"created_by": client.ID, "row_count": 1, "sent_count": 1}).Error; err != nil {
		t.Fatal(err)
	}
	writes := []struct {
		name string
		save func(file *MarkingFile) error
	}{
		{"таблица", func(file *MarkingFile) error { return repo.SaveMarkingTable(ctx, file, false, false) }},
		{"статусы", func(file *MarkingFile) error { return repo.SaveMarkingStages(ctx, file, file.UpdatedAt, nil, nil) }},
		{"новые строки", func(file *MarkingFile) error { return repo.SaveMarkingRowsRequest(ctx, file, true) }},
	}
	stored := func() (prints *string, count int) {
		t.Helper()
		if err := repo.db.Raw("SELECT checked_rows::text, checked_count FROM marking_files WHERE id = ?", file.ID).Row().Scan(&prints, &count); err != nil {
			t.Fatal(err)
		}
		return prints, count
	}
	for _, write := range writes {
		current := f.read(file.ID)
		if err := write.save(&current); err != nil {
			t.Fatalf("%s: %v", write.name, err)
		}
		if prints, _ := stored(); prints != nil {
			t.Errorf("%s: проверки не было, а checked_rows = %s", write.name, *prints)
		}
	}
	for i, write := range writes {
		stale := f.read(file.ID)
		current := stale
		want := `{"s5": "` + strconv.Itoa(i) + `"}`
		current.CheckedRows, current.CheckedCount = JSON(want), i+1
		if err := write.save(&current); err != nil {
			t.Fatalf("%s: %v", write.name, err)
		}
		if prints, count := stored(); prints == nil || *prints != want || count != i+1 {
			t.Errorf("%s: отпечатки %v, проверено %d", write.name, prints, count)
		}
		stale.CheckedRows, stale.CheckedCount = JSON(`{"s5":"устарело"}`), 99
		if err := write.save(&stale); !errors.Is(err, ErrMarkingChanged) {
			t.Errorf("%s, устаревшее чтение: %v", write.name, err)
		}
		if prints, count := stored(); prints == nil || *prints != want || count != i+1 {
			t.Errorf("%s, устаревшее чтение записано: %v, %d", write.name, prints, count)
		}
	}
	// Отпечатки последней строки убраны: в базе пустой набор, а не NULL.
	current := f.read(file.ID)
	current.CheckedRows, current.CheckedCount = JSON("{}"), 0
	if err := repo.SaveMarkingStages(ctx, &current, current.UpdatedAt, nil, nil); err != nil {
		t.Fatal(err)
	}
	if prints, count := stored(); prints == nil || *prints != "{}" || count != 0 {
		t.Errorf("пустой набор: %v, %d", prints, count)
	}
	for _, rows := range []JSON{nil, JSON(`[{"sourceRow":5}]`)} {
		current := f.read(file.ID)
		current.RowsAsked, current.RowsNote = 3, "отказ"
		if err := repo.SaveMarkingRowsRequest(ctx, &current, false); err != nil {
			t.Fatal(err)
		}
		if err := repo.MarkMarkingSent(ctx, file.ID, f.read(file.ID).UpdatedAt, rows); err != nil {
			t.Fatal(err)
		}
		if got := f.read(file.ID); got.RowsAsked != 0 || got.RowsNote != "" || string(got.CheckedRows) != "{}" {
			t.Errorf("после отправки (таблица %q): просят %d %q, отпечатки %s", rows, got.RowsAsked, got.RowsNote, got.CheckedRows)
		}
	}
}

// Заказ уходит с модерации — возвратом на доработку или отзывом владельца, — и просьбы владельца без ответа, которые он теперь
// исполняет сам, закрываются той же записью: просьба о строках и ответ на неё сняты, просьба изменить строку без кодов снята.
// Просьба изменить строку с кодами остаётся (со временем просьбы); прежний отказ и остальные строки не тронуты, порядок прежний.
func TestMarkingRequestsClosed(t *testing.T) {
	f := newShipmentsFixture(t)
	repo, ctx := f.repo, f.ctx
	client := f.user("client", "Клиент", RoleClient).ID
	type row struct {
		SourceRow             int
		Stage, Edit, EditNote string
		EditAt                *time.Time
		Marks                 int
	}
	order := func(set string) int64 {
		t.Helper()
		id := f.order(client, false, nil).ID
		f.exec("UPDATE marking_files SET rows_asked = 3, rows_note = 'прежний ответ', assignee_id = NULL, "+set+" WHERE id = ?", id)
		if access, err := repo.MarkingFileAccess(ctx, id); err != nil || access.RowsAsked != 3 {
			t.Fatalf("до: %+v, %v", access, err)
		}
		return id
	}
	asked := time.Date(2031, 3, 2, 0, 0, 0, 0, time.UTC)
	closed := func(name string, id int64, kept int, want []row) {
		t.Helper()
		file, err := repo.MarkingFile(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		var rows []row
		if err := json.Unmarshal(file.TableRows, &rows); err != nil {
			t.Fatal(err)
		}
		for i := range rows { // время просьбы осталось тем же: по нему её возраст считает «Склад»
			if rows[i].EditAt != nil && rows[i].EditAt.Equal(asked) {
				rows[i].EditAt, rows[i].EditNote = nil, "с 02.03"
			}
		}
		access, err := repo.MarkingFileAccess(ctx, id)
		if err != nil || access.RowsAsked != 0 || access.EditAsked != kept || access.Sent || file.RowsAsked != 0 || file.RowsNote != "" || file.EditAskedCount != kept || !slices.Equal(rows, want) {
			t.Errorf("%s: просят строк %d, ответ %q, просьб о правке %d, строки %+v, доступ %+v, %v", name, file.RowsAsked, file.RowsNote, file.EditAskedCount, rows, access, err)
		}
	}

	returned := order(`row_count = 4, sent_count = 4, received_count = 2, rejected_count = 1, edit_asked_count = 2, table_rows = '[
		{"sourceRow":5,"stage":"received","marks":2,"edit":"asked","editAt":"2031-03-02T00:00:00Z","cells":{"a":{"value":"1"}}},
		{"sourceRow":6,"stage":"rejected","stageNote":"нет фото","edit":"asked","editAt":"2031-03-02T00:00:00Z"},
		{"sourceRow":7,"stage":"received","marks":1,"edit":"refused","editNote":"поздно"},{"sourceRow":8}]'`)
	if err := repo.MarkMarkingReturned(ctx, returned); err != nil {
		t.Fatal(err)
	}
	closed("возврат", returned, 1, []row{
		{SourceRow: 5, Stage: "received", Edit: "asked", EditNote: "с 02.03", Marks: 2},
		{SourceRow: 6, Stage: "rejected"}, {SourceRow: 7, Stage: "received", Edit: "refused", EditNote: "поздно", Marks: 1}, {SourceRow: 8}})
	var cell string
	if err := repo.db.Raw("SELECT table_rows->0->'cells'->'a'->>'value' FROM marking_files WHERE id = ?", returned).Scan(&cell).Error; err != nil || cell != "1" {
		t.Errorf("ячейки строки с просьбой: %q, %v", cell, err)
	}

	recalled := order(`row_count = 2, sent_count = 2, received_count = 0, rejected_count = 1, edit_asked_count = 1, table_rows = '[
		{"sourceRow":5,"stage":"rejected","edit":"asked","editAt":"2031-03-02T00:00:00Z"},{"sourceRow":6}]'`)
	if err := repo.WithdrawMarkingFile(ctx, recalled, client); err != nil {
		t.Fatal(err)
	}
	closed("отзыв", recalled, 0, []row{{SourceRow: 5, Stage: "rejected"}, {SourceRow: 6}})

	// Просьб не было — таблица как была.
	plain := f.order(client, false, nil).ID
	f.exec(`UPDATE marking_files SET row_count = 1, sent_count = 1, table_rows = '[{"sourceRow":5,"edit":"open"}]' WHERE id = ?`, plain)
	if err := repo.MarkMarkingReturned(ctx, plain); err != nil {
		t.Fatal(err)
	}
	closed("без просьб", plain, 0, []row{{SourceRow: 5, Edit: "open"}})
}
