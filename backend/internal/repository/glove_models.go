package repository

// Справочник моделей перчаток (миграция 000110_glove_models): модель поставщика → наименование, код и марка.

import (
	"context"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type GloveModel struct {
	ModelKey  string `gorm:"primaryKey"` // gloves.ModelKey
	Model     string
	Name      string
	Code      string
	Brand     string
	UpdatedBy *int64
	UpdatedAt time.Time
}

func (GloveModel) TableName() string { return "glove_models" }

func (r *Repository) GloveModelsByKeys(ctx context.Context, keys []string) ([]GloveModel, error) {
	models := []GloveModel{}
	if len(keys) == 0 {
		return models, nil
	}
	err := r.db.WithContext(ctx).Where("model_key IN ?", keys).Order("model_key").Find(&models).Error
	return models, err
}

// GloveModels — весь справочник.
func (r *Repository) GloveModels(ctx context.Context) ([]GloveModel, error) {
	models := []GloveModel{}
	err := r.db.WithContext(ctx).Order("model_key").Find(&models).Error
	return models, err
}

// UpsertGloveModels добавляет модели и заменяет записанные раньше; ключи в models не должны повторяться.
func (r *Repository) UpsertGloveModels(ctx context.Context, models []GloveModel) error {
	if len(models) == 0 {
		return nil
	}
	set := append(clause.AssignmentColumns([]string{"model", "name", "code", "brand", "updated_by"}),
		clause.Assignment{Column: clause.Column{Name: "updated_at"}, Value: gorm.Expr("now()")})
	return r.db.WithContext(ctx).Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "model_key"}}, DoUpdates: set}).Create(&models).Error
}
