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
	"strings"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// maxShipmentItems — позиций (строк заказов) в одной передаче.
const maxShipmentItems = MaxRows

// ShippedRowsMessage — ответ 409, когда изменение удалило бы коды, переданные карго.
const ShippedRowsMessage = "Часть кодов заказа передана карго: менять статус этих строк, удалять их, менять лист или удалять заказ нельзя"

// Stock — склад клиента clientID (repository.MarkingStock: свободные коды открытых ему заказов и коды в передачах, в том
// числе у заказов, уже закрытых) с наименованием, артикулом и размерным рядом строк из таблиц заказов; строки, которой
// в таблице уже нет, — без них.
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
	tables, err := s.files.MarkingFileTables(ctx, ids)
	if err != nil {
		return nil, err
	}
	cells := make(map[int64]map[int]Row, len(tables))
	for id, table := range tables {
		if cells[id], err = rowsBySource(repository.MarkingFile{TableRows: table}); err != nil {
			return nil, err
		}
	}
	for i := range stock {
		row := cells[stock[i].FileID][stock[i].SourceRow]
		stock[i].Name, stock[i].Article, stock[i].Sizes = row.Cells[nameField].Value, row.Cells["article"].Value, row.Cells["sizes"].Value
	}
	return stock, nil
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

// CreateShipment — клиент clientID отправляет карго cargoID коды строк своих заказов: items — FileID, SourceRow, Count
// (остальные поля заполняются из заказа, присланные не используются). Карго нет, не карго или заблокирован, позиций нет
// или слишком много, count < 1, строка повторяется — ошибка проверки; заказа нет или он чужой — repository.ErrNotFound;
// маркировки заказа клиенту не открыты или свободных кодов строки меньше count — ConflictError, ничего не записано.
func (s *Service) CreateShipment(ctx context.Context, clientID, cargoID int64, items []repository.MarkingShipmentItem) (repository.MarkingShipment, error) {
	cargo, err := s.files.UserByID(ctx, cargoID)
	switch {
	case errors.Is(err, repository.ErrNotFound) || err == nil && (cargo.Role != repository.RoleCargo || cargo.DisabledAt != nil):
		return repository.MarkingShipment{}, &service.ValidationError{Field: "cargoId", Message: "Выберите карго"}
	case err != nil:
		return repository.MarkingShipment{}, err
	}
	switch {
	case len(items) == 0:
		return repository.MarkingShipment{}, &service.ValidationError{Field: "items", Message: "Выберите строки для передачи"}
	case len(items) > maxShipmentItems:
		return repository.MarkingShipment{}, &service.ValidationError{Field: "items", Message: fmt.Sprintf("Слишком много строк за раз: больше %d", maxShipmentItems)}
	}
	type key struct {
		file int64
		row  int
	}
	seen := make(map[key]bool, len(items))
	total := 0
	for _, item := range items {
		switch {
		case item.Count < 1:
			return repository.MarkingShipment{}, &service.ValidationError{Field: "items", Message: fmt.Sprintf("Строка %d: укажите, сколько кодов отправить", item.SourceRow)}
		case seen[key{item.FileID, item.SourceRow}]:
			return repository.MarkingShipment{}, &service.ValidationError{Field: "items", Message: fmt.Sprintf("Строка %d повторяется", item.SourceRow)}
		}
		seen[key{item.FileID, item.SourceRow}] = true
		// Сумма — по шагам: огромный count не переполнит её до проверки.
		if total += min(item.Count, maxRequestMarks+1); total > maxRequestMarks {
			return repository.MarkingShipment{}, &service.ValidationError{Field: "items", Message: fmt.Sprintf("Слишком много кодов за раз: больше %d", maxRequestMarks)}
		}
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
				return repository.MarkingShipment{}, err
			}
			if file.CreatedBy == nil || *file.CreatedBy != clientID {
				return repository.MarkingShipment{}, repository.ErrNotFound
			}
			if file.MarksOpenedAt == nil {
				return repository.MarkingShipment{}, &ConflictError{Message: "Маркировки заказа «" + file.Name + "» ещё не открыты: обновите страницу"}
			}
			rows, err := rowsBySource(file)
			if err != nil {
				return repository.MarkingShipment{}, err
			}
			o = order{name: file.Name, rows: rows}
			orders[item.FileID] = o
		}
		row := o.rows[item.SourceRow]
		item.FileName, item.Name, item.Article, item.Sizes = o.name, row.Cells[nameField].Value, row.Cells["article"].Value, row.Cells["sizes"].Value
	}
	id, err := s.files.CreateMarkingShipment(ctx, clientID, cargoID, items)
	if errors.Is(err, repository.ErrMarkingStockShort) {
		return repository.MarkingShipment{}, &ConflictError{Message: "На складе меньше кодов, чем вы отправляете: обновите страницу"}
	}
	if err != nil {
		return repository.MarkingShipment{}, err
	}
	return s.files.MarkingShipment(ctx, id)
}

// Shipments — передачи клиента userID, а при cargo — адресованные карго userID; новые сверху.
func (s *Service) Shipments(ctx context.Context, userID int64, cargo bool) ([]repository.MarkingShipment, error) {
	return s.files.MarkingShipments(ctx, userID, cargo)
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
