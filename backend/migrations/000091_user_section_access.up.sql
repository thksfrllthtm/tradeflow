-- Разделы сотрудника поверх роли: {"раздел": true|false}; ключа нет — доступ по роли.
ALTER TABLE users ADD COLUMN section_access jsonb NOT NULL DEFAULT '{}'::jsonb
    CONSTRAINT users_section_access_object CHECK (jsonb_typeof(section_access) = 'object');
