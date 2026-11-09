DROP TABLE IF EXISTS documents_comparison;
DROP INDEX IF EXISTS tnved_code_documents_source_idx;
ALTER TABLE tnved_code_documents DROP COLUMN IF EXISTS source;
