-- Файл заказа ещё разбирает ИИ в фоне: пока true, заказ не изменить. Перезапуск сервера флаг снимает.
ALTER TABLE marking_files ADD COLUMN parsing BOOLEAN NOT NULL DEFAULT false;
