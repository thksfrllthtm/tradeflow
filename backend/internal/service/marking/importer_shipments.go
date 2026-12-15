package marking

// Склад карго и передачи кодов импортёру — шаг после передач клиент → карго (shipments.go): принятые карго коды лежат на
// его складе (CargoStock), карго отправляет их импортёру, выбранному из списка (CreateImporterShipment), импортёр
// принимает или отклоняет передачу с причиной (отклонённая возвращает коды карго).

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// errImporterChoice — получатель не действующий импортёр.
var errImporterChoice = &service.ValidationError{Field: "importerId", Message: "Выберите импортёра"}

// CargoStock — склад карго cargoID (repository.MarkingCargoStock: коды принятых им передач клиентов по месту) с
// наименованием, артикулом и размерным рядом строк из таблиц заказов, как Stock.
func (s *Service) CargoStock(ctx context.Context, cargoID int64) ([]repository.MarkingCargoStockRow, error) {
	stock, err := s.files.MarkingCargoStock(ctx, cargoID)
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

// Importers — кому карго может отправить коды: действующие импортёры по имени.
func (s *Service) Importers(ctx context.Context) ([]repository.MarkingImporter, error) {
	return s.files.MarkingImporters(ctx)
}

// CreateImporterShipment — карго cargoID отправляет импортёру importerID коды со своего склада: items — FileID,
// SourceRow, Count (название заказа и ячейки строки берутся со склада карго, присланные не используются). Правила — как
// у CreateShipment: requestKey (nil — без ключа) с тем же содержимым возвращает уже созданную передачу (created false)
// до остальных проверок, с другим — ConflictError; импортёра нет, не импортёр или заблокирован — ошибка проверки;
// позиции — checkShipmentItems; кодов строки у карго меньше count (в том числе строки нет на его складе) —
// ConflictError с Short по всем таким позициям, ничего не записано. Передача — в виде для ответа (importerShipmentView).
// Отправки карго идут по одной — тем же замком отправки по id сотрудника, что у клиента (lockClient).
func (s *Service) CreateImporterShipment(ctx context.Context, cargoID, importerID int64, requestKey *string, items []repository.MarkingShipmentItem) (shipment repository.MarkingImporterShipment, created bool, err error) {
	defer func() { shipment = importerShipmentView(shipment) }()
	unlock, err := s.lockClient(ctx, cargoID)
	if err != nil {
		return repository.MarkingImporterShipment{}, false, err
	}
	defer unlock()
	key := ""
	if requestKey != nil {
		if !shipmentRequestKey.MatchString(*requestKey) {
			return repository.MarkingImporterShipment{}, false, errShipmentRequestKey
		}
		key = *requestKey
		if shipment, found, err := s.repeatedImporterShipment(ctx, cargoID, importerID, key, items); found || err != nil {
			return shipment, false, err
		}
	}
	importer, err := s.files.UserByID(ctx, importerID)
	switch {
	case errors.Is(err, repository.ErrNotFound) || err == nil && (importer.Role != repository.RoleImporter || importer.DisabledAt != nil):
		return repository.MarkingImporterShipment{}, false, errImporterChoice
	case err != nil:
		return repository.MarkingImporterShipment{}, false, err
	}
	if err := checkShipmentItems(items); err != nil {
		return repository.MarkingImporterShipment{}, false, err
	}
	// ponytail: снимок — по всему складу карго (один запрос); отдельный запрос только по строкам передачи, если склад
	// карго станет большим.
	stock, err := s.CargoStock(ctx, cargoID)
	if err != nil {
		return repository.MarkingImporterShipment{}, false, err
	}
	rows := make(map[shipmentItemKey]repository.MarkingCargoStockRow, len(stock))
	for _, row := range stock {
		rows[shipmentItemKey{row.FileID, row.SourceRow}] = row
	}
	for i := range items {
		item := &items[i]
		row := rows[shipmentItemKey{item.FileID, item.SourceRow}]
		item.FileName, item.Name, item.Article, item.Sizes = row.FileName, row.Name, row.Article, row.Sizes
	}
	id, err := s.files.CreateMarkingImporterShipment(ctx, cargoID, importerID, key, items)
	var short *repository.MarkingStockShortError
	switch {
	case errors.Is(err, repository.ErrMarkingImporterGone):
		// Импортёра отключили, удалили или сменили ему роль после проверки выше.
		return repository.MarkingImporterShipment{}, false, errImporterChoice
	case errors.As(err, &short):
		return repository.MarkingImporterShipment{}, false, &ConflictError{Message: "На складе меньше кодов, чем вы отправляете", Short: short.Short}
	case errors.Is(err, repository.ErrMarkingShipmentKeyTaken):
		// Одновременный запрос с тем же ключом успел первым: его передача — ответ и на этот.
		shipment, found, err := s.repeatedImporterShipment(ctx, cargoID, importerID, key, items)
		if err == nil && !found {
			err = repository.ErrMarkingShipmentKeyTaken
		}
		return shipment, false, err
	case err != nil:
		return repository.MarkingImporterShipment{}, false, err
	}
	shipment, err = s.files.MarkingImporterShipment(ctx, id)
	return shipment, err == nil, err
}

// repeatedImporterShipment — передача карго cargoID с ключом запроса key: нет — found false; есть, но импортёр или
// позиции другие — ConflictError; удалённого импортёра (importer_id — наследник) не сравнивает, как repeatedShipment.
func (s *Service) repeatedImporterShipment(ctx context.Context, cargoID, importerID int64, key string, items []repository.MarkingShipmentItem) (repository.MarkingImporterShipment, bool, error) {
	shipment, err := s.files.MarkingImporterShipmentByKey(ctx, cargoID, key)
	if errors.Is(err, repository.ErrNotFound) {
		return repository.MarkingImporterShipment{}, false, nil
	}
	if err != nil {
		return repository.MarkingImporterShipment{}, false, err
	}
	same, err := sameShipmentItems(shipment.Items, items)
	if err != nil {
		return repository.MarkingImporterShipment{}, false, err
	}
	if !same || !shipment.ImporterDeleted && shipment.ImporterID != importerID {
		return repository.MarkingImporterShipment{}, false, errShipmentKeyUsed
	}
	return shipment, true, nil
}

// ImporterShipmentByKey — передача карго cargoID с ключом запроса key (в виде для ответа): так страница карго после
// обрыва связи узнаёт, создана ли передача. Ключ не по формату — ошибка проверки, нет (в том числе чужая) —
// repository.ErrNotFound; сначала дожидается идущей отправки карго, как ShipmentByKey.
func (s *Service) ImporterShipmentByKey(ctx context.Context, cargoID int64, key string) (repository.MarkingImporterShipment, error) {
	if !shipmentRequestKey.MatchString(key) {
		return repository.MarkingImporterShipment{}, errShipmentRequestKey
	}
	unlock, err := s.lockClient(ctx, cargoID)
	if err != nil {
		return repository.MarkingImporterShipment{}, err
	}
	defer unlock()
	shipment, err := s.files.MarkingImporterShipmentByKey(ctx, cargoID, key)
	if err != nil {
		return repository.MarkingImporterShipment{}, err
	}
	return importerShipmentView(shipment), nil
}

// ImporterShipments — передачи, отправленные карго userID, а при importer — адресованные импортёру userID (в виде для
// ответа); новые сверху.
func (s *Service) ImporterShipments(ctx context.Context, userID int64, importer bool) ([]repository.MarkingImporterShipment, error) {
	shipments, err := s.files.MarkingImporterShipments(ctx, userID, importer)
	for i := range shipments {
		shipments[i] = importerShipmentView(shipments[i])
	}
	return shipments, err
}

// importerShipmentView — передача для ответа: у удалённого карго или импортёра id — администратор-наследник, он не
// отдаётся (0; имя — сохранённое имя удалённого, уже в запросе). Только для ответа: проверки работают с настоящими id.
func importerShipmentView(shipment repository.MarkingImporterShipment) repository.MarkingImporterShipment {
	if shipment.CargoDeleted {
		shipment.CargoID = 0
	}
	if shipment.ImporterDeleted {
		shipment.ImporterID = 0
	}
	return shipment
}

// AcceptImporterShipment — импортёр importerID принимает адресованную ему передачу id: нет или чужая —
// repository.ErrNotFound, уже решена — ConflictError. Возвращает передачу.
func (s *Service) AcceptImporterShipment(ctx context.Context, id, importerID int64) (repository.MarkingImporterShipment, error) {
	err := s.files.AcceptMarkingImporterShipment(ctx, id, importerID)
	if errors.Is(err, repository.ErrMarkingShipmentDecided) {
		return repository.MarkingImporterShipment{}, errShipmentDecided
	}
	if err != nil {
		return repository.MarkingImporterShipment{}, err
	}
	shipment, err := s.files.MarkingImporterShipment(ctx, id)
	return importerShipmentView(shipment), err
}

// RejectImporterShipment — импортёр importerID отклоняет адресованную ему передачу id с причиной note (обязательна, до
// maxStageNote знаков): коды возвращаются карго. Ошибки — как AcceptImporterShipment. Возвращает передачу.
func (s *Service) RejectImporterShipment(ctx context.Context, id, importerID int64, note string) (repository.MarkingImporterShipment, error) {
	note = strings.TrimSpace(note)
	switch {
	case note == "":
		return repository.MarkingImporterShipment{}, &service.ValidationError{Field: "note", Message: "Укажите причину отклонения"}
	case utf8.RuneCountInString(note) > maxStageNote:
		return repository.MarkingImporterShipment{}, &service.ValidationError{Field: "note", Message: fmt.Sprintf("Причина длиннее %d знаков", maxStageNote)}
	}
	err := s.files.RejectMarkingImporterShipment(ctx, id, importerID, note)
	if errors.Is(err, repository.ErrMarkingShipmentDecided) {
		return repository.MarkingImporterShipment{}, errShipmentDecided
	}
	if err != nil {
		return repository.MarkingImporterShipment{}, err
	}
	shipment, err := s.files.MarkingImporterShipment(ctx, id)
	return importerShipmentView(shipment), err
}
