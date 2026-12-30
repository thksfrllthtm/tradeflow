package goods

import (
	"context"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/shopspring/decimal"
)

// Партии перчаток: список сохранённых партий (смет с блоком gloves) и исходные файлы партии.

// GloveBatchSummary — партия в списке. Деньги — как сохранены в смете, сервер их не пересчитывает.
type GloveBatchSummary struct {
	ID                 int64  `json:"id"`
	Number             string `json:"number"`
	InvoiceDate        string `json:"invoiceDate"`
	Wagon              string `json:"wagon"`
	Places             string `json:"places"`
	Pairs              string `json:"pairs"`
	TotalCostUSD       string `json:"totalCostUsd"`
	CustomsPaymentsKZT string `json:"customsPaymentsKzt"`
	UsdKzt             string `json:"usdKzt"`
	CashUSD            string `json:"cashUsd"`
	GapMin             string `json:"gapMin"`
	GapMax             string `json:"gapMax"`
	Incomplete         bool   `json:"incomplete,omitempty"` // рассчитаны не все строки: итог и остаток кассы неполные
	OwnerName          string `json:"ownerName,omitempty"`  // только в списке всех сотрудников
	UpdatedAt          string `json:"updatedAt"`
}

// GloveBatches — партии сотрудника (repository.AllUsers — всех), новые сверху.
func (s *GoodsEstimateService) GloveBatches(ctx context.Context, userID int64) ([]GloveBatchSummary, error) {
	if s.repository == nil {
		return []GloveBatchSummary{}, nil
	}
	rows, err := s.repository.GloveBatches(ctx, userID)
	if err != nil {
		return nil, err
	}
	owners, err := estimateOwnerNames(ctx, s.repository, userID)
	if err != nil {
		return nil, err
	}
	batches := make([]GloveBatchSummary, 0, len(rows))
	for _, row := range rows {
		batch, err := gloveBatchSummary(row)
		if err != nil {
			return nil, err
		}
		batch.OwnerName = owners[row.UserID]
		batches = append(batches, batch)
	}
	return batches, nil
}

func gloveBatchSummary(row repository.GoodsEstimate) (GloveBatchSummary, error) {
	record, err := decodeGoodsEstimate(row)
	if err != nil {
		return GloveBatchSummary{}, err
	}
	batch := GloveBatchSummary{ID: row.ID, Number: row.Name, UpdatedAt: row.UpdatedAt.UTC().Format(time.RFC3339)}
	if gloves := record.Input.Gloves; gloves != nil {
		if gloves.Number != "" {
			batch.Number = gloves.Number
		}
		batch.InvoiceDate, batch.Wagon = gloves.InvoiceDate, gloves.Wagon
	}
	var places, pairs decimal.Decimal
	for _, item := range record.Input.Items {
		if item.Excluded {
			continue
		}
		places, pairs = places.Add(countValue(item.Places)), pairs.Add(countValue(item.Pairs))
	}
	batch.Places, batch.Pairs = places.String(), pairs.String()
	if result := record.Result; result != nil {
		batch.TotalCostUSD, batch.CustomsPaymentsKZT, batch.UsdKzt = result.Totals.TotalCostUSD, result.Totals.CustomsPaymentsKZT, result.UsdKzt
		batch.Incomplete = result.Totals.CalculatedCount < result.Totals.TotalCount
	}
	if tools := record.Input.ResultTools; tools != nil && tools.Budget != nil {
		batch.CashUSD, batch.GapMin, batch.GapMax = tools.Budget.Amount, tools.Budget.GapMin, tools.Budget.GapMax
	}
	return batch, nil
}

// countValue — число строки сметы; пустое и нечисловое — ноль: черновик мог быть не дозаполнен. Огромная степень
// (1e999999999) — тоже ноль: сложение таких чисел подвесило бы сервер (граница та же, что у gloves).
func countValue(text string) decimal.Decimal {
	value, err := service.ParseDecimal(text)
	if err != nil || value.Exponent() > 15 || value.Exponent() < -400 {
		return decimal.Zero
	}
	return value
}

// CheckGloveBatch — смета доступна сотруднику и это партия перчаток, иначе repository.ErrNotFound. Методы файлов ниже
// прав не проверяют: сначала вызывается эта проверка.
func (s *GoodsEstimateService) CheckGloveBatch(ctx context.Context, id, userID int64) error {
	if s.repository == nil {
		return repository.ErrNotFound
	}
	row, err := s.repository.GoodsEstimateByIDForUser(ctx, id, userID)
	if err != nil {
		return err
	}
	record, err := decodeGoodsEstimate(row)
	if err != nil {
		return err
	}
	if record.Input.Gloves == nil {
		return repository.ErrNotFound
	}
	return nil
}

// GloveFiles — файлы партии без содержимого.
func (s *GoodsEstimateService) GloveFiles(ctx context.Context, id int64) ([]repository.GloveBatchFile, error) {
	return s.repository.GloveBatchFiles(ctx, id)
}

// GloveFile — файл партии с содержимым; нет файла — repository.ErrNotFound.
func (s *GoodsEstimateService) GloveFile(ctx context.Context, id int64, kind string) (repository.GloveBatchFile, error) {
	return s.repository.GloveBatchFile(ctx, id, kind)
}

// SaveGloveFiles записывает файлы партии, прежние того же вида заменяет.
func (s *GoodsEstimateService) SaveGloveFiles(ctx context.Context, files []repository.GloveBatchFile) error {
	return s.repository.UpsertGloveBatchFiles(ctx, files)
}
