-- Локальная база нормативных актов «Документов для ввоза» — второй источник мер рядом со справкой tnved.info.
-- Акты из реестра docs/acts/acts_registry.json (документ adilet — строка legal_acts), их редакции с текстом
-- и строки перечней, разобранные программой. Редакция участвует в поиске, только когда её одобрил
-- администратор (active_revision_id); новая редакция приходит со статусом pending.
CREATE TABLE legal_acts (
    id BIGSERIAL PRIMARY KEY,
    -- Запись реестра (tr-010, eec-30, sec-ozone…); у записи бывает несколько документов (extra_codes).
    registry_id VARCHAR(64) NOT NULL,
    adilet_code VARCHAR(32) NOT NULL UNIQUE,
    role VARCHAR(8) NOT NULL DEFAULT 'main' CHECK (role IN ('main', 'extra')),
    -- list — перечень с кодами (разбирается в строки); rules — порядок выдачи документа; law — рамочный акт;
    -- watch — принят, но не действует или утратил силу (в поиск не входит).
    kind VARCHAR(8) NOT NULL CHECK (kind IN ('list', 'rules', 'law', 'watch')),
    act_group VARCHAR(32) NOT NULL DEFAULT '',
    -- import — мера при ввозе; export — только вывоз (в поиск по ввозу не входит).
    scope VARCHAR(8) NOT NULL DEFAULT 'import' CHECK (scope IN ('import', 'export')),
    title TEXT NOT NULL DEFAULT '',
    official_name TEXT NOT NULL DEFAULT '',
    measure_type VARCHAR(24) NOT NULL DEFAULT '',
    issuer TEXT NOT NULL DEFAULT '',
    -- Срок действия меры акта (запреты, ещё не вступившие перечни); valid_to_estimated — конечная дата расчётная.
    valid_from DATE,
    valid_to DATE,
    valid_to_estimated BOOLEAN NOT NULL DEFAULT FALSE,
    active_revision_id BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX legal_acts_registry_idx ON legal_acts (registry_id);

-- Редакция акта: текст как отдал источник (HTML сводной редакции), sha256 текста и итог разбора.
CREATE TABLE legal_act_revisions (
    id BIGSERIAL PRIMARY KEY,
    act_id BIGINT NOT NULL REFERENCES legal_acts(id) ON DELETE CASCADE,
    revision_date DATE,
    -- adilet (API adilet.zan.kz) или zakon (zakon.uchet.kz, если API не ответил).
    source VARCHAR(16) NOT NULL CHECK (source IN ('adilet', 'zakon')),
    source_url TEXT NOT NULL,
    sha256 CHAR(64) NOT NULL,
    content TEXT NOT NULL,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'superseded')),
    approved_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    approved_at TIMESTAMPTZ,
    -- ParseReport: строк, с «из», «кроме», нераспознанных фрагментов, кодов не из номенклатуры…
    parse_report JSONB NOT NULL DEFAULT '{}',
    -- API adilet не ответил или сменил формат (текст взят с zakon.uchet.kz): предупреждение администратору.
    api_problem TEXT NOT NULL DEFAULT '',
    UNIQUE (act_id, sha256)
);
CREATE INDEX legal_act_revisions_status_idx ON legal_act_revisions (status, act_id);

ALTER TABLE legal_acts ADD CONSTRAINT legal_acts_active_revision_fk
    FOREIGN KEY (active_revision_id) REFERENCES legal_act_revisions(id) ON DELETE SET NULL;

-- Строка перечня: префикс кода (2–10 цифр), «из», «кроме», наименование, документ, раздел, дословная цитата.
CREATE TABLE measure_items (
    id BIGSERIAL PRIMARY KEY,
    revision_id BIGINT NOT NULL REFERENCES legal_act_revisions(id) ON DELETE CASCADE,
    code_prefix VARCHAR(10) NOT NULL CHECK (code_prefix ~ '^[0-9]{2,10}$'),
    is_partial BOOLEAN NOT NULL DEFAULT FALSE,
    is_exclusion BOOLEAN NOT NULL DEFAULT FALSE,
    item_text TEXT NOT NULL,
    doc_text TEXT NOT NULL DEFAULT '',
    required_doc VARCHAR(160) NOT NULL DEFAULT '',
    section_ref TEXT NOT NULL DEFAULT '',
    source_quote TEXT NOT NULL CHECK (btrim(source_quote) <> ''),
    -- Дата введения позиции (маркировка — по колонке «Дата введения»), иначе срок акта.
    valid_from DATE,
    valid_to DATE,
    valid_to_estimated BOOLEAN NOT NULL DEFAULT FALSE,
    -- Код из прошлой редакции ТН ВЭД (нет в текущей номенклатуре): показать администратору, не переназначать.
    needs_review BOOLEAN NOT NULL DEFAULT FALSE,
    review_note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX measure_items_code_prefix_idx ON measure_items (code_prefix);
CREATE INDEX measure_items_revision_idx ON measure_items (revision_id);

-- См. 000020_row_level_security: таблицы закрыты от Data API Supabase.
ALTER TABLE legal_acts ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_act_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE measure_items ENABLE ROW LEVEL SECURITY;
