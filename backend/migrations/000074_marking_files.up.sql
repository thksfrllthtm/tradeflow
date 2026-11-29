-- Маркировки: загруженные файлы поставщиков. Таблица файла целиком — одним jsonb (строки со всеми ячейками), у строк
-- нет своей жизни; рядом — счётчики для списка, чтобы список не читал jsonb. Исходный Excel — в Cloudflare R2 под
-- ключом source_key (marking/…); '' — не хранится (R2 не настроен или запись не удалась).
CREATE TABLE marking_files (
    id BIGSERIAL PRIMARY KEY,
    -- Имя загруженного файла с расширением.
    name TEXT NOT NULL CHECK (btrim(name) <> ''),
    -- Листы книги и выбранный лист.
    sheets JSONB NOT NULL DEFAULT '[]',
    sheet TEXT NOT NULL DEFAULT '',
    -- Строки таблицы: [{"sourceRow":5,"cells":{"brand":{"source","value","status",…},…}}].
    table_rows JSONB NOT NULL DEFAULT '[]',
    -- Строк; строк без ячеек «ask»; ячеек «ask».
    row_count INTEGER NOT NULL DEFAULT 0,
    ready_count INTEGER NOT NULL DEFAULT 0,
    ask_count INTEGER NOT NULL DEFAULT 0,
    -- Последняя проверка: неразобранные замечания, их число, сколько сочетаний проверено, итог ИИ
    -- ({"used":[…],"error":"…"}); checked_at NULL — проверку не запускали.
    remarks JSONB NOT NULL DEFAULT '[]',
    remark_count INTEGER NOT NULL DEFAULT 0,
    check_count INTEGER NOT NULL DEFAULT 0,
    check_ai JSONB NOT NULL DEFAULT '{}',
    checked_at TIMESTAMPTZ,
    -- Когда выгрузили (скачали Excel или скопировали для сайта); NULL — не выгружали.
    exported_at TIMESTAMPTZ,
    source_key TEXT NOT NULL DEFAULT '',
    created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX marking_files_created_idx ON marking_files (created_at DESC);

-- См. 000020_row_level_security: таблица закрыта от Data API Supabase.
ALTER TABLE marking_files ENABLE ROW LEVEL SECURITY;
