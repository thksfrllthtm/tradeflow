-- Маркировки, уведомления: колокольчик в шапке сайта. Строка — одно уведомление одному получателю; тексты готовые, чтобы
-- список не зависел от того, что стало с заказом и накладной потом.

CREATE TABLE marking_notifications (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- Получатель; удалён — его уведомления не нужны никому.
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- Код события (marking.Notice…): по нему сайт решает, куда ведёт ссылка.
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    -- Заказ, к которому ведёт ссылка; NULL — нет.
    file_id BIGINT REFERENCES marking_files(id) ON DELETE CASCADE,
    -- Накладная (чья — по kind). Без внешнего ключа: накладные в разных таблицах, а отозванная целиком удаляется.
    bill_id BIGINT,
    created_at timestamptz NOT NULL DEFAULT now(),
    -- NULL — не прочитано.
    read_at timestamptz
);
CREATE INDEX marking_notifications_user_idx ON marking_notifications (user_id, id DESC);
-- Удаление заказа стирает его уведомления каскадом: без индекса — просмотр всей таблицы.
CREATE INDEX marking_notifications_file_idx ON marking_notifications (file_id) WHERE file_id IS NOT NULL;

-- См. 000020_row_level_security: таблица закрыта от Data API Supabase.
ALTER TABLE marking_notifications ENABLE ROW LEVEL SECURITY;
