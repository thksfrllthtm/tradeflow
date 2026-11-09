DROP TABLE IF EXISTS measure_items;
ALTER TABLE IF EXISTS legal_acts DROP CONSTRAINT IF EXISTS legal_acts_active_revision_fk;
DROP TABLE IF EXISTS legal_act_revisions;
DROP TABLE IF EXISTS legal_acts;
