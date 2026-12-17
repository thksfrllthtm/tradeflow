-- Маркировки: роль «Поставщик» (supplier) — создатель заявок (завод, фабрика, магазин КНР). Возможности пока не открыты:
-- только вход, все разделы закрыты (sectionPrefixes в internal/http/middleware.go).
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('admin', 'invoicer', 'translator', 'broker', 'accountant', 'importer', 'moderator', 'client', 'cargo', 'supplier'));
