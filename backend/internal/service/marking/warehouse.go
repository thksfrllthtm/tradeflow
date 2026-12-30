package marking

import (
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// Warehouse — «Склад маркировок» администратора (миграция 000112): сводки по всем заказам — только чтение, кроме «кто
// платит» у списания. Права (только администратор) проверяет http.
type Warehouse struct {
	repo WarehouseRepository
}

// WarehouseRepository — запросы склада; части — в warehouse_summary.go и warehouse_records.go.
type WarehouseRepository interface {
	warehouseSummaryRepository
	warehouseRecordsRepository
}

// NewWarehouse — склад поверх репозитория repo.
func NewWarehouse(repo WarehouseRepository) *Warehouse { return &Warehouse{repo: repo} }

// warehouseMonth — месяц склада month ("2026-12"; пусто — текущий): как он записывается и его границы [from, to) по
// времени Казахстана (waybillZone); не месяц — service.ValidationError.
func warehouseMonth(month string, now time.Time) (name string, from, to time.Time, err error) {
	from = now.In(waybillZone)
	if month != "" {
		if from, err = time.ParseInLocation("2006-01", month, waybillZone); err != nil {
			return "", time.Time{}, time.Time{}, &service.ValidationError{Field: "month", Message: "Месяц указан неверно"}
		}
	}
	from = time.Date(from.Year(), from.Month(), 1, 0, 0, 0, 0, waybillZone)
	return from.Format("2006-01"), from, from.AddDate(0, 1, 0), nil
}
