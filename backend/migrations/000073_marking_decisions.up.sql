-- Маркировки: решения человека «текст из Excel поставщика → значение списка m-ark.asia» по полю. source_key —
-- нормализованный текст (нижний регистр, ё→е, без лишних пробелов), source — как было в файле. Решение
-- важнее словаря и ИИ и больше не спрашивается.
CREATE TABLE marking_decisions (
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
