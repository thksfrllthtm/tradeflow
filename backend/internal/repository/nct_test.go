package repository

import (
	"context"
	"encoding/json"
	"maps"
	"os"
	"strings"
	"testing"
)

// Удаление партии: сотруднику — только пока из неё ничего не отправлено в НКТ; администратору (sent) — любую.
// Название инвойса ищется без учёта регистра.
func TestNCTBatchDeleteAndInvoiceNumberQueries(t *testing.T) {
	repo, recorder := dryRunRepository(t)
	_, _ = repo.DeleteNCTBatch(context.Background(), 7, false)
	_, _ = repo.DeleteNCTBatch(context.Background(), 7, true)
	_, _ = repo.NCTInvoiceNumberTaken(context.Background(), "357-72")
	if len(recorder.sql) != 3 {
		t.Fatalf("запросов %d: %v", len(recorder.sql), recorder.sql)
	}
	unsent, any, taken := recorder.sql[0], recorder.sql[1], recorder.sql[2]
	if !strings.Contains(unsent, "DELETE FROM nct_batches WHERE id = 7") || !strings.Contains(unsent, "NOT EXISTS") || !strings.Contains(unsent, "batch_id = 7") {
		t.Errorf("неотправленная: %s", unsent)
	}
	if !strings.Contains(any, "DELETE FROM nct_batches WHERE id = 7") || strings.Contains(any, "NOT EXISTS") {
		t.Errorf("любая: %s", any)
	}
	if !strings.Contains(taken, "lower(COALESCE(NULLIF(invoice_number, ''), name)) = lower('357-72')") {
		t.Errorf("название: %s", taken)
	}
}

// «Изменить для всех» на настоящей базе (TEST_DATABASE_URL, иначе тест пропускается; всё — в откатываемой
// транзакции): одним UPDATE меняются строки партии, которые можно править и где значение другое, остальные поля и
// подтверждение ОКТРУ — как были, ошибка стёрта; выбранная строка чужой партии и строка на модерации — без изменений.
func TestSetNCTRowsFields(t *testing.T) {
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
	row := func(sourceRow int, status, country string) NCTRow {
		return NCTRow{SourceRow: sourceRow, Source: JSON("{}"), Fields: JSON(`{"oktru":"1","country":"` + country + `","measure_unit":"Штука","quantity":"796"}`),
			OKTRUCandidates: JSON("[]"), StatusDetail: JSON("{}"), Duplicates: JSON("[]"), Status: status, OKTRUConfirmed: true, Error: "старая"}
	}
	mine := []NCTRow{row(2, "draft", "Вьетнам"), row(3, "cancelled", "КИТАЙ"), row(4, "onModeration", "Вьетнам")}
	other := []NCTRow{row(2, "draft", "Вьетнам")}
	if err := repo.CreateNCTBatch(ctx, &NCTBatch{Name: "a"}, mine); err != nil {
		t.Fatal(err)
	}
	if err := repo.CreateNCTBatch(ctx, &NCTBatch{Name: "b"}, other); err != nil {
		t.Fatal(err)
	}
	batchID := mine[0].BatchID
	if n, err := repo.SetNCTRowsFields(ctx, batchID, []int64{mine[0].ID, other[0].ID}, JSON(`{"country":"КИТАЙ"}`)); err != nil || n != 1 {
		t.Fatalf("выбранные: %d, %v", n, err)
	}
	if n, err := repo.SetNCTRowsFields(ctx, batchID, nil, JSON(`{"country":"КИТАЙ"}`)); err != nil || n != 0 {
		t.Fatalf("уже везде: %d, %v", n, err)
	}
	if n, err := repo.SetNCTRowsFields(ctx, batchID, nil, JSON(`{"measure_unit":"Пара (2 шт.)","quantity":"715"}`)); err != nil || n != 2 {
		t.Fatalf("единица: %d, %v", n, err)
	}
	want := map[int64]map[string]string{
		mine[0].ID:  {"oktru": "1", "country": "КИТАЙ", "measure_unit": "Пара (2 шт.)", "quantity": "715"},
		mine[1].ID:  {"oktru": "1", "country": "КИТАЙ", "measure_unit": "Пара (2 шт.)", "quantity": "715"},
		mine[2].ID:  {"oktru": "1", "country": "Вьетнам", "measure_unit": "Штука", "quantity": "796"},
		other[0].ID: {"oktru": "1", "country": "Вьетнам", "measure_unit": "Штука", "quantity": "796"},
	}
	for id, fields := range want {
		read, err := repo.NCTRow(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		var got map[string]string
		_ = json.Unmarshal(read.Fields, &got)
		changed := id == mine[0].ID || id == mine[1].ID
		if !maps.Equal(got, fields) || !read.OKTRUConfirmed || (read.Error == "") != changed {
			t.Errorf("строка %d: %v, подтверждён %v, ошибка %q", id, got, read.OKTRUConfirmed, read.Error)
		}
	}
}
