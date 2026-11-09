DROP TABLE IF EXISTS legal_acts_scan;
DROP TABLE IF EXISTS legal_acts_checks;
ALTER TABLE legal_act_revisions DROP COLUMN IF EXISTS attention, DROP COLUMN IF EXISTS diff;
ALTER TABLE legal_acts DROP COLUMN IF EXISTS parse_options;
