-- Маркировки, приёмка клиентом: «Передать клиенту» (операция handover, 000092) больше не значит «у клиента» — создаётся
-- накладная клиенту, и коды у него только после приёмки. Код без передачи клиенту (handover_id NULL) — у импортёра в
-- обороте; с handover_id без накладной (client_shipment_id NULL) — у клиента: так остаются все переданные до этой
-- миграции и коды заказов, где принимать некому (клиент не указан, удалён или отключён); в накладной sent — ждёт
-- приёмки, в accepted — у клиента. Отказ, недостача и отзыв обнуляют обе колонки: код снова у импортёра в обороте.
-- Накладная — на каждого клиента своя: в одной операции бывают заказы разных клиентов.

-- Импортёр и клиент — без ON DELETE, как в 000090: при удалении сотрудника его накладные переходят к администратору,
-- который удаляет (repository.DeleteUser); ждущие приёмки удаляемым клиентом (sent) перед этим отклоняются системой, их
-- коды возвращаются импортёру. Клиент — указанный в заказе (marking_files.client_id), а не создатель заказа.
CREATE TABLE marking_client_shipments (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- Операция handover, которой переданы коды; ключ запроса (защита от повтора) — у неё.
    operation_id BIGINT NOT NULL REFERENCES marking_importer_operations(id),
    importer_id BIGINT NOT NULL REFERENCES users(id),
    client_id BIGINT NOT NULL REFERENCES users(id),
    status TEXT NOT NULL CHECK (status IN ('sent', 'accepted', 'rejected')),
    -- Причина отклонения; у остальных — пусто.
    note TEXT NOT NULL DEFAULT '',
    -- Отклонила система (клиент удалён, отключён или сменил роль), а не сам клиент.
    rejected_by_system BOOLEAN NOT NULL DEFAULT false,
    code_count INT NOT NULL,
    -- Снимок состава — как у marking_importer_shipments, с решением по позициям у принятой с недостачей (000097).
    items JSONB NOT NULL,
    -- Имя (или email) удалённого импортёра и удалённого клиента; NULL — не удалён. importer_id и client_id после удаления
    -- указывают на администратора-наследника, как в marking_importer_shipments (000090).
    importer_deleted_name TEXT,
    client_deleted_name TEXT,
    created_at timestamptz NOT NULL DEFAULT now(),
    decided_at timestamptz
);
CREATE INDEX marking_client_shipments_importer_idx ON marking_client_shipments (importer_id);
CREATE INDEX marking_client_shipments_client_idx ON marking_client_shipments (client_id);

-- См. 000020_row_level_security: таблица закрыта от Data API Supabase.
ALTER TABLE marking_client_shipments ENABLE ROW LEVEL SECURITY;

-- Накладная клиенту — только у переданного кода (CHECK); колонка только что добавлена и вся NULL: старые строки не
-- перепроверяются (NOT VALID), новые — проверяются.
ALTER TABLE marking_codes ADD COLUMN client_shipment_id BIGINT REFERENCES marking_client_shipments(id);
ALTER TABLE marking_codes ADD CONSTRAINT marking_codes_client_shipment_check CHECK (client_shipment_id IS NULL OR handover_id IS NOT NULL) NOT VALID;
CREATE INDEX marking_codes_client_shipment_idx ON marking_codes (client_shipment_id) WHERE client_shipment_id IS NOT NULL;
