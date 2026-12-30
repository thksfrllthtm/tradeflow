-- Исходные файлы партии перчаток: файл поставщика (detail) и файл вагона (wagon), чтобы скачать их из старой партии.
-- Содержимое лежит в базе, а не в R2: удаляется вместе со сметой каскадом, а бакет R2 общий у локальной среды и прода.
-- Потолок — 64 МБ на файл (проверяет сервер).
CREATE TABLE glove_batch_files (
    estimate_id bigint      NOT NULL REFERENCES goods_estimates (id) ON DELETE CASCADE,
    kind        text        NOT NULL CHECK (kind IN ('detail', 'wagon')),
    name        text        NOT NULL,
    size        bigint      NOT NULL,
    data        bytea       NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (estimate_id, kind)
);

-- См. 000020_row_level_security: таблица закрыта от Data API Supabase.
ALTER TABLE glove_batch_files ENABLE ROW LEVEL SECURITY;

-- Справочник моделей перчаток (000110) создан без этой строки — закрываем так же, как остальные таблицы.
ALTER TABLE glove_models ENABLE ROW LEVEL SECURITY;
