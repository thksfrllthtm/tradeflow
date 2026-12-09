-- Импортер, взявший заказ маркировок в работу (или закреплённый администратором); NULL — никто.
ALTER TABLE marking_files ADD COLUMN assignee_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
