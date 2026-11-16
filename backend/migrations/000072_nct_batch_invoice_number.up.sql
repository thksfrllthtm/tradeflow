-- Название инвойса партии NTIN: сотрудник вводит его при загрузке инвойса (обязательно), оно — заголовок партии.
-- У прежних партий — пусто (заголовок — имя файла).
ALTER TABLE nct_batches ADD COLUMN invoice_number VARCHAR(100) NOT NULL DEFAULT '';
ALTER TABLE nct_batches ALTER COLUMN invoice_number DROP DEFAULT;
