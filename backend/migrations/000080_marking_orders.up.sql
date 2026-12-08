-- Маркировки: список заказов. Клиент заказа ('' — не указан, у старых заказов пусто) и счётчики строк по этапам:
-- checked_count — проверено программой (проверку запускали, в строке нет вопросов и неразобранных замечаний, строку не
-- правили после проверки); checked_rows — отпечатки строк на момент последней проверки {"<sourceRow>":"<хеш>"}, NULL —
-- проверка была до появления отпечатков (или её не было). sent_count, processing_count, received_count — строк
-- отправлено на модерацию, на обработке системой, маркировки получены: источника данных пока нет, никто их не пишет,
-- у всех 0.
ALTER TABLE marking_files
    ADD COLUMN client TEXT NOT NULL DEFAULT '',
    ADD COLUMN checked_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN checked_rows JSONB,
    ADD COLUMN sent_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN processing_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN received_count INTEGER NOT NULL DEFAULT 0;

-- Проверенные заказы: строки без вопросов минус строки с неразобранными замечаниями (разные номера из remarks[*].rows).
-- remarks не массив, у замечания нет rows или rows не массив — такие замечания строк не вычитают.
UPDATE marking_files f
SET checked_count = GREATEST(f.ready_count - (
    SELECT count(DISTINCT n.value)
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(f.remarks) = 'array' THEN f.remarks ELSE '[]'::jsonb END) AS r(value)
    CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(r.value -> 'rows') = 'array' THEN r.value -> 'rows' ELSE '[]'::jsonb END) AS n(value)
), 0)
WHERE f.checked_at IS NOT NULL;
