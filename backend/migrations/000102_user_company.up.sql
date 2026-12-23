-- Компания импортёра: в «Маркировках» показывается вместо имени сотрудника; пусто — показывается имя.
ALTER TABLE users ADD COLUMN company VARCHAR(120) NOT NULL DEFAULT '';
