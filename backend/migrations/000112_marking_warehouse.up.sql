-- Маркировки, «Склад маркировок» администратора: когда код выдан, куда делись списанные коды и что было в удалённых заказах.
-- До этого коды при правке строки, смене её статуса и удалении заказа исчезали бесследно.

-- Когда код выдан; у выданных раньше — время миграции.
ALTER TABLE marking_codes ADD COLUMN issued_at timestamptz NOT NULL DEFAULT now();

-- Когда заказ ушёл в работу: последняя отправка на модерацию (возврат и отзыв её не стирают), а у заказа, который не
-- отправляли (сотрудник завёл его сам), — первая запись статусов строк; NULL — ни того, ни другого. У прежних заказов —
-- последнее сохранение: точнее не известно.
ALTER TABLE marking_files ADD COLUMN sent_at timestamptz;
UPDATE marking_files SET sent_at = updated_at
WHERE sent_count > 0 OR processing_count > 0 OR received_count > 0 OR rejected_count > 0 OR returned_at IS NOT NULL;

-- Когда владелец попросил добавить строки (rows_asked > 0): по нему «Склад» видит просьбу без ответа. У прежних просьб —
-- последнее сохранение заказа.
ALTER TABLE marking_files ADD COLUMN rows_asked_at timestamptz;
UPDATE marking_files SET rows_asked_at = updated_at WHERE rows_asked > 0;

-- Имя клиента накладной логистике, сохранённое при его удалении: client_id после этого — наследник (как cargo_deleted_name, 000089).
ALTER TABLE marking_shipments ADD COLUMN client_deleted_name TEXT;

-- Списание: у строки или у всего заказа не стало кодов. Имена — на момент списания: заказ и сотрудников могут удалить.
CREATE TABLE marking_writeoffs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- Без внешнего ключа: запись остаётся и после удаления заказа.
    file_id BIGINT NOT NULL,
    file_name TEXT NOT NULL DEFAULT '',
    client_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    client_name TEXT NOT NULL DEFAULT '',
    importer_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    importer_name TEXT NOT NULL DEFAULT '',
    -- Номер строки файла и порядковый, как на странице заказа; NULL — списан весь заказ.
    source_row INT,
    row_no INT,
    -- Строка таблицы до списания; NULL — весь заказ (его таблица — в marking_deleted_files).
    row_before JSONB,
    -- edit — правка строки по просьбе владельца, stage — сотрудник сменил статус строки, deleted — заказ удалён.
    reason TEXT NOT NULL CHECK (reason IN ('edit', 'stage', 'deleted')),
    by_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    by_name TEXT NOT NULL DEFAULT '',
    code_count INT NOT NULL DEFAULT 0,
    -- true — за счёт компании, false — платит клиент.
    ours BOOLEAN NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX marking_writeoffs_created_idx ON marking_writeoffs (created_at);

-- Сами списанные коды: пишет триггер ниже, к списанию их привязывает та же транзакция, что удалила
-- (repository.SaveMarkingStages, repository.DeleteMarkingFile).
CREATE TABLE marking_written_codes (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- NULL — удалён мимо этих функций, причина не записана.
    writeoff_id BIGINT REFERENCES marking_writeoffs(id) ON DELETE SET NULL,
    -- Без внешнего ключа, как в marking_writeoffs.
    file_id BIGINT NOT NULL,
    source_row INT NOT NULL,
    code TEXT NOT NULL,
    issued_at timestamptz NOT NULL,
    written_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX marking_written_codes_code_idx ON marking_written_codes (code);
CREATE INDEX marking_written_codes_loose_idx ON marking_written_codes (file_id, source_row) WHERE writeoff_id IS NULL;
CREATE INDEX marking_written_codes_writeoff_idx ON marking_written_codes (writeoff_id);
CREATE INDEX marking_written_codes_written_idx ON marking_written_codes (written_at);

-- Снимок удалённого заказа: администратор открывает его и после удаления.
CREATE TABLE marking_deleted_files (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- Прежний id заказа (marking_files), его больше нет.
    file_id BIGINT NOT NULL,
    name TEXT NOT NULL,
    sheet TEXT NOT NULL DEFAULT '',
    client_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    client_name TEXT NOT NULL DEFAULT '',
    importer_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    importer_name TEXT NOT NULL DEFAULT '',
    author_name TEXT NOT NULL DEFAULT '',
    file_created_at timestamptz NOT NULL,
    sent_at timestamptz,
    row_count INT NOT NULL DEFAULT 0,
    code_count INT NOT NULL DEFAULT 0,
    -- Каким удалён: draft — черновик, moderation — на модерации, received — с полученными кодами.
    stage TEXT NOT NULL DEFAULT '',
    table_rows JSONB NOT NULL,
    -- NULL — кодов у заказа не было.
    writeoff_id BIGINT REFERENCES marking_writeoffs(id) ON DELETE SET NULL,
    deleted_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    deleted_by_name TEXT NOT NULL DEFAULT '',
    deleted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX marking_deleted_files_deleted_idx ON marking_deleted_files (deleted_at);

-- См. 000020_row_level_security: таблицы закрыты от Data API Supabase.
ALTER TABLE marking_writeoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE marking_written_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE marking_deleted_files ENABLE ROW LEVEL SECURITY;

-- Любое удаление кода — прямое или каскадом от удаления заказа — оставляет его в архиве. Код в передаче не удаляется
-- (marking_codes_keep_shipped, 000088, BEFORE DELETE) и сюда не доходит.
CREATE FUNCTION marking_codes_archive() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
    INSERT INTO public.marking_written_codes (file_id, source_row, code, issued_at)
    VALUES (OLD.file_id, OLD.source_row, OLD.code, OLD.issued_at);
    RETURN NULL;
END $$;
CREATE TRIGGER marking_codes_archive AFTER DELETE ON marking_codes FOR EACH ROW EXECUTE FUNCTION marking_codes_archive();
