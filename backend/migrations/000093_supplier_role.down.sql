-- Поставщикам нужна роль из прежнего списка: ближе всего «Клиент» (тоже создаёт заказы), но клиенту открыты
-- «Маркировки», а поставщику ничего, поэтому заодно блокируем их (сессии заблокированных не действуют) — откат не
-- открывает доступа; разблокирует администратор.
ALTER TABLE users DROP CONSTRAINT users_role_check;
UPDATE users SET role = 'client', disabled_at = COALESCE(disabled_at, now()) WHERE role = 'supplier';
ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('admin', 'invoicer', 'translator', 'broker', 'accountant', 'importer', 'moderator', 'client', 'cargo'));
