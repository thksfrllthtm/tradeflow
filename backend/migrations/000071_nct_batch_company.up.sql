-- Компания партии NTIN: заявки партии отправляются с ключом НКТ этой компании (NCT_API_KEY_<компания>).
-- До этого ключ был один — компании «357», поэтому прежние партии — её.
ALTER TABLE nct_batches ADD COLUMN company VARCHAR(64) NOT NULL DEFAULT '357';
ALTER TABLE nct_batches ALTER COLUMN company DROP DEFAULT;
