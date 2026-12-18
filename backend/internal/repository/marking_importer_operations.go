package repository

// Маркировки, склад импортёра: коды принятых им передач от карго, ввод в оборот и передача клиенту (миграция 000092).
// Код у импортёра — в принятой им передаче от карго (marking_importer_shipments accepted): без операций
// (circulation_id NULL) — принят, введён в оборот (circulation_id есть, handover_id NULL), передан клиенту (handover_id
// есть). Ввод в оборот — имитация (отметка операцией, без ISMET); передать клиенту можно только введённые в оборот,
// клиент не принимает — сразу «передано». Ошибки — общие с передачами (marking_shipments.go): ErrMarkingStockShort,
// ErrMarkingShipmentKeyTaken.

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
// ([]MarkingShipmentItem). ImporterID, RequestKey (nil — без ключа), ImporterDeletedName (имя удалённого импортёра,
// importer_id тогда — администратор-наследник) наружу не отдаются.
type MarkingImporterOperation struct {
	ID                  int64     `json:"id" gorm:"primaryKey"`
	ImporterID          int64     `json:"-"`
	Kind                string    `json:"kind"`
	CodeCount           int       `json:"codeCount"`
	CreatedAt           time.Time `json:"createdAt" gorm:"default:now()"`
	Items               JSON      `json:"items" gorm:"type:jsonb"`
	RequestKey          *string   `json:"-"`
	ImporterDeletedName *string   `json:"-"`
}

func (MarkingImporterOperation) TableName() string { return "marking_importer_operations" }

// MarkingImporterStockRow — строка склада импортёра: его коды строки sourceRow заказа по месту (принят, в обороте,
// передан клиенту). ClientName — владелец заказа (имя или email). Name, Article, Sizes — ячейки строки, колонок нет:
// заполняет сервис по таблице заказа (MarkingStockCells).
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
	Handed        int       `json:"handed"`
}

// MarkingImporterStock — склад импортёра importerID: по строке на каждую строку заказов с кодами в принятых им
// передачах от карго; новые заказы сверху, внутри заказа — по номеру строки. Коды ждущих его приёмки передач — ещё не
// у него, отклонённых — уже не у него (importer_shipment_id обнулён).
func (r *Repository) MarkingImporterStock(ctx context.Context, importerID int64) ([]MarkingImporterStockRow, error) {
	rows := []MarkingImporterStockRow{}
	err := r.db.WithContext(ctx).Raw(`SELECT c.file_id, f.name AS file_name, f.created_at AS file_created_at, c.source_row,
			COALESCE(NULLIF(u.name, ''), u.email, '') AS client_name,
			count(*) FILTER (WHERE c.circulation_id IS NULL) AS accepted,
			count(*) FILTER (WHERE c.circulation_id IS NOT NULL AND c.handover_id IS NULL) AS circulated,
			count(*) FILTER (WHERE c.handover_id IS NOT NULL) AS handed
		FROM marking_codes c
		JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
		JOIN marking_files f ON f.id = c.file_id
		LEFT JOIN users u ON u.id = f.created_by
		WHERE i.importer_id = ? AND i.status = ?
		GROUP BY c.file_id, f.name, f.created_at, c.source_row, u.name, u.email
		ORDER BY f.created_at DESC, c.file_id DESC, c.source_row`, importerID, MarkingShipmentAccepted).
		Scan(&rows).Error
	return rows, err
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
// requestKey — ключ запроса, "" — без ключа) одной транзакцией: каждой позиции помечается ровно count кодов её строки
// из принятых им передач от карго, доступных для этого шага (markingOperationStep; самые ранние по id). Кодов меньше —
// *MarkingStockShortError со всеми такими позициями (stock — сколько доступно для этого шага); ключ уже у другой
// операции этого вида — ErrMarkingShipmentKeyTaken; в обоих случаях ничего не записано. Возвращает id операции.
//
// Блокировки — по порядку: замок операций импортёра (lockMarkingImporterOperations: операции и чтение по ключу — по
// очереди на всех экземплярах), вставка операции, коды по (file_id, source_row). Коды принятых импортёром передач
// никто, кроме него, не меняет: карго и клиент меняют только свои (importer_shipment_id NULL и shipment_id NULL).
// ponytail: по UPDATE на позицию, как CreateMarkingImporterShipment.
func (r *Repository) CreateMarkingImporterOperation(ctx context.Context, importerID int64, kind, requestKey string, items []MarkingShipmentItem) (int64, error) {
	column, available, err := markingOperationStep(kind)
	if err != nil {
		return 0, err
	}
	items = slices.Clone(items)
	for i := range items {
		items[i] = items[i].Undecided() // поля решения карго — только у передач карго
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		return 0, err
	}
	operation := MarkingImporterOperation{ImporterID: importerID, Kind: kind, Items: encoded}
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
		if err := tx.Create(&operation).Error; err != nil {
			if requestKey != "" && isUniqueViolation(err) {
				return ErrMarkingShipmentKeyTaken
			}
			return fmt.Errorf("create marking importer operation: %w", err)
		}
		var short []MarkingStockShort
		for _, item := range ordered {
			// = ANY(ARRAY(…)), а не IN (…): ARRAY — InitPlan, выполняется один раз. Подзапрос в IN планировщик может
			// поставить внутренней стороной Nested Loop Semi Join (так бывает на почти пустой таблице) и перезапускать
			// на каждую строку: LIMIT с FOR UPDATE пропускает уже помеченные этой же командой и берёт следующие —
			// помечаются все доступные коды строки, а не count.
			result := tx.Exec(`UPDATE marking_codes SET `+column+` = ? WHERE id = ANY(ARRAY(
				SELECT c.id FROM marking_codes c JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
				WHERE c.file_id = ? AND c.source_row = ? AND `+available+` AND i.importer_id = ? AND i.status = ?
				ORDER BY c.id LIMIT ? FOR UPDATE OF c))`, operation.ID, item.FileID, item.SourceRow, importerID, MarkingShipmentAccepted, item.Count)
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
