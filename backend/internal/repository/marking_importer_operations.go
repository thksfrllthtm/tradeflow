package repository

// Маркировки, склад импортёра: коды принятых им передач от карго, ввод в оборот и передача клиенту (миграция 000092).
// Код у импортёра — в принятой им передаче от карго (marking_importer_shipments accepted): без операций
// (circulation_id NULL) — принят, введён в оборот (circulation_id есть, handover_id NULL), передан клиенту (handover_id
// есть). Ввод в оборот — имитация (отметка операцией, без ISMET); передать клиенту можно только введённые в оборот:
// переданные ждут приёмки клиентом в накладной (marking_client_shipments.go), а если принимать некому — сразу у клиента.
// Ошибки — общие с передачами (marking_shipments.go): ErrMarkingStockShort, ErrMarkingShipmentKeyTaken.

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"gorm.io/gorm"
)

// Виды операций импортёра (marking_importer_operations.kind).
const (
	MarkingOperationCirculate = "circulate"
	MarkingOperationHandover  = "handover"
)

// MarkingImporterOperation — операция импортёра: ввод кодов в оборот или передача клиенту. Items — снимок состава
// ([]MarkingOperationItem). Details — данные окна «Ввести в оборот» (marking.CirculationDetails, миграция 000105) или акта
// приёма-передачи (marking.HandoverDetails); нет (старые операции) — NULL в базе, в ответе поля нет. ImporterID, RequestKey (nil — без ключа), ImporterDeletedName (имя удалённого импортёра,
// importer_id тогда — администратор-наследник) наружу не отдаются.
type MarkingImporterOperation struct {
	ID                  int64     `json:"id" gorm:"primaryKey"`
	ImporterID          int64     `json:"-"`
	Kind                string    `json:"kind"`
	CodeCount           int       `json:"codeCount"`
	CreatedAt           time.Time `json:"createdAt" gorm:"default:now()"`
	Items               JSON      `json:"items" gorm:"type:jsonb"`
	Details             JSON      `json:"details,omitempty" gorm:"type:jsonb;default:null"` // default:null — nil пишется как NULL, а не JSON null
	RequestKey          *string   `json:"-"`
	ImporterDeletedName *string   `json:"-"`
}

func (MarkingImporterOperation) TableName() string { return "marking_importer_operations" }

// MarkingOperationItem — позиция снимка операции импортёра. ImporterShipmentID — накладная от карго, из которой взяты
// коды: одна на всю операцию; 0 (поля нет) — из всех принятых и у операций до появления поля. Отдельный тип, а не поле
// MarkingShipmentItem: в накладную клиенту номер не попадает, из запроса не читается.
type MarkingOperationItem struct {
	MarkingShipmentItem
	ImporterShipmentID int64 `json:"importerShipmentId,omitempty"`
}

// MarkingImporterStockRow — строка склада импортёра: его коды строки sourceRow заказа по месту (принят, в обороте, ждёт
// приёмки клиентом, у клиента — markingHanded). ClientName — клиент заказа (имя или email), не указан — создатель. Name,
// Article, Sizes — ячейки строки, колонок нет: заполняет сервис по таблице заказа (MarkingStockCells). Returned — что
// вернул клиент (nil — не возвращал, строка снова передана или её кодов в обороте нет).
type MarkingImporterStockRow struct {
	FileID        int64     `json:"fileId"`
	FileName      string    `json:"fileName"`
	FileCreatedAt time.Time `json:"fileCreatedAt"`
	ClientName    string    `json:"clientName"`
	SourceRow     int       `json:"sourceRow"`
	Name          string    `json:"name" gorm:"-"`
	Article       string    `json:"article" gorm:"-"`
	Sizes         string    `json:"sizes" gorm:"-"`
	Accepted      int       `json:"accepted"`
	Circulated    int       `json:"circulated"`
	ClientWaiting int       `json:"clientWaiting"`
	Handed        int       `json:"handed"`

	Returned *MarkingReturned `json:"returned" gorm:"-"`
}

// MarkingImporterStock — склад импортёра importerID: по строке на каждую строку заказов с кодами в принятых им
// передачах от карго; новые заказы сверху, внутри заказа — по номеру строки. Коды ждущих его приёмки передач — ещё не
// у него, отклонённых — уже не у него (importer_shipment_id обнулён). Returned — у строк с кодами в обороте
// (markingReturnedByClient).
func (r *Repository) MarkingImporterStock(ctx context.Context, importerID int64) ([]MarkingImporterStockRow, error) {
	rows := []MarkingImporterStockRow{}
	err := r.db.WithContext(ctx).Raw(`SELECT c.file_id, f.name AS file_name, f.created_at AS file_created_at, c.source_row,
			COALESCE(NULLIF(cl.name, ''), cl.email, NULLIF(u.name, ''), u.email, '') AS client_name,
			count(*) FILTER (WHERE c.circulation_id IS NULL) AS accepted,
			count(*) FILTER (WHERE c.circulation_id IS NOT NULL AND c.handover_id IS NULL) AS circulated,
			count(*) FILTER (WHERE k.status = ?) AS client_waiting,
			count(*) FILTER (WHERE `+markingHanded+`) AS handed
		FROM marking_codes c
		JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
		JOIN marking_files f ON f.id = c.file_id
		LEFT JOIN users u ON u.id = f.created_by
		LEFT JOIN users cl ON cl.id = f.client_id
		LEFT JOIN marking_client_shipments k ON k.id = c.client_shipment_id
		WHERE i.importer_id = ? AND i.status = ?
		GROUP BY c.file_id, f.name, f.created_at, c.source_row, u.name, u.email, cl.name, cl.email
		ORDER BY f.created_at DESC, c.file_id DESC, c.source_row`, MarkingShipmentSent, MarkingShipmentAccepted, importerID, MarkingShipmentAccepted).
		Scan(&rows).Error
	if err != nil {
		return rows, err
	}
	returned, err := r.markingReturnedByClient(ctx, importerID, false)
	for i := range rows {
		if rows[i].Circulated > 0 {
			rows[i].Returned = returned[markingReturnedKey{FileID: rows[i].FileID, SourceRow: rows[i].SourceRow}]
		}
	}
	return rows, err
}

// MarkingImporterHeld — сколько кодов на складе импортёра importerID ещё не передано клиенту: с ними осталось работать
// (ввести в оборот, передать). Коды в накладной, которая ждёт клиента, не в счёт: вернутся — об этом скажет его отказ.
// Сотрудник сейчас не импортёр — 0: администратору его склад не открыть (marking.ActingImporter).
func (r *Repository) MarkingImporterHeld(ctx context.Context, importerID int64) (int64, error) {
	var count int64
	err := r.db.WithContext(ctx).Raw(`SELECT count(*) FROM marking_codes c
		JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
		JOIN users u ON u.id = i.importer_id AND u.role = ?
		WHERE i.importer_id = ? AND i.importer_deleted_name IS NULL AND i.status = ? AND c.handover_id IS NULL`,
		RoleImporter, importerID, MarkingShipmentAccepted).Scan(&count).Error
	return count, err
}

// markingOperationStep — что помечает операция kind: колонка кода и условие «доступен для этого шага» (в оборот — ещё
// не введённые, клиенту — введённые и ещё не переданные).
func markingOperationStep(kind string) (column, available string, err error) {
	switch kind {
	case MarkingOperationCirculate:
		return "circulation_id", "c.circulation_id IS NULL", nil
	case MarkingOperationHandover:
		return "handover_id", "c.circulation_id IS NOT NULL AND c.handover_id IS NULL", nil
	}
	return "", "", fmt.Errorf("unknown marking importer operation %q", kind)
}

// CreateMarkingImporterOperation — операция kind импортёра importerID (code_count — сумма count, items — снимок,
// requestKey — ключ запроса, "" — без ключа, details — данные декларации или акта приёма-передачи, nil — нет) одной
// транзакцией: каждой позиции помечается ровно count кодов её строки из принятых им передач от карго, доступных для этого шага (markingOperationStep; самые ранние по id). Кодов меньше —
// *MarkingStockShortError со всеми такими позициями (stock — сколько доступно для этого шага); shipmentID > 0 — только
// коды этой накладной от карго (строка заказа может прийти несколькими), она же — в снимке, 0 — всех принятых; ключ уже у другой
// операции этого вида — ErrMarkingShipmentKeyTaken; в обоих случаях ничего не записано. Возвращает id операции.
// Передача клиенту (handover) — ещё и накладные клиентам заказов (createMarkingClientShipments), коды помечаются вместе
// с накладной; redirect — клиент заказа → покупатель, которому уходят его строки (nil — все своим клиентам): принять ему
// нельзя — ErrMarkingRecipientGone, ничего не записано.
//
// Блокировки — по порядку: замок операций импортёра (lockMarkingImporterOperations: операции и чтение по ключу — по
// очереди на всех экземплярах), клиенты накладных в users (KEY SHARE по id), вставка операции и накладных, коды по
// (file_id, source_row). created_at — часами приложения, как decided_at накладных, и после ожидания замков: по нему
// markingReturnedByClient отличает передачу после возврата (now() базы — начало транзакции, ещё до ожидания).
// Доступные для шага коды никто, кроме импортёра, не меняет: карго и отправитель меняют
// только свои (importer_shipment_id NULL и shipment_id NULL), а решение клиента и отзыв — только коды накладных ему.
// ponytail: по UPDATE на позицию, как CreateMarkingImporterShipment.
func (r *Repository) CreateMarkingImporterOperation(ctx context.Context, importerID int64, kind string, shipmentID int64, requestKey string, items []MarkingShipmentItem, details JSON, redirect map[int64]int64) (int64, error) {
	column, available, err := markingOperationStep(kind)
	if err != nil {
		return 0, err
	}
	var from []any // накладная — к условию available
	if shipmentID > 0 {
		available, from = available+" AND c.importer_shipment_id = ?", []any{shipmentID}
	}
	items = slices.Clone(items)
	snapshot := make([]MarkingOperationItem, len(items))
	for i := range items {
		items[i] = items[i].Undecided() // поля решения карго — только у передач карго
		snapshot[i] = MarkingOperationItem{MarkingShipmentItem: items[i], ImporterShipmentID: shipmentID}
	}
	encoded, err := json.Marshal(snapshot)
	if err != nil {
		return 0, err
	}
	operation := MarkingImporterOperation{ImporterID: importerID, Kind: kind, Items: encoded, Details: details}
	if requestKey != "" {
		operation.RequestKey = &requestKey
	}
	ordered := slices.Clone(items)
	slices.SortFunc(ordered, func(a, b MarkingShipmentItem) int {
		return cmp.Or(cmp.Compare(a.FileID, b.FileID), cmp.Compare(a.SourceRow, b.SourceRow))
	})
	for _, item := range ordered {
		operation.CodeCount += item.Count
	}
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockMarkingImporterOperations(tx, importerID); err != nil {
			return err
		}
		var clients map[int64]int64 // заказ → получатель, действующий клиент; нет — принимать некому
		var foreign map[int64]bool  // заказы, чей получатель — не их клиент
		if kind == MarkingOperationHandover {
			var err error
			if clients, foreign, err = lockMarkingOrderClients(tx, items, redirect); err != nil {
				return err
			}
		}
		operation.CreatedAt = time.Now()
		if err := tx.Create(&operation).Error; err != nil {
			if requestKey != "" && isUniqueViolation(err) {
				return ErrMarkingShipmentKeyTaken
			}
			return fmt.Errorf("create marking importer operation: %w", err)
		}
		shipments, err := createMarkingClientShipments(tx, operation, items, clients, foreign)
		if err != nil {
			return err
		}
		var short []MarkingStockShort
		for _, item := range ordered {
			set, args := column+" = ?", []any{operation.ID}
			if id, ok := shipments[item.FileID]; ok {
				set, args = set+", client_shipment_id = ?", append(args, id)
			}
			args = append(append(args, item.FileID, item.SourceRow), from...)
			// = ANY(ARRAY(…)), а не IN (…): ARRAY — InitPlan, выполняется один раз. Подзапрос в IN планировщик может
			// поставить внутренней стороной Nested Loop Semi Join (так бывает на почти пустой таблице) и перезапускать
			// на каждую строку: LIMIT с FOR UPDATE пропускает уже помеченные этой же командой и берёт следующие —
			// помечаются все доступные коды строки, а не count.
			result := tx.Exec(`UPDATE marking_codes SET `+set+` WHERE id = ANY(ARRAY(
				SELECT c.id FROM marking_codes c JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
				WHERE c.file_id = ? AND c.source_row = ? AND `+available+` AND i.importer_id = ? AND i.status = ?
				ORDER BY c.id LIMIT ? FOR UPDATE OF c))`, append(args, importerID, MarkingShipmentAccepted, item.Count)...)
			if result.Error != nil {
				return fmt.Errorf("mark marking codes (%s): %w", kind, result.Error)
			}
			// Операции импортёра — по очереди (замок выше): помечено меньше count — значит, доступно ровно столько.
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
	return operation.ID, nil
}

// lockMarkingImporterOperations — транзакционный advisory-замок операций импортёра importerID (до конца транзакции tx),
// как lockMarkingImporterShipmentCargo; пространство имён в тексте ключа — своё.
func lockMarkingImporterOperations(tx *gorm.DB, importerID int64) error {
	if err := tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended('marking_importer_operation:' || ?::bigint::text, 0))`, importerID).Error; err != nil {
		return fmt.Errorf("lock marking importer operations: %w", err)
	}
	return nil
}

// MarkingImporterOperationByKey — операция kind импортёра importerID с ключом запроса key; нет — ErrNotFound. Читает
// после замка операций импортёра (lockMarkingImporterOperations), как MarkingImporterShipmentByKey.
func (r *Repository) MarkingImporterOperationByKey(ctx context.Context, importerID int64, kind, key string) (MarkingImporterOperation, error) {
	var operation MarkingImporterOperation
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockMarkingImporterOperations(tx, importerID); err != nil {
			return err
		}
		return tx.Where("importer_id = ? AND kind = ? AND request_key = ?", importerID, kind, key).Take(&operation).Error
	})
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return operation, ErrNotFound
	}
	return operation, err
}

// MarkingImporterOperation — операция импортёра id; нет — ErrNotFound.
func (r *Repository) MarkingImporterOperation(ctx context.Context, id int64) (MarkingImporterOperation, error) {
	var operation MarkingImporterOperation
	err := r.db.WithContext(ctx).Take(&operation, id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return operation, ErrNotFound
	}
	return operation, err
}
