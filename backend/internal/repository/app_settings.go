package repository

// Настройки приложения (миграция 000066): ключ → значение, меняет администратор.

import "context"

// Setting — значение настройки; "" — не задана.
func (r *Repository) Setting(ctx context.Context, key string) (string, error) {
	var values []string
	err := r.db.WithContext(ctx).Table("app_settings").Where("key = ?", key).Limit(1).Pluck("value", &values).Error
	if err != nil || len(values) == 0 {
		return "", err
	}
	return values[0], nil
}

// SaveSetting — задать настройку (повторно — заменить).
func (r *Repository) SaveSetting(ctx context.Context, key, value string, userID int64) error {
	return r.db.WithContext(ctx).Exec(`INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)
		ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`, key, value, userID).Error
}

// ActiveLegalActs — сколько актов локальной базы с действующей редакцией.
func (r *Repository) ActiveLegalActs(ctx context.Context) (int64, error) {
	var count int64
	return count, r.db.WithContext(ctx).Model(&LegalAct{}).Where("active_revision_id IS NOT NULL").Count(&count).Error
}
