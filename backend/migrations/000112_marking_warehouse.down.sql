DROP TRIGGER marking_codes_archive ON marking_codes;
DROP FUNCTION marking_codes_archive();
DROP TABLE marking_deleted_files;
DROP TABLE marking_written_codes;
DROP TABLE marking_writeoffs;
ALTER TABLE marking_shipments DROP COLUMN client_deleted_name;
ALTER TABLE marking_files DROP COLUMN rows_asked_at;
ALTER TABLE marking_files DROP COLUMN sent_at;
ALTER TABLE marking_codes DROP COLUMN issued_at;
