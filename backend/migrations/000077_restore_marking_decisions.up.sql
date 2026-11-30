-- Маркировки: память решений человека возвращена (000076 её удалила). Таблица как в 000073_marking_decisions,
-- прежние данные не восстанавливаются.
CREATE TABLE IF NOT EXISTS marking_decisions (
    field TEXT NOT NULL,
    source_key TEXT NOT NULL,
    source TEXT NOT NULL,
    value TEXT NOT NULL,
    created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (field, source_key)
);

-- См. 000020_row_level_security: таблица закрыта от Data API Supabase.
ALTER TABLE marking_decisions ENABLE ROW LEVEL SECURITY;
