-- Маркировки, склад импортёра: ввод кодов в оборот и передача клиенту — шаги после передач карго → импортёр (000090).
-- Код у импортёра — в принятой им передаче от карго (marking_importer_shipments.status = 'accepted'); дальше у кода
-- своё место у импортёра: без операций (circulation_id NULL) — принят, введён в оборот (circulation_id есть, handover_id
-- NULL), передан клиенту — владельцу заказа (handover_id есть). Ввод в оборот — имитация: только отметка операцией, без
-- ISMET. Передать клиенту можно только введённые в оборот коды; клиент их не принимает — сразу «передано», поэтому у
-- операции нет статуса и решения. Одна таблица на оба шага: у них одна сторона (импортёр) и одинаковые правила.

-- Импортёр — без ON DELETE, как в 000090: при удалении сотрудника его операции переходят к администратору, который
-- удаляет (repository.DeleteUser), имя удалённого сохраняется в importer_deleted_name.
CREATE TABLE marking_importer_operations (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    importer_id BIGINT NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL CHECK (kind IN ('circulate', 'handover')),
    code_count INT NOT NULL,
    -- Снимок состава — как у marking_importer_shipments: [{"fileId","fileName","sourceRow","name","article","sizes","count"}].
    items JSONB NOT NULL,
    -- Ключ запроса от страницы импортёра — один на нажатие, свой у каждого шага (kind); запрос без ключа — NULL.
    request_key TEXT,
    -- Имя (или email) удалённого импортёра; NULL — не удалён. importer_id после удаления указывает на
    -- администратора-наследника, как marking_importer_shipments.importer_deleted_name (000090).
    importer_deleted_name TEXT,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX marking_importer_operations_importer_idx ON marking_importer_operations (importer_id);
CREATE UNIQUE INDEX marking_importer_operations_request_key_idx ON marking_importer_operations (importer_id, kind, request_key) WHERE request_key IS NOT NULL;

-- См. 000020_row_level_security: таблица закрыта от Data API Supabase.
ALTER TABLE marking_importer_operations ENABLE ROW LEVEL SECURITY;

-- Ввод в оборот и передача клиенту; NULL — шага ещё не было. В оборот — только код в передаче импортёру, клиенту —
-- только введённый в оборот (CHECK). Код в передаче импортёру всегда в передаче клиента (000090), поэтому триггер
-- marking_codes_keep_shipped (000088) защищает от удаления и эти коды — менять его не нужно.
ALTER TABLE marking_codes ADD COLUMN circulation_id BIGINT REFERENCES marking_importer_operations(id);
ALTER TABLE marking_codes ADD COLUMN handover_id BIGINT REFERENCES marking_importer_operations(id);
-- Колонки только что добавлены и все NULL: старые строки не перепроверяются (NOT VALID), новые — проверяются.
ALTER TABLE marking_codes ADD CONSTRAINT marking_codes_circulation_check CHECK (circulation_id IS NULL OR importer_shipment_id IS NOT NULL) NOT VALID;
ALTER TABLE marking_codes ADD CONSTRAINT marking_codes_handover_check CHECK (handover_id IS NULL OR circulation_id IS NOT NULL) NOT VALID;
CREATE INDEX marking_codes_circulation_idx ON marking_codes (circulation_id) WHERE circulation_id IS NOT NULL;
CREATE INDEX marking_codes_handover_idx ON marking_codes (handover_id) WHERE handover_id IS NOT NULL;
