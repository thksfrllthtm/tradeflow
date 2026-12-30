package repository

// Партии перчаток — сметы товаров с блоком gloves — и их исходные файлы (миграция 000111_glove_batch_files).

import (
	"context"
	"errors"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"
)

// GloveBatchFile — исходный файл партии.
// ponytail: содержимое в bytea, до 64 МБ на файл; вырастет база — перенести в R2 под своим префиксом.
type GloveBatchFile struct {
	EstimateID int64  `gorm:"primaryKey" json:"-"`
	Kind       string `gorm:"primaryKey" json:"kind"` // detail — файл поставщика, wagon — файл вагона
	Name       string `json:"name"`
	Size       int64  `json:"size"`
	Data       []byte `json:"-"`
}

func (GloveBatchFile) TableName() string { return "glove_batch_files" }

// GloveBatches — партии перчаток сотрудника (AllUsers — все), новые сверху. Тяжёлое, что списку не нужно (строки Excel,
// строки результата), из базы не читается: снимки здесь неполные, сохранять их обратно нельзя.
func (r *Repository) GloveBatches(ctx context.Context, userID int64) ([]GoodsEstimate, error) {
	var rows []GoodsEstimate
	err := ownedBy(r.db.WithContext(ctx).Model(&GoodsEstimate{}), userID).
		Select(`id, user_id, name, client, assessment_date, created_at, updated_at, input_snapshot - 'source' AS input_snapshot,
			CASE WHEN jsonb_typeof(result_snapshot) = 'object' THEN result_snapshot - '{items,withoutWto}'::text[] ELSE '{}'::jsonb END AS result_snapshot`).
		// ponytail: условие без индекса читает снимки всех смет области — на тысячах смет это миллисекунды (снимок без фото
		// занимает килобайты); станет заметно — частичный индекс по этому же условию.
		Where("jsonb_typeof(input_snapshot->'gloves') = 'object'").Order("id DESC").Scan(&rows).Error
	return rows, err
}

// GloveBatchFiles — файлы партии без содержимого.
func (r *Repository) GloveBatchFiles(ctx context.Context, estimateID int64) ([]GloveBatchFile, error) {
	files := []GloveBatchFile{}
	err := r.db.WithContext(ctx).Select("estimate_id", "kind", "name", "size").Where("estimate_id = ?", estimateID).Order("kind").Find(&files).Error
	return files, err
}

func (r *Repository) GloveBatchFile(ctx context.Context, estimateID int64, kind string) (GloveBatchFile, error) {
	var file GloveBatchFile
	err := r.db.WithContext(ctx).Where("estimate_id = ? AND kind = ?", estimateID, kind).Take(&file).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return GloveBatchFile{}, ErrNotFound
	}
	return file, err
}

// UpsertGloveBatchFiles записывает файлы партии; файл того же вида заменяется. По одному файлу на запрос (в одной
// транзакции): драйвер держит в памяти копию только одного файла, а не обоих.
func (r *Repository) UpsertGloveBatchFiles(ctx context.Context, files []GloveBatchFile) error {
	set := append(clause.AssignmentColumns([]string{"name", "size", "data"}),
		clause.Assignment{Column: clause.Column{Name: "created_at"}, Value: gorm.Expr("now()")})
	// Без журнала GORM: медленный запрос он печатает целиком, вместе с содержимым файла. Ошибку пишет обработчик.
	db := r.db.Session(&gorm.Session{Context: ctx, Logger: logger.Discard})
	return db.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "estimate_id"}, {Name: "kind"}}, DoUpdates: set}).CreateInBatches(&files, 1).Error
}
