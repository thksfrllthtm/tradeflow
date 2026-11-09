DROP INDEX IF EXISTS measure_items_suggested_codes_idx;
ALTER TABLE measure_items DROP COLUMN IF EXISTS suggestion_status, DROP COLUMN IF EXISTS suggestion_source, DROP COLUMN IF EXISTS suggested_codes;
