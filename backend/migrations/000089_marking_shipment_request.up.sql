-- Маркировки, склад клиента: ключ запроса передачи и признаки «отклонено системой», «карго удалён» (передачи — 000088).
-- Старые передачи задним числом не заполняются: разделом ещё не пользуются.

-- Ключ запроса от страницы склада — один на нажатие «Отправить»: повтор того же запроса (обрыв связи, двойное нажатие)
-- находит уже созданную передачу, а не создаёт вторую (repository.CreateMarkingShipment). Уникален в пределах клиента;
-- запрос без ключа — NULL.
ALTER TABLE marking_shipments ADD COLUMN request_key TEXT;
CREATE UNIQUE INDEX marking_shipments_request_key_idx ON marking_shipments (client_id, request_key) WHERE request_key IS NOT NULL;

-- Передачу отклонила система — карго удалён, заблокирован или сменил роль (repository.rejectCargoShipments), а не сам карго.
ALTER TABLE marking_shipments ADD COLUMN rejected_by_system BOOLEAN NOT NULL DEFAULT false;

-- Карго передачи удалён: cargo_id после удаления указывает на администратора-наследника (repository.DeleteUser), его имя
-- клиенту не показывается.
ALTER TABLE marking_shipments ADD COLUMN cargo_deleted BOOLEAN NOT NULL DEFAULT false;
