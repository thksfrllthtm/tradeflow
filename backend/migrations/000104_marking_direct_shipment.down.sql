-- Накладные без логистики остаются обычными: логистика в них — сам импортёр.
ALTER TABLE marking_shipments DROP COLUMN direct_id;
