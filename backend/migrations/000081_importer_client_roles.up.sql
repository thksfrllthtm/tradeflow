-- Роль «Маркировщик» переименована в «Импортер»; новая роль «Клиент» — только «Маркировки», свои заказы.
ALTER TABLE users DROP CONSTRAINT users_role_check;
UPDATE users SET role = 'importer' WHERE role = 'marker';
ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('admin', 'invoicer', 'translator', 'broker', 'accountant', 'importer', 'moderator', 'client'));
