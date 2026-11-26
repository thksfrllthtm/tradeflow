package repository

// Столбцы photos (JSONB-массив data URL или ссылок /api/photos/<ключ>) трёх таблиц: перенос data URL в R2
// и ключи, на которые ссылается БД (сборка мусора в R2).

import (
	"context"
	"strings"
)

// PhotoTables — таблицы со столбцом photos.
var PhotoTables = []string{"code_decisions", "tnved_agent_sessions", "goods_estimate_photos"}

// goodsPhotosTable — единственная таблица с составным ключом (estimate_id, item_id).
const goodsPhotosTable = "goods_estimate_photos"

// photosHaveDataURL — в photos есть data URL JPEG или PNG (их переносим в R2; WebP и GIF остаются в БД).
const photosHaveDataURL = "(photos::text LIKE '%data:image/jpeg;base64,%' OR photos::text LIKE '%data:image/png;base64,%')"

// PhotoRow — photos одной строки: ID — id или estimate_id, ItemID — item_id (только goods_estimate_photos).
type PhotoRow struct {
	ID     int64
	ItemID string
	Photos JSON
}

// PhotoRowsWithDataURLs — строки table с data URL JPEG/PNG в photos, по возрастанию ключа после after.
func (r *Repository) PhotoRowsWithDataURLs(ctx context.Context, table string, after PhotoRow, limit int) ([]PhotoRow, error) {
	query := r.db.WithContext(ctx).Table(table).Where(photosHaveDataURL).Limit(limit)
	if table == goodsPhotosTable {
		query = query.Select("estimate_id AS id, item_id, photos").
			Where("(estimate_id, item_id) > (?, ?)", after.ID, after.ItemID).Order("estimate_id, item_id")
	} else {
		query = query.Select("id, photos").Where("id > ?", after.ID).Order("id")
	}
	var rows []PhotoRow
	err := query.Scan(&rows).Error
	return rows, err
}

// ReplacePhotos меняет photos строки, только если они не изменились с чтения (row.Photos): правка сотрудника
// за это время не затирается. false — строку изменили или удалили.
func (r *Repository) ReplacePhotos(ctx context.Context, table string, row PhotoRow, photos JSON) (bool, error) {
	query := r.db.WithContext(ctx).Table(table).Where("photos = ?", row.Photos)
	if table == goodsPhotosTable {
		query = query.Where("estimate_id = ? AND item_id = ?", row.ID, row.ItemID)
	} else {
		query = query.Where("id = ?", row.ID)
	}
	result := query.Update("photos", photos)
	return result.RowsAffected > 0, result.Error
}

// ReferencedPhotoKeys — ключи фото в R2, на которые ссылается хотя бы одна строка трёх таблиц.
func (r *Repository) ReferencedPhotoKeys(ctx context.Context) (map[string]bool, error) {
	var refs []string
	err := r.db.WithContext(ctx).Raw(`SELECT DISTINCT value FROM (
		SELECT jsonb_array_elements_text(photos) AS value FROM code_decisions
		UNION ALL SELECT jsonb_array_elements_text(photos) FROM tnved_agent_sessions
		UNION ALL SELECT jsonb_array_elements_text(photos) FROM goods_estimate_photos
	) refs WHERE value LIKE '/api/photos/%'`).Scan(&refs).Error
	if err != nil {
		return nil, err
	}
	keys := make(map[string]bool, len(refs))
	for _, ref := range refs {
		keys[strings.TrimPrefix(ref, "/api/photos/")] = true
	}
	return keys, nil
}
