-- Маркировки, этап 3: коды маркировки строк заказа (пока имитация: выдаёт сервер, а не m-ark.asia) и счётчик
-- отклонённых строк. Статус строки (на обработке, получено, отклонено) и число её кодов — в marking_files.table_rows,
-- сами коды — здесь, по номеру строки файла (source_row).
CREATE TABLE marking_codes (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    file_id BIGINT NOT NULL REFERENCES marking_files(id) ON DELETE CASCADE,
    source_row INT NOT NULL,
    code TEXT NOT NULL UNIQUE
);
CREATE INDEX marking_codes_file_row_idx ON marking_codes (file_id, source_row);

-- См. 000020_row_level_security: таблица закрыта от Data API Supabase.
ALTER TABLE marking_codes ENABLE ROW LEVEL SECURITY;

-- Строк, отклонённых при выдаче кодов (на обработке и получено — processing_count, received_count из 000080).
ALTER TABLE marking_files ADD COLUMN rejected_count INT NOT NULL DEFAULT 0;
