package repository

import (
	"context"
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
