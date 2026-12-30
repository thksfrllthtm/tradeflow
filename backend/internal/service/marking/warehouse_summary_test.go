package marking

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// summaryRepository — запросы сводки из памяти; from, to, byImporter — с чем спросили итоги.
type summaryRepository struct {
	WarehouseRepository
	places     []repository.MarkingPlace
	open, sent []repository.MarkingWarehouseOrder
	totals     []repository.MarkingTotal
	people     []repository.MarkingPerson
	stuck      []repository.MarkingStuck

	from, to   time.Time
	byImporter bool
}

func (r *summaryRepository) MarkingPlaces(context.Context) ([]repository.MarkingPlace, error) {
	return r.places, nil
}
func (r *summaryRepository) MarkingOpenOrders(context.Context) ([]repository.MarkingWarehouseOrder, error) {
	return r.open, nil
}
func (r *summaryRepository) MarkingSentOrders(context.Context, time.Time, time.Time) ([]repository.MarkingWarehouseOrder, error) {
	return r.sent, nil
}
func (r *summaryRepository) MarkingTotals(_ context.Context, byImporter bool, from, to time.Time) ([]repository.MarkingTotal, error) {
	r.byImporter, r.from, r.to = byImporter, from, to
	return slices.Clone(r.totals), nil
}
func (r *summaryRepository) MarkingPeople(context.Context, []int64) ([]repository.MarkingPerson, error) {
	return r.people, nil
}
func (r *summaryRepository) MarkingStuck(context.Context) ([]repository.MarkingStuck, error) {
	return slices.Clone(r.stuck), nil
}

var warehouseNow = time.Date(2026, 12, 30, 12, 0, 0, 0, time.UTC)

// ago — время d назад от warehouseNow.
func ago(d time.Duration) time.Time { return warehouseNow.Add(-d) }

const day = 24 * time.Hour

func pairsRow(row Row, pairs string) Row {
	row.Cells = map[string]Cell{"totalPairs": {Value: pairs}}
	return row
}

func warehouseOrder(t *testing.T, id int64, client, importer *int64, sentAt time.Time, rows ...Row) repository.MarkingWarehouseOrder {
	t.Helper()
	table, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	order := repository.MarkingWarehouseOrder{ID: id, Name: "заказ.xlsx", ClientID: client, ClientName: "Клиент", ImporterID: importer, Sent: true, SentAt: &sentAt, TableRows: table}
	if importer != nil {
		order.ImporterName = "Импортёр"
	}
	return order
}

// Плашки — всегда шесть по порядку; «на модерации» — строки без решения, не открытые владельцу, только отправленных заказов.
// Итоги: заказанное добавляется к кодам того же клиента (импортёра), сортировка — по выданным, затем по имени.
func TestWarehouseSummary(t *testing.T) {
	importer := new(int64(7))
	mixed := warehouseOrder(t, 1, new(int64(3)), importer, warehouseNow, pairsRow(Row{SourceRow: 1}, "1 200"), pairsRow(Row{SourceRow: 2, Stage: StageProcessing}, "30.0"),
		pairsRow(Row{SourceRow: 3, Stage: StageReceived}, "400"), pairsRow(Row{SourceRow: 4, Stage: StageRejected}, "5"), pairsRow(Row{SourceRow: 5, Edit: EditOpen}, "6"), pairsRow(Row{SourceRow: 6}, "много"))
	free := warehouseOrder(t, 2, nil, nil, warehouseNow, pairsRow(Row{SourceRow: 1}, "10"))
	returned := warehouseOrder(t, 3, nil, importer, warehouseNow, pairsRow(Row{SourceRow: 1, Edit: EditAsked}, "100"))
	returned.Sent = false
	repo := &summaryRepository{open: []repository.MarkingWarehouseOrder{mixed, free, returned}, sent: []repository.MarkingWarehouseOrder{mixed, free},
		places: []repository.MarkingPlace{{Place: "transit", Codes: 9, Rows: 3, Bills: 2}, {Place: "clients", Codes: 5, Rows: 2, Applied: 4}},
		totals: []repository.MarkingTotal{{ID: 4, Written: 1}, {ID: 5, Issued: 8}, {ID: 3, Issued: 8, Applied: 2}},
		people: []repository.MarkingPerson{{ID: 3, Name: "Анна", Role: "client"}, {ID: 5, Name: "Борис", Role: "client"}, {ID: 4, Name: "Вера", Role: "supplier"}, {ID: 7, Name: "Импортёр", Role: "importer"}}}
	summary, err := NewWarehouse(repo).Summary(t.Context(), "", false, warehouseNow)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := json.Marshal(summary.Places)
	if want := `[{"place":"moderation","codes":1240,"rows":4,"orders":2},{"place":"clients","codes":5,"rows":2,"applied":4},{"place":"cargo","codes":0,"rows":0,"bills":0},` +
		`{"place":"importers","codes":0,"rows":0,"waiting":0},{"place":"transit","codes":9,"rows":3,"bills":2},{"place":"client","codes":0,"rows":0}]`; string(got) != want {
		t.Errorf("плашки:\n%s, ждали\n%s", got, want)
	}
	if want := []repository.MarkingTotal{
		{ID: 3, Name: "Анна", Role: "client", Orders: 1, OrderRows: 6, Ordered: 1641, Issued: 8, Applied: 2}, {ID: 5, Name: "Борис", Role: "client", Issued: 8},
		{Orders: 1, OrderRows: 1, Ordered: 10}, {ID: 4, Name: "Вера", Role: "supplier", Written: 1},
	}; !slices.Equal(summary.Rows, want) {
		t.Errorf("итоги:\n%+v, ждали\n%+v", summary.Rows, want)
	}
	if summary.Month != "2026-12" || repo.byImporter || !repo.from.Equal(time.Date(2026, 11, 30, 19, 0, 0, 0, time.UTC)) || !repo.to.Equal(time.Date(2026, 12, 31, 19, 0, 0, 0, time.UTC)) {
		t.Errorf("месяц %s, %v — %v, импортёры %v", summary.Month, repo.from, repo.to, repo.byImporter)
	}

	repo.totals = nil
	summary, err = NewWarehouse(repo).Summary(t.Context(), "2026-10", true, warehouseNow)
	if err != nil || summary.Month != "2026-10" || !repo.byImporter || len(summary.Rows) != 2 || summary.Rows[1].ID != 7 || summary.Rows[1].Ordered != 1641 {
		t.Errorf("по импортёрам: %+v, %v", summary, err)
	}
	var invalid *service.ValidationError
	if _, err := NewWarehouse(repo).Summary(t.Context(), "2026-13", false, warehouseNow); !errors.As(err, &invalid) || invalid.Field != "month" {
		t.Errorf("не месяц: %v", err)
	}
}

// Срок: решение сотрудника — дольше 2 суток, шаг с товаром — дольше 14, отключённый — сразу; ровно срок — ещё не зависло.
func TestWarehouseStuck(t *testing.T) {
	importer := new(int64(7))
	asked := Row{SourceRow: 9, Stage: StageReceived, Marks: 12, Edit: EditAsked, EditAt: new(ago(3 * day))}
	fresh := Row{SourceRow: 10, Stage: StageReceived, Marks: 1, Edit: EditAsked, EditAt: new(ago(2 * day))}
	unknown := Row{SourceRow: 11, Stage: StageReceived, Edit: EditAsked}
	repo := &summaryRepository{
		open: []repository.MarkingWarehouseOrder{
			warehouseOrder(t, 1, nil, importer, ago(5*day+time.Hour), pairsRow(Row{SourceRow: 8}, "20"), asked, fresh, unknown),
			warehouseOrder(t, 2, nil, nil, ago(4*day), pairsRow(Row{SourceRow: 1, Stage: StageProcessing}, "30"), pairsRow(Row{SourceRow: 2, Edit: EditOpen}, "40")),
			warehouseOrder(t, 3, nil, importer, ago(2*day), pairsRow(Row{SourceRow: 1}, "1")),
			warehouseOrder(t, 4, nil, importer, ago(9*day), pairsRow(Row{SourceRow: 1, Edit: EditOpen}, "1")),
			// Просьба пережила возврат на доработку, заказ отправили снова вчера: срок — с отправки, не завис.
			warehouseOrder(t, 10, nil, importer, ago(day), Row{SourceRow: 1, Stage: StageReceived, Marks: 5, Edit: EditAsked, EditAt: new(ago(9 * day))}),
		},
		stuck: []repository.MarkingStuck{
			{Kind: "unapplied", FileID: 5, Since: ago(18 * day)}, {Kind: "unapplied", FileID: 6, Since: ago(14 * day)},
			{Kind: "bill", BillKind: "cargo", BillID: 7, Since: ago(14*day + time.Second)}, {Kind: "bill", BillKind: "client", BillID: 8, Since: ago(13 * day)},
			{Kind: "disabled", BillKind: "importer", BillID: 9, Since: ago(time.Hour), TurnNote: "Импортёр отключён"},
		}}
	// Просьба добавить строки: давняя — зависла, вчерашняя и без времени (до миграции 000112) — нет.
	repo.open[3].RowsAsked, repo.open[3].RowsAskedAt = 3, new(ago(6*day))
	repo.open[2].RowsAsked, repo.open[2].RowsAskedAt = 1, new(ago(day))
	repo.open[1].RowsAsked = 2
	stuck, err := NewWarehouse(repo).Stuck(t.Context(), warehouseNow)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, e := range stuck {
		got = append(got, fmt.Sprintf("%s %d/%d №%d: %d кодов, %d строк, ход %q, %d из %d", e.Kind, e.FileID, e.BillID, e.RowNo, e.Codes, e.Rows, e.Turn, e.Days, e.Limit))
	}
	if want := []string{
		`unapplied 5/0 №0: 0 кодов, 0 строк, ход "", 18 из 14`,
		`bill 0/7 №0: 0 кодов, 0 строк, ход "", 14 из 14`,
		`rows 4/0 №0: 0 кодов, 3 строк, ход "Импортёр", 6 из 2`,
		`moderation 1/0 №0: 20 кодов, 1 строк, ход "Импортёр", 5 из 2`,
		`free 2/0 №0: 30 кодов, 1 строк, ход "", 4 из 2`,
		`edit 1/0 №2: 12 кодов, 1 строк, ход "Импортёр", 3 из 2`,
		`disabled 0/9 №0: 0 кодов, 0 строк, ход "", 0 из 0`,
	}; !slices.Equal(got, want) {
		t.Errorf("зависло:\n%q, ждали\n%q", got, want)
	}
	if stuck, err := NewWarehouse(&summaryRepository{}).Stuck(t.Context(), warehouseNow); err != nil || stuck == nil || len(stuck) != 0 {
		t.Errorf("ничего: %v, %v", stuck, err)
	}
}
