package repository

// Маркировки, склад карго: коды, принятые карго от клиентов, и передачи кодов импортёру (миграция 000090). Код у карго —
// в принятой им передаче клиента (marking_shipments accepted) без передачи импортёру (importer_shipment_id NULL); в
// передаче импортёру sent — ждёт приёмки, в accepted — у импортёра. Отклонение передачи возвращает её коды карго,
// приёмка с недостачей — коды не приехавших коробок; ждущие строки карго возвращает и сам (отзыв).
// Ошибки — общие с передачами клиента (marking_shipments.go): ErrMarkingStockShort, ErrMarkingShipmentKeyTaken,
// ErrMarkingShipmentDecided.

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// ErrMarkingImporterGone — получателя передачи уже нет среди действующих импортёров (удалён, заблокирован, сменил
// роль): передача не создана.
var ErrMarkingImporterGone = errors.New("marking importer is not an active importer")

// ErrMarkingShipmentNotAccepted, ErrMarkingShipmentCirculated, ErrMarkingShipmentPartial — отменить приёмку передачи
// импортёру нельзя: она не принята (ждёт или отклонена), хоть один её код введён в оборот, принята с недостачей (часть
// кодов уже вернулась карго).
var (
	ErrMarkingShipmentNotAccepted = errors.New("marking shipment is not accepted")
	ErrMarkingShipmentCirculated  = errors.New("marking shipment codes are in circulation")
	ErrMarkingShipmentPartial     = errors.New("marking shipment is accepted with missing codes")
)

// ErrMarkingCargoWaiting — в заказе передачи импортёру есть коды, ждущие приёмки этого карго: передача не создана.
var ErrMarkingCargoWaiting = errors.New("marking order has codes waiting for cargo decision")

// MarkingImporterShipment — передача кодов карго импортёру; CargoName — имя (или email), ImporterName — компания (или
// имя, или email: markingImporterName), только чтение.
// У удалённого карго (CargoDeleted, только чтение: cargo_id — администратор-наследник) CargoName — сохранённое имя
// удалённого карго (CargoDeletedName, наружу не отдаётся), не наследника; у удалённого импортёра — так же
// (ImporterDeleted, ImporterDeletedName). Items — снимок состава ([]MarkingShipmentItem). RejectedBySystem — отклонила
// система (импортёр удалён, заблокирован, сменил роль), а не сам импортёр. ChangedAt — когда карго последний раз вернул
// себе её строки (миграция 000097; nil — не возвращал). Undoable — импортёр может отменить приёмку
// (markingImporterUndoable), только чтение. RequestKey — ключ запроса создания (nil — без ключа), наружу не отдаётся.
// Progress — что импортёр сделал с кодами принятой накладной; заполняет только его список (MarkingImporterShipments), в
// остальных ответах поля нет (nil): логисту клиент импортёра не виден. ImporterBin — ИИН/БИН продавца из его
// последнего акта передачи клиенту (MarkingHandoverBins), тоже только в его списке; актов нет — поля нет. Direct — без логистики: импортёр передал коды себе сам
// (CreateMarkingDirectShipment), только чтение; CargoName тогда — MarkingNoCargo. ClientName — клиенты заказов из состава
// (markingImporterShipmentClients), только чтение: известны и до приёмки.
type MarkingImporterShipment struct {
	ID                  int64      `json:"id" gorm:"primaryKey"`
	Status              string     `json:"status"`
	Note                string     `json:"note"`
	RejectedBySystem    bool       `json:"rejectedBySystem"`
	CargoID             int64      `json:"cargoId"`
	CargoName           string     `json:"cargoName" gorm:"->;-:migration"`
	CargoDeleted        bool       `json:"cargoDeleted" gorm:"->;-:migration"`
	CargoDeletedName    *string    `json:"-"`
	ImporterID          int64      `json:"importerId"`
	ImporterName        string     `json:"importerName" gorm:"->;-:migration"`
	ImporterDeleted     bool       `json:"importerDeleted" gorm:"->;-:migration"`
	ImporterDeletedName *string    `json:"-"`
	ClientName          string     `json:"clientName" gorm:"->;-:migration"`
	CodeCount           int        `json:"codeCount"`
	CreatedAt           time.Time  `json:"createdAt" gorm:"default:now()"`
	DecidedAt           *time.Time `json:"decidedAt"`
	ChangedAt           *time.Time `json:"changedAt"`
	Items               JSON       `json:"items" gorm:"type:jsonb"`
	Undoable            bool       `json:"undoable" gorm:"->;-:migration"`
	Direct              bool       `json:"direct" gorm:"->;-:migration"`
	RequestKey          *string    `json:"-"`

	Progress    []MarkingImporterProgress `json:"progress,omitzero" gorm:"-"`
	ImporterBin string                    `json:"importerBin,omitempty" gorm:"-"`
}

func (MarkingImporterShipment) TableName() string { return "marking_importer_shipments" }

// MarkingImporterProgress — коды строки sourceRow заказа из одной накладной импортёру по месту, как в
// MarkingImporterStockRow. ClientID, ClientName — клиент заказа, кому передавать (имя или email; не указан — 0 и "", а не
// создатель); ClientBin — его ИИН/БИН из последнего акта этого импортёра с ним (MarkingHandoverBins; "" — актов нет);
// ClientAccepts — накладную ему есть кому принять (как в lockMarkingOrderClients), иначе коды сразу у клиента. Recipient —
// кому по накладным ушли коды строки (ждут приёмки или приняты; может быть не клиент заказа), через «, » без повторов;
// накладных нет — "". Returned — что вернул клиент (nil — не возвращал или кодов строки в обороте в этой накладной нет).
// Даты — по кодам строки, нет — nil: CirculatedAt — последний ввод в оборот; CirculatedSince — с какого времени коды
// Circulated ждут передачи клиенту (самый ранний ввод в оборот среди ещё не переданных); WaitingSince — с какого времени
// коды ClientWaiting ждут клиента (самая ранняя из ещё не принятых им накладных); HandedAt — коды у клиента: он принял
// накладную, а без неё — передача (самая поздняя).
type MarkingImporterProgress struct {
	ShipmentID    int64  `json:"-"`
	FileID        int64  `json:"fileId"`
	SourceRow     int    `json:"sourceRow"`
	Accepted      int    `json:"accepted"`
	Circulated    int    `json:"circulated"`
	ClientWaiting int    `json:"clientWaiting"`
	Handed        int    `json:"handed"`
	ClientID      int64  `json:"clientId"`
	ClientName    string `json:"clientName"`
	ClientBin     string `json:"clientBin" gorm:"-"`
	ClientAccepts bool   `json:"clientAccepts"`
	Recipient     string `json:"recipient"`

	CirculatedAt    *time.Time `json:"circulatedAt,omitempty"`
	CirculatedSince *time.Time `json:"circulatedSince,omitempty"`
	WaitingSince    *time.Time `json:"waitingSince,omitempty"`
	HandedAt        *time.Time `json:"handedAt,omitempty"`

	Returned *MarkingReturned `json:"returned" gorm:"-"`
}

// MarkingCargoStockRow — строка склада карго: его коды строки sourceRow заказа по месту (у карго, отправлены импортёру,
// у импортёра). ClientName — владелец заказа (имя или email). Name, Article, Sizes — ячейки строки, колонок нет:
// заполняет сервис по таблице заказа (MarkingStockCells). Returned — что вернул импортёр (nil — не возвращал, строка
// снова отправлена или у карго её кодов нет). SentTo, AcceptedBy — импортёры (markingImporterName), у которых коды строки
// ждут приёмки и приняты, через «, » без повторов (нет — ""); SentBills, AcceptedBills — номера этих накладных, так же, по возрастанию. Circulated — из Accepted: введены в оборот (и переданные
// клиенту), Handed — из Circulated: у клиента (markingHanded). Даты — самые поздние по кодам строки, нет — nil: SentAt —
// отправлена передача импортёру, которая ждёт приёмки или принята, AcceptedAt — импортёр принял передачу, CirculatedAt —
// ввод в оборот, HandedAt — коды у клиента: он принял накладную, а без неё — передача клиенту. SentSince — с какого времени
// коды Sent ждут импортёра: самая ранняя из ещё не принятых передач (SentAt может быть датой уже принятой).
type MarkingCargoStockRow struct {
	FileID        int64     `json:"fileId"`
	FileName      string    `json:"fileName"`
	FileCreatedAt time.Time `json:"fileCreatedAt"`
	ClientName    string    `json:"clientName"`
	SourceRow     int       `json:"sourceRow"`
	Name          string    `json:"name" gorm:"-"`
	Article       string    `json:"article" gorm:"-"`
	Sizes         string    `json:"sizes" gorm:"-"`
	AtCargo       int       `json:"atCargo"`
	Sent          int       `json:"sent"`
	Accepted      int       `json:"accepted"`
	SentTo        string    `json:"sentTo"`
	AcceptedBy    string    `json:"acceptedBy"`
	SentBills     string    `json:"sentBills,omitempty"`
	AcceptedBills string    `json:"acceptedBills,omitempty"`

	Circulated   int        `json:"circulated"`
	Handed       int        `json:"handed"`
	SentAt       *time.Time `json:"sentAt,omitempty"`
	SentSince    *time.Time `json:"sentSince,omitempty"`
	AcceptedAt   *time.Time `json:"acceptedAt,omitempty"`
	CirculatedAt *time.Time `json:"circulatedAt,omitempty"`
	HandedAt     *time.Time `json:"handedAt,omitempty"`

	Returned *MarkingReturned `json:"returned,omitempty" gorm:"-"`
}

// MarkingReturned — возврат строки получателем (импортёром карго, клиентом импортёру): Count кодов, Note — причина, At — время решения; Boxes — не приехавшие
// коробки (пусто — вернулась вся отправленная строка), BySystem — отклонила система (получатель удалён, отключён, сменил
// роль). ImporterName — импортёр, вернувший коды карго (возврату клиента импортёру не ставится).
type MarkingReturned struct {
	Boxes        []string  `json:"boxes"`
	Count        int       `json:"count"`
	Note         string    `json:"note"`
	BySystem     bool      `json:"bySystem"`
	At           time.Time `json:"at"`
	ImporterName string    `json:"importerName,omitempty"`
}

// MarkingCargoStock — склад карго cargoID: по строке на каждую строку заказов с кодами в принятых им строках
// передач клиентов (cargo_accepted или принятая целиком передача — запас на старый код до 000096, как в MarkingStock);
// новые заказы сверху, внутри заказа — по номеру строки. Коды ждущих его приёмки строк — ещё не у него, отклонённых — уже не у него (shipment_id обнулён). Заказ закрыт клиенту позже (возврат,
// отзыв) — строки остаются: принятые коды у карго не пропадают. ClientName — создатель заказа, а у заказа сотрудника — его
// клиент (клиент удалён — создатель). Returned — у строк с кодами у карго (markingReturned). Коды сначала считаются по
// строке, передаче импортёру и шагам (оборот, передача и накладная клиенту), имена и даты присоединяются к группам:
// иначе string_agg(DISTINCT) сортирует все коды карго.
func (r *Repository) MarkingCargoStock(ctx context.Context, cargoID int64) ([]MarkingCargoStockRow, error) {
	rows := []MarkingCargoStockRow{}
	err := r.db.WithContext(ctx).Raw(`SELECT c.file_id, f.name AS file_name, f.created_at AS file_created_at, c.source_row,
			COALESCE(CASE WHEN u.role NOT IN `+markingAuthorRoles+` THEN COALESCE(NULLIF(cl.name, ''), cl.email) END,
				NULLIF(u.name, ''), u.email, '') AS client_name,
			COALESCE(sum(c.n) FILTER (WHERE c.importer_shipment_id IS NULL), 0)::bigint AS at_cargo,
			COALESCE(sum(c.n) FILTER (WHERE i.status = ?), 0)::bigint AS sent,
			COALESCE(sum(c.n) FILTER (WHERE i.status = ?), 0)::bigint AS accepted,
			COALESCE(string_agg(DISTINCT COALESCE(i.importer_deleted_name, `+markingImporterName("m")+`), ', ') FILTER (WHERE i.status = ?), '') AS sent_to,
			COALESCE(string_agg(DISTINCT COALESCE(i.importer_deleted_name, `+markingImporterName("m")+`), ', ') FILTER (WHERE i.status = ?), '') AS accepted_by,
			`+markingBillNumbers("i.id", "i.status = ?")+` AS sent_bills, `+markingBillNumbers("i.id", "i.status = ?")+` AS accepted_bills,
			COALESCE(sum(c.n) FILTER (WHERE c.circulation_id IS NOT NULL), 0)::bigint AS circulated,
			COALESCE(sum(c.n) FILTER (WHERE `+markingHanded+`), 0)::bigint AS handed,
			max(i.created_at) FILTER (WHERE i.status IN (?, ?)) AS sent_at,
			min(i.created_at) FILTER (WHERE i.status = ?) AS sent_since,
			max(i.decided_at) FILTER (WHERE i.status = ?) AS accepted_at,
			max(o.created_at) AS circulated_at,
			max(COALESCE(k.decided_at, h.created_at)) FILTER (WHERE `+markingHanded+`) AS handed_at
		FROM (SELECT mc.file_id, mc.source_row, mc.importer_shipment_id, mc.circulation_id, mc.handover_id, mc.client_shipment_id, count(*) AS n
			FROM marking_codes mc
			JOIN marking_shipments s ON s.id = mc.shipment_id
			WHERE s.cargo_id = ? AND (mc.cargo_accepted OR s.status = ?)
			GROUP BY mc.file_id, mc.source_row, mc.importer_shipment_id, mc.circulation_id, mc.handover_id, mc.client_shipment_id) c
		JOIN marking_files f ON f.id = c.file_id
		LEFT JOIN users u ON u.id = f.created_by
		LEFT JOIN users cl ON cl.id = f.client_id
		LEFT JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
		LEFT JOIN users m ON m.id = i.importer_id
		LEFT JOIN marking_importer_operations o ON o.id = c.circulation_id
		LEFT JOIN marking_importer_operations h ON h.id = c.handover_id
		LEFT JOIN marking_client_shipments k ON k.id = c.client_shipment_id
		GROUP BY c.file_id, f.name, f.created_at, c.source_row, u.role, u.name, u.email, cl.name, cl.email
		ORDER BY f.created_at DESC, c.file_id DESC, c.source_row`, MarkingShipmentSent, MarkingShipmentAccepted, MarkingShipmentSent, MarkingShipmentAccepted,
		MarkingShipmentSent, MarkingShipmentAccepted,
		MarkingShipmentAccepted, MarkingShipmentSent, MarkingShipmentAccepted, MarkingShipmentSent, MarkingShipmentAccepted, MarkingShipmentAccepted,
		cargoID, MarkingShipmentAccepted).
		Scan(&rows).Error
	if err != nil {
		return rows, err
	}
	returned, err := r.markingReturned(ctx, cargoID)
	for i := range rows {
		if rows[i].AtCargo > 0 {
			rows[i].Returned = returned[markingReturnedKey{FileID: rows[i].FileID, SourceRow: rows[i].SourceRow}]
		}
	}
	return rows, err
}

// markingReturned — по строке заказа (Count 0), что вернул импортёр карго cargoID: последний по времени решения возврат
// строки — отклонена вся передача, позиция или часть её коробок (Missing); другие передачи строки, созданные до этого
// решения (ждут или приняты), его не скрывают: строку отправляют частями. Не в счёт, если коды строки есть в передаче,
// созданной после решения (у отозванной importer_shipment_id обнулён — возврат снова виден), или у карго не осталось её
// кодов из накладных клиента, где он принял строку до решения: отменил приёмку и клиент прислал коды снова. Принятые
// позже другие коды строки возврат не скрывают. Время приёмки строки — decidedAt позиции, нет его (накладная старого кода
// до 000096) — время решения накладной.
// ponytail: разбирает снимки всех передач карго на каждый запрос склада; таблица позиций, если передач станут тысячи.
func (r *Repository) markingReturned(ctx context.Context, cargoID int64) (map[markingReturnedKey]*MarkingReturned, error) {
	return markingReturnedRows(r.db.WithContext(ctx).Raw(`SELECT * FROM (SELECT DISTINCT ON ((e.item->>'fileId')::bigint, (e.item->>'sourceRow')::int)
			s.status, s.note, s.rejected_by_system, s.decided_at, e.item,
			COALESCE(s.importer_deleted_name, `+markingImporterName("m")+`) AS importer_name
		FROM marking_importer_shipments s
		JOIN users m ON m.id = s.importer_id
		CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.items) = 'array' THEN s.items ELSE '[]' END) AS e(item)
		WHERE s.cargo_id = ? AND (s.status = ? OR s.status = ? AND (e.item->>'status' = ? OR (e.item->>'missing')::int > 0))
		ORDER BY (e.item->>'fileId')::bigint, (e.item->>'sourceRow')::int, s.decided_at DESC, s.id DESC) AS l
		WHERE NOT EXISTS (SELECT 1 FROM marking_codes c JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
			WHERE c.file_id = (l.item->>'fileId')::bigint AND c.source_row = (l.item->>'sourceRow')::int
				AND i.cargo_id = ? AND i.created_at > l.decided_at)
		AND EXISTS (SELECT 1 FROM marking_shipments g
			CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(g.items) = 'array' THEN g.items ELSE '[]' END) AS a(item)
			WHERE g.cargo_id = ? AND a.item->'fileId' = l.item->'fileId' AND a.item->'sourceRow' = l.item->'sourceRow'
				AND COALESCE((a.item->>'decidedAt')::timestamptz, g.decided_at) <= l.decided_at
				AND EXISTS (SELECT 1 FROM marking_codes c WHERE c.shipment_id = g.id AND c.file_id = (l.item->>'fileId')::bigint
					AND c.source_row = (l.item->>'sourceRow')::int AND c.importer_shipment_id IS NULL AND (c.cargo_accepted OR g.status = ?)))`,
		cargoID, MarkingShipmentRejected, MarkingShipmentAccepted, MarkingShipmentRejected, cargoID, cargoID, MarkingShipmentAccepted), false)
}

// markingReturnedKey — строка sourceRow заказа fileID; ShipmentID — ещё и накладная импортёру от карго (0 — без неё).
type markingReturnedKey struct {
	ShipmentID, FileID int64
	SourceRow          int
}

// markingReturnedRows — возвраты по передачам строк, по одной на строку, а при byShipment — на строку накладной
// shipment_id; на ключ несколько — последний в query (query — status, note, rejected_by_system, decided_at
// передачи, её позиция item и, если есть, importer_name, shipment_id): передача решена и строку вернула — отклонена вся, позиция или часть её коробок (Missing).
func markingReturnedRows(query *gorm.DB, byShipment bool) (map[markingReturnedKey]*MarkingReturned, error) {
	var last []struct {
		Status           string
		Note             string
		RejectedBySystem bool
		DecidedAt        *time.Time
		Item             JSON
		ImporterName     string
		ShipmentID       int64
	}
	if err := query.Scan(&last).Error; err != nil {
		return nil, fmt.Errorf("read returned marking rows: %w", err)
	}
	returned := map[markingReturnedKey]*MarkingReturned{}
	for _, row := range last {
		if row.Status == MarkingShipmentSent || row.DecidedAt == nil {
			continue
		}
		var item MarkingShipmentItem
		if err := json.Unmarshal(row.Item, &item); err != nil {
			return nil, fmt.Errorf("read marking shipment item: %w", err)
		}
		back := MarkingReturned{Boxes: []string{}, Count: item.Count, Note: item.Note, At: *row.DecidedAt, ImporterName: row.ImporterName}
		switch {
		case row.Status == MarkingShipmentRejected:
			back.Note, back.BySystem = row.Note, row.RejectedBySystem
		case item.Status == MarkingShipmentRejected:
		case item.Missing > 0:
			back.Boxes, back.Count = item.MissingBoxes, item.Missing
		default:
			continue
		}
		key := markingReturnedKey{FileID: item.FileID, SourceRow: item.SourceRow}
		if byShipment {
			key.ShipmentID = row.ShipmentID
		}
		returned[key] = &back
	}
	return returned, nil
}

// MarkingImporter — импортёр в списке получателей передачи карго: компания (или имя, или email).
type MarkingImporter struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// MarkingImporters — действующие (не заблокированные) сотрудники с ролью importer по показываемому имени
// (markingImporterName).
func (r *Repository) MarkingImporters(ctx context.Context) ([]MarkingImporter, error) {
	importers := []MarkingImporter{}
	err := r.db.WithContext(ctx).Table("users").
		Select("id, COALESCE("+markingImporterName("users")+") AS name").
		Where("role = ? AND disabled_at IS NULL", RoleImporter).Order("name, id").Scan(&importers).Error
	return importers, err
}

// CreateMarkingImporterShipment — передача карго cargoID импортёру importerID (статус sent, code_count — сумма count,
// items — снимок, requestKey — ключ запроса, "" — без ключа) одной транзакцией: каждой позиции помечается ровно count
// кодов её строки, которые сейчас у карго (в принятой им строке передачи клиента, без передачи импортёру; самые ранние
// по id). Кодов меньше — *MarkingStockShortError со всеми такими позициями (stock — сколько у карго); ключ уже у другой
// передачи карго — ErrMarkingShipmentKeyTaken; импортёр уже не действующий импортёр — ErrMarkingImporterGone; в
// заказах передачи есть коды, ждущие приёмки этого карго (накладные других карго не мешают), — ErrMarkingCargoWaiting;
// во всех случаях ничего не записано. Возвращает id передачи.
//
// Блокировки — по порядку: замок передач карго (lockMarkingImporterShipmentCargo: передачи карго импортёрам и чтение по
// ключу — по очереди на всех экземплярах), импортёр в users (KEY SHARE), вставка передачи, коды по (file_id,
// source_row). Заказы не блокируются, как в CreateMarkingShipment: коды у карго принадлежат принятым передачам — их
// триггер marking_codes_keep_shipped не даёт удалить, а клиент меняет только свободные коды (shipment_id NULL).
// created_at — часами приложения, как decided_at, и после ожидания замков: по нему markingReturned отличает передачу
// после возврата (now() базы — начало транзакции, ещё до ожидания).
// ponytail: по UPDATE на позицию, как CreateMarkingShipment.
func (r *Repository) CreateMarkingImporterShipment(ctx context.Context, cargoID, importerID int64, requestKey string, items []MarkingShipmentItem) (int64, error) {
	items = slices.Clone(items)
	for i := range items {
		items[i] = items[i].Undecided() // поля решения карго — только у передач карго
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		return 0, err
	}
	shipment := MarkingImporterShipment{CargoID: cargoID, ImporterID: importerID, Status: MarkingShipmentSent, Items: encoded}
	if requestKey != "" {
		shipment.RequestKey = &requestKey
	}
	ordered := slices.Clone(items)
	slices.SortFunc(ordered, func(a, b MarkingShipmentItem) int {
		return cmp.Or(cmp.Compare(a.FileID, b.FileID), cmp.Compare(a.SourceRow, b.SourceRow))
	})
	for _, item := range ordered {
		shipment.CodeCount += item.Count
	}
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockMarkingImporterShipmentCargo(tx, cargoID); err != nil {
			return err
		}
		// Импортёр — ещё действующий импортёр, KEY SHARE до конца транзакции: одновременное отключение или смена роли
		// (UpdateUser, FOR UPDATE на сотрудника) либо закончилось раньше — импортёр здесь не найден, либо ждёт этой
		// передачи и отклоняет её вместе с остальными ждущими приёмки.
		var importer []int64
		if err := tx.Raw(`SELECT id FROM users WHERE id = ? AND role = ? AND disabled_at IS NULL FOR KEY SHARE`, importerID, RoleImporter).
			Scan(&importer).Error; err != nil {
			return fmt.Errorf("lock marking importer: %w", err)
		}
		if len(importer) == 0 {
			return ErrMarkingImporterGone
		}
		files := make([]int64, len(items))
		for i, item := range items {
			files[i] = item.FileID
		}
		var waiting bool
		if err := tx.Raw(`SELECT EXISTS (SELECT 1 FROM marking_codes c JOIN marking_shipments s ON s.id = c.shipment_id
			WHERE s.cargo_id = ? AND c.file_id IN ? AND s.status = ? AND NOT c.cargo_accepted)`, cargoID, files, MarkingShipmentSent).
			Scan(&waiting).Error; err != nil {
			return fmt.Errorf("check waiting marking codes: %w", err)
		}
		if waiting {
			return ErrMarkingCargoWaiting
		}
		shipment.CreatedAt = time.Now()
		if err := tx.Create(&shipment).Error; err != nil {
			if requestKey != "" && isUniqueViolation(err) {
				return ErrMarkingShipmentKeyTaken
			}
			return fmt.Errorf("create marking importer shipment: %w", err)
		}
		var short []MarkingStockShort
		for _, item := range ordered {
			// ANY(ARRAY(…)) — подзапрос один раз, как в CreateMarkingShipment (с IN (…) мог пометить больше count).
			result := tx.Exec(`UPDATE marking_codes SET importer_shipment_id = ? WHERE id = ANY(ARRAY(
				SELECT c.id FROM marking_codes c JOIN marking_shipments s ON s.id = c.shipment_id
				WHERE c.file_id = ? AND c.source_row = ? AND c.importer_shipment_id IS NULL AND s.cargo_id = ?
					AND (c.cargo_accepted OR s.status = ?)
				ORDER BY c.id LIMIT ? FOR UPDATE OF c))`, shipment.ID, item.FileID, item.SourceRow, cargoID, MarkingShipmentAccepted, item.Count)
			if result.Error != nil {
				return fmt.Errorf("ship marking codes to importer: %w", result.Error)
			}
			// Передачи карго — по очереди (замок выше): помечено меньше count — значит, у карго ровно столько.
			if result.RowsAffected < int64(item.Count) {
				short = append(short, MarkingStockShort{FileID: item.FileID, SourceRow: item.SourceRow, Stock: int(result.RowsAffected)})
			}
		}
		if len(short) > 0 {
			return &MarkingStockShortError{Short: short}
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	return shipment.ID, nil
}

// lockMarkingImporterShipmentCargo — транзакционный advisory-замок передач карго cargoID импортёрам (до конца
// транзакции tx), как lockMarkingShipmentClient; пространство имён в тексте ключа — своё, с замком клиента не
// пересекается.
func lockMarkingImporterShipmentCargo(tx *gorm.DB, cargoID int64) error {
	if err := tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended('marking_importer_shipment_cargo:' || ?::bigint::text, 0))`, cargoID).Error; err != nil {
		return fmt.Errorf("lock marking importer shipment cargo: %w", err)
	}
	return nil
}

// MarkingImporterShipmentByKey — передача карго cargoID импортёру с ключом запроса key; нет — ErrNotFound. Читает после
// замка передач карго (lockMarkingImporterShipmentCargo), как MarkingShipmentByKey.
func (r *Repository) MarkingImporterShipmentByKey(ctx context.Context, cargoID int64, key string) (MarkingImporterShipment, error) {
	var shipment MarkingImporterShipment
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockMarkingImporterShipmentCargo(tx, cargoID); err != nil {
			return err
		}
		return (&Repository{db: tx}).markingImporterShipments(ctx).Where("s.cargo_id = ? AND s.request_key = ?", cargoID, key).Take(&shipment).Error
	})
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return shipment, ErrNotFound
	}
	return shipment, err
}

// markingDirect — условие «накладная импортёру s — без логистики» (CreateMarkingDirectShipment).
const markingDirect = `EXISTS (SELECT 1 FROM marking_shipments ds WHERE ds.direct_id = s.id)`

// markingImporterUndoable — условие «приёмку передачи можно отменить» (s — передача, g — её карго в users; правила —
// UndoMarkingImporterShipment): принята, без недостачи (решения по позициям — только у неё), карго не удалён и ещё
// логист (передача без логистики — markingDirect — их не требует), ни один код не введён в оборот.
const markingImporterUndoable = `(s.status = '` + MarkingShipmentAccepted + `' AND (s.cargo_deleted_name IS NULL AND g.role = '` + RoleCargo + `' OR ` + markingDirect + `)
	AND NOT s.items @> '[{"status":"` + MarkingShipmentAccepted + `"}]' AND NOT s.items @> '[{"status":"` + MarkingShipmentRejected + `"}]'
	AND NOT EXISTS (SELECT 1 FROM marking_codes uc WHERE uc.importer_shipment_id = s.id AND uc.circulation_id IS NOT NULL))`

// markingImporterShipmentClients — клиенты заказов из состава накладной импортёру s (marking_files.client_id; имя или
// email, как markingClientName) через «, » без повторов; клиент не указан или заказа уже нет — "".
const markingImporterShipmentClients = `COALESCE((SELECT string_agg(DISTINCT COALESCE(NULLIF(cl.name, ''), cl.email), ', ')
	FROM jsonb_array_elements(s.items) item JOIN marking_files f ON f.id = (item->>'fileId')::bigint JOIN users cl ON cl.id = f.client_id), '')`

// markingImporterShipments — передачи импортёрам с именами карго (имя или email) и импортёра (markingImporterName); удалённого — имя,
// сохранённое при удалении: id у него — администратор-наследник; undoable — markingImporterUndoable; client_name —
// markingImporterShipmentClients.
func (r *Repository) markingImporterShipments(ctx context.Context) *gorm.DB {
	return r.db.WithContext(ctx).Table("marking_importer_shipments AS s").
		Joins("JOIN users g ON g.id = s.cargo_id").Joins("JOIN users m ON m.id = s.importer_id").
		Select("s.*, " + markingDirect + " AS direct, CASE WHEN " + markingDirect + " THEN '" + MarkingNoCargo + "' ELSE COALESCE(s.cargo_deleted_name, NULLIF(g.name, ''), g.email) END AS cargo_name, " +
			"s.cargo_deleted_name IS NOT NULL AND NOT " + markingDirect + " AS cargo_deleted, " +
			"COALESCE(s.importer_deleted_name, " + markingImporterName("m") + ") AS importer_name, s.importer_deleted_name IS NOT NULL AS importer_deleted, " +
			markingImporterShipmentClients + " AS client_name, " + markingImporterUndoable + " AS undoable")
}

// MarkingImporterShipments — передачи, адресованные импортёру importerID, новые сверху; у каждой — Progress (не принята —
// пустой).
// ponytail: без постраничной выдачи — последние 1000 передач, как MarkingShipments. Накладная старше последней тысячи
// импортёру недоступна, даже если её коды ещё у него; понадобится — отдавать незавершённые всегда.
func (r *Repository) MarkingImporterShipments(ctx context.Context, importerID int64) ([]MarkingImporterShipment, error) {
	shipments := []MarkingImporterShipment{}
	err := r.markingImporterShipments(ctx).Where("s.importer_id = ?", importerID).Order("s.created_at DESC, s.id DESC").Limit(1000).Find(&shipments).Error
	if err != nil {
		return shipments, err
	}
	return shipments, r.fillMarkingImporterProgress(ctx, importerID, shipments)
}

// fillMarkingImporterProgress — Progress накладных shipments импортёра importerID: одним запросом на все принятые, у
// остальных — пустой. Returned — возврат по этой накладной; возврат по операции, не помнящей накладную, — у всех
// накладных строки (markingReturnedByClient), из двух — последний. Если принятые есть — ещё и ImporterBin всех накладных.
// Коды сначала считаются по строке, шагам и накладной клиенту, имена присоединяются к группам, как в MarkingCargoStock.
func (r *Repository) fillMarkingImporterProgress(ctx context.Context, importerID int64, shipments []MarkingImporterShipment) error {
	var ids []int64
	index := map[int64]int{}
	for i := range shipments {
		shipments[i].Progress = []MarkingImporterProgress{}
		if shipments[i].Status == MarkingShipmentAccepted {
			ids = append(ids, shipments[i].ID)
			index[shipments[i].ID] = i
		}
	}
	if len(ids) == 0 {
		return nil
	}
	var rows []MarkingImporterProgress
	if err := r.db.WithContext(ctx).Raw(`SELECT c.importer_shipment_id AS shipment_id, c.file_id, c.source_row,
			COALESCE(sum(c.n) FILTER (WHERE c.circulation_id IS NULL), 0)::bigint AS accepted,
			COALESCE(sum(c.n) FILTER (WHERE c.circulation_id IS NOT NULL AND c.handover_id IS NULL), 0)::bigint AS circulated,
			COALESCE(sum(c.n) FILTER (WHERE k.status = ?), 0)::bigint AS client_waiting,
			COALESCE(sum(c.n) FILTER (WHERE `+markingHanded+`), 0)::bigint AS handed,
			max(o.created_at) AS circulated_at,
			min(o.created_at) FILTER (WHERE c.handover_id IS NULL) AS circulated_since,
			min(k.created_at) FILTER (WHERE k.status = ?) AS waiting_since,
			max(COALESCE(k.decided_at, h.created_at)) FILTER (WHERE `+markingHanded+`) AS handed_at,
			COALESCE(string_agg(DISTINCT `+markingRecipientName+`, ', '), '') AS recipient,
			COALESCE(cl.id, 0) AS client_id, `+markingClientName+`, COALESCE(cl.role = ? AND NOT `+markingNoLogin("cl")+`, false) AS client_accepts
		FROM (SELECT mc.importer_shipment_id, mc.file_id, mc.source_row, mc.circulation_id, mc.handover_id, mc.client_shipment_id, count(*) AS n
			FROM marking_codes mc WHERE mc.importer_shipment_id IN ?
			GROUP BY mc.importer_shipment_id, mc.file_id, mc.source_row, mc.circulation_id, mc.handover_id, mc.client_shipment_id) c
		JOIN marking_files f ON f.id = c.file_id
		LEFT JOIN users cl ON cl.id = f.client_id
		LEFT JOIN marking_client_shipments k ON k.id = c.client_shipment_id
		LEFT JOIN users kc ON kc.id = k.client_id
		LEFT JOIN marking_importer_operations o ON o.id = c.circulation_id
		LEFT JOIN marking_importer_operations h ON h.id = c.handover_id
		GROUP BY c.importer_shipment_id, c.file_id, c.source_row, cl.id
		ORDER BY c.importer_shipment_id, c.file_id, c.source_row`, MarkingShipmentSent, MarkingShipmentAccepted,
		MarkingShipmentSent, MarkingShipmentAccepted, RoleClient, ids).
		Scan(&rows).Error; err != nil {
		return fmt.Errorf("read marking importer shipments progress: %w", err)
	}
	returned, err := r.markingReturnedByClient(ctx, importerID, true)
	if err != nil {
		return err
	}
	bins, err := r.MarkingHandoverBins(ctx, importerID)
	if err != nil {
		return err
	}
	for i := range shipments {
		shipments[i].ImporterBin = bins[0]
	}
	for _, row := range rows {
		if row.ClientID != 0 { // под ключом 0 — продавец
			row.ClientBin = bins[row.ClientID]
		}
		if row.Circulated > 0 {
			row.Returned = returned[markingReturnedKey{ShipmentID: row.ShipmentID, FileID: row.FileID, SourceRow: row.SourceRow}]
			byRow := returned[markingReturnedKey{FileID: row.FileID, SourceRow: row.SourceRow}]
			if row.Returned == nil || byRow != nil && byRow.At.After(row.Returned.At) {
				row.Returned = byRow
			}
		}
		shipment := &shipments[index[row.ShipmentID]]
		shipment.Progress = append(shipment.Progress, row)
	}
	return nil
}

// MarkingHandoverBins — ИИН/БИН из актов передач импортёра importerID: по id клиента — из последнего акта с ним, под
// ключом 0 — продавца из последнего акта. Чужие акты не читаются: что ввёл другой импортёр, этому не видно — в том числе
// удалённый, чьи операции достались ему по наследству (importer_deleted_name). Передачи без акта (details NULL) строк не дают.
// ponytail: каждый раз читает все передачи импортёра; станет медленно — хранить ИИН/БИН по паре «импортёр — клиент».
func (r *Repository) MarkingHandoverBins(ctx context.Context, importerID int64) (map[int64]string, error) {
	var rows []struct {
		ClientID int64
		Bin      string
	}
	if err := r.db.WithContext(ctx).Raw(`WITH acts AS (SELECT id, details FROM marking_importer_operations
			WHERE importer_id = ? AND importer_deleted_name IS NULL AND kind = ?)
		SELECT DISTINCT ON (client_id) client_id, bin FROM (
			SELECT id, 0 AS client_id, details->>'sellerBin' AS bin FROM acts
			UNION ALL
			SELECT a.id, (b.buyer->>'clientId')::bigint, b.buyer->>'bin' FROM acts a
			CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(a.details->'buyers') = 'array' THEN a.details->'buyers' ELSE '[]' END) AS b(buyer)
		) AS bins WHERE bin ~ '^[0-9]{12}$' ORDER BY client_id, id DESC`, importerID, MarkingOperationHandover).Scan(&rows).Error; err != nil {
		return nil, fmt.Errorf("read marking handover bins: %w", err)
	}
	bins := make(map[int64]string, len(rows))
	for _, row := range rows {
		bins[row.ClientID] = row.Bin
	}
	return bins, nil
}

// MarkingImporterShipment — передача импортёру id; нет — ErrNotFound.
func (r *Repository) MarkingImporterShipment(ctx context.Context, id int64) (MarkingImporterShipment, error) {
	var shipment MarkingImporterShipment
	err := r.markingImporterShipments(ctx).Where("s.id = ?", id).Take(&shipment).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return shipment, ErrNotFound
	}
	return shipment, err
}

// lockOwnMarkingImporterShipment — в транзакции tx передача id импортёру importerID под FOR UPDATE, ещё ждущая приёмки:
// нет или чужая — ErrNotFound, уже решена — ErrMarkingShipmentDecided; count (сколько кодов в ней видел импортёр; 0 — не
// сверять) не совпал — ErrMarkingShipmentRowChanged. Решение импортёра и возврат строк карго
// (RecallMarkingImporterShipmentRows) по одной передаче идут по очереди.
func lockOwnMarkingImporterShipment(tx *gorm.DB, id, importerID int64, count int) (MarkingImporterShipment, error) {
	var shipment MarkingImporterShipment
	err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND importer_id = ?", id, importerID).Take(&shipment).Error
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		return shipment, ErrNotFound
	case err != nil:
		return shipment, fmt.Errorf("lock marking importer shipment: %w", err)
	case shipment.Status != MarkingShipmentSent:
		return shipment, ErrMarkingShipmentDecided
	case count > 0 && count != shipment.CodeCount:
		return shipment, ErrMarkingShipmentRowChanged
	}
	return shipment, nil
}

// AcceptMarkingImporterShipment — импортёр importerID принимает передачу id (accepted) одной транзакцией; ошибки —
// lockOwnMarkingImporterShipment (count — сколько кодов он видел). missing — недостача (по одной на позицию): коды Codes
// возвращаются карго (importer_shipment_id NULL); все коды позиции — она rejected с причиной note, часть — accepted с
// Missing, MissingBoxes и note, остальные позиции — accepted. Без недостачи снимок не меняется. Позиции нет —
// ErrMarkingShipmentRowMissing; коды недостачи уже не в этой передаче или это все её коды — ErrMarkingShipmentRowChanged;
// ничего не изменено.
func (r *Repository) AcceptMarkingImporterShipment(ctx context.Context, id, importerID int64, count int, missing []MarkingShipmentMissing, note string) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		shipment, err := lockOwnMarkingImporterShipment(tx, id, importerID, count)
		if err != nil {
			return err
		}
		values, err := markingAcceptance(tx, "importer_shipment_id", "importer_shipment_id = NULL", id, shipment.CodeCount, shipment.Items, missing, note)
		if err != nil {
			return err
		}
		if err := tx.Model(&MarkingImporterShipment{}).Where("id = ?", id).Updates(values).Error; err != nil {
			return fmt.Errorf("accept marking importer shipment: %w", err)
		}
		return nil
	})
}

// markingAcceptance — в транзакции tx поля приёмки (accepted) передачи id, которую решают целиком (импортёру, клиенту):
// codeCount — её коды, raw — снимок items; коды недостачи missing возвращаются отправителю (column, back —
// returnMissingCodes), решение — в items; правила и ошибки — AcceptMarkingImporterShipment. Записывает вызывающий.
func markingAcceptance(tx *gorm.DB, column, back string, id int64, codeCount int, raw JSON, missing []MarkingShipmentMissing, note string) (map[string]any, error) {
	now := time.Now()
	values := map[string]any{"status": MarkingShipmentAccepted, "decided_at": now}
	if len(missing) == 0 {
		return values, nil
	}
	var items []MarkingShipmentItem
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil, fmt.Errorf("read marking shipment items: %w", err)
	}
	index := make(map[MarkingShipmentRow]int, len(items))
	for i := range items {
		items[i].Status, items[i].DecidedAt = MarkingShipmentAccepted, &now
		index[MarkingShipmentRow{FileID: items[i].FileID, SourceRow: items[i].SourceRow}] = i
	}
	returned := 0
	for _, m := range missing {
		i, ok := index[MarkingShipmentRow{FileID: m.FileID, SourceRow: m.SourceRow}]
		if !ok {
			return nil, ErrMarkingShipmentRowMissing
		}
		if err := returnMissingCodes(tx, column, back, id, m); err != nil {
			return nil, err
		}
		returned += len(m.Codes)
		items[i].Note = note
		if len(m.Codes) >= items[i].Count {
			items[i].Status = MarkingShipmentRejected
		} else {
			items[i].Missing, items[i].MissingBoxes = len(m.Codes), m.Boxes
		}
	}
	if returned >= codeCount {
		return nil, ErrMarkingShipmentRowChanged
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		return nil, err
	}
	values["items"] = JSON(encoded)
	return values, nil
}

// RejectMarkingImporterShipment — импортёр importerID отклоняет передачу id с причиной note (rejected) и той же
// транзакцией возвращает её коды карго (importer_shipment_id NULL); ошибки — lockOwnMarkingImporterShipment (count —
// сколько кодов он видел), тогда коды не трогаются.
func (r *Repository) RejectMarkingImporterShipment(ctx context.Context, id, importerID int64, count int, note string) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, err := lockOwnMarkingImporterShipment(tx, id, importerID, count); err != nil {
			return err
		}
		if err := tx.Model(&MarkingImporterShipment{}).Where("id = ?", id).
			Updates(map[string]any{"status": MarkingShipmentRejected, "note": note, "decided_at": time.Now()}).Error; err != nil {
			return fmt.Errorf("reject marking importer shipment: %w", err)
		}
		if err := tx.Model(&MarkingCode{}).Where("importer_shipment_id = ?", id).Update("importer_shipment_id", nil).Error; err != nil {
			return fmt.Errorf("return marking codes to cargo: %w", err)
		}
		return nil
	})
}

// UndoMarkingImporterShipment — импортёр importerID отменяет ошибочную приёмку передачи id целиком: она снова ждёт решения
// (sent, decided_at NULL), её коды остаются в ней. Ничего не изменено: передачи нет или чужая, импортёр уже не
// действующий — ErrNotFound; не принята — ErrMarkingShipmentNotAccepted; карго удалён или уже не логист (отказ вернул бы
// коды тому, кто их не увидит) — ErrMarkingCargoGone; принята с недостачей — ErrMarkingShipmentPartial; хоть один код
// введён в оборот — ErrMarkingShipmentCirculated. Передача без логистики (markingDirect) ждать решения не может: её коды — снова у
// заказа, обе её записи удаляются — deleted.
//
// Блокировки — по порядку: замок операций импортёра (lockMarkingImporterOperations), импортёр и карго в users (KEY SHARE
// по id), передача (FOR UPDATE); коды не меняются и не блокируются. Замок — первым, как в CreateMarkingImporterOperation:
// та читает статус передачи без блокировки её строки — без замка ввела бы в оборот коды по прежнему accepted; здесь
// коды читаются уже после её записи. Сотрудники — раньше передачи: UpdateUser и DeleteUser берут FOR UPDATE сотрудника
// раньше его передач — либо закончились (импортёр не найден, карго — ErrMarkingCargoGone), либо ждут отмены: импортёру
// отклонят снова ждущую передачу, карго посчитают её коды за ним. Круга нет: advisory-замок те не берут;
// CreateMarkingImporterShipment (свой замок карго, импортёр KEY SHARE, свободные коды карго) этой передачи не касается;
// RecallMarkingImporterShipmentRows (замок карго, передачи, коды) после передачи не ждёт ни сотрудников, ни замка
// импортёра, а эта после передачи не ждёт никого.
func (r *Repository) UndoMarkingImporterShipment(ctx context.Context, id, importerID int64) (deleted bool, err error) {
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockMarkingImporterOperations(tx, importerID); err != nil {
			return err
		}
		var active []int64 // действующий импортёр и карго передачи, если он ещё логист (отключённый — можно: вход ему вернут)
		if err := tx.Raw(`SELECT id FROM users WHERE id = ? AND role = ? AND disabled_at IS NULL
				OR id = (SELECT cargo_id FROM marking_importer_shipments WHERE id = ?) AND role = ?
			ORDER BY id FOR KEY SHARE`, importerID, RoleImporter, id, RoleCargo).Scan(&active).Error; err != nil {
			return fmt.Errorf("lock marking importer and cargo: %w", err)
		}
		if !slices.Contains(active, importerID) {
			return ErrNotFound
		}
		var shipment MarkingImporterShipment
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND importer_id = ?", id, importerID).Take(&shipment).Error
		switch {
		case errors.Is(err, gorm.ErrRecordNotFound):
			return ErrNotFound
		case err != nil:
			return fmt.Errorf("lock marking importer shipment: %w", err)
		case shipment.Status != MarkingShipmentAccepted:
			return ErrMarkingShipmentNotAccepted
		}
		if err := tx.Raw(`SELECT EXISTS (SELECT 1 FROM marking_shipments WHERE direct_id = ?)`, id).Scan(&deleted).Error; err != nil {
			return fmt.Errorf("check direct marking shipment: %w", err)
		}
		if !deleted && (shipment.CargoDeletedName != nil || !slices.Contains(active, shipment.CargoID)) {
			return ErrMarkingCargoGone
		}
		var items []MarkingShipmentItem
		if err := json.Unmarshal(shipment.Items, &items); err != nil {
			return fmt.Errorf("read marking importer shipment items: %w", err)
		}
		if slices.ContainsFunc(items, func(item MarkingShipmentItem) bool { return !item.Waiting() }) {
			return ErrMarkingShipmentPartial
		}
		var circulated bool
		if err := tx.Raw(`SELECT EXISTS (SELECT 1 FROM marking_codes WHERE importer_shipment_id = ? AND circulation_id IS NOT NULL)`, id).
			Scan(&circulated).Error; err != nil {
			return fmt.Errorf("check circulated marking codes: %w", err)
		}
		if circulated {
			return ErrMarkingShipmentCirculated
		}
		if deleted {
			return deleteMarkingDirectShipment(tx, id)
		}
		if err := tx.Model(&MarkingImporterShipment{}).Where("id = ?", id).
			Updates(map[string]any{"status": MarkingShipmentSent, "decided_at": nil}).Error; err != nil {
			return fmt.Errorf("undo marking importer shipment: %w", err)
		}
		return nil
	})
	return deleted && err == nil, err
}

// deleteMarkingDirectShipment — в транзакции tx возвращает коды накладной без логистики id заказу (отметка «Коды нанесены» у строк
// остаётся) и удаляет накладную вместе с её передачей: как отзыв последней строки, следа она не оставляет. Состав у обеих
// записей один: принятую передачу отправитель не меняет, а с недостачей свою накладную не принимают.
func deleteMarkingDirectShipment(tx *gorm.DB, id int64) error {
	if err := tx.Model(&MarkingCode{}).Where("importer_shipment_id = ?", id).
		Updates(map[string]any{"importer_shipment_id": nil, "shipment_id": nil, "cargo_accepted": false}).Error; err != nil {
		return fmt.Errorf("return direct marking codes: %w", err)
	}
	if err := tx.Where("direct_id = ?", id).Delete(&MarkingShipment{}).Error; err != nil {
		return fmt.Errorf("delete direct marking shipment: %w", err)
	}
	if err := tx.Delete(&MarkingImporterShipment{}, id).Error; err != nil {
		return fmt.Errorf("delete direct marking importer shipment: %w", err)
	}
	return nil
}

// MarkingRecalledShipment — передача импортёру ImporterID (0 — он удалён), из которой карго вернуло строки, Count — их кодов;
// Deleted — строк в ней не осталось, и она удалена.
type MarkingRecalledShipment struct {
	ID         int64
	ImporterID int64
	Count      int
	Deleted    bool
}

// RecallMarkingImporterShipmentRows — карго cargoID возвращает себе строки rows (повтор — один раз) из всех своих
// передач импортёрам, ещё ждущих приёмки, одной транзакцией: коды — снова у карго (importer_shipment_id NULL), позиции
// удаляются из items, code_count — минус их count, changed_at — сейчас; передача без позиций удаляется. Хоть у одной
// строки нет ждущих кодов у импортёра — ничего не изменено: ErrMarkingShipmentDecided (принял или отклонил), а когда таких
// строк нет ни в одной передаче карго (не отправляли или уже вернуло) — ErrMarkingShipmentRowMissing. Возвращает затронутые
// передачи — для уведомлений их импортёрам.
//
// Блокировки — по порядку: замок передач карго (как CreateMarkingImporterShipment), передачи с этими строками (FOR
// UPDATE по id: с решением импортёра — по очереди), коды.
func (r *Repository) RecallMarkingImporterShipmentRows(ctx context.Context, cargoID int64, rows []MarkingShipmentRow) ([]MarkingRecalledShipment, error) {
	found := make(map[MarkingShipmentRow]bool, len(rows))
	pairs := make([][]any, 0, len(rows))
	for _, row := range rows {
		key := MarkingShipmentRow{FileID: row.FileID, SourceRow: row.SourceRow}
		if _, ok := found[key]; !ok {
			found[key] = false
			pairs = append(pairs, []any{row.FileID, row.SourceRow})
		}
	}
	var recalled []MarkingRecalledShipment
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockMarkingImporterShipmentCargo(tx, cargoID); err != nil {
			return err
		}
		var shipments []MarkingImporterShipment
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("cargo_id = ? AND status = ?", cargoID, MarkingShipmentSent).
			Where("id IN (SELECT importer_shipment_id FROM marking_codes WHERE (file_id, source_row) IN ? AND importer_shipment_id IS NOT NULL)", pairs).
			Order("id").Find(&shipments).Error; err != nil {
			return fmt.Errorf("lock marking importer shipments: %w", err)
		}
		now := time.Now()
		for _, shipment := range shipments {
			var items []MarkingShipmentItem
			if err := json.Unmarshal(shipment.Items, &items); err != nil {
				return fmt.Errorf("read marking importer shipment items: %w", err)
			}
			count := shipment.CodeCount
			kept := make([]MarkingShipmentItem, 0, len(items))
			for _, item := range items {
				key := MarkingShipmentRow{FileID: item.FileID, SourceRow: item.SourceRow}
				if _, ok := found[key]; !ok {
					kept = append(kept, item)
					continue
				}
				found[key] = true
				count -= item.Count
			}
			if err := tx.Exec(`UPDATE marking_codes SET importer_shipment_id = NULL WHERE importer_shipment_id = ? AND (file_id, source_row) IN ?`, shipment.ID, pairs).Error; err != nil {
				return fmt.Errorf("recall marking importer shipment codes: %w", err)
			}
			importer := shipment.ImporterID
			if shipment.ImporterDeletedName != nil {
				importer = 0 // импортёр удалён, importer_id — наследник: уведомлять некого
			}
			recalled = append(recalled, MarkingRecalledShipment{ID: shipment.ID, ImporterID: importer, Count: shipment.CodeCount - count, Deleted: len(kept) == 0})
			if len(kept) == 0 {
				if err := tx.Delete(&MarkingImporterShipment{}, shipment.ID).Error; err != nil {
					return fmt.Errorf("delete marking importer shipment: %w", err)
				}
				continue
			}
			encoded, err := json.Marshal(kept)
			if err != nil {
				return err
			}
			if err := tx.Model(&MarkingImporterShipment{}).Where("id = ?", shipment.ID).
				Updates(map[string]any{"items": JSON(encoded), "code_count": count, "changed_at": now}).Error; err != nil {
				return fmt.Errorf("recall marking importer shipment rows: %w", err)
			}
		}
		missing := false
		for key, ok := range found {
			if ok {
				continue
			}
			missing = true
			var decided bool
			if err := tx.Raw(`SELECT EXISTS (SELECT 1 FROM marking_importer_shipments WHERE cargo_id = ? AND items @> ?::jsonb)`, cargoID,
				fmt.Sprintf(`[{"fileId":%d,"sourceRow":%d}]`, key.FileID, key.SourceRow)).Scan(&decided).Error; err != nil {
				return fmt.Errorf("find decided marking importer shipment: %w", err)
			}
			if decided {
				return ErrMarkingShipmentDecided
			}
		}
		if missing {
			return ErrMarkingShipmentRowMissing
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return recalled, nil
}

// MarkingImporterShipmentCodes — коды передачи импортёру id, как MarkingShipmentCodes.
func (r *Repository) MarkingImporterShipmentCodes(ctx context.Context, id int64) ([]MarkingCode, error) {
	codes := []MarkingCode{}
	err := r.db.WithContext(ctx).Model(&MarkingCode{}).Select("id, file_id, source_row, code").Where("importer_shipment_id = ?", id).
		Order("file_id, source_row, id").Find(&codes).Error
	return codes, err
}

// rejectImporterShipments — в транзакции tx отклоняет с причиной note все передачи импортёру importerID, ещё ждущие
// приёмки (удалён, заблокирован, сменил роль: решать их больше некому), с отметкой «отклонила система», и возвращает
// их коды карго. Порядок — как rejectCargoShipments: сначала статус (передачи блокируются по id, как в
// RecallMarkingImporterShipmentRows, — без взаимной блокировки), коды — только у отклонённых сейчас.
func rejectImporterShipments(tx *gorm.DB, importerID int64, note string) error {
	var ids []int64
	if err := tx.Raw(`UPDATE marking_importer_shipments SET status = ?, note = ?, decided_at = ?, rejected_by_system = true
		WHERE id = ANY(ARRAY(SELECT id FROM marking_importer_shipments WHERE importer_id = ? AND status = ? ORDER BY id FOR UPDATE)) RETURNING id`,
		MarkingShipmentRejected, note, time.Now(), importerID, MarkingShipmentSent).Scan(&ids).Error; err != nil {
		return fmt.Errorf("reject importer shipments: %w", err)
	}
	if len(ids) == 0 {
		return nil
	}
	if err := tx.Model(&MarkingCode{}).Where("importer_shipment_id IN ?", ids).Update("importer_shipment_id", nil).Error; err != nil {
		return fmt.Errorf("return marking codes to cargo: %w", err)
	}
	return nil
}
