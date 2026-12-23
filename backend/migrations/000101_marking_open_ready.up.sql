-- Маркировки открываются клиенту сами, кнопки «Открыть клиенту» больше нет: открыть заказы, которые уже готовы. Условие —
-- как markingMarksReady (internal/repository/marking.go): у каждой строки есть маркировка или отказ и хоть одна маркировка;
-- заказ клиента или поставщика — на модерации; заказ сотрудника — с клиентом (роль client) и не возвращённый на доработку.
-- updated_at не меняется: открытие — не правка заказа. Повторный запуск ничего не меняет.
UPDATE marking_files f SET marks_opened_at = now()
WHERE f.marks_opened_at IS NULL AND f.received_count > 0 AND f.received_count + f.rejected_count = f.row_count
    AND CASE WHEN EXISTS (SELECT 1 FROM users o WHERE o.id = f.created_by AND o.role IN ('client', 'supplier')) THEN f.sent_count > 0
        ELSE EXISTS (SELECT 1 FROM users c WHERE c.id = f.client_id AND c.role = 'client') AND (f.sent_count > 0 OR f.returned_at IS NULL) END;
