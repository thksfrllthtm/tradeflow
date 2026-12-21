package repository

// Маркировки, склад клиента: коды выданных ему заказов и передачи кодов карго (миграция 000088). Код на складе —
// без передачи (shipment_id NULL) у заказа, открытого клиенту (marks_opened_at); в передаче — ждёт приёмки, пока карго
// не принял его строку; принятый (cargo_accepted, миграция 000096) — у карго. Отклонение строки возвращает её коды на
// склад.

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
// rejected или accepted с принятыми раньше строками). RequestKey — ключ запроса
// создания (миграция 000089; nil — без ключа), наружу не отдаётся.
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
	Items            JSON       `json:"items" gorm:"type:jsonb"`
	RequestKey       *string    `json:"-"`
}

func (MarkingShipment) TableName() string { return "marking_shipments" }

// MarkingShipmentItem — позиция передачи: count кодов строки sourceRow заказа fileID; название заказа и ячейки строки —
// на момент отправки. У передачи карго (миграция 000096) — решение карго по строке: Status (sent — ждёт, accepted,
// rejected), Note (причина отказа, у остальных — пусто), DecidedAt (nil — ещё ждёт), BySystem (строку отклонила
// система: карго удалён, заблокирован, сменил роль); в передачах импортёру и операциях импортёра пустые.
type MarkingShipmentItem struct {
	FileID    int64      `json:"fileId"`
	FileName  string     `json:"fileName"`
	SourceRow int        `json:"sourceRow"`
	Name      string     `json:"name"`
	Article   string     `json:"article"`
	Sizes     string     `json:"sizes"`
	Count     int        `json:"count"`
	Status    string     `json:"status"`
	Note      string     `json:"note"`
	DecidedAt *time.Time `json:"decidedAt"`
	BySystem  bool       `json:"bySystem"`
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
	return item
}

// MarkingShipmentRow — строка передачи карго (позиция items): строка sourceRow заказа fileID.
type MarkingShipmentRow struct {
	FileID    int64 `json:"fileId"`
	SourceRow int   `json:"sourceRow"`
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

// MarkingStock — склад клиента clientID: по строке на каждую строку его заказов с кодами; новые заказы сверху, внутри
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
		WHERE f.created_by = ? AND (f.marks_opened_at IS NOT NULL OR c.shipment_id IS NOT NULL)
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
// свободных кодов её строки (самые ранние по id), только у своего заказа клиента, открытого ему. Кодов меньше —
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
// ponytail: по UPDATE на позицию; одним UPDATE с unnest позиций, если передачи в тысячи строк станут медленными.
func (r *Repository) CreateMarkingShipment(ctx context.Context, clientID, cargoID int64, requestKey string, items []MarkingShipmentItem) (int64, error) {
	items = slices.Clone(items)
	for i := range items {
		items[i] = items[i].Undecided()
		items[i].Status = MarkingShipmentSent
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		return 0, err
	}
	shipment := MarkingShipment{ClientID: clientID, CargoID: cargoID, Status: MarkingShipmentSent, Items: encoded}
	if requestKey != "" {
		shipment.RequestKey = &requestKey
	}
	ordered := slices.Clone(items)
	slices.SortFunc(ordered, func(a, b MarkingShipmentItem) int {
		return cmp.Or(cmp.Compare(a.FileID, b.FileID), cmp.Compare(a.SourceRow, b.SourceRow))
	})
	var files []int64
	for _, item := range ordered {
		shipment.CodeCount += item.Count
		if len(files) == 0 || files[len(files)-1] != item.FileID {
			files = append(files, item.FileID)
		}
	}
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockMarkingShipmentClient(tx, clientID); err != nil {
			return err
		}
		var locked []int64
		if err := tx.Raw(`SELECT id FROM marking_files WHERE id IN ? AND created_by = ? ORDER BY id FOR NO KEY UPDATE`, files, clientID).
			Scan(&locked).Error; err != nil {
			return fmt.Errorf("lock marking files: %w", err)
		}
		// Карго — ещё действующий карго, KEY SHARE до конца транзакции: одновременное отключение или смена роли
		// (UpdateUser, FOR UPDATE на сотрудника) либо закончилось раньше — карго здесь не найден, либо ждёт этой передачи
		// и отклоняет её вместе с остальными ждущими приёмки.
		var cargo []int64
		if err := tx.Raw(`SELECT id FROM users WHERE id = ? AND role = ? AND disabled_at IS NULL FOR KEY SHARE`, cargoID, RoleCargo).
			Scan(&cargo).Error; err != nil {
			return fmt.Errorf("lock marking cargo: %w", err)
		}
		if len(cargo) == 0 {
			return ErrMarkingCargoGone
		}
		if err := tx.Create(&shipment).Error; err != nil {
			if requestKey != "" && isUniqueViolation(err) {
				return ErrMarkingShipmentKeyTaken
			}
			return fmt.Errorf("create marking shipment: %w", err)
		}
		var short []MarkingStockShort
		for _, item := range ordered {
			// ANY(ARRAY(…)) — подзапрос выполняется один раз (InitPlan); с IN (…) планировщик может перезапускать его на
			// каждую строку (semi join), и LIMIT с FOR UPDATE пометил бы все свободные коды строки, а не count.
			// cargo_accepted = false: запас на код, вернувшийся на склад старым кодом (до 000096) с флагом принятой строки.
			result := tx.Exec(`UPDATE marking_codes SET shipment_id = ?, cargo_accepted = false WHERE id = ANY(ARRAY(
				SELECT c.id FROM marking_codes c JOIN marking_files f ON f.id = c.file_id
				WHERE c.file_id = ? AND c.source_row = ? AND c.shipment_id IS NULL AND f.created_by = ? AND f.marks_opened_at IS NOT NULL
				ORDER BY c.id LIMIT ? FOR UPDATE OF c))`, shipment.ID, item.FileID, item.SourceRow, clientID, item.Count)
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
	})
	if err != nil {
		return 0, err
	}
	return shipment.ID, nil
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

// markingShipments — передачи с именами клиента и карго (имя или email); удалённого карго — имя, сохранённое при
// удалении: cargo_id у него — администратор-наследник, чьё имя клиенту не показывается.
func (r *Repository) markingShipments(ctx context.Context) *gorm.DB {
	return r.db.WithContext(ctx).Table("marking_shipments AS s").
		Joins("JOIN users c ON c.id = s.client_id").Joins("JOIN users g ON g.id = s.cargo_id").
		Select("s.*, COALESCE(NULLIF(c.name, ''), c.email) AS client_name, " +
			"COALESCE(s.cargo_deleted_name, NULLIF(g.name, ''), g.email) AS cargo_name, s.cargo_deleted_name IS NOT NULL AS cargo_deleted")
}

// MarkingShipments — передачи клиента userID (cargo — адресованные карго userID), новые сверху.
// ponytail: без постраничной выдачи — последние 1000 передач, как MarkingFiles.
func (r *Repository) MarkingShipments(ctx context.Context, userID int64, cargo bool) ([]MarkingShipment, error) {
	column := "s.client_id"
	if cargo {
		column = "s.cargo_id"
	}
	shipments := []MarkingShipment{}
	err := r.markingShipments(ctx).Where(column+" = ?", userID).Order("s.created_at DESC, s.id DESC").Limit(1000).Find(&shipments).Error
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
// одной транзакцией; rows пуст — все ещё ждущие. Решение по строке окончательное: принятые коды — у карго
// (cargo_accepted), отклонённые возвращаются на склад клиента (shipment_id NULL). Повтор строки в rows — один раз.
// Ничего не изменено: передачи нет или чужая — ErrNotFound; уже решена (или rows пуст, а ждущих нет) —
// ErrMarkingShipmentDecided; строки нет в передаче — ErrMarkingShipmentRowMissing; строка уже решена —
// ErrMarkingShipmentRowDecided. Передача блокируется (FOR UPDATE) раньше кодов, как в rejectCargoShipments: решения
// по одной передаче идут по очереди.
func (r *Repository) DecideMarkingShipmentRows(ctx context.Context, id, cargoID int64, rows []MarkingShipmentRow, accept bool, note string) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var shipment MarkingShipment
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND cargo_id = ?", id, cargoID).Take(&shipment).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("lock marking shipment: %w", err)
		}
		if shipment.Status != MarkingShipmentSent {
			return ErrMarkingShipmentDecided
		}
		return decideMarkingShipmentRows(tx, &shipment, rows, accept, note, false)
	})
}

// decideMarkingShipmentRows — решение по строкам rows (пуст — все ждущие) передачи shipment, уже заблокированной в tx и
// ждущей приёмки (sent); ошибки — как DecideMarkingShipmentRows. Коды строк, затем снимок items (status, note,
// decidedAt — сейчас); ждущих строк не осталось — решена и передача: accepted, если принята хоть одна строка, иначе
// rejected с причиной note (последнего отказа); decided_at — сейчас. bySystem — строки отклонила система: передаче
// rejected_by_system при любом итоге.
func decideMarkingShipmentRows(tx *gorm.DB, shipment *MarkingShipment, rows []MarkingShipmentRow, accept bool, note string, bySystem bool) error {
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
			i, ok := index[row]
			switch {
			case !ok:
				return ErrMarkingShipmentRowMissing
			case !items[i].Waiting():
				return ErrMarkingShipmentRowDecided
			case !seen[i]:
				seen[i] = true
				picked = append(picked, i)
			}
		}
	}
	pairs := make([][]any, 0, len(picked))
	for _, i := range picked {
		pairs = append(pairs, []any{items[i].FileID, items[i].SourceRow})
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
	}
	pending, accepted := false, false
	for _, item := range items {
		pending = pending || item.Waiting()
		accepted = accepted || item.Status == MarkingShipmentAccepted
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		return err
	}
	values := map[string]any{"items": JSON(encoded)}
	if !pending {
		values["decided_at"] = now
		values["status"] = MarkingShipmentAccepted
		if !accepted {
			values["status"], values["note"] = MarkingShipmentRejected, note
		}
	}
	if bySystem {
		values["rejected_by_system"] = true
	}
	if err := tx.Model(&MarkingShipment{}).Where("id = ?", shipment.ID).Updates(values).Error; err != nil {
		return fmt.Errorf("decide marking shipment: %w", err)
	}
	return nil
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
		err := decideMarkingShipmentRows(tx, &shipments[i], nil, false, note, true)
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
// оборот, Handed — передано клиенту. Каждое следующее — часть предыдущего.
type MarkingRowCodePath struct {
	Shipped    int `json:"shipped"`
	Accepted   int `json:"accepted"`
	Importer   int `json:"importer"`
	Circulated int `json:"circulated"`
	Handed     int `json:"handed"`
}

// MarkingCodePaths — по номеру строки заказа fileID путь её кодов (MarkingRowCodePath); строк без кодов в передачах
// карго в карте нет. Отклонённые передачи (карго и импортёру) коды обнуляют — такие коды уже не в счёте. cargoID > 0 —
// только коды логиста cargoID (cargoCodes), 0 — все.
func (r *Repository) MarkingCodePaths(ctx context.Context, fileID, cargoID int64) (map[int]MarkingRowCodePath, error) {
	var rows []struct {
		SourceRow int
		MarkingRowCodePath
	}
	where, args := "", []any{MarkingShipmentAccepted, MarkingShipmentAccepted, fileID}
	if cargoID > 0 {
		where, args = " AND c."+cargoCodes, append(args, cargoID)
	}
	err := r.db.WithContext(ctx).Raw(`SELECT c.source_row, count(*) AS shipped,
			count(*) FILTER (WHERE c.cargo_accepted OR s.status = ?) AS accepted,
			count(*) FILTER (WHERE i.status = ?) AS importer,
			count(*) FILTER (WHERE c.circulation_id IS NOT NULL) AS circulated,
			count(*) FILTER (WHERE c.handover_id IS NOT NULL) AS handed
		FROM marking_codes c LEFT JOIN marking_shipments s ON s.id = c.shipment_id
		LEFT JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
		WHERE c.file_id = ? AND c.shipment_id IS NOT NULL`+where+`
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
// передачах от карго), введены в оборот, переданы клиенту.
type MarkingRowsProgress struct {
	Shipped, ShippedPart       int
	Accepted, AcceptedPart     int
	Importer, ImporterPart     int
	Circulated, CirculatedPart int
	Handed, HandedPart         int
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
	where, args := "", []any{MarkingShipmentAccepted, MarkingShipmentAccepted, fileIDs}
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
			count(*) FILTER (WHERE s.handed = t.total) AS handed, count(*) FILTER (WHERE s.handed > 0 AND s.handed < t.total) AS handed_part
		FROM (SELECT c.file_id, c.source_row, count(*) AS shipped,
				count(*) FILTER (WHERE c.cargo_accepted OR cs.status = ?) AS accepted,
				count(*) FILTER (WHERE i.status = ?) AS importer,
				count(*) FILTER (WHERE c.circulation_id IS NOT NULL) AS circulated,
				count(*) FILTER (WHERE c.handover_id IS NOT NULL) AS handed
			FROM marking_codes c LEFT JOIN marking_shipments cs ON cs.id = c.shipment_id
			LEFT JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
			WHERE c.shipment_id IS NOT NULL AND c.file_id IN ?`+where+` GROUP BY c.file_id, c.source_row) s
		CROSS JOIN LATERAL (SELECT count(*) AS total FROM marking_codes c
			WHERE c.file_id = s.file_id AND c.source_row = s.source_row`+where+`) t
		GROUP BY s.file_id`, args...).Scan(&rows).Error
	for _, row := range rows {
		counts[row.FileID] = row.MarkingRowsProgress
	}
	return counts, err
}
