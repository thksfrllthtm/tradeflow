package marking

// Приёмка клиентом — шаг после склада импортёра (importer_operations.go): накладные, которые создала передача клиенту
// (repository.CreateMarkingImporterOperation). Клиент принимает накладную (целиком или без не приехавших коробок) или
// отклоняет с причиной — отклонённое и не приехавшее снова у импортёра в обороте; приёмку без недостачи он может отменить.
// Пока он не решил, импортёр может отозвать её целиком. Клиент видит только накладную, её строки и коробки: доступа к самому заказу она не даёт.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// ClientShipments — накладные, адресованные клиенту userID, а при importer — отправленные импортёром userID (в виде для
// ответа); новые сверху. Отправителю — ещё и накладная логистики, из которой переданы коды: по ней «Приёмка» находит
// накладную клиенту, которую можно отозвать.
func (s *Service) ClientShipments(ctx context.Context, userID int64, importer bool) ([]repository.MarkingClientShipment, error) {
	shipments, err := s.files.MarkingClientShipments(ctx, userID, importer)
	for i := range shipments {
		from := shipments[i].ImporterShipmentID
		shipments[i] = clientShipmentView(shipments[i])
		if importer {
			shipments[i].ImporterShipmentID = from
		}
	}
	return shipments, err
}

// clientShipmentView — накладная для ответа, как importerShipmentView: id удалённых импортёра и клиента — 0; номер
// накладной логистики клиенту не показывают.
func clientShipmentView(shipment repository.MarkingClientShipment) repository.MarkingClientShipment {
	shipment.ImporterShipmentID = 0
	if shipment.ImporterDeleted {
		shipment.ImporterID = 0
	}
	if shipment.ClientDeleted {
		shipment.ClientID = 0
	}
	return shipment
}

// ownClientShipment — накладная id, адресованная клиенту clientID; нет или чужая — repository.ErrNotFound.
func (s *Service) ownClientShipment(ctx context.Context, id, clientID int64) (repository.MarkingClientShipment, error) {
	shipment, err := s.files.MarkingClientShipment(ctx, id)
	if err == nil && shipment.ClientID != clientID {
		return repository.MarkingClientShipment{}, repository.ErrNotFound
	}
	return shipment, err
}

// AcceptClientShipment — клиент clientID принимает адресованную ему накладную id; count, missing, note и ошибки — как у
// AcceptImporterShipment, коды недостачи возвращаются импортёру. Возвращает накладную.
func (s *Service) AcceptClientShipment(ctx context.Context, id, clientID int64, count int, missing []repository.MarkingShipmentMissing, note string) (repository.MarkingClientShipment, error) {
	var err error
	if len(missing) == 0 {
		note = ""
	} else {
		if note, err = requiredNote(note, "Укажите причину: что не приехало"); err != nil {
			return repository.MarkingClientShipment{}, err
		}
		var shipment repository.MarkingClientShipment
		if shipment, err = s.ownClientShipment(ctx, id, clientID); err == nil {
			count, err = s.wholeShipmentMissing(ctx, id, shipment.Status, shipment.CodeCount, count, missing, s.files.MarkingClientShipmentCodes)
		}
	}
	if err == nil {
		err = s.files.AcceptMarkingClientShipment(ctx, id, clientID, count, missing, note)
	}
	if err != nil {
		return repository.MarkingClientShipment{}, clientDecisionError(err)
	}
	shipment, err := s.files.MarkingClientShipment(ctx, id)
	shipment = clientShipmentView(shipment) // у удалённого импортёра id — 0: наследнику-администратору уведомление не идёт
	if err == nil {
		title := fmt.Sprintf("Клиент принял накладную № %d", id)
		if len(missing) > 0 {
			title += " с недостачей"
		}
		s.readBill(ctx, clientID, id, NoticeClientBillSent)
		s.notify(ctx, clientID, toImporter, repository.MarkingNotification{Kind: NoticeClientBillAccepted, Title: title,
			Detail: noticeDetail(shipment.ClientName, note), FileID: s.billOrder(ctx, shipment), BillID: &id}, shipment.ImporterID)
		if len(missing) > 0 {
			s.notifyStockReturned(ctx, shipment, note)
		}
		var items []repository.MarkingShipmentItem
		if err := json.Unmarshal(shipment.Items, &items); err != nil {
			log.Printf("marking client shipment %d: items not read for notification: %v", id, err)
		}
		var files []int64
		for _, item := range items {
			if item.Status != repository.MarkingShipmentRejected { // не приехала вся строка
				files = append(files, item.FileID)
			}
		}
		s.notifyDelivered(ctx, "Клиент принял коды", shipment.ImporterID, clientID, files)
	}
	return shipment, err
}

// RejectClientShipment — клиент clientID отклоняет адресованную ему накладную id с причиной note, как
// RejectImporterShipment: коды возвращаются импортёру. Возвращает накладную.
func (s *Service) RejectClientShipment(ctx context.Context, id, clientID int64, count int, note string) (repository.MarkingClientShipment, error) {
	note, err := requiredNote(note, "Укажите причину отклонения")
	if err != nil {
		return repository.MarkingClientShipment{}, err
	}
	if err := s.files.RejectMarkingClientShipment(ctx, id, clientID, count, note); err != nil {
		return repository.MarkingClientShipment{}, clientDecisionError(err)
	}
	shipment, err := s.files.MarkingClientShipment(ctx, id)
	shipment = clientShipmentView(shipment)
	if err == nil {
		s.readBill(ctx, clientID, id, NoticeClientBillSent)
		s.notify(ctx, clientID, toImporter, repository.MarkingNotification{Kind: NoticeClientBillRejected, FileID: s.billOrder(ctx, shipment), BillID: &id,
			Title: fmt.Sprintf("Клиент отклонил накладную № %d", id), Detail: shipment.ClientName + " · " + note}, shipment.ImporterID)
		s.notifyStockReturned(ctx, shipment, note)
	}
	return shipment, err
}

// UndoClientShipment — клиент clientID отменяет ошибочную приёмку адресованной ему накладной id: она снова ждёт его решения
// (repository.UndoMarkingClientShipment). Нет или чужая — repository.ErrNotFound; не принята, принята с недостачей, импортёра
// больше нет — ConflictError, ничего не изменено. Возвращает накладную.
func (s *Service) UndoClientShipment(ctx context.Context, id, clientID int64) (repository.MarkingClientShipment, error) {
	if err := s.files.UndoMarkingClientShipment(ctx, id, clientID); err != nil {
		switch {
		case errors.Is(err, repository.ErrMarkingShipmentNotAccepted):
			err = &ConflictError{Message: "Передача не принята: обновите страницу"}
		case errors.Is(err, repository.ErrMarkingShipmentPartial):
			err = &ConflictError{Message: "Передача принята с недостачей, часть кодов уже вернулась импортёру: приёмку отменить нельзя"}
		case errors.Is(err, repository.ErrMarkingImporterGone):
			err = &ConflictError{Message: "Импортёра, который отправил передачу, больше нет: приёмку отменить нельзя"}
		}
		return repository.MarkingClientShipment{}, err
	}
	shipment, err := s.files.MarkingClientShipment(ctx, id)
	shipment = clientShipmentView(shipment)
	if err == nil {
		s.notify(ctx, clientID, toImporter, repository.MarkingNotification{Kind: NoticeClientBillUndone, FileID: s.billOrder(ctx, shipment), BillID: &id,
			Title: fmt.Sprintf("Клиент отменил приёмку накладной № %d", id), Detail: shipment.ClientName}, shipment.ImporterID)
	}
	return shipment, err
}

// billOrder — заказ накладной shipment для ссылки уведомления, если этот заказ создал её импортёр или другой импортёр (заказ
// передали, RecallClientShipment): такую накладную он видит на странице заказа («Передачи»). Заказ клиента, который он лишь
// ведёт, — nil: накладной там нет, сайт поведёт в «Приёмку»,
// где её коды — в накладной от логистики. Заказов несколько — решает заказ первой позиции; состав или доступ не прочитан —
// тоже nil: действие уже выполнено и от этого не падает.
func (s *Service) billOrder(ctx context.Context, shipment repository.MarkingClientShipment) *int64 {
	if s.Notifications == nil {
		return nil
	}
	var items []repository.MarkingShipmentItem
	if json.Unmarshal(shipment.Items, &items) != nil || len(items) == 0 {
		return nil
	}
	id := items[0].FileID
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	access, err := s.files.MarkingFileAccess(ctx, id)
	if err != nil && !errors.Is(err, repository.ErrNotFound) {
		log.Printf("marking file %d: access not read for notification: %v", id, err)
	}
	if err != nil || access.Owner != shipment.ImporterID && access.OwnerRole != repository.RoleImporter {
		return nil
	}
	return &id
}

// clientDecisionError — как importerDecisionError; состав накладной клиенту не меняется, поэтому другое количество —
// устаревшая или чужая страница.
func clientDecisionError(err error) error {
	if errors.Is(err, repository.ErrMarkingShipmentRowChanged) {
		return &ConflictError{Message: "Передача изменилась: обновите страницу"}
	}
	return importerDecisionError(err)
}

// ClientShipmentBoxes — коробки позиций ждущей приёмки накладной id клиенту clientID, как ImporterShipmentBoxes.
func (s *Service) ClientShipmentBoxes(ctx context.Context, id, clientID int64) ([]ShipmentBoxRow, error) {
	shipment, err := s.ownClientShipment(ctx, id, clientID)
	if err != nil {
		return nil, err
	}
	return s.wholeShipmentBoxes(ctx, id, shipment.Status, shipment.Items, s.files.MarkingClientShipmentCodes)
}

// ClientShipmentRows — строки накладной id клиенту clientID, как ImporterShipmentRows.
func (s *Service) ClientShipmentRows(ctx context.Context, id, clientID int64) (*ShipmentTable, error) {
	shipment, err := s.ownClientShipment(ctx, id, clientID)
	if err != nil {
		return nil, err
	}
	return s.shipmentTable(ctx, shipment.Items, nil)
}

// ClientShipmentPhoto — фото строки из накладной id клиенту clientID, как ImporterShipmentPhoto.
func (s *Service) ClientShipmentPhoto(ctx context.Context, id, clientID, fileID int64, sourceRow int) ([]byte, error) {
	shipment, err := s.ownClientShipment(ctx, id, clientID)
	if err != nil {
		return nil, err
	}
	return s.shipmentPhoto(ctx, shipment.Items, fileID, sourceRow)
}

// RecallClientShipment — импортёр importerID отзывает свою ждущую накладную id целиком: она удаляется, коды снова у него
// в обороте. Нет или чужая — repository.ErrNotFound, клиент уже решил — ConflictError. Отзывает он только накладную
// заказов, автор которых — он сам или другой импортёр: заказы передают между импортёрами (Assign), и прежний автор
// отзывает то, что успел отправить. Заказ клиента, поставщика или сотрудника, который он лишь обрабатывает (или автор
// которого неизвестен), — ForbiddenError, такую передачу исправляет клиент, отклонив её. admin — отзывает администратор
// за отключённого импортёра importerID (ActingImporter): ему заказ не важен — ждать, пока клиент отклонит ошибочную
// передачу, некому, импортёр сам уже не поправит.
func (s *Service) RecallClientShipment(ctx context.Context, id, importerID int64, admin bool) error {
	shipment, err := s.files.MarkingClientShipment(ctx, id)
	if err != nil {
		return err
	}
	if shipment.ImporterID != importerID {
		return repository.ErrNotFound
	}
	var items []repository.MarkingShipmentItem
	if !admin {
		if err := json.Unmarshal(shipment.Items, &items); err != nil {
			return fmt.Errorf("read marking client shipment items: %w", err)
		}
	}
	for _, item := range items {
		access, err := s.files.MarkingFileAccess(ctx, item.FileID)
		if err != nil && !errors.Is(err, repository.ErrNotFound) {
			return err
		}
		if err != nil || access.Owner != importerID && access.OwnerRole != repository.RoleImporter {
			return &ForbiddenError{Message: "В накладной есть заказ, который создал не импортёр: отозвать её нельзя, её может отклонить клиент"}
		}
	}
	err = s.files.RecallMarkingClientShipment(ctx, id, importerID)
	if errors.Is(err, repository.ErrMarkingShipmentDecided) {
		return &ConflictError{Message: "Клиент уже принял или отклонил эту передачу: обновите страницу"}
	}
	if err != nil {
		return err
	}
	// Накладной больше нет — ссылки на неё тоже, а «примите накладную» прочитано.
	s.readBill(ctx, shipment.ClientID, id, NoticeClientBillSent)
	s.notify(ctx, importerID, toClient, repository.MarkingNotification{Kind: NoticeClientBillRecalled,
		Title: fmt.Sprintf("Импортёр отозвал накладную № %d", id)}, shipment.ClientID)
	if admin {
		// Коды снова на складе отключённого импортёра: знать должны все администраторы, а не только отозвавший.
		s.notifyStockReturned(ctx, clientShipmentView(shipment), "накладная отозвана")
	}
	return nil
}
