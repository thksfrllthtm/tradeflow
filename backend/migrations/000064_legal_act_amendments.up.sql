-- Изменяющие решения ЕЭК, найденные проверкой: показываются администратору в каждой проверке, пока сводная
-- редакция акта не станет новее изменения (или администратор не отметит, что учёл его).
CREATE TABLE legal_act_amendments (
    amending_code VARCHAR(32) NOT NULL,
    act_id BIGINT NOT NULL REFERENCES legal_acts(id) ON DELETE CASCADE,
    amending_title TEXT NOT NULL DEFAULT '',
    amending_date DATE,
    found_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at TIMESTAMPTZ,
    PRIMARY KEY (amending_code, act_id)
);

-- См. 000020_row_level_security: таблица закрыта от Data API Supabase.
ALTER TABLE legal_act_amendments ENABLE ROW LEVEL SECURITY;
