DROP INDEX marking_shipments_request_key_idx;
ALTER TABLE marking_shipments DROP COLUMN cargo_deleted_name;
ALTER TABLE marking_shipments DROP COLUMN rejected_by_system;
ALTER TABLE marking_shipments DROP COLUMN request_key;
