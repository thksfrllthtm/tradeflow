package repository

// Склад маркировок администратора: где коды сейчас, итоги месяца, что зависло. Пары строк — текст ячейки: их считает сервис
// (marking.Warehouse), как и строки на модерации.
// ponytail: сводки каждый раз просматривают все коды (по issued_at индекса нет); индекс новой миграцией или готовые итоги
// по месяцам, если страница станет медленной.

import (
	"context"
	"time"
)

// MarkingPlace — коды на одном месте (Place — clients, cargo, importers, transit, client): Rows — разных строк заказов, Bills —
// разных накладных (cargo — клиент → логистика, transit — импортёр → клиент), Applied — кодов у строк с отметкой «Коды
// нанесены», Waiting — ещё не введённых в оборот.
type MarkingPlace struct {
	Place   string
	Codes   int
	Rows    int
	Bills   int
	Applied int
	Waiting int
}

// MarkingWarehouseOrder — заказ для склада: ImporterID, ImporterName — markingOrderImporterID, markingOrderImporterName, Sent — ждёт кодов (warehouseInWork).
// TableRows — строки таблицы ([]marking.Row), только нужное складу: sourceRow, stage, edit, editAt, marks и пары (totalPairs).
// RowsAsked, RowsAskedAt — сколько строк владелец просит добавить и с какого времени (у снимка удалённого заказа — нет).
type MarkingWarehouseOrder struct {
	ID           int64
	Name         string
	ClientID     *int64
	ClientName   string
	ImporterID   *int64
	ImporterName string
	Sent         bool
	SentAt       *time.Time
	RowsAsked    int
	RowsAskedAt  *time.Time
	TableRows    JSON
}

// MarkingTotal — итоги месяца по клиенту или импортёру ID (0 — не указан). Orders, OrderRows, Ordered, Name и Role заполняет
// сервис, остальное — коды (MarkingTotals): Issued — выданные в этом месяце вместе со списанными потом; Applied…Client — из
// живых выданных в этом месяце дошли до шага или дальше; Written — списанные в этом месяце, Ours — из них за счёт компании.
type MarkingTotal struct {
	ID         int64  `json:"id"`
	Name       string `json:"name" gorm:"-"`
	Role       string `json:"role" gorm:"-"`
	Orders     int    `json:"orders" gorm:"-"`
	OrderRows  int    `json:"rows" gorm:"-"`
	Ordered    int    `json:"ordered" gorm:"-"`
	Issued     int    `json:"issued"`
	Applied    int    `json:"applied"`
	Sent       int    `json:"sent"`
	Cargo      int    `json:"cargo"`
	Importer   int    `json:"importer"`
	Circulated int    `json:"circulated"`
	Client     int    `json:"client"`
	Written    int    `json:"written"`
	Ours       int    `json:"ours"`
}

// MarkingPerson — сотрудник или клиент: имя, как markingImporterName.
type MarkingPerson struct {
	ID   int64
	Name string
	Role string
}

// MarkingStuck — запись «зависло». BillKind — cargo (клиент → логистика), importer (логистика → импортёр), client (импортёр →
// клиент), "" — не накладная. Days и Limit (полных суток с Since и срок) ставит сервис.
type MarkingStuck struct {
	Kind     string    `json:"kind"`
	Client   string    `json:"client" gorm:"column:client_name"`
	FileID   int64     `json:"fileId"`
	FileName string    `json:"fileName"`
	BillKind string    `json:"billKind"`
	BillID   int64     `json:"billId"`
	RowNo    int       `json:"rowNo" gorm:"-"`
	Since    time.Time `json:"since"`
	Codes    int       `json:"codes"`
	Rows     int       `json:"rows"`
	Turn     string    `json:"turn"`
	TurnNote string    `json:"turnNote"`
	Days     int       `json:"days" gorm:"-"`
	Limit    int       `json:"limit" gorm:"-"`
}

// warehouseAppliedRows — CTE applied (file_id, source_row): строки с отметкой «Коды нанесены» заказов, где есть неотправленные
// коды: у отправленных отметка уже не важна.
const warehouseAppliedRows = `applied AS (SELECT DISTINCT f.id AS file_id, (t.row->>'sourceRow')::int AS source_row FROM marking_files f
		CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(f.table_rows) = 'array' THEN f.table_rows ELSE '[]' END) AS t(row)
		WHERE f.` + markingApplied + ` AND t.row->>'applied' = 'true'
			AND EXISTS (SELECT 1 FROM marking_codes ac WHERE ac.file_id = f.id AND ac.shipment_id IS NULL))`

// warehouseCodeJoins — к marking_codes AS c: отметка строки ap (warehouseAppliedRows) и накладные кода — логистике s, импортёру
// i, клиенту k.
const warehouseCodeJoins = ` LEFT JOIN applied ap ON ap.file_id = c.file_id AND ap.source_row = c.source_row
		LEFT JOIN marking_shipments s ON s.id = c.shipment_id
		LEFT JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
		LEFT JOIN marking_client_shipments k ON k.id = c.client_shipment_id`

// MarkingPlaces — где сейчас коды всех заказов: каждый — ровно в одном месте; мест без кодов в ответе нет. Коды сначала
// считаются по строке и накладной, как в MarkingCodePaths.
func (r *Repository) MarkingPlaces(ctx context.Context) ([]MarkingPlace, error) {
	places := []MarkingPlace{}
	err := r.db.WithContext(ctx).Raw(`WITH `+warehouseAppliedRows+`
		SELECT p.place, sum(p.n)::bigint AS codes, count(DISTINCT (p.file_id, p.source_row)) AS rows, count(DISTINCT p.bill) AS bills,
			sum(p.applied)::bigint AS applied, sum(p.waiting)::bigint AS waiting
		FROM (SELECT c.file_id, c.source_row,
				CASE WHEN c.shipment_id IS NULL THEN 'clients' WHEN i.status IS DISTINCT FROM ? THEN 'cargo'
					WHEN c.handover_id IS NULL THEN 'importers' WHEN `+markingHanded+` THEN 'client' ELSE 'transit' END AS place,
				CASE WHEN i.status IS DISTINCT FROM ? THEN c.shipment_id ELSE c.client_shipment_id END AS bill,
				count(*) AS n, count(ap.file_id) AS applied, count(*) FILTER (WHERE c.circulation_id IS NULL) AS waiting
			FROM marking_codes c`+warehouseCodeJoins+`
			GROUP BY 1, 2, 3, 4) p
		GROUP BY p.place`, MarkingShipmentAccepted, MarkingShipmentAccepted, MarkingShipmentAccepted).Scan(&places).Error
	return places, err
}

// warehouseInWork — заказ f (с markingPeopleJoins) ждёт кодов: на модерации, а заведённый сотрудником и не отправленный на
// неё (статусы строкам он ставит сам) — когда статус есть хоть у одной строки. Возвращённый на доработку — у автора, не ждёт.
const warehouseInWork = `COALESCE(f.sent_count > 0 OR u.role NOT IN ` + markingAuthorRoles + ` AND f.returned_at IS NULL
	AND f.processing_count + f.received_count + f.rejected_count > 0, false)`

// MarkingOpenOrders — заказы, по которым ждут решения сотрудника: в работе (warehouseInWork) со строками без маркировки и без
// отказа (как marking.undecidedRows; открытые владельцу для правки отсеивает сервис), с просьбой об изменении строки и с
// просьбой добавить строки. Только заказы в работе: возврат на доработку просьбы не стирает, но отвечать на них уже некому —
// ход у владельца, и сама просьба на странице заказа не видна.
func (r *Repository) MarkingOpenOrders(ctx context.Context) ([]MarkingWarehouseOrder, error) {
	return r.markingWarehouseOrders(ctx, warehouseInWork+" AND (f.received_count + f.rejected_count < f.row_count OR f.edit_asked_count > 0 OR f.rows_asked > 0)")
}

// MarkingSentOrders — заказы, ушедшие в работу (sent_at) в [from, to), вместе с удалёнными потом (их снимки, в конце): заказаны
// они были.
func (r *Repository) MarkingSentOrders(ctx context.Context, from, to time.Time) ([]MarkingWarehouseOrder, error) {
	orders, err := r.markingWarehouseOrders(ctx, "f.sent_at >= ? AND f.sent_at < ?", from, to)
	if err != nil {
		return nil, err
	}
	deleted := []MarkingWarehouseOrder{}
	err = r.db.WithContext(ctx).Raw(`SELECT f.file_id AS id, f.name, f.client_id, f.client_name, f.importer_id, f.importer_name, false AS sent, f.sent_at,
			`+warehouseOrderRows+`
		FROM marking_deleted_files f WHERE f.sent_at >= ? AND f.sent_at < ? ORDER BY f.id`, from, to).Scan(&deleted).Error
	return append(orders, deleted...), err
}

// warehouseOrderRows — столбец table_rows для MarkingWarehouseOrder из таблицы заказа f.table_rows: только нужные складу поля
// строк, а не десятки мегабайт целиком (как MarkingStockCells).
const warehouseOrderRows = `COALESCE((SELECT jsonb_agg(jsonb_build_object('sourceRow', t.row->'sourceRow', 'stage', t.row->'stage', 'edit', t.row->'edit',
			'editAt', t.row->'editAt', 'marks', t.row->'marks',
			'cells', jsonb_build_object('totalPairs', jsonb_build_object('value', t.row->'cells'->'totalPairs'->'value'))) ORDER BY t.n)
		FROM jsonb_array_elements(CASE WHEN jsonb_typeof(f.table_rows) = 'array' THEN f.table_rows ELSE '[]' END) WITH ORDINALITY AS t(row, n)), '[]') AS table_rows`

// markingWarehouseOrders — заказы по условию where; таблицы — warehouseOrderRows.
func (r *Repository) markingWarehouseOrders(ctx context.Context, where string, args ...any) ([]MarkingWarehouseOrder, error) {
	orders := []MarkingWarehouseOrder{}
	err := r.db.WithContext(ctx).Raw(`SELECT f.id, f.name, f.client_id, `+markingClientName+`, `+markingOrderImporterID+` AS importer_id,
			`+markingOrderImporterName+` AS importer_name, `+warehouseInWork+` AS sent, f.sent_at, f.rows_asked, f.rows_asked_at, `+warehouseOrderRows+`
		FROM marking_files f `+markingPeopleJoins+` WHERE `+where+` ORDER BY f.id`, args...).Scan(&orders).Error
	return orders, err
}

// MarkingTotals — коды месяца [from, to) по клиентам заказов, а byImporter — по их импортёрам (markingOrderImporterID); кто не
// указан или удалён — ID 0. Списанные коды — за тем, кто был клиентом (импортёром) при списании, а без записи о нём — по
// заказу, если он ещё есть, и за счёт компании.
func (r *Repository) MarkingTotals(ctx context.Context, byImporter bool, from, to time.Time) ([]MarkingTotal, error) {
	person, writeoffPerson := "f.client_id", "w.client_id"
	if byImporter {
		person, writeoffPerson = markingOrderImporterID, "w.importer_id"
	}
	totals := []MarkingTotal{}
	err := r.db.WithContext(ctx).Raw(`WITH `+warehouseAppliedRows+`
		SELECT COALESCE(t.person, 0) AS id, sum(t.issued)::bigint AS issued, sum(t.applied)::bigint AS applied, sum(t.sent)::bigint AS sent,
			sum(t.cargo)::bigint AS cargo, sum(t.importer)::bigint AS importer, sum(t.circulated)::bigint AS circulated,
			sum(t.client)::bigint AS client, sum(t.written)::bigint AS written, sum(t.ours)::bigint AS ours
		FROM (SELECT `+person+` AS person, count(*) AS issued,
				count(*) FILTER (WHERE ap.file_id IS NOT NULL OR c.shipment_id IS NOT NULL) AS applied,
				count(*) FILTER (WHERE c.shipment_id IS NOT NULL) AS sent,
				count(*) FILTER (WHERE c.cargo_accepted OR s.status = @accepted OR i.status = @accepted) AS cargo,
				count(*) FILTER (WHERE i.status = @accepted) AS importer,
				count(*) FILTER (WHERE c.circulation_id IS NOT NULL) AS circulated,
				count(*) FILTER (WHERE c.handover_id IS NOT NULL AND (c.client_shipment_id IS NULL OR k.status = @accepted)) AS client,
				0 AS written, 0 AS ours
			FROM marking_codes c`+warehouseCodeJoins+` JOIN marking_files f ON f.id = c.file_id `+markingPeopleJoins+`
			WHERE c.issued_at >= @from AND c.issued_at < @to GROUP BY 1
			UNION ALL
			SELECT CASE WHEN w.id IS NULL THEN `+person+` ELSE `+writeoffPerson+` END,
				count(*) FILTER (WHERE x.issued_at >= @from AND x.issued_at < @to), 0, 0, 0, 0, 0, 0,
				count(*) FILTER (WHERE x.written_at >= @from AND x.written_at < @to),
				count(*) FILTER (WHERE x.written_at >= @from AND x.written_at < @to AND COALESCE(w.ours, true))
			FROM marking_written_codes x LEFT JOIN marking_writeoffs w ON w.id = x.writeoff_id
			LEFT JOIN marking_files f ON f.id = x.file_id `+markingPeopleJoins+`
			WHERE x.issued_at >= @from AND x.issued_at < @to OR x.written_at >= @from AND x.written_at < @to GROUP BY 1) t
		GROUP BY 1`, map[string]any{"accepted": MarkingShipmentAccepted, "from": from, "to": to}).Scan(&totals).Error
	return totals, err
}

// MarkingPeople — имена и роли пользователей ids; ids пуст — пусто без запроса.
func (r *Repository) MarkingPeople(ctx context.Context, ids []int64) ([]MarkingPerson, error) {
	people := []MarkingPerson{}
	if len(ids) == 0 {
		return people, nil
	}
	err := r.db.WithContext(ctx).Raw(`SELECT p.id, COALESCE(`+markingImporterName("p")+`) AS name, p.role FROM users p WHERE p.id IN ?`, ids).Scan(&people).Error
	return people, err
}

// warehouseBillClient — клиент накладной импортёру s: клиент заказов из её состава; клиенты разные — "".
const warehouseBillClient = `COALESCE((SELECT max(COALESCE(NULLIF(cl.name, ''), cl.email)) FROM jsonb_array_elements(s.items) item
		JOIN marking_files f ON f.id = (item->>'fileId')::bigint LEFT JOIN users cl ON cl.id = f.client_id
		HAVING count(DISTINCT COALESCE(f.client_id, 0)) = 1), '')`

// MarkingStuck — что может зависнуть с товаром, любой давности (сроки сверяет сервис): unapplied — по заказу, маркировки
// которого открыты (иначе отметку не поставить: marking.SetApplied), коды, не отправленные логистике, у строк без отметки «Коды
// нанесены» (Since — самый ранний issued_at, но не раньше открытия маркировок; Turn — кто их наносит: автор
// заказа — клиент, поставщик или импортёр (в своём заказе он наносит сам, marking.FileView.ImporterActs), иначе клиент заказа, а
// без клиента — импортёр заказа); bill — накладные трёх видов, ждущие приёмки; disabled — коды у отключённого логиста
// (принятые им и ещё не принятые импортёром) и импортёра (принятые им и не переданные клиенту), по накладной, с которой они к
// нему пришли. Унаследованные от удалённых накладные (…_deleted_name) — не в счёт, как в markingCodesHeld.
func (r *Repository) MarkingStuck(ctx context.Context) ([]MarkingStuck, error) {
	stuck := []MarkingStuck{}
	err := r.db.WithContext(ctx).Raw(`WITH `+warehouseAppliedRows+`
		SELECT 'unapplied' AS kind, o.client_name, o.id AS file_id, o.name AS file_name, '' AS bill_kind, 0::bigint AS bill_id, GREATEST(n.since, o.marks_opened_at) AS since, n.codes, n.rows,
			CASE WHEN o.role IN ('`+RoleClient+`', '`+RoleSupplier+`', '`+RoleImporter+`') THEN o.author ELSE COALESCE(NULLIF(o.client_name, ''), o.importer) END AS turn, '' AS turn_note
		FROM (SELECT c.file_id, min(c.issued_at) AS since, count(*) AS codes, count(DISTINCT c.source_row) AS rows
			FROM marking_codes c LEFT JOIN applied ap ON ap.file_id = c.file_id AND ap.source_row = c.source_row
			WHERE c.shipment_id IS NULL AND ap.file_id IS NULL GROUP BY c.file_id) n
		JOIN (SELECT f.id, f.name, f.marks_opened_at, u.role, COALESCE(`+markingImporterName("u")+`, '') AS author, `+markingClientName+`, `+markingOrderImporterName+` AS importer
			FROM marking_files f `+markingPeopleJoins+` WHERE f.marks_opened_at IS NOT NULL) o ON o.id = n.file_id
		UNION ALL
		SELECT 'bill', COALESCE(s.client_deleted_name, NULLIF(c.name, ''), c.email), 0, '', 'cargo', s.id, s.created_at, s.code_count, jsonb_array_length(s.items),
			COALESCE(s.cargo_deleted_name, NULLIF(g.name, ''), g.email), ''
		FROM marking_shipments s JOIN users c ON c.id = s.client_id JOIN users g ON g.id = s.cargo_id WHERE s.status = @sent
		UNION ALL
		SELECT 'bill', `+warehouseBillClient+`, 0, '', 'importer', s.id, s.created_at, s.code_count, jsonb_array_length(s.items),
			COALESCE(s.importer_deleted_name, `+markingImporterName("m")+`), ''
		FROM marking_importer_shipments s JOIN users m ON m.id = s.importer_id WHERE s.status = @sent
		UNION ALL
		SELECT 'bill', COALESCE(s.client_deleted_name, NULLIF(c.name, ''), c.email), 0, '', 'client', s.id, s.created_at, s.code_count, jsonb_array_length(s.items),
			COALESCE(s.client_deleted_name, NULLIF(c.name, ''), c.email), ''
		FROM marking_client_shipments s JOIN users c ON c.id = s.client_id WHERE s.status = @sent
		UNION ALL
		SELECT 'disabled', COALESCE(s.client_deleted_name, NULLIF(sc.name, ''), sc.email), 0, '', 'cargo', s.id, g.disabled_at, count(*), count(DISTINCT (c.file_id, c.source_row)),
			'Администратор', COALESCE(NULLIF(g.name, ''), g.email) || ' отключён'
		FROM marking_shipments s JOIN users g ON g.id = s.cargo_id JOIN users sc ON sc.id = s.client_id JOIN marking_codes c ON c.shipment_id = s.id
		LEFT JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
		WHERE g.disabled_at IS NOT NULL AND s.cargo_deleted_name IS NULL AND (c.cargo_accepted OR s.status = @accepted) AND i.status IS DISTINCT FROM @accepted
		GROUP BY s.id, g.id, sc.id
		UNION ALL
		SELECT 'disabled', `+warehouseBillClient+`, 0, '', 'importer', s.id, m.disabled_at, count(*), count(DISTINCT (c.file_id, c.source_row)),
			'Администратор', COALESCE(`+markingImporterName("m")+`) || ' отключён'
		FROM marking_importer_shipments s JOIN users m ON m.id = s.importer_id JOIN marking_codes c ON c.importer_shipment_id = s.id
		WHERE m.disabled_at IS NOT NULL AND s.importer_deleted_name IS NULL AND s.status = @accepted AND c.handover_id IS NULL
		GROUP BY s.id, m.id`, map[string]any{"sent": MarkingShipmentSent, "accepted": MarkingShipmentAccepted}).Scan(&stuck).Error
	return stuck, err
}
