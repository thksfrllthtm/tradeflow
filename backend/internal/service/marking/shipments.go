package marking

// Склад клиента и передачи кодов карго: заказ заканчивается выдачей кодов клиенту, дальше клиент отправляет
// коды своих строк карго (CreateShipment), карго принимает или отклоняет передачу по строкам (отклонённая строка
// возвращает коды на склад, принятая с недостачей — коды не приехавших коробок).

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/xuri/excelize/v2"
)

// maxShipmentItems — позиций (строк заказов) в одной передаче.
const maxShipmentItems = MaxRows

// ShippedRowsMessage — ответ 409, когда изменение удалило бы коды, переданные карго.
const ShippedRowsMessage = "Часть кодов заказа уже отправлена: менять статус этих строк, удалять их, менять лист или удалять заказ нельзя"

// Stock — склад клиента clientID (repository.MarkingStock: свободные коды открытых ему заказов и коды в передачах, в том
// числе у заказов, уже закрытых) с наименованием, артикулом и размерным рядом строк из таблиц заказов
// (repository.MarkingStockCells — только эти значения, не таблицы целиком); строки, которой в таблице уже нет, — без них.
func (s *Service) Stock(ctx context.Context, clientID int64) ([]repository.MarkingStockRow, error) {
	stock, err := s.files.MarkingStock(ctx, clientID)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for i, row := range stock {
		if i == 0 || stock[i-1].FileID != row.FileID {
			ids = append(ids, row.FileID)
		}
	}
	cells, err := s.stockCells(ctx, ids)
	if err != nil {
		return nil, err
	}
	for i := range stock {
		row := cells[shipmentItemKey{stock[i].FileID, stock[i].SourceRow}]
		stock[i].Name, stock[i].Article, stock[i].Sizes = row.Name, row.Article, row.Sizes
	}
	return stock, nil
}

// stockCells — ячейки строк заказов ids для склада (repository.MarkingStockCells: наименование, артикул, размерный
// ряд) по заказу и строке.
func (s *Service) stockCells(ctx context.Context, ids []int64) (map[shipmentItemKey]repository.MarkingStockCells, error) {
	list, err := s.files.MarkingStockCells(ctx, ids, nameField)
	if err != nil {
		return nil, err
	}
	cells := make(map[shipmentItemKey]repository.MarkingStockCells, len(list))
	for _, row := range list {
		cells[shipmentItemKey{row.FileID, row.SourceRow}] = row
	}
	return cells, nil
}

// rowsBySource — строки таблицы файла по номеру строки (fileRows).
func rowsBySource(file repository.MarkingFile) (map[int]Row, error) {
	rows, err := fileRows(file)
	if err != nil {
		return nil, err
	}
	bySource := make(map[int]Row, len(rows))
	for _, row := range rows {
		bySource[row.SourceRow] = row
	}
	return bySource, nil
}

// Cargos — кому клиент может отправить коды: действующие карго по имени.
func (s *Service) Cargos(ctx context.Context) ([]repository.MarkingCargo, error) {
	return s.files.MarkingCargos(ctx)
}

// errProcessedOrder — импортёр ведёт заказ, который создал не он: он его только обрабатывает.
const errProcessedOrder = "Этот заказ вы только обрабатываете: действия с его кодами вам недоступны"

// ActingClient — от чьего имени (id клиента) пользователь userID с ролью role отмечает «Коды нанесены» и отправляет
// логистике коды заказов fileIDs. Клиент и поставщик — всегда он сам, без запроса: заказ проверяет само действие по
// владельцу кодов (MarkingFile.HolderID). Сотрудник — «за клиента»: заказ создал сотрудник, коды ведёт клиент заказа, а
// войти сам он не может (ClientNoLogin); действует администратор или автор заказа. Импортёр, за которым закреплён чужой
// отправленный заказ, его только обрабатывает: с кодами не действует (ForbiddenError). Заказа нет или он чужой —
// repository.ErrNotFound; свой, но действовать за клиента нельзя (он входит
// сам, маркировки ему ещё не открыты), — ForbiddenError; заказов нет, слишком много или клиенты у них разные — ошибка
// проверки. Импортёр в заказе, который создал он сам, действует и за клиента, который входит: товар и коды у импортёра (клиент
// тоже может, дважды те же коды не уйдут). Вызывать до lockClient: замок — по id клиента.
func (s *Service) ActingClient(ctx context.Context, userID int64, role string, fileIDs []int64) (int64, error) {
	if repository.OrderAuthorRole(role) {
		return userID, nil
	}
	ids := slices.Compact(slices.Sorted(slices.Values(fileIDs)))
	switch {
	case len(ids) == 0:
		return 0, &service.ValidationError{Field: "items", Message: "Выберите строки"}
	case len(ids) > maxShipmentItems:
		return 0, &service.ValidationError{Field: "items", Message: fmt.Sprintf("Слишком много строк за раз: больше %d", maxShipmentItems)}
	}
	var client int64
	for _, id := range ids {
		access, err := s.files.MarkingFileAccess(ctx, id)
		if err != nil {
			return 0, err
		}
		leads := role == repository.RoleImporter && access.Sent && access.Assignee != nil && *access.Assignee == userID
		switch {
		case role != repository.RoleAdmin && access.Owner != userID && !leads:
			return 0, repository.ErrNotFound
		case repository.OrderAuthorRole(access.OwnerRole) || !access.ClientNoLogin && !(role == repository.RoleImporter && access.Owner == userID):
			owner := "клиент"
			if access.OwnerRole == repository.RoleSupplier {
				owner = "поставщик"
			}
			return 0, &ForbiddenError{Message: "Коды этого заказа отмечает и отправляет логистике сам " + owner}
		case role != repository.RoleAdmin && access.Owner != userID: // сюда доходит только импортёр, который ведёт чужой заказ
			return 0, &ForbiddenError{Message: errProcessedOrder}
		case access.Holder == nil:
			return 0, &ForbiddenError{Message: "Маркировки ещё не открыты: у каждой строки должна быть маркировка или отказ"}
		case client != 0 && *access.Holder != client:
			return 0, &service.ValidationError{Field: "items", Message: "Заказы разных клиентов отправьте разными накладными"}
		}
		client = *access.Holder
	}
	return client, nil
}

// WaybillUser — от чьего имени пользователь userID с ролью role смотрит накладную передачи id (ShipmentWaybillXLSX): клиент,
// поставщик и логист — он сам; администратор — отправитель; другой сотрудник — отправитель, если действует за него
// (ActingClient) по всем ещё существующим заказам накладной: в файле — коды их всех, а у удалённого заказа кодов нет
// (заказ с кодами в передаче не удалить). Иначе — ошибки ActingClient; нет передачи или ни одного её заказа —
// repository.ErrNotFound.
func (s *Service) WaybillUser(ctx context.Context, id, userID int64, role string) (int64, error) {
	if repository.OrderAuthorRole(role) || role == repository.RoleCargo {
		return userID, nil
	}
	shipment, err := s.files.MarkingShipment(ctx, id)
	if err != nil {
		return 0, err
	}
	if role == repository.RoleAdmin {
		return shipment.ClientID, nil
	}
	items, err := shipmentItems(shipment)
	if err != nil {
		return 0, fmt.Errorf("read marking shipment items: %w", err)
	}
	files := map[int64]bool{}
	for _, item := range items {
		files[item.FileID] = true
	}
	var ids []int64
	for file := range files {
		// ErrNotFound здесь — заказа нет; у чужого заказа ошибки нет, на нём откажет ActingClient.
		switch _, err := s.files.MarkingFileAccess(ctx, file); {
		case err == nil:
			ids = append(ids, file)
		case !errors.Is(err, repository.ErrNotFound):
			return 0, err
		}
	}
	if len(ids) == 0 {
		return 0, repository.ErrNotFound
	}
	client, err := s.ActingClient(ctx, userID, role, ids)
	if err == nil && client != shipment.ClientID {
		err = repository.ErrNotFound
	}
	return client, err
}

// shipmentRequestKey — ключ запроса передачи: 1–64 латинских букв, цифр, «_» и «-».
var shipmentRequestKey = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// errShipmentRequestKey — ключ запроса не по формату shipmentRequestKey.
var errShipmentRequestKey = &service.ValidationError{Field: "requestKey", Message: "Неверный ключ запроса: обновите страницу"}

// errShipmentKeyUsed — ключ запроса уже у передачи с другим содержимым.
var errShipmentKeyUsed = &ConflictError{Message: "Этот запрос уже использован для другой передачи: обновите страницу"}

// shipmentItemKey — позиция передачи: заказ и строка.
type shipmentItemKey struct {
	file int64
	row  int
}

// CreateShipment — клиент clientID отправляет карго cargoID коды строк своих заказов (MarkingFile.HolderID — и созданных для
// него сотрудником): items — FileID, SourceRow, Count
// (остальные поля заполняются из заказа, присланные не используются). requestKey — ключ запроса от страницы (nil — без
// ключа; не по формату shipmentRequestKey — ошибка проверки): передача клиента с этим ключом уже есть — она и
// возвращается (created false), до всех остальных проверок (повтор после обрыва связи или двойного нажатия, даже если
// кодов уже нет, заказ закрыли или карго отключили), но только с тем же содержимым — иначе ConflictError. Карго нет, не
// карго или заблокирован, позиций нет или слишком много, count < 1, строка повторяется — ошибка проверки; заказа нет
// или он чужой — repository.ErrNotFound; у строки нет отметки «Коды нанесены» (Row.Applied, строки нет в таблице — тоже) —
// ошибка проверки; маркировки заказа клиенту не открыты или свободных кодов строки меньше count —
// ConflictError (при нехватке — Short по всем таким позициям), ничего не записано. created — передача создана сейчас.
// Передача — в виде для клиента (clientShipment). Отправки клиента идут по одной (lockClient) — с первой проверки до
// ответа: ShipmentByKey дожидается идущей. direct — без логистики, сразу в приёмку импортёра cargoID
// (repository.CreateMarkingDirectShipment): это он сам, проверяет вызывающий; остальные правила те же.
func (s *Service) CreateShipment(ctx context.Context, clientID, cargoID int64, direct bool, requestKey *string, items []repository.MarkingShipmentItem) (shipment repository.MarkingShipment, created bool, err error) {
	// Все пути ответа (создание, повтор по ключу, одновременный повтор) — через clientShipment; проверки внутри видят
	// настоящий cargo_id.
	defer func() { shipment = clientShipment(shipment) }()
	unlock, err := s.lockClient(ctx, clientID)
	if err != nil {
		return repository.MarkingShipment{}, false, err
	}
	defer unlock()
	key := ""
	if requestKey != nil {
		if !shipmentRequestKey.MatchString(*requestKey) {
			return repository.MarkingShipment{}, false, errShipmentRequestKey
		}
		key = *requestKey
		if shipment, found, err := s.repeatedShipment(ctx, clientID, cargoID, key, items); found || err != nil {
			return shipment, false, err
		}
	}
	role, create := repository.RoleCargo, s.files.CreateMarkingShipment
	if direct {
		role, create = repository.RoleImporter, s.files.CreateMarkingDirectShipment
	}
	cargo, err := s.files.UserByID(ctx, cargoID)
	switch {
	case errors.Is(err, repository.ErrNotFound) || err == nil && (cargo.Role != role || cargo.DisabledAt != nil):
		return repository.MarkingShipment{}, false, &service.ValidationError{Field: "cargoId", Message: "Выберите логистику"}
	case err != nil:
		return repository.MarkingShipment{}, false, err
	}
	if err := s.shipmentSnapshot(ctx, clientID, items); err != nil {
		return repository.MarkingShipment{}, false, err
	}
	id, err := create(ctx, clientID, cargoID, key, items)
	var short *repository.MarkingStockShortError
	switch {
	case errors.Is(err, repository.ErrMarkingCargoGone) || errors.Is(err, repository.ErrMarkingImporterGone):
		// Получателя отключили, удалили или сменили ему роль после проверки выше.
		return repository.MarkingShipment{}, false, &service.ValidationError{Field: "cargoId", Message: "Выберите логистику"}
	case errors.As(err, &short):
		return repository.MarkingShipment{}, false, &ConflictError{Message: "На складе меньше кодов, чем вы отправляете", Short: short.Short}
	case errors.Is(err, repository.ErrMarkingShipmentKeyTaken):
		// Одновременный запрос с тем же ключом успел первым: его передача — ответ и на этот.
		shipment, found, err := s.repeatedShipment(ctx, clientID, cargoID, key, items)
		if err == nil && !found {
			err = repository.ErrMarkingShipmentKeyTaken
		}
		return shipment, false, err
	case err != nil:
		return repository.MarkingShipment{}, false, err
	}
	s.markSender(ctx, id, clientID)
	shipment, err = s.files.MarkingShipment(ctx, id)
	if err == nil && !direct {
		s.notifyCargo(ctx, NoticeCargoBillSent, "Вам отправили накладную № %d", shipment)
	}
	return shipment, err == nil, err
}

// shipmentSnapshot — проверка позиций передачи клиента clientID карго (отправка и досылка) и снимок из заказа: ошибки
// checkShipmentItems; заказа нет или он чужой — repository.ErrNotFound; маркировки заказа клиенту не открыты —
// ConflictError; у строки нет отметки «Коды нанесены» (Row.Applied, строки нет в таблице — тоже) — ошибка проверки.
// Каждой позиции — FileName, Name, Article, Sizes из заказа (присланные не используются).
func (s *Service) shipmentSnapshot(ctx context.Context, clientID int64, items []repository.MarkingShipmentItem) error {
	if err := checkShipmentItems(items); err != nil {
		return err
	}
	type order struct {
		name string
		rows map[int]Row
	}
	orders := map[int64]order{}
	for i := range items {
		item := &items[i]
		o, ok := orders[item.FileID]
		if !ok {
			file, err := s.files.MarkingFile(ctx, item.FileID)
			if err != nil {
				return err
			}
			if file.HolderID == nil || *file.HolderID != clientID {
				return repository.ErrNotFound
			}
			if file.MarksOpenedAt == nil {
				return &ConflictError{Message: "Маркировки заказа «" + file.Name + "» ещё не открыты: обновите страницу"}
			}
			rows, err := rowsBySource(file)
			if err != nil {
				return err
			}
			o = order{name: file.Name, rows: rows}
			orders[item.FileID] = o
		}
		row := o.rows[item.SourceRow]
		if !row.Applied {
			label := row.Cells["article"].Value
			if label == "" {
				label = strconv.Itoa(item.SourceRow)
			}
			return &service.ValidationError{Field: "items", Message: "Строка «" + label + "» заказа «" + o.name + "»: сначала нанесите коды"}
		}
		item.FileName, item.Name, item.Article, item.Sizes = o.name, row.Cells[nameField].Value, row.Cells["article"].Value, row.Cells["sizes"].Value
	}
	return nil
}

// AddShipmentItems — клиент clientID досылает коды строк своих заказов (items — FileID, SourceRow, Count; проверки и
// снимок — как при отправке, shipmentSnapshot) в свою ждущую приёмки передачу id (repository.AddMarkingShipmentItems):
// ждущей строке — плюс count, новая — в конец. Передачи нет или чужая — repository.ErrNotFound; передача или строка в
// ней уже решена, кодов меньше count (Short по всем таким позициям) — ConflictError; ничего не записано. Передача — в
// виде для клиента (clientShipment). Идёт в очереди отправок клиента (lockClient).
// ponytail: без ключа повтора — повтор запроса после обрыва связи добавит количество дважды; лишнее клиент убирает
// отзывом. Ключ запроса, как у CreateShipment, если это станет проблемой.
func (s *Service) AddShipmentItems(ctx context.Context, id, clientID int64, items []repository.MarkingShipmentItem) (repository.MarkingShipment, error) {
	unlock, err := s.lockClient(ctx, clientID)
	if err != nil {
		return repository.MarkingShipment{}, err
	}
	defer unlock()
	if err := s.shipmentSnapshot(ctx, clientID, items); err != nil {
		return repository.MarkingShipment{}, err
	}
	err = s.files.AddMarkingShipmentItems(ctx, id, clientID, items)
	var short *repository.MarkingStockShortError
	switch {
	case errors.Is(err, repository.ErrMarkingShipmentDecided):
		return repository.MarkingShipment{}, &ConflictError{Message: "Накладную уже приняли или отклонили: отправьте новой накладной"}
	case errors.Is(err, repository.ErrMarkingShipmentRowDecided):
		return repository.MarkingShipment{}, &ConflictError{Message: "Строка в этой накладной уже принята или отклонена: остаток отправьте новой накладной"}
	case errors.As(err, &short):
		return repository.MarkingShipment{}, &ConflictError{Message: "На складе меньше кодов, чем вы отправляете", Short: short.Short}
	case err != nil:
		return repository.MarkingShipment{}, err
	}
	shipment, err := s.files.MarkingShipment(ctx, id)
	if err == nil {
		s.notifyCargo(ctx, NoticeCargoBillAdded, "В накладную № %d дослали строки", shipment)
	}
	return clientShipment(shipment), err
}

// RecallShipmentRows — клиент clientID убирает ждущие строки rows из своей ждущей приёмки передачи id
// (repository.RecallMarkingShipmentRows): их коды — снова на складе. rows пуст или строки нет в передаче — ошибка
// проверки; передача или строка уже решена — ConflictError; нет или чужая — repository.ErrNotFound; ничего не изменено.
// Строк не осталось — передача удалена: deleted, передача пустая; иначе — передача в виде для клиента (clientShipment).
func (s *Service) RecallShipmentRows(ctx context.Context, id, clientID int64, rows []repository.MarkingShipmentRow) (shipment repository.MarkingShipment, deleted bool, err error) {
	if len(rows) == 0 {
		return repository.MarkingShipment{}, false, &service.ValidationError{Field: "rows", Message: "Выберите строки накладной"}
	}
	before := s.noticeShipment(ctx, id)
	deleted, err = s.files.RecallMarkingShipmentRows(ctx, id, clientID, rows)
	switch {
	case errors.Is(err, repository.ErrMarkingShipmentRowMissing):
		return repository.MarkingShipment{}, false, &service.ValidationError{Field: "rows", Message: "Такой строки нет в накладной: обновите страницу"}
	case errors.Is(err, repository.ErrMarkingShipmentRowDecided):
		return repository.MarkingShipment{}, false, &ConflictError{Message: "Логист уже принял или отклонил эту строку: обновите страницу"}
	case errors.Is(err, repository.ErrMarkingShipmentDecided):
		return repository.MarkingShipment{}, false, &ConflictError{Message: "Накладную уже приняли или отклонили: обновите страницу"}
	case err != nil:
		return repository.MarkingShipment{}, false, err
	case deleted:
		// Накладной больше нет — ссылки на неё тоже.
		s.readBill(ctx, before.CargoID, id, NoticeCargoBillSent, NoticeCargoBillAdded)
		s.notify(ctx, clientID, toCargo, repository.MarkingNotification{Kind: NoticeCargoBillRecalled,
			Title: fmt.Sprintf("Накладную № %d отозвали", id), Detail: before.ClientName}, before.CargoID)
		return repository.MarkingShipment{}, true, nil
	}
	s.notifyCargo(ctx, NoticeCargoBillRecalled, "Из накладной № %d отозвали строки", before)
	shipment, err = s.files.MarkingShipment(ctx, id)
	if err == nil {
		s.readDecidedCargoBill(ctx, shipment) // остальные строки логист мог решить раньше: ждущих больше нет
	}
	return clientShipment(shipment), false, err
}

// checkShipmentItems — проверка позиций передачи (клиента карго и карго импортёру): позиций нет или больше
// maxShipmentItems, count < 1, строка заказа повторяется, кодов в сумме больше maxRequestMarks — ошибка проверки.
func checkShipmentItems(items []repository.MarkingShipmentItem) error {
	switch {
	case len(items) == 0:
		return &service.ValidationError{Field: "items", Message: "Выберите строки для передачи"}
	case len(items) > maxShipmentItems:
		return &service.ValidationError{Field: "items", Message: fmt.Sprintf("Слишком много строк за раз: больше %d", maxShipmentItems)}
	}
	seen := make(map[shipmentItemKey]bool, len(items))
	total := 0
	for _, item := range items {
		switch {
		case item.Count < 1:
			return &service.ValidationError{Field: "items", Message: fmt.Sprintf("Строка %d: укажите, сколько кодов отправить", item.SourceRow)}
		case seen[shipmentItemKey{item.FileID, item.SourceRow}]:
			return &service.ValidationError{Field: "items", Message: fmt.Sprintf("Строка %d повторяется", item.SourceRow)}
		}
		seen[shipmentItemKey{item.FileID, item.SourceRow}] = true
		// Сумма — по шагам: огромный count не переполнит её до проверки.
		if total += min(item.Count, maxRequestMarks+1); total > maxRequestMarks {
			return &service.ValidationError{Field: "items", Message: fmt.Sprintf("Слишком много кодов за раз: больше %d", maxRequestMarks)}
		}
	}
	return nil
}

// lockClient — замок отправки клиента clientID: ждёт, пока закончится идущая отправка этого клиента (другие клиенты не
// ждут), отменённый ctx — ctx.Err(). unlock — снять замок (defer сразу после захвата). Внутри замка его не брать
// (repeatedShipment не берёт) — иначе взаимная блокировка. Отправки карго импортёру (CreateImporterShipment) берут его по
// id карго, операции импортёра (CreateImporterOperation) — по id импортёра: сотрудник в одной роли, клиентов, карго и
// импортёров с одним id не бывает.
// ponytail: замок в памяти — только для окна от входа в CreateShipment до транзакции внутри одного экземпляра; между
// экземплярами (деплой, когда старый и новый контейнер работают вместе) очередь держит advisory-замок клиента в БД
// (repository.lockMarkingShipmentClient в CreateMarkingShipment и MarkingShipmentByKey). Каналы клиентов не удаляются:
// по одному на клиента, их немного.
func (s *Service) lockClient(ctx context.Context, clientID int64) (unlock func(), err error) {
	lock, _ := s.shipmentLocks.LoadOrStore(clientID, make(chan struct{}, 1))
	ch := lock.(chan struct{})
	select {
	case ch <- struct{}{}:
		return func() { <-ch }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// ShipmentByKey — передача клиента clientID с ключом запроса key (в виде для клиента, clientShipment): так страница
// после обрыва связи узнаёт, создана ли передача. Ключ не по формату — ошибка проверки; у клиента такой нет (в том
// числе ключ чужой передачи) — repository.ErrNotFound. Сначала дожидается идущей отправки клиента (lockClient), поэтому
// «нет» не значит «ещё создаётся».
func (s *Service) ShipmentByKey(ctx context.Context, clientID int64, key string) (repository.MarkingShipment, error) {
	if !shipmentRequestKey.MatchString(key) {
		return repository.MarkingShipment{}, errShipmentRequestKey
	}
	unlock, err := s.lockClient(ctx, clientID)
	if err != nil {
		return repository.MarkingShipment{}, err
	}
	defer unlock()
	shipment, err := s.files.MarkingShipmentByKey(ctx, clientID, key)
	if err != nil {
		return repository.MarkingShipment{}, err
	}
	return clientShipment(shipment), nil
}

// repeatedShipment — передача клиента clientID с ключом запроса key: нет — found false; есть, но содержимое другое
// (карго, набор строк или количество; порядок позиций не важен) — ConflictError. Карго удалённого карго (cargo_id —
// наследник) не сравнивается: прежний id не сохранился.
func (s *Service) repeatedShipment(ctx context.Context, clientID, cargoID int64, key string, items []repository.MarkingShipmentItem) (repository.MarkingShipment, bool, error) {
	shipment, err := s.files.MarkingShipmentByKey(ctx, clientID, key)
	if errors.Is(err, repository.ErrNotFound) {
		return repository.MarkingShipment{}, false, nil
	}
	if err != nil {
		return repository.MarkingShipment{}, false, err
	}
	same, err := sameShipmentItems(shipment.Items, items)
	if err != nil {
		return repository.MarkingShipment{}, false, err
	}
	if !same || !shipment.CargoDeleted && shipment.CargoID != cargoID {
		return repository.MarkingShipment{}, false, errShipmentKeyUsed
	}
	return shipment, true, nil
}

// sameShipmentItems — тот же ли набор позиций в снимке передачи stored, что в items: те же строки заказов с тем же
// count, порядок не важен.
func sameShipmentItems(stored repository.JSON, items []repository.MarkingShipmentItem) (bool, error) {
	var list []repository.MarkingShipmentItem
	if err := json.Unmarshal(stored, &list); err != nil {
		return false, err
	}
	counts := make(map[shipmentItemKey]int, len(list))
	for _, item := range list {
		counts[shipmentItemKey{item.FileID, item.SourceRow}] = item.Count
	}
	same := len(items) == len(list)
	for _, item := range items {
		k := shipmentItemKey{item.FileID, item.SourceRow}
		// Строка в запросе дважды — удаление из counts не даст ей совпасть во второй раз.
		if count, ok := counts[k]; !ok || count != item.Count {
			same = false
		}
		delete(counts, k)
	}
	return same, nil
}

// Shipments — передачи клиента userID (в виде для клиента, clientShipment), а при cargo — адресованные карго userID,
// с кодом коробок и клиентом заказа у позиций (cargoShipmentItems); новые сверху, у карго сначала ждущие приёмки.
func (s *Service) Shipments(ctx context.Context, userID int64, cargo bool) ([]repository.MarkingShipment, error) {
	shipments, err := s.files.MarkingShipments(ctx, userID, cargo)
	if err != nil {
		return nil, err
	}
	if cargo {
		return shipments, s.cargoShipmentItems(ctx, shipments)
	}
	for i := range shipments {
		shipments[i] = clientShipment(shipments[i])
	}
	return shipments, nil
}

// cargoShipmentItem — позиция передачи в списке логиста: BoxCode — код коробок строки (rowBox), OrderClient — клиент
// заказа, как в списке заказов; у отклонённой позиции — "": заказ логисту уже закрыт. Только для ответа: в снимке
// передачи их нет.
type cargoShipmentItem struct {
	repository.MarkingShipmentItem
	BoxCode     string `json:"boxCode"`
	OrderClient string `json:"orderClient"`
}

// cargoShipmentItems — дополняет позиции передач shipments (с решением по строке, shipmentItems), на месте, до
// cargoShipmentItem; заказа или строки уже нет — "".
func (s *Service) cargoShipmentItems(ctx context.Context, shipments []repository.MarkingShipment) error {
	lists := make([][]cargoShipmentItem, len(shipments))
	var ids []int64
	for i, shipment := range shipments {
		items, err := shipmentItems(shipment)
		if err != nil {
			return fmt.Errorf("read marking shipment items: %w", err)
		}
		lists[i] = make([]cargoShipmentItem, len(items))
		for j, item := range items {
			lists[i][j].MarkingShipmentItem = item
			ids = append(ids, item.FileID)
		}
	}
	slices.Sort(ids)
	orders, err := s.files.MarkingOrderBoxes(ctx, slices.Compact(ids))
	if err != nil {
		return err
	}
	clients, boxes := map[int64]string{}, make(map[shipmentItemKey]string, len(orders))
	for _, row := range orders {
		clients[row.FileID] = row.ClientName
		boxes[shipmentItemKey{row.FileID, row.SourceRow}] = rowBox(Row{BoxNo: row.BoxNo, Cells: map[string]Cell{"boxes": {Value: row.Boxes}}})
	}
	for i, items := range lists {
		for j := range items {
			item := &items[j]
			item.BoxCode = boxes[shipmentItemKey{item.FileID, item.SourceRow}]
			if item.Status != repository.MarkingShipmentRejected {
				item.OrderClient = clients[item.FileID]
			}
		}
		if shipments[i].Items, err = json.Marshal(items); err != nil {
			return fmt.Errorf("encode marking shipment items: %w", err)
		}
	}
	return nil
}

// FileShipments — передачи со строками заказа id, новые сверху, с отклонёнными: администратору (clientID 0) — все,
// действующему за клиента (ActingClient) — только передачи этого клиента clientID; в виде OrderShipment. Заказа нет —
// repository.ErrNotFound.
func (s *Service) FileShipments(ctx context.Context, id, clientID int64) ([]repository.MarkingShipment, error) {
	if _, err := s.files.MarkingFileCheckState(ctx, id); err != nil {
		return nil, err
	}
	shipments, err := s.files.MarkingFileShipments(ctx, id)
	if err != nil {
		return nil, err
	}
	if clientID != 0 {
		shipments = slices.DeleteFunc(shipments, func(shipment repository.MarkingShipment) bool { return shipment.ClientID != clientID })
	}
	for i := range shipments {
		if shipments[i], err = OrderShipment(shipments[i], []int64{id}); err != nil {
			return nil, err
		}
	}
	return shipments, nil
}

// OrderShipment — передача для сотрудника: в том же виде, что клиенту (clientShipment), но items — только позиции заказов
// files (в передаче клиента могут быть и заказы других сотрудников), codeCount — их коды.
func OrderShipment(shipment repository.MarkingShipment, files []int64) (repository.MarkingShipment, error) {
	all, err := shipmentItems(shipment)
	if err != nil {
		return repository.MarkingShipment{}, fmt.Errorf("read marking shipment items: %w", err)
	}
	items, count := []repository.MarkingShipmentItem{}, 0
	for _, item := range all {
		if slices.Contains(files, item.FileID) {
			items = append(items, item)
			count += item.Count
		}
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		return repository.MarkingShipment{}, fmt.Errorf("encode marking shipment items: %w", err)
	}
	shipment = clientShipment(shipment)
	shipment.Items, shipment.CodeCount = encoded, count
	return shipment, nil
}

// clientShipment — передача для ответа клиенту: у удалённого карго (CargoDeleted) cargo_id — администратор-наследник,
// его id клиенту не отдаётся (0; имя — сохранённое имя удалённого карго, уже в запросе); у передачи без логистики (DirectID)
// логиста нет — тоже 0. Только для ответа: проверки
// работают с настоящим cargo_id.
func clientShipment(shipment repository.MarkingShipment) repository.MarkingShipment {
	if shipment.CargoDeleted || shipment.DirectID != nil {
		shipment.CargoID = 0
	}
	return shipment
}

// errShipmentDecided — передачу уже приняли или отклонили.
var errShipmentDecided = &ConflictError{Message: "Передачу уже приняли или отклонили: обновите страницу"}

// AcceptRow — строка приёмки передачи карго: MissingBoxes — коды коробок строки, которые не приехали (пусто — строка
// приехала целиком).
type AcceptRow struct {
	repository.MarkingShipmentRow
	MissingBoxes []string `json:"missingBoxes"`
}

// AcceptShipment — карго cargoID принимает строки rows адресованной ему передачи id (пусто — все ещё ждущие): их коды
// у карго, а коды не приехавших коробок (MissingBoxes) возвращаются на склад клиента с причиной note (обязательна, если
// они есть; до maxStageNote знаков; иначе не используется). Нет или чужая — repository.ErrNotFound; строки или коробки
// нет в передаче, не приехали все коробки строки — ошибка проверки; передача или строка уже решена, количество строки не
// то, что видел карго (Count) — ConflictError. Возвращает передачу.
func (s *Service) AcceptShipment(ctx context.Context, id, cargoID int64, rows []AcceptRow, note string) (repository.MarkingShipment, error) {
	keys := make([]repository.MarkingShipmentRow, len(rows))
	var missing []repository.MarkingShipmentMissing
	for i, row := range rows {
		keys[i] = row.MarkingShipmentRow
		if len(row.MissingBoxes) > 0 {
			missing = append(missing, repository.MarkingShipmentMissing{FileID: row.FileID, SourceRow: row.SourceRow, Boxes: row.MissingBoxes})
		}
	}
	if len(missing) == 0 {
		return s.decideShipment(ctx, id, cargoID, keys, true, "")
	}
	note, err := requiredNote(note, "Укажите причину: что не приехало")
	if err != nil {
		return repository.MarkingShipment{}, err
	}
	if err = s.shipmentMissing(ctx, id, cargoID, keys, missing); err == nil {
		err = s.files.AcceptMarkingShipmentMissing(ctx, id, cargoID, keys, missing, note)
	}
	if err != nil {
		return repository.MarkingShipment{}, shipmentDecisionError(err)
	}
	shipment, err := s.files.MarkingShipment(ctx, id)
	if err == nil {
		s.readDecidedCargoBill(ctx, shipment)
		s.notifySender(ctx, cargoID, NoticeCargoBillAccepted, "Логистика приняла коды по накладной № %d — с недостачей", note, nil, shipment, keys)
	}
	return shipment, err
}

// shipmentMissing — недостача missing строк rows передачи id карго cargoID: коробки — в коды (missingCodes, на месте),
// Count строк rows — количество из передачи, прочитанной здесь: изменится до записи — репозиторий откажет. Передача и
// строки проверяются до коробок (ошибки — repository, как у решения): чужая — ErrNotFound без подробностей о её
// коробках. Не приехали все коробки строки — ошибка проверки.
func (s *Service) shipmentMissing(ctx context.Context, id, cargoID int64, rows []repository.MarkingShipmentRow, missing []repository.MarkingShipmentMissing) error {
	shipment, err := s.files.MarkingShipment(ctx, id)
	switch {
	case err != nil:
		return err
	case shipment.CargoID != cargoID:
		return repository.ErrNotFound
	case shipment.Status != repository.MarkingShipmentSent:
		return repository.ErrMarkingShipmentDecided
	}
	items, err := shipmentItems(shipment)
	if err != nil {
		return err
	}
	byKey := make(map[shipmentItemKey]repository.MarkingShipmentItem, len(items))
	for _, item := range items {
		byKey[shipmentItemKey{item.FileID, item.SourceRow}] = item
	}
	for i := range rows {
		item, ok := byKey[shipmentItemKey{rows[i].FileID, rows[i].SourceRow}]
		switch {
		case !ok:
			return repository.ErrMarkingShipmentRowMissing
		case !item.Waiting():
			return repository.ErrMarkingShipmentRowDecided
		case rows[i].Count > 0 && rows[i].Count != item.Count:
			return repository.ErrMarkingShipmentRowChanged
		}
		rows[i].Count = item.Count
	}
	codes, err := s.files.MarkingShipmentCodes(ctx, id)
	if err != nil {
		return err
	}
	if err := s.missingCodes(ctx, codes, missing); err != nil {
		return err
	}
	for _, m := range missing {
		if len(m.Codes) >= byKey[shipmentItemKey{m.FileID, m.SourceRow}].Count {
			return &service.ValidationError{Field: "rows", Message: "Не приехала ни одна коробка строки: отклоните её"}
		}
	}
	return nil
}

// requiredNote — причина note без пробелов по краям: пустая — ошибка проверки с текстом empty, длиннее maxStageNote
// знаков — тоже ошибка проверки.
func requiredNote(note, empty string) (string, error) {
	note = strings.TrimSpace(note)
	switch {
	case note == "":
		return "", &service.ValidationError{Field: "note", Message: empty}
	case utf8.RuneCountInString(note) > maxStageNote:
		return "", &service.ValidationError{Field: "note", Message: fmt.Sprintf("Причина длиннее %d знаков", maxStageNote)}
	}
	return note, nil
}

// RejectShipment — карго cargoID отклоняет строки rows адресованной ему передачи id (пусто — все ещё ждущие) с причиной
// note (обязательна, до maxStageNote знаков): их коды возвращаются на склад клиента. Ошибки — как AcceptShipment.
// Возвращает передачу.
func (s *Service) RejectShipment(ctx context.Context, id, cargoID int64, rows []repository.MarkingShipmentRow, note string) (repository.MarkingShipment, error) {
	note, err := requiredNote(note, "Укажите причину отклонения")
	if err != nil {
		return repository.MarkingShipment{}, err
	}
	return s.decideShipment(ctx, id, cargoID, rows, false, note)
}

// decideShipment — решение карго по строкам передачи (repository.DecideMarkingShipmentRows) с ошибками для ответа.
func (s *Service) decideShipment(ctx context.Context, id, cargoID int64, rows []repository.MarkingShipmentRow, accept bool, note string) (repository.MarkingShipment, error) {
	if err := s.files.DecideMarkingShipmentRows(ctx, id, cargoID, rows, accept, note); err != nil {
		return repository.MarkingShipment{}, shipmentDecisionError(err)
	}
	shipment, err := s.files.MarkingShipment(ctx, id)
	if err == nil {
		s.readDecidedCargoBill(ctx, shipment)
		if accept {
			s.notifySender(ctx, cargoID, NoticeCargoBillAccepted, "Логистика приняла коды по накладной № %d", "", nil, shipment, rows)
		} else {
			s.notifySender(ctx, cargoID, NoticeCargoBillRejected, "Логистика отклонила коды по накладной № %d", note, mixedNotice(shipment, note), shipment, rows)
		}
	}
	return shipment, err
}

// shipmentDecisionError — ошибка решения карго по передаче (repository) для ответа; остальные — как есть.
func shipmentDecisionError(err error) error {
	switch {
	case errors.Is(err, repository.ErrMarkingShipmentDecided):
		return errShipmentDecided
	case errors.Is(err, repository.ErrMarkingShipmentRowDecided):
		return &ConflictError{Message: "Строка уже принята или отклонена: обновите страницу"}
	case errors.Is(err, repository.ErrMarkingShipmentRowChanged):
		return &ConflictError{Message: "Клиент изменил количество в строке накладной: обновите страницу"}
	case errors.Is(err, repository.ErrMarkingShipmentRowNotAccepted):
		return &ConflictError{Message: "Строка не принята: обновите страницу"}
	case errors.Is(err, repository.ErrMarkingShipmentRowAtImporter):
		return &ConflictError{Message: "Коды строки уже у импортёра: приёмку отменить нельзя. Если он их ещё не принял — сначала верните их от импортёра"}
	case errors.Is(err, repository.ErrMarkingShipmentRowMissing):
		return &service.ValidationError{Field: "rows", Message: "Такой строки нет в передаче: обновите страницу"}
	}
	return err
}

// UndoShipmentRows — карго cargoID отменяет ошибочную приёмку строк rows адресованной ему передачи id
// (repository.UndoMarkingShipmentRows): они снова ждут приёмки. rows пуст, слишком много или строки нет в передаче —
// ошибка проверки; строка не принята или её коды уже отправлены импортёру — ConflictError; нет или чужая —
// repository.ErrNotFound; ничего не изменено. Возвращает передачу.
func (s *Service) UndoShipmentRows(ctx context.Context, id, cargoID int64, rows []repository.MarkingShipmentRow) (repository.MarkingShipment, error) {
	if err := checkShipmentRows(rows); err != nil {
		return repository.MarkingShipment{}, err
	}
	before := s.noticeShipment(ctx, id) // до отмены: после неё недостачи в позициях уже нет
	if err := s.files.UndoMarkingShipmentRows(ctx, id, cargoID, rows); err != nil {
		return repository.MarkingShipment{}, shipmentDecisionError(err)
	}
	shipment, err := s.files.MarkingShipment(ctx, id)
	if err == nil {
		s.notifySender(ctx, cargoID, NoticeCargoBillUndone, "Логистика отменила приёмку по накладной № %d", undoDetail(shipment.CargoName, before, rows), nil, shipment, rows)
	}
	return shipment, err
}

// checkShipmentRows — строки в запросе карго (отмена приёмки, возврат от импортёра): нет или больше maxShipmentItems —
// ошибка проверки.
func checkShipmentRows(rows []repository.MarkingShipmentRow) error {
	switch {
	case len(rows) == 0:
		return &service.ValidationError{Field: "rows", Message: "Выберите строки"}
	case len(rows) > maxShipmentItems:
		return &service.ValidationError{Field: "rows", Message: fmt.Sprintf("Слишком много строк за раз: больше %d", maxShipmentItems)}
	}
	return nil
}

// shipmentItems — позиции передачи карго с решением по строке. Ждущая строка решённой передачи получает решение
// передачи: так передачу целиком принимал или отклонял старый код (до 000096), пока при деплое работали оба контейнера.
func shipmentItems(shipment repository.MarkingShipment) ([]repository.MarkingShipmentItem, error) {
	var items []repository.MarkingShipmentItem
	if err := json.Unmarshal(shipment.Items, &items); err != nil {
		return nil, err
	}
	if shipment.Status != repository.MarkingShipmentSent {
		for i := range items {
			if items[i].Waiting() {
				items[i].Status, items[i].DecidedAt = shipment.Status, shipment.DecidedAt
				if shipment.Status == repository.MarkingShipmentRejected {
					items[i].Note, items[i].BySystem = shipment.Note, shipment.RejectedBySystem
				}
			}
		}
	}
	return items, nil
}

// ShipmentBox — коробка строки передачи: код (15271-010-004) и сколько её кодов в этой передаче.
type ShipmentBox struct {
	Code  string `json:"code"`
	Count int    `json:"count"`
}

// ShipmentBoxRow — коробки ждущей приёмки позиции передачи по порядку; у строки нет кода коробки (rowBox) или заказ
// удалён — пусто.
type ShipmentBoxRow struct {
	FileID    int64         `json:"fileId"`
	SourceRow int           `json:"sourceRow"`
	Boxes     []ShipmentBox `json:"boxes"`
}

// ShipmentBoxes — коробки ждущих позиций передачи id карго cargoID (boxRows): по ним он отмечает, что не приехало. Нет
// или чужая — repository.ErrNotFound; ждущих нет — пусто.
func (s *Service) ShipmentBoxes(ctx context.Context, id, cargoID int64) ([]ShipmentBoxRow, error) {
	shipment, err := s.files.MarkingShipment(ctx, id)
	if err != nil {
		return nil, err
	}
	if shipment.CargoID != cargoID {
		return nil, repository.ErrNotFound
	}
	items, err := shipmentItems(shipment)
	if err != nil {
		return nil, err
	}
	codes, err := s.files.MarkingShipmentCodes(ctx, id)
	if err != nil {
		return nil, err
	}
	return s.boxRows(ctx, items, codes)
}

// boxRows — коробки ждущих позиций items передачи, коды которой — codes (boxLines); порядок — позиций и коробок строки.
func (s *Service) boxRows(ctx context.Context, items []repository.MarkingShipmentItem, codes []repository.MarkingCode) ([]ShipmentBoxRow, error) {
	out := []ShipmentBoxRow{}
	var files []int64
	for _, item := range items {
		if item.Waiting() {
			out = append(out, ShipmentBoxRow{FileID: item.FileID, SourceRow: item.SourceRow, Boxes: []ShipmentBox{}})
			files = append(files, item.FileID)
		}
	}
	rows, err := s.orderRows(ctx, files, nil)
	if err != nil {
		return nil, err
	}
	_, lines, err := s.boxLines(ctx, rows, codes)
	if err != nil {
		return nil, err
	}
	for i := range out {
		row := &out[i]
		for _, line := range lines[shipmentItemKey{row.FileID, row.SourceRow}] {
			last := len(row.Boxes) - 1
			switch {
			case line[0] == "":
			case last >= 0 && row.Boxes[last].Code == line[0]: // коробки в строке — по порядку
				row.Boxes[last].Count++
			default:
				row.Boxes = append(row.Boxes, ShipmentBox{Code: line[0], Count: 1})
			}
		}
	}
	return out, nil
}

// missingCodes — коробки недостачи missing в коды, на месте: Codes — коды коробок Boxes строки (Boxes пуст — все её
// коды) из кодов передачи codes, Boxes — без повторов по порядку. Строка повторяется, коробки нет среди кодов передачи
// (или кодов строки нет совсем) — ошибка проверки.
func (s *Service) missingCodes(ctx context.Context, codes []repository.MarkingCode, missing []repository.MarkingShipmentMissing) error {
	wanted := make(map[shipmentItemKey]bool, len(missing))
	files := make([]int64, 0, len(missing))
	for _, m := range missing {
		key := shipmentItemKey{m.FileID, m.SourceRow}
		if wanted[key] {
			return &service.ValidationError{Field: "rows", Message: fmt.Sprintf("Строка %d повторяется", m.SourceRow)}
		}
		wanted[key] = true
		files = append(files, m.FileID)
	}
	codes = slices.DeleteFunc(slices.Clone(codes), func(code repository.MarkingCode) bool {
		return !wanted[shipmentItemKey{code.FileID, code.SourceRow}]
	})
	rows, err := s.orderRows(ctx, files, nil)
	if err != nil {
		return err
	}
	_, lines, err := s.boxLines(ctx, rows, codes)
	if err != nil {
		return err
	}
	for i := range missing {
		m := &missing[i]
		absent := make(map[string]bool, len(m.Boxes))
		for _, box := range m.Boxes {
			absent[box] = true
		}
		var boxes []string
		for _, line := range lines[shipmentItemKey{m.FileID, m.SourceRow}] {
			if len(absent) > 0 && (line[0] == "" || !absent[line[0]]) {
				continue
			}
			m.Codes = append(m.Codes, line[2])
			if len(absent) > 0 && (len(boxes) == 0 || boxes[len(boxes)-1] != line[0]) { // коробки в строке — по порядку
				boxes = append(boxes, line[0])
			}
		}
		if len(m.Codes) == 0 || len(boxes) != len(absent) {
			return &service.ValidationError{Field: "rows", Message: "Такой коробки нет в накладной: обновите страницу"}
		}
		m.Boxes = boxes
	}
	return nil
}

// orderRows — строки таблиц заказов files (id могут повторяться) по заказу и строке; удалённого заказа — нет. rules не
// nil — ячейки правила пересчитаны по нему, как на странице заказа (applyRuleCells); nil — как сохранены.
func (s *Service) orderRows(ctx context.Context, files []int64, rules *Rules) (map[shipmentItemKey]Row, error) {
	rows := map[shipmentItemKey]Row{}
	read := map[int64]bool{}
	for _, id := range files {
		if read[id] {
			continue
		}
		read[id] = true
		file, err := s.files.MarkingFile(ctx, id)
		if errors.Is(err, repository.ErrNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		list, err := fileRows(file)
		if err != nil {
			return nil, err
		}
		if rules != nil {
			applyRuleCells(list, *rules, file.RulesAppliedAt != nil)
		}
		for _, row := range list {
			rows[shipmentItemKey{id, row.SourceRow}] = row
		}
	}
	return rows, nil
}

// boxLines — строки файла кодов (код коробки, артикул, код) по строке заказа для кодов передачи codes (по заказу и
// строке, как MarkingShipmentCodes): codesLines по всем кодам строки (номера коробок — как на этикетках RowCodesXLSX,
// даже если строка ушла несколькими передачами), из них — только коды codes. rows — строки заказов (orderRows). keys —
// строки заказов по порядку codes.
func (s *Service) boxLines(ctx context.Context, rows map[shipmentItemKey]Row, codes []repository.MarkingCode) (keys []shipmentItemKey, lines map[shipmentItemKey][][]string, err error) {
	own := map[shipmentItemKey][]string{}
	sourceRows := map[int64][]int{}
	for _, code := range codes {
		key := shipmentItemKey{code.FileID, code.SourceRow}
		if own[key] == nil {
			keys = append(keys, key)
			sourceRows[key.file] = append(sourceRows[key.file], key.row)
		}
		own[key] = append(own[key], code.Code)
	}
	lines = make(map[shipmentItemKey][][]string, len(keys))
	for file, list := range sourceRows {
		all, err := s.files.MarkingRowsCodes(ctx, file, list, 0)
		if err != nil {
			return nil, nil, err
		}
		for _, row := range list {
			key := shipmentItemKey{file, row}
			lines[key] = cargoLines(codesLines(rows[key], all[row]), own[key])
		}
	}
	return keys, lines, nil
}

// heldLines — в строках файла кодов lines (boxLines, на месте) остаются только коды, с которыми сейчас работает логист holderID
// (repository.MarkingRowsCodes). Возвращает те из keys, где они есть.
func (s *Service) heldLines(ctx context.Context, keys []shipmentItemKey, lines map[shipmentItemKey][][]string, holderID int64) ([]shipmentItemKey, error) {
	sourceRows := map[int64][]int{}
	for _, key := range keys {
		sourceRows[key.file] = append(sourceRows[key.file], key.row)
	}
	for file, list := range sourceRows {
		held, err := s.files.MarkingRowsCodes(ctx, file, list, holderID)
		if err != nil {
			return nil, err
		}
		for _, row := range list {
			key := shipmentItemKey{file, row}
			lines[key] = cargoLines(lines[key], held[row])
		}
	}
	return slices.DeleteFunc(keys, func(key shipmentItemKey) bool { return len(lines[key]) == 0 }), nil
}

// waybillZone — часовой пояс дат накладной: Казахстан, UTC+5 (как kzZone в rates и directory).
var waybillZone = time.FixedZone("UTC+5", 5*60*60)

// shipmentStatusText — статус передачи словами для накладной.
var shipmentStatusText = map[string]string{
	repository.MarkingShipmentSent:     "Ждёт приёмки",
	repository.MarkingShipmentAccepted: "Принято",
	repository.MarkingShipmentRejected: "Отклонено",
}

// ShipmentWaybillXLSX — накладная передачи id для сверки коробок при приёмке: файл Excel и имя «Накладная <id>.xlsx».
// Лист «Накладная» — шапка (номер, дата, отправитель, логистика, статус, даты) и таблица позиций из снимка передачи;
// код коробки — из строки заказа (после выдачи кодов заказ не правится), строки или заказа нет — пусто; «Коробок» —
// различные коды коробок кодов передачи, а без кодов (строка отклонена) или без кода коробки — ячейка строки заказа.
// Статус — передачи, а пока решена часть строк — «Принимается: решено N из M», принятой с отклонёнными строками или
// недостачей — «Принято частично: …». «Изменено» — когда клиент последний раз менял строки (ChangedAt), если менял.
// «Принято» — по решению строки: принята — её коды без недостачи (Missing), отклонена — 0, ждёт — пусто
// (отметка на бумаге); итог — сумма принятых, если решена хоть одна строка. «Коробок» строки с недостачей — вместе с не
// приехавшими. Есть отклонённые строки или недостача — в конце колонка «Причина отказа» (строки, отклонённой системой, —
// «Отклонила система: …», с недостачей — «Не приехали: <коробки>. <причина>»). Лист «Коды» — по коду с кодом коробки
// (boxLines: как на этикетках), только если у передачи есть коды (принятых и ждущих строк); логистике — кроме кодов, которые
// уже принял импортёр (как в заказе, heldCodes).
// Видят отправитель (ClientID) и логистика (CargoID), любой статус; нет или чужая — repository.ErrNotFound.
func (s *Service) ShipmentWaybillXLSX(ctx context.Context, id, userID int64) ([]byte, string, error) {
	shipment, err := s.files.MarkingShipment(ctx, id)
	if err != nil {
		return nil, "", err
	}
	if shipment.ClientID != userID && shipment.CargoID != userID {
		return nil, "", repository.ErrNotFound
	}
	items, err := shipmentItems(shipment)
	if err != nil {
		return nil, "", err
	}
	files := make([]int64, len(items))
	for i, item := range items {
		files[i] = item.FileID
	}
	rows, err := s.orderRows(ctx, files, nil) // заказ удалён: код коробки и коробок пустые
	if err != nil {
		return nil, "", err
	}
	codes, err := s.files.MarkingShipmentCodes(ctx, id)
	if err != nil {
		return nil, "", err
	}
	codeKeys, codeLines, err := s.boxLines(ctx, rows, codes)
	if err != nil {
		return nil, "", err
	}

	book := excelize.NewFile()
	defer book.Close()
	const sheet = "Накладная"
	if err := book.SetSheetName("Sheet1", sheet); err != nil {
		return nil, "", err
	}
	text, _ := book.NewStyle(&excelize.Style{NumFmt: 49}) // «@»: тексты клиента — текстом, без перевода в числа
	boldText, _ := book.NewStyle(&excelize.Style{Font: &excelize.Font{Bold: true}, NumFmt: 49})
	bold, _ := book.NewStyle(&excelize.Style{Font: &excelize.Font{Bold: true}})
	var cellErr error
	put := func(sheet string, col, row int, value any, style int) {
		cell, _ := excelize.CoordinatesToCellName(col, row)
		var err error
		switch v := value.(type) {
		case string:
			err = book.SetCellStr(sheet, cell, v) // строка, не формула: «=…» клиента не выполняется
		case int:
			err = book.SetCellInt(sheet, cell, int64(v))
		}
		if err == nil {
			err = book.SetCellStyle(sheet, cell, cell, style)
		}
		cellErr = errors.Join(cellErr, err)
	}

	if shipment.DirectID != nil {
		id = *shipment.DirectID // без логистики — номер, который видит импортёр в «Приёмке»
	}
	put(sheet, 1, 1, fmt.Sprintf("Накладная № %d от %s", id, shipment.CreatedAt.In(waybillZone).Format("02.01.2006")), boldText)
	cargo := shipment.CargoName
	if shipment.CargoDeleted {
		cargo += " (удалена)"
	}
	// Решения логистики по строкам: статус передачи, пока она принимается или принята не целиком, — с их счётом.
	decided, rejected, short := 0, 0, false
	for _, item := range items {
		short = short || item.Missing > 0
		switch item.Status {
		case repository.MarkingShipmentRejected:
			rejected++
			decided++
		case repository.MarkingShipmentAccepted:
			decided++
		}
	}
	status := shipmentStatusText[shipment.Status]
	switch {
	case shipment.Status == repository.MarkingShipmentSent && decided > 0:
		status = fmt.Sprintf("Принимается: решено %d из %d", decided, len(items))
	case shipment.Status == repository.MarkingShipmentAccepted && rejected > 0:
		status = fmt.Sprintf("Принято частично: отклонено %d", rejected)
		if short {
			status += ", приехали не все коробки"
		}
	case shipment.Status == repository.MarkingShipmentAccepted && short:
		status = "Принято частично: приехали не все коробки"
	}
	info := [][2]string{
		{"Отправитель", shipment.ClientName},
		{"Получатель (логистика)", cargo},
		{"Статус", status},
	}
	if shipment.Status == repository.MarkingShipmentRejected {
		note := shipment.Note
		if shipment.RejectedBySystem {
			note = "Отклонила система: " + note
		}
		info = append(info, [2]string{"Причина", note})
	}
	const dateTime = "02.01.2006 15:04"
	info = append(info, [2]string{"Отправлено", shipment.CreatedAt.In(waybillZone).Format(dateTime)})
	if shipment.ChangedAt != nil {
		info = append(info, [2]string{"Изменено", shipment.ChangedAt.In(waybillZone).Format(dateTime)})
	}
	if shipment.DecidedAt != nil && shipment.Status != repository.MarkingShipmentSent {
		info = append(info, [2]string{shipmentStatusText[shipment.Status], shipment.DecidedAt.In(waybillZone).Format(dateTime)})
	}
	r := 2
	for _, pair := range info {
		put(sheet, 1, r, pair[0], boldText)
		put(sheet, 2, r, pair[1], text)
		r++
	}

	head := r + 1 // после пустой строки
	titles := []string{"№", "Заказ", "Код коробки", "Коробок", "Артикул", "Наименование", "Размеры", "Кодов", "Принято"}
	if rejected > 0 || short {
		titles = append(titles, "Причина отказа")
	}
	for c, title := range titles {
		put(sheet, c+1, head, title, boldText)
	}
	boxesTotal, boxesAll, codesTotal, acceptedTotal := 0, true, 0, 0
	r = head + 1
	for i, item := range items {
		key := shipmentItemKey{item.FileID, item.SourceRow}
		row := rows[key]
		box := rowBox(row)
		put(sheet, 1, r, i+1, 0)
		put(sheet, 2, r, item.FileName, text)
		put(sheet, 3, r, box, text)
		if lines := codeLines[key]; box != "" && len(lines) > 0 {
			// Коробок этой передачи — различные коды коробок её кодов (часть строки — не все коробки строки) и не
			// приехавшие коробки: их кодов в передаче уже нет.
			distinct := map[string]bool{}
			for _, missing := range item.MissingBoxes {
				distinct[missing] = true
			}
			for _, line := range lines {
				distinct[line[0]] = true
			}
			put(sheet, 4, r, len(distinct), 0)
			boxesTotal += len(distinct)
		} else if boxes, ok := parseCount(row.Cells["boxes"].Value); ok {
			put(sheet, 4, r, boxes, 0)
			boxesTotal += boxes
		} else {
			put(sheet, 4, r, row.Cells["boxes"].Value, text)
			boxesAll = false
		}
		put(sheet, 5, r, item.Article, text)
		put(sheet, 6, r, item.Name, text)
		put(sheet, 7, r, item.Sizes, text)
		put(sheet, 8, r, item.Count, 0)
		codesTotal += item.Count
		switch item.Status {
		case repository.MarkingShipmentAccepted:
			put(sheet, 9, r, item.Count-item.Missing, 0)
			acceptedTotal += item.Count - item.Missing
			if item.Missing > 0 {
				put(sheet, 10, r, "Не приехали: "+strings.Join(item.MissingBoxes, ", ")+". "+item.Note, text)
			}
		case repository.MarkingShipmentRejected:
			put(sheet, 9, r, 0, 0)
			note := item.Note
			if item.BySystem {
				note = "Отклонила система: " + note
			}
			put(sheet, 10, r, note, text)
		}
		r++
	}
	put(sheet, 1, r, "Итого", boldText)
	if boxesAll && len(items) > 0 {
		put(sheet, 4, r, boxesTotal, bold)
	}
	put(sheet, 8, r, codesTotal, bold)
	if decided > 0 {
		put(sheet, 9, r, acceptedTotal, bold)
	}
	lastCol := "I"
	if rejected > 0 || short {
		lastCol = "J"
		_ = book.SetColWidth(sheet, "J", "J", 36)
	}
	_ = book.AddIgnoredErrors(sheet, "A1:"+lastCol+strconv.Itoa(r), excelize.IgnoredErrorsNumberStoredAsText)
	_ = book.SetColWidth(sheet, "A", "A", 24)
	_ = book.SetColWidth(sheet, "B", "B", 28)
	_ = book.SetColWidth(sheet, "C", "C", 16)
	_ = book.SetColWidth(sheet, "D", "D", 10)
	_ = book.SetColWidth(sheet, "E", "E", 18)
	_ = book.SetColWidth(sheet, "F", "F", 36)
	_ = book.SetColWidth(sheet, "G", "G", 16)
	_ = book.SetColWidth(sheet, "H", "I", 10)
	_ = book.SetPanes(sheet, &excelize.Panes{Freeze: true, YSplit: head, TopLeftCell: "A" + strconv.Itoa(head+1), ActivePane: "bottomLeft"})

	if shipment.ClientID != userID {
		if codeKeys, err = s.heldLines(ctx, codeKeys, codeLines, userID); err != nil {
			return nil, "", err
		}
	}
	if len(codeKeys) > 0 {
		const codesSheet = "Коды"
		if _, err := book.NewSheet(codesSheet); err != nil {
			return nil, "", err
		}
		fileNames := make(map[shipmentItemKey]repository.MarkingShipmentItem, len(items))
		for _, item := range items {
			fileNames[shipmentItemKey{item.FileID, item.SourceRow}] = item
		}
		for c, title := range []string{"Заказ", "Код коробки", "Артикул", "Код маркировки"} {
			put(codesSheet, c+1, 1, title, boldText)
		}
		r := 2
		for _, key := range codeKeys {
			item := fileNames[key]
			for _, line := range codeLines[key] {
				if line[1] == "" {
					line[1] = item.Article // строки заказа нет — артикул из снимка
				}
				put(codesSheet, 1, r, item.FileName, text)
				for c, value := range line {
					put(codesSheet, c+2, r, value, text)
				}
				r++
			}
		}
		_ = book.AddIgnoredErrors(codesSheet, "A1:D"+strconv.Itoa(r-1), excelize.IgnoredErrorsNumberStoredAsText)
		_ = book.SetColWidth(codesSheet, "A", "A", 28)
		_ = book.SetColWidth(codesSheet, "B", "C", 18)
		_ = book.SetColWidth(codesSheet, "D", "D", 40)
		_ = book.SetPanes(codesSheet, &excelize.Panes{Freeze: true, YSplit: 1, TopLeftCell: "A2", ActivePane: "bottomLeft"})
	}
	if cellErr != nil {
		return nil, "", cellErr
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		return nil, "", err
	}
	return buffer.Bytes(), fmt.Sprintf("Накладная %d.xlsx", id), nil
}
