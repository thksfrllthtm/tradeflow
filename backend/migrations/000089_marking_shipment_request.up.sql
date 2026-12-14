-- Маркировки, склад клиента: ключ запроса передачи, признак «отклонено системой» и имя удалённого карго (передачи —
-- 000088).
-- Старые передачи задним числом не заполняются: разделом ещё не пользуются.

-- Ключ запроса от страницы склада — один на нажатие «Отправить»: повтор того же запроса (обрыв связи, двойное нажатие)
-- находит уже созданную передачу, а не создаёт вторую (repository.CreateMarkingShipment). Уникален в пределах клиента;
-- запрос без ключа — NULL.
ALTER TABLE marking_shipments ADD COLUMN request_key TEXT;
CREATE UNIQUE INDEX marking_shipments_request_key_idx ON marking_shipments (client_id, request_key) WHERE request_key IS NOT NULL;

-- Передачу отклонила система — карго удалён, заблокирован или сменил роль (repository.rejectCargoShipments), а не сам карго.
ALTER TABLE marking_shipments ADD COLUMN rejected_by_system BOOLEAN NOT NULL DEFAULT false;

-- Имя (или email) удалённого карго передачи; NULL — карго не удалён. cargo_id после удаления указывает на
-- администратора-наследника (repository.DeleteUser), его имя и id клиенту не показываются — клиент видит сохранённое имя
-- («Имя (удалён)»). Заполняется один раз: удаление самого наследника его не перезаписывает.
ALTER TABLE marking_shipments ADD COLUMN cargo_deleted_name TEXT;
