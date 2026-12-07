-- Роль «Модератор»: права инвойсера плюс «Маркировки» (свои файлы).
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('admin', 'invoicer', 'translator', 'broker', 'accountant', 'marker', 'moderator'));
