-- Регистрация товаров в Национальном каталоге товаров (nationalcatalog.kz) по инвойсу: партия = инвойс,
-- строка партии = одна заявка в НКТ (строки не объединяются). Настройки модуля — app_settings, ключ nct.settings.

-- Справочники НКТ: oktru (~88 700 категорий из листа OKTRU шаблона), country и measure_unit — для перевода
-- названий из шаблона («Китай», «Штука») в коды API (CN, 796).
CREATE TABLE nct_dictionary_items (
    dictionary VARCHAR(16) NOT NULL CHECK (dictionary IN ('oktru', 'country', 'measure_unit')),
    code VARCHAR(64) NOT NULL CHECK (btrim(code) <> ''),
    name_ru TEXT NOT NULL,
    name_kk TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (dictionary, code)
);
CREATE INDEX nct_dictionary_items_name_idx ON nct_dictionary_items (dictionary, lower(name_ru));

CREATE TABLE nct_batches (
    id BIGSERIAL PRIMARY KEY,
    -- Имя файла инвойса без расширения.
    name VARCHAR(255) NOT NULL CHECK (btrim(name) <> ''),
    created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE nct_rows (
    id BIGSERIAL PRIMARY KEY,
    batch_id BIGINT NOT NULL REFERENCES nct_batches(id) ON DELETE CASCADE,
    -- Номер строки в Excel инвойса.
    source_row INTEGER NOT NULL CHECK (source_row > 0),
    -- Исходные колонки: {"name", "hsCode", "manufacturer"}.
    source JSONB NOT NULL,
    -- Поля заявки под кодами атрибутов НКТ (oktru, name_ru, …, a4282e5d); страна и единица — названиями.
    fields JSONB NOT NULL,
    -- Кандидаты ОКТРУ: [{"code","name","confidence","reason","source"}]; oktru_state — pending (подбор
    -- ещё идёт, после перезапуска продолжается), done, failed.
    oktru_candidates JSONB NOT NULL DEFAULT '[]',
    oktru_state VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (oktru_state IN ('pending', 'done', 'failed')),
    -- ОКТРУ подтвердил человек (или подставлен из запомненного выбора); без этого строка не отправляется.
    oktru_confirmed BOOLEAN NOT NULL DEFAULT false,
    -- Заявка в НКТ. Уникальный request_id и статус creating (ставится до POST) — защита от второй заявки
    -- на ту же строку: строку в creating без request_id повторно не отправляем.
    request_id BIGINT UNIQUE,
    -- draft — не отправлялась; creating — заявка создаётся; остальное — статусы НКТ (new, onModeration,
    -- accepted, underRevision, rejected, cancelled, readyToPublish, existingProductSelected, completed).
    status VARCHAR(32) NOT NULL DEFAULT 'draft',
    ntin VARCHAR(32) NOT NULL DEFAULT '',
    product_url TEXT NOT NULL DEFAULT '',
    -- Последний ответ метода статуса как есть: comment, reason, revisionDetails, photoModeration, nextAction.
    status_detail JSONB NOT NULL DEFAULT '{}',
    -- Похожие карточки: [{"orderNumber","name","brand","gtin","ntin","similarity"}].
    duplicates JSONB NOT NULL DEFAULT '[]',
    -- Последняя ошибка отправки (текст ответа НКТ на 400/422 и т. п.); '' — нет.
    error TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (batch_id, source_row)
);
CREATE INDEX nct_rows_poll_idx ON nct_rows (status) WHERE request_id IS NOT NULL;

CREATE TABLE nct_status_history (
    id BIGSERIAL PRIMARY KEY,
    row_id BIGINT NOT NULL REFERENCES nct_rows(id) ON DELETE CASCADE,
    status VARCHAR(32) NOT NULL,
    comment TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX nct_status_history_row_idx ON nct_status_history (row_id, created_at);

-- Подтверждённые пары «наименование + ТН ВЭД → ОКТРУ»: подставляются автоматически в следующих инвойсах.
-- name_key — русская часть наименования в нижнем регистре, пробелы схлопнуты.
CREATE TABLE nct_oktru_choices (
    name_key TEXT NOT NULL,
    tnved VARCHAR(16) NOT NULL,
    oktru VARCHAR(64) NOT NULL,
    created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (name_key, tnved)
);
CREATE INDEX nct_oktru_choices_tnved_idx ON nct_oktru_choices (tnved);

-- См. 000020_row_level_security: таблицы закрыты от Data API Supabase.
ALTER TABLE nct_dictionary_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE nct_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE nct_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE nct_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE nct_oktru_choices ENABLE ROW LEVEL SECURITY;
