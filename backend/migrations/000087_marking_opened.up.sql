-- Когда сотрудник нажал «Открыть клиенту»: до этого клиент полученные маркировки не видит; NULL — закрыто.
-- Существующие заказы остаются закрытыми.
ALTER TABLE marking_files ADD COLUMN marks_opened_at timestamptz;
