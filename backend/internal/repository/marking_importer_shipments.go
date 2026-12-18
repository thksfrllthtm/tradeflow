package repository

// Маркировки, склад карго: коды, принятые карго от клиентов, и передачи кодов импортёру (миграция 000090). Код у карго —
// в принятой им передаче клиента (marking_shipments accepted) без передачи импортёру (importer_shipment_id NULL); в
// передаче импортёру sent — ждёт приёмки, в accepted — у импортёра. Отклонение передачи возвращает её коды карго.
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
)

// ErrMarkingImporterGone — получателя передачи уже нет среди действующих импортёров (удалён, заблокирован, сменил
// роль): передача не создана.
var ErrMarkingImporterGone = errors.New("marking importer is not an active importer")

// MarkingImporterShipment — передача кодов карго импортёру; CargoName, ImporterName — имя (или email), только чтение.
// У удалённого карго (CargoDeleted, только чтение: cargo_id — администратор-наследник) CargoName — сохранённое имя
// удалённого карго (CargoDeletedName, наружу не отдаётся), не наследника; у удалённого импортёра — так же
// (ImporterDeleted, ImporterDeletedName). Items — снимок состава ([]MarkingShipmentItem). RejectedBySystem — отклонила
// система (импортёр удалён, заблокирован, сменил роль), а не сам импортёр. RequestKey — ключ запроса создания (nil — без
// ключа), наружу не отдаётся.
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
	CodeCount           int        `json:"codeCount"`
	CreatedAt           time.Time  `json:"createdAt" gorm:"default:now()"`
	DecidedAt           *time.Time `json:"decidedAt"`
	Items               JSON       `json:"items" gorm:"type:jsonb"`
	RequestKey          *string    `json:"-"`
}

func (MarkingImporterShipment) TableName() string { return "marking_importer_shipments" }

// MarkingCargoStockRow — строка склада карго: его коды строки sourceRow заказа по месту (у карго, отправлены импортёру,
// у импортёра). ClientName — владелец заказа (имя или email). Name, Article, Sizes — ячейки строки, колонок нет:
// заполняет сервис по таблице заказа (MarkingStockCells).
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
}

// MarkingCargoStock — склад карго cargoID: по строке на каждую строку заказов с кодами в принятых им строках
// передач клиентов (cargo_accepted или принятая целиком передача — запас на старый код до 000096, как в MarkingStock);
// новые заказы сверху, внутри заказа — по номеру строки. Коды ждущих его приёмки строк — ещё не у него, отклонённых — уже не у него (shipment_id обнулён). Заказ закрыт клиенту позже (возврат,
// отзыв) — строки остаются: принятые коды у карго не пропадают.
func (r *Repository) MarkingCargoStock(ctx context.Context, cargoID int64) ([]MarkingCargoStockRow, error) {
	rows := []MarkingCargoStockRow{}
	err := r.db.WithContext(ctx).Raw(`SELECT c.file_id, f.name AS file_name, f.created_at AS file_created_at, c.source_row,
			COALESCE(NULLIF(u.name, ''), u.email, '') AS client_name,
			count(*) FILTER (WHERE c.importer_shipment_id IS NULL) AS at_cargo,
			count(*) FILTER (WHERE i.status = ?) AS sent,
			count(*) FILTER (WHERE i.status = ?) AS accepted
		FROM marking_codes c
		JOIN marking_shipments s ON s.id = c.shipment_id
		JOIN marking_files f ON f.id = c.file_id
		LEFT JOIN users u ON u.id = f.created_by
		LEFT JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
		WHERE s.cargo_id = ? AND (c.cargo_accepted OR s.status = ?)
		GROUP BY c.file_id, f.name, f.created_at, c.source_row, u.name, u.email
		ORDER BY f.created_at DESC, c.file_id DESC, c.source_row`, MarkingShipmentSent, MarkingShipmentAccepted, cargoID, MarkingShipmentAccepted).
		Scan(&rows).Error
	return rows, err
}

// MarkingImporter — импортёр в списке получателей передачи карго: имя (или email).
type MarkingImporter struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// MarkingImporters — действующие (не заблокированные) сотрудники с ролью importer по имени, как MarkingCargos.
func (r *Repository) MarkingImporters(ctx context.Context) ([]MarkingImporter, error) {
	importers := []MarkingImporter{}
	err := r.db.WithContext(ctx).Table("users").Select("id, COALESCE(NULLIF(name, ''), email) AS name").
		Where("role = ? AND disabled_at IS NULL", RoleImporter).Order("name, id").Scan(&importers).Error
	return importers, err
}

// CreateMarkingImporterShipment — передача карго cargoID импортёру importerID (статус sent, code_count — сумма count,
// items — снимок, requestKey — ключ запроса, "" — без ключа) одной транзакцией: каждой позиции помечается ровно count
// кодов её строки, которые сейчас у карго (в принятой им строке передачи клиента, без передачи импортёру; самые ранние
// по id). Кодов меньше — *MarkingStockShortError со всеми такими позициями (stock — сколько у карго); ключ уже у другой
// передачи карго — ErrMarkingShipmentKeyTaken; импортёр уже не действующий импортёр — ErrMarkingImporterGone; во всех
// случаях ничего не записано. Возвращает id передачи.
//
// Блокировки — по порядку: замок передач карго (lockMarkingImporterShipmentCargo: передачи карго импортёрам и чтение по
// ключу — по очереди на всех экземплярах), импортёр в users (KEY SHARE), вставка передачи, коды по (file_id,
// source_row). Заказы не блокируются, как в CreateMarkingShipment: коды у карго принадлежат принятым передачам — их
// триггер marking_codes_keep_shipped не даёт удалить, а клиент меняет только свободные коды (shipment_id NULL).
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

// markingImporterShipments — передачи импортёрам с именами карго и импортёра (имя или email); удалённого — имя,
// сохранённое при удалении: id у него — администратор-наследник.
func (r *Repository) markingImporterShipments(ctx context.Context) *gorm.DB {
	return r.db.WithContext(ctx).Table("marking_importer_shipments AS s").
		Joins("JOIN users g ON g.id = s.cargo_id").Joins("JOIN users m ON m.id = s.importer_id").
		Select("s.*, COALESCE(s.cargo_deleted_name, NULLIF(g.name, ''), g.email) AS cargo_name, s.cargo_deleted_name IS NOT NULL AS cargo_deleted, " +
			"COALESCE(s.importer_deleted_name, NULLIF(m.name, ''), m.email) AS importer_name, s.importer_deleted_name IS NOT NULL AS importer_deleted")
}

// MarkingImporterShipments — передачи, отправленные карго userID (importer — адресованные импортёру userID), новые
// сверху.
// ponytail: без постраничной выдачи — последние 1000 передач, как MarkingShipments.
func (r *Repository) MarkingImporterShipments(ctx context.Context, userID int64, importer bool) ([]MarkingImporterShipment, error) {
	column := "s.cargo_id"
	if importer {
		column = "s.importer_id"
	}
	shipments := []MarkingImporterShipment{}
	err := r.markingImporterShipments(ctx).Where(column+" = ?", userID).Order("s.created_at DESC, s.id DESC").Limit(1000).Find(&shipments).Error
	return shipments, err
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

// decideMarkingImporterShipment — решение импортёра importerID по передаче id (values, decided_at — сейчас), только
// если она адресована ему и ещё ждёт приёмки (условие в самом UPDATE). Не изменено: нет или чужая — ErrNotFound, иначе
// ErrMarkingShipmentDecided. Как decideMarkingShipment.
func decideMarkingImporterShipment(tx *gorm.DB, id, importerID int64, values map[string]any) error {
	values["decided_at"] = time.Now()
	result := tx.Model(&MarkingImporterShipment{}).Where("id = ? AND importer_id = ? AND status = ?", id, importerID, MarkingShipmentSent).Updates(values)
	if result.Error != nil || result.RowsAffected > 0 {
		return result.Error
	}
	var found []int64
	if err := tx.Model(&MarkingImporterShipment{}).Where("id = ? AND importer_id = ?", id, importerID).Pluck("id", &found).Error; err != nil {
		return err
	}
	if len(found) == 0 {
		return ErrNotFound
	}
	return ErrMarkingShipmentDecided
}

// AcceptMarkingImporterShipment — импортёр importerID принимает передачу id (accepted); ошибки —
// decideMarkingImporterShipment.
func (r *Repository) AcceptMarkingImporterShipment(ctx context.Context, id, importerID int64) error {
	return decideMarkingImporterShipment(r.db.WithContext(ctx), id, importerID, map[string]any{"status": MarkingShipmentAccepted})
}

// RejectMarkingImporterShipment — импортёр importerID отклоняет передачу id с причиной note (rejected) и той же
// транзакцией возвращает её коды карго (importer_shipment_id NULL); ошибки — decideMarkingImporterShipment, тогда коды
// не трогаются.
func (r *Repository) RejectMarkingImporterShipment(ctx context.Context, id, importerID int64, note string) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := decideMarkingImporterShipment(tx, id, importerID, map[string]any{"status": MarkingShipmentRejected, "note": note}); err != nil {
			return err
		}
		if err := tx.Model(&MarkingCode{}).Where("importer_shipment_id = ?", id).Update("importer_shipment_id", nil).Error; err != nil {
			return fmt.Errorf("return marking codes to cargo: %w", err)
		}
		return nil
	})
}

// rejectImporterShipments — в транзакции tx отклоняет с причиной note все передачи импортёру importerID, ещё ждущие
// приёмки (удалён, заблокирован, сменил роль: решать их больше некому), с отметкой «отклонила система», и возвращает
// их коды карго. Порядок — как rejectCargoShipments: сначала статус (UPDATE блокирует строки передач), коды — только у
// отклонённых сейчас.
func rejectImporterShipments(tx *gorm.DB, importerID int64, note string) error {
	var ids []int64
	if err := tx.Raw(`UPDATE marking_importer_shipments SET status = ?, note = ?, decided_at = ?, rejected_by_system = true WHERE importer_id = ? AND status = ? RETURNING id`,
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
