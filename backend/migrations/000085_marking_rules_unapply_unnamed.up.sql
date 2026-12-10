-- Миграция 000084 поставила отметку «правило применено» всем существующим заказам, но почти у всех «Наименование»
-- пустое: вопросы по столбцам правила показывались раньше наименований. Отметка снимается у заказов, где наименование
-- пусто хотя бы в одной строке: они идут обычным ходом — наименования, затем «Заполнить по правилу». Вписанное в
-- столбцы правила руками остаётся в таблице заказа. Заказы с наименованием во всех строках не меняются.
-- CASE — чтобы jsonb_array_elements не получил не-массив (порядок вычисления условий в WHERE не гарантирован).
UPDATE marking_files AS f
SET rules_applied_at = NULL
WHERE f.rules_applied_at IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(f.table_rows) = 'array' THEN f.table_rows ELSE '[]'::jsonb END) AS r
    WHERE btrim(coalesce(r -> 'cells' -> 'name' ->> 'value', '')) = ''
  );
