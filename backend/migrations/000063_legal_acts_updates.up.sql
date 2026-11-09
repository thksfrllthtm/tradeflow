-- Обновление актов через администратора: недельная проверка (кнопка «Проверить сейчас» или внешний вызов по
-- расписанию) скачивает акты заново; изменившийся текст — новая редакция pending с разбором и сравнением с
-- действующей; активирует её только администратор.

-- Как разбирать перечень (measure_type, parse_from/parse_to, text_codes, сроки) — из реестра при загрузке: проверке
-- на сервере реестр-файл не нужен.
ALTER TABLE legal_acts ADD COLUMN parse_options JSONB NOT NULL DEFAULT '{}';

-- diff — сравнение с действующей редакцией: добавленные, удалённые и изменённые строки перечня и абзацы текста;
-- attention — почему редакцию надо проверить особенно внимательно (много новых кодов не из номенклатуры,
-- строк стало меньше больше чем на 30 %).
ALTER TABLE legal_act_revisions
    ADD COLUMN diff JSONB NOT NULL DEFAULT '{}',
    ADD COLUMN attention TEXT NOT NULL DEFAULT '';

-- Запуск проверки: сколько документов проверено, сколько изменилось и не скачалось, предупреждения
-- (API adilet не ответил или сменил формат, новый изменяющий акт не вошёл в сводную редакцию).
CREATE TABLE legal_acts_checks (
    id BIGSERIAL PRIMARY KEY,
    trigger VARCHAR(16) NOT NULL DEFAULT 'manual' CHECK (trigger IN ('manual', 'schedule')),
    user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
    checked INT NOT NULL DEFAULT 0,
    changed INT NOT NULL DEFAULT 0,
    failed INT NOT NULL DEFAULT 0,
    report JSONB NOT NULL DEFAULT '{}',
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ
);
CREATE INDEX legal_acts_checks_started_idx ON legal_acts_checks (started_at DESC);

-- Поиск новых изменяющих решений ЕЭК: последний просмотренный номер в серии (H26EK — решения Коллегии 2026 г.,
-- H26EV — Совета).
CREATE TABLE legal_acts_scan (
    series VARCHAR(16) PRIMARY KEY,
    last_number INT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- См. 000020_row_level_security: таблицы закрыты от Data API Supabase.
ALTER TABLE legal_acts_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_acts_scan ENABLE ROW LEVEL SECURITY;
