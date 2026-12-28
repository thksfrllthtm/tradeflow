package marking

// Уведомления участникам маркировок (колокольчик в шапке сайта): событие записывается каждому адресату, кроме того, кто сам
// его совершил. Сейчас — события для импортёра; вызовы — в функциях самих действий, после успешной записи.

import (
	"context"
	"errors"
	"fmt"
	"log"
	"slices"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// NotificationRepository — уведомления в БД; список и отметка «прочитано» — только своих.
type NotificationRepository interface {
	CreateMarkingNotifications(ctx context.Context, role string, items []repository.MarkingNotification) error
	MarkingNotifications(ctx context.Context, userID, before int64, limit int) ([]repository.MarkingNotification, error)
	MarkingNotificationsUnread(ctx context.Context, userID int64) (int, error)
	ReadMarkingNotifications(ctx context.Context, userID int64, ids []int64) error
}

// Коды событий (MarkingNotification.Kind): по ним сайт решает, куда ведёт ссылка.
const (
	NoticeOrderSent            = "order_sent"
	NoticeOrderResent          = "order_resent"
	NoticeOrderFree            = "order_free"
	NoticeRowsResent           = "rows_resent"
	NoticeOrderAssigned        = "order_assigned"
	NoticeOrderUnassigned      = "order_unassigned"
	NoticeEditAsked            = "edit_asked"
	NoticeRowsAsked            = "rows_asked"
	NoticeImporterBill         = "importer_bill"
	NoticeImporterBillRecalled = "importer_bill_recalled"
	NoticeClientBillAccepted   = "client_bill_accepted"
	NoticeClientBillRejected   = "client_bill_rejected"
)

const (
	notificationsPage = 30
	// noticeTimeout — срок чтения и записи ради уведомления: действие уже выполнено, ответ их ждёт.
	noticeTimeout = 5 * time.Second
)

// NotificationList — страница уведомлений сотрудника userID (новые сверху; before > 0 — старше уведомления before) и сколько
// у него всего непрочитанных. Уведомления выключены — пусто.
func (s *Service) NotificationList(ctx context.Context, userID, before int64) (items []repository.MarkingNotification, unread int, err error) {
	if s.Notifications == nil {
		return []repository.MarkingNotification{}, 0, nil
	}
	if items, err = s.Notifications.MarkingNotifications(ctx, userID, before, notificationsPage); err != nil {
		return nil, 0, err
	}
	unread, err = s.Notifications.MarkingNotificationsUnread(ctx, userID)
	return items, unread, err
}

// ReadNotifications — сотрудник userID прочитал свои уведомления ids, а пусто — все.
func (s *Service) ReadNotifications(ctx context.Context, userID int64, ids []int64) error {
	if s.Notifications == nil {
		return nil
	}
	return s.Notifications.ReadMarkingNotifications(ctx, userID, ids)
}

// notify — записать уведомление n получателям recipients, кроме actorID — того, кто сам это сделал (0 — неизвестен);
// нулевые id и повторы пропускаются. Действие уже выполнено: ошибка — только в журнал, обрыв запроса запись не отменяет.
// Записывается только действующим импортёрам: закрепить заказ и получить накладную может лишь импортёр; на следующих этапах
// роль получателя придёт параметром.
//
// ponytail: запись — после действия, отдельно от него: сервер упал между ними или БД отказала — уведомление потеряно; в
// транзакцию самого действия, если потери станут заметны.
func (s *Service) notify(ctx context.Context, actorID int64, n repository.MarkingNotification, recipients ...int64) {
	if s.Notifications == nil {
		return
	}
	var items []repository.MarkingNotification
	for _, id := range recipients {
		if id != 0 && id != actorID && !slices.ContainsFunc(items, func(item repository.MarkingNotification) bool { return item.UserID == id }) {
			n.UserID = id
			items = append(items, n)
		}
	}
	if len(items) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	if err := s.Notifications.CreateMarkingNotifications(ctx, repository.RoleImporter, items); err != nil {
		log.Printf("marking notification %s: %v", n.Kind, err)
	}
}

// orderNotice — уведомление kind о заказе file: вторая строка — имя файла и клиент заказа, если указан.
func orderNotice(kind, title string, file repository.MarkingFile) repository.MarkingNotification {
	detail := file.Name
	if file.ClientName != "" {
		detail += " · " + file.ClientName
	}
	return repository.MarkingNotification{Kind: kind, Title: title, Detail: detail, FileID: &file.ID}
}

// noticeOrder — заказ id, прочитанный только ради уведомления; ok false — уведомления выключены или он не прочитан (причина —
// в журнал): действие от этого не падает.
func (s *Service) noticeOrder(ctx context.Context, id int64) (file repository.MarkingFile, ok bool) {
	if s.Notifications == nil {
		return file, false
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil && !errors.Is(err, repository.ErrNotFound) {
		log.Printf("marking file %d: not read for notification: %v", id, err)
	}
	return file, err == nil
}

// orderImporter — импортёр заказа file (0 — нет) и свободен ли заказ (importerOf).
func orderImporter(file repository.MarkingFile) (id int64, free bool) {
	importer, _, free := importerOf(file.CreatedBy, file.CreatedByRole, "", file.AssigneeID, "", file.SentCount > 0)
	return idOrZero(importer), free
}

// idOrZero — id сотрудника, nil — 0 (notify такого пропускает).
func idOrZero(id *int64) int64 {
	if id == nil {
		return 0
	}
	return *id
}

// noticeVisible — заказ file закреплённому импортёру уже виден: отправлен или возвращён на доработку (requireMarkingFile).
func noticeVisible(file repository.MarkingFile) bool {
	return file.SentCount > 0 || file.ReturnedAt != nil
}

// notifySubmitted — сотрудник userID отправил заказ id на модерацию (again — после возврата на доработку): узнаёт импортёр
// заказа, а у свободного — все. Заказ читается заново: отправка могла снять закрепление (repository.MarkMarkingSent).
func (s *Service) notifySubmitted(ctx context.Context, userID, id int64, again bool) {
	file, ok := s.noticeOrder(ctx, id)
	if !ok {
		return
	}
	// Только закреплённому: импортёру-владельцу про его же заказ (отправил администратор) «новый заказ» ни к чему.
	importer := idOrZero(file.AssigneeID)
	switch _, free := orderImporter(file); {
	case free:
		s.notifyFree(ctx, userID, file)
	case again:
		s.notify(ctx, userID, orderNotice(NoticeOrderResent, "Заказ снова на модерации", file), importer)
	default:
		s.notify(ctx, userID, orderNotice(NoticeOrderSent, "Новый заказ на модерацию", file), importer)
	}
}

// unassignedNotice — «администратор снял с вас заказ» про заказ before. Ссылки на неотправленный заказ нет: без закрепления
// импортёр его уже не откроет (отправленные видны всем импортёрам).
func unassignedNotice(before repository.MarkingFile) repository.MarkingNotification {
	n := orderNotice(NoticeOrderUnassigned, "Администратор снял с вас заказ", before)
	if before.SentCount == 0 {
		n.FileID = nil
	}
	return n
}

// notifyFree — заказ file свободен: узнают все действующие импортёры, кроме except.
func (s *Service) notifyFree(ctx context.Context, except int64, file repository.MarkingFile) {
	if s.Notifications == nil {
		return
	}
	readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	importers, err := s.files.MarkingImporters(readCtx)
	if err != nil {
		log.Printf("marking file %d: importers not read for notification: %v", file.ID, err)
		return
	}
	ids := make([]int64, len(importers))
	for i, importer := range importers {
		ids[i] = importer.ID
	}
	s.notify(ctx, except, orderNotice(NoticeOrderFree, "Свободный заказ на модерации", file), ids...)
}

// notifyReleased — с заказа before (каким он был до записи) снято закрепление: прежний импортёр узнаёт, если снял
// администратор (byAdmin), остальные — что заказ свободен. Закрепления и не было — ничего не случилось.
func (s *Service) notifyReleased(ctx context.Context, before repository.MarkingFile, byAdmin bool) {
	previous := idOrZero(before.AssigneeID)
	if previous == 0 {
		return
	}
	if byAdmin && noticeVisible(before) {
		s.notify(ctx, 0, unassignedNotice(before), previous)
	}
	before.AssigneeID = nil
	if _, free := orderImporter(before); free {
		s.notifyFree(ctx, previous, before)
	}
}

// notifyAssigned — администратор закрепил заказ before (каким он был до записи) за импортёром userID: узнают он и прежний
// импортёр, если заказ им виден. За ним же и был — ничего не случилось.
func (s *Service) notifyAssigned(ctx context.Context, before repository.MarkingFile, userID int64) {
	previous := idOrZero(before.AssigneeID)
	if previous == userID || !noticeVisible(before) {
		return
	}
	s.notify(ctx, 0, orderNotice(NoticeOrderAssigned, "Администратор закрепил за вами заказ", before), userID)
	s.notify(ctx, 0, unassignedNotice(before), previous)
}

// notifyRecalled — карго cargoID отозвало строки накладных recalled: импортёру каждой — своё; накладной без строк больше нет,
// и ссылки на неё — тоже.
func (s *Service) notifyRecalled(ctx context.Context, cargoID int64, recalled []repository.MarkingRecalledShipment) {
	for _, shipment := range recalled {
		n := repository.MarkingNotification{Kind: NoticeImporterBillRecalled, BillID: &shipment.ID,
			Title: fmt.Sprintf("Логистика отозвала строки накладной № %d", shipment.ID)}
		if shipment.Deleted {
			n.Title, n.BillID = fmt.Sprintf("Логистика отозвала накладную № %d", shipment.ID), nil
		}
		s.notify(ctx, cargoID, n, shipment.ImporterID)
	}
}
