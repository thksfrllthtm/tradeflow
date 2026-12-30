package repository

// Маркировки, приёмка клиентом: накладные кодов, переданных импортёром клиенту (миграция 000098). Создаёт их операция
// handover (CreateMarkingImporterOperation) — каждому действующему клиенту заказов своя (или покупателю, которого
// импортёр выбрал вместо клиента заказа; сам заказ остаётся за прежним клиентом); принимать некому — накладной
// нет, коды сразу у клиента. Код в накладной sent — ждёт приёмки, в accepted — у клиента; отказ, недостача и отзыв
// накладной импортёром возвращают коды импортёру в «введено в оборот» (clientCodesBack). Ошибки — общие с передачами
// (marking_shipments.go): ErrMarkingShipmentDecided, ErrMarkingShipmentRowChanged, ErrMarkingShipmentRowMissing.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// clientCodesBack — SET возврата кода из накладной клиенту: снова у импортёра в обороте, без передачи.
const clientCodesBack = "handover_id = NULL, client_shipment_id = NULL"

// MarkingClientShipment — накладная импортёра клиенту; имена, удалённые стороны, Items и RejectedBySystem (клиент
// удалён, отключён, сменил роль) — как у MarkingImporterShipment. OperationID — операция handover, которой переданы
// коды, наружу не отдаётся. Undoable — клиент может отменить приёмку (markingClientUndoable), только чтение.
type MarkingClientShipment struct {
	ID                  int64      `json:"id" gorm:"primaryKey"`
	OperationID         int64      `json:"-"`
	Status              string     `json:"status"`
	Note                string     `json:"note"`
	RejectedBySystem    bool       `json:"rejectedBySystem"`
	ImporterID          int64      `json:"importerId"`
	ImporterName        string     `json:"importerName" gorm:"->;-:migration"`
	ImporterDeleted     bool       `json:"importerDeleted" gorm:"->;-:migration"`
	ImporterDeletedName *string    `json:"-"`
	ClientID            int64      `json:"clientId"`
	ClientName          string     `json:"clientName" gorm:"->;-:migration"`
	ClientDeleted       bool       `json:"clientDeleted" gorm:"->;-:migration"`
	ClientDeletedName   *string    `json:"-"`
	CodeCount           int        `json:"codeCount"`
	CreatedAt           time.Time  `json:"createdAt" gorm:"default:now()"`
	DecidedAt           *time.Time `json:"decidedAt"`
	Undoable            bool       `json:"undoable" gorm:"->;-:migration"`
	Items               JSON       `json:"items" gorm:"type:jsonb"`
	// ImporterShipmentID — накладная логистики, из которой импортёр передал эти коды (MarkingOperationItem; 0 — из всех
	// принятых и у старых операций). Колонки нет — из операции; в ответе — только отправителю (marking.ClientShipments).
	ImporterShipmentID int64 `json:"importerShipmentId,omitempty" gorm:"->;-:migration"`
}

func (MarkingClientShipment) TableName() string { return "marking_client_shipments" }

// ErrMarkingRecipientGone — покупатель, выбранный вместо клиента заказа, принять накладную не может (удалён, отключён,
// сменил роль, без входа), или клиента, чьи строки ему передают, у заказов уже нет: передача не создана.
var ErrMarkingRecipientGone = errors.New("marking recipient is not an active client")

// lockMarkingOrderClients — в транзакции tx по id заказов из items получатели их кодов: клиент заказа
// (marking_files.client_id, а не создатель) или покупатель, которому его строки переадресованы (redirect: клиент заказа →
// покупатель); foreign — заказы, чей получатель — не их клиент. Клиента у заказа нет, он уже не клиент (удалён, сменил
// роль) или без входа (markingNoLogin: принять накладную некому) — заказа в карте нет; с покупателем переадресации то же —
// ErrMarkingRecipientGone: коды не должны молча уйти мимо выбранного.
//
// Получатели — KEY SHARE до конца транзакции, по id: одновременное отключение, смена роли или удаление (UpdateUser,
// DeleteUser — FOR UPDATE на сотрудника) либо закончилось раньше — клиент здесь не найден, либо ждёт этой передачи и
// отклоняет её накладную вместе с остальными ждущими приёмки.
func lockMarkingOrderClients(tx *gorm.DB, items []MarkingShipmentItem, redirect map[int64]int64) (clients map[int64]int64, foreign map[int64]bool, err error) {
	files := make([]int64, 0, len(items))
	for _, item := range items {
		files = append(files, item.FileID)
	}
	var orders []struct{ ID, ClientID int64 }
	if err := tx.Raw(`SELECT id, client_id FROM marking_files WHERE id IN ? AND client_id IS NOT NULL`, files).Scan(&orders).Error; err != nil {
		return nil, nil, fmt.Errorf("read marking file clients: %w", err)
	}
	for client := range redirect {
		if !slices.ContainsFunc(orders, func(order struct{ ID, ClientID int64 }) bool { return order.ClientID == client }) {
			return nil, nil, ErrMarkingRecipientGone
		}
	}
	if len(orders) == 0 {
		return nil, nil, nil
	}
	ids := make([]int64, 0, len(orders))
	foreign = map[int64]bool{}
	for i, order := range orders {
		if to, ok := redirect[order.ClientID]; ok {
			orders[i].ClientID, foreign[order.ID] = to, true
		}
		ids = append(ids, orders[i].ClientID)
	}
	var active []int64
	if err := tx.Raw(`SELECT u.id FROM users u WHERE u.id IN ? AND u.role = ? AND NOT `+markingNoLogin("u")+` ORDER BY u.id FOR KEY SHARE`, ids, RoleClient).
		Scan(&active).Error; err != nil {
		return nil, nil, fmt.Errorf("lock marking clients: %w", err)
	}
	clients = make(map[int64]int64, len(orders))
	for _, order := range orders {
		if slices.Contains(active, order.ClientID) {
			clients[order.ID] = order.ClientID
		} else if foreign[order.ID] {
			return nil, nil, ErrMarkingRecipientGone
		}
	}
	return clients, foreign, nil
}

// MarkingOrderClient — клиент заказа (marking_files.client_id): Name — имя или email.
type MarkingOrderClient struct {
	ID   int64
	Name string
}

// MarkingOrderClients — клиенты заказов fileIDs без повторов, по id; действующий ли клиент, не важно (в отличие от
// lockMarkingOrderClients: коды ему передаются и без накладной). Заказа без клиента в ответе нет.
func (r *Repository) MarkingOrderClients(ctx context.Context, fileIDs []int64) ([]MarkingOrderClient, error) {
	var clients []MarkingOrderClient
	if err := r.db.WithContext(ctx).Raw(`SELECT u.id, COALESCE(NULLIF(u.name, ''), u.email) AS name FROM users u
		WHERE u.id IN (SELECT f.client_id FROM marking_files f WHERE f.id IN ?) ORDER BY u.id`, fileIDs).Scan(&clients).Error; err != nil {
		return nil, fmt.Errorf("read marking order clients: %w", err)
	}
	return clients, nil
}

// createMarkingClientShipments — в транзакции tx накладные (sent) операции handover operation: каждому клиенту из
// clients (заказ → получатель, lockMarkingOrderClients) — своя, с позициями его заказов из items; у позиций заказов
// foreign (получатель — не клиент заказа) названия заказа нет: чужой заказ ему не показывается. Возвращает по id заказа
// id накладной; заказов без получателя в карте нет.
func createMarkingClientShipments(tx *gorm.DB, operation MarkingImporterOperation, items []MarkingShipmentItem, clients map[int64]int64, foreign map[int64]bool) (map[int64]int64, error) {
	shipments := make(map[int64]int64, len(clients))
	for _, client := range slices.Compact(slices.Sorted(maps.Values(clients))) {
		shipment := MarkingClientShipment{OperationID: operation.ID, ImporterID: operation.ImporterID, ClientID: client, Status: MarkingShipmentSent,
			CreatedAt: operation.CreatedAt}
		var own []MarkingShipmentItem
		for _, item := range items {
			if clients[item.FileID] == client {
				if foreign[item.FileID] {
					item.FileName = ""
				}
				own = append(own, item)
				shipment.CodeCount += item.Count
			}
		}
		encoded, err := json.Marshal(own)
		if err != nil {
			return nil, err
		}
		shipment.Items = encoded
		if err := tx.Create(&shipment).Error; err != nil {
			return nil, fmt.Errorf("create marking client shipment: %w", err)
		}
		for _, item := range own {
			shipments[item.FileID] = shipment.ID
		}
	}
	return shipments, nil
}

// markingClientUndoable — условие «приёмку накладной клиенту можно отменить» (s — накладная, m — её импортёр в users; правила —
// UndoMarkingClientShipment): принята, без недостачи (решения по позициям — только у неё), импортёр не удалён и ещё импортёр.
const markingClientUndoable = `(s.status = '` + MarkingShipmentAccepted + `' AND s.importer_deleted_name IS NULL AND m.role = '` + RoleImporter + `'
	AND NOT s.items @> '[{"status":"` + MarkingShipmentAccepted + `"}]' AND NOT s.items @> '[{"status":"` + MarkingShipmentRejected + `"}]')`

// markingClientShipments — накладные клиентам с именами импортёра и клиента, как markingImporterShipments; undoable —
// markingClientUndoable.
func (r *Repository) markingClientShipments(ctx context.Context) *gorm.DB {
	return r.db.WithContext(ctx).Table("marking_client_shipments AS s").
		Joins("JOIN users m ON m.id = s.importer_id").Joins("JOIN users c ON c.id = s.client_id").
		Select("s.*, COALESCE(s.importer_deleted_name, " + markingImporterName("m") + ") AS importer_name, s.importer_deleted_name IS NOT NULL AS importer_deleted, " +
			"COALESCE(s.client_deleted_name, NULLIF(c.name, ''), c.email) AS client_name, s.client_deleted_name IS NOT NULL AS client_deleted, " + markingClientUndoable + " AS undoable, " +
			"COALESCE((SELECT (o.items->0->>'importerShipmentId')::bigint FROM marking_importer_operations o WHERE o.id = s.operation_id), 0) AS importer_shipment_id")
}

// MarkingClientShipments — накладные, адресованные клиенту userID (importer — отправленные импортёром userID), новые
// сверху.
// ponytail: без постраничной выдачи — последние 1000, как MarkingShipments.
func (r *Repository) MarkingClientShipments(ctx context.Context, userID int64, importer bool) ([]MarkingClientShipment, error) {
	column := "s.client_id"
	if importer {
		column = "s.importer_id"
	}
	shipments := []MarkingClientShipment{}
	err := r.markingClientShipments(ctx).Where(column+" = ?", userID).Order("s.created_at DESC, s.id DESC").Limit(1000).Find(&shipments).Error
	return shipments, err
}

// MarkingClientShipment — накладная клиенту id; нет — ErrNotFound.
func (r *Repository) MarkingClientShipment(ctx context.Context, id int64) (MarkingClientShipment, error) {
	var shipment MarkingClientShipment
	err := r.markingClientShipments(ctx).Where("s.id = ?", id).Take(&shipment).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return shipment, ErrNotFound
	}
	return shipment, err
}

// MarkingClientShipmentCodes — коды накладной клиенту id, как MarkingShipmentCodes.
func (r *Repository) MarkingClientShipmentCodes(ctx context.Context, id int64) ([]MarkingCode, error) {
	codes := []MarkingCode{}
	err := r.db.WithContext(ctx).Model(&MarkingCode{}).Select("id, file_id, source_row, code").Where("client_shipment_id = ?", id).
		Order("file_id, source_row, id").Find(&codes).Error
	return codes, err
}

// lockMarkingClientShipment — в транзакции tx накладная id под FOR UPDATE, ещё ждущая приёмки: column — чья она
// (client_id — решает клиент, importer_id — отзывает импортёр); ошибки и count — как lockOwnMarkingImporterShipment.
// Решение клиента, отзыв импортёром и отказ системы по одной накладной идут по очереди: накладная — раньше кодов.
// Замок операций импортёра (lockMarkingImporterOperations) не нужен: передача берёт только коды без передачи клиенту.
func lockMarkingClientShipment(tx *gorm.DB, column string, id, userID int64, count int) (MarkingClientShipment, error) {
	var shipment MarkingClientShipment
	err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND "+column+" = ?", id, userID).Take(&shipment).Error
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		return shipment, ErrNotFound
	case err != nil:
		return shipment, fmt.Errorf("lock marking client shipment: %w", err)
	case shipment.Status != MarkingShipmentSent:
		return shipment, ErrMarkingShipmentDecided
	case count > 0 && count != shipment.CodeCount:
		return shipment, ErrMarkingShipmentRowChanged
	}
	return shipment, nil
}

// AcceptMarkingClientShipment — клиент clientID принимает накладную id: как AcceptMarkingImporterShipment, но коды
// недостачи возвращаются импортёру (clientCodesBack).
func (r *Repository) AcceptMarkingClientShipment(ctx context.Context, id, clientID int64, count int, missing []MarkingShipmentMissing, note string) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		shipment, err := lockMarkingClientShipment(tx, "client_id", id, clientID, count)
		if err != nil {
			return err
		}
		values, err := markingAcceptance(tx, "client_shipment_id", clientCodesBack, id, shipment.CodeCount, shipment.Items, missing, note)
		if err != nil {
			return err
		}
		if err := tx.Model(&MarkingClientShipment{}).Where("id = ?", id).Updates(values).Error; err != nil {
			return fmt.Errorf("accept marking client shipment: %w", err)
		}
		return nil
	})
}

// RejectMarkingClientShipment — клиент clientID отклоняет накладную id с причиной note (rejected), коды возвращаются
// импортёру; ошибки — lockMarkingClientShipment.
func (r *Repository) RejectMarkingClientShipment(ctx context.Context, id, clientID int64, count int, note string) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, err := lockMarkingClientShipment(tx, "client_id", id, clientID, count); err != nil {
			return err
		}
		if err := tx.Model(&MarkingClientShipment{}).Where("id = ?", id).
			Updates(map[string]any{"status": MarkingShipmentRejected, "note": note, "decided_at": time.Now()}).Error; err != nil {
			return fmt.Errorf("reject marking client shipment: %w", err)
		}
		return returnClientShipmentCodes(tx, []int64{id})
	})
}

// UndoMarkingClientShipment — действующий клиент clientID отменяет свою приёмку накладной id: она снова ждёт его (sent,
// decided_at NULL), коды остаются в ней. Нет или чужая — ErrNotFound, не принята — ErrMarkingShipmentNotAccepted, принята с
// недостачей (часть кодов уже вернулась импортёру) — ErrMarkingShipmentPartial, импортёр удалён или сменил роль (после отказа
// коды вернулись бы не импортёру) — ErrMarkingImporterGone; ничего не изменено. Отключённый импортёр не мешает: за него
// действует администратор.
//
// Сначала клиент и импортёр (KEY SHARE, по id), потом накладная — как UndoMarkingImporterShipment: отключение, смена роли и
// удаление (FOR UPDATE на сотрудника, затем его накладные) либо закончились раньше и видны здесь, либо ждут и находят
// накладную уже ждущей: клиента — отклонят её, импортёра — посчитают её коды за ним (markingCodesHeld).
func (r *Repository) UndoMarkingClientShipment(ctx context.Context, id, clientID int64) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var active []int64
		if err := tx.Raw(`SELECT id FROM users WHERE id = ? AND role = ? AND disabled_at IS NULL
				OR id = (SELECT importer_id FROM marking_client_shipments WHERE id = ?) AND role = ?
			ORDER BY id FOR KEY SHARE`, clientID, RoleClient, id, RoleImporter).Scan(&active).Error; err != nil {
			return fmt.Errorf("lock marking client and importer: %w", err)
		}
		if !slices.Contains(active, clientID) {
			return ErrNotFound
		}
		var shipment MarkingClientShipment
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND client_id = ?", id, clientID).Take(&shipment).Error
		switch {
		case errors.Is(err, gorm.ErrRecordNotFound):
			return ErrNotFound
		case err != nil:
			return fmt.Errorf("lock marking client shipment: %w", err)
		case shipment.Status != MarkingShipmentAccepted:
			return ErrMarkingShipmentNotAccepted
		case shipment.ImporterDeletedName != nil || !slices.Contains(active, shipment.ImporterID):
			return ErrMarkingImporterGone
		}
		var items []MarkingShipmentItem
		if err := json.Unmarshal(shipment.Items, &items); err != nil {
			return fmt.Errorf("read marking client shipment items: %w", err)
		}
		if slices.ContainsFunc(items, func(item MarkingShipmentItem) bool { return !item.Waiting() }) {
			return ErrMarkingShipmentPartial
		}
		if err := tx.Model(&MarkingClientShipment{}).Where("id = ?", id).
			Updates(map[string]any{"status": MarkingShipmentSent, "decided_at": nil}).Error; err != nil {
			return fmt.Errorf("undo marking client shipment: %w", err)
		}
		return nil
	})
}

// RecallMarkingClientShipment — импортёр importerID отзывает свою ждущую накладную id целиком: коды снова у него в
// обороте, накладная удаляется (операция handover остаётся); ошибки — lockMarkingClientShipment.
func (r *Repository) RecallMarkingClientShipment(ctx context.Context, id, importerID int64) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, err := lockMarkingClientShipment(tx, "importer_id", id, importerID, 0); err != nil {
			return err
		}
		if err := returnClientShipmentCodes(tx, []int64{id}); err != nil {
			return err
		}
		if err := tx.Delete(&MarkingClientShipment{}, id).Error; err != nil {
			return fmt.Errorf("delete marking client shipment: %w", err)
		}
		return nil
	})
}

// returnClientShipmentCodes — в транзакции tx возвращает импортёру все коды накладных ids.
func returnClientShipmentCodes(tx *gorm.DB, ids []int64) error {
	if err := tx.Exec(`UPDATE marking_codes SET `+clientCodesBack+` WHERE client_shipment_id IN ?`, ids).Error; err != nil {
		return fmt.Errorf("return marking codes to importer: %w", err)
	}
	return nil
}

// rejectClientShipments — в транзакции tx отклоняет с причиной note все накладные клиенту clientID, ещё ждущие приёмки
// (удалён, отключён, сменил роль), и возвращает их коды импортёрам; порядок — как rejectImporterShipments.
func rejectClientShipments(tx *gorm.DB, clientID int64, note string) error {
	var ids []int64
	if err := tx.Raw(`UPDATE marking_client_shipments SET status = ?, note = ?, decided_at = ?, rejected_by_system = true
		WHERE id = ANY(ARRAY(SELECT id FROM marking_client_shipments WHERE client_id = ? AND status = ? ORDER BY id FOR UPDATE)) RETURNING id`,
		MarkingShipmentRejected, note, time.Now(), clientID, MarkingShipmentSent).Scan(&ids).Error; err != nil {
		return fmt.Errorf("reject client shipments: %w", err)
	}
	if len(ids) == 0 {
		return nil
	}
	return returnClientShipmentCodes(tx, ids)
}

// markingReturnedByClient — что вернул клиент импортёру importerID: последний по времени решения возврат строки заказа
// по каждой накладной от карго (её помнит операция, MarkingOperationItem) — отклонена вся накладная, позиция или часть её
// коробок (Missing). byShipment — ключ с накладной от карго (0 — операция её не помнит: возврат — по строке, у всех её
// накладных); иначе — только строка, последний из возвратов по всем накладным. Как в markingReturned, другие накладные
// строки, отправленные до этого решения (ждут или приняты), его не скрывают: строку передают частями.
// Не в счёт, если после решения строка передана снова — коды той же накладной от карго (не помнит — любые коды строки).
// «Передана снова» — по кодам: у отозванной накладной handover_id обнулён (операция остаётся, возврат снова виден), а
// новая накладная, вернувшая все коды строки, сама и есть последний возврат. Возвращённые коды до новой передачи — у
// импортёра: они в обороте, отменить их приёмку нельзя, — поэтому принятые им от карго позже другие коды строки возврат
// не скрывают.
// ponytail: снимки всех накладных импортёра на каждый запрос склада, как markingReturned.
func (r *Repository) markingReturnedByClient(ctx context.Context, importerID int64, byShipment bool) (map[markingReturnedKey]*MarkingReturned, error) {
	return markingReturnedRows(r.db.WithContext(ctx).Raw(`SELECT * FROM (SELECT DISTINCT ON (h.shipment_id, (e.item->>'fileId')::bigint, (e.item->>'sourceRow')::int)
			s.id, s.status, s.note, s.rejected_by_system, s.decided_at, h.shipment_id, e.item
		FROM marking_client_shipments s
		JOIN (SELECT id, COALESCE((items->0->>'importerShipmentId')::bigint, 0) AS shipment_id FROM marking_importer_operations) AS h ON h.id = s.operation_id
		CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.items) = 'array' THEN s.items ELSE '[]' END) AS e(item)
		WHERE s.importer_id = ? AND (s.status = ? OR s.status = ? AND (e.item->>'status' = ? OR (e.item->>'missing')::int > 0))
		ORDER BY h.shipment_id, (e.item->>'fileId')::bigint, (e.item->>'sourceRow')::int, s.decided_at DESC, s.id DESC) AS l
		WHERE NOT EXISTS (SELECT 1 FROM marking_codes c JOIN marking_importer_operations o ON o.id = c.handover_id
			WHERE c.file_id = (l.item->>'fileId')::bigint AND c.source_row = (l.item->>'sourceRow')::int
				AND (l.shipment_id = 0 OR c.importer_shipment_id = l.shipment_id)
				AND o.importer_id = ? AND o.created_at > l.decided_at)
		ORDER BY l.decided_at, l.id`, importerID, MarkingShipmentRejected, MarkingShipmentAccepted,
		MarkingShipmentRejected, importerID), byShipment)
}
