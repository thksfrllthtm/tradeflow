-- Когда сотрудник нажал «Заполнить по правилу» (столбцы правила маркировок считаются только после этого); NULL — не нажимал.
-- У существующих заказов правило уже считалось само — отметка ставится всем, в них ничего не меняется.
ALTER TABLE marking_files ADD COLUMN rules_applied_at timestamptz;
UPDATE marking_files SET rules_applied_at = now();
