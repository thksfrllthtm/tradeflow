-- Когда заказ маркировок вернули с модерации на доработку; NULL — не возвращали или отправлен снова.
ALTER TABLE marking_files ADD COLUMN returned_at TIMESTAMPTZ;
