-- Маркировки: когда ждущую приёмки передачу изменил отправитель — клиент дослал или отозвал строки, логистика вернула
-- строки от импортёра (передача импортёру, 000090). NULL — не меняли; решения получателя время не меняют.
-- Недостача при приёмке — в снимке items, без колонок: "missing" (сколько кодов позиции не приехало) и "missingBoxes"
-- (коды коробок) у принятой позиции; code_count передачи остаётся отправленным числом.
ALTER TABLE marking_shipments ADD COLUMN changed_at timestamptz;
ALTER TABLE marking_importer_shipments ADD COLUMN changed_at timestamptz;
