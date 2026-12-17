-- Маркировки: клиент заказа — аккаунт с ролью «Клиент», выбирается при создании (у клиента — он сам). Удаление клиента
-- обнуляет ссылку. Колонка client (TEXT, 000080) не используется и не трогается.
ALTER TABLE marking_files ADD COLUMN client_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX marking_files_client_id_idx ON marking_files (client_id);

-- Старые заказы клиентов — их клиент он сам; заказы остальных остаются без клиента.
UPDATE marking_files f SET client_id = f.created_by FROM users u WHERE u.id = f.created_by AND u.role = 'client';
