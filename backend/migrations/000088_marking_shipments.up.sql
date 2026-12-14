-- Маркировки, склад клиента: роль «Карго» и передачи кодов карго. Заказ заканчивается выдачей кодов клиенту
-- (marks_opened_at из 000087); дальше коды живут сами: код без передачи — на складе клиента, в передаче — у карго
-- (sent — ждёт приёмки, accepted — принят). Отклонённая передача (rejected) возвращает коды на склад, её состав
-- остаётся в снимке items.
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('admin', 'invoicer', 'translator', 'broker', 'accountant', 'importer', 'moderator', 'client', 'cargo'));

-- Клиент и карго — без ON DELETE: при удалении сотрудника его передачи переходят к администратору, который удаляет
-- (repository.DeleteUser), как файлы маркировок; ждущие приёмки удаляемым карго (sent) перед этим отклоняются, их коды
-- возвращаются на склад клиента.
CREATE TABLE marking_shipments (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    client_id BIGINT NOT NULL REFERENCES users(id),
    cargo_id BIGINT NOT NULL REFERENCES users(id),
    status TEXT NOT NULL CHECK (status IN ('sent', 'accepted', 'rejected')),
    -- Причина отклонения; у остальных — пусто.
    note TEXT NOT NULL DEFAULT '',
    code_count INT NOT NULL,
    -- Снимок состава: [{"fileId","fileName","sourceRow","name","article","sizes","count"}].
    items JSONB NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    decided_at timestamptz
);
CREATE INDEX marking_shipments_client_idx ON marking_shipments (client_id);
CREATE INDEX marking_shipments_cargo_idx ON marking_shipments (cargo_id);

-- См. 000020_row_level_security: таблица закрыта от Data API Supabase.
ALTER TABLE marking_shipments ENABLE ROW LEVEL SECURITY;

-- Передача кода; NULL — код на складе клиента (если маркировки заказа открыты ему).
ALTER TABLE marking_codes ADD COLUMN shipment_id BIGINT REFERENCES marking_shipments(id);
CREATE INDEX marking_codes_shipment_idx ON marking_codes (shipment_id) WHERE shipment_id IS NOT NULL;

-- Код в передаче не удаляется ни прямым DELETE, ни каскадом от удаления заказа: смена статуса строки, удаление строки
-- или заказа, смена листа с такими кодами откатываются (repository.ErrMarkingCodesShipped).
CREATE FUNCTION marking_codes_keep_shipped() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
    IF OLD.shipment_id IS NOT NULL THEN
        RAISE EXCEPTION 'marking code is in a shipment' USING ERRCODE = 'MK001';
    END IF;
    RETURN OLD;
END $$;
CREATE TRIGGER marking_codes_keep_shipped BEFORE DELETE ON marking_codes FOR EACH ROW EXECUTE FUNCTION marking_codes_keep_shipped();
