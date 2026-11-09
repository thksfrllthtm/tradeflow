-- Сравнение источников «Документов для ввоза» (TNVED_DOCUMENTS_SOURCE=both): ответ по справке tnved.info
-- (его видит сотрудник) и по локальной базе актов. Ответ по коду хранит источник; карточки и база ответов
-- показывают только tnved, пока владелец не переключит источник.
ALTER TABLE tnved_code_documents
    ADD COLUMN source VARCHAR(8) NOT NULL DEFAULT 'tnved' CHECK (source IN ('tnved', 'local'));
CREATE INDEX tnved_code_documents_source_idx ON tnved_code_documents (source, code, created_at DESC);

-- Одно сравнение на запуск: дешёвое (какие акты и позиции нашёл каждый источник, без ИИ) всегда, полное
-- (меры и статусы второго прогона под-агентов по локальной базе) — по TNVED_DOCUMENTS_COMPARE_FULL или выборке.
CREATE TABLE documents_comparison (
    id BIGSERIAL PRIMARY KEY,
    code VARCHAR(10) NOT NULL,
    session_id BIGINT REFERENCES tnved_agent_sessions(id) ON DELETE SET NULL,
    tnved_document_id BIGINT REFERENCES tnved_code_documents(id) ON DELETE SET NULL,
    local_document_id BIGINT REFERENCES tnved_code_documents(id) ON DELETE SET NULL,
    -- full_run — был полный прогон по локальной базе; acts — акты и число позиций по источникам.
    full_run BOOLEAN NOT NULL DEFAULT FALSE,
    acts JSONB NOT NULL DEFAULT '[]',
    -- differences — меры по ключу «акт + вид документа»: статус и цитата у каждого источника, тип расхождения.
    differences JSONB NOT NULL DEFAULT '[]',
    matched INT NOT NULL DEFAULT 0,
    -- «нужно» у одного источника при «не относится» или отсутствии меры у другого — главное расхождение.
    needs_tnved_only INT NOT NULL DEFAULT 0,
    needs_local_only INT NOT NULL DEFAULT 0,
    maybe_diff INT NOT NULL DEFAULT 0,
    acts_tnved_only INT NOT NULL DEFAULT 0,
    acts_local_only INT NOT NULL DEFAULT 0,
    local_cost_usd NUMERIC(12,6) NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX documents_comparison_created_idx ON documents_comparison (created_at DESC);

-- См. 000020_row_level_security: таблица закрыта от Data API Supabase.
ALTER TABLE documents_comparison ENABLE ROW LEVEL SECURITY;
