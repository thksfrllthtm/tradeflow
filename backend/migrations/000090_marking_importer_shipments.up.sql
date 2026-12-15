-- Маркировки, склад карго: передачи кодов от карго импортёру — следующий шаг после передач клиент → карго (000088).
-- Код у карго — в принятой им передаче клиента (marking_shipments.status = 'accepted'); дальше у кода своё место у
-- карго: без передачи импортёру (importer_shipment_id NULL) — на складе карго, в передаче sent — ждёт приёмки
-- импортёром, в accepted — у импортёра. Отклонённая (rejected) возвращает коды карго, её состав остаётся в снимке items.
-- Отдельная таблица, а не новые строки marking_shipments: у шагов разные стороны (клиент → карго, карго → импортёр) и
-- разные правила при удалении сотрудника, работающий шаг клиент → карго не меняется.

-- Карго и импортёр — без ON DELETE, как в 000088: при удалении сотрудника его передачи переходят к администратору,
-- который удаляет (repository.DeleteUser); ждущие приёмки удаляемым импортёром (sent) перед этим отклоняются системой,
-- их коды возвращаются к карго.
CREATE TABLE marking_importer_shipments (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    cargo_id BIGINT NOT NULL REFERENCES users(id),
    importer_id BIGINT NOT NULL REFERENCES users(id),
    status TEXT NOT NULL CHECK (status IN ('sent', 'accepted', 'rejected')),
    -- Причина отклонения; у остальных — пусто.
    note TEXT NOT NULL DEFAULT '',
    -- Отклонила система (импортёр удалён, заблокирован или сменил роль), а не сам импортёр.
    rejected_by_system BOOLEAN NOT NULL DEFAULT false,
    code_count INT NOT NULL,
    -- Снимок состава — как у marking_shipments: [{"fileId","fileName","sourceRow","name","article","sizes","count"}].
    items JSONB NOT NULL,
    -- Ключ запроса от страницы карго — один на нажатие «Отправить», как marking_shipments.request_key (000089);
    -- запрос без ключа — NULL.
    request_key TEXT,
    -- Имя (или email) удалённого карго и удалённого импортёра; NULL — не удалён. cargo_id и importer_id после удаления
    -- указывают на администратора-наследника, как marking_shipments.cargo_deleted_name (000089).
    cargo_deleted_name TEXT,
    importer_deleted_name TEXT,
    created_at timestamptz NOT NULL DEFAULT now(),
    decided_at timestamptz
);
CREATE INDEX marking_importer_shipments_cargo_idx ON marking_importer_shipments (cargo_id);
CREATE INDEX marking_importer_shipments_importer_idx ON marking_importer_shipments (importer_id);
CREATE UNIQUE INDEX marking_importer_shipments_request_key_idx ON marking_importer_shipments (cargo_id, request_key) WHERE request_key IS NOT NULL;

-- См. 000020_row_level_security: таблица закрыта от Data API Supabase.
ALTER TABLE marking_importer_shipments ENABLE ROW LEVEL SECURITY;

-- Передача кода импортёру; NULL — код у карго (если он в принятой передаче клиента) или ещё не у карго. Код в передаче
-- импортёру всегда и в передаче клиента (CHECK): отклонение передачи клиента обнуляет shipment_id только у передач
-- sent, а импортёру уходят коды только принятых. Поэтому триггер marking_codes_keep_shipped (000088, проверяет
-- shipment_id) защищает от удаления и коды в передачах импортёру — менять его не нужно.
ALTER TABLE marking_codes ADD COLUMN importer_shipment_id BIGINT REFERENCES marking_importer_shipments(id);
ALTER TABLE marking_codes ADD CONSTRAINT marking_codes_importer_shipment_check CHECK (importer_shipment_id IS NULL OR shipment_id IS NOT NULL) NOT VALID; -- колонка только что добавлена и вся NULL: старые строки не перепроверяются, новые — проверяются
CREATE INDEX marking_codes_importer_shipment_idx ON marking_codes (importer_shipment_id) WHERE importer_shipment_id IS NOT NULL;
