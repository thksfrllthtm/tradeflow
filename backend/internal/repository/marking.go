package repository

// Маркировки (миграция 000073): решения человека «текст из файла → значение списка сайта» по полю.

import "context"

// MarkingDecisions — все решения: ключ field + "\x00" + source_key → значение (формат learned для marking.Parse).
func (r *Repository) MarkingDecisions(ctx context.Context) (map[string]string, error) {
	var rows []struct{ Field, SourceKey, Value string }
	if err := r.db.WithContext(ctx).Table("marking_decisions").Select("field, source_key, value").Scan(&rows).Error; err != nil {
		return nil, err
	}
	decisions := make(map[string]string, len(rows))
	for _, row := range rows {
		decisions[row.Field+"\x00"+row.SourceKey] = row.Value
	}
	return decisions, nil
}

// SaveMarkingDecision — запомнить решение (повторно по тому же полю и тексту — заменить значение).
func (r *Repository) SaveMarkingDecision(ctx context.Context, field, sourceKey, source, value string, userID int64) error {
	return r.db.WithContext(ctx).Exec(`INSERT INTO marking_decisions (field, source_key, source, value, created_by) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (field, source_key) DO UPDATE SET source = EXCLUDED.source, value = EXCLUDED.value, updated_at = now()`,
		field, sourceKey, source, value, userID).Error
}
