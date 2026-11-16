-- Роли «Брокер» (права инвойсера и раздел «Переводчик») и «Бухгалтер» (права инвойсера).
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('admin', 'invoicer', 'translator', 'broker', 'accountant'));
