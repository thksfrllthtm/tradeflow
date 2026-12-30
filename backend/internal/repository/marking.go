package repository

// Маркировки: загруженные файлы (миграция 000074).

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// MarkingFile — загруженный файл: таблица (TableRows) одним jsonb, счётчики для списка, итог последней проверки.
type MarkingFile struct {
	ID          int64 `gorm:"primaryKey"`
	Name        string
	Sheets      JSON `gorm:"type:jsonb"`
	Sheet       string
	TableRows   JSON `gorm:"type:jsonb"`
	RowCount    int
	ReadyCount  int
	AskCount    int
	Remarks     JSON `gorm:"type:jsonb"`
	RemarkCount int
	CheckCount  int
	CheckAI     JSON `gorm:"column:check_ai;type:jsonb"` // итог ИИ проверки, а пока её не было — фонового разбора ({} — нет)
	CheckedAt   *time.Time
	ReturnedAt  *time.Time // вернули с модерации на доработку; NULL — не возвращали или отправлен снова (миграция 000082)
	// RulesAppliedAt — нажали «Заполнить по правилу»: столбцы правила считаются; NULL — ещё нет (миграция 000084).
	RulesAppliedAt *time.Time
	// MarksOpenedAt — маркировки открыты клиенту (открываются сами, openReadyMarks); NULL — закрыты (миграция 000087). У
	// неотправленного заказа клиента или поставщика всегда NULL.
	MarksOpenedAt *time.Time
	SourceKey     string
	// Parsing — файл ещё разбирает ИИ в фоне, заказ не изменить (миграция 000103); снимают FinishMarkingParse и
	// StopMarkingParsing.
	Parsing bool
	// Строк проверено программой и отпечатки строк на момент проверки (NULL — проверка до отпечатков или её не было).
	CheckedCount int
	CheckedRows  JSON `gorm:"type:jsonb"`
	// Строк отправлено на модерацию (sent_count > 0 — заказ на модерации, MarkMarkingSent), на обработке,
	// маркировки получены (миграция 000080), отклонены (миграция 000086); последние три — по статусам строк таблицы.
	SentCount int
	// SentAt — когда заказ ушёл в работу: последняя отправка на модерацию (возврат и отзыв её не стирают), а у заказа, который
	// не отправляли, — первая запись статусов строк (SaveMarkingStages); NULL — ни того, ни другого (миграция 000112).
	SentAt          *time.Time
	ProcessingCount int
	ReceivedCount   int
	RejectedCount   int
	CreatedBy       *int64
	AssigneeID      *int64    // импортер, взявший заказ в работу; NULL — никто (миграция 000083)
	ClientID        *int64    // клиент заказа (аккаунт «Клиент»); NULL — не указан или удалён (миграция 000094)
	CreatedAt       time.Time `gorm:"default:now()"`
	UpdatedAt       time.Time `gorm:"default:now()"`
	// EditAskedCount, EditOpenCount — строк, изменить которые владелец просит, и строк, открытых ему для правки (по
	// table_rows); RowsAsked, RowsNote — сколько строк он просит добавить (0 — не просит) и причина отказа (миграция 000106).
	EditAskedCount int
	EditOpenCount  int
	RowsAsked      int
	RowsNote       string
	// CreatedByName, CreatedByRole — имя (или email) и роль загрузившего, AssigneeName, ClientName — имя (или email)
	// взявшего и клиента, у импортёра — компания (markingImporterName); только чтение (MarkingFile), в таблице колонок нет.
	CreatedByName string `gorm:"->;-:migration"`
	CreatedByRole string `gorm:"->;-:migration"`
	AssigneeName  string `gorm:"->;-:migration"`
	ClientName    string `gorm:"->;-:migration"`
	// HolderID — владелец кодов заказа (markingHolder); nil — сейчас никто; только чтение (MarkingFile).
	HolderID *int64 `gorm:"->;-:migration"`
	// ClientNoLogin — клиент заказа сам войти не может (markingNoLogin); только чтение (MarkingFile).
	ClientNoLogin bool `gorm:"->;-:migration"`
}

func (MarkingFile) TableName() string { return "marking_files" }

// MarkingFileSummary — строка списка файлов (без таблицы).
type MarkingFileSummary struct {
	ID            int64      `json:"id"`
	Name          string     `json:"name"`
	Sheet         string     `json:"sheet"`
	Rows          int        `json:"rows"`
	Ready         int        `json:"ready"`
	Ask           int        `json:"ask"`
	Checked       bool       `json:"checked"`
	Remarks       int        `json:"remarks"`
	CheckedRows   int        `json:"checkedRows"`
	Sent          int        `json:"sent"`
	Processing    int        `json:"processing"`
	Received      int        `json:"received"`
	Rejected      int        `json:"rejected"`
	ReturnedAt    *time.Time `json:"returnedAt"`
	HasSource     bool       `json:"hasSource"`
	Parsing       bool       `json:"parsing"` // файл ещё разбирает ИИ в фоне (marking_files.parsing)
	CreatedBy     *int64     `json:"createdBy"`
	CreatedByName string     `json:"createdByName"`
	CreatedAt     time.Time  `json:"createdAt"`
	// UpdatedAt — последнее сохранение заказа (marking_files.updated_at).
	UpdatedAt time.Time `json:"updatedAt"`
	// EditAsked — строк, изменить которые просит владелец, EditOpen — строк, открытых ему для правки, RowsAsked — сколько
	// строк он просит добавить; логисту — 0.
	EditAsked int `json:"editAsked"`
	EditOpen  int `json:"editOpen"`
	RowsAsked int `json:"rowsAsked"`
	// ClientID, ClientName — клиент заказа и его имя (или email); не указан — null и "".
	ClientID   *int64 `json:"clientId"`
	ClientName string `json:"clientName"`
	// ClientNoLogin — клиент заказа сам войти не может (markingNoLogin), и за него действует сотрудник: по нему сайт показывает
	// сотруднику «Нанесите», «Отправьте». Сервис ставит false клиенту и поставщику, а сотруднику — у заказа, который создал
	// клиент или поставщик (за них не действуют; в самом заказе, FileView, — без этого условия); логисту не отдаёт.
	ClientNoLogin bool `json:"clientNoLogin"`
	// AISkipped — последнюю проверку ИИ сделал не целиком (check_ai.skipped > 0); клиенту сервис ставит false.
	AISkipped bool `json:"aiSkipped" gorm:"column:ai_skipped"`
	// Shipped — строк, у которых все коды в передачах карго; ShippedPart — строк, у которых в передачах часть кодов.
	// Accepted, AcceptedPart — то же для кодов, принятых логистикой (ушедшие импортёру — тоже); Importer, ImporterPart —
	// для кодов у импортёра (в принятых им передачах от карго); Circulated, CirculatedPart — для введённых в оборот;
	// Handed, HandedPart — для кодов у клиента (ждущие его приёмки — ещё нет). Колонок нет, заполняет сервис (MarkingRowsProgress); клиенту, пока
	// маркировки не открыты, — 0 (marking.Service.Files).
	Shipped        int `json:"shipped" gorm:"-"`
	ShippedPart    int `json:"shippedPart" gorm:"-"`
	Accepted       int `json:"accepted" gorm:"-"`
	AcceptedPart   int `json:"acceptedPart" gorm:"-"`
	Importer       int `json:"importer" gorm:"-"`
	ImporterPart   int `json:"importerPart" gorm:"-"`
	Circulated     int `json:"circulated" gorm:"-"`
	CirculatedPart int `json:"circulatedPart" gorm:"-"`
	Handed         int `json:"handed" gorm:"-"`
	HandedPart     int `json:"handedPart" gorm:"-"`
	// ClientWaiting — строк, у которых коды (все или часть) ждут приёмки клиентом заказа; колонки нет, заполняет сервис
	// (MarkingRowsProgress), клиенту, пока маркировки не открыты, — 0.
	ClientWaiting int `json:"clientWaiting" gorm:"-"`
	// Direct — строк, у которых все коды ушли импортёру без логистики (CreateMarkingDirectShipment); колонки нет, заполняет
	// сервис (MarkingRowsProgress), логисту и клиенту, пока маркировки не открыты, — 0.
	Direct int `json:"direct" gorm:"-"`
	// ImporterWaiting, ToCirculate, ToHand — импортёру: строк, у которых хоть один его код ждёт его приёмки, принят и ещё не
	// введён в оборот, введён и ещё не передан клиенту; строка с кодами на разных шагах — в каждом из них. Колонок нет,
	// заполняет сервис (MarkingImporterSteps), остальным — 0.
	ImporterWaiting int `json:"importerWaiting" gorm:"-"`
	ToCirculate     int `json:"toCirculate" gorm:"-"`
	ToHand          int `json:"toHand" gorm:"-"`
	// ImporterActs — заказ создал импортёр и у заказа есть клиент: коды наносит и отправляет сам импортёр (marking.ActingClient),
	// клиента сайт об этом не просит; колонки нет, ставит сервис (marking.Service.Files) всем, кроме логиста (ему — false).
	ImporterActs bool `json:"importerActs" gorm:"-"`
	// CargoWaiting — у логиста (Rows — его строки заказа) строк, которые ждут его приёмки (принятые — Accepted); колонки
	// нет, заполняет сервис (marking.Service.Files), остальным — 0.
	CargoWaiting int `json:"cargoWaiting" gorm:"-"`
	// Applied — строк с отметкой «Коды нанесены»; колонки нет, заполняет сервис (MarkingRowsApplied), клиенту, пока
	// маркировки не открыты, — 0.
	Applied int `json:"applied" gorm:"-"`
	// Waiting — строк с вопросами для зрителя; колонки нет, заполняет сервис (marking.Service.Files).
	Waiting int `json:"waiting" gorm:"-"`
	// Импортер заказа (кто ведёт) и «свободен» — считает сервис (marking.Service.Files) по роли загрузившего и закреплению;
	// клиенту, поставщику и логисту — только импортер.
	ImporterID   *int64 `json:"importerId" gorm:"-"`
	ImporterName string `json:"importerName" gorm:"-"`
	Free         bool   `json:"free" gorm:"-"`
	// HoldsCodes — импортёру: он принял от логистики коды этого заказа (MarkingImporterFiles); остальным — false.
	HoldsCodes    bool   `json:"holdsCodes" gorm:"-"`
	CreatedByRole string `json:"-"`
	AssigneeID    *int64 `json:"-"`
	AssigneeName  string `json:"-"`
	// MarksOpenedAt — маркировки открыты клиенту; nil — сервис прячет от него полученные (marking.Service.Files). MarksOpened —
	// то же для страницы, ставит сервис.
	MarksOpenedAt *time.Time `json:"-"`
	MarksOpened   bool       `json:"marksOpened" gorm:"-"`
}

// markingPeople — роль загрузившего, имена взявшего заказ и клиента, «клиент без входа» (к markingPeopleJoins) для списка и
// файла.
var markingPeople = `COALESCE(u.role, '') AS created_by_role, COALESCE(` + markingImporterName("a") + `, '') AS assignee_name,
	` + markingClientName + `, COALESCE(` + markingNoLogin("cl") + `, false) AS client_no_login`

// markingImporterName — как показывать импортёра (строка users с псевдонимом alias): компания, без неё имя, без имени email —
// аргументы для COALESCE. У других ролей компании нет — имя (или email).
func markingImporterName(alias string) string {
	return `NULLIF(` + alias + `.company, ''), NULLIF(` + alias + `.name, ''), ` + alias + `.email`
}

// markingClientName — имя (или email) клиента заказа cl; не указан — "".
const markingClientName = `COALESCE(NULLIF(cl.name, ''), cl.email, '') AS client_name`

// markingPeopleJoins — к marking_files AS f: загрузивший u, взявший a, клиент cl.
const markingPeopleJoins = `LEFT JOIN users u ON u.id = f.created_by LEFT JOIN users a ON a.id = f.assignee_id
	LEFT JOIN users cl ON cl.id = f.client_id`

// markingAuthorRoles — роли OrderAuthorRole списком SQL.
const markingAuthorRoles = `('` + RoleClient + `', '` + RoleSupplier + `')`

// markingHolder — id владельца кодов заказа (к marking_files AS f): кто наносит коды и отправляет их логистике. Создатель,
// если он клиент или поставщик; у заказа сотрудника — клиент заказа (client_id), но только когда заказ ему уже виден:
// маркировки открыты или коды заказа в его передачах логистике. Иначе NULL: черновик сотрудника клиенту не виден. Условие
// — только здесь: по нему и список, и доступ к заказу, и отметка «Коды нанесены», и отправка.
const markingHolder = `(SELECT CASE WHEN h.role IN ` + markingAuthorRoles + ` THEN h.id
	WHEN f.marks_opened_at IS NOT NULL OR EXISTS (SELECT 1 FROM marking_codes hc JOIN marking_shipments hs ON hs.id = hc.shipment_id
		WHERE hc.file_id = f.id AND hs.client_id = f.client_id)
	THEN (SELECT hk.id FROM users hk WHERE hk.id = f.client_id AND hk.role = '` + RoleClient + `') END
	FROM users h WHERE h.id = f.created_by)`

// markingNoLogin — условие SQL «клиент без входа» на строку users с псевдонимом alias (нет строки — NULL): клиент, который
// сам войти не может, — без настоящего email (…@clients.invalid, миграция 000100) или заблокирован. За него действует
// сотрудник.
func markingNoLogin(alias string) string {
	return `(` + alias + `.role = '` + RoleClient + `' AND (` + alias + `.email LIKE '%@clients.invalid' OR ` + alias + `.disabled_at IS NOT NULL))`
}

// markingImporterHolds — у импортёра (параметры — его id и MarkingShipmentAccepted) есть коды заказа marking_files AS f: в
// принятых им передачах от логистики, в том числе уже переданные клиенту.
const markingImporterHolds = `EXISTS (SELECT 1 FROM marking_codes ic JOIN marking_importer_shipments ih ON ih.id = ic.importer_shipment_id
		WHERE ic.file_id = f.id AND ih.importer_id = ? AND ih.status = ?)`

// MarkingImporterFiles — какие из заказов ids держат коды импортёра importerID (markingImporterHolds); ids пуст — пусто без
// запроса.
func (r *Repository) MarkingImporterFiles(ctx context.Context, importerID int64, ids []int64) ([]int64, error) {
	held := []int64{}
	if len(ids) == 0 {
		return held, nil
	}
	err := r.db.WithContext(ctx).Table("marking_files AS f").Where("f.id IN ? AND "+markingImporterHolds, ids, importerID, MarkingShipmentAccepted).
		Pluck("f.id", &held).Error
	return held, err
}

// MarkingImporterSteps — сколько строк заказа ждут импортёра: Waiting — его приёмки, Circulate — ввода в оборот, Hand — передачи
// клиенту. Строка — в каждом шаге, где есть хоть один её код.
type MarkingImporterSteps struct{ Waiting, Circulate, Hand int }

// MarkingImporterSteps — по id заказа из fileIDs шаги импортёра importerID по кодам в накладных ему; заказов без таких строк в
// карте нет; fileIDs пуст — пустая карта без запроса. Отклонённая накладная импортёру коды отпускает
// (RejectMarkingImporterShipment), а возвращённые клиентом снова ждут передачи (clientCodesBack).
func (r *Repository) MarkingImporterSteps(ctx context.Context, importerID int64, fileIDs []int64) (map[int64]MarkingImporterSteps, error) {
	steps := map[int64]MarkingImporterSteps{}
	if len(fileIDs) == 0 {
		return steps, nil
	}
	var rows []struct {
		FileID int64
		MarkingImporterSteps
	}
	err := r.db.WithContext(ctx).Raw(`SELECT s.file_id, count(*) FILTER (WHERE s.waiting > 0) AS waiting,
			count(*) FILTER (WHERE s.circulate > 0) AS circulate, count(*) FILTER (WHERE s.hand > 0) AS hand
		FROM (SELECT c.file_id, c.source_row, count(*) FILTER (WHERE i.status = ?) AS waiting,
				count(*) FILTER (WHERE i.status = ? AND c.circulation_id IS NULL) AS circulate,
				count(*) FILTER (WHERE i.status = ? AND c.circulation_id IS NOT NULL) AS hand
			FROM marking_codes c JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
			WHERE c.file_id IN ? AND i.importer_id = ? AND c.handover_id IS NULL GROUP BY c.file_id, c.source_row) s
		GROUP BY s.file_id`, MarkingShipmentSent, MarkingShipmentAccepted, MarkingShipmentAccepted, fileIDs, importerID).Scan(&rows).Error
	for _, row := range rows {
		steps[row.FileID] = row.MarkingImporterSteps
	}
	return steps, err
}

func (r *Repository) CreateMarkingFile(ctx context.Context, file *MarkingFile) error {
	// checked_rows — NULL (не jsonb null): проверки ещё не было.
	return r.db.WithContext(ctx).Omit("checked_rows").Create(file).Error
}

// MarkingFiles — файлы сотрудника userID (importer — ещё все отправленные на модерацию, закреплённые за ним и возвращённые
// на доработку (закреплённый, но ни разу не отправленный он не видит), все заказы импортеров и заказы, коды которых он принял от логистики (markingImporterHolds): их он только смотрит; клиенту — и заказы сотрудников, коды которых ведёт он, markingHolder); AllUsers
// (администратор) — файлы всех.
// ponytail: без постраничной выдачи — последние 1000 файлов, страница листает их сама по 25; серверная постраничная
// выдача — когда заказов станет больше 1000.
func (r *Repository) MarkingFiles(ctx context.Context, userID int64, importer bool) ([]MarkingFileSummary, error) {
	query := r.db.WithContext(ctx).Table("marking_files AS f").Joins(markingPeopleJoins)
	switch {
	case userID == AllUsers:
	case importer:
		query = query.Where("f.created_by = ? OR f.sent_count > 0 OR f.assignee_id = ? AND f.returned_at IS NOT NULL OR u.role = ? OR "+markingImporterHolds, userID, userID, RoleImporter, userID, MarkingShipmentAccepted)
	default:
		query = query.Where("f.created_by = ? OR "+markingHolder+" = ?", userID, userID)
	}
	return markingFileSummaries(query)
}

// MarkingFilesByID — строки списка (как MarkingFiles) файлов ids, новые сверху; ids пуст — пусто без запроса.
func (r *Repository) MarkingFilesByID(ctx context.Context, ids []int64) ([]MarkingFileSummary, error) {
	if len(ids) == 0 {
		return []MarkingFileSummary{}, nil
	}
	return markingFileSummaries(r.db.WithContext(ctx).Table("marking_files AS f").Joins(markingPeopleJoins).Where("f.id IN ?", ids))
}

// markingFileSummaries — строки списка файлов по запросу query (marking_files AS f с markingPeopleJoins и условием).
func markingFileSummaries(query *gorm.DB) ([]MarkingFileSummary, error) {
	items := []MarkingFileSummary{}
	err := query.
		Select(`f.id, f.name, f.sheet, f.row_count AS rows, f.ready_count AS ready, f.ask_count AS ask,
			f.checked_at IS NOT NULL AS checked, f.remark_count AS remarks, f.checked_count AS checked_rows,
			f.sent_count AS sent, f.processing_count AS processing, f.received_count AS received,
			f.rejected_count AS rejected, f.edit_asked_count AS edit_asked, f.edit_open_count AS edit_open, f.rows_asked, f.returned_at, f.source_key <> '' AS has_source, f.parsing, f.created_by, f.client_id,
			COALESCE(` + markingImporterName("u") + `, '') AS created_by_name, f.created_at, f.updated_at, f.assignee_id, f.marks_opened_at,
			COALESCE((f.check_ai->>'skipped')::int, 0) > 0 AS ai_skipped, ` + markingPeople).
		Order("f.created_at DESC, f.id DESC").Limit(1000).Scan(&items).Error
	return items, err
}

// MarkingRowsApplied — по id заказа из fileIDs число строк с отметкой «Коды нанесены» (table_rows: "applied": true) или
// без неё, но со всеми кодами у логистики: их отправили, когда отметки ещё не было;
// таблица читается только у заказов с полученными строками (received_count > 0), заказов без отметок в карте нет;
// fileIDs пуст — пустая карта без запроса.
// ponytail: разбирает jsonb таблиц показанных заказов при каждом открытии списка; при больших объёмах — счётчик
// applied_count в marking_files, как received_count.
func (r *Repository) MarkingRowsApplied(ctx context.Context, fileIDs []int64) (map[int64]int, error) {
	counts := map[int64]int{}
	if len(fileIDs) == 0 {
		return counts, nil
	}
	var rows []struct {
		ID      int64
		Applied int
	}
	err := r.db.WithContext(ctx).Raw(`SELECT f.id, count(*) AS applied FROM marking_files f
		CROSS JOIN LATERAL jsonb_array_elements(f.table_rows) AS r
		WHERE f.id IN ? AND f.received_count > 0 AND (r->>'applied' = 'true' OR r->>'stage' = 'received' AND NOT EXISTS (
			SELECT 1 FROM marking_codes c WHERE c.file_id = f.id AND c.source_row = (r->>'sourceRow')::int AND c.shipment_id IS NULL))
		GROUP BY f.id`, fileIDs).Scan(&rows).Error
	for _, row := range rows {
		counts[row.ID] = row.Applied
	}
	return counts, err
}

// MarkingClient — клиент в выборе клиента заказа и получателя передачи: имя (или email). NoLogin — сам войти не может
// (markingNoLogin): передать ему коды нельзя. Bin — его ИИН/БИН из последнего акта импортёра, который спрашивает
// (MarkingHandoverBins); колонки нет, заполняет сервис, остальным — пусто.
type MarkingClient struct {
	ID      int64  `json:"id"`
	Name    string `json:"name"`
	NoLogin bool   `json:"noLogin,omitempty"`
	Bin     string `json:"bin,omitempty" gorm:"-"`
}

// MarkingClients — действующие (не заблокированные) аккаунты с ролью client по имени, как MarkingCargos.
func (r *Repository) MarkingClients(ctx context.Context) ([]MarkingClient, error) {
	clients := []MarkingClient{}
	err := r.db.WithContext(ctx).Table("users").Select("id, COALESCE(NULLIF(name, ''), email) AS name, "+markingNoLogin("users")+" AS no_login").
		Where("role = ? AND disabled_at IS NULL", RoleClient).Order("name, id").Scan(&clients).Error
	return clients, err
}

// MarkingAccess — для проверки доступа к файлу: загрузивший и его роль, отправлен ли заказ на модерацию, возвращён ли на
// доработку (и ещё не отправлен снова), за кем закреплён, владелец кодов (markingHolder; nil — никто), может ли клиент заказа войти сам (markingNoLogin),
// есть ли строки, открытые владельцу для правки (EditOpen), открыты ли маркировки (MarksOpened), просьбы владельца без ответа —
// сколько строк он просит добавить (RowsAsked) и сколько строк изменить (EditAsked).
type MarkingAccess struct {
	Owner         int64
	OwnerRole     string
	Sent          bool
	Returned      bool
	Assignee      *int64
	Holder        *int64
	ClientNoLogin bool
	EditOpen      bool
	MarksOpened   bool
	RowsAsked     int
	EditAsked     int
}

// MarkingFileAccess — доступ к файлу (MarkingAccess); файла нет или загрузивший неизвестен (created_by NULL) —
// ErrNotFound.
func (r *Repository) MarkingFileAccess(ctx context.Context, id int64) (MarkingAccess, error) {
	var rows []struct {
		CreatedBy     *int64
		OwnerRole     string
		SentCount     int
		Returned      bool
		AssigneeID    *int64
		HolderID      *int64
		ClientNoLogin bool
		EditOpen      bool
		MarksOpened   bool
		RowsAsked     int
		EditAsked     int
	}
	err := r.db.WithContext(ctx).Table("marking_files AS f").Joins("LEFT JOIN users u ON u.id = f.created_by LEFT JOIN users cl ON cl.id = f.client_id").
		Select("f.created_by, COALESCE(u.role, '') AS owner_role, f.sent_count, f.returned_at IS NOT NULL AS returned, f.assignee_id, "+markingHolder+" AS holder_id, "+
			"COALESCE("+markingNoLogin("cl")+", false) AS client_no_login, f.edit_open_count > 0 AS edit_open, f.marks_opened_at IS NOT NULL AS marks_opened, "+
			"f.rows_asked, f.edit_asked_count AS edit_asked").Where("f.id = ?", id).Find(&rows).Error
	if err != nil {
		return MarkingAccess{}, err
	}
	if len(rows) == 0 || rows[0].CreatedBy == nil {
		return MarkingAccess{}, ErrNotFound
	}
	return MarkingAccess{Owner: *rows[0].CreatedBy, OwnerRole: rows[0].OwnerRole, Sent: rows[0].SentCount > 0, Returned: rows[0].Returned,
		Assignee: rows[0].AssigneeID, Holder: rows[0].HolderID, ClientNoLogin: rows[0].ClientNoLogin, EditOpen: rows[0].EditOpen,
		MarksOpened: rows[0].MarksOpened, RowsAsked: rows[0].RowsAsked, EditAsked: rows[0].EditAsked}, nil
}

func (r *Repository) MarkingFile(ctx context.Context, id int64) (MarkingFile, error) {
	var file MarkingFile
	err := r.db.WithContext(ctx).Table("marking_files AS f").Joins(markingPeopleJoins).
		Select("f.*, COALESCE("+markingImporterName("u")+", '') AS created_by_name, "+markingPeople+", "+markingHolder+" AS holder_id").Where("f.id = ?", id).Take(&file).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return file, ErrNotFound
	}
	return file, err
}

// MarkingFileParsing — разбирает ли файл ещё ИИ в фоне (parsing); файла нет — false без ошибки.
func (r *Repository) MarkingFileParsing(ctx context.Context, id int64) (bool, error) {
	var parsing []bool
	err := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ?", id).Pluck("parsing", &parsing).Error
	return len(parsing) > 0 && parsing[0], err
}

// FinishMarkingParse — итог фонового разбора ИИ: таблица со счётчиками и итог ИИ (check_ai), parsing снимается — только
// если он ещё стоит (условие в самом UPDATE). Заказ удалён или флаг снял перезапуск — ничего не записано, не ошибка.
func (r *Repository) FinishMarkingParse(ctx context.Context, file *MarkingFile) error {
	return r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ? AND parsing", file.ID).Updates(map[string]any{
		"table_rows": file.TableRows, "row_count": file.RowCount, "ready_count": file.ReadyCount, "ask_count": file.AskCount,
		"check_ai": file.CheckAI, "parsing": false, "updated_at": time.Now(),
	}).Error
}

// AllMarkingFiles — вместо id в StopMarkingParsing: все заказы.
const AllMarkingFiles int64 = 0

// StopMarkingParsing — снять parsing без итога ИИ: нерешённое в таблице уже записано вопросами. id — заказ (фоновый разбор
// не удался) или AllMarkingFiles (прерваны перезапуском сервера).
func (r *Repository) StopMarkingParsing(ctx context.Context, id int64) error {
	query := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("parsing")
	if id != AllMarkingFiles {
		query = query.Where("id = ?", id)
	}
	return query.Updates(map[string]any{"parsing": false, "updated_at": time.Now()}).Error
}

// StopStaleMarkingParsing — как StopMarkingParsing, но только у заказов, созданных раньше before: разбор начинается с
// создания, и сервер, который его вёл, уже не закончит.
func (r *Repository) StopStaleMarkingParsing(ctx context.Context, before time.Time) error {
	return r.db.WithContext(ctx).Model(&MarkingFile{}).Where("parsing AND created_at < ?", before).
		Updates(map[string]any{"parsing": false, "updated_at": time.Now()}).Error
}

// updateMarkingFile — изменить колонки файла; файла нет — ErrNotFound.
func (r *Repository) updateMarkingFile(ctx context.Context, id int64, values map[string]any) error {
	values["updated_at"] = time.Now()
	result := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ?", id).Updates(values)
	if result.Error == nil && result.RowsAffected == 0 {
		return ErrNotFound
	}
	return result.Error
}

// MarkingFileCheckState — состояние проверки файла без таблицы: checked_at, checked_rows, remarks, отметка правила
// rules_applied_at и marks_opened_at (открыты ли маркировки клиенту); нет — ErrNotFound.
func (r *Repository) MarkingFileCheckState(ctx context.Context, id int64) (MarkingFile, error) {
	var file MarkingFile
	err := r.db.WithContext(ctx).Model(&MarkingFile{}).Select("checked_at, checked_rows, remarks, rules_applied_at, marks_opened_at").Where("id = ?", id).Take(&file).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return file, ErrNotFound
	}
	return file, err
}

func (r *Repository) SetMarkingFileSource(ctx context.Context, id int64, key string) error {
	return r.updateMarkingFile(ctx, id, map[string]any{"source_key": key})
}

var (
	// ErrMarkingSheetChanged — лист записи уже не тот, к которому относятся сохраняемые данные: ничего не записано.
	ErrMarkingSheetChanged = errors.New("marking file sheet changed")
	// ErrMarkingTableNotEmpty — пустая таблица поверх непустой: ничего не записано.
	ErrMarkingTableNotEmpty = errors.New("marking file table is not empty")
	// ErrMarkingChanged — заказ изменился после чтения (updated_at другой): ничего не записано.
	ErrMarkingChanged = errors.New("marking file changed")
	// ErrMarkingSent — заказ отправлен на модерацию, а сохраняет клиент: ничего не записано.
	ErrMarkingSent = errors.New("marking file sent for moderation")
	// ErrMarkingReceived — лист меняют, а у строк заказа есть коды (received_count > 0): ничего не записано.
	ErrMarkingReceived = errors.New("marking file has received rows")
	// ErrMarkingApplied — в заказе есть строка с отметкой «Коды нанесены» (markingApplied): заказ не возвращён и не удалён.
	ErrMarkingApplied = errors.New("marking file has applied rows")
)

// markingApplied — условие SQL на marking_files: хоть у одной строки таблицы стоит отметка «Коды нанесены».
const markingApplied = `table_rows @> '[{"applied": true}]'`

// updateMarkingFileOnSheet — изменить колонки файла, только если его лист всё ещё sheet (условие в самом UPDATE) и
// выполнено условие where ("" — без него), а updatedAt не ноль — и только если заказ не менялся с чтения. Не изменено:
// файла нет — ErrNotFound, лист другой — ErrMarkingSheetChanged, updated_at другой — ErrMarkingChanged, иначе — otherwise.
// Причина читается после UPDATE и решает только, какую ошибку вернуть.
func (r *Repository) updateMarkingFileOnSheet(ctx context.Context, id int64, sheet, where string, updatedAt time.Time, values map[string]any, otherwise error) error {
	values["updated_at"] = time.Now()
	query := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ? AND sheet = ?", id, sheet)
	if where != "" {
		query = query.Where(where)
	}
	if !updatedAt.IsZero() {
		query = query.Where("updated_at = ?", updatedAt)
	}
	result := query.Updates(values)
	if result.Error != nil || result.RowsAffected > 0 {
		return result.Error
	}
	var current []MarkingFile
	if err := r.db.WithContext(ctx).Select("sheet", "updated_at").Where("id = ?", id).Find(&current).Error; err != nil {
		return err
	}
	switch {
	case len(current) == 0:
		return ErrNotFound
	case current[0].Sheet != sheet:
		return ErrMarkingSheetChanged
	case !updatedAt.IsZero() && !current[0].UpdatedAt.Equal(updatedAt):
		return ErrMarkingChanged
	}
	return otherwise
}

// markingMarksReady — условие SQL (к marking_files AS f) «маркировки пора открыть клиенту»: ещё закрыты, у каждой строки есть
// маркировка или отказ и хоть одна маркировка. Заказ клиента или поставщика (OrderAuthorRole) — только на модерации; заказ
// сотрудника (или без создателя) — с клиентом, у которого и сейчас роль client (как markingHolder: иначе заказ открылся бы
// никому), и без отправки, но возвращённый на доработку — только после новой отправки. Условие — только здесь (и снимком в миграции 000101).
const markingMarksReady = `f.marks_opened_at IS NULL AND f.received_count > 0 AND f.received_count + f.rejected_count = f.row_count
	AND CASE WHEN EXISTS (SELECT 1 FROM users o WHERE o.id = f.created_by AND o.role IN ` + markingAuthorRoles + `) THEN f.sent_count > 0
		ELSE EXISTS (SELECT 1 FROM users c WHERE c.id = f.client_id AND c.role = '` + RoleClient + `') AND (f.sent_count > 0 OR f.returned_at IS NULL) END`

// withReadyMarks — запись write заказа id и, если после неё маркировки пора открыть клиенту (markingMarksReady), открытие —
// одной транзакцией: закрытого между ними никто не видит, ошибка write ничего не открывает.
func (r *Repository) withReadyMarks(ctx context.Context, id int64, write func(r *Repository) error) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := write(&Repository{db: tx}); err != nil {
			return err
		}
		return openReadyMarks(tx, id)
	})
}

// openReadyMarks — в транзакции tx, после записи счётчиков, отправки или клиента заказа id: открыть маркировки клиенту, если
// пора (markingMarksReady). updated_at не меняется: открытие — не правка заказа.
func openReadyMarks(tx *gorm.DB, id int64) error {
	if err := tx.Exec(`UPDATE marking_files f SET marks_opened_at = ? WHERE f.id = ? AND `+markingMarksReady, time.Now(), id).Error; err != nil {
		return fmt.Errorf("open ready marks: %w", err)
	}
	return nil
}

// SaveMarkingTable — таблица и её счётчики, только если лист записи — file.Sheet; пустая таблица (RowCount 0) —
// только поверх пустой (иначе ErrMarkingTableNotEmpty); unsent (сохраняет клиент) — только если заказ не отправлен на
// модерацию (иначе ErrMarkingSent); file.UpdatedAt не ноль — только если заказ не менялся с чтения (иначе
// ErrMarkingChanged). Условия — в самом UPDATE. withRemarks — ещё и неразобранные замечания с их числом.
// Маркировок не осталось (удалили все строки «Получена») — доступ клиента к маркировкам закрывается; открытый доступ строка
// без решения (новая или открытая для правки) не закрывает. Удалили последнюю строку без решения, а маркировки есть —
// той же транзакцией открывается (withReadyMarks).
func (r *Repository) SaveMarkingTable(ctx context.Context, file *MarkingFile, withRemarks, unsent bool) error {
	return r.withReadyMarks(ctx, file.ID, func(r *Repository) error { return r.saveMarkingTable(ctx, file, withRemarks, unsent) })
}

// setCheckedRows — в записи values заказа file отпечатки последней проверки и число проверенных строк; отпечатков в file нет
// (проверки не было или заказ собран без них) — сохранённые не трогаются. Только для записей с условием на updated_at.
func setCheckedRows(values map[string]any, file *MarkingFile) {
	if len(file.CheckedRows) > 0 && string(file.CheckedRows) != "null" {
		values["checked_rows"], values["checked_count"] = file.CheckedRows, file.CheckedCount
	}
}

// saveMarkingTable — запись SaveMarkingTable в r.db (внутри транзакции).
func (r *Repository) saveMarkingTable(ctx context.Context, file *MarkingFile, withRemarks, unsent bool) error {
	values := map[string]any{"table_rows": file.TableRows, "row_count": file.RowCount, "ready_count": file.ReadyCount, "ask_count": file.AskCount,
		"checked_count": file.CheckedCount, "processing_count": file.ProcessingCount, "received_count": file.ReceivedCount,
		"rejected_count": file.RejectedCount, "edit_asked_count": file.EditAskedCount, "edit_open_count": file.EditOpenCount}
	if file.ReceivedCount == 0 {
		values["marks_opened_at"] = nil
	}
	if withRemarks {
		values["remarks"], values["remark_count"] = file.Remarks, file.RemarkCount
	}
	setCheckedRows(values, file)
	var where []string
	otherwise := ErrMarkingSheetChanged
	if unsent {
		where, otherwise = append(where, "sent_count = 0"), ErrMarkingSent
	}
	// Пустая таблица — причиной первой: отправленный заказ всегда непустой (Submit требует строк), так что незаписанная
	// пустая таблица — всегда «поверх непустой».
	if file.RowCount == 0 {
		where, otherwise = append([]string{"row_count = 0"}, where...), ErrMarkingTableNotEmpty
	}
	return r.updateMarkingFileOnSheet(ctx, file.ID, file.Sheet, strings.Join(where, " AND "), file.UpdatedAt, values, otherwise)
}

// ReplaceMarkingSheet — таблица, разобранная заново по другому листу: проверка, счётчики этапов и правок, просьба о новых строках, отметка правила и
// доступ клиента к маркировкам сбрасываются; закреплённый заказ снимается с модерации как возвращённый на доработку
// (returned_at — сейчас): иначе импортёр, который его ведёт, потерял бы его из виду (MarkingFiles), а незакреплённому
// отметка не нужна — заказ сотрудника с ней не открыл бы маркировки без новой отправки (markingMarksReady). Только пока
// ни у одной строки нет кодов (received_count = 0, условие в самом UPDATE: разбор листа долгий, коды могли выдать за это
// время) — иначе ErrMarkingReceived, ничего не записано.
func (r *Repository) ReplaceMarkingSheet(ctx context.Context, file *MarkingFile) error {
	return markingCodesShipped(r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error { return (&Repository{db: tx}).replaceMarkingSheet(ctx, file) }))
}

// replaceMarkingSheet — записи ReplaceMarkingSheet в r.db (внутри транзакции); не записано: файла нет — ErrNotFound,
// иначе — ErrMarkingReceived. Кодов у заказа без строк «Получена» нет, удаление — на случай расхождения счётчика с
// кодами: коды прежнего листа не должны достаться строкам нового.
func (r *Repository) replaceMarkingSheet(ctx context.Context, file *MarkingFile) error {
	now := time.Now()
	result := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ? AND received_count = 0", file.ID).Updates(map[string]any{
		"sheets": file.Sheets, "sheet": file.Sheet, "table_rows": file.TableRows,
		"row_count": file.RowCount, "ready_count": file.ReadyCount, "ask_count": file.AskCount,
		"remarks": JSON("[]"), "remark_count": 0, "check_count": 0, "check_ai": JSON("{}"),
		"checked_at": nil, "checked_count": 0, "checked_rows": nil,
		"sent_count": 0, "processing_count": 0, "received_count": 0, "rejected_count": 0, "rules_applied_at": nil,
		"edit_asked_count": 0, "edit_open_count": 0, "rows_asked": 0, "rows_note": "",
		"marks_opened_at": nil,
		"returned_at":     gorm.Expr("CASE WHEN sent_count > 0 AND assignee_id IS NOT NULL THEN ? ELSE returned_at END", now),
		"updated_at":      now,
	})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		var found []int64
		if err := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ?", file.ID).Pluck("id", &found).Error; err != nil {
			return err
		}
		if len(found) == 0 {
			return ErrNotFound
		}
		return ErrMarkingReceived
	}
	if err := r.db.WithContext(ctx).Where("file_id = ?", file.ID).Delete(&MarkingCode{}).Error; err != nil {
		return fmt.Errorf("delete marking codes of previous sheet: %w", err)
	}
	return nil
}

// MarkingCode — код маркировки строки заказа (миграция 000086).
type MarkingCode struct {
	ID        int64 `gorm:"primaryKey"`
	FileID    int64
	SourceRow int
	Code      string
}

func (MarkingCode) TableName() string { return "marking_codes" }

// SaveMarkingStages — статусы и правки строк одной транзакцией: таблица и счётчики ready, ask (вопросы строк на правке не в
// счёт), processing, received, rejected, edit_asked, edit_open и отпечатки проверки (file, setCheckedRows), только
// если заказ не менялся с чтения (updated_at — прочитанное значение, условие в самом UPDATE; иначе ErrMarkingChanged,
// ничего не записано); затем коды строк removed удаляются, codes вставляются. Маркировок не осталось (received 0) — доступ
// клиента к ним закрывается; открытый доступ строка без решения не закрывает. Решение есть у каждой строки — той же
// транзакцией открывается (openReadyMarks). file.SentAt не nil — пишется и он (повторная отправка строк); nil, а статус есть хоть
// у одной строки — заказ ушёл в работу сейчас. written — списания кодов строк removed (складу администратора); кодов у строки
// не было — списания нет. Код строки removed в передаче карго — ErrMarkingCodesShipped, ничего не записано.
// ponytail: нарушение уникальности кода — обычная ошибка (повтор 13 случайных знаков из 80 практически невозможен);
// повторять выдачу с новыми кодами, если такое случится.
func (r *Repository) SaveMarkingStages(ctx context.Context, file *MarkingFile, updatedAt time.Time, removed []int, codes []MarkingCode, written ...MarkingWriteoff) error {
	values := map[string]any{
		"table_rows": file.TableRows, "ready_count": file.ReadyCount, "ask_count": file.AskCount,
		"processing_count": file.ProcessingCount, "received_count": file.ReceivedCount,
		"rejected_count": file.RejectedCount, "edit_asked_count": file.EditAskedCount, "edit_open_count": file.EditOpenCount,
		"updated_at": time.Now(),
	}
	if file.ReceivedCount == 0 {
		values["marks_opened_at"] = nil
	}
	switch {
	case file.SentAt != nil:
		values["sent_at"] = file.SentAt
	case file.ProcessingCount+file.ReceivedCount+file.RejectedCount > 0: // фото к строке черновика — ещё не работа
		values["sent_at"] = gorm.Expr("COALESCE(sent_at, ?)", values["updated_at"])
	}
	setCheckedRows(values, file)
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&MarkingFile{}).Where("id = ? AND updated_at = ?", file.ID, updatedAt).Updates(values)
		if result.Error != nil {
			return fmt.Errorf("save marking stages: %w", result.Error)
		}
		if result.RowsAffected == 0 {
			return ErrMarkingChanged
		}
		if len(removed) > 0 {
			if err := tx.Where("file_id = ? AND source_row IN ?", file.ID, removed).Delete(&MarkingCode{}).Error; err != nil {
				return fmt.Errorf("delete marking codes: %w", err)
			}
		}
		// Удалённые коды уже в архиве (триггер marking_codes_archive).
		writeoffs, err := insertMarkingWriteoffs(tx, written)
		if err != nil {
			return err
		}
		if err := bindMarkingWrittenCodes(tx, writeoffs); err != nil {
			return err
		}
		if len(codes) > 0 {
			if err := tx.CreateInBatches(&codes, 1000).Error; err != nil {
				return fmt.Errorf("insert marking codes: %w", err)
			}
		}
		return openReadyMarks(tx, file.ID)
	})
	return markingCodesShipped(err)
}

// SaveMarkingRowsRequest — просьба владельца добавить строки (rows_asked, rows_note), а withTable (строки добавлены) — той же
// записью и таблица с её счётчиками и отпечатками проверки (setCheckedRows), только если заказ не менялся с чтения (file.UpdatedAt, условие в самом UPDATE; иначе
// ErrMarkingChanged, ничего не записано). Доступ клиента к маркировкам не меняется: у новых строк решения ещё нет.
func (r *Repository) SaveMarkingRowsRequest(ctx context.Context, file *MarkingFile, withTable bool) error {
	values := map[string]any{"rows_asked": file.RowsAsked, "rows_note": file.RowsNote, "updated_at": time.Now()}
	if file.RowsAsked > 0 { // новая просьба (marking.AskRows): с этого времени её ждёт «Склад» администратора
		values["rows_asked_at"] = values["updated_at"]
	}
	if withTable {
		values["table_rows"], values["row_count"], values["ready_count"], values["ask_count"] = file.TableRows, file.RowCount, file.ReadyCount, file.AskCount
		values["checked_count"], values["edit_asked_count"], values["edit_open_count"] = file.CheckedCount, file.EditAskedCount, file.EditOpenCount
		setCheckedRows(values, file)
	}
	result := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ? AND updated_at = ?", file.ID, file.UpdatedAt).Updates(values)
	if result.Error != nil {
		return fmt.Errorf("save marking rows request: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return ErrMarkingChanged
	}
	return nil
}

// NextMarkingBoxNumbers — n новых номеров коробки (marking_box_no_seq) по возрастанию; номер не повторяется никогда,
// невостребованный (откат, гонка) пропадает.
func (r *Repository) NextMarkingBoxNumbers(ctx context.Context, n int) ([]int64, error) {
	numbers := []int64{}
	err := r.db.WithContext(ctx).Raw("SELECT nextval('marking_box_no_seq') AS n FROM generate_series(1, ?) ORDER BY n", n).Scan(&numbers).Error
	if err != nil {
		return nil, fmt.Errorf("next marking box numbers: %w", err)
	}
	return numbers, nil
}

// MarkingCodes — коды строки sourceRow файла по порядку выдачи; нет — пустой список.
func (r *Repository) MarkingCodes(ctx context.Context, fileID int64, sourceRow int) ([]string, error) {
	codes := []string{}
	err := r.db.WithContext(ctx).Model(&MarkingCode{}).Where("file_id = ? AND source_row = ?", fileID, sourceRow).Order("id").Pluck("code", &codes).Error
	return codes, err
}

// MarkingRowsCodes — коды строк rows файла одним запросом: по номеру строки — коды по порядку выдачи; строк без кодов
// в ответе нет, rows пуст — пусто. holderID > 0 — только коды, с которыми сейчас работает логист или импортёр holderID
// (markingHeldCodes), 0 — все.
func (r *Repository) MarkingRowsCodes(ctx context.Context, fileID int64, rows []int, holderID int64) (map[int][]string, error) {
	codes := map[int][]string{}
	if len(rows) == 0 {
		return codes, nil
	}
	var found []MarkingCode
	query := r.db.WithContext(ctx).Select("source_row", "code").Where("file_id = ? AND source_row IN ?", fileID, rows)
	if holderID > 0 {
		query = query.Where(markingHeldCodes, holderID, holderID, MarkingShipmentAccepted)
	}
	err := query.Order("id").Find(&found).Error
	for _, code := range found {
		codes[code.SourceRow] = append(codes[code.SourceRow], code.Code)
	}
	return codes, err
}

// DeleteMarkingCodes — удалить коды строк rows файла; rows пуст — ничего. Код в передаче карго —
// ErrMarkingCodesShipped, ничего не удалено. Сначала блокируется строка заказа (FOR NO KEY UPDATE), как в
// CreateMarkingShipment: иначе удаление и передача брали бы коды одной строки в разном порядке и могли ждать друг
// друга по кругу.
func (r *Repository) DeleteMarkingCodes(ctx context.Context, fileID int64, rows []int) error {
	if len(rows) == 0 {
		return nil
	}
	return markingCodesShipped(r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error { return (&Repository{db: tx}).deleteMarkingCodes(ctx, fileID, rows) }))
}

// deleteMarkingCodes — записи DeleteMarkingCodes в r.db (внутри транзакции): блокировка заказа, затем удаление кодов.
func (r *Repository) deleteMarkingCodes(ctx context.Context, fileID int64, rows []int) error {
	var locked []int64
	if err := r.db.WithContext(ctx).Model(&MarkingFile{}).Clauses(clause.Locking{Strength: "NO KEY UPDATE"}).Where("id = ?", fileID).
		Pluck("id", &locked).Error; err != nil {
		return fmt.Errorf("lock marking file: %w", err)
	}
	return r.db.WithContext(ctx).Where("file_id = ? AND source_row IN ?", fileID, rows).Delete(&MarkingCode{}).Error
}

// MarkMarkingRulesApplied — отметка «Заполнить по правилу» (rules_applied_at — сейчас), только если лист записи — sheet
// (иначе ErrMarkingSheetChanged: смена листа отметку снимает, а наименования нового листа ещё пустые).
func (r *Repository) MarkMarkingRulesApplied(ctx context.Context, id int64, sheet string) error {
	return r.updateMarkingFileOnSheet(ctx, id, sheet, "", time.Time{}, map[string]any{"rules_applied_at": time.Now()}, ErrMarkingSheetChanged)
}

// SaveMarkingCheck — итог проверки: замечания, их число, сколько сочетаний проверено, итог ИИ, отпечатки строк и
// сколько строк проверено; время — сейчас.
// Только если лист записи — file.Sheet (проверяли его строки), иначе ErrMarkingSheetChanged.
func (r *Repository) SaveMarkingCheck(ctx context.Context, file *MarkingFile) error {
	return r.updateMarkingFileOnSheet(ctx, file.ID, file.Sheet, "", time.Time{}, map[string]any{
		"remarks": file.Remarks, "remark_count": file.RemarkCount, "check_count": file.CheckCount, "check_ai": file.CheckAI,
		"checked_rows": file.CheckedRows, "checked_count": file.CheckedCount, "checked_at": time.Now(),
	}, ErrMarkingSheetChanged)
}

// MarkingSourceKeys — ключи исходников и фото добавленных строк (table_rows: "photo") в хранилище, на которые ссылается хотя
// бы один файл (для сборки мусора).
func (r *Repository) MarkingSourceKeys(ctx context.Context) (map[string]bool, error) {
	var refs []string
	if err := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("source_key <> ''").Pluck("source_key", &refs).Error; err != nil {
		return nil, err
	}
	var photos []string
	if err := r.db.WithContext(ctx).Raw(`SELECT p #>> '{}' FROM marking_files f
		CROSS JOIN LATERAL jsonb_path_query(f.table_rows, '$[*].photo') AS p`).Scan(&photos).Error; err != nil {
		return nil, fmt.Errorf("marking row photo keys: %w", err)
	}
	keys := make(map[string]bool, len(refs)+len(photos))
	for _, key := range append(refs, photos...) {
		keys[key] = true
	}
	return keys, nil
}

// MarkMarkingSent — заказ отправлен на модерацию (sent_count = row_count, sent_at — сейчас, пометки о возврате нет, просьба о новых строках и
// ответ на неё сняты: до отправки владелец добавлял строки сам), только если он не
// менялся с чтения: updated_at — прочитанное из БД значение (условие в самом UPDATE; каждая запись таблицы, замечаний
// и проверки ставит updated_at). rows не nil — та же запись ставит таблицу rows, rejected_count — по ней, edit_open_count = 0
// (отправка снимает открытие для правки) и закрывает маркировки клиенту (marks_opened_at). У всех строк есть
// маркировка или отказ (повторная отправка после возврата) — той же транзакцией открываются (withReadyMarks). Не записано — ErrMarkingChanged (в том числе если файла уже нет).
// Закрепление за импортёром, который уже не действующий (отключён или сменил роль), та же запись снимает: заказ уходит
// в «Свободные», а не остаётся за тем, кто его не откроет.
func (r *Repository) MarkMarkingSent(ctx context.Context, id int64, updatedAt time.Time, rows JSON) error {
	return r.withReadyMarks(ctx, id, func(r *Repository) error { return r.markMarkingSent(ctx, id, updatedAt, rows) })
}

// markMarkingSent — запись MarkMarkingSent в r.db (внутри транзакции).
func (r *Repository) markMarkingSent(ctx context.Context, id int64, updatedAt time.Time, rows JSON) error {
	now := time.Now()
	values := map[string]any{"sent_count": gorm.Expr("row_count"), "sent_at": now, "returned_at": nil, "rows_asked": 0, "rows_note": "", "updated_at": now,
		// Подзапрос без строки даёт NULL: закрепление остаётся только за действующим импортёром.
		"assignee_id": gorm.Expr("(SELECT u.id FROM users u WHERE u.id = marking_files.assignee_id AND u.role = ? AND u.disabled_at IS NULL)", RoleImporter)}
	if rows != nil {
		values["table_rows"], values["edit_open_count"], values["marks_opened_at"] = rows, 0, nil
		values["rejected_count"] = gorm.Expr("(SELECT count(*) FROM jsonb_array_elements(CAST(? AS jsonb)) AS r WHERE r->>'stage' = 'rejected')", string(rows))
	}
	result := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ? AND updated_at = ?", id, updatedAt).Updates(values)
	if result.Error == nil && result.RowsAffected == 0 {
		return ErrMarkingChanged
	}
	return result.Error
}

// closeMarkingRequests — к записи values «заказ ушёл с модерации» (возврат на доработку, отзыв владельцем): просьбы владельца
// без ответа, которые он теперь исполняет сам, закрываются той же записью — ответить на них в неотправленном заказе нельзя
// (просьбу о строках на его странице и не видно), а повторная отправка просьбу о строках молча стирала. Просьба добавить строки и ответ на неё снимаются; просьба
// изменить строку без кодов (отклонённую) снимается. Просьба изменить строку с кодами остаётся: такую строку владелец не
// меняет и в неотправленном заказе, а попросить снова смог бы только после отправки и решения по всем строкам — импортёр
// увидит её сразу после повторной отправки. Значение edit — marking.EditAsked.
func closeMarkingRequests(values map[string]any) map[string]any {
	const (
		rows = `jsonb_array_elements(CASE WHEN jsonb_typeof(table_rows) = 'array' THEN table_rows ELSE '[]' END) WITH ORDINALITY AS t(row, n)`
		kept = `t.row->>'edit' = 'asked' AND COALESCE((t.row->>'marks')::int, 0) > 0` // просьба о строке с кодами
	)
	values["rows_asked"], values["rows_note"] = 0, ""
	values["edit_asked_count"] = gorm.Expr(`(SELECT count(*) FROM ` + rows + ` WHERE ` + kept + `)`)
	// Все выражения одной записи видят прежнюю таблицу; без строк jsonb_agg даёт NULL — тогда таблица как была.
	values["table_rows"] = gorm.Expr(`CASE WHEN edit_asked_count > 0 THEN COALESCE((SELECT jsonb_agg(CASE
			WHEN t.row->>'edit' = 'asked' AND NOT (` + kept + `) THEN t.row - 'edit' - 'editNote' - 'editAt' ELSE t.row END ORDER BY t.n)
		FROM ` + rows + `), table_rows) ELSE table_rows END`)
	return values
}

// MarkMarkingReturned — заказ возвращён с модерации на доработку (sent_count = 0, returned_at — сейчас, маркировки
// клиенту закрыты, просьбы владельца без ответа, кроме просьб о строках с кодами, закрыты — closeMarkingRequests), только если он ещё на модерации, ни один его код не в передаче логистике и ни у одной строки нет отметки
// «Коды нанесены» (иначе ErrMarkingApplied: клиент перестал бы видеть коды, которые уже наклеил). Ничего не изменено: не на
// модерации — ErrMarkingNotSent (существование файла вызывающий уже проверил, так что заказ сняли с модерации или удалили
// между чтением и записью), код в передаче — ErrMarkingCodesShipped. Одной транзакцией, сначала — строка заказа (FOR NO KEY
// UPDATE), как в CreateMarkingShipment: идущая передача сначала заканчивается, и коды читает отдельный запрос уже после
// неё. Условие NOT EXISTS в самом UPDATE после ожидания блокировки видело бы коды прежнего снимка.
func (r *Repository) MarkMarkingReturned(ctx context.Context, id int64) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var files []struct {
			SentCount int
			Applied   bool
		}
		if err := tx.Model(&MarkingFile{}).Clauses(clause.Locking{Strength: "NO KEY UPDATE"}).Where("id = ?", id).
			Select("sent_count, " + markingApplied + " AS applied").Scan(&files).Error; err != nil {
			return fmt.Errorf("lock marking file: %w", err)
		}
		if len(files) == 0 || files[0].SentCount == 0 {
			return ErrMarkingNotSent
		}
		var shipped []int64
		if err := tx.Model(&MarkingCode{}).Where("file_id = ? AND shipment_id IS NOT NULL", id).Limit(1).Pluck("id", &shipped).Error; err != nil {
			return fmt.Errorf("find shipped marking codes: %w", err)
		}
		if len(shipped) > 0 {
			return ErrMarkingCodesShipped
		}
		if files[0].Applied {
			return ErrMarkingApplied
		}
		now := time.Now()
		if err := tx.Model(&MarkingFile{}).Where("id = ?", id).
			Updates(closeMarkingRequests(map[string]any{"sent_count": 0, "returned_at": now, "marks_opened_at": nil, "updated_at": now})).Error; err != nil {
			return fmt.Errorf("return marking file: %w", err)
		}
		return nil
	})
}

var (
	// ErrMarkingNotFree — «взять»: заказ уже взят, не на модерации или его загрузил импортер; «отозвать»: уже взят или
	// не на модерации.
	ErrMarkingNotFree = errors.New("marking file is not free")
	// ErrMarkingNotSent — заказ не на модерации: не возвращён.
	ErrMarkingNotSent = errors.New("marking file is not sent for moderation")
	// ErrMarkingNotAssignee — заказ закреплён не за этим импортером: закрепление не снято.
	ErrMarkingNotAssignee = errors.New("marking file is not assigned to the user")
	// ErrMarkingOwnerImporter — заказ загрузил импортер (свой заказ он ведёт сам): не закреплён. У передачи
	// (TransferMarkingFile) — автор заказа не импортёр, неизвестен или это сам получатель: не передан.
	ErrMarkingOwnerImporter = errors.New("marking file owner is an importer")
	// ErrMarkingAssigned — заказ закреплён за импортёром, ведёт его он: не передан (TransferMarkingFile).
	ErrMarkingAssigned = errors.New("marking file is assigned")
	// ErrMarkingClientFixed — клиента заказа уже не сменить (SetMarkingClient).
	ErrMarkingClientFixed = errors.New("marking file client cannot be changed")
)

// setMarkingAssignee — assignee_id файла (nil — никто), только если выполнено условие where (в самом UPDATE; "" — без
// него). updated_at не меняется: закрепление — не правка заказа, а отправка (MarkMarkingSent) по updated_at ловит только
// правки таблицы во время отправки. Не изменено: файла нет — ErrNotFound, иначе — otherwise.
func (r *Repository) setMarkingAssignee(ctx context.Context, id int64, assignee any, where string, args []any, otherwise error) error {
	query := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ?", id)
	if where != "" {
		query = query.Where(where, args...)
	}
	// UpdateColumn — без автоматического updated_at GORM.
	result := query.UpdateColumn("assignee_id", assignee)
	if result.Error != nil || result.RowsAffected > 0 {
		return result.Error
	}
	var found []int64
	if err := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ?", id).Pluck("id", &found).Error; err != nil {
		return err
	}
	if len(found) == 0 {
		return ErrNotFound
	}
	return otherwise
}

// TakeMarkingFile — импортер userID берёт свободный заказ: отправлен на модерацию, никем не взят, загрузивший известен
// и не импортер. Из двух одновременных берёт один (условие в UPDATE); не свободен — ErrMarkingNotFree.
func (r *Repository) TakeMarkingFile(ctx context.Context, id, userID int64) error {
	return r.setMarkingAssignee(ctx, id, userID,
		"sent_count > 0 AND assignee_id IS NULL AND EXISTS (SELECT 1 FROM users u WHERE u.id = marking_files.created_by AND u.role <> ?)",
		[]any{RoleImporter}, ErrMarkingNotFree)
}

// WithdrawMarkingFile — владелец userID отзывает свой заказ с модерации на правку (sent_count = 0, маркировки
// клиенту закрыты, его просьбы без ответа сняты — closeMarkingRequests; returned_at не трогается — это не возврат на доработку), только пока его никто не взял: из одновременных «взять» и «отозвать»
// побеждает один (условие в UPDATE); у строк есть коды (received_count > 0) — тоже не отзывается. Не изменено: файла нет или владелец другой — ErrNotFound, иначе — ErrMarkingNotFree.
func (r *Repository) WithdrawMarkingFile(ctx context.Context, id, userID int64) error {
	result := r.db.WithContext(ctx).Model(&MarkingFile{}).
		Where("id = ? AND created_by = ? AND sent_count > 0 AND assignee_id IS NULL AND received_count = 0", id, userID).
		Updates(closeMarkingRequests(map[string]any{"sent_count": 0, "marks_opened_at": nil, "updated_at": time.Now()}))
	if result.Error != nil || result.RowsAffected > 0 {
		return result.Error
	}
	var found []int64
	if err := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ? AND created_by = ?", id, userID).Pluck("id", &found).Error; err != nil {
		return err
	}
	if len(found) == 0 {
		return ErrNotFound
	}
	return ErrMarkingNotFree
}

// ReleaseMarkingFile — снять закрепление: импортеру userID — только своё (иначе ErrMarkingNotAssignee) и только у заказа,
// который он уже видит, — отправленного или возвращённого на доработку (иначе ErrNotFound); AllUsers (администратор) — любое
// в любом состоянии заказа, без закрепления — тоже без ошибки.
func (r *Repository) ReleaseMarkingFile(ctx context.Context, id, userID int64) error {
	if userID == AllUsers {
		return r.setMarkingAssignee(ctx, id, nil, "", nil, nil)
	}
	err := r.setMarkingAssignee(ctx, id, nil, "assignee_id = ? AND (sent_count > 0 OR returned_at IS NOT NULL)", []any{userID}, ErrMarkingNotAssignee)
	if !errors.Is(err, ErrMarkingNotAssignee) {
		return err
	}
	var hidden []int64
	if err := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ? AND assignee_id = ?", id, userID).Pluck("id", &hidden).Error; err != nil {
		return err
	}
	if len(hidden) > 0 {
		return ErrNotFound
	}
	return ErrMarkingNotAssignee
}

// AssignMarkingFile — закрепить заказ за импортером userID (роль проверяет сервис) в любом состоянии заказа; заказ
// импортера или без владельца (импортер такой не откроет — 404) — ErrMarkingOwnerImporter: заказ импортёра не закрепляют,
// а передают (TransferMarkingFile).
func (r *Repository) AssignMarkingFile(ctx context.Context, id, userID int64) error {
	return r.setMarkingAssignee(ctx, id, userID, "created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = marking_files.created_by AND u.role = ?)",
		[]any{RoleImporter}, ErrMarkingOwnerImporter)
}

// TransferMarkingFile — передать импортёру userID заказ, который создал другой импортёр (действующий или отключённый):
// заказ становится собственным заказом нового импортёра (created_by). Так же заказы переходят наследнику при удалении
// сотрудника (DeleteUser); возврат прежнему автору — такая же передача. updated_at не меняется, как у закрепления: это
// не правка таблицы. Заказа нет — ErrNotFound; автор не импортёр, неизвестен или это сам userID — ErrMarkingOwnerImporter;
// заказ закреплён (ведёт его закреплённый импортёр: сначала закрепление снимают, и тот об этом узнаёт) —
// ErrMarkingAssigned; userID уже не действующий импортёр — ErrMarkingImporterGone. Во всех случаях ничего не записано.
// Коды, которые прежний автор уже принял от логистики, остаются на его складе.
func (r *Repository) TransferMarkingFile(ctx context.Context, id, userID int64) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Заказ, затем users — порядок блокировок DeleteUser и createMarkingShipment. Вторая передача и удаление автора
		// (его заказы уходят наследнику) ждут этой и видят уже нового автора.
		var files []struct{ CreatedBy, AssigneeID *int64 }
		if err := tx.Raw(`SELECT created_by, assignee_id FROM marking_files WHERE id = ? FOR NO KEY UPDATE`, id).Scan(&files).Error; err != nil {
			return fmt.Errorf("lock marking file: %w", err)
		}
		if len(files) == 0 {
			return ErrNotFound
		}
		var owner []int64
		if err := tx.Raw(`SELECT id FROM users WHERE id = ? AND role = ?`, files[0].CreatedBy, RoleImporter).Scan(&owner).Error; err != nil {
			return fmt.Errorf("read marking file owner: %w", err)
		}
		if len(owner) == 0 || owner[0] == userID {
			return ErrMarkingOwnerImporter
		}
		if files[0].AssigneeID != nil {
			return ErrMarkingAssigned
		}
		// Получатель — ещё действующий импортёр, KEY SHARE до конца транзакции: смена роли или отключение (UpdateUser,
		// FOR UPDATE на сотрудника) либо закончились раньше — его здесь нет, либо ждут передачи. Автора пускают в заказ
		// с любой ролью, поэтому проверки сервиса до записи мало: автором стал бы уже не импортёр.
		var heir []int64
		if err := tx.Raw(`SELECT id FROM users WHERE id = ? AND role = ? AND disabled_at IS NULL FOR KEY SHARE`, userID, RoleImporter).
			Scan(&heir).Error; err != nil {
			return fmt.Errorf("lock marking importer: %w", err)
		}
		if len(heir) == 0 {
			return ErrMarkingImporterGone
		}
		// UpdateColumn — без автоматического updated_at GORM.
		return tx.Model(&MarkingFile{}).Where("id = ?", id).UpdateColumn("created_by", userID).Error
	})
}

// SetMarkingClient — клиент заказа clientID (что это действующий клиент, проверяет сервис). Не указанного (или удалённого)
// клиента ставит всегда; другого вместо указанного — только пока заказ с ним не связан: создал не он сам, маркировки не
// открыты и ни один код не отправлен (markingHolder и накладные — по client_id). Условие — в самом UPDATE; updated_at
// меняется: одновременная запись статусов прочитала прежнего клиента и получит ErrMarkingChanged. Решение есть уже у каждой
// строки — маркировки новому клиенту той же транзакцией открываются (withReadyMarks), и сменить его больше нельзя. Не
// изменено: файла нет — ErrNotFound, иначе — ErrMarkingClientFixed.
func (r *Repository) SetMarkingClient(ctx context.Context, id, clientID int64) error {
	return r.withReadyMarks(ctx, id, func(r *Repository) error { return r.setMarkingClient(ctx, id, clientID) })
}

// setMarkingClient — запись SetMarkingClient в r.db (внутри транзакции).
func (r *Repository) setMarkingClient(ctx context.Context, id, clientID int64) error {
	result := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ?", id).
		Where(`client_id IS NULL OR client_id IS DISTINCT FROM created_by AND marks_opened_at IS NULL
			AND NOT EXISTS (SELECT 1 FROM marking_codes c WHERE c.file_id = marking_files.id AND c.shipment_id IS NOT NULL)`).
		Updates(map[string]any{"client_id": clientID, "updated_at": time.Now()})
	if result.Error != nil || result.RowsAffected > 0 {
		return result.Error
	}
	var found []int64
	if err := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ?", id).Pluck("id", &found).Error; err != nil {
		return err
	}
	if len(found) == 0 {
		return ErrNotFound
	}
	return ErrMarkingClientFixed
}

// ErrMarkingOwnerChanged — пока шёл запрос автора заказа, у заказа сменился автор: его передали другому импортёру
// (TransferMarkingFile).
var ErrMarkingOwnerChanged = errors.New("marking file owner changed")

// DeleteMarkingFile — удалить файл (коды — каскадом); нет — ErrNotFound, есть коды в передаче карго —
// ErrMarkingCodesShipped, автор удаляет заказ со строкой с отметкой «Коды нанесены» — ErrMarkingApplied, ничего не удалено.
// by — автор, который удаляет (0 — администратор): доступ проверен до этого запроса, а заказ за это время могли передать
// другому импортёру — тогда ErrMarkingOwnerChanged, заказ цел. Администратору отметка не мешает: владельца кодов могли
// отключить, и снять её стало некому — заказ иначе не убрать. actor — кто удаляет (0 — неизвестен), только для записи: той же
// транзакцией остаются снимок заказа (marking_deleted_files) и списание его кодов (marking_writeoffs) — за счёт клиента, если
// свой заказ удаляет клиент или поставщик, иначе за счёт компании.
func (r *Repository) DeleteMarkingFile(ctx context.Context, id, by, actor int64) error {
	return markingCodesShipped(r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Сначала — сама строка заказа: снимок и списание читают её уже после одновременной передачи, выдачи кодов или правки.
		var author string // роль автора
		if err := tx.Raw(`SELECT COALESCE(u.role, '') FROM marking_files f LEFT JOIN users u ON u.id = f.created_by WHERE f.id = ? FOR UPDATE OF f`, id).
			Scan(&author).Error; err != nil {
			return fmt.Errorf("lock marking file: %w", err)
		}
		// Списание — до удаления, пока есть заказ, а его коды — после: в архив их кладёт триггер.
		writeoffs, err := insertMarkingWriteoffs(tx, []MarkingWriteoff{{FileID: id, Reason: MarkingWriteoffDeleted, ByID: actor,
			Ours: by == 0 || !OrderAuthorRole(author)}})
		if err != nil {
			return err
		}
		if len(writeoffs) == 0 {
			return ErrNotFound
		}
		if err := insertMarkingDeletedFile(tx, id, actor, writeoffs[0]); err != nil {
			return err
		}
		if err := (&Repository{db: tx}).deleteMarkingFile(ctx, id, by); err != nil {
			return err
		}
		return bindMarkingWrittenCodes(tx, writeoffs)
	}))
}

// deleteMarkingFile — само удаление DeleteMarkingFile в r.db (внутри транзакции): не удалён — почему.
func (r *Repository) deleteMarkingFile(ctx context.Context, id, by int64) error {
	// Отметка — условием на саму строку заказа (с записью отметки не разминётся); коды в передаче — триггером.
	result := r.db.WithContext(ctx).Exec(`DELETE FROM marking_files WHERE id = ? AND (? = 0 OR created_by = ? AND NOT `+markingApplied+`)`, id, by, by)
	if result.Error == nil && result.RowsAffected == 0 {
		// Почему не удалён. Отправленные коды — первой причиной: отметку у них уже не снять.
		var rows []struct{ Own, Shipped bool }
		if err := r.db.WithContext(ctx).Raw(`SELECT ? = 0 OR COALESCE(created_by = ?, false) AS own, `+
			`EXISTS (SELECT 1 FROM marking_codes c WHERE c.file_id = marking_files.id AND c.shipment_id IS NOT NULL) AS shipped `+
			`FROM marking_files WHERE id = ?`, by, by, id).Scan(&rows).Error; err != nil {
			return fmt.Errorf("check marking file: %w", err)
		}
		switch {
		case len(rows) == 0:
			return ErrNotFound
		case !rows[0].Own:
			return ErrMarkingOwnerChanged
		case rows[0].Shipped:
			return ErrMarkingCodesShipped
		}
		return ErrMarkingApplied
	}
	return result.Error
}
