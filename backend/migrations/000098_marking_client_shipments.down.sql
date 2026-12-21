-- Коды ждущих накладных остаются с handover_id — по прежним правилам (000092) они уже у клиента.
DROP INDEX marking_codes_client_shipment_idx;
ALTER TABLE marking_codes DROP CONSTRAINT marking_codes_client_shipment_check;
ALTER TABLE marking_codes DROP COLUMN client_shipment_id;
DROP TABLE marking_client_shipments;
