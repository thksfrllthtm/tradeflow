-- Маркировки: правка строки заказа, отправленного на модерацию. edit_asked_count — строк, изменить которые просит
-- владелец, edit_open_count — строк, которые импортёр ему открыл (по table_rows: "edit": "asked" и "open").
-- rows_asked, rows_note — просьба добавить строки: сколько просит владелец (0 — не просит) и причина отказа.
ALTER TABLE marking_files
    ADD COLUMN edit_asked_count INT NOT NULL DEFAULT 0,
    ADD COLUMN edit_open_count INT NOT NULL DEFAULT 0,
    ADD COLUMN rows_asked INT NOT NULL DEFAULT 0,
    ADD COLUMN rows_note TEXT NOT NULL DEFAULT '';
