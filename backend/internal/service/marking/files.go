package marking

// Загруженные файлы: таблица файла в БД (marking_files) одним jsonb, исходный Excel — в хранилище (R2, marking/…).
// Разбор и проверка — те же Process и Check, но по сохранённой таблице и сохранённому исходнику. Клиент (роль client)
// видит заказ без столбцов правила и «Наименования» (ClientView); готовый заказ отправляет на модерацию владелец (Submit).

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"image"
	"io"
	"log"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/decisions"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
)

// FileRepository — загруженные файлы в БД. Файла нет — repository.ErrNotFound.
type FileRepository interface {
	CreateMarkingFile(ctx context.Context, file *repository.MarkingFile) error
	SetMarkingFileSource(ctx context.Context, id int64, key string) error
	MarkingFiles(ctx context.Context, userID int64, importer bool) ([]repository.MarkingFileSummary, error)
	MarkingFilesByID(ctx context.Context, ids []int64) ([]repository.MarkingFileSummary, error)
	MarkingClients(ctx context.Context) ([]repository.MarkingClient, error)
	SetMarkingClient(ctx context.Context, id, clientID int64) error
	MarkingFileAccess(ctx context.Context, id int64) (repository.MarkingAccess, error)
	MarkingImporterFiles(ctx context.Context, importerID int64, ids []int64) ([]int64, error)
	MarkingImporterSteps(ctx context.Context, importerID int64, fileIDs []int64) (map[int64]repository.MarkingImporterSteps, error)
	MarkingFile(ctx context.Context, id int64) (repository.MarkingFile, error)
	MarkingFileCheckState(ctx context.Context, id int64) (repository.MarkingFile, error)
	MarkingFileParsing(ctx context.Context, id int64) (bool, error)
	FinishMarkingParse(ctx context.Context, file *repository.MarkingFile) error
	StopMarkingParsing(ctx context.Context, id int64) error
	StopStaleMarkingParsing(ctx context.Context, before time.Time) error
	SaveMarkingTable(ctx context.Context, file *repository.MarkingFile, withRemarks, unsent bool) error
	ReplaceMarkingSheet(ctx context.Context, file *repository.MarkingFile) error
	SaveMarkingCheck(ctx context.Context, file *repository.MarkingFile) error
	MarkMarkingRulesApplied(ctx context.Context, id int64, sheet string) error
	MarkMarkingSent(ctx context.Context, id int64, updatedAt time.Time, rows repository.JSON) error
	SaveMarkingStages(ctx context.Context, file *repository.MarkingFile, updatedAt time.Time, removed []int, codes []repository.MarkingCode, written ...repository.MarkingWriteoff) error
	SaveMarkingRowsRequest(ctx context.Context, file *repository.MarkingFile, withTable bool) error
	NextMarkingBoxNumbers(ctx context.Context, n int) ([]int64, error)
	MarkingCodes(ctx context.Context, fileID int64, sourceRow int) ([]string, error)
	MarkingRowsCodes(ctx context.Context, fileID int64, rows []int, cargoID int64) (map[int][]string, error)
	MarkMarkingReturned(ctx context.Context, id int64) error
	DeleteMarkingFile(ctx context.Context, id, by, actor int64) error
	TakeMarkingFile(ctx context.Context, id, userID int64) error
	WithdrawMarkingFile(ctx context.Context, id, userID int64) error
	ReleaseMarkingFile(ctx context.Context, id, userID int64) error
	AssignMarkingFile(ctx context.Context, id, userID int64) error
	TransferMarkingFile(ctx context.Context, id, userID int64) error
	UserByID(ctx context.Context, id int64) (repository.User, error)
	// Склад клиента и передачи кодов карго (shipments.go).
	MarkingStock(ctx context.Context, clientID int64) ([]repository.MarkingStockRow, error)
	MarkingStockCells(ctx context.Context, ids []int64, nameKey string) ([]repository.MarkingStockCells, error)
	MarkingOrderBoxes(ctx context.Context, ids []int64) ([]repository.MarkingOrderBox, error)
	MarkingCargos(ctx context.Context) ([]repository.MarkingCargo, error)
	CreateMarkingShipment(ctx context.Context, clientID, cargoID int64, requestKey string, items []repository.MarkingShipmentItem) (int64, error)
	CreateMarkingDirectShipment(ctx context.Context, clientID, importerID int64, requestKey string, items []repository.MarkingShipmentItem) (int64, error)
	MarkingShipmentByKey(ctx context.Context, clientID int64, key string) (repository.MarkingShipment, error)
	MarkingShipments(ctx context.Context, userID int64, cargo bool) ([]repository.MarkingShipment, error)
	MarkingFileShipments(ctx context.Context, fileID int64) ([]repository.MarkingShipment, error)
	MarkingShipment(ctx context.Context, id int64) (repository.MarkingShipment, error)
	MarkingCargoShipments(ctx context.Context, cargoID, fileID int64) ([]repository.MarkingShipment, error)
	DecideMarkingShipmentRows(ctx context.Context, id, cargoID int64, rows []repository.MarkingShipmentRow, accept bool, note string) error
	AcceptMarkingShipmentMissing(ctx context.Context, id, cargoID int64, rows []repository.MarkingShipmentRow, missing []repository.MarkingShipmentMissing, note string) error
	UndoMarkingShipmentRows(ctx context.Context, id, cargoID int64, rows []repository.MarkingShipmentRow) error
	AddMarkingShipmentItems(ctx context.Context, id, clientID int64, items []repository.MarkingShipmentItem) error
	RecallMarkingShipmentRows(ctx context.Context, id, clientID int64, rows []repository.MarkingShipmentRow) (bool, error)
	MarkingShipmentCodes(ctx context.Context, id int64) ([]repository.MarkingCode, error)
	MarkingRowsShipped(ctx context.Context, fileID int64, rows []int) (bool, error)
	MarkingCodePaths(ctx context.Context, fileID, cargoID int64) (map[int]repository.MarkingRowCodePath, error)
	MarkingRowsProgress(ctx context.Context, fileIDs []int64, cargoID int64) (map[int64]repository.MarkingRowsProgress, error)
	MarkingRowsApplied(ctx context.Context, fileIDs []int64) (map[int64]int, error)
	// Склад карго и передачи кодов импортёру (importer_shipments.go).
	MarkingCargoStock(ctx context.Context, cargoID int64) ([]repository.MarkingCargoStockRow, error)
	MarkingImporters(ctx context.Context) ([]repository.MarkingImporter, error)
	CreateMarkingImporterShipment(ctx context.Context, cargoID, importerID int64, requestKey string, items []repository.MarkingShipmentItem) (int64, error)
	MarkingImporterShipmentByKey(ctx context.Context, cargoID int64, key string) (repository.MarkingImporterShipment, error)
	MarkingImporterShipments(ctx context.Context, importerID int64) ([]repository.MarkingImporterShipment, error)
	MarkingImporterShipment(ctx context.Context, id int64) (repository.MarkingImporterShipment, error)
	AcceptMarkingImporterShipment(ctx context.Context, id, importerID int64, count int, missing []repository.MarkingShipmentMissing, note string) error
	RejectMarkingImporterShipment(ctx context.Context, id, importerID int64, count int, note string) error
	UndoMarkingImporterShipment(ctx context.Context, id, importerID int64) (deleted bool, err error)
	RecallMarkingImporterShipmentRows(ctx context.Context, cargoID int64, rows []repository.MarkingShipmentRow) ([]repository.MarkingRecalledShipment, error)
	MarkingImporterShipmentCodes(ctx context.Context, id int64) ([]repository.MarkingCode, error)
	// Склад импортёра: ввод в оборот и передача клиенту (importer_operations.go).
	MarkingImporterStock(ctx context.Context, importerID int64) ([]repository.MarkingImporterStockRow, error)
	CreateMarkingImporterOperation(ctx context.Context, importerID int64, kind string, shipmentID int64, requestKey string, items []repository.MarkingShipmentItem, details repository.JSON, redirect map[int64]int64) (int64, error)
	MarkingImporterOperationByKey(ctx context.Context, importerID int64, kind, key string) (repository.MarkingImporterOperation, error)
	MarkingImporterOperation(ctx context.Context, id int64) (repository.MarkingImporterOperation, error)
	MarkingOrderClients(ctx context.Context, fileIDs []int64) ([]repository.MarkingOrderClient, error)
	MarkingHandoverBins(ctx context.Context, importerID int64) (map[int64]string, error)
	// Накладные импортёра клиенту (client_shipments.go).
	MarkingClientShipments(ctx context.Context, userID int64, importer bool) ([]repository.MarkingClientShipment, error)
	MarkingClientShipment(ctx context.Context, id int64) (repository.MarkingClientShipment, error)
	MarkingClientShipmentCodes(ctx context.Context, id int64) ([]repository.MarkingCode, error)
	AcceptMarkingClientShipment(ctx context.Context, id, clientID int64, count int, missing []repository.MarkingShipmentMissing, note string) error
	RejectMarkingClientShipment(ctx context.Context, id, clientID int64, count int, note string) error
	UndoMarkingClientShipment(ctx context.Context, id, clientID int64) error
	RecallMarkingClientShipment(ctx context.Context, id, importerID int64) error
}

// SourceStore — исходные Excel (photostore.Store): выключенное хранилище пишет "" без ошибки, читает и удаляет
// с ErrNotFound. MarkingSourceFile отдаёт исходник временным файлом, release его закрывает и удаляет.
type SourceStore interface {
	PutMarkingSource(ctx context.Context, id int64, fileName string, body io.Reader, size int64) (string, error)
	MarkingSourceFile(ctx context.Context, key string) (source io.ReaderAt, size int64, release func(), err error)
	DeleteMarkingSource(ctx context.Context, key string) error
}

// FileView — файл для страницы: поля Result на верхнем уровне JSON; AI — итог ИИ разбора (check_ai, пока проверки не
// было; после неё — пустой); Parsing — файл ещё разбирает ИИ в фоне (CreateFile), заказ не изменить; Check — последняя проверка (nil — не проверяли), в ней только неразобранные замечания; PhotoKinds —
// «Оценить по фото» включена и её модель настроена; RulesApplied — нажали «Заполнить по правилу» (до этого столбцы
// правила пустые; клиенту — всегда false, ClientView); Sent — заказ отправлен на модерацию; ReturnedAt — когда его вернули
// на доработку (nil — не возвращали или отправлен снова); CreatedBy — id владельца; UpdatedAt — последнее сохранение
// заказа (marking_files.updated_at, клиенту тоже); ImporterID, ImporterName, Free —
// импортер заказа и «свободен» (importerOf; импортер виден и клиенту — в файле и в списке (Files); по Free сайт показывает клиенту «Вернуть
// на правку», ClientView; в чужом заказе — false); ClientOrder — заказ загрузил клиент или поставщик (repository.OrderAuthorRole); MarksOpenedAt — когда маркировки открылись клиенту (nil —
// закрыты: клиент их не видит, HideMarks); ClientID, ClientName — клиент заказа (null и "" — не указан); ClientNoLogin —
// он сам войти не может: за него действует сотрудник (ActingClient). Здесь — по клиенту заказа, кто бы заказ ни создал (нужно
// окну «Передать клиенту»), в отличие от списка (Files); клиенту и логисту — всегда false (ClientView).
type FileView struct {
	ID int64 `json:"id"`
	*Result
	AI            AIStatus       `json:"ai"`
	Parsing       bool           `json:"parsing"`
	Check         *CheckResponse `json:"check"`
	Sent          bool           `json:"sent"`
	ReturnedAt    *time.Time     `json:"returnedAt"`
	HasSource     bool           `json:"hasSource"`
	PhotoKinds    bool           `json:"photoKinds"`
	RulesApplied  bool           `json:"rulesApplied"`
	CreatedBy     *int64         `json:"createdBy"`
	CreatedByName string         `json:"createdByName"`
	CreatedAt     time.Time      `json:"createdAt"`
	UpdatedAt     time.Time      `json:"updatedAt"`
	ImporterID    *int64         `json:"importerId"`
	ImporterName  string         `json:"importerName"`
	Free          bool           `json:"free"`
	ClientOrder   bool           `json:"clientOrder"`
	MarksOpenedAt *time.Time     `json:"marksOpenedAt"`
	ClientID      *int64         `json:"clientId"`
	ClientName    string         `json:"clientName"`
	ClientNoLogin bool           `json:"clientNoLogin"`
	// ImporterActs — заказ с клиентом создал импортёр: коды наносит и отправляет он сам, как в списке (Files). Подсказка
	// сайту, чей ход, — прав не меняет.
	ImporterActs bool `json:"importerActs"`
	// Producers — производители действующего правила (без повторов названий, только при RulesApplied): налоговый номер
	// и адрес для вставки на m-ark.asia; клиенту не отдаются (ClientView).
	Producers []RuleProducer `json:"producers,omitempty"`
	// Rule — значения правила для ручного заполнения его столбцов, и до «Заполнить по правилу»; клиенту, поставщику и
	// логисту не отдаются (ClientView).
	Rule *RuleValues `json:"rule,omitempty"`
	// CodePath — по номеру строки (SourceRow) путь её кодов: в передачах карго, у импортёра, введено в оборот, передано
	// клиенту; строк без кодов в передачах карго нет; не nil. Клиенту, пока маркировки не открыты, — пусто, поставщику и
	// логисту — без имён получателей вместо клиента заказа (ClientView).
	CodePath map[int]repository.MarkingRowCodePath `json:"codePath"`
	// ShippedRows — номера строк (SourceRow) по возрастанию, хоть один код которых в передаче логистике: удалить строку и
	// менять её статус нельзя; не nil. Клиенту — и пока маркировки не открыты; логисту — только его строки (CargoFile).
	ShippedRows []int `json:"shippedRows"`
	// RowsAsked, RowsNote — сколько строк владелец просит добавить (0 — не просит) и причина отказа; логисту — пусто.
	RowsAsked int    `json:"rowsAsked"`
	RowsNote  string `json:"rowsNote"`
}

// importerOf — импортер заказа (кто ведёт): принявший заказ (assignee), а если его нет и владелец сам импортер — владелец;
// free — заказ свободен: отправлен на модерацию, владелец известен и не импортер, никем не принят.
func importerOf(owner *int64, ownerRole, ownerName string, assignee *int64, assigneeName string, sent bool) (id *int64, name string, free bool) {
	switch {
	case assignee != nil:
		return assignee, assigneeName, false
	case owner != nil && ownerRole == repository.RoleImporter:
		return owner, ownerName, false
	}
	return nil, "", sent && owner != nil
}

// ConflictError — лист файла сменили, пока шла работа с прежним: ничего не записано (ответ 409 с Message). Short — у
// передачи карго позиции, которым не хватило кодов (ответ 409 ещё и с short); у остальных — nil.
type ConflictError struct {
	Message string
	Short   []repository.MarkingStockShort
}

func (e *ConflictError) Error() string { return e.Message }

// ForbiddenError — заказ сотруднику виден, но действие не его (ответ 403 с Message).
type ForbiddenError struct{ Message string }

func (e *ForbiddenError) Error() string { return e.Message }

var errNoSource = &service.ValidationError{Field: "sheet", Message: "Исходный файл не сохранён: загрузите его заново"}

// errSheetLocked — другой лист заменил бы всю таблицу, а строки с кодами закрыты.
var errSheetLocked = &ConflictError{Message: "Коды уже выданы: лист не сменить. Сначала снимите статус «Получена»"}

// CreateFile — разбор Excel словарём (Parse) прямо из source (size байт), запись файла в БД, исходник — в хранилище
// потоком из того же source. Исходник не записался — файл всё равно создан, без исходника (причина — в журнал). ИИ
// решает остальное уже в фоне (Background, finishParse) по копии исходника: до конца у заказа стоит parsing, а нерешённое
// записано вопросами — с ними заказ и останется, если фон не закончит.
// Клиент заказа: создатель с ролью client (role) — он сам, clientID не смотрится; остальным clientID — действующий
// аккаунт «Клиент», иначе errChooseClient до разбора (разбор с ИИ платный). Импортёр importerID — только поставщику и
// клиенту, им обязателен: действующий аккаунт «Импортёр» (иначе errChooseImporter, тоже до разбора), заказ закрепляется за
// ним; у остальных не смотрится.
func (s *Service) CreateFile(ctx context.Context, source io.ReaderAt, size int64, fileName, sheet string, userID int64, role string, clientID, importerID int64) (*FileView, error) {
	if role == repository.RoleClient {
		clientID = userID
	} else if err := s.checkUser(ctx, clientID, repository.RoleClient, errChooseClient); err != nil {
		return nil, err
	}
	var assignee *int64
	if role == repository.RoleSupplier || role == repository.RoleClient {
		if err := s.checkUser(ctx, importerID, repository.RoleImporter, errChooseImporter); err != nil {
			return nil, err
		}
		assignee = &importerID
	}
	// Имя приходит от клиента: не в UTF-8 (curl в Windows шлёт cp1251) и с нулевым байтом PostgreSQL не примет.
	name := strings.TrimSpace(strings.ToValidUTF8(strings.ReplaceAll(fileName, "\x00", ""), ""))
	result, err := Parse(source, size, name, sheet)
	if err != nil {
		return nil, err
	}
	file := repository.MarkingFile{Name: name, CreatedBy: &userID, ClientID: &clientID, AssigneeID: assignee, Parsing: true,
		Remarks: repository.JSON("[]"), CheckAI: repository.JSON("{}")}
	// В БД — копия с вопросами вместо нерешённого; фону нужен сам result: он отдаёт ИИ ячейки pending.
	saved := *result
	saved.Rows = slices.Clone(result.Rows)
	for i := range saved.Rows {
		saved.Rows[i].Cells = maps.Clone(saved.Rows[i].Cells)
	}
	saved.AskPending("ИИ не ответил")
	// Новый файл — без отметки правила: столбцы правила пустые до «Заполнить по правилу».
	if err := s.applyRules(ctx, saved.Rows, false); err != nil {
		return nil, err
	}
	if err := setTable(&file, &saved); err != nil {
		return nil, err
	}
	temp, release, err := tempSource(source, size, name)
	if err != nil {
		return nil, err
	}
	if err := s.files.CreateMarkingFile(ctx, &file); err != nil {
		release()
		return nil, err
	}
	s.storeSource(ctx, file.ID, name, io.NewSectionReader(source, 0, size), size)
	s.Background(func() {
		defer release()
		s.finishParse(file.ID, result, temp, size)
	})
	return s.File(ctx, file.ID)
}

// errChooseClient, errChooseImporter — клиент (импортёр) заказа не указан, у аккаунта другая роль или он заблокирован.
var (
	errChooseClient   = &service.ValidationError{Field: "clientId", Message: "Выберите клиента"}
	errChooseImporter = &service.ValidationError{Field: "importerId", Message: "Выберите импортёра"}
)

// checkUser — id — действующий аккаунт с ролью role; иначе choose.
func (s *Service) checkUser(ctx context.Context, id int64, role string, choose error) error {
	if id <= 0 {
		return choose
	}
	user, err := s.files.UserByID(ctx, id)
	switch {
	case errors.Is(err, repository.ErrNotFound):
		return choose
	case err != nil:
		return err
	case user.Role != role || user.DisabledAt != nil:
		return choose
	}
	return nil
}

// Clients — из кого выбирают клиента заказа и получателя передачи: действующие клиенты по имени; importerID > 0 — список
// импортёру: с ИИН/БИН клиентов из его последних актов (MarkingHandoverBins) и с NoLogin — кому передать нельзя; 0 —
// остальным, без них: есть ли у клиента вход, поставщику знать незачем.
func (s *Service) Clients(ctx context.Context, importerID int64) ([]repository.MarkingClient, error) {
	clients, err := s.files.MarkingClients(ctx)
	if err != nil {
		return nil, err
	}
	var bins map[int64]string
	if importerID > 0 {
		if bins, err = s.files.MarkingHandoverBins(ctx, importerID); err != nil {
			return nil, err
		}
	}
	for i := range clients {
		clients[i].Bin, clients[i].NoLogin = bins[clients[i].ID], clients[i].NoLogin && importerID > 0
	}
	return clients, nil
}

// SetClient — указать или сменить клиента заказа id: clientID — действующий клиент, иначе errChooseClient; когда уже
// нельзя (repository.SetMarkingClient) — ConflictError; нет заказа — repository.ErrNotFound.
func (s *Service) SetClient(ctx context.Context, id, clientID int64) error {
	if err := s.checkUser(ctx, clientID, repository.RoleClient, errChooseClient); err != nil {
		return err
	}
	before, known := s.noticeOrder(ctx, id) // до записи: после неё не узнать, были ли маркировки уже открыты
	err := s.files.SetMarkingClient(ctx, id, clientID)
	if errors.Is(err, repository.ErrMarkingClientFixed) {
		return &ConflictError{Message: "Клиента не сменить: заказ создал он сам, маркировки ему уже открыты или коды отправлены"}
	}
	if err == nil && known {
		if before.ClientID != nil && *before.ClientID != clientID {
			if file, ok := s.noticeOrder(ctx, id); ok { // имя нового клиента
				n := ownerNotice(NoticeOrderClient, "Клиента заказа сменили", file)
				n.Detail = file.Name + " · новый клиент: " + file.ClientName
				s.notifyOwner(ctx, n, file)
			}
		}
		before.ClientID = &clientID // маркировки открылись новому клиенту, а не прежнему
		s.notifyMarksReady(ctx, before)
	}
	return err
}

// sourceStoreTimeout — срок записи исходника (до 200 МБ) в хранилище.
const sourceStoreTimeout = 5 * time.Minute

// storeSource — исходник в хранилище и его ключ в БД; сбой — только в журнал: файл остаётся без исходника. Заказ уже
// создан, поэтому закрытая вкладка запись не прерывает — срок свой, sourceStoreTimeout.
func (s *Service) storeSource(ctx context.Context, id int64, name string, body io.Reader, size int64) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), sourceStoreTimeout)
	defer cancel()
	key, err := s.sources.PutMarkingSource(ctx, id, name, body, size)
	if err != nil {
		log.Printf("marking file %d: source not stored: %v", id, err)
		return
	}
	if key == "" {
		return
	}
	if err := s.files.SetMarkingFileSource(ctx, id, key); err != nil {
		log.Printf("marking file %d: source key not saved: %v", id, err)
		s.deleteSource(ctx, id, key)
	}
}

// deleteSource — удалить исходник; хранилище выключено или объекта уже нет — не ошибка, иначе — в журнал (объект
// уберёт сборка мусора).
func (s *Service) deleteSource(ctx context.Context, id int64, key string) {
	if err := s.sources.DeleteMarkingSource(ctx, key); err != nil && !errors.Is(err, photostore.ErrNotFound) {
		log.Printf("marking file %d: delete source %s: %v", id, key, err)
	}
}

// rowPrint — отпечаток строки: поля по порядку и их значения; статусы, подсказки и прочее в ячейке не входят. Пустая
// ячейка и ячейки нет — одно и то же. Ячейки, посчитанные правилом маркировок (ByRule), не входят: смена правила
// администратором строку не меняет; ручная правка такой ячейки (ByHuman) — входит. «Наименование» не входит никогда:
// проверка его не смотрит, а вписанное импортером иначе делало бы проверку клиента устаревшей.
func rowPrint(row Row) string { return cellsPrint(row, true) }

// sitePrint — отпечаток строки только по полям сайта: как rowPrint, но ячейки полей правила не входят совсем.
func sitePrint(row Row) string { return cellsPrint(row, false) }

func cellsPrint(row Row, rule bool) string {
	hash := fnv.New64a()
	for _, key := range slices.Sorted(maps.Keys(row.Cells)) {
		if cell := row.Cells[key]; cell.Value != "" && cell.By != ByRule && key != nameField && (rule || !ruleField(key)) {
			hash.Write([]byte(key + "\x00" + cell.Value + "\x01"))
		}
	}
	return strconv.FormatUint(hash.Sum64(), 16)
}

// rowPrints — отпечатки строк по номеру строки файла (sourceRow строкой), для checked_rows; под ключом «s<sourceRow>» —
// sitePrint, у строк из замечаний remarks — «*» (там разбирают замечания: повторная проверка не нужна).
func rowPrints(rows []Row, remarks []Remark) map[string]string {
	remarked := map[int]bool{}
	for _, remark := range remarks {
		for _, row := range remark.Rows {
			remarked[row] = true
		}
	}
	prints := make(map[string]string, 2*len(rows))
	for _, row := range rows {
		key := strconv.Itoa(row.SourceRow)
		prints[key], prints["s"+key] = rowPrint(row), sitePrint(row)
		if remarked[row.SourceRow] {
			prints["s"+key] = "*"
		}
	}
	return prints
}

// stale — после проверки изменили поля сайта строки, которой не было в замечаниях (sitePrint не как в prints), или
// появилась строка, которой при проверке не было (иначе новый номер строки обходил бы проверку). В prints нет ни
// одного ключа «s…» (проверка до этих отпечатков) или prints nil — ничего не считается изменённым; prints пустой, но не
// nil (dropPrints убрал отпечатки единственной строки) — изменены все. Строка с closedMark — изменённая.
func stale(rows []Row, prints map[string]string) bool { return staleFor(rows, prints, false) }

// closedMark — пометка отпечатка полей сайта («s<строка>») строки, у которой сотрудник закрыл разрешённую правку (keepPrints):
// значения владельца остались как есть и проверку не проходили. Сам отпечаток — шестнадцатеричное число, с пометкой не спутать.
const closedMark = "~"

// ownStale — stale для владельца заказа: строку с closedMark он изменённой не считает, пока её значения те же, что при
// закрытии правки, — перепроверять то, что у него забрали, ему не нужно.
func ownStale(rows []Row, prints map[string]string) bool { return staleFor(rows, prints, true) }

func staleFor(rows []Row, prints map[string]string, owner bool) bool {
	return hasSitePrints(prints) && slices.ContainsFunc(rows, func(row Row) bool {
		saved, ok := prints["s"+strconv.Itoa(row.SourceRow)]
		if owner {
			saved = strings.TrimPrefix(saved, closedMark)
		}
		return !ok || saved != "*" && saved != sitePrint(row)
	})
}

// hasSitePrints — ведутся ли у заказа отпечатки полей сайта (stale).
func hasSitePrints(prints map[string]string) bool {
	if prints != nil && len(prints) == 0 {
		return true
	}
	for key := range prints {
		if strings.HasPrefix(key, "s") {
			return true
		}
	}
	return false
}

// checkPrints — отпечатки строк из checked_rows; NULL — nil (проверка до отпечатков или её не было).
func checkPrints(raw repository.JSON) (map[string]string, error) {
	var prints map[string]string
	if len(raw) == 0 {
		return nil, nil
	}
	return prints, json.Unmarshal(raw, &prints)
}

// checkedCount — строк, проверенных программой: проверку запускали (checked), в строке нет вопросов, её нет в
// неразобранных замечаниях и она не изменилась после проверки (отпечаток как в prints; prints nil — проверка была до
// отпечатков, это условие пропускается). rows — с ячейками правила (applyRules), как при сохранении. noRule — для
// клиента: вопросы и замечания в скрытых от него полях (clientHidden) не считаются (клиент их не видит и ответить не может).
func checkedCount(rows []Row, checked bool, prints map[string]string, remarks []Remark, noRule bool) int {
	if !checked {
		return 0
	}
	remarked := map[int]bool{}
	for _, remark := range remarks {
		if noRule && clientHidden(remark.Field) {
			continue
		}
		for _, row := range remark.Rows {
			remarked[row] = true
		}
	}
	count := 0
	for _, row := range rows {
		if rowAsks(row, noRule) > 0 || remarked[row.SourceRow] || prints != nil && prints[strconv.Itoa(row.SourceRow)] != rowPrint(row) {
			continue
		}
		count++
	}
	return count
}

// rowAsks — ячеек-вопросов в строке; noRule — без скрытых от клиента полей (clientHidden).
func rowAsks(row Row, noRule bool) int {
	asks := 0
	for key, cell := range row.Cells {
		if cell.Status == StatusAsk && !(noRule && clientHidden(key)) {
			asks++
		}
	}
	return asks
}

// ruleField — поле правила маркировок (ruleFields): клиент его не видит.
func ruleField(key string) bool {
	return slices.ContainsFunc(ruleFields, func(f Field) bool { return f.Key == key })
}

// clientHidden — поле, которого клиент не видит и не присылает: поля правила и «Наименование» (его вписывает импортер).
func clientHidden(key string) bool { return key == nameField || ruleField(key) }

// clientCounts — счётчики заказа для клиента, без скрытых от него полей (clientHidden): строк без вопросов, ячеек-вопросов, проверенных строк
// (как checkedCount) и неразобранных замечаний. rows — с ячейками правила (applyRules).
func clientCounts(file repository.MarkingFile, rows []Row) (ready, asks, checked, remarks int, err error) {
	var list []Remark
	if err := json.Unmarshal(file.Remarks, &list); err != nil {
		return 0, 0, 0, 0, err
	}
	prints, err := checkPrints(file.CheckedRows)
	if err != nil {
		return 0, 0, 0, 0, err
	}
	for _, row := range rows {
		n := rowAsks(row, true)
		asks += n
		if n == 0 {
			ready++
		}
	}
	return ready, asks, checkedCount(rows, file.CheckedAt != nil, prints, list, true), len(ClientRemarks(list)), nil
}

// ClientView — файл для клиента, а также поставщика и логиста (role — кому): без полей правила и «Наименования» (clientHidden) в списке полей, в ячейках строк и
// в замечаниях проверки; кто ведёт заказ, показывается (клиент и поставщик выбирают импортёра сами, логист отправляет ему
// коды). Free остаётся: отправлен и никем не взят — клиент
// может отозвать заказ (Withdraw); у строк уже есть коды или заказ создал сотрудник — Free false (отозвать нельзя, Withdraw
// — 409 или 404). RulesApplied и ClientNoLogin — для сотрудников: клиенту всегда false. Кому коды переданы вместо клиента
// заказа (Recipient в CodePath), видит клиент, поставщику и логисту имени нет. Номера накладных там же: клиенту — накладные
// клиенту (ClientBills; и адресованные другому покупателю: его имя клиент заказа видит рядом), логисту — только его импортёру
// (ImporterBills), поставщику — никаких; у какого импортёра коды (Holder), — никому из них. В отправленном заказе закрыты (Locked) все
// строки, кроме открытых для правки, и проверка устарела (Check.Stale), только если изменили их. Маркировки
// клиенту не открыты — полученные строки показываются «на обработке» (HideMarks).
func ClientView(view *FileView, role string) {
	for row, path := range view.CodePath {
		path.Holder = ""
		if role != repository.RoleCargo {
			path.ImporterBills = ""
		}
		if role != repository.RoleClient {
			path.Recipient, path.OtherWaiting = "", 0 // и число: по нему видно, что коды ждут не клиента заказа
			path.ClientBills = ""
		}
		view.CodePath[row] = path
	}
	view.RulesApplied, view.Producers, view.Rule = false, nil, nil
	view.ClientNoLogin = false
	view.Fields = slices.DeleteFunc(view.Fields, func(f Field) bool { return clientHidden(f.Key) })
	ClientRows(view.Rows)
	if !view.ClientOrder || slices.ContainsFunc(view.Rows, func(row Row) bool { return row.Stage == StageReceived }) {
		view.Free = false
	}
	// Возврат на доработку заказа сотрудника и имя сотрудника к его клиенту не относятся (как и в списке, Files).
	if !view.ClientOrder {
		view.ReturnedAt, view.CreatedByName = nil, ""
	}
	if view.Sent {
		lockSentRows(view.Rows)
	}
	if view.MarksOpenedAt == nil {
		HideMarks(view.Rows)
		view.CodePath = map[int]repository.MarkingRowCodePath{}
	}
	if view.Check != nil {
		view.Check.Remarks = ClientRemarks(view.Check.Remarks)
		view.Check.Stale = view.Check.ownStale
		if view.Sent {
			view.Check.Stale = view.Check.openStale
		}
	}
}

// ClientRows — строки без ячеек полей правила и «Наименования» (на месте).
func ClientRows(rows []Row) []Row {
	for _, row := range rows {
		for _, field := range ruleFields {
			delete(row.Cells, field.Key)
		}
		delete(row.Cells, nameField)
	}
	return rows
}

// HideMarks — строки, пока маркировки не открыты клиенту (на месте): полученные — «на обработке», без числа кодов;
// отклонённые — как есть; номера коробки и отметки «Коды нанесены» — ни у одной (остаётся и у строки, с которой коды сняли); Locked остаётся:
// клиент видит, что поля строки не изменить. Только для ответа
// клиенту: в ClientRows нельзя — его строки SaveFile записывает в БД.
func HideMarks(rows []Row) []Row {
	for i := range rows {
		rows[i].BoxNo, rows[i].Applied, rows[i].AppliedAt = 0, false, nil
		if rows[i].Stage == StageReceived {
			rows[i].Stage, rows[i].Marks = StageProcessing, 0
		}
	}
	return rows
}

// ClientRemarks — замечания без скрытых от клиента полей (clientHidden; новый срез, не nil).
func ClientRemarks(remarks []Remark) []Remark {
	return slices.DeleteFunc(append([]Remark{}, remarks...), func(r Remark) bool { return clientHidden(r.Field) })
}

// setTable — листы, лист, строки и счётчики разобранной таблицы.
func setTable(file *repository.MarkingFile, result *Result) error {
	sheets, err := json.Marshal(result.Sheets)
	if err != nil {
		return err
	}
	file.Sheets, file.Sheet = sheets, result.Sheet
	return setRows(file, result.Rows)
}

// setRows — строки таблицы и счётчики: строк, строк без вопросов, ячеек-вопросов, строк на обработке, получивших коды,
// отклонённых (кроме открытых для правки), с просьбой о правке и открытых для правки. Открытая для правки — без вопросов: счётчики — для сотрудника, а
// отвечает на них владелец (ему список считает clientCounts). Locked не хранится — сбрасывается (на месте).
func setRows(file *repository.MarkingFile, rows []Row) error {
	if rows == nil {
		rows = []Row{}
	}
	for i := range rows {
		rows[i].Locked = false
		if !rows[i].Applied {
			rows[i].AppliedAt = nil
		}
		if rows[i].Edit != EditAsked {
			rows[i].EditAt = nil
		}
	}
	table, err := json.Marshal(rows)
	if err != nil {
		return err
	}
	file.TableRows, file.RowCount, file.ReadyCount, file.AskCount = table, len(rows), 0, 0
	file.ProcessingCount, file.ReceivedCount, file.RejectedCount = 0, 0, 0
	file.EditAskedCount, file.EditOpenCount = 0, 0
	for _, row := range rows {
		asks := 0
		if row.Edit != EditOpen {
			asks = rowAsks(row, false)
		}
		file.AskCount += asks
		if asks == 0 {
			file.ReadyCount++
		}
		switch row.Stage {
		case StageProcessing:
			file.ProcessingCount++
		case StageReceived:
			file.ReceivedCount++
		case StageRejected:
			// Открытая владельцу для правки — снова без решения, как добавленная: пока её исправляют, маркировки клиенту не
			// открываются (repository: markingMarksReady).
			if row.Edit != EditOpen {
				file.RejectedCount++
			}
		}
		switch row.Edit {
		case EditAsked:
			file.EditAskedCount++
		case EditOpen:
			file.EditOpenCount++
		}
	}
	return nil
}

// codesRowEdited — человек изменил значение ячейки строки с кодами old: такая строка закрыта целиком (решение владельца
// 2026-12-25), next не принимается. Статус и пометки ячейки — не изменение. Поля правила и знаков считает applyRuleCells
// по текущему правилу, поэтому у них сравнивается только непустая правка человека. client — без полей, которых клиент не
// присылает (clientHidden).
func codesRowEdited(old, next Row, client bool) bool {
	value := func(key string, cells map[string]Cell) string {
		cell := cells[key]
		computed := ruleField(key) || slices.ContainsFunc(markFields, func(f Field) bool { return f.Key == key })
		if computed && (cell.By != ByHuman || strings.TrimSpace(cell.Value) == "") {
			return ""
		}
		return cell.Value
	}
	for _, cells := range []map[string]Cell{old.Cells, next.Cells} {
		for key := range cells {
			if !(client && clientHidden(key)) && value(key, old.Cells) != value(key, next.Cells) {
				return true
			}
		}
	}
	return false
}

// codesRowError — ответ 409 на правку или удаление строки с кодами; row — номер строки файла.
func codesRowError(row int, client bool) error {
	action := "Сначала снимите"
	if client {
		action = "Попросите импортёра снять"
	}
	return &ConflictError{Message: fmt.Sprintf("Строка %d файла: коды уже выданы, поэтому строка не меняется и не удаляется. %s статус «Получена»", row, action)}
}

// lockRows — строки для ответа (на месте): Row.Locked — у строки есть выданные коды; ключ фото в хранилище (Row.Photo) наружу
// не отдаётся — фото сайт берёт по номеру строки (FilePhoto, FileThumbs).
func lockRows(rows []Row) {
	for i := range rows {
		rows[i].Locked, rows[i].Photo = rows[i].Marks > 0, ""
	}
}

// lockSentRows — Row.Locked для ответа владельцу отправленного заказа (на месте): открыты только строки на правке.
func lockSentRows(rows []Row) {
	for i := range rows {
		rows[i].Locked = rows[i].Edit != EditOpen
	}
}

// openRows — строки, открытые владельцу для правки (новый срез, ячейки общие).
func openRows(rows []Row) []Row {
	return slices.DeleteFunc(slices.Clone(rows), func(row Row) bool { return row.Edit != EditOpen })
}

// heldRows — строки отправленного заказа, не открытые владельцу: открытые проверяет он (Submit — только с его свежей проверкой),
// сотруднику они проверку не старят — иначе шапка звала бы его «Проверить» строки, которые владелец ещё заполняет.
func heldRows(rows []Row) []Row {
	return slices.DeleteFunc(slices.Clone(rows), func(row Row) bool { return row.Edit == EditOpen })
}

// Files — список файлов сотрудника userID (repository.AllUsers — всех), новые сверху; импортеру — и закреплённые за ним
// (кроме ни разу не отправленных), отправленные на модерацию, заказы других импортеров и те, коды которых он принял (HoldsCodes); клиенту — счётчики без скрытых от него полей (clientCounts),
// импортер заказа показывается (как и поставщику), «свободен» — нет, а полученные строки, пока маркировки ему не открыты, — «на обработке». Ход работы — summaryProgress, импортер заказа — importerOf.
// Импортеру — и шаги по его кодам (MarkingImporterSteps); всем — действует ли в заказе сам импортер (ImporterActs).
// Логисту — только заказы с его строками (cargoFiles).
func (s *Service) Files(ctx context.Context, userID int64, role string) ([]repository.MarkingFileSummary, error) {
	if role == repository.RoleCargo {
		return s.cargoFiles(ctx, userID)
	}
	items, err := s.files.MarkingFiles(ctx, userID, role == repository.RoleImporter)
	if err != nil {
		return nil, err
	}
	ids := make([]int64, len(items))
	for i := range items {
		ids[i] = items[i].ID
	}
	progress, err := s.files.MarkingRowsProgress(ctx, ids, 0)
	if err != nil {
		return nil, err
	}
	applied, err := s.files.MarkingRowsApplied(ctx, ids)
	if err != nil {
		return nil, err
	}
	for i := range items {
		items[i].Applied = applied[items[i].ID]
		p := progress[items[i].ID]
		items[i].Shipped, items[i].ShippedPart, items[i].Importer, items[i].ImporterPart = p.Shipped, p.ShippedPart, p.Importer, p.ImporterPart
		items[i].Accepted, items[i].AcceptedPart = p.Accepted, p.AcceptedPart
		items[i].Circulated, items[i].CirculatedPart, items[i].Handed, items[i].HandedPart = p.Circulated, p.CirculatedPart, p.Handed, p.HandedPart
		items[i].ClientWaiting, items[i].Direct, items[i].MarksOpened = p.ClientWaiting, p.Direct, items[i].MarksOpenedAt != nil
	}
	if role == repository.RoleImporter {
		held, err := s.files.MarkingImporterFiles(ctx, userID, ids)
		if err != nil {
			return nil, err
		}
		steps, err := s.files.MarkingImporterSteps(ctx, userID, ids)
		if err != nil {
			return nil, err
		}
		for i := range items {
			step := steps[items[i].ID]
			items[i].HoldsCodes = slices.Contains(held, items[i].ID)
			items[i].ImporterWaiting, items[i].ToCirculate, items[i].ToHand = step.Waiting, step.Circulate, step.Hand
		}
	}
	client := repository.OrderAuthorRole(role)
	if client && len(items) > 0 {
		if err := s.clientSummaries(ctx, items); err != nil {
			return nil, err
		}
	}
	for i := range items {
		item := &items[i]
		item.ImporterActs = item.CreatedByRole == repository.RoleImporter && item.ClientID != nil
		if role == repository.RoleSupplier {
			// Число — для клиента; поставщику по разнице с путём кодов в заказе было бы видно, что коды ждут не клиента заказа.
			item.ClientWaiting = 0
		}
		if client || repository.OrderAuthorRole(item.CreatedByRole) {
			item.ClientNoLogin = false // «клиент без входа» — сотруднику и только у заказа сотрудника: за него он и действует
		}
		item.ImporterID, item.ImporterName, item.Free = importerOf(item.CreatedBy, item.CreatedByRole, item.CreatedByName, item.AssigneeID,
			item.AssigneeName, item.Sent > 0)
		if client {
			item.Free = false
			item.AISkipped = false // пометка «ИИ не проверял» — для сотрудников
			if !repository.OrderAuthorRole(item.CreatedByRole) {
				item.ReturnedAt, item.CreatedByName = nil, ""
			}
			if item.MarksOpenedAt == nil {
				item.Processing, item.Received = item.Processing+item.Received, 0
				item.Shipped, item.ShippedPart, item.Importer, item.ImporterPart = 0, 0, 0, 0
				item.Accepted, item.AcceptedPart = 0, 0
				item.Circulated, item.CirculatedPart, item.Handed, item.HandedPart, item.ClientWaiting, item.Applied = 0, 0, 0, 0, 0, 0
				item.Direct = 0
			}
		}
		summaryProgress(item)
	}
	return items, nil
}

// clientSummaries — счётчики строк списка клиента без скрытых от него полей (clientCounts), на месте.
func (s *Service) clientSummaries(ctx context.Context, items []repository.MarkingFileSummary) error {
	// ponytail: таблица каждого заказа клиента читается и разбирается из JSON на каждое открытие списка; при росте
	// числа или размера заказов — хранить клиентские счётчики в колонках marking_files.
	rules, err := s.Rules(ctx)
	if err != nil {
		return err
	}
	for i := range items {
		file, err := s.files.MarkingFile(ctx, items[i].ID)
		if err != nil {
			return err
		}
		rows, err := fileRows(file)
		if err != nil {
			return err
		}
		applyRuleCells(rows, rules, file.RulesAppliedAt != nil)
		item := &items[i]
		if item.Ready, item.Ask, item.CheckedRows, item.Remarks, err = clientCounts(file, rows); err != nil {
			return err
		}
	}
	return nil
}

// summaryProgress — ход работы строки списка для любой роли: waiting — строк с вопросами (rows − ready, и у
// отправленного заказа); отправленный на модерацию заказ проверен целиком, счётчики в БД не меняются.
func summaryProgress(item *repository.MarkingFileSummary) {
	item.Waiting = max(0, item.Rows-item.Ready)
	if item.Sent > 0 {
		item.CheckedRows = item.Rows
	}
}

// FileAccess — кто загрузил файл и его роль, отправлен ли он на модерацию, за кем закреплён; файла нет или загрузивший
// неизвестен — repository.ErrNotFound.
func (s *Service) FileAccess(ctx context.Context, id int64) (repository.MarkingAccess, error) {
	return s.files.MarkingFileAccess(ctx, id)
}

// Parsing — файл заказа id ещё разбирает ИИ в фоне (CreateFile); нет заказа — false.
func (s *Service) Parsing(ctx context.Context, id int64) (bool, error) {
	return s.files.MarkingFileParsing(ctx, id)
}

// ImporterHolds — принял ли импортёр importerID от логистики коды заказа id: такой заказ он смотрит, даже если на модерацию
// его не отправляли.
func (s *Service) ImporterHolds(ctx context.Context, importerID, id int64) (bool, error) {
	held, err := s.files.MarkingImporterFiles(ctx, importerID, []int64{id})
	return len(held) > 0, err
}

// ImporterHasCodes — с кодами заказа id импортёр importerID работает по накладным: принял их (ImporterHolds) или они ждут его
// приёмки.
func (s *Service) ImporterHasCodes(ctx context.Context, importerID, id int64) (bool, error) {
	if holds, err := s.ImporterHolds(ctx, importerID, id); err != nil || holds {
		return holds, err
	}
	steps, err := s.files.MarkingImporterSteps(ctx, importerID, []int64{id})
	return steps[id].Waiting > 0, err
}

// cargoOrders — свои строки логиста cargoID по заказам: строки из его передач (MarkingCargoShipments), кроме
// отклонённых (состояние — решение по строке, у старых снимков — решение передачи: shipmentItems); строка, отклонённая и
// отправленная ему снова, — своя по новой передаче. Значение — ждёт ли строка его приёмки хоть в одной передаче (иначе
// принята). fileID > 0 — только этот заказ.
func (s *Service) cargoOrders(ctx context.Context, cargoID, fileID int64) (map[int64]map[int]bool, error) {
	shipments, err := s.files.MarkingCargoShipments(ctx, cargoID, fileID)
	if err != nil {
		return nil, err
	}
	orders := map[int64]map[int]bool{}
	for _, shipment := range shipments {
		items, err := shipmentItems(shipment)
		if err != nil {
			return nil, err
		}
		for _, item := range items {
			if item.Status == repository.MarkingShipmentRejected || fileID > 0 && item.FileID != fileID {
				continue
			}
			if orders[item.FileID] == nil {
				orders[item.FileID] = map[int]bool{}
			}
			orders[item.FileID][item.SourceRow] = orders[item.FileID][item.SourceRow] || item.Waiting()
		}
	}
	return orders, nil
}

// CargoRows — свои строки логиста cargoID в заказе id (cargoOrders) по возрастанию; нет ни одной — пусто без ошибки.
func (s *Service) CargoRows(ctx context.Context, cargoID, id int64) ([]int, error) {
	orders, err := s.cargoOrders(ctx, cargoID, id)
	if err != nil {
		return nil, err
	}
	return slices.Sorted(maps.Keys(orders[id])), nil
}

// cargoFiles — список логиста cargoID (Files): заказы с его строками (cargoOrders), новые сверху. Rows — его строк,
// CargoWaiting — из них ждут его приёмки, ход работы (Shipped…HandedPart, в том числе «Принято» — Accepted, строки, все
// его коды которых он принял) — по его кодам (MarkingRowsProgress), Sent — его строк, если заказ на модерации.
// ImporterID, ImporterName — импортер заказа (importerOf): его сайт предлагает в отправке импортёру.
// Остальное о заказе по всем строкам и о работе клиента и импортёра (вопросы, проверка, этапы, «Коды нанесены», отметка
// ИИ, исходник, возврат, «свободен») — пустое: строка списка собирается заново, новые поля сводки
// логисту не уходят.
func (s *Service) cargoFiles(ctx context.Context, cargoID int64) ([]repository.MarkingFileSummary, error) {
	orders, err := s.cargoOrders(ctx, cargoID, 0)
	if err != nil {
		return nil, err
	}
	ids := slices.Collect(maps.Keys(orders))
	items, err := s.files.MarkingFilesByID(ctx, ids)
	if err != nil {
		return nil, err
	}
	progress, err := s.files.MarkingRowsProgress(ctx, ids, cargoID)
	if err != nil {
		return nil, err
	}
	for i, item := range items {
		rows, p := orders[item.ID], progress[item.ID]
		waiting := 0
		for _, wait := range rows {
			if wait {
				waiting++
			}
		}
		sent := 0
		if item.Sent > 0 {
			sent = len(rows)
		}
		importerID, importerName, _ := importerOf(item.CreatedBy, item.CreatedByRole, item.CreatedByName, item.AssigneeID, item.AssigneeName, item.Sent > 0)
		items[i] = repository.MarkingFileSummary{
			ID: item.ID, Name: item.Name, Sheet: item.Sheet, Rows: len(rows), Sent: sent,
			CreatedBy: item.CreatedBy, CreatedByName: item.CreatedByName, CreatedAt: item.CreatedAt, UpdatedAt: item.UpdatedAt,
			ClientID: item.ClientID, ClientName: item.ClientName, CargoWaiting: waiting,
			ImporterID: importerID, ImporterName: importerName,
			Shipped: p.Shipped, ShippedPart: p.ShippedPart, Accepted: p.Accepted, AcceptedPart: p.AcceptedPart,
			Importer: p.Importer, ImporterPart: p.ImporterPart,
			Circulated: p.Circulated, CirculatedPart: p.CirculatedPart, Handed: p.Handed, HandedPart: p.HandedPart,
		}
	}
	return items, nil
}

// CargoFile — заказ id для логиста cargoID: только его строки rows (CargoRows, по возрастанию), как клиенту (ClientView:
// без полей правила, «Наименования» и производителей, но с импортером заказа), без проверки (Check), «свободен» (Free), возврата
// (ReturnedAt), просьб о правке и новых строках и оценки по фото; путь кодов (CodePath) — только его строк и по его кодам. Нет заказа —
// repository.ErrNotFound.
func (s *Service) CargoFile(ctx context.Context, id, cargoID int64, rows []int) (*FileView, error) {
	view, err := s.file(ctx, id, cargoID)
	if err != nil {
		return nil, err
	}
	own := func(row int) bool { _, found := slices.BinarySearch(rows, row); return found }
	view.Rows = slices.DeleteFunc(view.Rows, func(row Row) bool { return !own(row.SourceRow) })
	// Маркировки логисту не скрываются, даже закрытые клиенту (HideMarks в ClientView): коды его строк были у него.
	opened := view.MarksOpenedAt
	view.MarksOpenedAt = &view.UpdatedAt
	ClientView(view, repository.RoleCargo)
	view.MarksOpenedAt = opened
	maps.DeleteFunc(view.CodePath, func(row int, _ repository.MarkingRowCodePath) bool { return !own(row) })
	view.ShippedRows = slices.DeleteFunc(view.ShippedRows, func(row int) bool { return !own(row) })
	view.Check, view.Free, view.ReturnedAt, view.PhotoKinds = nil, false, nil, false
	view.RowsAsked, view.RowsNote = 0, ""
	for i := range view.Rows {
		view.Rows[i].Edit, view.Rows[i].EditNote, view.Rows[i].EditAt = "", "", nil
	}
	return view, nil
}

// File — сохранённый файл; нет такого — repository.ErrNotFound.
func (s *Service) File(ctx context.Context, id int64) (*FileView, error) {
	return s.file(ctx, id, 0)
}

// file — File; cargoID > 0 — путь кодов только по кодам логиста cargoID (CargoFile), 0 — по всем.
func (s *Service) file(ctx context.Context, id, cargoID int64) (*FileView, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	view := &FileView{
		ID: file.ID, Result: &Result{FileName: file.Name, Sheet: file.Sheet, Fields: Fields()}, AI: AIStatus{Used: []string{}},
		Sent: file.SentCount > 0, ReturnedAt: file.ReturnedAt, HasSource: file.SourceKey != "", Parsing: file.Parsing,
		CreatedBy: file.CreatedBy, CreatedByName: file.CreatedByName, CreatedAt: file.CreatedAt, UpdatedAt: file.UpdatedAt,
		ClientOrder: repository.OrderAuthorRole(file.CreatedByRole), MarksOpenedAt: file.MarksOpenedAt,
		ClientID: file.ClientID, ClientName: file.ClientName, ClientNoLogin: file.ClientNoLogin,
		ImporterActs: file.CreatedByRole == repository.RoleImporter && file.ClientID != nil,
		RowsAsked:    file.RowsAsked, RowsNote: file.RowsNote,
	}
	view.ImporterID, view.ImporterName, view.Free = importerOf(file.CreatedBy, file.CreatedByRole, file.CreatedByName, file.AssigneeID,
		file.AssigneeName, file.SentCount > 0)
	if err := json.Unmarshal(file.Sheets, &view.Sheets); err != nil {
		return nil, err
	}
	if view.Rows, err = fileRows(file); err != nil {
		return nil, err
	}
	lockRows(view.Rows)
	// Правило — на лету: старые файлы получают его ячейки, изменённое правило действует без записи в БД.
	view.RulesApplied = file.RulesAppliedAt != nil
	rules, err := s.Rules(ctx)
	if err != nil {
		return nil, err
	}
	view.Rule = rules.values()
	if view.RulesApplied {
		ApplyRules(view.Rows, rules)
		for _, producer := range rules.producers() {
			if producer.Name != "" && !slices.ContainsFunc(view.Producers, func(p RuleProducer) bool { return p.Name == producer.Name }) {
				view.Producers = append(view.Producers, producer)
			}
		}
	} else {
		applyRuleCells(view.Rows, Rules{}, false)
	}
	if view.PhotoKinds, err = s.photoKindsReady(ctx); err != nil {
		return nil, err
	}
	if file.CheckedAt == nil && len(file.CheckAI) > 0 {
		// Проверки не было — в check_ai итог ИИ фонового разбора (parseWithAI) или {}.
		if err := json.Unmarshal(file.CheckAI, &view.AI); err != nil {
			return nil, err
		}
		if view.AI.Used == nil {
			view.AI.Used = []string{}
		}
	}
	if file.CheckedAt != nil {
		check := &CheckResponse{Remarks: []Remark{}, Checked: file.CheckCount, AI: AIStatus{Used: []string{}}}
		if err := json.Unmarshal(file.Remarks, &check.Remarks); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(file.CheckAI, &check.AI); err != nil {
			return nil, err
		}
		if check.AI.Used == nil {
			check.AI.Used = []string{}
		}
		prints, err := checkPrints(file.CheckedRows)
		if err != nil {
			return nil, err
		}
		check.Stale, check.openStale, check.ownStale = stale(view.Rows, prints), stale(openRows(view.Rows), prints), ownStale(view.Rows, prints)
		if view.Sent {
			check.Stale = stale(heldRows(view.Rows), prints)
		}
		view.Check = check
	}
	if view.CodePath, err = s.files.MarkingCodePaths(ctx, id, cargoID); err != nil {
		return nil, err
	}
	view.ShippedRows = append([]int{}, slices.Sorted(maps.Keys(view.CodePath))...) // в пути — только строки с кодами в передачах
	return view, nil
}

// fileRows — строки сохранённой таблицы; файлам, сохранённым до появления «Наименования», пустая ячейка добавляется
// на лету.
func fileRows(file repository.MarkingFile) ([]Row, error) {
	rows := []Row{}
	if err := json.Unmarshal(file.TableRows, &rows); err != nil {
		return nil, err
	}
	for _, row := range rows {
		if _, ok := row.Cells[nameField]; !ok && row.Cells != nil {
			row.Cells[nameField] = Cell{Status: StatusOK}
		}
	}
	return rows, nil
}

// SaveFile — сохранить таблицу целиком (счётчики считает сервер), только если лист файла — sheet (иначе
// ConflictError); пустая таблица — только поверх пустой. remarks nil — замечания не трогать, иначе — заменить список
// неразобранных; в обоих случаях из замечаний убираются строки, которых в таблице нет (remarksOnRows). Значения ячеек по спискам не проверяются: человек мог ввести своё. Ячейки правила маркировок
// пересчитываются (applyRules по отметке правила файла); возвращает сохранённые строки и изменили ли их после проверки (stale; клиенту в отправленном заказе — только открытые для правки). client — сохраняет клиент:
// его ячейки и замечания по полям правила и «Наименованию» не принимаются, вместо них остаются сохранённые (ручные
// правки импортера в этих столбцах не теряются), а в отправленном заказе ему можно менять и удалять только строки, открытые
// для правки (EditOpen): остальные и замечания по ним — как сохранены, правка, удаление или новая строка — ConflictError.
// Ответ клиенту — без маркировок, пока они ему не открыты (HideMarks). Статусы и правки строк (Stage, StageNote, Marks, BoxNo, Applied, AppliedAt, Edit, EditNote, EditAt, Added, Photo) не принимаются ни от кого: у
// каждой строки остаются сохранённые (новой строке — пустые); только у отклонённой строки, поля сайта которой изменили в заказе на доработке
// (onRework), отклонение снимается. Строка с выданными кодами закрыта: значения её ячеек не
// меняются (codesRowEdited) и сама она не удаляется — ConflictError, ничего не записано (статус и пометки ячейки — можно). Таблица пишется,
// только если заказ не менялся с чтения (saveRetry): статус, поставленный или снятый во время записи, не затирается.
func (s *Service) SaveFile(ctx context.Context, id int64, sheet string, rows []Row, remarks *[]Remark, client bool) ([]Row, bool, error) {
	return s.saveRetry(ctx, id, sheet, rows, nil, remarks, client)
}

// TableEdit — что изменили на странице: номера изменённых и новых строк (Changed) и удалённых (Removed).
type TableEdit struct{ Changed, Removed []int }

// maxSaveAttempts — сколько раз saveRetry читает заказ, изменившийся между чтением и записью.
const maxSaveAttempts = 3

// SaveChanges — как SaveFile, но из rows берутся только строки edit.Changed, а удаляются только edit.Removed: остальное —
// из сохранённой таблицы (mergeRows), поэтому правки, сохранённые другим сотрудником, пока страница была открыта, не
// теряются. Все проверки SaveFile — по слитой таблице; замечания remarks, как и там, заменяют список целиком. Заказ
// изменился между чтением и записью — сливается заново (saveRetry). Возвращает слитую таблицу.
func (s *Service) SaveChanges(ctx context.Context, id int64, sheet string, rows []Row, edit TableEdit, remarks *[]Remark, client bool) ([]Row, bool, error) {
	return s.saveRetry(ctx, id, sheet, rows, &edit, remarks, client)
}

// saveRetry — saveFile; заказ изменился между чтением и записью — заново по свежей таблице, maxSaveAttempts раза подряд —
// ConflictError. Повтор с теми же rows верен, хотя saveFile меняет их на месте: статусы, скрытые от клиента ячейки и ячейки
// правила каждая попытка ставит заново.
func (s *Service) saveRetry(ctx context.Context, id int64, sheet string, rows []Row, edit *TableEdit, remarks *[]Remark, client bool) ([]Row, bool, error) {
	for range maxSaveAttempts {
		saved, stale, err := s.saveFile(ctx, id, sheet, rows, edit, remarks, client)
		if !errors.Is(err, repository.ErrMarkingChanged) {
			return saved, stale, err
		}
	}
	return nil, false, &ConflictError{Message: "Таблица изменилась, повторите"}
}

// mergeRows — правка страницы edit поверх сохранённой таблицы saved: строки edit.Changed — из rows, edit.Removed — нет,
// остальные — как сохранены. Строка rows, которой в saved нет: в edit.Changed — новая, встаёт после той же строки, что и в
// rows (той в таблице нет — первой); иначе её удалил другой — не возвращается. Ячейки строк — копии: rows и saved не
// меняются, когда меняют ответ.
func mergeRows(saved, rows []Row, edit TableEdit) []Row {
	set := func(list []int) map[int]bool {
		out := make(map[int]bool, len(list))
		for _, n := range list {
			out[n] = true
		}
		return out
	}
	changed, removed, bySource := set(edit.Changed), set(edit.Removed), make(map[int]Row, len(rows))
	for _, row := range rows {
		bySource[row.SourceRow] = row
	}
	merged, present := make([]Row, 0, len(saved)), make(map[int]bool, len(saved))
	for _, row := range saved {
		if removed[row.SourceRow] {
			continue
		}
		if edited, ok := bySource[row.SourceRow]; ok && changed[row.SourceRow] {
			row = edited
		}
		merged, present[row.SourceRow] = append(merged, row), true
	}
	after := 0 // номер предыдущей строки rows, которая есть в merged
	for _, row := range rows {
		if !present[row.SourceRow] {
			if !changed[row.SourceRow] || removed[row.SourceRow] {
				continue
			}
			at := slices.IndexFunc(merged, func(r Row) bool { return r.SourceRow == after }) + 1
			merged, present[row.SourceRow] = slices.Insert(merged, at, row), true
		}
		after = row.SourceRow
	}
	for i := range merged {
		merged[i].Cells = maps.Clone(merged[i].Cells)
	}
	return merged
}

// saveFile — одна попытка SaveFile (edit nil — таблица rows целиком) или SaveChanges: заказ изменился между чтением и
// записью — repository.ErrMarkingChanged, ничего не записано.
func (s *Service) saveFile(ctx context.Context, id int64, sheet string, rows []Row, edit *TableEdit, remarks *[]Remark, client bool) ([]Row, bool, error) {
	if err := validateRows(rows); err != nil {
		return nil, false, err
	}
	if rows == nil {
		rows = []Row{}
	}
	saved, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, false, err
	}
	savedRows, err := fileRows(saved)
	if err != nil {
		return nil, false, err
	}
	sent := client && saved.SentCount > 0 // владелец в отправленном заказе: только строки, открытые для правки
	if sent && len(openRows(savedRows)) == 0 {
		return nil, false, errOnModeration
	}
	file := repository.MarkingFile{ID: id, Sheet: sheet, UpdatedAt: saved.UpdatedAt} // запись — только поверх прочитанного
	if edit != nil {
		if saved.Sheet != sheet {
			return nil, false, errOtherSheet
		}
		if rows = mergeRows(savedRows, rows, *edit); len(rows) > MaxRows {
			return nil, false, errTooManyRows
		}
	}
	// ponytail: таблица целиком (edit nil) затирает правки ячеек, сохранённые другим после того, как вызывающий прочитал rows.
	// Так пишут правило, «по фото» и страница, открытая до появления changed; перевести их на SaveChanges, если это станет заметно.
	stages := make(map[int]Row, len(savedRows))
	for _, row := range savedRows {
		stages[row.SourceRow] = row
	}
	present := make(map[int]bool, len(rows))
	for i := range rows {
		old, known := stages[rows[i].SourceRow]
		rows[i].Stage, rows[i].StageNote, rows[i].Marks, rows[i].BoxNo, rows[i].Applied = old.Stage, old.StageNote, old.Marks, old.BoxNo, old.Applied
		rows[i].Edit, rows[i].EditNote, rows[i].Added, rows[i].Photo = old.Edit, old.EditNote, old.Added, old.Photo
		rows[i].AppliedAt, rows[i].EditAt = old.AppliedAt, old.EditAt
		if old.Marks > 0 && codesRowEdited(old, rows[i], client) {
			return nil, false, codesRowError(old.SourceRow, client)
		}
		if sent && old.Edit != EditOpen {
			if !known {
				return nil, false, &ConflictError{Message: "Новые строки добавляются через просьбу импортёру"}
			}
			if codesRowEdited(old, rows[i], true) {
				return nil, false, moderatedRowError(old.SourceRow)
			}
			rows[i].Cells = maps.Clone(old.Cells) // статусы и пометки ячеек — тоже сохранённые
		}
		present[rows[i].SourceRow] = true
	}
	for _, row := range savedRows {
		switch {
		case present[row.SourceRow]:
		case row.Marks > 0:
			return nil, false, codesRowError(row.SourceRow, client)
		case sent && row.Edit != EditOpen:
			return nil, false, moderatedRowError(row.SourceRow)
		}
	}
	var stored []Remark
	if client {
		if err := json.Unmarshal(saved.Remarks, &stored); err != nil {
			return nil, false, err
		}
		for _, row := range ClientRows(rows) {
			for key, cell := range stages[row.SourceRow].Cells {
				if clientHidden(key) {
					row.Cells[key] = cell
				}
			}
		}
	}
	// Состояние проверки и отметка правила — до пересчёта: ячейки правила считаются, только если отметка стоит.
	state, err := s.files.MarkingFileCheckState(ctx, id)
	if err != nil {
		return nil, false, err
	}
	if err := s.applyRules(ctx, rows, state.RulesAppliedAt != nil); err != nil {
		return nil, false, err
	}
	if onRework(saved) {
		for i := range rows {
			// Владелец исправил отклонённую строку — отклонение снято; нетронутая остаётся отклонённой и после отправки (Submit).
			if old := stages[rows[i].SourceRow]; old.Stage == StageRejected && sitePrint(old) != sitePrint(rows[i]) {
				unreject(&rows[i])
			}
		}
	}
	if err := setRows(&file, rows); err != nil {
		return nil, false, err
	}
	var list []Remark
	if remarks != nil {
		list = *remarks
		if list == nil {
			list = []Remark{}
		}
		for _, remark := range list {
			if !knownField(remark.Field) {
				return nil, false, &service.ValidationError{Field: "remarks", Message: "Неизвестное поле замечания «" + remark.Field + "»"}
			}
		}
		if sent {
			// Разбирает он замечания только по открытым строкам, по остальным — как сохранены.
			own, _ := remarksOnRows(openRows(rows), slices.DeleteFunc(slices.Clone(list), func(r Remark) bool { return len(r.Rows) == 0 }))
			rest, _ := remarksOnRows(slices.DeleteFunc(slices.Clone(rows), func(row Row) bool { return row.Edit == EditOpen }), stored)
			list = append(own, ClientRemarks(rest)...)
		}
		if client {
			list = append(ClientRemarks(list), slices.DeleteFunc(stored, func(r Remark) bool { return !clientHidden(r.Field) })...)
		}
	} else if err := json.Unmarshal(state.Remarks, &list); err != nil {
		return nil, false, err
	}
	// Замечания по удалённым строкам не остаются: иначе они в счётчике, а показать их не к чему. Без remarks список
	// записывается, только если чистка что-то убрала.
	list, pruned := remarksOnRows(rows, list)
	withRemarks := remarks != nil || pruned
	if withRemarks {
		encoded, err := json.Marshal(list)
		if err != nil {
			return nil, false, err
		}
		file.Remarks, file.RemarkCount = encoded, len(list)
	}
	// Проверено программой — по сохраняемым строкам: правка строки после проверки сбрасывает её, возврат значения —
	// возвращает.
	prints, err := checkPrints(state.CheckedRows)
	if err != nil {
		return nil, false, err
	}
	file.CheckedCount = checkedCount(rows, state.CheckedAt != nil, prints, list, false)
	err = s.files.SaveMarkingTable(ctx, &file, withRemarks, client && !sent)
	switch {
	case errors.Is(err, repository.ErrMarkingSheetChanged):
		return nil, false, errOtherSheet
	case errors.Is(err, repository.ErrMarkingSent):
		return nil, false, errOnModeration
	case errors.Is(err, repository.ErrMarkingTableNotEmpty):
		return nil, false, &service.ValidationError{Field: "rows", Message: "Пустая таблица не сохраняется: в файле есть строки"}
	case err != nil:
		return nil, false, err
	}
	s.notifyMarksReady(ctx, saved)
	s.notifyNeeded(ctx, saved, file)
	lockRows(rows)
	checked := rows
	switch {
	case sent:
		lockSentRows(rows)
		checked = openRows(rows) // проверить и отправить он может только их
	case saved.SentCount > 0:
		checked = heldRows(rows)
	}
	if client && saved.MarksOpenedAt == nil {
		// ponytail: по состоянию до записи — удалив последнюю строку без решения, владелец сам открывает себе маркировки, но в
		// этом ответе их ещё нет, увидит при следующем чтении заказа; перечитывать заказ после записи, если это станет заметно.
		HideMarks(rows)
	}
	return rows, staleFor(checked, prints, client), nil
}

var (
	errOtherSheet   = &ConflictError{Message: "Таблица относится к другому листу: обновите страницу"}
	errOnModeration = &ConflictError{Message: "Заказ на модерации: изменения недоступны"}
	errTooManyRows  = &service.ValidationError{Field: "rows", Message: "Слишком много строк: больше 5000"}
)

// onRework — заказ у владельца на доработке: возвращён или отозван и ещё не отправлен снова. У заказа сотрудника — только
// возвращённый: до отправки статусы в нём ставит он сам, и правка строки их не трогает.
func onRework(file repository.MarkingFile) bool {
	return file.SentCount == 0 && (file.ReturnedAt != nil || repository.OrderAuthorRole(file.CreatedByRole))
}

// unreject — отклонённую строку row заказа на доработке исправили: отклонение снято, а с ним просьба о её правке и ответ на
// просьбу — править строку владелец уже смог сам, после отправки они висели бы у исправленной строки.
func unreject(row *Row) {
	row.Stage, row.StageNote, row.Edit, row.EditNote = "", "", "", ""
}

// moderatedRowError — ответ 409 владельцу на правку или удаление строки row отправленного заказа, не открытой для правки.
func moderatedRowError(row int) error {
	return &ConflictError{Message: fmt.Sprintf("Строка %d файла на модерации: менять можно только строки, открытые для правки", row)}
}

// remarksOnRows — замечания только по строкам rows (новый список, не nil): номера удалённых строк убираются, замечание
// без оставшихся строк — целиком; замечание без строк изначально остаётся. pruned — что-то убрано.
func remarksOnRows(rows []Row, list []Remark) (out []Remark, pruned bool) {
	present := make(map[int]bool, len(rows))
	for _, row := range rows {
		present[row.SourceRow] = true
	}
	out = []Remark{}
	for _, remark := range list {
		kept := slices.DeleteFunc(slices.Clone(remark.Rows), func(n int) bool { return !present[n] })
		if len(kept) != len(remark.Rows) {
			pruned = true
			if len(kept) == 0 {
				continue
			}
			remark.Rows = kept
		}
		out = append(out, remark)
	}
	return out, pruned
}

// validateRows — не больше MaxRows строк; у каждой строки номер больше нуля и без повторов, все поля сайта
// (ячейки «Наименования», markFields и полей правила — по желанию), у ячеек только известные поля и статусы ok, fixed, ai, ask.
func validateRows(rows []Row) error {
	if len(rows) > MaxRows {
		return errTooManyRows
	}
	seen, fields := make(map[int]bool, len(rows)), Fields()[:len(fieldOrder)] // заголовки списков — из Fields
	for _, row := range rows {
		if row.SourceRow <= 0 {
			return &service.ValidationError{Field: "rows", Message: "Номер строки файла должен быть больше нуля"}
		}
		if seen[row.SourceRow] {
			return &service.ValidationError{Field: "rows", Message: fmt.Sprintf("Строка %d повторяется", row.SourceRow)}
		}
		seen[row.SourceRow] = true
		for _, field := range fields {
			// «Наименования» может не быть: вкладка, открытая до его появления, сохраняет строки без него.
			if _, ok := row.Cells[field.Key]; !ok && field.Key != nameField {
				return &service.ValidationError{Field: "rows", Message: fmt.Sprintf("Строка %d: нет поля «%s»", row.SourceRow, field.Title)}
			}
		}
		for key, cell := range row.Cells {
			if !knownField(key) {
				return &service.ValidationError{Field: "rows", Message: "Неизвестное поле «" + key + "»"}
			}
			if !slices.Contains([]string{StatusOK, StatusFixed, StatusAI, StatusAsk}, cell.Status) {
				return &service.ValidationError{Field: "rows", Message: "Неизвестный статус ячейки «" + cell.Status + "»"}
			}
		}
	}
	return nil
}

func knownField(key string) bool {
	isKey := func(f Field) bool { return f.Key == key }
	return slices.ContainsFunc(fieldOrder, isKey) || slices.ContainsFunc(markFields, isKey) || slices.ContainsFunc(ruleFields, isKey)
}

// ChangeSheet — разобрать сохранённый исходник заново по другому листу (с ИИ, но, в отличие от загрузки, сразу); проверка
// сбрасывается. Исходник не хранится — ошибка проверки.
func (s *Service) ChangeSheet(ctx context.Context, id int64, sheet string) (*FileView, error) {
	if strings.TrimSpace(sheet) == "" {
		return nil, &service.ValidationError{Field: "sheet", Message: "Выберите лист"}
	}
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	// До разбора — чтобы не разбирать зря; коды, выданные за время разбора, ловит сама запись (ReplaceMarkingSheet).
	if file.ReceivedCount > 0 {
		return nil, errSheetLocked
	}
	if file.SourceKey == "" {
		return nil, errNoSource
	}
	source, size, release, err := s.sources.MarkingSourceFile(ctx, file.SourceKey)
	if errors.Is(err, photostore.ErrNotFound) {
		return nil, errNoSource
	}
	if err != nil {
		return nil, err
	}
	defer release()
	parsed, err := s.Process(ctx, source, size, file.Name, sheet)
	if err != nil {
		return nil, err
	}
	// Другой лист — наименования снова пустые: отметка правила снимается (ReplaceMarkingSheet).
	if err := s.applyRules(ctx, parsed.Rows, false); err != nil {
		return nil, err
	}
	if err := setTable(&file, parsed.Result); err != nil {
		return nil, err
	}
	if err := s.files.ReplaceMarkingSheet(ctx, &file); errors.Is(err, repository.ErrMarkingReceived) {
		return nil, errSheetLocked
	} else if err != nil {
		return nil, err
	}
	view, err := s.File(ctx, id)
	if err != nil {
		return nil, err
	}
	view.AI = parsed.AI
	return view, nil
}

// CheckFile — проверка сохранённой таблицы (Check); фото — из сохранённого исходника, если он читается, у добавленных строк —
// загруженные. Итог
// (замечания, сколько проверено, итог ИИ) сохраняется, только если лист файла тот же, что был прочитан перед
// проверкой: иначе замечания относятся к строкам прежнего листа — ConflictError, ничего не записано. client — проверяет
// клиент: в отправленном заказе — только строки, открытые ему для правки (их нет — ConflictError), итог сливается с
// сохранённым (mergeCheck). Строка, которую за время проверки открыли для правки или изменили, отпечатка не получает
// (dropChanged).
func (s *Service) CheckFile(ctx context.Context, id int64, client bool) (*CheckResponse, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	rows, err := fileRows(file)
	if err != nil {
		return nil, err
	}
	partial := client && file.SentCount > 0
	if partial {
		if rows = openRows(rows); len(rows) == 0 {
			return nil, errOnModeration
		}
	}
	var source io.ReaderAt
	var size int64
	if file.SourceKey != "" {
		// ponytail: исходник (до 200 МБ) скачивается во временный файл на каждую проверку, даже если фото не
		// понадобятся; скачивать по требованию, если трафик R2 или диск станут тесными.
		var release func()
		if source, size, release, err = s.sources.MarkingSourceFile(ctx, file.SourceKey); err == nil {
			defer release()
		} else {
			log.Printf("marking file %d: source not read, check without photos: %v", id, err)
		}
	}
	added, _ := s.addedPhotos(ctx, id, rows)
	response, err := s.check(ctx, rows, source, size, file.Name, file.Sheet, added)
	if err != nil {
		return nil, err
	}
	// Отпечатки — по строкам с ячейками правила, как их хеширует SaveFile; ApplyRules меняет строки на месте, поэтому —
	// по отдельной копии таблицы, проверка шла по сохранённым строкам.
	// ponytail: таблицу сохранили, пока шла проверка, — checked_count посчитан по строкам до проверки; выправится при
	// следующем сохранении.
	ruled, err := fileRows(file)
	if err != nil {
		return nil, err
	}
	if err := s.applyRules(ctx, ruled, file.RulesAppliedAt != nil); err != nil {
		return nil, err
	}
	if partial {
		ruled = openRows(ruled)
	}
	// «*» — только за замечание, которое владелец заказа видит: по скрытому от него ему разбирать нечего, и строка,
	// изменённая после проверки, ушла бы на модерацию непроверенной.
	visible := response.Remarks
	if repository.OrderAuthorRole(file.CreatedByRole) {
		visible = ClientRemarks(visible)
	}
	prints := rowPrints(ruled, visible)
	if partial {
		if ruled, prints, err = s.mergeCheck(ctx, id, ruled, response, prints); err != nil {
			return nil, err
		}
	} else if err := s.dropOpened(ctx, id, rows, prints); err != nil {
		return nil, err
	}
	if file.Remarks, err = json.Marshal(response.Remarks); err != nil {
		return nil, err
	}
	if file.CheckAI, err = json.Marshal(response.AI); err != nil {
		return nil, err
	}
	file.RemarkCount, file.CheckCount = len(response.Remarks), response.Checked
	if file.CheckedRows, err = json.Marshal(prints); err != nil {
		return nil, err
	}
	file.CheckedCount = checkedCount(ruled, true, prints, response.Remarks, false)
	err = s.files.SaveMarkingCheck(ctx, &file)
	if errors.Is(err, repository.ErrMarkingSheetChanged) {
		return nil, &ConflictError{Message: "Лист сменили, пока шла проверка: запустите проверку ещё раз"}
	}
	if err != nil {
		return nil, err
	}
	return response, nil
}

// dropOpened — dropChanged для проверки всего заказа id: строки заказа перечитываются (checked — прочитанные перед проверкой).
// ponytail: открыли или изменили между этим чтением и записью (мгновение) — отпечаток вернётся; условие на updated_at, если
// станет заметно.
func (s *Service) dropOpened(ctx context.Context, id int64, checked []Row, prints map[string]string) error {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return err
	}
	rows, err := fileRows(file)
	if err != nil {
		return err
	}
	dropChanged(prints, checked, rows)
	return nil
}

// dropChanged — из prints убраны отпечатки строк, которые за время проверки открыли для правки (в before — строках, что
// смотрела проверка, — открыты не были или их не было; now — строки заказа сейчас) или у которых изменили поля сайта:
// проверка видела прежнюю строку, а её «*» (строка из замечаний) дала бы отправить или принять новую без проверки. Открытие
// отпечатки и так стирает (dropPrints) — они не возвращаются. Остальных строк, которых нет в before, это не касается.
func dropChanged(prints map[string]string, before, now []Row) {
	for _, row := range now {
		i := slices.IndexFunc(before, func(r Row) bool { return r.SourceRow == row.SourceRow })
		opened := row.Edit == EditOpen && (i < 0 || before[i].Edit != EditOpen)
		if opened || i >= 0 && sitePrint(before[i]) != sitePrint(row) {
			key := strconv.Itoa(row.SourceRow)
			delete(prints, key)
			delete(prints, "s"+key)
		}
	}
}

// mergeCheck — итог проверки только строк checked отправленного заказа поверх сохранённого: в response — ещё и сохранённые
// замечания по остальным строкам, а проверено — не меньше прежнего; prints — вместе с отпечатками остальных строк.
// Возвращает все строки заказа с ячейками правила и слитые отпечатки. Заказ перечитывается: проверка долгая, и замечания,
// которые импортёр за это время разобрал, не возвращаются.
// ponytail: разобранное между этим чтением и записью (мгновение) затрётся; условие на updated_at, если станет заметно.
func (s *Service) mergeCheck(ctx context.Context, id int64, checked []Row, response *CheckResponse, prints map[string]string) ([]Row, map[string]string, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, nil, err
	}
	rows, err := fileRows(file)
	if err != nil {
		return nil, nil, err
	}
	if err := s.applyRules(ctx, rows, file.RulesAppliedAt != nil); err != nil {
		return nil, nil, err
	}
	var stored []Remark
	if err := json.Unmarshal(file.Remarks, &stored); err != nil {
		return nil, nil, err
	}
	merged, err := checkPrints(file.CheckedRows)
	if err != nil {
		return nil, nil, err
	}
	if merged == nil {
		merged = map[string]string{}
	}
	maps.Copy(merged, prints)
	dropChanged(merged, checked, rows) // строку изменили, пока шла проверка, — она не проверена
	rest := slices.DeleteFunc(slices.Clone(rows), func(row Row) bool {
		return slices.ContainsFunc(checked, func(r Row) bool { return r.SourceRow == row.SourceRow })
	})
	stored, _ = remarksOnRows(rest, stored)
	response.Remarks, _ = remarksOnRows(rows, append(stored, response.Remarks...)) // строку могли удалить, пока шла проверка
	response.Checked = max(file.CheckCount, response.Checked)
	return rows, merged, nil
}

// ApplyFileRules — «Заполнить по правилу»: отметка rules_applied_at, столбцы правила посчитаны и таблица сохранена со
// счётчиками (SaveFile от имени сотрудника). Пустое «Наименование» хоть в одной строке — ошибка проверки, ничего не
// меняется (строка с кодами не в счёт: она закрыта, вписать в неё наименование нельзя; строка на правке у владельца — тоже: остальных она не держит); отметка уже стоит — просто файл; лист сменили между чтением и отметкой — ConflictError. Сохраняются строки
// файла, перечитанного после отметки (лист у него другой — ConflictError).
func (s *Service) ApplyFileRules(ctx context.Context, id int64) (*FileView, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	if file.RulesAppliedAt == nil {
		rows, err := fileRows(file)
		if err != nil {
			return nil, err
		}
		empty := 0
		for _, row := range rows {
			if row.Marks == 0 && row.Edit != EditOpen && strings.TrimSpace(row.Cells[nameField].Value) == "" {
				empty++
			}
		}
		if empty > 0 {
			return nil, &service.ValidationError{Field: nameField, Message: fmt.Sprintf("Впишите наименование: пустых строк — %d", empty)}
		}
		err = s.files.MarkMarkingRulesApplied(ctx, id, file.Sheet)
		if errors.Is(err, repository.ErrMarkingSheetChanged) {
			return nil, &ConflictError{Message: "Таблица относится к другому листу: обновите страницу"}
		}
		if err != nil {
			return nil, err
		}
		// Сохраняется таблица, перечитанная после отметки: правка, сохранённая за это время, не затирается.
		fresh, err := s.files.MarkingFile(ctx, id)
		if err != nil {
			return nil, err
		}
		if fresh.Sheet != file.Sheet {
			return nil, &ConflictError{Message: "Таблица относится к другому листу: обновите страницу"}
		}
		if rows, err = fileRows(fresh); err != nil {
			return nil, err
		}
		if _, _, err := s.SaveFile(ctx, id, fresh.Sheet, rows, nil, false); err != nil {
			return nil, err
		}
	}
	return s.File(ctx, id)
}

// Submit — отправить заказ на модерацию (sent_count = row_count, пометка о возврате снимается); кто может — решает
// requireMarkingFile (владелец или администратор). Уже отправлен — уходят только строки, открытые для правки (submitOpen),
// и только от автора заказа userID или администратора (admin): импортёру, который ведёт заказ, доступ к нему есть, но строку
// закрывает не он — ему, как и без открытых строк, ConflictError. Только готовый — строки есть, нет
// вопросов и неразобранных замечаний в полях, видных клиенту (clientCounts), проверка состоялась (программой или ИИ) и
// поля сайта строк вне замечаний после неё не меняли (stale; принятые подсказки в строках из замечаний — не изменение), у
// добавленных строк есть фото (photosMissing) —
// для всех ролей одинаково, иначе ошибка проверки. Заказ изменился между чтением и отметкой (сохранили таблицу) —
// ConflictError, не отправлен. Отправка сама ничего не выдаёт: наименования, столбцы правила и коды — дело импортера.
func (s *Service) Submit(ctx context.Context, id, userID int64, admin bool) error {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return err
	}
	if file.SentCount > 0 {
		if err := s.submitOpen(ctx, file, admin || file.CreatedBy != nil && *file.CreatedBy == userID); err != nil {
			return err
		}
		s.notifyLead(ctx, userID, orderNotice(NoticeRowsResent, "Исправленные строки снова на модерации", file), file)
		// Свободному заказу снова нужен импортёр: администраторы узнали выше, импортёры — как о любом свободном заказе.
		if _, free := orderImporter(file); free {
			s.notifyFree(ctx, userID, file)
		}
		return nil
	}
	rows, err := fileRows(file)
	if err != nil {
		return err
	}
	if err := s.applyRules(ctx, rows, file.RulesAppliedAt != nil); err != nil {
		return err
	}
	_, asks, _, remarks, err := clientCounts(file, rows)
	if err != nil {
		return err
	}
	if len(rows) == 0 || asks > 0 || remarks > 0 {
		return &service.ValidationError{Field: "rows", Message: "Отправить можно, когда все строки заполнены и проверка прошла без замечаний"}
	}
	if photosMissing(file, rows) {
		return errNoRowPhoto
	}
	// Проверка, где ИИ упал целиком, а программы ещё не было, ничего не проверила.
	var status AIStatus
	if len(file.CheckAI) > 0 {
		if err := json.Unmarshal(file.CheckAI, &status); err != nil {
			return err
		}
	}
	if file.CheckedAt == nil || file.CheckCount == 0 && status.Skipped == 0 {
		return &service.ValidationError{Field: "rows", Message: "Сначала проверьте таблицу: нажмите «Проверить»"}
	}
	prints, err := checkPrints(file.CheckedRows)
	if err != nil {
		return err
	}
	if ownStale(rows, prints) {
		return &service.ValidationError{Field: "rows", Message: "После проверки таблицу изменили: проверьте её ещё раз"}
	}
	// Повторная отправка снимает открытие для правки (заказ вернули, пока строка была открыта; отклонённая открытая — снова без
	// статуса, как в submitOpen) той же условной записью; остальные статусы остаются, и отклонение — тоже: у исправленной строки
	// его уже сняло сохранение (saveFile), а нетронутую импортёр видит отклонённой с той же причиной. Таблица — как сохранена, без пересчёта правила.
	// ponytail: счётчики вопросов не пишутся — вопросы в скрытых от клиента полях бывшей открытой строки (setRows их не считал)
	// попадут в список сотрудника при следующем сохранении; передавать счётчики в MarkMarkingSent, если это станет заметно.
	clean, err := fileRows(file)
	if err != nil {
		return err
	}
	var table repository.JSON
	changed := false
	for i := range clean {
		if clean[i].Edit != EditOpen {
			continue
		}
		clean[i].Edit, clean[i].EditNote, changed = "", "", true
		if clean[i].Stage == StageRejected {
			clean[i].Stage, clean[i].StageNote = "", ""
		}
	}
	if changed {
		if table, err = json.Marshal(clean); err != nil {
			return err
		}
	}
	err = s.files.MarkMarkingSent(ctx, id, file.UpdatedAt, table)
	if errors.Is(err, repository.ErrMarkingChanged) {
		return &ConflictError{Message: "Заказ изменился во время отправки: отправьте ещё раз"}
	}
	if err != nil {
		return err
	}
	s.notifySubmitted(ctx, userID, id, file.ReturnedAt != nil)
	s.notifyMarksReady(ctx, file)
	return nil
}

// submitOpen — отправить на модерацию строки отправленного заказа file, открытые для правки (Submit): вопросов и
// неразобранных замечаний в видных клиенту полях у них нет, у добавленных есть фото, каждая проверена (есть отпечаток) и
// после проверки не менялась — иначе ошибка проверки. Они снова без статуса (отклонение снято) и без правки, остальные строки
// не трогаются.
// Открытых строк нет, отправляет не автор заказа и не администратор (author) или заказ изменился с чтения — ConflictError.
func (s *Service) submitOpen(ctx context.Context, file repository.MarkingFile, author bool) error {
	rows, err := fileRows(file)
	if err != nil {
		return err
	}
	if err := s.applyRules(ctx, rows, file.RulesAppliedAt != nil); err != nil {
		return err
	}
	open := openRows(rows)
	if len(open) == 0 {
		return &ConflictError{Message: "Заказ уже на модерации"}
	}
	if !author {
		return errOnModeration
	}
	var remarks []Remark
	if err := json.Unmarshal(file.Remarks, &remarks); err != nil {
		return err
	}
	isOpen := func(n int) bool { return slices.ContainsFunc(open, func(row Row) bool { return row.SourceRow == n }) }
	if slices.ContainsFunc(open, func(row Row) bool { return rowAsks(row, true) > 0 }) ||
		slices.ContainsFunc(ClientRemarks(remarks), func(r Remark) bool { return slices.ContainsFunc(r.Rows, isOpen) }) {
		return &service.ValidationError{Field: "rows", Message: "Отправить можно, когда строки на правке заполнены и проверка прошла без замечаний"}
	}
	if photosMissing(file, open) {
		return errNoRowPhoto
	}
	prints, err := checkPrints(file.CheckedRows)
	if err != nil {
		return err
	}
	// Без отпечатка — не проверена с открытия (dropPrints); при проверке старого образца stale этого не видит.
	unchecked := slices.ContainsFunc(open, func(row Row) bool { _, ok := prints["s"+strconv.Itoa(row.SourceRow)]; return !ok })
	if file.CheckedAt == nil || unchecked || stale(open, prints) {
		return &service.ValidationError{Field: "rows", Message: "Сначала проверьте строки на правке: нажмите «Проверить»"}
	}
	// Таблица — как сохранена, без пересчёта правила.
	clean, err := fileRows(file)
	if err != nil {
		return err
	}
	for i := range clean {
		if clean[i].Edit == EditOpen {
			clean[i].Stage, clean[i].StageNote, clean[i].Edit, clean[i].EditNote = "", "", "", ""
		}
	}
	updatedAt := file.UpdatedAt
	if err := setRows(&file, clean); err != nil {
		return err
	}
	file.SentAt = new(time.Now())
	err = s.files.SaveMarkingStages(ctx, &file, updatedAt, nil, nil)
	if errors.Is(err, repository.ErrMarkingChanged) {
		return &ConflictError{Message: "Заказ изменился во время отправки: отправьте ещё раз"}
	}
	return err
}

// Return — вернуть заказ с модерации на доработку (sent_count = 0, returned_at — сейчас; просьбы владельца без ответа закрываются,
// кроме просьб о строках с кодами, о чём ему сказано в уведомлении); заказ не на модерации —
// ConflictError; хоть один код заказа в передаче логистике или строка с отметкой «Коды нанесены» — тоже: возврат закрыл бы
// маркировки, коды которых уже в пути или на товаре.
// Закрепление за импортером остаётся: после повторной отправки заказ снова у него (если он к тому времени действующий —
// repository.MarkMarkingSent). Условия — в транзакции записи:
// заказ, отозванный или отправленный логистике между проверкой и записью, возвращённым не помечается.
func (s *Service) Return(ctx context.Context, id int64) error {
	access, err := s.files.MarkingFileAccess(ctx, id)
	if err != nil {
		return err
	}
	if !access.Sent {
		return &ConflictError{Message: "Заказ не на модерации"}
	}
	err = s.files.MarkMarkingReturned(ctx, id)
	switch {
	case errors.Is(err, repository.ErrMarkingNotSent):
		return &ConflictError{Message: "Заказ не на модерации"}
	case errors.Is(err, repository.ErrMarkingCodesShipped):
		return &ConflictError{Message: "Коды заказа уже отправлены: вернуть на доработку нельзя"}
	case errors.Is(err, repository.ErrMarkingApplied):
		return &ConflictError{Message: "В заказе есть строки с отметкой «Коды нанесены»: вернуть на доработку нельзя, пока отметку не сняли"}
	case err != nil:
		return err
	}
	if file, ok := s.noticeOrder(ctx, id); ok {
		const title = "Заказ вернули на доработку"
		owner := ownerNotice(NoticeOrderReturned, title, file)
		// Просьбы владельца без ответа (repository.MarkMarkingReturned), о них он узнаёт здесь: о новых строках и о строке без
		// кодов закрыты — это он теперь делает сам; о строке с кодами остались. Было — access, осталось — file.
		// ponytail: «было» прочитано до записи возврата — если владелец в эти миллисекунды отзовёт или добавит просьбу, фраза
		// будет неточной (данные верны); вернуть оба числа из MarkMarkingReturned, если это случится.
		if access.RowsAsked > 0 || access.EditAsked > file.EditAskedCount {
			owner.Detail = noticeDetail(owner.Detail, "просьбы закрыты: строки добавьте и исправьте сами")
		}
		if file.EditAskedCount > 0 {
			owner.Detail = noticeDetail(owner.Detail, "просьба о строке с кодами остаётся: ответ после отправки")
		}
		s.notifyOwner(ctx, owner, file)
		// Импортёру — если вернул администратор: сам себя notify пропустит.
		s.notify(ctx, 0, toImporter, orderNotice(NoticeOrderReturned, title, file), idOrZero(file.AssigneeID))
	}
	return nil
}

// Take — импортер userID берёт свободный заказ в работу (одним условным UPDATE: из двух одновременных — один); заказ не
// свободен — ConflictError, нет — repository.ErrNotFound.
func (s *Service) Take(ctx context.Context, id, userID int64) error {
	err := s.files.TakeMarkingFile(ctx, id, userID)
	if errors.Is(err, repository.ErrMarkingNotFree) {
		return &ConflictError{Message: "Заказ уже взят или не на модерации"}
	}
	if err != nil {
		return err
	}
	if file, ok := s.noticeOrder(ctx, id); ok {
		n := ownerNotice(NoticeOrderTaken, "Импортёр взял заказ в работу", file)
		n.Detail = noticeDetail(file.Name, file.AssigneeName)
		s.notifyOwner(ctx, n, file)
	}
	return nil
}

// Withdraw — владелец userID возвращает свой отправленный заказ себе на правку, пока его никто не взял (одним условным
// UPDATE: из одновременных «взять» и «отозвать» — один); заказ уже взят, не на модерации или у строк есть коды —
// ConflictError, нет или чужой — repository.ErrNotFound.
func (s *Service) Withdraw(ctx context.Context, id, userID int64) error {
	// Строкам уже выданы коды (выдача без «Взять в работу») — на правку нельзя: коды остались бы
	// у строк, которые клиент меняет. Условие есть и в самом UPDATE (выдача между чтением и записью).
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return err
	}
	if file.CreatedBy != nil && *file.CreatedBy == userID && file.ReceivedCount > 0 {
		return &ConflictError{Message: "У заказа уже есть маркировки: вернуть на правку нельзя"}
	}
	err = s.files.WithdrawMarkingFile(ctx, id, userID)
	if errors.Is(err, repository.ErrMarkingNotFree) {
		return &ConflictError{Message: "Заказ уже взят в работу или не на модерации"}
	}
	return err
}

// Release — снять закрепление заказа: импортеру userID — только своё (иначе repository.ErrMarkingNotAssignee) и не раньше
// отправки заказа (иначе repository.ErrNotFound: он его ещё не видит), repository.AllUsers (администратор) — любое; нет заказа — repository.ErrNotFound.
func (s *Service) Release(ctx context.Context, id, userID int64) error {
	before, known := s.noticeOrder(ctx, id) // до записи: после неё прежнего импортёра уже не узнать
	if err := s.files.ReleaseMarkingFile(ctx, id, userID); err != nil {
		return err
	}
	if known {
		byAdmin := userID == repository.AllUsers
		s.notifyReleased(ctx, before, byAdmin)
		if before.AssigneeID != nil {
			title := "Импортёр отказался от заказа"
			if byAdmin {
				title = "Администратор снял импортёра с заказа"
			}
			s.notifyOwner(ctx, ownerNotice(NoticeOrderReleased, title, before), before)
		}
	}
	return nil
}

// Assign — администратор закрепляет заказ за импортером userID в любом состоянии заказа. Сотрудника нет или он не
// импортер — ошибка проверки (userId); нет заказа — repository.ErrNotFound. Заказ загрузил импортёр (действующий или
// отключённый) — заказ не закрепляется, а передаётся: становится собственным заказом импортёра userID
// (repository.TransferMarkingFile), и тот получает в нём все права автора — правка, удаление, действия с кодами за клиента;
// прежний автор дальше только смотрит заказ и, если действует, получает уведомление. Возврат прежнему автору — такая же
// передача. Заказ импортёра с закреплением и передача самому автору — ошибка проверки. Возвращает прежнего автора, если
// заказ передан (закреплён или автор не прочитан — 0): его пишут в журнал действий.
func (s *Service) Assign(ctx context.Context, id, userID int64) (int64, error) {
	user, err := s.files.UserByID(ctx, userID)
	if errors.Is(err, repository.ErrNotFound) {
		return 0, &service.ValidationError{Field: "userId", Message: "Сотрудник не найден"}
	}
	if err != nil {
		return 0, err
	}
	if user.Role != repository.RoleImporter {
		return 0, &service.ValidationError{Field: "userId", Message: "Закрепить заказ можно только за импортером"}
	}
	// Отключённый не войдёт и заказ не освободит: он завис бы «взятым».
	if user.DisabledAt != nil {
		return 0, &service.ValidationError{Field: "userId", Message: "Сотрудник отключён"}
	}
	before, known := s.noticeOrder(ctx, id) // до записи: после неё прежнего импортёра уже не узнать
	err = s.files.AssignMarkingFile(ctx, id, userID)
	if errors.Is(err, repository.ErrMarkingOwnerImporter) {
		// Заказ импортёра не закрепляют — передают новому целиком.
		switch err = s.files.TransferMarkingFile(ctx, id, userID); {
		case errors.Is(err, repository.ErrMarkingOwnerImporter):
			return 0, &service.ValidationError{Field: "userId", Message: "Свой заказ импортер ведёт сам"}
		case errors.Is(err, repository.ErrMarkingAssigned):
			return 0, &service.ValidationError{Field: "userId", Message: "Заказ закреплён за импортёром: сначала снимите закрепление"}
		case errors.Is(err, repository.ErrMarkingImporterGone):
			// Получателя отключили или сменили ему роль после проверки выше.
			return 0, &service.ValidationError{Field: "userId", Message: "Сотрудник отключён или уже не импортёр"}
		case err == nil && known:
			s.notify(ctx, 0, toImporter, orderNotice(NoticeOrderAssigned, "Администратор передал вам заказ", before), userID)
			// Прежний автор заказ ещё видит (чужой заказ импортёра — только просмотр), поэтому ссылка остаётся; отключённому
			// уведомление не уйдёт.
			s.notify(ctx, 0, toImporter, orderNotice(NoticeOrderUnassigned, "Администратор передал ваш заказ другому импортёру", before), idOrZero(before.CreatedBy))
		}
		if err != nil {
			return 0, err
		}
		return idOrZero(before.CreatedBy), nil
	}
	if err != nil {
		return 0, err
	}
	if known {
		s.notifyAssigned(ctx, before, userID)
		if idOrZero(before.AssigneeID) != userID {
			s.notifyOwner(ctx, ownerNotice(NoticeOrderImporter, "Администратор закрепил заказ за импортёром", before), before)
		}
	}
	return 0, nil
}

// DeleteFile — удалить файл и его исходник; сбой удаления исходника — только в журнал. by — автор, который удаляет
// (0 — администратор), как у repository.DeleteMarkingFile. Автор удаляет заказ со строкой с отметкой «Коды нанесены» —
// ConflictError; администратору отметка не мешает. Снимок заказа и списание его кодов остаются складу администратора (repository).
func (s *Service) DeleteFile(ctx context.Context, id, by int64) error {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return err
	}
	if err := s.files.DeleteMarkingFile(ctx, id, by, actorOf(ctx)); errors.Is(err, repository.ErrMarkingApplied) {
		return &ConflictError{Message: "В заказе есть строки с отметкой «Коды нанесены»: удалить заказ нельзя, пока отметку не сняли"}
	} else if err != nil {
		return err
	}
	owner := idOrZero(file.CreatedBy)
	s.notifyDeleted(ctx, file, by != 0 || owner != 0 && owner == actorOf(ctx)) // свой заказ администратор удаляет как автор
	if file.SourceKey != "" {
		s.deleteSource(ctx, id, file.SourceKey)
	}
	s.photoMu.Lock()
	s.photos = slices.DeleteFunc(s.photos, func(p *filePhotos) bool { return p.id == id })
	s.photoMu.Unlock()
	return nil
}

// Фото строк на странице файла: превью filePhotoThumb px по большей стороне и само фото по щелчку.
const (
	filePhotoThumb   = 96
	filePhotoQuality = 75
	filePhotoCache   = 3 // файлов в кэше
)

// filePhotos — фото строк листа файла (Photos по исходнику, у добавленных строк — загруженные) и их превью: sourceRow
// строкой → data URL. added — добавленные строки и ключи их фото, с которыми фото собраны.
type filePhotos struct {
	id     int64
	sheet  string
	added  string
	photos map[int][]byte
	thumbs map[string]string
}

// FileThumbs — превью фото строк сохранённого файла по текущему листу; нет файла — repository.ErrNotFound; нет
// исходника, фото или файл не читается — пусто без ошибки.
func (s *Service) FileThumbs(ctx context.Context, id int64) (map[string]string, error) {
	photos, err := s.filePhotos(ctx, id)
	if err != nil {
		return nil, err
	}
	return photos.thumbs, nil
}

// FilePhoto — фото строки sourceRow сохранённого файла (байты как в Excel или как загрузили); у строки фото нет — nil без ошибки.
func (s *Service) FilePhoto(ctx context.Context, id int64, sourceRow int) ([]byte, error) {
	photos, err := s.filePhotos(ctx, id)
	if err != nil {
		return nil, err
	}
	return photos.photos[sourceRow], nil
}

// filePhotos — фото файла из кэша или из исходника, у добавленных строк — загруженные (addedPhotos). Исходник (кроме «нет
// объекта») или загруженное фото не скачались — без них и в кэш не попадает: следующий запрос попробует снова. Кэш верен,
// пока у файла тот же лист и те же добавленные строки с теми же фото: сбрасывать его при их изменении не нужно.
// ponytail: добавили строку или загрузили фото — исходник читается заново; хранить фото Excel отдельно от загруженных, если
// это станет заметно.
// ponytail: кэш в памяти одного экземпляра backend, filePhotoCache файлов целиком: у каждого фото Excel (почти весь его вес,
// до 200 МБ) и загруженные к добавленным строкам (уменьшены при загрузке, storedJPEG, — обычно меньше 1 МБ каждое);
// ограничивать по байтам или держать на диске, если памяти станет мало.
func (s *Service) filePhotos(ctx context.Context, id int64) (*filePhotos, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	rows, err := fileRows(file)
	if err != nil {
		return nil, err
	}
	added := ""
	for _, row := range rows {
		if row.Added {
			added += fmt.Sprintf("%d:%s ", row.SourceRow, row.Photo)
		}
	}
	s.photoMu.Lock()
	for _, cached := range s.photos {
		if cached.id == id && cached.sheet == file.Sheet && cached.added == added {
			s.photoMu.Unlock()
			return cached, nil
		}
	}
	s.photoMu.Unlock()

	loaded := &filePhotos{id: id, sheet: file.Sheet, added: added, thumbs: map[string]string{}}
	complete := true
	if file.SourceKey != "" {
		source, size, release, err := s.sources.MarkingSourceFile(ctx, file.SourceKey)
		if err != nil && !errors.Is(err, photostore.ErrNotFound) {
			log.Printf("marking file %d: source not read, no photos: %v", id, err)
			complete = false
		}
		if err == nil {
			loaded.photos = Photos(source, size, file.Name, file.Sheet)
			release()
		}
	}
	uploaded, ok := s.addedPhotos(ctx, id, rows)
	loaded.photos = withAdded(loaded.photos, uploaded)
	for row, photo := range loaded.photos {
		// Огромную картинку не декодируем (память), как photoURLs: превью у строки нет, фото по щелчку — есть.
		config, _, err := image.DecodeConfig(bytes.NewReader(photo))
		if err != nil || int64(config.Width)*int64(config.Height) > photoMaxPixels {
			continue
		}
		if thumb := decisions.ImageThumb(photo, filePhotoThumb, filePhotoQuality); thumb != "" {
			loaded.thumbs[strconv.Itoa(row)] = thumb
		}
	}
	if !complete || !ok {
		return loaded, nil
	}
	s.photoMu.Lock()
	defer s.photoMu.Unlock()
	s.photos = slices.DeleteFunc(s.photos, func(p *filePhotos) bool { return p.id == id })
	if len(s.photos) >= filePhotoCache {
		s.photos = slices.Delete(s.photos, 0, 1) // самый старый
	}
	s.photos = append(s.photos, loaded)
	return loaded, nil
}
