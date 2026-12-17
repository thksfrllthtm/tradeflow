package marking

// Склад клиента и передачи кодов карго: заказ заканчивается выдачей кодов клиенту (OpenMarks), дальше клиент отправляет
// коды своих строк карго (CreateShipment), карго принимает или отклоняет передачу (отклонённая возвращает коды на склад)
// и выгружает коды принятой (ShipmentCodesCSV).

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// maxShipmentItems — позиций (строк заказов) в одной передаче.
const maxShipmentItems = MaxRows

// ShippedRowsMessage — ответ 409, когда изменение удалило бы коды, переданные карго.
const ShippedRowsMessage = "Часть кодов заказа передана логистике: менять статус этих строк, удалять их, менять лист или удалять заказ нельзя"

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

// CreateShipment — клиент clientID отправляет карго cargoID коды строк своих заказов: items — FileID, SourceRow, Count
// (остальные поля заполняются из заказа, присланные не используются). requestKey — ключ запроса от страницы (nil — без
// ключа; не по формату shipmentRequestKey — ошибка проверки): передача клиента с этим ключом уже есть — она и
// возвращается (created false), до всех остальных проверок (повтор после обрыва связи или двойного нажатия, даже если
// кодов уже нет, заказ закрыли или карго отключили), но только с тем же содержимым — иначе ConflictError. Карго нет, не
// карго или заблокирован, позиций нет или слишком много, count < 1, строка повторяется — ошибка проверки; заказа нет
// или он чужой — repository.ErrNotFound; маркировки заказа клиенту не открыты или свободных кодов строки меньше count —
// ConflictError (при нехватке — Short по всем таким позициям), ничего не записано. created — передача создана сейчас.
// Передача — в виде для клиента (clientShipment). Отправки клиента идут по одной (lockClient) — с первой проверки до
// ответа: ShipmentByKey дожидается идущей.
func (s *Service) CreateShipment(ctx context.Context, clientID, cargoID int64, requestKey *string, items []repository.MarkingShipmentItem) (shipment repository.MarkingShipment, created bool, err error) {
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
	cargo, err := s.files.UserByID(ctx, cargoID)
	switch {
	case errors.Is(err, repository.ErrNotFound) || err == nil && (cargo.Role != repository.RoleCargo || cargo.DisabledAt != nil):
		return repository.MarkingShipment{}, false, &service.ValidationError{Field: "cargoId", Message: "Выберите логистику"}
	case err != nil:
		return repository.MarkingShipment{}, false, err
	}
	if err := checkShipmentItems(items); err != nil {
		return repository.MarkingShipment{}, false, err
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
				return repository.MarkingShipment{}, false, err
			}
			if file.CreatedBy == nil || *file.CreatedBy != clientID {
				return repository.MarkingShipment{}, false, repository.ErrNotFound
			}
			if file.MarksOpenedAt == nil {
				return repository.MarkingShipment{}, false, &ConflictError{Message: "Маркировки заказа «" + file.Name + "» ещё не открыты: обновите страницу"}
			}
			rows, err := rowsBySource(file)
			if err != nil {
				return repository.MarkingShipment{}, false, err
			}
			o = order{name: file.Name, rows: rows}
			orders[item.FileID] = o
		}
		row := o.rows[item.SourceRow]
		item.FileName, item.Name, item.Article, item.Sizes = o.name, row.Cells[nameField].Value, row.Cells["article"].Value, row.Cells["sizes"].Value
	}
	id, err := s.files.CreateMarkingShipment(ctx, clientID, cargoID, key, items)
	var short *repository.MarkingStockShortError
	switch {
	case errors.Is(err, repository.ErrMarkingCargoGone):
		// Карго отключили, удалили или сменили ему роль после проверки выше.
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
	shipment, err = s.files.MarkingShipment(ctx, id)
	return shipment, err == nil, err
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

// Shipments — передачи клиента userID (в виде для клиента, clientShipment), а при cargo — адресованные карго userID;
// новые сверху.
func (s *Service) Shipments(ctx context.Context, userID int64, cargo bool) ([]repository.MarkingShipment, error) {
	shipments, err := s.files.MarkingShipments(ctx, userID, cargo)
	if !cargo {
		for i := range shipments {
			shipments[i] = clientShipment(shipments[i])
		}
	}
	return shipments, err
}

// clientShipment — передача для ответа клиенту: у удалённого карго (CargoDeleted) cargo_id — администратор-наследник,
// его id клиенту не отдаётся (0; имя — сохранённое имя удалённого карго, уже в запросе). Только для ответа: проверки
// работают с настоящим cargo_id.
func clientShipment(shipment repository.MarkingShipment) repository.MarkingShipment {
	if shipment.CargoDeleted {
		shipment.CargoID = 0
	}
	return shipment
}

// errShipmentDecided — передачу уже приняли или отклонили.
var errShipmentDecided = &ConflictError{Message: "Передачу уже приняли или отклонили: обновите страницу"}

// AcceptShipment — карго cargoID принимает адресованную ему передачу id: нет или чужая — repository.ErrNotFound, уже
// решена — ConflictError. Возвращает передачу.
func (s *Service) AcceptShipment(ctx context.Context, id, cargoID int64) (repository.MarkingShipment, error) {
	err := s.files.AcceptMarkingShipment(ctx, id, cargoID)
	if errors.Is(err, repository.ErrMarkingShipmentDecided) {
		return repository.MarkingShipment{}, errShipmentDecided
	}
	if err != nil {
		return repository.MarkingShipment{}, err
	}
	return s.files.MarkingShipment(ctx, id)
}

// RejectShipment — карго cargoID отклоняет адресованную ему передачу id с причиной note (обязательна, до maxStageNote
// знаков): коды возвращаются на склад клиента. Ошибки — как AcceptShipment. Возвращает передачу.
func (s *Service) RejectShipment(ctx context.Context, id, cargoID int64, note string) (repository.MarkingShipment, error) {
	note = strings.TrimSpace(note)
	switch {
	case note == "":
		return repository.MarkingShipment{}, &service.ValidationError{Field: "note", Message: "Укажите причину отклонения"}
	case utf8.RuneCountInString(note) > maxStageNote:
		return repository.MarkingShipment{}, &service.ValidationError{Field: "note", Message: fmt.Sprintf("Причина длиннее %d знаков", maxStageNote)}
	}
	err := s.files.RejectMarkingShipment(ctx, id, cargoID, note)
	if errors.Is(err, repository.ErrMarkingShipmentDecided) {
		return repository.MarkingShipment{}, errShipmentDecided
	}
	if err != nil {
		return repository.MarkingShipment{}, err
	}
	return s.files.MarkingShipment(ctx, id)
}

// ShipmentCodesCSV — коды принятой передачи id карго cargoID файлом CSV для Excel: BOM UTF-8, разделитель «;»,
// заголовок «Заказ;Артикул;Наименование;Код», по строке на код (по заказу, строке и порядку выдачи); заказ, артикул и
// наименование — из снимка передачи. Нет или чужая — repository.ErrNotFound, не принята — ConflictError.
func (s *Service) ShipmentCodesCSV(ctx context.Context, id, cargoID int64) ([]byte, error) {
	shipment, err := s.files.MarkingShipment(ctx, id)
	if err != nil {
		return nil, err
	}
	if shipment.CargoID != cargoID {
		return nil, repository.ErrNotFound
	}
	if shipment.Status != repository.MarkingShipmentAccepted {
		return nil, &ConflictError{Message: "Коды можно выгрузить только у принятой передачи"}
	}
	var items []repository.MarkingShipmentItem
	if err := json.Unmarshal(shipment.Items, &items); err != nil {
		return nil, err
	}
	type key struct {
		file int64
		row  int
	}
	byRow := make(map[key]repository.MarkingShipmentItem, len(items))
	for _, item := range items {
		byRow[key{item.FileID, item.SourceRow}] = item
	}
	codes, err := s.files.MarkingShipmentCodes(ctx, id)
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	out.WriteString("\xEF\xBB\xBF")
	w := csv.NewWriter(&out)
	w.Comma = ';'
	if err := w.Write([]string{"Заказ", "Артикул", "Наименование", "Код"}); err != nil {
		return nil, err
	}
	for _, code := range codes {
		item := byRow[key{code.FileID, code.SourceRow}]
		if err := w.Write([]string{csvText(item.FileName), csvText(item.Article), csvText(item.Name), code.Code}); err != nil {
			return nil, err
		}
	}
	w.Flush()
	return out.Bytes(), w.Error()
}

// csvText — текст клиента для ячейки CSV: начало с «=», «+», «-», «@», табуляции или \r Excel выполнил бы как
// формулу, поэтому такому значению в начало ставится апостроф. Код маркировки через неё не идёт: его менять нельзя.
func csvText(value string) string {
	if value != "" && strings.ContainsRune("=+-@\t\r", rune(value[0])) {
		return "'" + value
	}
	return value
}
