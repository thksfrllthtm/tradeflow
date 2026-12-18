-- Внимание: частично решённые передачи не восстанавливаются. Передача со строками, принятыми при остальных ждущих,
-- остаётся sent, и её принятые коды снова считаются ждущими приёмки; коды отклонённых строк уже на складе клиента.
-- Принятая с отклонёнными строками остаётся accepted с кодами только принятых строк.
UPDATE marking_shipments s SET items = (
    SELECT COALESCE(jsonb_agg((e.item - 'status' - 'note' - 'decidedAt' - 'bySystem') ORDER BY e.n), '[]'::jsonb)
    FROM jsonb_array_elements(s.items) WITH ORDINALITY AS e(item, n))
WHERE jsonb_typeof(s.items) = 'array';
ALTER TABLE marking_codes DROP COLUMN cargo_accepted;
