-- Настройки, которые администратор меняет в приложении без перезапуска: documents_source — откуда «Документы
-- для ввоза» берут меры (tnved, local, both). Нет строки — значение из переменной окружения.
CREATE TABLE app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- См. 000020_row_level_security: таблица закрыта от Data API Supabase.
ALTER TABLE app_settings ENABLE ROW LEVEL SECURITY;
