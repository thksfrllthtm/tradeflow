package marking

// Склад импортёра — шаг после передач карго → импортёр (importer_shipments.go): коды принятых импортёром передач лежат
// на его складе (ImporterStock), импортёр вводит их в оборот (имитация: отметка и сохранение данных декларации, без ISMET) и
// передаёт введённые клиенту заказа (или другому клиенту вместо него) с данными акта приёма-передачи (CreateImporterOperation) — на странице «Приёмка», по
// накладным от карго; клиент принимает их по накладной (client_shipments.go).

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// ImporterStock — склад импортёра importerID (repository.MarkingImporterStock: коды принятых им передач по месту) с
// наименованием, артикулом и размерным рядом строк из таблиц заказов, как CargoStock.
func (s *Service) ImporterStock(ctx context.Context, importerID int64) ([]repository.MarkingImporterStockRow, error) {
	stock, err := s.files.MarkingImporterStock(ctx, importerID)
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

// CreateImporterOperation — импортёр importerID вводит в оборот (kind repository.MarkingOperationCirculate) или
// передаёт клиенту (MarkingOperationHandover, только введённые в оборот) коды со своего склада: items — FileID,
// SourceRow, Count (название заказа и ячейки строки берутся со склада импортёра, присланные не используются). Правила —
// как у CreateImporterShipment: requestKey (nil — без ключа) с тем же составом, накладной и покупателями (handover: кому уходят коды) возвращает уже созданную операцию этого
// вида (created false) до остальных проверок (остальное в details при этом не сравнивается), с другими — ConflictError; позиции —
// checkShipmentItems; details — данные окна «Ввести в оборот» — обязательны для circulate, act — данные акта
// приёма-передачи — для handover (другому виду не нужны и не читаются): проверяются (CirculationDetails.validate,
// HandoverDetails.validate — покупатели сверяются с клиентами заказов из базы, и только тех строк, что есть на складе
// импортёра; покупателем вместо клиента заказа можно выбрать любого действующего клиента со входом) и сохраняются с операцией; кодов строки, доступных для шага, меньше count
// (в том числе строки нет на его складе) — ConflictError с Short по всем таким позициям, ничего не записано. shipmentID > 0 — только коды этой накладной от карго (чужая или нет такой — доступных
// кодов нет, тот же ConflictError), 0 — все принятые (страница, открытая до выкладки), меньше 0 — ошибка проверки.
// Операции импортёра идут по одной — замком отправки по id сотрудника (lockClient).
func (s *Service) CreateImporterOperation(ctx context.Context, importerID int64, kind string, shipmentID int64, requestKey *string, items []repository.MarkingShipmentItem, details *CirculationDetails, act *HandoverDetails) (operation repository.MarkingImporterOperation, created bool, err error) {
	if shipmentID < 0 {
		return repository.MarkingImporterOperation{}, false, &service.ValidationError{Field: "shipmentId", Message: "Неверная накладная"}
	}
	unlock, err := s.lockClient(ctx, importerID)
	if err != nil {
		return repository.MarkingImporterOperation{}, false, err
	}
	defer unlock()
	key := ""
	if requestKey != nil {
		if !shipmentRequestKey.MatchString(*requestKey) {
			return repository.MarkingImporterOperation{}, false, errShipmentRequestKey
		}
		key = *requestKey
		if operation, found, err := s.repeatedImporterOperation(ctx, importerID, kind, shipmentID, key, items, act); found || err != nil {
			return operation, false, err
		}
	}
	if err := checkShipmentItems(items); err != nil {
		return repository.MarkingImporterOperation{}, false, err
	}
	var encoded repository.JSON
	switch kind {
	case repository.MarkingOperationCirculate:
		if details == nil {
			return repository.MarkingImporterOperation{}, false, &service.ValidationError{Field: "details", Message: "Заполните данные декларации"}
		}
		if err := details.validate(items); err != nil {
			return repository.MarkingImporterOperation{}, false, err
		}
		if encoded, err = json.Marshal(details); err != nil {
			return repository.MarkingImporterOperation{}, false, fmt.Errorf("encode circulation details: %w", err)
		}
	case repository.MarkingOperationHandover:
		if act == nil {
			return repository.MarkingImporterOperation{}, false, &service.ValidationError{Field: "details", Message: "Заполните данные акта"}
		}
	}
	// ponytail: снимок — по всему складу импортёра (один запрос), как у CreateImporterShipment.
	stock, err := s.ImporterStock(ctx, importerID)
	if err != nil {
		return repository.MarkingImporterOperation{}, false, err
	}
	rows := make(map[shipmentItemKey]repository.MarkingImporterStockRow, len(stock))
	for _, row := range stock {
		rows[shipmentItemKey{row.FileID, row.SourceRow}] = row
	}
	var own []int64 // заказы позиций, строки которых есть на складе импортёра
	for i := range items {
		item := &items[i]
		row, ok := rows[shipmentItemKey{item.FileID, item.SourceRow}]
		item.FileName, item.Name, item.Article, item.Sizes = row.FileName, row.Name, row.Article, row.Sizes
		if ok {
			own = append(own, item.FileID)
		}
	}
	var redirect map[int64]int64 // клиент заказа → покупатель вместо него
	if kind == repository.MarkingOperationHandover {
		// Покупатели сверяются с клиентами заказов только своих строк: клиента чужого заказа по ответу не узнать — с любым
		// покупателем за чужую строку отказ один и тот же, без него — нехватка кодов ниже.
		clients, err := s.files.MarkingOrderClients(ctx, own)
		if err != nil {
			return repository.MarkingImporterOperation{}, false, err
		}
		var active []repository.MarkingClient // из кого выбирают покупателя вместо клиента заказа
		if len(act.redirect()) > 0 {
			if active, err = s.files.MarkingClients(ctx); err != nil {
				return repository.MarkingImporterOperation{}, false, err
			}
		}
		if err := act.validate(clients, active); err != nil {
			return repository.MarkingImporterOperation{}, false, err
		}
		redirect = act.redirect()
		if encoded, err = json.Marshal(act); err != nil {
			return repository.MarkingImporterOperation{}, false, fmt.Errorf("encode handover details: %w", err)
		}
	}
	id, err := s.files.CreateMarkingImporterOperation(ctx, importerID, kind, shipmentID, key, items, encoded, redirect)
	var short *repository.MarkingStockShortError
	switch {
	case errors.As(err, &short):
		message := "Кодов, не введённых в оборот, меньше, чем вы выбрали"
		if kind == repository.MarkingOperationHandover {
			message = "Введённых в оборот кодов меньше, чем вы передаёте"
		}
		return repository.MarkingImporterOperation{}, false, &ConflictError{Message: message, Short: short.Short}
	case errors.Is(err, repository.ErrMarkingRecipientGone):
		return repository.MarkingImporterOperation{}, false, &service.ValidationError{Field: "details.buyers", Message: "Клиенту нельзя передать: он отключён или у него нет входа"}
	case errors.Is(err, repository.ErrMarkingShipmentKeyTaken):
		// Одновременный запрос с тем же ключом успел первым: его операция — ответ и на этот.
		operation, found, err := s.repeatedImporterOperation(ctx, importerID, kind, shipmentID, key, items, act)
		if err == nil && !found {
			err = repository.ErrMarkingShipmentKeyTaken
		}
		return operation, false, err
	case err != nil:
		return repository.MarkingImporterOperation{}, false, err
	}
	if kind == repository.MarkingOperationHandover {
		s.notifyHandover(ctx, importerID, id, items)
	}
	operation, err = s.files.MarkingImporterOperation(ctx, id)
	return operation, err == nil, err
}

// repeatedImporterOperation — операция kind импортёра importerID с ключом запроса key: нет — found false; есть, но
// позиции, накладная от карго shipmentID или покупатели передачи (act, кому уходят коды) другие — ConflictError. Операция без накладной в снимке
// (repository.MarkingOperationItem) — сверяются только позиции.
func (s *Service) repeatedImporterOperation(ctx context.Context, importerID int64, kind string, shipmentID int64, key string, items []repository.MarkingShipmentItem, act *HandoverDetails) (repository.MarkingImporterOperation, bool, error) {
	operation, err := s.files.MarkingImporterOperationByKey(ctx, importerID, kind, key)
	if errors.Is(err, repository.ErrNotFound) {
		return repository.MarkingImporterOperation{}, false, nil
	}
	if err != nil {
		return repository.MarkingImporterOperation{}, false, err
	}
	same, err := sameShipmentItems(operation.Items, items)
	if err != nil {
		return repository.MarkingImporterOperation{}, false, err
	}
	var stored []repository.MarkingOperationItem
	if err := json.Unmarshal(operation.Items, &stored); err != nil {
		return repository.MarkingImporterOperation{}, false, err
	}
	if kind == repository.MarkingOperationHandover {
		// Кому уйдут коды, решает акт: тот же ключ с другим покупателем — не повтор. Остальное в акте (ИИН/БИН, документ) не сверяется.
		var saved HandoverDetails
		if len(operation.Details) > 0 {
			if err := json.Unmarshal(operation.Details, &saved); err != nil {
				return repository.MarkingImporterOperation{}, false, fmt.Errorf("decode handover details: %w", err)
			}
		}
		same = same && maps.Equal(saved.redirect(), act.redirect())
	}
	if !same || slices.ContainsFunc(stored, func(item repository.MarkingOperationItem) bool {
		return item.ImporterShipmentID != 0 && item.ImporterShipmentID != shipmentID
	}) {
		return repository.MarkingImporterOperation{}, false, errOperationKeyUsed
	}
	return operation, true, nil
}

// errOperationKeyUsed — ключ запроса уже у операции с другим составом, накладной или покупателем.
var errOperationKeyUsed = &ConflictError{Message: "Этот запрос уже использован для другой операции: обновите страницу"}

// ImporterOperationByKey — операция kind импортёра importerID с ключом запроса key: так страница импортёра после обрыва
// связи узнаёт, выполнена ли операция. Ключ не по формату — ошибка проверки, нет (в том числе чужая) —
// repository.ErrNotFound; сначала дожидается идущей операции импортёра, как ImporterShipmentByKey.
func (s *Service) ImporterOperationByKey(ctx context.Context, importerID int64, kind, key string) (repository.MarkingImporterOperation, error) {
	if !shipmentRequestKey.MatchString(key) {
		return repository.MarkingImporterOperation{}, errShipmentRequestKey
	}
	unlock, err := s.lockClient(ctx, importerID)
	if err != nil {
		return repository.MarkingImporterOperation{}, err
	}
	defer unlock()
	return s.files.MarkingImporterOperationByKey(ctx, importerID, kind, key)
}
