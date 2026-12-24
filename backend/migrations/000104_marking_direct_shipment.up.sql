-- Маркировки, отправка без логистики: импортёр передаёт коды своего заказа сразу себе в приёмку. Код проходит те же шаги
-- записями (передача логистике и передача импортёру — обе сразу приняты, cargo_id обеих — сам импортёр): по shipment_id и
-- importer_shipment_id считаются этапы, склады и защита кодов от удаления (000088, 000090, 000092).
-- direct_id — его накладная в «Приёмке», созданная вместе с этой передачей; NULL — обычная передача логистике. Накладная
-- одна, поэтому и в заказе показывается этот номер. На окно выкладки старому коду колонка не нужна.
ALTER TABLE marking_shipments ADD COLUMN direct_id BIGINT REFERENCES marking_importer_shipments(id);
CREATE UNIQUE INDEX marking_shipments_direct_idx ON marking_shipments (direct_id) WHERE direct_id IS NOT NULL;
