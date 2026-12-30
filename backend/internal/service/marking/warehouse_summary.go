package marking

// Склад маркировок: плашки «где коды сейчас», итоги за месяц и «зависло».

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// warehouseSummaryRepository — запросы этой части склада.
type warehouseSummaryRepository interface {
	MarkingPlaces(ctx context.Context) ([]repository.MarkingPlace, error)
	MarkingOpenOrders(ctx context.Context) ([]repository.MarkingWarehouseOrder, error)
	MarkingSentOrders(ctx context.Context, from, to time.Time) ([]repository.MarkingWarehouseOrder, error)
	MarkingTotals(ctx context.Context, byImporter bool, from, to time.Time) ([]repository.MarkingTotal, error)
	MarkingPeople(ctx context.Context, ids []int64) ([]repository.MarkingPerson, error)
	MarkingStuck(ctx context.Context) ([]repository.MarkingStuck, error)
}

// Сроки «зависло», суток: решение сотрудника и шаг с товаром; коды у отключённого — сразу.
const (
	stuckDecisionDays = 2
	stuckGoodsDays    = 14
)

// WarehouseSummary — ответ «склад»: где коды сейчас (всегда шесть мест, по порядку) и итоги месяца Month.
type WarehouseSummary struct {
	Month  string                    `json:"month"`
	Places []WarehousePlace          `json:"places"`
	Rows   []repository.MarkingTotal `json:"rows"`
}

// WarehousePlace — плашка; второе число — своё у каждого места, у остальных поля нет (nil).
type WarehousePlace struct {
	Place   string `json:"place"`
	Codes   int    `json:"codes"`
	Rows    int    `json:"rows"`
	Orders  *int   `json:"orders,omitempty"`
	Applied *int   `json:"applied,omitempty"`
	Bills   *int   `json:"bills,omitempty"`
	Waiting *int   `json:"waiting,omitempty"`
}

// Summary — где коды сейчас и итоги месяца month (warehouseMonth) по клиентам, а byImporter — по импортёрам; now — сейчас.
func (w *Warehouse) Summary(ctx context.Context, month string, byImporter bool, now time.Time) (*WarehouseSummary, error) {
	name, from, to, err := warehouseMonth(month, now)
	if err != nil {
		return nil, err
	}
	places, err := w.places(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := w.totals(ctx, byImporter, from, to)
	if err != nil {
		return nil, err
	}
	return &WarehouseSummary{Month: name, Places: places, Rows: rows}, nil
}

// places — плашки: «на модерации» — по строкам заказов, остальные — по кодам.
func (w *Warehouse) places(ctx context.Context) ([]WarehousePlace, error) {
	orders, err := w.repo.MarkingOpenOrders(ctx)
	if err != nil {
		return nil, fmt.Errorf("marking warehouse orders: %w", err)
	}
	moderation := WarehousePlace{Place: "moderation", Orders: new(0)}
	for _, order := range orders {
		rows, err := warehouseRows(order)
		if err != nil {
			return nil, err
		}
		if pairs, count := undecidedPairs(order, rows); count > 0 {
			moderation.Codes += pairs
			moderation.Rows += count
			*moderation.Orders++
		}
	}
	found, err := w.repo.MarkingPlaces(ctx)
	if err != nil {
		return nil, fmt.Errorf("marking warehouse places: %w", err)
	}
	byPlace := make(map[string]repository.MarkingPlace, len(found))
	for _, place := range found {
		byPlace[place.Place] = place
	}
	out := []WarehousePlace{moderation}
	for _, name := range []string{"clients", "cargo", "importers", "transit", "client"} {
		p := byPlace[name]
		place := WarehousePlace{Place: name, Codes: p.Codes, Rows: p.Rows}
		switch name {
		case "clients":
			place.Applied = &p.Applied
		case "cargo", "transit":
			place.Bills = &p.Bills
		case "importers":
			place.Waiting = &p.Waiting
		}
		out = append(out, place)
	}
	return out, nil
}

// totals — итоги месяца [from, to): коды — из базы, заказанное — по таблицам заказов, отправленных в этом месяце.
func (w *Warehouse) totals(ctx context.Context, byImporter bool, from, to time.Time) ([]repository.MarkingTotal, error) {
	totals, err := w.repo.MarkingTotals(ctx, byImporter, from, to)
	if err != nil {
		return nil, fmt.Errorf("marking warehouse totals: %w", err)
	}
	orders, err := w.repo.MarkingSentOrders(ctx, from, to)
	if err != nil {
		return nil, fmt.Errorf("marking warehouse orders: %w", err)
	}
	index := make(map[int64]int, len(totals))
	for i, total := range totals {
		index[total.ID] = i
	}
	for _, order := range orders {
		rows, err := warehouseRows(order)
		if err != nil {
			return nil, err
		}
		id := idOrZero(order.ClientID)
		if byImporter {
			id = idOrZero(order.ImporterID)
		}
		i, ok := index[id]
		if !ok {
			i = len(totals)
			index[id], totals = i, append(totals, repository.MarkingTotal{ID: id})
		}
		totals[i].Orders++
		totals[i].OrderRows += len(rows)
		for _, row := range rows {
			totals[i].Ordered += rowPairs(row)
		}
	}
	ids := make([]int64, 0, len(totals))
	for _, total := range totals {
		ids = append(ids, total.ID)
	}
	people, err := w.repo.MarkingPeople(ctx, ids)
	if err != nil {
		return nil, fmt.Errorf("marking warehouse people: %w", err)
	}
	for _, person := range people {
		if i, ok := index[person.ID]; ok {
			totals[i].Name, totals[i].Role = person.Name, person.Role
		}
	}
	slices.SortFunc(totals, func(a, b repository.MarkingTotal) int {
		return cmp.Or(cmp.Compare(b.Issued, a.Issued), cmp.Compare(a.Name, b.Name), cmp.Compare(a.ID, b.ID))
	})
	return totals, nil
}

// Stuck — что зависло к now дольше срока, самое давнее — сверху.
func (w *Warehouse) Stuck(ctx context.Context, now time.Time) ([]repository.MarkingStuck, error) {
	found, err := w.repo.MarkingStuck(ctx)
	if err != nil {
		return nil, fmt.Errorf("marking warehouse stuck: %w", err)
	}
	orders, err := w.repo.MarkingOpenOrders(ctx)
	if err != nil {
		return nil, fmt.Errorf("marking warehouse orders: %w", err)
	}
	for _, order := range orders {
		rows, err := warehouseRows(order)
		if err != nil {
			return nil, err
		}
		entry := repository.MarkingStuck{Kind: "moderation", Client: order.ClientName, FileID: order.ID, FileName: order.Name, Turn: order.ImporterName}
		if order.ImporterID == nil {
			entry.Kind = "free"
		}
		if pairs, count := undecidedPairs(order, rows); count > 0 && order.SentAt != nil {
			waiting := entry
			waiting.Since, waiting.Codes, waiting.Rows = *order.SentAt, pairs, count
			found = append(found, waiting)
		}
		if order.RowsAsked > 0 && order.RowsAskedAt != nil {
			asked := entry
			asked.Kind, asked.Since, asked.Rows = "rows", *order.RowsAskedAt, order.RowsAsked
			found = append(found, asked)
		}
		for i, row := range rows {
			if row.Edit == EditAsked && row.EditAt != nil { // у просьб до миграции 000112 времени нет
				// Просьба о строке с кодами переживает возврат на доработку, а ответить на неё можно только в отправленном
				// заказе: срок — не раньше последней отправки.
				// ponytail: отправка исправленной строки (submitOpen) тоже сдвигает sent_at, срок просьбы начнётся заново; отдельное
				// время возврата в заказе, если это станет заметно.
				since := *row.EditAt
				if order.SentAt != nil && order.SentAt.After(since) {
					since = *order.SentAt
				}
				asked := entry
				asked.Kind, asked.RowNo, asked.Since, asked.Codes, asked.Rows = "edit", i+1, since, row.Marks, 1
				found = append(found, asked)
			}
		}
	}
	stuck := []repository.MarkingStuck{}
	for _, entry := range found {
		switch entry.Kind {
		case "moderation", "free", "edit", "rows":
			entry.Limit = stuckDecisionDays
		case "unapplied", "bill":
			entry.Limit = stuckGoodsDays
		}
		age := now.Sub(entry.Since)
		if entry.Limit > 0 && age <= time.Duration(entry.Limit)*24*time.Hour {
			continue
		}
		entry.Days = max(0, int(age/(24*time.Hour)))
		stuck = append(stuck, entry)
	}
	slices.SortStableFunc(stuck, func(a, b repository.MarkingStuck) int {
		return cmp.Or(a.Since.Compare(b.Since), cmp.Compare(a.FileID, b.FileID), cmp.Compare(a.RowNo, b.RowNo), cmp.Compare(a.BillID, b.BillID))
	})
	return stuck, nil
}

// warehouseRows — строки заказа склада (repository.MarkingWarehouseOrder.TableRows).
func warehouseRows(order repository.MarkingWarehouseOrder) ([]Row, error) {
	var rows []Row
	if err := json.Unmarshal(order.TableRows, &rows); err != nil {
		return nil, fmt.Errorf("read marking file %d rows: %w", order.ID, err)
	}
	return rows, nil
}

// undecidedPairs — пары и число строк заказа order, которые ждут решения импортёра: заказ на модерации, у строки нет ни
// маркировки, ни отказа и она не открыта владельцу для правки.
func undecidedPairs(order repository.MarkingWarehouseOrder, rows []Row) (pairs, count int) {
	if !order.Sent {
		return 0, 0
	}
	for _, row := range rows {
		if row.Stage != StageReceived && row.Stage != StageRejected && row.Edit != EditOpen {
			pairs += rowPairs(row)
			count++
		}
	}
	return pairs, count
}

// rowPairs — «Итого пар» строки; не число — 0.
func rowPairs(row Row) int {
	n, _ := parseCount(row.Cells["totalPairs"].Value)
	return n
}
