DROP INDEX IF EXISTS legal_acts_adilet_code_idx;
ALTER TABLE legal_acts DROP CONSTRAINT IF EXISTS legal_acts_registry_code_key;
DELETE FROM legal_acts a USING legal_acts b WHERE a.adilet_code = b.adilet_code AND a.id > b.id;
ALTER TABLE legal_acts ADD CONSTRAINT legal_acts_adilet_code_key UNIQUE (adilet_code);
