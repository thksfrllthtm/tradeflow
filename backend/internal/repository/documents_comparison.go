package repository

// Сравнение источников «Документов для ввоза» (миграция 000061): справка tnved.info против локальной базы актов.

import (
	"context"
	"errors"
	"time"

	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

type DocumentsComparison struct {
	ID              int64           `gorm:"primaryKey" json:"id"`
	Code            string          `gorm:"column:code" json:"code"`
	SessionID       *int64          `gorm:"column:session_id" json:"sessionId"`
	TNVEDDocumentID *int64          `gorm:"column:tnved_document_id" json:"tnvedDocumentId"`
	LocalDocumentID *int64          `gorm:"column:local_document_id" json:"localDocumentId"`
	FullRun         bool            `gorm:"column:full_run" json:"fullRun"`
	Acts            JSON            `gorm:"column:acts;type:jsonb" json:"acts"`
	Differences     JSON            `gorm:"column:differences;type:jsonb" json:"differences"`
	Matched         int             `gorm:"column:matched" json:"matched"`
	NeedsTNVEDOnly  int             `gorm:"column:needs_tnved_only" json:"needsTnvedOnly"`
	NeedsLocalOnly  int             `gorm:"column:needs_local_only" json:"needsLocalOnly"`
	MaybeDiff       int             `gorm:"column:maybe_diff" json:"maybeDiff"`
	KnownDiff       int             `gorm:"column:known_diff" json:"knownDiff"`
	ActsTNVEDOnly   int             `gorm:"column:acts_tnved_only" json:"actsTnvedOnly"`
	ActsLocalOnly   int             `gorm:"column:acts_local_only" json:"actsLocalOnly"`
	LocalCostUSD    decimal.Decimal `gorm:"column:local_cost_usd;type:numeric" json:"localCostUsd"`
	Error           string          `gorm:"column:error" json:"error"`
	CreatedAt       time.Time       `gorm:"column:created_at" json:"createdAt"`
}

func (DocumentsComparison) TableName() string { return "documents_comparison" }

func (r *Repository) SaveDocumentsComparison(ctx context.Context, row DocumentsComparison) (int64, error) {
	if row.CreatedAt.IsZero() {
		row.CreatedAt = time.Now().UTC()
	}
	err := r.db.WithContext(ctx).Create(&row).Error
	return row.ID, err
}

// DocumentsComparisonSummary — сводка: сравнено запусков, полных прогонов, совпало целиком, расхождения.
type DocumentsComparisonSummary struct {
	Total          int64 `json:"total"`
	Full           int64 `json:"full"`
	FullMatched    int64 `json:"fullMatched"`
	NeedsTNVEDOnly int64 `json:"needsTnvedOnly"`
	NeedsLocalOnly int64 `json:"needsLocalOnly"`
	MaybeDiff      int64 `json:"maybeDiff"`
	KnownDiff      int64 `json:"knownDiff"`
	ActsTNVEDOnly  int64 `json:"actsTnvedOnly"`
	ActsLocalOnly  int64 `json:"actsLocalOnly"`
}

// DocumentsComparisons — последние сравнения (без мер): сначала с расхождениями по «нужно», потом по актам и
// «возможно», потом новые; и сводка по всем.
func (r *Repository) DocumentsComparisons(ctx context.Context, limit int) ([]DocumentsComparison, DocumentsComparisonSummary, error) {
	var rows []DocumentsComparison
	var summary DocumentsComparisonSummary
	db := r.db.WithContext(ctx)
	err := db.Omit("Differences").
		Order("(needs_tnved_only + needs_local_only) DESC, (acts_tnved_only + acts_local_only + maybe_diff) DESC, created_at DESC").
		Limit(limit).Find(&rows).Error
	if err != nil {
		return nil, summary, err
	}
	err = db.Table("documents_comparison").Select(`COUNT(*) AS total, COUNT(*) FILTER (WHERE full_run) AS full,
		COUNT(*) FILTER (WHERE full_run AND error = '' AND needs_tnved_only + needs_local_only + maybe_diff = 0) AS full_matched,
		COALESCE(SUM(needs_tnved_only), 0) AS needs_tnved_only, COALESCE(SUM(needs_local_only), 0) AS needs_local_only,
		COALESCE(SUM(maybe_diff), 0) AS maybe_diff, COALESCE(SUM(known_diff), 0) AS known_diff, COALESCE(SUM(acts_tnved_only), 0) AS acts_tnved_only,
		COALESCE(SUM(acts_local_only), 0) AS acts_local_only`).Scan(&summary).Error
	return rows, summary, err
}

// DocumentsComparisonByID — сравнение с мерами; ErrNotFound — нет такого.
func (r *Repository) DocumentsComparisonByID(ctx context.Context, id int64) (DocumentsComparison, error) {
	var row DocumentsComparison
	err := r.db.WithContext(ctx).First(&row, id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return row, ErrNotFound
	}
	return row, err
}

// CodeDocumentsByID — сохранённый ответ по id; ErrNotFound — нет такого.
func (r *Repository) CodeDocumentsByID(ctx context.Context, id int64) (CodeDocuments, error) {
	var row CodeDocuments
	err := r.db.WithContext(ctx).First(&row, id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return row, ErrNotFound
	}
	return row, err
}

// SaveComparisonReview — администратор разобрал расхождение «нужно у справки, нет у локальной базы»: кто
// ошибся (local_wrong или tnved_wrong); повторная отметка заменяет прежнюю.
func (r *Repository) SaveComparisonReview(ctx context.Context, comparisonID int64, key, verdict string, userID int64) error {
	return r.db.WithContext(ctx).Exec(`INSERT INTO documents_comparison_reviews (comparison_id, difference_key, verdict, user_id)
		VALUES (?, ?, ?, ?) ON CONFLICT (comparison_id, difference_key) DO UPDATE SET verdict = EXCLUDED.verdict,
		user_id = EXCLUDED.user_id, created_at = now()`, comparisonID, key, verdict, userID).Error
}

// ComparisonReviews — отметки по расхождениям сравнения: ключ меры → вердикт.
func (r *Repository) ComparisonReviews(ctx context.Context, comparisonID int64) (map[string]string, error) {
	var rows []struct{ DifferenceKey, Verdict string }
	err := r.db.WithContext(ctx).Table("documents_comparison_reviews").Select("difference_key, verdict").
		Where("comparison_id = ?", comparisonID).Scan(&rows).Error
	reviews := map[string]string{}
	for _, row := range rows {
		reviews[row.DifferenceKey] = row.Verdict
	}
	return reviews, err
}

// MigrationReadiness — готовность к переезду на локальную базу: полных сравнений, случаев «нужно у справки, нет
// у локальной базы» (без известных различий), сколько разобрано и кто ошибся.
type MigrationReadiness struct {
	FullComparisons int64 `json:"fullComparisons"`
	NeedsTNVEDOnly  int64 `json:"needsTnvedOnly"`
	Reviewed        int64 `json:"reviewed"`
	LocalWrong      int64 `json:"localWrong"`
	TNVEDWrong      int64 `json:"tnvedWrong"`
}

func (r *Repository) MigrationReadiness(ctx context.Context) (MigrationReadiness, error) {
	var readiness MigrationReadiness
	db := r.db.WithContext(ctx)
	err := db.Table("documents_comparison").Where("full_run AND error = ''").
		Select("COUNT(*) AS full_comparisons, COALESCE(SUM(needs_tnved_only), 0) AS needs_tnved_only").Scan(&readiness).Error
	if err != nil {
		return readiness, err
	}
	// Отдельной структурой: Scan обнуляет поля, которых нет в выборке.
	var reviews MigrationReadiness
	err = db.Table("documents_comparison_reviews").Select(`COUNT(*) AS reviewed,
		COUNT(*) FILTER (WHERE verdict = 'local_wrong') AS local_wrong, COUNT(*) FILTER (WHERE verdict = 'tnved_wrong') AS tnved_wrong`).
		Scan(&reviews).Error
	readiness.Reviewed, readiness.LocalWrong, readiness.TNVEDWrong = reviews.Reviewed, reviews.LocalWrong, reviews.TNVEDWrong
	return readiness, err
}
