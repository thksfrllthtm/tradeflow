-- Маркировки: приёмка передачи логистикой по строкам. Каждая позиция передачи (строка заказа, её коды целиком)
-- принимается или отклоняется отдельно, решение окончательное. Код у логистики — cargo_accepted (строка принята), а не
-- статус всей передачи: принятые строки можно отправлять импортёру, пока остальные ждут. Отклонённая строка, как и
-- раньше отклонённая передача, возвращает коды на склад клиента (shipment_id NULL).
ALTER TABLE marking_codes ADD COLUMN cargo_accepted BOOLEAN NOT NULL DEFAULT false;
UPDATE marking_codes c SET cargo_accepted = true
FROM marking_shipments s
WHERE s.id = c.shipment_id AND s.status = 'accepted';

-- Решение по строке — в снимке items: "status" (sent, accepted, rejected), "note" (причина отказа, у остальных — пусто),
-- "decidedAt" (время решения или null), "bySystem" (строку отклонила система). У прежних передач — по решению всей
-- передачи. Статус передачи — из строк: sent, пока есть ждущие; затем accepted, если принята хоть одна, иначе rejected.
UPDATE marking_shipments s SET items = (
    SELECT COALESCE(jsonb_agg(e.item || jsonb_build_object(
            'status', s.status,
            'note', CASE WHEN s.status = 'rejected' THEN s.note ELSE '' END,
            'decidedAt', to_jsonb(s.decided_at),
            'bySystem', s.status = 'rejected' AND s.rejected_by_system) ORDER BY e.n), '[]'::jsonb)
    FROM jsonb_array_elements(s.items) WITH ORDINALITY AS e(item, n))
WHERE jsonb_typeof(s.items) = 'array';
