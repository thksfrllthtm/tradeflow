ALTER TABLE users DROP CONSTRAINT users_role_check;
UPDATE users SET role = 'marker' WHERE role IN ('importer', 'client');
ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('admin', 'invoicer', 'translator', 'broker', 'accountant', 'marker', 'moderator'));
