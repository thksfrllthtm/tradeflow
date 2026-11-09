-- Коды прошлых редакций ТН ВЭД в перечнях (needs_review): программа предлагает новые коды по справочнику
-- соответствия кодов ЕЭК, применяет их администратор. Пока не подтверждено — строка находится и по новому
-- коду, но только как «возможно» с пометкой «код прошлой редакции».
ALTER TABLE measure_items
    ADD COLUMN suggested_codes TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN suggestion_source TEXT NOT NULL DEFAULT '',
    ADD COLUMN suggestion_status VARCHAR(16) NOT NULL DEFAULT ''
        CHECK (suggestion_status IN ('', 'proposed', 'approved', 'rejected'));
CREATE INDEX measure_items_suggested_codes_idx ON measure_items USING GIN (suggested_codes);
