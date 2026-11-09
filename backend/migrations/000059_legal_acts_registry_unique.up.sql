-- Один документ adilet входит в несколько записей реестра (правила МПС V2000020907 — у криптосредств,
-- драгметаллов и ядов): акт уникален в паре «запись реестра + код», а не по коду.
ALTER TABLE legal_acts DROP CONSTRAINT legal_acts_adilet_code_key;
ALTER TABLE legal_acts ADD CONSTRAINT legal_acts_registry_code_key UNIQUE (registry_id, adilet_code);
CREATE INDEX legal_acts_adilet_code_idx ON legal_acts (adilet_code);
