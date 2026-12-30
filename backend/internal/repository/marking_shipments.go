package repository

// Маркировки, склад клиента: коды выданных ему заказов и передачи кодов карго (миграция 000088). Код на складе —
// без передачи (shipment_id NULL) у заказа, открытого клиенту (marks_opened_at); в передаче — ждёт приёмки, пока карго
// не принял его строку; принятый (cargo_accepted, миграция 000096) — у карго. Отклонение строки возвращает её коды на
// склад, приёмка с недостачей — коды не приехавших коробок.

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Статусы передачи кодов (marking_shipments.status).
const (
	MarkingShipmentSent     = "sent"
	MarkingShipmentAccepted = "accepted"
	MarkingShipmentRejected = "rejected"
)

// MarkingNoCargo — вместо имени логистики у передачи без неё (CreateMarkingDirectShipment).
const MarkingNoCargo = "Без логистики"

var (
	// ErrMarkingCodesShipped — удаление затронуло коды в передаче карго (триггер marking_codes_keep_shipped, SQLSTATE
	// MK001): вся запись откатилась.
	ErrMarkingCodesShipped = errors.New("marking codes are in a shipment")
	// ErrMarkingStockShort — свободных кодов строки меньше, чем в передаче (или заказ уже не открыт клиенту): передача
	// не создана. CreateMarkingShipment возвращает *MarkingStockShortError — errors.Is с ним верно.
	ErrMarkingStockShort = errors.New("not enough marking codes in stock")
	// ErrMarkingShipmentKeyTaken — у клиента уже есть передача с этим ключом запроса: вторая не создана, ничего не
	// записано (найти первую — MarkingShipmentByKey).
	ErrMarkingShipmentKeyTaken = errors.New("marking shipment request key is taken")
	// ErrMarkingCargoGone — получателя передачи уже нет среди действующих карго (удалён, заблокирован, сменил роль):
	// передача не создана.
	ErrMarkingCargoGone = errors.New("marking cargo is not an active cargo")
	// ErrMarkingShipmentDecided — передачу уже приняли или отклонили (решены все строки): не изменена.
	ErrMarkingShipmentDecided = errors.New("marking shipment is already decided")
	// ErrMarkingShipmentRowDecided — строку передачи уже приняли или отклонили: передача не изменена.
	ErrMarkingShipmentRowDecided = errors.New("marking shipment row is already decided")
	// ErrMarkingShipmentRowMissing — такой строки в передаче нет: передача не изменена.
	ErrMarkingShipmentRowMissing = errors.New("marking shipment row is not in the shipment")
	// ErrMarkingShipmentRowChanged — количество кодов строки в передаче не то, что видел карго (клиент дослал или
	// отозвал и отправил заново), или коды недостачи уже не в ней; у передачи импортёру — количество кодов всей передачи
	// (карго вернул строки): передача не изменена.
	ErrMarkingShipmentRowChanged = errors.New("marking shipment row count has changed")
	// ErrMarkingShipmentRowNotAccepted — отменить приёмку нельзя: строка передачи не принята (ждёт или отклонена).
	ErrMarkingShipmentRowNotAccepted = errors.New("marking shipment row is not accepted")
	// ErrMarkingShipmentRowAtImporter — отменить приёмку нельзя: хоть один код строки уже в передаче импортёру.
	ErrMarkingShipmentRowAtImporter = errors.New("marking shipment row codes are at the importer")
)

// markingCodesShipped — ошибка записи с кодами: сработал триггер marking_codes_keep_shipped — ErrMarkingCodesShipped,
// иначе err как есть. SQLSTATE — по тексту ошибки, как isUniqueViolation.
func markingCodesShipped(err error) error {
	if err != nil && strings.Contains(err.Error(), "SQLSTATE MK001") {
		return ErrMarkingCodesShipped
	}
	return err
}

// MarkingShipment — передача кодов карго; ClientName, CargoName — имя (или email), только чтение; у удалённого карго
// (CargoDeleted, только чтение: cargo_id — администратор-наследник) CargoName — сохранённое имя удалённого карго
// (CargoDeletedName, наружу не отдаётся), не наследника. Items — снимок состава ([]MarkingShipmentItem).
// RejectedBySystem — система (карго удалён, заблокирован, сменил роль) отклонила хоть одну строку передачи (итог —
// rejected или accepted с принятыми раньше строками). ChangedAt — когда клиент последний раз дослал или отозвал строки
// (миграция 000097; nil — не менял), решения карго его не меняют. RequestKey — ключ запроса
// создания (миграция 000089; nil — без ключа), наружу не отдаётся. DirectID — передача без логистики (миграция 000104): номер
// накладной импортёра, в чью приёмку коды попали сразу (CreateMarkingDirectShipment), CargoName тогда — «Без логистики»; nil —
// обычная.
type MarkingShipment struct {
	ID               int64      `json:"id" gorm:"primaryKey"`
	Status           string     `json:"status"`
	Note             string     `json:"note"`
	RejectedBySystem bool       `json:"rejectedBySystem"`
	ClientID         int64      `json:"clientId"`
	ClientName       string     `json:"clientName" gorm:"->;-:migration"`
	CargoID          int64      `json:"cargoId"`
	CargoName        string     `json:"cargoName" gorm:"->;-:migration"`
	CargoDeleted     bool       `json:"cargoDeleted" gorm:"->;-:migration"`
	CargoDeletedName *string    `json:"-"`
	CodeCount        int        `json:"codeCount"`
	CreatedAt        time.Time  `json:"createdAt" gorm:"default:now()"`
	DecidedAt        *time.Time `json:"decidedAt"`
	ChangedAt        *time.Time `json:"changedAt"`
	Items            JSON       `json:"items" gorm:"type:jsonb"`
	DirectID         *int64     `json:"directId"`
	RequestKey       *string    `json:"-"`
	// SentBy — сотрудник, отправивший накладную за клиента (миграция 000109); nil — сам клиент или поставщик. Только для
	// уведомлений (SetMarkingShipmentSender): решение логиста получает тот, кто отправил.
	SentBy *int64 `json:"-"`
}

func (MarkingShipment) TableName() string { return "marking_shipments" }

// MarkingShipmentItem — позиция передачи: count кодов строки sourceRow заказа fileID; название заказа и ячейки строки —
// на момент отправки. У передачи карго (миграция 000096) — решение карго по строке: Status (sent — ждёт, accepted,
// rejected), Note (причина отказа или недостачи, у остальных — пусто), DecidedAt (nil — ещё ждёт), BySystem (строку
// отклонила система: карго удалён, заблокирован, сменил роль). Принята с недостачей — accepted и Missing > 0: столько
// кодов позиции не приехало (коробки MissingBoxes), они вернулись отправителю; Count остаётся отправленным числом. В
// передачах импортёру и клиенту решение по позициям — только у принятой с недостачей (AcceptMarkingImporterShipment,
// AcceptMarkingClientShipment), в остальных и в операциях импортёра поля решения пустые.
type MarkingShipmentItem struct {
	FileID       int64      `json:"fileId"`
	FileName     string     `json:"fileName"`
	SourceRow    int        `json:"sourceRow"`
	Name         string     `json:"name"`
	Article      string     `json:"article"`
	Sizes        string     `json:"sizes"`
	Count        int        `json:"count"`
	Status       string     `json:"status"`
	Note         string     `json:"note"`
	DecidedAt    *time.Time `json:"decidedAt"`
	BySystem     bool       `json:"bySystem"`
	Missing      int        `json:"missing,omitempty"`
	MissingBoxes []string   `json:"missingBoxes,omitempty"`
	// AddedAt — когда коды строки последний раз дослали в уже созданную накладную (AddMarkingShipmentItems); nil — не досылали.
	AddedAt *time.Time `json:"addedAt,omitempty"`
}

// Waiting — строка передачи карго ждёт решения: sent или без статуса (передачу создал старый код до 000096, пока при
// деплое работали оба контейнера).
func (item MarkingShipmentItem) Waiting() bool {
	return item.Status == MarkingShipmentSent || item.Status == ""
}

// Undecided — снимок позиции без решения карго: так их хранят передачи импортёру и операции импортёра (поля решения во
// входных позициях отбрасываются).
func (item MarkingShipmentItem) Undecided() MarkingShipmentItem {
	item.Status, item.Note, item.DecidedAt, item.BySystem = "", "", nil, false
	item.Missing, item.MissingBoxes, item.AddedAt = 0, nil, nil
	return item
}

// MarkingShipmentRow — строка передачи карго (позиция items): строка sourceRow заказа fileID. Count — сколько кодов
// строки видел карго при решении (DecideMarkingShipmentRows сверяет с позицией); 0 — не сверять. Ключ map — только
// FileID и SourceRow, без Count.
type MarkingShipmentRow struct {
	FileID    int64 `json:"fileId"`
	SourceRow int   `json:"sourceRow"`
	Count     int   `json:"count"`
}

// MarkingShipmentMissing — недостача позиции передачи при приёмке: не приехали коробки Boxes, в них коды Codes (все —
// сейчас в этой передаче; находит сервис). Codes не короче Count позиции — не приехала вся строка.
type MarkingShipmentMissing struct {
	FileID    int64    `json:"fileId"`
	SourceRow int      `json:"sourceRow"`
	Boxes     []string `json:"boxes"`
	Codes     []string `json:"-"`
}

// MarkingStockRow — строка склада клиента: коды строки sourceRow заказа по месту (на складе, отправлены, у карго).
// Name, Article, Sizes — ячейки строки, колонок нет: заполняет сервис по таблице заказа.
type MarkingStockRow struct {
	FileID        int64     `json:"fileId"`
	FileName      string    `json:"fileName"`
	FileCreatedAt time.Time `json:"fileCreatedAt"`
	SourceRow     int       `json:"sourceRow"`
	Name          string    `json:"name" gorm:"-"`
	Article       string    `json:"article" gorm:"-"`
	Sizes         string    `json:"sizes" gorm:"-"`
	Stock         int       `json:"stock"`
	Sent          int       `json:"sent"`
	Accepted      int       `json:"accepted"`
}

// MarkingStock — склад клиента clientID: по строке на каждую строку с кодами заказов, коды которых ведёт он
// (markingHolder: свои и созданные для него сотрудником); новые заказы сверху, внутри
// заказа — по номеру строки. Свободные коды — только у заказов, открытых ему (marks_opened_at); у закрытого (вернули
// на доработку, отозвали) видны лишь строки с кодами в передачах — stock у них 0: коды у карго не пропадают со склада.
// У карго — код принятой строки (cargo_accepted) или код принятой целиком передачи: запас на деплой, когда старый код
// (до 000096) принимает передачу целиком, не ставя флаг; у отклонённых строк shipment_id NULL, поэтому это безопасно.
func (r *Repository) MarkingStock(ctx context.Context, clientID int64) ([]MarkingStockRow, error) {
	rows := []MarkingStockRow{}
	err := r.db.WithContext(ctx).Raw(`SELECT c.file_id, f.name AS file_name, f.created_at AS file_created_at, c.source_row,
			count(*) FILTER (WHERE c.shipment_id IS NULL) AS stock,
			count(*) FILTER (WHERE s.id IS NOT NULL AND NOT (c.cargo_accepted OR s.status = ?)) AS sent,
			count(*) FILTER (WHERE s.id IS NOT NULL AND (c.cargo_accepted OR s.status = ?)) AS accepted
		FROM marking_codes c
		JOIN marking_files f ON f.id = c.file_id
		LEFT JOIN marking_shipments s ON s.id = c.shipment_id
		WHERE `+markingHolder+` = ? AND (f.marks_opened_at IS NOT NULL OR c.shipment_id IS NOT NULL)
		GROUP BY c.file_id, f.name, f.created_at, c.source_row
		ORDER BY f.created_at DESC, c.file_id DESC, c.source_row`, MarkingShipmentAccepted, MarkingShipmentAccepted, clientID).
		Scan(&rows).Error
	return rows, err
}

// MarkingStockCells — ячейки строки заказа для склада: значения наименования, артикула и размерного ряда.
type MarkingStockCells struct {
	FileID    int64
	SourceRow int
	Name      string
	Article   string
	Sizes     string
}

// MarkingStockCells — по строке на каждую строку таблиц (table_rows) заказов ids: значения ячеек nameKey, article и
// sizes (нет ячейки или значения — ""). Только эти значения, а не таблицы целиком: у большого склада таблицы — десятки
// мегабайт. Строка таблицы с одним sourceRow дважды — последняя (как разбор таблицы в Go); заказа нет, таблица не массив
// или элемент без sourceRow — ничего. ids пуст — пустой список без запроса.
func (r *Repository) MarkingStockCells(ctx context.Context, ids []int64, nameKey string) ([]MarkingStockCells, error) {
	cells := []MarkingStockCells{}
	if len(ids) == 0 {
		return cells, nil
	}
	err := r.db.WithContext(ctx).Raw(`SELECT DISTINCT ON (f.id, (t.row->>'sourceRow')::int) f.id AS file_id, (t.row->>'sourceRow')::int AS source_row,
			COALESCE(t.row->'cells'->?->>'value', '') AS name,
			COALESCE(t.row->'cells'->'article'->>'value', '') AS article,
			COALESCE(t.row->'cells'->'sizes'->>'value', '') AS sizes
		FROM marking_files f
		CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(f.table_rows) = 'array' THEN f.table_rows ELSE '[]' END) WITH ORDINALITY AS t(row, n)
		WHERE f.id IN ? AND t.row->>'sourceRow' IS NOT NULL
		ORDER BY f.id, (t.row->>'sourceRow')::int, t.n DESC`, nameKey, ids).Scan(&cells).Error
	return cells, err
}

// MarkingOrderBox — строка заказа для передач логиста: клиент заказа (имя или email, как ClientName списка файлов), номер
// строки для кода коробки и ячейка «Коробок». SourceRow 0 — в таблице заказа строк нет.
type MarkingOrderBox struct {
	FileID     int64
	ClientName string
	SourceRow  int
	BoxNo      int64
	Boxes      string
}

// MarkingOrderBoxes — по строке на каждую строку таблиц заказов ids, как MarkingStockCells (только эти значения; один
// sourceRow дважды — последняя), но заказ без строк — тоже одной строкой: клиент известен. Заказа нет — ничего; ids
// пуст — пустой список без запроса.
func (r *Repository) MarkingOrderBoxes(ctx context.Context, ids []int64) ([]MarkingOrderBox, error) {
	boxes := []MarkingOrderBox{}
	if len(ids) == 0 {
		return boxes, nil
	}
	err := r.db.WithContext(ctx).Raw(`SELECT DISTINCT ON (f.id, (t.row->>'sourceRow')::int) f.id AS file_id, `+markingClientName+`,
			COALESCE((t.row->>'sourceRow')::int, 0) AS source_row, COALESCE((t.row->>'boxNo')::bigint, 0) AS box_no,
			COALESCE(t.row->'cells'->'boxes'->>'value', '') AS boxes
		FROM marking_files f
		LEFT JOIN users cl ON cl.id = f.client_id
		LEFT JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(f.table_rows) = 'array' THEN f.table_rows ELSE '[]' END) WITH ORDINALITY AS t(row, n)
			ON t.row->>'sourceRow' IS NOT NULL
		WHERE f.id IN ?
		ORDER BY f.id, (t.row->>'sourceRow')::int, t.n DESC`, ids).Scan(&boxes).Error
	return boxes, err
}

// MarkingCargo — карго в списке получателей передачи: имя (или email).
type MarkingCargo struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// MarkingCargos — действующие (не заблокированные) сотрудники с ролью cargo по имени.
func (r *Repository) MarkingCargos(ctx context.Context) ([]MarkingCargo, error) {
	cargos := []MarkingCargo{}
	err := r.db.WithContext(ctx).Table("users").Select("id, COALESCE(NULLIF(name, ''), email) AS name").
		Where("role = ? AND disabled_at IS NULL", RoleCargo).Order("name, id").Scan(&cargos).Error
	return cargos, err
}

// MarkingStockShort — позиция передачи, которой не хватило кодов: stock — сколько свободных у строки sourceRow заказа
// fileID (0 — нет совсем, в том числе у чужого или закрытого клиенту заказа).
type MarkingStockShort struct {
	FileID    int64 `json:"fileId"`
	SourceRow int   `json:"sourceRow"`
	Stock     int   `json:"stock"`
}

// MarkingStockShortError — передача не создана: позиции с нехваткой кодов по заказу и строке; errors.Is с
// ErrMarkingStockShort — верно.
type MarkingStockShortError struct{ Short []MarkingStockShort }

func (e *MarkingStockShortError) Error() string        { return ErrMarkingStockShort.Error() }
func (e *MarkingStockShortError) Is(target error) bool { return target == ErrMarkingStockShort }

// CreateMarkingShipment — передача клиента clientID карго cargoID (статус sent, code_count — сумма count, items —
// снимок, requestKey — ключ запроса, "" — без ключа) одной транзакцией: каждой позиции помечается ровно count
// свободных кодов её строки (самые ранние по id), только у своего заказа клиента (markingHolder), открытого ему. Кодов меньше —
// *MarkingStockShortError со всеми такими позициями, ничего не записано; ключ уже у другой передачи клиента —
// ErrMarkingShipmentKeyTaken; карго уже не действующий карго — ErrMarkingCargoGone; в обоих случаях ничего не
// записано. Возвращает id передачи.
//
// Блокировки — по порядку: замок передач клиента (lockMarkingShipmentClient: передачи клиента и чтение по ключу —
// по очереди на всех экземплярах), строки своих заказов клиента из передачи (FOR NO KEY UPDATE по id: не мешает внешним
// ключам на marking_files), карго в users (KEY SHARE), вставка передачи (её внешние ключи берут KEY SHARE и на
// клиента), коды по (file_id, source_row). Передачи одного заказа так идут по очереди и вторая читает коды уже после записи первой — без
// ложной нехватки; две передачи из нескольких заказов не ждут друг друга по кругу. Изменения заказа (статусы строк,
// смена листа, удаление, возврат, закрытие маркировок) тоже начинают с его строки: ждут передачу или она их. Заказы —
// раньше вставки: DeleteUser клиента берёт его заказы раньше его строки в users.
func (r *Repository) CreateMarkingShipment(ctx context.Context, clientID, cargoID int64, requestKey string, items []MarkingShipmentItem) (int64, error) {
	return r.createMarkingShipment(ctx, clientID, cargoID, requestKey, items, false)
}

// CreateMarkingDirectShipment — импортёр importerID отправляет коды клиента clientID без логистики, сразу в свою приёмку: одной
// транзакцией — передача, как в CreateMarkingShipment (правила, ошибки и блокировки те же; вместо карго — действующий
// импортёр, иначе ErrMarkingImporterGone), и накладная импортёру (DirectID), обе уже приняты им самим. Дальше коды — как
// принятые от логистики: ввод в оборот и передача клиенту. Возвращает id передачи; отмена — UndoMarkingImporterShipment.
func (r *Repository) CreateMarkingDirectShipment(ctx context.Context, clientID, importerID int64, requestKey string, items []MarkingShipmentItem) (int64, error) {
	return r.createMarkingShipment(ctx, clientID, importerID, requestKey, items, true)
}

func (r *Repository) createMarkingShipment(ctx context.Context, clientID, cargoID int64, requestKey string, items []MarkingShipmentItem, direct bool) (int64, error) {
	status, role, gone, now := MarkingShipmentSent, RoleCargo, ErrMarkingCargoGone, time.Now()
	if direct {
		status, role, gone = MarkingShipmentAccepted, RoleImporter, ErrMarkingImporterGone
	}
	items = slices.Clone(items)
	for i := range items {
		items[i] = items[i].Undecided()
		items[i].Status = status
		if direct {
			items[i].DecidedAt = &now
		}
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		return 0, err
	}
	shipment := MarkingShipment{ClientID: clientID, CargoID: cargoID, Status: status, Items: encoded}
	if requestKey != "" {
		shipment.RequestKey = &requestKey
	}
	for _, item := range items {
		shipment.CodeCount += item.Count
	}
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockMarkingShipmentClient(tx, clientID); err != nil {
			return err
		}
		if err := lockMarkingShipmentFiles(tx, clientID, items); err != nil {
			return err
		}
		// Карго (без логистики — импортёр) — ещё действующий, KEY SHARE до конца транзакции: одновременное отключение или смена роли
		// (UpdateUser, FOR UPDATE на сотрудника) либо закончилось раньше — карго здесь не найден, либо ждёт этой передачи
		// и отклоняет её вместе с остальными ждущими приёмки.
		var cargo []int64
		if err := tx.Raw(`SELECT id FROM users WHERE id = ? AND role = ? AND disabled_at IS NULL FOR KEY SHARE`, cargoID, role).
			Scan(&cargo).Error; err != nil {
			return fmt.Errorf("lock marking cargo: %w", err)
		}
		if len(cargo) == 0 {
			return gone
		}
		if direct {
			if err := createMarkingDirectBill(tx, &shipment, items, now); err != nil {
				return err
			}
		}
		if err := tx.Create(&shipment).Error; err != nil {
			if requestKey != "" && isUniqueViolation(err) {
				return ErrMarkingShipmentKeyTaken
			}
			return fmt.Errorf("create marking shipment: %w", err)
		}
		if err := shipMarkingCodes(tx, shipment.ID, clientID, items); err != nil || !direct {
			return err
		}
		if err := tx.Model(&MarkingCode{}).Where("shipment_id = ?", shipment.ID).
			Updates(map[string]any{"cargo_accepted": true, "importer_shipment_id": *shipment.DirectID}).Error; err != nil {
			return fmt.Errorf("accept direct marking codes: %w", err)
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	return shipment.ID, nil
}

// createMarkingDirectBill — в транзакции tx накладная импортёру для передачи без логистики shipment (ещё не записана; items — её
// позиции, now — время приёмки): принята, DirectID передачи — её номер.
func createMarkingDirectBill(tx *gorm.DB, shipment *MarkingShipment, items []MarkingShipmentItem, now time.Time) error {
	// Решения по позициям у накладной импортёру — только при недостаче (AcceptMarkingImporterShipment).
	plain := make([]MarkingShipmentItem, len(items))
	for i := range items {
		plain[i] = items[i].Undecided()
	}
	encoded, err := json.Marshal(plain)
	if err != nil {
		return err
	}
	bill := MarkingImporterShipment{CargoID: shipment.CargoID, ImporterID: shipment.CargoID, Status: MarkingShipmentAccepted,
		CodeCount: shipment.CodeCount, Items: encoded, CreatedAt: now, DecidedAt: &now}
	if err := tx.Create(&bill).Error; err != nil {
		return fmt.Errorf("create direct marking importer shipment: %w", err)
	}
	shipment.CreatedAt, shipment.DecidedAt, shipment.DirectID = now, &now, &bill.ID
	return nil
}

// lockMarkingShipmentFiles — в транзакции tx блокирует строки своих заказов клиента clientID (markingHolder) из позиций
// items (FOR NO KEY UPDATE по id: не мешает внешним ключам на marking_files; OF f — только заказы, не users) — второй шаг
// блокировок CreateMarkingShipment.
func lockMarkingShipmentFiles(tx *gorm.DB, clientID int64, items []MarkingShipmentItem) error {
	files := make([]int64, 0, len(items))
	for _, item := range items {
		files = append(files, item.FileID)
	}
	var locked []int64
	if err := tx.Raw(`SELECT f.id FROM marking_files f WHERE f.id IN ? AND `+markingHolder+` = ? ORDER BY f.id FOR NO KEY UPDATE OF f`, files, clientID).
		Scan(&locked).Error; err != nil {
		return fmt.Errorf("lock marking files: %w", err)
	}
	return nil
}

// shipMarkingCodes — в транзакции tx помечает передаче shipmentID по count свободных кодов строки каждой позиции items
// (самые ранние по id, только у своего заказа клиента clientID, открытого ему), позиции — по заказу и строке. Заказы
// уже заблокированы (lockMarkingShipmentFiles). Кодов меньше — *MarkingStockShortError со всеми такими позициями:
// транзакцию откатывает вызывающий.
// ponytail: по UPDATE на позицию; одним UPDATE с unnest позиций, если передачи в тысячи строк станут медленными.
func shipMarkingCodes(tx *gorm.DB, shipmentID, clientID int64, items []MarkingShipmentItem) error {
	ordered := slices.Clone(items)
	slices.SortFunc(ordered, func(a, b MarkingShipmentItem) int {
		return cmp.Or(cmp.Compare(a.FileID, b.FileID), cmp.Compare(a.SourceRow, b.SourceRow))
	})
	var short []MarkingStockShort
	for _, item := range ordered {
		// ANY(ARRAY(…)) — подзапрос выполняется один раз (InitPlan); с IN (…) планировщик может перезапускать его на
		// каждую строку (semi join), и LIMIT с FOR UPDATE пометил бы все свободные коды строки, а не count.
		// cargo_accepted = false: запас на код, вернувшийся на склад старым кодом (до 000096) с флагом принятой строки.
		result := tx.Exec(`UPDATE marking_codes SET shipment_id = ?, cargo_accepted = false WHERE id = ANY(ARRAY(
			SELECT c.id FROM marking_codes c JOIN marking_files f ON f.id = c.file_id
			WHERE c.file_id = ? AND c.source_row = ? AND c.shipment_id IS NULL AND `+markingHolder+` = ? AND f.marks_opened_at IS NOT NULL
			ORDER BY c.id LIMIT ? FOR UPDATE OF c))`, shipmentID, item.FileID, item.SourceRow, clientID, item.Count)
		if result.Error != nil {
			return fmt.Errorf("ship marking codes: %w", result.Error)
		}
		// Заказ заблокирован: помечено меньше count — значит, свободных кодов у строки ровно столько.
		if result.RowsAffected < int64(item.Count) {
			short = append(short, MarkingStockShort{FileID: item.FileID, SourceRow: item.SourceRow, Stock: int(result.RowsAffected)})
		}
	}
	if len(short) > 0 {
		return &MarkingStockShortError{Short: short}
	}
	return nil
}

// lockOwnMarkingShipment — в транзакции tx передача id клиента clientID под FOR UPDATE, ещё ждущая приёмки: нет или
// чужая — ErrNotFound, уже решена — ErrMarkingShipmentDecided.
func lockOwnMarkingShipment(tx *gorm.DB, id, clientID int64) (MarkingShipment, error) {
	var shipment MarkingShipment
	err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND client_id = ?", id, clientID).Take(&shipment).Error
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		return shipment, ErrNotFound
	case err != nil:
		return shipment, fmt.Errorf("lock marking shipment: %w", err)
	case shipment.Status != MarkingShipmentSent:
		return shipment, ErrMarkingShipmentDecided
	}
	return shipment, nil
}

// AddMarkingShipmentItems — клиент clientID досылает позиции items в свою ждущую приёмки (sent) передачу id одной
// транзакцией: каждой позиции помечается count свободных кодов её строки, как в CreateMarkingShipment. Строка уже в
// передаче и ждёт — её count растёт (остальной снимок позиции не меняется), иначе позиция (sent) — в конец items в
// порядке запроса; code_count — плюс сумма count, статус остаётся sent. Ничего не записано: передачи нет или чужая —
// ErrNotFound; уже решена — ErrMarkingShipmentDecided; строка уже принята или отклонена в ней —
// ErrMarkingShipmentRowDecided (две позиции одной строки нельзя: решение обновляет коды по строке); кодов меньше —
// *MarkingStockShortError со всеми такими позициями. changed_at — сейчас.
//
// Блокировки — по порядку, как в CreateMarkingShipment: замок передач клиента, строки своих заказов клиента из items,
// передача (FOR UPDATE), коды. Логиста в users не блокирует: передача под FOR UPDATE ещё sent — значит, его отключение
// (rejectCargoShipments, тоже FOR UPDATE на передачи) либо ещё не дошло до неё и после нашего коммита отклонит и
// досланные строки, либо ждёт нас.
func (r *Repository) AddMarkingShipmentItems(ctx context.Context, id, clientID int64, items []MarkingShipmentItem) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockMarkingShipmentClient(tx, clientID); err != nil {
			return err
		}
		if err := lockMarkingShipmentFiles(tx, clientID, items); err != nil {
			return err
		}
		shipment, err := lockOwnMarkingShipment(tx, id, clientID)
		if err != nil {
			return err
		}
		var stored []MarkingShipmentItem
		if err := json.Unmarshal(shipment.Items, &stored); err != nil {
			return fmt.Errorf("read marking shipment items: %w", err)
		}
		index := make(map[MarkingShipmentRow]int, len(stored))
		for i, item := range stored {
			index[MarkingShipmentRow{FileID: item.FileID, SourceRow: item.SourceRow}] = i
		}
		for _, item := range items {
			if i, ok := index[MarkingShipmentRow{FileID: item.FileID, SourceRow: item.SourceRow}]; ok && !stored[i].Waiting() {
				return ErrMarkingShipmentRowDecided
			}
		}
		if err := shipMarkingCodes(tx, shipment.ID, clientID, items); err != nil {
			return err
		}
		count, now := 0, time.Now()
		for _, item := range items {
			count += item.Count
			key := MarkingShipmentRow{FileID: item.FileID, SourceRow: item.SourceRow}
			if i, ok := index[key]; ok {
				stored[i].Count += item.Count
				stored[i].AddedAt = &now
				continue
			}
			item = item.Undecided()
			item.Status, item.AddedAt = MarkingShipmentSent, &now
			index[key] = len(stored)
			stored = append(stored, item)
		}
		encoded, err := json.Marshal(stored)
		if err != nil {
			return err
		}
		if err := tx.Model(&MarkingShipment{}).Where("id = ?", shipment.ID).
			Updates(map[string]any{"items": JSON(encoded), "code_count": shipment.CodeCount + count, "changed_at": now}).Error; err != nil {
			return fmt.Errorf("add marking shipment items: %w", err)
		}
		return nil
	})
}

// RecallMarkingShipmentRows — клиент clientID убирает ждущие строки rows из своей ждущей приёмки (sent) передачи id
// одной транзакцией: их коды возвращаются на склад (shipment_id NULL, как при отклонении), позиции удаляются из items,
// code_count — минус их count. Повтор строки в rows — один раз; Count строки не сверяется (строка убирается целиком).
// Позиций не осталось — передача удаляется (deleted); остались только решённые — передача решена, как после решения
// последней строки (markingShipmentDecision). changed_at — сейчас. Ничего не
// изменено: передачи нет или чужая — ErrNotFound; уже решена — ErrMarkingShipmentDecided; строки нет в передаче —
// ErrMarkingShipmentRowMissing; строка уже решена — ErrMarkingShipmentRowDecided. Передача блокируется (FOR UPDATE)
// раньше кодов, как в DecideMarkingShipmentRows: отзыв и решения логиста по одной передаче идут по очереди.
func (r *Repository) RecallMarkingShipmentRows(ctx context.Context, id, clientID int64, rows []MarkingShipmentRow) (deleted bool, err error) {
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		shipment, err := lockOwnMarkingShipment(tx, id, clientID)
		if err != nil {
			return err
		}
		var items []MarkingShipmentItem
		if err := json.Unmarshal(shipment.Items, &items); err != nil {
			return fmt.Errorf("read marking shipment items: %w", err)
		}
		index := make(map[MarkingShipmentRow]int, len(items))
		for i, item := range items {
			index[MarkingShipmentRow{FileID: item.FileID, SourceRow: item.SourceRow}] = i
		}
		recalled := make(map[int]bool, len(rows))
		pairs := make([][]any, 0, len(rows))
		count := 0
		for _, row := range rows {
			i, ok := index[MarkingShipmentRow{FileID: row.FileID, SourceRow: row.SourceRow}]
			switch {
			case !ok:
				return ErrMarkingShipmentRowMissing
			case !items[i].Waiting():
				return ErrMarkingShipmentRowDecided
			case !recalled[i]:
				recalled[i] = true
				pairs = append(pairs, []any{row.FileID, row.SourceRow})
				count += items[i].Count
			}
		}
		if err := tx.Exec(`UPDATE marking_codes SET shipment_id = NULL WHERE shipment_id = ? AND (file_id, source_row) IN ?`, shipment.ID, pairs).Error; err != nil {
			return fmt.Errorf("recall marking shipment codes: %w", err)
		}
		kept := make([]MarkingShipmentItem, 0, len(items))
		for i, item := range items {
			if !recalled[i] {
				kept = append(kept, item)
			}
		}
		if len(kept) == 0 {
			if err := tx.Delete(&MarkingShipment{}, shipment.ID).Error; err != nil {
				return fmt.Errorf("delete marking shipment: %w", err)
			}
			deleted = true
			return nil
		}
		now := time.Now()
		values, err := markingShipmentDecision(kept, now)
		if err != nil {
			return err
		}
		values["code_count"], values["changed_at"] = shipment.CodeCount-count, now
		if err := tx.Model(&MarkingShipment{}).Where("id = ?", shipment.ID).Updates(values).Error; err != nil {
			return fmt.Errorf("recall marking shipment rows: %w", err)
		}
		return nil
	})
	return deleted && err == nil, err
}

// lockMarkingShipmentClient — транзакционный advisory-замок передач клиента clientID (до конца транзакции tx): создание
// передачи и чтение по ключу запроса этого клиента идут по очереди на всех экземплярах backend. Только _xact_: за
// пулером Supabase в режиме транзакций сессионные замки не работают. Пространство имён — в тексте ключа хеша.
func lockMarkingShipmentClient(tx *gorm.DB, clientID int64) error {
	if err := tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended('marking_shipment_client:' || ?::bigint::text, 0))`, clientID).Error; err != nil {
		return fmt.Errorf("lock marking shipment client: %w", err)
	}
	return nil
}

// MarkingShipmentByKey — передача клиента clientID с ключом запроса key; нет — ErrNotFound. Читает после замка
// передач клиента (lockMarkingShipmentClient): идущее на любом экземпляре создание передачи клиента сначала
// заканчивается, поэтому «нет» не значит «ещё создаётся».
func (r *Repository) MarkingShipmentByKey(ctx context.Context, clientID int64, key string) (MarkingShipment, error) {
	var shipment MarkingShipment
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockMarkingShipmentClient(tx, clientID); err != nil {
			return err
		}
		return (&Repository{db: tx}).markingShipments(ctx).Where("s.client_id = ? AND s.request_key = ?", clientID, key).Take(&shipment).Error
	})
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return shipment, ErrNotFound
	}
	return shipment, err
}

// markingShipments — передачи с именами клиента и карго (имя или email); удалённых клиента и карго — имена, сохранённые при
// удалении: client_id и cargo_id у них — администратор-наследник, чьё имя другой стороне не показывается.
func (r *Repository) markingShipments(ctx context.Context) *gorm.DB {
	return r.db.WithContext(ctx).Table("marking_shipments AS s").
		Joins("JOIN users c ON c.id = s.client_id").Joins("JOIN users g ON g.id = s.cargo_id").
		Select("s.*, COALESCE(s.client_deleted_name, NULLIF(c.name, ''), c.email) AS client_name, " +
			"CASE WHEN s.direct_id IS NOT NULL THEN '" + MarkingNoCargo + "' ELSE COALESCE(s.cargo_deleted_name, NULLIF(g.name, ''), g.email) END AS cargo_name, " +
			"s.cargo_deleted_name IS NOT NULL AND s.direct_id IS NULL AS cargo_deleted")
}

// MarkingShipments — передачи клиента userID (cargo — адресованные карго userID), новые сверху; у карго ждущие приёмки —
// раньше решённых: лимит их не отрежет.
// ponytail: без постраничной выдачи — последние 1000 передач, как MarkingFiles.
func (r *Repository) MarkingShipments(ctx context.Context, userID int64, cargo bool) ([]MarkingShipment, error) {
	column, order := "s.client_id", "s.created_at DESC, s.id DESC"
	if cargo {
		column, order = "s.cargo_id", "s.status = '"+MarkingShipmentSent+"' DESC, "+order
	}
	shipments := []MarkingShipment{}
	err := r.markingShipments(ctx).Where(column+" = ?", userID).Order(order).Limit(1000).Find(&shipments).Error
	return shipments, err
}

// MarkingFileShipments — передачи, в составе которых есть строки заказа fileID (items @>), в любом статусе, новые
// сверху; items — весь снимок, с позициями других заказов.
// ponytail: без индекса по items, как MarkingCargoShipments; GIN-индекс, если передач станут тысячи.
func (r *Repository) MarkingFileShipments(ctx context.Context, fileID int64) ([]MarkingShipment, error) {
	shipments := []MarkingShipment{}
	err := r.markingShipments(ctx).Where("s.items @> ?::jsonb", fmt.Sprintf(`[{"fileId":%d}]`, fileID)).
		Order("s.created_at DESC, s.id DESC").Find(&shipments).Error
	return shipments, err
}

// MarkingShipment — передача id; нет — ErrNotFound.
func (r *Repository) MarkingShipment(ctx context.Context, id int64) (MarkingShipment, error) {
	var shipment MarkingShipment
	err := r.markingShipments(ctx).Where("s.id = ?", id).Take(&shipment).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return shipment, ErrNotFound
	}
	return shipment, err
}

// cargoCodes — условие на marking_codes: код в передаче логиста (параметр — cargo_id). Отклонённая строка обнуляет
// shipment_id своих кодов, отправка импортёру его сохраняет: это коды, которые логист принял или ещё ждёт.
const cargoCodes = "shipment_id IN (SELECT id FROM marking_shipments WHERE cargo_id = ?)"

// markingHeldCodes — условие на marking_codes: коды, с которыми сейчас работает логист или импортёр (параметры — его id
// дважды и MarkingShipmentAccepted; у сотрудника одна роль). Импортёр — коды накладных ему, ждущих приёмки и принятых
// (отклонённая коды отпускает); логист — свои (cargoCodes), пока их не принял импортёр.
const markingHeldCodes = "(importer_shipment_id IN (SELECT id FROM marking_importer_shipments WHERE importer_id = ?) OR " + cargoCodes +
	" AND NOT EXISTS (SELECT 1 FROM marking_importer_shipments i WHERE i.id = importer_shipment_id AND i.status = ?))"

// MarkingCargoShipments — передачи логиста cargoID, кроме отклонённых целиком (status rejected), по id: только id,
// status и снимок строк items; fileID > 0 — только передачи со строками заказа fileID (items @>).
// ponytail: все такие передачи логиста на каждый запрос к заказу (requireMarkingFile) и к списку, без индекса по items;
// таблица «строки логиста» или GIN-индекс по items, если передач станут тысячи.
func (r *Repository) MarkingCargoShipments(ctx context.Context, cargoID, fileID int64) ([]MarkingShipment, error) {
	shipments := []MarkingShipment{}
	query := r.db.WithContext(ctx).Select("id", "status", "items").
		Where("cargo_id = ? AND status <> ?", cargoID, MarkingShipmentRejected)
	if fileID > 0 {
		query = query.Where("items @> ?::jsonb", fmt.Sprintf(`[{"fileId":%d}]`, fileID))
	}
	err := query.Order("id").Find(&shipments).Error
	return shipments, err
}

// DecideMarkingShipmentRows — карго cargoID принимает (accept) или отклоняет с причиной note строки rows передачи id
// одной транзакцией; rows пуст — все ещё ждущие. Принятые коды — у карго (cargo_accepted; ошибочную приёмку отменяет
// UndoMarkingShipmentRows), отклонённые возвращаются на склад клиента (shipment_id NULL), отказ окончательный. Повтор строки в rows — один раз.
// Ничего не изменено: передачи нет или чужая — ErrNotFound; уже решена (или rows пуст, а ждущих нет) —
// ErrMarkingShipmentDecided; строки нет в передаче — ErrMarkingShipmentRowMissing; строка уже решена —
// ErrMarkingShipmentRowDecided; Count строки (больше 0) не совпал с позицией — ErrMarkingShipmentRowChanged (клиент
// изменил строку после того, как карго её увидел). Передача блокируется (FOR UPDATE) раньше кодов, как в
// rejectCargoShipments: решения по одной передаче идут по очереди.
func (r *Repository) DecideMarkingShipmentRows(ctx context.Context, id, cargoID int64, rows []MarkingShipmentRow, accept bool, note string) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		shipment, err := lockCargoMarkingShipment(tx, id, cargoID)
		if err != nil {
			return err
		}
		if shipment.Status != MarkingShipmentSent {
			return ErrMarkingShipmentDecided
		}
		return decideMarkingShipmentRows(tx, &shipment, rows, nil, accept, note, false)
	})
}

// AcceptMarkingShipmentMissing — как DecideMarkingShipmentRows с accept, но часть строк rows принимается с недостачей
// missing (по одной на строку, строка — из rows): её коды Codes возвращаются на склад клиента (shipment_id NULL),
// остальные коды строки — у карго; в снимке позиция — accepted с Missing, MissingBoxes и причиной note. Коды недостачи
// уже не все в этой передаче или это все коды строки — ErrMarkingShipmentRowChanged, ничего не изменено.
func (r *Repository) AcceptMarkingShipmentMissing(ctx context.Context, id, cargoID int64, rows []MarkingShipmentRow, missing []MarkingShipmentMissing, note string) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		shipment, err := lockCargoMarkingShipment(tx, id, cargoID)
		if err != nil {
			return err
		}
		if shipment.Status != MarkingShipmentSent {
			return ErrMarkingShipmentDecided
		}
		return decideMarkingShipmentRows(tx, &shipment, rows, missing, true, note, false)
	})
}

// lockCargoMarkingShipment — в транзакции tx передача id карго cargoID под FOR UPDATE, в любом статусе: нет или чужая —
// ErrNotFound.
func lockCargoMarkingShipment(tx *gorm.DB, id, cargoID int64) (MarkingShipment, error) {
	var shipment MarkingShipment
	err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND cargo_id = ?", id, cargoID).Take(&shipment).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return shipment, ErrNotFound
	}
	if err != nil {
		return shipment, fmt.Errorf("lock marking shipment: %w", err)
	}
	return shipment, nil
}

// returnMissingCodes — в транзакции tx возвращает отправителю коды недостачи m передачи shipmentID: column — колонка
// передачи (shipment_id, importer_shipment_id, client_shipment_id), back — SET возврата кода. Не все они сейчас в этой
// передаче — ErrMarkingShipmentRowChanged.
// ponytail: по UPDATE на строку с недостачей (до 10 000 кодов на строку — в пределах параметров запроса).
func returnMissingCodes(tx *gorm.DB, column, back string, shipmentID int64, m MarkingShipmentMissing) error {
	if len(m.Codes) == 0 {
		return ErrMarkingShipmentRowChanged
	}
	result := tx.Exec(`UPDATE marking_codes SET `+back+` WHERE `+column+` = ? AND file_id = ? AND source_row = ? AND code IN ?`,
		shipmentID, m.FileID, m.SourceRow, m.Codes)
	if result.Error != nil {
		return fmt.Errorf("return missing marking codes: %w", result.Error)
	}
	if result.RowsAffected != int64(len(m.Codes)) {
		return ErrMarkingShipmentRowChanged
	}
	return nil
}

// decideMarkingShipmentRows — решение по строкам rows (пуст — все ждущие) передачи shipment, уже заблокированной в tx и
// ждущей приёмки (sent); missing — недостача принимаемых строк (AcceptMarkingShipmentMissing; note — её причина); ошибки
// — как DecideMarkingShipmentRows. Коды строк, затем снимок items (status, note,
// decidedAt — сейчас); ждущих строк не осталось — решена и передача: accepted, если принята хоть одна строка, иначе
// rejected с причиной note (последнего отказа); decided_at — сейчас. bySystem — строки отклонила система: передаче
// rejected_by_system при любом итоге.
func decideMarkingShipmentRows(tx *gorm.DB, shipment *MarkingShipment, rows []MarkingShipmentRow, missing []MarkingShipmentMissing, accept bool, note string, bySystem bool) error {
	var items []MarkingShipmentItem
	if err := json.Unmarshal(shipment.Items, &items); err != nil {
		return fmt.Errorf("read marking shipment items: %w", err)
	}
	var picked []int
	if len(rows) == 0 {
		for i, item := range items {
			if item.Waiting() {
				picked = append(picked, i)
			}
		}
		if len(picked) == 0 {
			return ErrMarkingShipmentDecided
		}
	} else {
		index := make(map[MarkingShipmentRow]int, len(items))
		for i, item := range items {
			index[MarkingShipmentRow{FileID: item.FileID, SourceRow: item.SourceRow}] = i
		}
		seen := make(map[int]bool, len(rows))
		for _, row := range rows {
			i, ok := index[MarkingShipmentRow{FileID: row.FileID, SourceRow: row.SourceRow}]
			switch {
			case !ok:
				return ErrMarkingShipmentRowMissing
			case !items[i].Waiting():
				return ErrMarkingShipmentRowDecided
			case row.Count > 0 && row.Count != items[i].Count:
				return ErrMarkingShipmentRowChanged
			case !seen[i]:
				seen[i] = true
				picked = append(picked, i)
			}
		}
	}
	// Коды недостачи — до остальных: уйдя из передачи, под решение строки они не попадут.
	short := make(map[MarkingShipmentRow]MarkingShipmentMissing, len(missing))
	for _, m := range missing {
		short[MarkingShipmentRow{FileID: m.FileID, SourceRow: m.SourceRow}] = m
	}
	pairs := make([][]any, 0, len(picked))
	for _, i := range picked {
		pairs = append(pairs, []any{items[i].FileID, items[i].SourceRow})
		if m, ok := short[MarkingShipmentRow{FileID: items[i].FileID, SourceRow: items[i].SourceRow}]; ok {
			if len(m.Codes) >= items[i].Count {
				return ErrMarkingShipmentRowChanged
			}
			if err := returnMissingCodes(tx, "shipment_id", "shipment_id = NULL", shipment.ID, m); err != nil {
				return err
			}
		}
	}
	status, set, itemNote := MarkingShipmentAccepted, "cargo_accepted = true", ""
	if !accept {
		status, set, itemNote = MarkingShipmentRejected, "shipment_id = NULL", note
	}
	if err := tx.Exec(`UPDATE marking_codes SET `+set+` WHERE shipment_id = ? AND (file_id, source_row) IN ?`, shipment.ID, pairs).Error; err != nil {
		return fmt.Errorf("decide marking shipment codes: %w", err)
	}
	now := time.Now()
	for _, i := range picked {
		items[i].Status, items[i].Note, items[i].DecidedAt, items[i].BySystem = status, itemNote, &now, bySystem && !accept
		if m, ok := short[MarkingShipmentRow{FileID: items[i].FileID, SourceRow: items[i].SourceRow}]; ok {
			items[i].Note, items[i].Missing, items[i].MissingBoxes = note, len(m.Codes), m.Boxes
		}
	}
	values, err := markingShipmentDecision(items, now)
	if err != nil {
		return err
	}
	if bySystem {
		values["rejected_by_system"] = true
	}
	if err := tx.Model(&MarkingShipment{}).Where("id = ?", shipment.ID).Updates(values).Error; err != nil {
		return fmt.Errorf("decide marking shipment: %w", err)
	}
	return nil
}

// markingShipmentDecision — поля передачи для записи по её снимку items (уже изменённому): items; ждущих строк не
// осталось — передача решена: status accepted, если принята хоть одна строка, иначе rejected с причиной последнего по
// времени (decidedAt) отказа; decided_at — now.
func markingShipmentDecision(items []MarkingShipmentItem, now time.Time) (map[string]any, error) {
	pending, accepted := false, false
	var last *MarkingShipmentItem
	for i, item := range items {
		pending = pending || item.Waiting()
		accepted = accepted || item.Status == MarkingShipmentAccepted
		if item.Status == MarkingShipmentRejected && (last == nil || last.DecidedAt == nil ||
			item.DecidedAt != nil && !item.DecidedAt.Before(*last.DecidedAt)) {
			last = &items[i]
		}
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		return nil, err
	}
	values := map[string]any{"items": JSON(encoded)}
	if !pending {
		values["decided_at"] = now
		values["status"] = MarkingShipmentAccepted
		if !accepted {
			values["status"] = MarkingShipmentRejected
			if last != nil {
				values["note"] = last.Note
			}
		}
	}
	return values, nil
}

// UndoMarkingShipmentRows — карго cargoID отменяет ошибочную приёмку строк rows (Count не сверяется, повтор — один раз)
// передачи id одной транзакцией: строки снова ждут приёмки, их коды — без cargo_accepted; передача — sent, decided_at
// NULL, note пустая. Строка была принята с недостачей — недостающие коды остаются у клиента: count позиции — сколько
// её кодов сейчас в передаче, code_count меньше на разницу. rejected_by_system — по оставшимся позициям (BySystem). Передача была accepted — её остальные позиции без статуса становятся accepted, а коды —
// cargo_accepted (запас на старый код до 000096: у них принятие определял статус передачи). Ничего не изменено:
// передачи нет или чужая — ErrNotFound; строки нет в ней — ErrMarkingShipmentRowMissing; строка не принята —
// ErrMarkingShipmentRowNotAccepted; хоть один её код в передаче импортёру — ErrMarkingShipmentRowAtImporter.
//
// Блокировки — по порядку: замок передач карго импортёрам (lockMarkingImporterShipmentCargo), карго в users (KEY SHARE),
// передача (FOR UPDATE), коды. Карго — раньше передачи: отключение, смена роли и удаление (UpdateUser, DeleteUser) берут
// его FOR UPDATE раньше его передач — либо уже закончились (карго не найден — ErrNotFound), либо ждут отмены и отклонят
// снова ждущие строки; иначе они остались бы ждать карго, которого нет. Круга нет: advisory-замок те не берут, а
// CreateMarkingImporterShipment после него тоже берёт сначала users. Замок — первым: CreateMarkingImporterShipment берёт его же и читает статус передачи без блокировки её строки —
// без замка он мог бы отправить импортёру коды по прежнему accepted.
func (r *Repository) UndoMarkingShipmentRows(ctx context.Context, id, cargoID int64, rows []MarkingShipmentRow) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockMarkingImporterShipmentCargo(tx, cargoID); err != nil {
			return err
		}
		var cargo []int64
		if err := tx.Raw(`SELECT id FROM users WHERE id = ? AND role = ? AND disabled_at IS NULL FOR KEY SHARE`, cargoID, RoleCargo).
			Scan(&cargo).Error; err != nil {
			return fmt.Errorf("lock marking cargo: %w", err)
		}
		if len(cargo) == 0 {
			return ErrNotFound
		}
		shipment, err := lockCargoMarkingShipment(tx, id, cargoID)
		if err != nil {
			return err
		}
		var items []MarkingShipmentItem
		if err := json.Unmarshal(shipment.Items, &items); err != nil {
			return fmt.Errorf("read marking shipment items: %w", err)
		}
		index := make(map[MarkingShipmentRow]int, len(items))
		for i := range items {
			if shipment.Status == MarkingShipmentAccepted && items[i].Waiting() {
				items[i].Status, items[i].DecidedAt = MarkingShipmentAccepted, shipment.DecidedAt
			}
			index[MarkingShipmentRow{FileID: items[i].FileID, SourceRow: items[i].SourceRow}] = i
		}
		undone := make(map[int]bool, len(rows))
		pairs := make([][]any, 0, len(rows))
		for _, row := range rows {
			i, ok := index[MarkingShipmentRow{FileID: row.FileID, SourceRow: row.SourceRow}]
			switch {
			case !ok:
				return ErrMarkingShipmentRowMissing
			case items[i].Status != MarkingShipmentAccepted:
				return ErrMarkingShipmentRowNotAccepted
			case !undone[i]:
				undone[i] = true
				pairs = append(pairs, []any{row.FileID, row.SourceRow})
			}
		}
		var codes []struct {
			FileID           int64
			SourceRow        int
			Total, Forwarded int
		}
		if err := tx.Raw(`SELECT file_id, source_row, count(*) AS total, count(importer_shipment_id) AS forwarded FROM marking_codes
			WHERE shipment_id = ? AND (file_id, source_row) IN ? GROUP BY file_id, source_row`, id, pairs).Scan(&codes).Error; err != nil {
			return fmt.Errorf("count marking shipment codes: %w", err)
		}
		actual := make(map[MarkingShipmentRow]int, len(codes))
		for _, row := range codes {
			if row.Forwarded > 0 {
				return ErrMarkingShipmentRowAtImporter
			}
			actual[MarkingShipmentRow{FileID: row.FileID, SourceRow: row.SourceRow}] = row.Total
		}
		if shipment.Status == MarkingShipmentAccepted {
			if err := tx.Exec(`UPDATE marking_codes SET cargo_accepted = true WHERE shipment_id = ? AND NOT cargo_accepted`, id).Error; err != nil {
				return fmt.Errorf("keep accepted marking codes: %w", err)
			}
		}
		if err := tx.Exec(`UPDATE marking_codes SET cargo_accepted = false WHERE shipment_id = ? AND (file_id, source_row) IN ?`, id, pairs).Error; err != nil {
			return fmt.Errorf("undo marking shipment codes: %w", err)
		}
		count := shipment.CodeCount
		for i := range undone {
			// Не Count − Missing: старый код (до 000097), решая другую строку при деплое, стёр бы Missing из снимка.
			left := actual[MarkingShipmentRow{FileID: items[i].FileID, SourceRow: items[i].SourceRow}]
			count -= items[i].Count - left
			added := items[i].AddedAt // досылка остаётся досылкой: по ней «Склад» видит, что отклонённую строку отправили снова
			items[i] = items[i].Undecided()
			items[i].Status, items[i].Count, items[i].AddedAt = MarkingShipmentSent, left, added
		}
		bySystem := slices.ContainsFunc(items, func(item MarkingShipmentItem) bool { return item.BySystem })
		encoded, err := json.Marshal(items)
		if err != nil {
			return err
		}
		if err := tx.Model(&MarkingShipment{}).Where("id = ?", id).Updates(map[string]any{"items": JSON(encoded), "code_count": count,
			"status": MarkingShipmentSent, "decided_at": nil, "note": "", "rejected_by_system": bySystem}).Error; err != nil {
			return fmt.Errorf("undo marking shipment rows: %w", err)
		}
		return nil
	})
}

// AcceptMarkingShipment — карго cargoID принимает все ждущие строки передачи id; ошибки — DecideMarkingShipmentRows.
func (r *Repository) AcceptMarkingShipment(ctx context.Context, id, cargoID int64) error {
	return r.DecideMarkingShipmentRows(ctx, id, cargoID, nil, true, "")
}

// RejectMarkingShipment — карго cargoID отклоняет с причиной note все ждущие строки передачи id: их коды возвращаются
// на склад; ошибки — DecideMarkingShipmentRows, тогда ничего не изменено.
func (r *Repository) RejectMarkingShipment(ctx context.Context, id, cargoID int64, note string) error {
	return r.DecideMarkingShipmentRows(ctx, id, cargoID, nil, false, note)
}

// rejectCargoShipments — в транзакции tx у всех передач карго cargoID, ещё ждущих приёмки (удалён, заблокирован, сменил
// роль: решать по ним больше некому), отклоняет с причиной note ждущие строки — их коды возвращаются на склад; принятые
// строки остаются у карго. Итог передачи — accepted, если принята хоть одна строка, иначе rejected; отметка «отклонила
// система» (rejected_by_system) — при любом итоге. Передачи блокируются по id (FOR UPDATE) раньше кодов: одновременное
// решение карго дождётся и не найдёт передачу в sent.
// ponytail: по передаче за раз; одним UPDATE, если у карго станут тысячи ждущих передач.
func rejectCargoShipments(tx *gorm.DB, cargoID int64, note string) error {
	var shipments []MarkingShipment
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("cargo_id = ? AND status = ?", cargoID, MarkingShipmentSent).
		Order("id").Find(&shipments).Error; err != nil {
		return fmt.Errorf("lock cargo shipments: %w", err)
	}
	for i := range shipments {
		// Ждущих строк нет, а передача sent (несогласованный снимок, например после деплоя со старым кодом) — пропускается:
		// удаление или блокировка карго из-за одной передачи не срывается.
		err := decideMarkingShipmentRows(tx, &shipments[i], nil, nil, false, note, true)
		if err != nil && !errors.Is(err, ErrMarkingShipmentDecided) {
			return fmt.Errorf("reject cargo shipment %d: %w", shipments[i].ID, err)
		}
	}
	return nil
}

// MarkingShipmentCodes — коды передачи id по заказу, строке и порядку выдачи; нет — пустой список.
func (r *Repository) MarkingShipmentCodes(ctx context.Context, id int64) ([]MarkingCode, error) {
	codes := []MarkingCode{}
	err := r.db.WithContext(ctx).Model(&MarkingCode{}).Select("id, file_id, source_row, code").Where("shipment_id = ?", id).
		Order("file_id, source_row, id").Find(&codes).Error
	return codes, err
}

// MarkingRowsShipped — есть ли у строк rows заказа fileID коды в передаче карго; rows пуст — нет.
func (r *Repository) MarkingRowsShipped(ctx context.Context, fileID int64, rows []int) (bool, error) {
	if len(rows) == 0 {
		return false, nil
	}
	var found []int64
	err := r.db.WithContext(ctx).Model(&MarkingCode{}).Where("file_id = ? AND source_row IN ? AND shipment_id IS NOT NULL", fileID, rows).
		Limit(1).Pluck("id", &found).Error
	return len(found) > 0, err
}

// MarkingRowCodePath — путь кодов строки заказа: Shipped — в передачах карго, Accepted — приняты логистикой (строка
// передачи принята, cargo_accepted, или принята целиком передача — запас на код до 000096, как в MarkingStock;
// ушедшие импортёру — тоже), Importer — у импортёра (в принятых им передачах от карго), Circulated — введено в
// оборот. Каждое следующее — часть предыдущего. Из введённых в оборот: ClientWaiting — переданы клиенту и ждут его
// приёмки, Handed — у клиента (принял накладную или передано без неё, markingHanded). Recipient — имена получателей, которым
// импортёр передал коды строки вместо клиента заказа (через «, »; логисту и поставщику сервис не отдаёт), OtherWaiting — сколько
// из ClientWaiting ждут приёмки ими. ImporterBills и ClientBills — номера накладных импортёру и клиенту, в которых сейчас коды
// строки (через «, » по возрастанию), Holder — имена импортёров, принявших коды строки, но не ведущих заказ (не закреплены за
// ним и не его автор; через «, »); кому что отдавать, решает сервис (ClientView).
type MarkingRowCodePath struct {
	Shipped       int `json:"shipped"`
	Accepted      int `json:"accepted"`
	Importer      int `json:"importer"`
	Circulated    int `json:"circulated"`
	ClientWaiting int `json:"clientWaiting"`
	Handed        int `json:"handed"`

	Recipient    string `json:"recipient,omitempty"`
	OtherWaiting int    `json:"otherWaiting,omitempty"`

	ImporterBills string `json:"importerBills,omitempty"`
	ClientBills   string `json:"clientBills,omitempty"`
	Holder        string `json:"holder,omitempty"`
}

// markingBillNumbers — номера накладных column (id) в группе через «, » по возрастанию — как числа, а не как текст; нет — "".
// where — какие накладные в счёт ("" — все).
func markingBillNumbers(column, where string) string {
	filter := column + " IS NOT NULL"
	if where != "" {
		filter += " AND " + where
	}
	return "COALESCE(array_to_string(array_agg(DISTINCT " + column + " ORDER BY " + column + ") FILTER (WHERE " + filter + "), ', '), '')"
}

// markingHanded — условие «код у клиента» (c — marking_codes, k — его накладная клиенту, LEFT JOIN; параметр —
// MarkingShipmentAccepted): передан и накладную принял клиент либо накладной нет (передан до 000098, принимать некому).
const markingHanded = "c.handover_id IS NOT NULL AND (c.client_shipment_id IS NULL OR k.status = ?)"

// markingRecipientName — имя получателя накладной клиенту k (kc — он в users), как в markingClientShipments.
const markingRecipientName = "COALESCE(k.client_deleted_name, NULLIF(kc.name, ''), kc.email)"

// markingOtherRecipient — условие «накладная k адресована не клиенту заказа f» (LEFT JOIN: накладной нет — ложно). Клиента
// заказа удалили (f.client_id NULL, его накладные — с client_deleted_name у наследника) — его же накладные чужими не считаются.
// ponytail: заказу удалённого клиента назначили нового — тот увидит прежнего как получателя; точный признак — колонка у накладной.
const markingOtherRecipient = "k.id IS NOT NULL AND k.client_id IS DISTINCT FROM f.client_id AND NOT (f.client_id IS NULL AND k.client_deleted_name IS NOT NULL)"

// MarkingCodePaths — по номеру строки заказа fileID путь её кодов (MarkingRowCodePath); строк без кодов в передачах
// карго в карте нет. Отклонённые передачи (карго и импортёру) коды обнуляют — такие коды уже не в счёте. cargoID > 0 —
// только коды логиста cargoID (cargoCodes), 0 — все. Коды сначала считаются по строке, передачам и шагам, имена получателей
// присоединяются к группам (как fillMarkingImporterProgress): string_agg(DISTINCT) по каждому коду — сортировка всех кодов заказа.
func (r *Repository) MarkingCodePaths(ctx context.Context, fileID, cargoID int64) (map[int]MarkingRowCodePath, error) {
	var rows []struct {
		SourceRow int
		MarkingRowCodePath
	}
	where, args := "", []any{MarkingShipmentAccepted, MarkingShipmentAccepted, MarkingShipmentSent, MarkingShipmentAccepted, MarkingShipmentSent, MarkingShipmentAccepted, fileID}
	if cargoID > 0 {
		where, args = " AND c."+cargoCodes, append(args, cargoID)
	}
	err := r.db.WithContext(ctx).Raw(`SELECT c.source_row, sum(c.n)::bigint AS shipped,
			COALESCE(sum(c.n) FILTER (WHERE c.cargo_accepted OR s.status = ?), 0)::bigint AS accepted,
			COALESCE(sum(c.n) FILTER (WHERE i.status = ?), 0)::bigint AS importer,
			COALESCE(sum(c.n) FILTER (WHERE c.circulation_id IS NOT NULL), 0)::bigint AS circulated,
			COALESCE(sum(c.n) FILTER (WHERE k.status = ?), 0)::bigint AS client_waiting,
			COALESCE(sum(c.n) FILTER (WHERE `+markingHanded+`), 0)::bigint AS handed,
			COALESCE(string_agg(DISTINCT `+markingRecipientName+`, ', ') FILTER (WHERE `+markingOtherRecipient+`), '') AS recipient,
			COALESCE(sum(c.n) FILTER (WHERE k.status = ? AND `+markingOtherRecipient+`), 0)::bigint AS other_waiting,
			`+markingBillNumbers("i.id", "")+` AS importer_bills, `+markingBillNumbers("k.id", "")+` AS client_bills,
			COALESCE(string_agg(DISTINCT COALESCE(i.importer_deleted_name, `+markingImporterName("ki")+`), ', ')
				FILTER (WHERE i.status = ? AND i.importer_id IS DISTINCT FROM f.assignee_id AND i.importer_id IS DISTINCT FROM f.created_by), '') AS holder
		FROM (SELECT c.file_id, c.source_row, c.shipment_id, c.cargo_accepted, c.importer_shipment_id, c.circulation_id, c.handover_id, c.client_shipment_id, count(*) AS n
			FROM marking_codes c WHERE c.file_id = ? AND c.shipment_id IS NOT NULL`+where+`
			GROUP BY c.file_id, c.source_row, c.shipment_id, c.cargo_accepted, c.importer_shipment_id, c.circulation_id, c.handover_id, c.client_shipment_id) c
		JOIN marking_files f ON f.id = c.file_id LEFT JOIN marking_shipments s ON s.id = c.shipment_id
		LEFT JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
		LEFT JOIN marking_client_shipments k ON k.id = c.client_shipment_id
		LEFT JOIN users kc ON kc.id = k.client_id
		LEFT JOIN users ki ON ki.id = i.importer_id
		GROUP BY c.source_row`, args...).Scan(&rows).Error
	paths := make(map[int]MarkingRowCodePath, len(rows))
	for _, row := range rows {
		paths[row.SourceRow] = row.MarkingRowCodePath
	}
	return paths, err
}

// MarkingRowsProgress — «Ход работы» в списке заказов: строк, у которых все коды (Shipped, Accepted, Importer,
// Circulated, Handed) и часть кодов (…Part) — в передачах карго, приняты логистикой (cargo_accepted или принята целиком
// передача — запас на код до 000096, как в MarkingStock; ушедшие импортёру — тоже), у импортёра (в принятых им
// передачах от карго), введены в оборот, у клиента (markingHanded: ждущие его приёмки — ещё нет). ClientWaiting — строк, у
// которых хоть один код ждёт приёмки клиентом заказа (переданные другому получателю — нет). Direct — строк, все коды которых ушли импортёру без логистики
// (CreateMarkingDirectShipment); по кодам логиста — всегда 0.
type MarkingRowsProgress struct {
	Shipped, ShippedPart       int
	Accepted, AcceptedPart     int
	Importer, ImporterPart     int
	Circulated, CirculatedPart int
	Handed, HandedPart         int
	ClientWaiting              int
	Direct                     int
}

// MarkingRowsProgress — по id заказа из fileIDs ход работы его строк с кодами в передачах карго (отклонённые передачи
// коды обнуляют: RejectMarkingShipment, RejectMarkingImporterShipment); заказов без таких строк в карте нет; fileIDs
// пуст — пустая карта без запроса. Сначала отправленные коды заказов (частичный индекс marking_codes_shipment_idx или
// (file_id, source_row)) с их передачами импортёру по первичному ключу, затем «всего» по индексу (file_id, source_row)
// только для строк, где они есть: коды строк без передач не читаются. cargoID > 0 — ход работы по кодам логиста cargoID
// (cargoCodes), и «всего» у строки — тоже только его коды в ней: клиент отправил ему часть строки или строка поделена
// между логистами — этапы всё равно доходят до полных; 0 — по всем кодам, «всего» — все коды строки.
// ponytail: считает коды показанных заказов при каждом открытии списка; при больших объёмах — счётчики строк в
// marking_files, обновляемые при передачах, их отклонении и операциях импортёра.
func (r *Repository) MarkingRowsProgress(ctx context.Context, fileIDs []int64, cargoID int64) (map[int64]MarkingRowsProgress, error) {
	counts := map[int64]MarkingRowsProgress{}
	if len(fileIDs) == 0 {
		return counts, nil
	}
	var rows []struct {
		FileID int64
		MarkingRowsProgress
	}
	where, args := "", []any{MarkingShipmentAccepted, MarkingShipmentAccepted, MarkingShipmentSent, MarkingShipmentAccepted, fileIDs}
	if cargoID > 0 {
		where, args = " AND c."+cargoCodes, append(args, cargoID, cargoID)
	}
	err := r.db.WithContext(ctx).Raw(`SELECT s.file_id,
			count(*) FILTER (WHERE s.shipped = t.total) AS shipped, count(*) FILTER (WHERE s.shipped < t.total) AS shipped_part,
			count(*) FILTER (WHERE s.accepted = t.total) AS accepted,
			count(*) FILTER (WHERE s.accepted > 0 AND s.accepted < t.total) AS accepted_part,
			count(*) FILTER (WHERE s.importer = t.total) AS importer,
			count(*) FILTER (WHERE s.importer > 0 AND s.importer < t.total) AS importer_part,
			count(*) FILTER (WHERE s.circulated = t.total) AS circulated,
			count(*) FILTER (WHERE s.circulated > 0 AND s.circulated < t.total) AS circulated_part,
			count(*) FILTER (WHERE s.handed = t.total) AS handed, count(*) FILTER (WHERE s.handed > 0 AND s.handed < t.total) AS handed_part,
			count(*) FILTER (WHERE s.client_waiting > 0) AS client_waiting,
			count(*) FILTER (WHERE s.direct = t.total) AS direct
		FROM (SELECT c.file_id, c.source_row, count(*) AS shipped,
				count(*) FILTER (WHERE cs.direct_id IS NOT NULL) AS direct,
				count(*) FILTER (WHERE c.cargo_accepted OR cs.status = ?) AS accepted,
				count(*) FILTER (WHERE i.status = ?) AS importer,
				count(*) FILTER (WHERE c.circulation_id IS NOT NULL) AS circulated,
				count(*) FILTER (WHERE k.status = ? AND k.client_id = f.client_id) AS client_waiting,
				count(*) FILTER (WHERE `+markingHanded+`) AS handed
			FROM marking_codes c JOIN marking_files f ON f.id = c.file_id LEFT JOIN marking_shipments cs ON cs.id = c.shipment_id
			LEFT JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
			LEFT JOIN marking_client_shipments k ON k.id = c.client_shipment_id
			WHERE c.shipment_id IS NOT NULL AND c.file_id IN ?`+where+` GROUP BY c.file_id, c.source_row) s
		CROSS JOIN LATERAL (SELECT count(*) AS total FROM marking_codes c
			WHERE c.file_id = s.file_id AND c.source_row = s.source_row`+where+`) t
		GROUP BY s.file_id`, args...).Scan(&rows).Error
	for _, row := range rows {
		counts[row.FileID] = row.MarkingRowsProgress
	}
	return counts, err
}
