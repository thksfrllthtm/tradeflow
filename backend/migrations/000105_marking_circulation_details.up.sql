-- Маркировки: данные окна «Ввести в оборот» у операции импортёра — декларация на товары, документ соответствия, товары по
-- строкам (marking.CirculationDetails). Только сохраняются, в ISMET не отправляются. NULL — операции до появления окна и
-- передачи клиенту.
ALTER TABLE marking_importer_operations ADD COLUMN details JSONB;
