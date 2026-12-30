package marking

// Уведомления о том, что осталось после сотрудника, которого администратор отключил, удалил или сменил ему роль (основа —
// notifications.go): заказы, с которых снялось закрепление, и накладные, которые за него отклонила система. Заказы, что
// остались закреплены за отключённым импортёром, — NotifyImporterGone.

import (
	"context"
	"errors"
	"fmt"
	"log"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// StaffWork — что ждало сотрудника до правки: после неё этого уже не прочитать (у удалённого закреплений нет, ждавшие его
// накладные система отклонила).
type StaffWork struct {
	Orders []int64                        // закреплённые за ним заказы в работе (repository.MarkingImporterOrders)
	Bills  repository.MarkingWaitingBills // накладные, ждущие его решения
}

// StaffWork — что ждёт сотрудника userID; читать до его отключения, удаления или смены роли, потом — NotifyStaffLeft.
// Уведомления выключены или не прочитано (причина — в журнал) — пусто: правка сотрудника от этого не падает.
//
// ponytail: накладная, отправленная сотруднику между этим чтением и правкой, останется без уведомления об отказе; отдавать
// отклонённые накладные из самой транзакции (repository.UpdateUser, DeleteUser), если такое станет заметно. Каждая запись
// потом перечитывается по одной, и ответ на правку этого ждёт: одним запросом — если у сотрудника их станут сотни.
func (s *Service) StaffWork(ctx context.Context, userID int64) StaffWork {
	if s.Notifications == nil {
		return StaffWork{}
	}
	ctx, cancel := context.WithTimeout(ctx, noticeTimeout)
	defer cancel()
	orders, err := s.Notifications.MarkingImporterOrders(ctx, userID)
	if err != nil {
		log.Printf("marking notifications: orders of %d not read: %v", userID, err)
		return StaffWork{}
	}
	bills, err := s.Notifications.MarkingWaitingBills(ctx, userID)
	if err != nil {
		log.Printf("marking notifications: waiting bills of %d not read: %v", userID, err)
		return StaffWork{}
	}
	return StaffWork{Orders: orders, Bills: bills}
}

// NotifyStaffLeft — администратор отключил, удалил сотрудника или сменил ему роль; work — что ждало сотрудника до этого
// (StaffWork). Заказы, с которых снялось закрепление (импортёра удалили), снова свободны: узнают владельцы и остальные
// импортёры. Накладные, которые за него отклонила система, — тот, к кому вернулись коды: отправитель (ушёл логист), логист
// (ушёл импортёр), импортёр (ушёл клиент), а отключён и он — администраторы (notifyStockReturned). Накладная ещё ждёт (правка её получателя не тронула) — ничего. Узнаёт и сам
// администратор, если он среди получателей: это не эхо его действия, а то, что после него осталось. Каждая запись
// перечитывается, и уведомление — только о том, что действительно изменилось: вызывать можно и после правки с ошибкой (она
// могла записаться, а упасть — следующий за ней шаг).
func (s *Service) NotifyStaffLeft(ctx context.Context, work StaffWork) {
	if s.Notifications == nil {
		return
	}
	ctx = WithActor(ctx, 0)
	var free []repository.MarkingFile
	for _, id := range work.Orders {
		file, ok := s.noticeOrder(ctx, id)
		if !ok || file.AssigneeID != nil {
			continue
		}
		s.notifyOwner(ctx, ownerNotice(NoticeOrderReleased, "Импортёр заказа удалён — заказ ждёт другого импортёра", file), file)
		if _, isFree := orderImporter(file); isFree {
			free = append(free, file)
		}
	}
	// Импортёрам — одно уведомление, сколько бы заказов ни освободилось: у удалённого их могли быть десятки.
	switch len(free) {
	case 0:
	case 1:
		s.notifyFree(ctx, 0, free[0])
	default:
		s.notifyImporters(ctx, 0, repository.MarkingNotification{Kind: NoticeOrderFree,
			Title: fmt.Sprintf("Свободные заказы на модерации: %d", len(free))})
	}
	for _, id := range work.Bills.Cargo {
		shipment := s.noticeShipment(ctx, id)
		if last := lastDecided(shipment); last != nil && last.BySystem && shipment.Status != repository.MarkingShipmentSent {
			s.notifySender(ctx, 0, NoticeCargoBillRejected, "Коды по накладной № %d вернулись на склад", last.Note, nil, shipment, nil)
		}
	}
	// Срок чтения — на каждую накладную свой; накладные — в виде для ответа: id удалённого раньше логиста или импортёра — 0,
	// а не администратор-наследник.
	for _, id := range work.Bills.Importer {
		readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
		shipment, err := s.files.MarkingImporterShipment(readCtx, id)
		cancel()
		if shipment = importerShipmentView(shipment); err != nil {
			logBillNotRead(id, err)
		} else if shipment.RejectedBySystem && shipment.Status == repository.MarkingShipmentRejected {
			s.notifyImporterDecision(ctx, 0, NoticeImporterBillRejected, "Накладная № %d отклонена — коды вернулись к вам", shipment.Note, shipment)
		}
	}
	for _, id := range work.Bills.Client {
		readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
		shipment, err := s.files.MarkingClientShipment(readCtx, id)
		cancel()
		if shipment = clientShipmentView(shipment); err != nil {
			logBillNotRead(id, err)
		} else if shipment.RejectedBySystem && shipment.Status == repository.MarkingShipmentRejected {
			s.notify(ctx, 0, toImporter, repository.MarkingNotification{Kind: NoticeClientBillRejected, FileID: s.billOrder(ctx, shipment), BillID: &id,
				Title: fmt.Sprintf("Накладная № %d отклонена — коды вернулись к вам", id), Detail: shipment.ClientName + " · " + shipment.Note}, shipment.ImporterID)
			s.notifyStockReturned(ctx, shipment, shipment.Note)
		}
	}
}

// logBillNotRead — накладная id не прочитана ради уведомления: в журнал, кроме «её уже нет».
func logBillNotRead(id int64, err error) {
	if !errors.Is(err, repository.ErrNotFound) {
		log.Printf("marking bill %d: not read for notification: %v", id, err)
	}
}
