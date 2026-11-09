-- Разбор расхождений «нужно у справки tnved, нет у локальной базы»: администратор отмечает, кто ошибся. По этим
-- отметкам считается готовность к переезду на локальную базу (≥100 полных сравнений и 0 ошибок локальной базы).
CREATE TABLE documents_comparison_reviews (
    comparison_id BIGINT NOT NULL REFERENCES documents_comparison(id) ON DELETE CASCADE,
    difference_key TEXT NOT NULL,
    verdict VARCHAR(16) NOT NULL CHECK (verdict IN ('local_wrong', 'tnved_wrong')),
    user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (comparison_id, difference_key)
);

-- См. 000020_row_level_security: таблица закрыта от Data API Supabase.
ALTER TABLE documents_comparison_reviews ENABLE ROW LEVEL SECURITY;
