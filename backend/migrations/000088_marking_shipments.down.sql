DROP TRIGGER marking_codes_keep_shipped ON marking_codes;
DROP FUNCTION marking_codes_keep_shipped();
ALTER TABLE marking_codes DROP COLUMN shipment_id;
DROP TABLE marking_shipments;

ALTER TABLE users DROP CONSTRAINT users_role_check;
UPDATE users SET role = 'client' WHERE role = 'cargo';
ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('admin', 'invoicer', 'translator', 'broker', 'accountant', 'importer', 'moderator', 'client'));
