-- Партия NTIN — обувь: сотрудник отмечает это при загрузке инвойса. У такой партии строка без GTIN в НКТ не
-- отправляется. У прежних партий — false.
ALTER TABLE nct_batches ADD COLUMN shoes BOOLEAN NOT NULL DEFAULT FALSE;
