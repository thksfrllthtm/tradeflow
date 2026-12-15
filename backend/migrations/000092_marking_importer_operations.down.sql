DROP INDEX marking_codes_handover_idx;
DROP INDEX marking_codes_circulation_idx;
ALTER TABLE marking_codes DROP CONSTRAINT marking_codes_handover_check;
ALTER TABLE marking_codes DROP CONSTRAINT marking_codes_circulation_check;
ALTER TABLE marking_codes DROP COLUMN handover_id;
ALTER TABLE marking_codes DROP COLUMN circulation_id;
DROP TABLE marking_importer_operations;
