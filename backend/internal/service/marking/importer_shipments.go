package marking

// Склад карго и передачи кодов импортёру — шаг после передач клиент → карго (shipments.go): принятые карго коды лежат на
// его складе (CargoStock), карго отправляет их импортёру, выбранному из списка (CreateImporterShipment), импортёр
// принимает (целиком или без не приехавших коробок) или отклоняет передачу с причиной (отклонённая и не приехавшие
// коробки возвращают коды карго); пока он не решил, карго может вернуть строки себе (RecallImporterRows). Ошибочную приёмку
// импортёр отменяет, пока не ввёл коды в оборот (UndoImporterShipment).

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"slices"
	"strconv"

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

// Importers — кому карго может отправить коды и кого поставщик или клиент выбирает импортёром заказа: действующие импортёры по имени.
func (s *Service) Importers(ctx context.Context) ([]repository.MarkingImporter, error) {
	return s.files.MarkingImporters(ctx)
}

// CreateImporterShipment — карго cargoID отправляет импортёру importerID коды со своего склада: items — FileID,
// SourceRow, Count (название заказа и ячейки строки берутся со склада карго, присланные не используются). Правила — как
// у CreateShipment: requestKey (nil — без ключа) с тем же содержимым возвращает уже созданную передачу (created false)
// до остальных проверок, с другим — ConflictError; импортёра нет, не импортёр или заблокирован — ошибка проверки;
// позиции — checkShipmentItems; в заказе есть строки, ждущие приёмки карго, — ConflictError без Short; кодов строки у
// карго меньше count (в том числе строки нет на его складе) — ConflictError с Short по всем таким
// позициям; ничего не записано. Передача — в виде для ответа (importerShipmentView).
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
	case errors.Is(err, repository.ErrMarkingCargoWaiting):
		return repository.MarkingImporterShipment{}, false, &ConflictError{Message: "Сначала примите или отклоните все накладные этого заказа"}
	case errors.As(err, &short):
		return repository.MarkingImporterShipment{}, false, &ConflictError{Message: "У вас меньше кодов, чем вы отправляете", Short: short.Short}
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
	if shipment, err = s.files.MarkingImporterShipment(ctx, id); err != nil {
		return shipment, false, err
	}
	s.notify(ctx, cargoID, toImporter, repository.MarkingNotification{Kind: NoticeImporterBill, BillID: &id,
		Title:  fmt.Sprintf("Логистика отправила накладную № %d", id),
		Detail: fmt.Sprintf("%s · кодов: %d", shipment.CargoName, shipment.CodeCount)}, importerID)
	s.notifyOtherImporter(ctx, shipment, items)
	return shipment, true, nil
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

// ImporterShipments — передачи, адресованные импортёру importerID (в виде для ответа); новые сверху.
func (s *Service) ImporterShipments(ctx context.Context, importerID int64) ([]repository.MarkingImporterShipment, error) {
	shipments, err := s.files.MarkingImporterShipments(ctx, importerID)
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

// AcceptImporterShipment — импортёр importerID принимает адресованную ему передачу id; count — сколько кодов в ней он
// видел (0 — не сверять). missing — что не приехало: коробки Boxes строки, пусто (или все её коробки) — вся строка; их
// коды возвращаются карго, строка без единой коробки — отклонённая; note — причина (обязательна при missing, до
// maxStageNote знаков; иначе не используется). Нет или чужая — repository.ErrNotFound; коробки нет в передаче, не
// приехало ничего — ошибка проверки; уже решена, карго изменил передачу (count) — ConflictError. Возвращает передачу.
func (s *Service) AcceptImporterShipment(ctx context.Context, id, importerID int64, count int, missing []repository.MarkingShipmentMissing, note string) (repository.MarkingImporterShipment, error) {
	var err error
	if len(missing) == 0 {
		note = ""
	} else {
		if note, err = requiredNote(note, "Укажите причину: что не приехало"); err != nil {
			return repository.MarkingImporterShipment{}, err
		}
		count, err = s.importerShipmentMissing(ctx, id, importerID, count, missing)
	}
	if err == nil {
		err = s.files.AcceptMarkingImporterShipment(ctx, id, importerID, count, missing, note)
	}
	if err != nil {
		return repository.MarkingImporterShipment{}, importerDecisionError(err)
	}
	shipment, err := s.files.MarkingImporterShipment(ctx, id)
	shipment = importerShipmentView(shipment)
	if err == nil {
		title := "Импортёр принял накладную № %d"
		if len(missing) > 0 {
			title += " — с недостачей"
		}
		s.readBill(ctx, importerID, id, NoticeImporterBill)
		s.notifyImporterDecision(ctx, importerID, NoticeImporterBillAccepted, title, note, shipment)
	}
	return shipment, err
}

// importerShipmentMissing — недостача missing передачи id импортёру importerID (wholeShipmentMissing); нет или чужая —
// repository.ErrNotFound.
func (s *Service) importerShipmentMissing(ctx context.Context, id, importerID int64, count int, missing []repository.MarkingShipmentMissing) (int, error) {
	shipment, err := s.files.MarkingImporterShipment(ctx, id)
	switch {
	case err != nil:
		return 0, err
	case shipment.ImporterID != importerID:
		return 0, repository.ErrNotFound
	}
	return s.wholeShipmentMissing(ctx, id, shipment.Status, shipment.CodeCount, count, missing, s.files.MarkingImporterShipmentCodes)
}

// shipmentCodes — чтение кодов передачи по id (repository: импортёру или клиенту).
type shipmentCodes func(ctx context.Context, id int64) ([]repository.MarkingCode, error)

// wholeShipmentMissing — недостача missing своей передачи id, которую решают целиком (импортёру, клиенту): коробки — в
// коды (missingCodes, на месте). Состояние передачи (status, codeCount) проверяется до коробок, как в shipmentMissing
// (ошибки — repository); не приехало ничего — ошибка проверки. Возвращает codeCount — количество кодов прочитанной
// передачи: изменится до записи — репозиторий откажет.
func (s *Service) wholeShipmentMissing(ctx context.Context, id int64, status string, codeCount, count int, missing []repository.MarkingShipmentMissing, codesOf shipmentCodes) (int, error) {
	switch {
	case status != repository.MarkingShipmentSent:
		return 0, repository.ErrMarkingShipmentDecided
	case count > 0 && count != codeCount:
		return 0, repository.ErrMarkingShipmentRowChanged
	}
	codes, err := codesOf(ctx, id)
	if err != nil {
		return 0, err
	}
	if err := s.missingCodes(ctx, codes, missing); err != nil {
		return 0, err
	}
	returned := 0
	for _, m := range missing {
		returned += len(m.Codes)
	}
	if returned >= codeCount {
		return 0, &service.ValidationError{Field: "rows", Message: "Не приехала ни одна коробка: отклоните передачу"}
	}
	return codeCount, nil
}

// importerDecisionError — ошибка решения импортёра по передаче (repository) для ответа; остальные — как есть.
func importerDecisionError(err error) error {
	switch {
	case errors.Is(err, repository.ErrMarkingShipmentDecided):
		return errShipmentDecided
	case errors.Is(err, repository.ErrMarkingShipmentRowChanged):
		return &ConflictError{Message: "Логистика изменила передачу: обновите страницу"}
	case errors.Is(err, repository.ErrMarkingShipmentRowMissing):
		return &service.ValidationError{Field: "rows", Message: "Такой строки нет в передаче: обновите страницу"}
	}
	return err
}

// ImporterShipmentBoxes — коробки позиций ждущей приёмки передачи id импортёру importerID, как ShipmentBoxes; уже
// решена — пусто.
func (s *Service) ImporterShipmentBoxes(ctx context.Context, id, importerID int64) ([]ShipmentBoxRow, error) {
	shipment, err := s.files.MarkingImporterShipment(ctx, id)
	if err != nil {
		return nil, err
	}
	if shipment.ImporterID != importerID {
		return nil, repository.ErrNotFound
	}
	return s.wholeShipmentBoxes(ctx, id, shipment.Status, shipment.Items, s.files.MarkingImporterShipmentCodes)
}

// wholeShipmentBoxes — коробки позиций stored своей передачи id, которую решают целиком (импортёру, клиенту); уже решена
// (status) — пусто.
func (s *Service) wholeShipmentBoxes(ctx context.Context, id int64, status string, stored repository.JSON, codesOf shipmentCodes) ([]ShipmentBoxRow, error) {
	if status != repository.MarkingShipmentSent {
		return []ShipmentBoxRow{}, nil
	}
	var items []repository.MarkingShipmentItem // у ждущей передачи решений по позициям нет: ждут все
	if err := json.Unmarshal(stored, &items); err != nil {
		return nil, err
	}
	codes, err := codesOf(ctx, id)
	if err != nil {
		return nil, err
	}
	return s.boxRows(ctx, items, codes)
}

// ShipmentTable — строки накладной таблицей, как на странице заказа: Fields — поля сайта (fieldOrder, только ключ и
// название), без markFields и полей правила.
type ShipmentTable struct {
	Fields []Field            `json:"fields"`
	Rows   []ShipmentTableRow `json:"rows"`
}

// ShipmentTableRow — строка заказа в накладной: Cells — непустые значения полей Fields, BoxCode — код коробки (rowBox),
// Photo — превью фото (FileThumbs); нет — пусто. Rule — только в накладной импортёру (ImporterShipmentRows), клиенту — nil.
type ShipmentTableRow struct {
	FileID    int64             `json:"fileId"`
	SourceRow int               `json:"sourceRow"`
	Cells     map[string]string `json:"cells"`
	BoxCode   string            `json:"boxCode"`
	Photo     string            `json:"photo"`
	Rule      *ShipmentRule     `json:"rule,omitempty"`
}

// ShipmentRule — поля правила строки заказа для окна «Ввести в оборот» (только импортёру): Tnved и Document — ячейки,
// пересчитанные по текущему правилу, как на странице заказа; Parts — документ правила с таким же текстом (вид, номер,
// даты), нет такого (документ вписан вручную) — nil.
type ShipmentRule struct {
	Tnved    string        `json:"tnved"`
	Document string        `json:"document"`
	Parts    *RuleDocument `json:"parts,omitempty"`
}

// ownImporterShipment — передача id, адресованная импортёру importerID; нет или чужая — repository.ErrNotFound.
func (s *Service) ownImporterShipment(ctx context.Context, id, importerID int64) (repository.MarkingImporterShipment, error) {
	shipment, err := s.files.MarkingImporterShipment(ctx, id)
	if err == nil && shipment.ImporterID != importerID {
		return repository.MarkingImporterShipment{}, repository.ErrNotFound
	}
	return shipment, err
}

// ImporterShipmentRows — строки передачи id импортёру importerID в любом её состоянии (shipmentTable), с полями
// правила (ShipmentRule).
func (s *Service) ImporterShipmentRows(ctx context.Context, id, importerID int64) (*ShipmentTable, error) {
	shipment, err := s.ownImporterShipment(ctx, id, importerID)
	if err != nil {
		return nil, err
	}
	rules, err := s.Rules(ctx)
	if err != nil {
		return nil, fmt.Errorf("read marking rules: %w", err)
	}
	return s.shipmentTable(ctx, shipment.Items, &rules)
}

// ImporterShipmentPhoto — фото строки sourceRow заказа fileID из передачи id импортёру importerID (shipmentPhoto).
func (s *Service) ImporterShipmentPhoto(ctx context.Context, id, importerID, fileID int64, sourceRow int) ([]byte, error) {
	shipment, err := s.ownImporterShipment(ctx, id, importerID)
	if err != nil {
		return nil, err
	}
	return s.shipmentPhoto(ctx, shipment.Items, fileID, sourceRow)
}

// shipmentTable — строки заказов по позициям stored своей накладной, в их порядке; заказа или строки уже нет — позиции
// нет. Фото не прочитались — строки без фото (причина — в журнал). rules — правило для ShipmentTableRow.Rule: только в
// накладной импортёру, nil — без полей правила.
func (s *Service) shipmentTable(ctx context.Context, stored repository.JSON, rules *Rules) (*ShipmentTable, error) {
	var items []repository.MarkingShipmentItem
	if err := json.Unmarshal(stored, &items); err != nil {
		return nil, err
	}
	files := make([]int64, len(items))
	for i, item := range items {
		files[i] = item.FileID
	}
	rows, err := s.orderRows(ctx, files, rules)
	if err != nil {
		return nil, err
	}
	table := &ShipmentTable{Fields: make([]Field, len(fieldOrder)), Rows: []ShipmentTableRow{}}
	for i, field := range Fields()[:len(fieldOrder)] {
		table.Fields[i] = Field{Key: field.Key, Title: field.Title}
	}
	thumbs := map[int64]map[string]string{}
	for _, item := range items {
		row, ok := rows[shipmentItemKey{item.FileID, item.SourceRow}]
		if !ok {
			continue
		}
		photos, read := thumbs[item.FileID]
		if !read {
			if photos, err = s.FileThumbs(ctx, item.FileID); err != nil {
				log.Printf("marking file %d: shipment rows without photos: %v", item.FileID, err)
			}
			thumbs[item.FileID] = photos
		}
		cells := map[string]string{}
		for _, field := range fieldOrder {
			if value := row.Cells[field.Key].Value; value != "" {
				cells[field.Key] = value
			}
		}
		var rule *ShipmentRule
		if rules != nil {
			document := row.Cells["document"].Value
			rule = &ShipmentRule{Tnved: row.Cells["tnved"].Value, Document: document, Parts: rules.documentByText(document)}
		}
		table.Rows = append(table.Rows, ShipmentTableRow{FileID: item.FileID, SourceRow: item.SourceRow, Cells: cells,
			BoxCode: rowBox(row), Photo: photos[strconv.Itoa(item.SourceRow)], Rule: rule})
	}
	return table, nil
}

// shipmentPhoto — фото строки (FilePhoto), только если она есть среди позиций stored своей накладной; иначе —
// repository.ErrNotFound.
func (s *Service) shipmentPhoto(ctx context.Context, stored repository.JSON, fileID int64, sourceRow int) ([]byte, error) {
	var items []repository.MarkingShipmentItem
	if err := json.Unmarshal(stored, &items); err != nil {
		return nil, err
	}
	if !slices.ContainsFunc(items, func(item repository.MarkingShipmentItem) bool {
		return item.FileID == fileID && item.SourceRow == sourceRow
	}) {
		return nil, repository.ErrNotFound
	}
	return s.FilePhoto(ctx, fileID, sourceRow)
}

// UndoImporterShipment — импортёр importerID отменяет ошибочную приёмку адресованной ему передачи id: она снова ждёт
// решения (repository.UndoMarkingImporterShipment). Нет или чужая — repository.ErrNotFound; не принята, коды уже в
// обороте, принята с недостачей, логиста больше нет — ConflictError, ничего не изменено. Возвращает передачу; передача без
// логистики удалена, её коды снова у заказа — deleted, передача пустая.
func (s *Service) UndoImporterShipment(ctx context.Context, id, importerID int64) (shipment repository.MarkingImporterShipment, deleted bool, err error) {
	deleted, err = s.files.UndoMarkingImporterShipment(ctx, id, importerID)
	if err != nil {
		switch {
		case errors.Is(err, repository.ErrMarkingShipmentNotAccepted):
			err = &ConflictError{Message: "Передача не принята: обновите страницу"}
		case errors.Is(err, repository.ErrMarkingShipmentCirculated):
			err = &ConflictError{Message: "Коды передачи уже введены в оборот: приёмку отменить нельзя"}
		case errors.Is(err, repository.ErrMarkingShipmentPartial):
			err = &ConflictError{Message: "Передача принята с недостачей, часть кодов уже вернулась логистике: приёмку отменить нельзя"}
		case errors.Is(err, repository.ErrMarkingCargoGone):
			err = &ConflictError{Message: "Логиста, который отправил передачу, больше нет: приёмку отменить нельзя"}
		}
		return repository.MarkingImporterShipment{}, false, err
	}
	if deleted {
		return repository.MarkingImporterShipment{}, true, nil
	}
	shipment, err = s.files.MarkingImporterShipment(ctx, id)
	shipment = importerShipmentView(shipment)
	if err == nil {
		s.notifyImporterDecision(ctx, importerID, NoticeImporterBillUndone, "Импортёр отменил приёмку накладной № %d", "", shipment)
	}
	return shipment, false, err
}

// RecallImporterRows — карго cargoID возвращает себе строки rows из всех своих передач импортёрам, ещё ждущих приёмки
// (repository.RecallMarkingImporterShipmentRows). rows пуст или слишком много — ошибка проверки; хоть у одной строки
// ждущих кодов у импортёра нет — ConflictError, ничего не изменено.
func (s *Service) RecallImporterRows(ctx context.Context, cargoID int64, rows []repository.MarkingShipmentRow) error {
	if err := checkShipmentRows(rows); err != nil {
		return err
	}
	recalled, err := s.files.RecallMarkingImporterShipmentRows(ctx, cargoID, rows)
	switch {
	case errors.Is(err, repository.ErrMarkingShipmentDecided):
		return &ConflictError{Message: "Импортёр уже принял или отклонил эту передачу: обновите страницу"}
	case errors.Is(err, repository.ErrMarkingShipmentRowMissing):
		return &ConflictError{Message: "Эти коды импортёру не отправлены"}
	case err != nil:
		return err
	}
	s.notifyRecalled(ctx, cargoID, recalled)
	return nil
}

// RejectImporterShipment — импортёр importerID отклоняет адресованную ему передачу id с причиной note (обязательна, до
// maxStageNote знаков): коды возвращаются карго. count и ошибки — как AcceptImporterShipment. Возвращает передачу.
func (s *Service) RejectImporterShipment(ctx context.Context, id, importerID int64, count int, note string) (repository.MarkingImporterShipment, error) {
	note, err := requiredNote(note, "Укажите причину отклонения")
	if err != nil {
		return repository.MarkingImporterShipment{}, err
	}
	if err := s.files.RejectMarkingImporterShipment(ctx, id, importerID, count, note); err != nil {
		return repository.MarkingImporterShipment{}, importerDecisionError(err)
	}
	shipment, err := s.files.MarkingImporterShipment(ctx, id)
	shipment = importerShipmentView(shipment)
	if err == nil {
		s.readBill(ctx, importerID, id, NoticeImporterBill)
		s.notifyImporterDecision(ctx, importerID, NoticeImporterBillRejected, "Импортёр отклонил накладную № %d", note, shipment)
	}
	return shipment, err
}
