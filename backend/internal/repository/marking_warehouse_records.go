package repository

// Склад маркировок администратора: списания с тем, что стало со строкой, снимки удалённых заказов, накладные с отказом или
// недостачей и путь одного кода. Только чтение, кроме «кто платит» у списания.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"gorm.io/gorm"
)

// MarkingWriteoffUnknown — причина у кодов архива без записанного списания.
const MarkingWriteoffUnknown = "unknown"

// Виды накладных на складе маркировок.
const (
	MarkingBillCargo    = "cargo"    // клиент → логистика (marking_shipments)
	MarkingBillImporter = "importer" // логистика → импортёр (marking_importer_shipments)
	MarkingBillClient   = "client"   // импортёр → клиент (marking_client_shipments)
)

// MarkingWriteoffRecord — списание для администратора. ID 0 — коды архива без записанного списания (причина
// MarkingWriteoffUnknown, за счёт компании). SourceRow 0 — списан весь заказ: RowsCount — сколько в нём было строк. DeletedID —
// снимок удалённого заказа: он есть и у прежних списаний строк заказа, который удалили позже. RowBefore —
// строка до списания (пусто — неизвестна), RowNow — строка с тем же номером в нынешнем заказе (пусто — её или заказа уже
// нет); SentCount, ReturnedAt, CreatedByRole — о нынешнем заказе. LiveCodes, LiveAt — коды, которые есть у строки сейчас, и
// самая ранняя их выдача.
type MarkingWriteoffRecord struct {
	ID         int64
	At         time.Time
	FileID     int64
	FileName   string
	ClientName string
	SourceRow  int
	RowNo      int
	RowBefore  JSON
	Reason     string
	ByName     string
	CodeCount  int
	Ours       bool
	IssuedAt   *time.Time
	DeletedID  int64
	RowsCount  int

	RowNow        JSON
	SentCount     int
	ReturnedAt    *time.Time
	CreatedByRole string
	LiveCodes     int
	LiveAt        *time.Time
}

// MarkingWriteoffs — списания за [from, to), последние сверху; коды архива без списания — по строке заказа и времени удаления.
// Таблица каждого нынешнего заказа разбирается один раз (n), а не на каждое его списание.
func (r *Repository) MarkingWriteoffs(ctx context.Context, from, to time.Time) ([]MarkingWriteoffRecord, error) {
	var records []MarkingWriteoffRecord
	err := r.db.WithContext(ctx).Raw(`WITH e AS MATERIALIZED (
			SELECT w.id, w.created_at AS at, w.file_id, w.file_name, w.client_name, COALESCE(w.source_row, 0) AS source_row, w.row_no, w.row_before,
				w.reason, w.by_name, w.code_count::bigint AS code_count, w.ours,
				(SELECT min(c.issued_at) FROM marking_written_codes c WHERE c.writeoff_id = w.id) AS issued_at
			FROM marking_writeoffs w WHERE w.created_at >= ? AND w.created_at < ?
			UNION ALL
			SELECT 0, l.written_at, l.file_id, COALESCE(f.name, ''), `+markingClientName+`, l.source_row, NULL, NULL, ?, '', l.n, true, l.issued_at
			FROM (SELECT file_id, source_row, written_at, count(*) AS n, min(issued_at) AS issued_at FROM marking_written_codes
				WHERE writeoff_id IS NULL AND written_at >= ? AND written_at < ? GROUP BY file_id, source_row, written_at) l
			LEFT JOIN marking_files f ON f.id = l.file_id LEFT JOIN users cl ON cl.id = f.client_id
		), n AS MATERIALIZED (
			SELECT DISTINCT ON (f.id, (t.row->>'sourceRow')::int) f.id AS file_id, (t.row->>'sourceRow')::int AS source_row, t.n AS row_no, t.row
			FROM marking_files f
			CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(f.table_rows) = 'array' THEN f.table_rows ELSE '[]' END) WITH ORDINALITY AS t(row, n)
			WHERE f.id = ANY(ARRAY(SELECT e.file_id FROM e)) AND (f.id, (t.row->>'sourceRow')::int) IN (SELECT e.file_id, e.source_row FROM e)
			ORDER BY f.id, (t.row->>'sourceRow')::int, t.n DESC
		), live AS MATERIALIZED (
			SELECT c.file_id, c.source_row, count(*) AS n, min(c.issued_at) AS at FROM marking_codes c
			WHERE (c.file_id, c.source_row) IN (SELECT e.file_id, e.source_row FROM e) GROUP BY c.file_id, c.source_row
		)
		SELECT e.id, e.at, e.file_id, e.file_name, e.client_name, e.source_row, COALESCE(e.row_no, n.row_no, 0) AS row_no, e.row_before, e.reason, e.by_name,
			e.code_count, e.ours, e.issued_at, COALESCE(d.id, 0) AS deleted_id, CASE WHEN e.source_row = 0 THEN COALESCE(d.row_count, 0) ELSE 0 END AS rows_count,
			n.row AS row_now, COALESCE(f.sent_count, 0) AS sent_count, f.returned_at, COALESCE(u.role, '') AS created_by_role,
			COALESCE(live.n, 0) AS live_codes, live.at AS live_at
		FROM e
		LEFT JOIN marking_deleted_files d ON d.file_id = e.file_id
		LEFT JOIN marking_files f ON f.id = e.file_id LEFT JOIN users u ON u.id = f.created_by
		LEFT JOIN n ON n.file_id = e.file_id AND n.source_row = e.source_row
		LEFT JOIN live ON live.file_id = e.file_id AND live.source_row = e.source_row
		ORDER BY e.at DESC, e.id DESC, e.file_id, e.source_row`, from, to, MarkingWriteoffUnknown, from, to).Scan(&records).Error
	if err != nil {
		return nil, fmt.Errorf("read marking writeoffs: %w", err)
	}
	return records, nil
}

// SetMarkingWriteoffOurs — кто платит за списание id: ours — компания, иначе клиент; записи нет — ErrNotFound.
func (r *Repository) SetMarkingWriteoffOurs(ctx context.Context, id int64, ours bool) error {
	result := r.db.WithContext(ctx).Exec(`UPDATE marking_writeoffs SET ours = ? WHERE id = ?`, ours, id)
	if result.Error != nil {
		return fmt.Errorf("set marking writeoff payer: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return ErrNotFound
	}
	return nil
}

// MarkingWrittenCode — списанный код: когда выдан и когда списан.
type MarkingWrittenCode struct {
	Code      string
	IssuedAt  time.Time
	WrittenAt time.Time
}

// MarkingWriteoffCodes — имя заказа списания id и его коды по строкам в порядке списания; записи нет — ErrNotFound.
func (r *Repository) MarkingWriteoffCodes(ctx context.Context, id int64) (string, []MarkingWrittenCode, error) {
	var names []string
	if err := r.db.WithContext(ctx).Raw(`SELECT file_name FROM marking_writeoffs WHERE id = ?`, id).Scan(&names).Error; err != nil {
		return "", nil, fmt.Errorf("read marking writeoff: %w", err)
	}
	if len(names) == 0 {
		return "", nil, ErrNotFound
	}
	var codes []MarkingWrittenCode
	if err := r.db.WithContext(ctx).Raw(`SELECT code, issued_at, written_at FROM marking_written_codes WHERE writeoff_id = ? ORDER BY source_row, id`, id).
		Scan(&codes).Error; err != nil {
		return "", nil, fmt.Errorf("read written marking codes: %w", err)
	}
	return names[0], codes, nil
}

// MarkingDeletedFile — снимок удалённого заказа (таблица marking_deleted_files); WriteoffID nil — кодов у него не было.
type MarkingDeletedFile struct {
	ID            int64
	FileID        int64
	Name          string
	Sheet         string
	ClientName    string
	ImporterName  string
	AuthorName    string
	FileCreatedAt time.Time
	SentAt        *time.Time
	RowCount      int
	CodeCount     int
	Stage         string
	TableRows     JSON
	WriteoffID    *int64
	DeletedByName string
	DeletedAt     time.Time
}

func (MarkingDeletedFile) TableName() string { return "marking_deleted_files" }

// MarkingDeletedFiles — снимки заказов, удалённых за [from, to), последние сверху, без таблиц (TableRows пуст).
func (r *Repository) MarkingDeletedFiles(ctx context.Context, from, to time.Time) ([]MarkingDeletedFile, error) {
	var files []MarkingDeletedFile
	err := r.db.WithContext(ctx).Omit("table_rows").Where("deleted_at >= ? AND deleted_at < ?", from, to).Order("deleted_at DESC, id DESC").Find(&files).Error
	if err != nil {
		return nil, fmt.Errorf("read deleted marking files: %w", err)
	}
	return files, nil
}

// MarkingDeletedFile — снимок id с таблицей; нет — ErrNotFound.
func (r *Repository) MarkingDeletedFile(ctx context.Context, id int64) (MarkingDeletedFile, error) {
	var file MarkingDeletedFile
	err := r.db.WithContext(ctx).Where("id = ?", id).Take(&file).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return file, ErrNotFound
	}
	return file, err
}

// MarkingRefusedBill — накладная вида Kind, в которой что-то отклонено или не приехало: From, To — отправитель и получатель
// (удалённые — под сохранённым именем), Items — её позиции.
type MarkingRefusedBill struct {
	Kind             string
	ID               int64
	From, To         string
	Status, Note     string
	RejectedBySystem bool
	CodeCount        int
	DecidedAt        *time.Time
	Items            []MarkingShipmentItem
}

// MarkingRefusedBills — накладные всех видов с отказом (всей накладной или позиции) или недостачей, решения по которым могли
// быть в [from, to): какие позиции решены именно тогда, смотрит вызывающий. decided_at накладной не раньше решений по её
// позициям, а у накладной логистике, где решены не все строки, его ещё нет.
// ponytail: условие по items — без индекса; колонка-признак, если накладных станут десятки тысяч.
func (r *Repository) MarkingRefusedBills(ctx context.Context, from, to time.Time) ([]MarkingRefusedBill, error) {
	refused := func(query *gorm.DB) *gorm.DB {
		return query.Where(`s.created_at < ? AND (s.decided_at IS NULL OR s.decided_at >= ?) AND (s.status = ? OR jsonb_path_exists(s.items, CAST(? AS jsonpath)))`,
			to, from, MarkingShipmentRejected, `$[*] ? (@.missing > 0 || @.status == "`+MarkingShipmentRejected+`")`)
	}
	var bills []MarkingRefusedBill
	add := func(bill MarkingRefusedBill, items JSON) error {
		if err := json.Unmarshal(items, &bill.Items); err != nil {
			return fmt.Errorf("read marking bill items: %w", err)
		}
		bills = append(bills, bill)
		return nil
	}

	var cargo []MarkingShipment
	if err := refused(r.markingShipments(ctx)).Find(&cargo).Error; err != nil {
		return nil, fmt.Errorf("read refused marking shipments: %w", err)
	}
	for _, s := range cargo {
		if err := add(MarkingRefusedBill{Kind: MarkingBillCargo, ID: s.ID, From: s.ClientName, To: s.CargoName, Status: s.Status, Note: s.Note,
			RejectedBySystem: s.RejectedBySystem, CodeCount: s.CodeCount, DecidedAt: s.DecidedAt}, s.Items); err != nil {
			return nil, err
		}
	}
	var importer []MarkingImporterShipment
	if err := refused(r.markingImporterShipments(ctx)).Find(&importer).Error; err != nil {
		return nil, fmt.Errorf("read refused marking importer shipments: %w", err)
	}
	for _, s := range importer {
		if err := add(MarkingRefusedBill{Kind: MarkingBillImporter, ID: s.ID, From: s.CargoName, To: s.ImporterName, Status: s.Status, Note: s.Note,
			RejectedBySystem: s.RejectedBySystem, CodeCount: s.CodeCount, DecidedAt: s.DecidedAt}, s.Items); err != nil {
			return nil, err
		}
	}
	var client []MarkingClientShipment
	if err := refused(r.markingClientShipments(ctx)).Find(&client).Error; err != nil {
		return nil, fmt.Errorf("read refused marking client shipments: %w", err)
	}
	for _, s := range client {
		if err := add(MarkingRefusedBill{Kind: MarkingBillClient, ID: s.ID, From: s.ImporterName, To: s.ClientName, Status: s.Status, Note: s.Note,
			RejectedBySystem: s.RejectedBySystem, CodeCount: s.CodeCount, DecidedAt: s.DecidedAt}, s.Items); err != nil {
			return nil, err
		}
	}
	return bills, nil
}

// MarkingBillRow — строка SourceRow заказа FileID в накладной BillID: CreatedAt — когда накладную создали, а если коды строки
// дослали позже (MarkingShipmentItem.AddedAt) — когда дослали.
type MarkingBillRow struct {
	BillID    int64
	CreatedAt time.Time
	FileID    int64
	SourceRow int
}

// MarkingBillRowsAfter — строки заказов files, попавшие в накладные вида kind (MarkingBill…) позже after: накладная создана
// или строка в неё дослана; files пуст — пусто без запроса. Накладная импортёру без логистики (markingDirect) — не в счёт: отклонённое импортёром вернулось логисту, а она —
// от владельца заказа.
func (r *Repository) MarkingBillRowsAfter(ctx context.Context, kind string, after time.Time, files []int64) ([]MarkingBillRow, error) {
	if len(files) == 0 {
		return nil, nil
	}
	from := map[string]string{MarkingBillCargo: "marking_shipments s", MarkingBillImporter: "marking_importer_shipments s", MarkingBillClient: "marking_client_shipments s"}[kind]
	where := ""
	if kind == MarkingBillImporter {
		where = " AND NOT " + markingDirect
	}
	var rows []MarkingBillRow
	err := r.db.WithContext(ctx).Raw(`SELECT s.id AS bill_id, COALESCE((e.item->>'addedAt')::timestamptz, s.created_at) AS created_at, (e.item->>'fileId')::bigint AS file_id,
			(e.item->>'sourceRow')::int AS source_row
		FROM `+from+` CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.items) = 'array' THEN s.items ELSE '[]' END) AS e(item)
		WHERE COALESCE((e.item->>'addedAt')::timestamptz, s.created_at) > ? AND (e.item->>'fileId')::bigint IN ?`+where, after, files).Scan(&rows).Error
	if err != nil {
		return nil, fmt.Errorf("read later marking bills: %w", err)
	}
	return rows, nil
}

// MarkingCodeTrail — путь одного кода. Row — его строка заказа (пусто — неизвестна), RowNo — её порядковый номер (0 — тоже).
//
// Живой код: OwnerName — владелец кодов заказа (markingHolder, а пока его нет — клиент заказа); накладная логистике — BillID (0 —
// не отправлен), SentBy — кто отправил (сотрудник за клиента или сам клиент), Direct — без логистики; CargoAt — когда
// логист принял строку; накладная импортёру — ImporterBillID; CirculatedAt, HandedAt — операции импортёра (nil — не было);
// накладная клиенту — ClientBillID (0 — нет: принимать было некому).
//
// Списанный (Written): WrittenAt, WrittenBy, Reason — списание (без записи — "" и MarkingWriteoffUnknown), DeletedID — снимок
// удалённого заказа; ни заказа, ни снимка — FileID 0.
type MarkingCodeTrail struct {
	Code         string
	FileID       int64
	FileName     string
	ClientName   string
	ImporterName string
	SourceRow    int
	RowNo        int
	Row          JSON
	IssuedAt     time.Time

	OwnerName     string
	BillID        int64
	Direct        bool
	SentAt        *time.Time
	SentBy        string
	CargoAccepted bool
	CargoAt       *time.Time
	CargoName     string

	ImporterBillID   int64
	ToImporterAt     *time.Time
	ToImporterBy     string
	ImporterAccepted bool
	ImporterAt       *time.Time
	ImporterTo       string

	CirculatedAt   *time.Time
	CirculatedBy   string
	HandedAt       *time.Time
	HandedBy       string
	ClientBillID   int64
	ClientAccepted bool
	ClientAt       *time.Time
	ClientTo       string

	Written   bool
	WrittenAt time.Time
	WrittenBy string
	Reason    string
	DeletedID int64
}

// markingTableRow — LATERAL-подзапрос: строка с номером sourceRow из таблицы заказа table (table_rows) и её порядковый номер
// row_no; номер дважды — последняя (как разбор таблицы в Go).
func markingTableRow(table, sourceRow string) string {
	return `LATERAL (SELECT t.n AS row_no, t.row FROM jsonb_array_elements(CASE WHEN jsonb_typeof(` + table + `) = 'array' THEN ` + table + ` ELSE '[]' END)
		WITH ORDINALITY AS t(row, n) WHERE (t.row->>'sourceRow')::int = ` + sourceRow + ` ORDER BY t.n DESC LIMIT 1)`
}

// MarkingCodeTrail — путь кода code: живого, а если такого нет — списанного последним; нет нигде — ErrNotFound.
func (r *Repository) MarkingCodeTrail(ctx context.Context, code string) (MarkingCodeTrail, error) {
	var trails []MarkingCodeTrail
	err := r.db.WithContext(ctx).Raw(`SELECT c.code, c.file_id, f.name AS file_name, `+markingClientName+`, `+markingOrderImporterName+` AS importer_name,
			c.source_row, COALESCE(n.row_no, 0) AS row_no, n.row AS "row", c.issued_at,
			COALESCE(NULLIF(o.name, ''), o.email, NULLIF(cl.name, ''), cl.email, '') AS owner_name,
			COALESCE(s.id, 0) AS bill_id, s.direct_id IS NOT NULL AS direct, s.created_at AS sent_at,
			COALESCE(`+markingImporterName("sb")+`, s.client_deleted_name, NULLIF(sc.name, ''), sc.email, '') AS sent_by,
			c.shipment_id IS NOT NULL AND (c.cargo_accepted OR s.status = ?) AS cargo_accepted,
			COALESCE((SELECT max((e.item->>'decidedAt')::timestamptz) FROM jsonb_array_elements(s.items) AS e(item)
				WHERE (e.item->>'fileId')::bigint = c.file_id AND (e.item->>'sourceRow')::int = c.source_row), s.decided_at) AS cargo_at,
			COALESCE(s.cargo_deleted_name, NULLIF(sg.name, ''), sg.email, '') AS cargo_name,
			COALESCE(i.id, 0) AS importer_bill_id, i.created_at AS to_importer_at, COALESCE(i.cargo_deleted_name, NULLIF(ig.name, ''), ig.email, '') AS to_importer_by,
			COALESCE(i.status = ?, false) AS importer_accepted, i.decided_at AS importer_at, COALESCE(i.importer_deleted_name, `+markingImporterName("im")+`, '') AS importer_to,
			p.created_at AS circulated_at, COALESCE(p.importer_deleted_name, `+markingImporterName("pm")+`, '') AS circulated_by,
			h.created_at AS handed_at, COALESCE(h.importer_deleted_name, `+markingImporterName("hm")+`, '') AS handed_by,
			COALESCE(k.id, 0) AS client_bill_id, COALESCE(k.status = ?, false) AS client_accepted, k.decided_at AS client_at, COALESCE(`+markingRecipientName+`, '') AS client_to
		FROM marking_codes c JOIN marking_files f ON f.id = c.file_id `+markingPeopleJoins+`
		LEFT JOIN `+markingTableRow("f.table_rows", "c.source_row")+` n ON true
		LEFT JOIN users o ON o.id = `+markingHolder+`
		LEFT JOIN marking_shipments s ON s.id = c.shipment_id
		LEFT JOIN users sb ON sb.id = s.sent_by LEFT JOIN users sc ON sc.id = s.client_id LEFT JOIN users sg ON sg.id = s.cargo_id
		LEFT JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
		LEFT JOIN users ig ON ig.id = i.cargo_id LEFT JOIN users im ON im.id = i.importer_id
		LEFT JOIN marking_importer_operations p ON p.id = c.circulation_id LEFT JOIN users pm ON pm.id = p.importer_id
		LEFT JOIN marking_importer_operations h ON h.id = c.handover_id LEFT JOIN users hm ON hm.id = h.importer_id
		LEFT JOIN marking_client_shipments k ON k.id = c.client_shipment_id LEFT JOIN users kc ON kc.id = k.client_id
		WHERE c.code = ?`, MarkingShipmentAccepted, MarkingShipmentAccepted, MarkingShipmentAccepted, code).Scan(&trails).Error
	if err != nil {
		return MarkingCodeTrail{}, fmt.Errorf("read marking code: %w", err)
	}
	if len(trails) > 0 {
		return trails[0], nil
	}
	// Списание записывает имена и строку само; у списания всего заказа строка — в снимке, у кодов без списания — только в
	// нынешнем заказе, если он ещё есть.
	err = r.db.WithContext(ctx).Raw(`SELECT c.code, true AS written, CASE WHEN f.id IS NULL AND d.id IS NULL THEN 0 ELSE c.file_id END AS file_id,
			COALESCE(w.file_name, f.name, d.name, '') AS file_name,
			COALESCE(w.client_name, d.client_name, NULLIF(cl.name, ''), cl.email, '') AS client_name,
			COALESCE(w.importer_name, d.importer_name, `+markingOrderImporterName+`) AS importer_name,
			c.source_row, COALESCE(w.row_no, dn.row_no, n.row_no, 0) AS row_no, COALESCE(w.row_before, dn.row, n.row) AS "row", c.issued_at,
			c.written_at, COALESCE(w.by_name, '') AS written_by, COALESCE(w.reason, ?) AS reason, COALESCE(d.id, 0) AS deleted_id
		FROM marking_written_codes c
		LEFT JOIN marking_writeoffs w ON w.id = c.writeoff_id
		LEFT JOIN marking_deleted_files d ON d.file_id = c.file_id
		LEFT JOIN marking_files f ON f.id = c.file_id `+markingPeopleJoins+`
		LEFT JOIN `+markingTableRow("d.table_rows", "c.source_row")+` dn ON true
		LEFT JOIN `+markingTableRow("f.table_rows", "c.source_row")+` n ON true
		WHERE c.code = ? ORDER BY c.written_at DESC, c.id DESC LIMIT 1`, MarkingWriteoffUnknown, code).Scan(&trails).Error
	if err != nil {
		return MarkingCodeTrail{}, fmt.Errorf("read written marking code: %w", err)
	}
	if len(trails) == 0 {
		return MarkingCodeTrail{}, ErrNotFound
	}
	return trails[0], nil
}
