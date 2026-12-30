package marking

// Уведомления участникам маркировок (колокольчик в шапке сайта): событие записывается каждому адресату, кроме того, кто сам
// его совершил, и только пока он действующий сотрудник той роли, которой событие положено. Вызовы — в функциях самих
// действий, после успешной записи; события заказа — notifications_orders.go, накладных — notifications_bills.go.

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// NotificationRepository — уведомления в БД; список и отметка «прочитано» — только своих.
type NotificationRepository interface {
	CreateMarkingNotifications(ctx context.Context, roles []string, items []repository.MarkingNotification) error
	MarkingAdmins(ctx context.Context) ([]int64, error)
	MarkingMarksOpened(ctx context.Context, id int64) (bool, error)
	MarkingImporterOrders(ctx context.Context, userID int64) ([]int64, error)
	MarkingImporterOwnOrders(ctx context.Context, userID int64) (int64, error)
	MarkingWaitingBills(ctx context.Context, userID int64) (repository.MarkingWaitingBills, error)
	MarkingImporterHeld(ctx context.Context, importerID int64) (int64, error)
	SetMarkingShipmentSender(ctx context.Context, id, userID int64) error
	JoinMarkingNotification(ctx context.Context, roles []string, kind string, among []string, within time.Duration, n repository.MarkingNotification) (bool, error)
	MarkingNotifications(ctx context.Context, userID, before int64, limit int) ([]repository.MarkingNotification, error)
	MarkingNotificationsUnread(ctx context.Context, userID int64) (int, error)
	ReadMarkingNotifications(ctx context.Context, userID int64, ids []int64) error
	ReadMarkingBillNotifications(ctx context.Context, userID int64, kinds []string, billID int64) error
	ReadMarkingFileNotifications(ctx context.Context, userID int64, kind string, fileID int64) error
	DeleteMarkingNotifications(ctx context.Context, kind string, billID int64) error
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
	NoticeImporterBillOther    = "importer_bill_other" // коды заказа, который он ведёт, логистика отправила другому импортёру
	NoticeClientBillAccepted   = "client_bill_accepted"
	NoticeClientBillRejected   = "client_bill_rejected"
	NoticeClientBillUndone     = "client_bill_undone"

	// Владельцу заказа (клиент, поставщик или сотрудник, создавший заказ) и клиенту заказа сотрудника.
	NoticeOrderTaken     = "order_taken"    // импортёр взял заказ в работу
	NoticeOrderReleased  = "order_released" // импортёр отказался, администратор снял импортёра
	NoticeOrderImporter  = "order_importer" // администратор закрепил заказ за импортёром
	NoticeOrderReturned  = "order_returned" // заказ вернули на доработку (и импортёру, если вернул администратор)
	NoticeRowsRejected   = "rows_rejected"
	NoticeMarksReady     = "marks_ready"
	NoticeMarksRevoked   = "marks_revoked"   // коды строк, уже открытые владельцу, стёрты
	NoticeOrderClient    = "order_client"    // клиента заказа сменил не автор
	NoticeOrderDeleted   = "order_deleted"   // и импортёру, который вёл заказ
	NoticeOrderDelivered = "order_delivered" // автору, который сам не клиент: коды у клиента
	NoticeEditDecided    = "edit_decided"    // ответ на просьбу изменить строку
	NoticeRowsDecided    = "rows_decided"    // ответ на просьбу добавить строки

	// Накладная клиента (поставщика) логистике: логисту — что с ней сделал отправитель, отправителю — решение логиста.
	NoticeCargoBillSent     = "cargo_bill_sent"
	NoticeCargoBillAdded    = "cargo_bill_added"
	NoticeCargoBillRecalled = "cargo_bill_recalled"
	NoticeCargoBillAccepted = "cargo_bill_accepted"
	NoticeCargoBillRejected = "cargo_bill_rejected"
	NoticeCargoBillUndone   = "cargo_bill_undone"

	// Логисту — решение импортёра по его накладной.
	NoticeImporterBillAccepted = "importer_bill_accepted"
	NoticeImporterBillRejected = "importer_bill_rejected"
	NoticeImporterBillUndone   = "importer_bill_undone"

	// Клиенту — накладная от импортёра.
	NoticeClientBillSent     = "client_bill_sent"
	NoticeClientBillRecalled = "client_bill_recalled"

	// Администраторам: за отключённым импортёром остались заказы.
	NoticeImporterGone = "importer_gone"
	// Администраторам: коды лежат на складе отключённого импортёра (BillID — его id, notifyImporterStock).
	NoticeImporterStock = "importer_stock"
)

// Кому положено событие: уведомление записывается, только если получатель сейчас действующий сотрудник одной из этих ролей
// (repository.CreateMarkingNotifications).
var (
	toImporter = []string{repository.RoleImporter}
	toClient   = []string{repository.RoleClient}
	toCargo    = []string{repository.RoleCargo}
	toAdmin    = []string{repository.RoleAdmin}
	// toSender — отправитель накладной логистике: клиент или поставщик.
	toSender = []string{repository.RoleClient, repository.RoleSupplier}
	// toOwner — владелец заказа: роли, которые создают заказы и видят свои. Роль автора в заказе не хранится
	// (MarkingFile.CreatedByRole — его нынешняя роль): автору, который стал логистом или ушёл из маркировок, события его
	// прежних заказов не пишутся.
	toOwner = []string{repository.RoleClient, repository.RoleSupplier, repository.RoleAdmin, repository.RoleImporter, repository.RoleModerator}
)

type actorKey struct{}

// WithActor — запомнить в запросе, кто действует. Нужен только затем, чтобы не уведомлять его самого: у части действий
// (возврат, статусы строк, ответы на просьбы) исполнителя в подписи нет.
func WithActor(ctx context.Context, userID int64) context.Context {
	return context.WithValue(ctx, actorKey{}, userID)
}

// actorOf — кто действует в запросе (WithActor); 0 — неизвестен.
func actorOf(ctx context.Context) int64 {
	id, _ := ctx.Value(actorKey{}).(int64)
	return id
}

const (
	notificationsPage = 30
	// noticeTimeout — срок чтения и записи ради уведомления: действие уже выполнено, ответ их ждёт.
	noticeTimeout = 5 * time.Second
	// noticeJoin — сколько уведомление ждёт второго шага того же действия, чтобы стать с ним одним (joinNotice).
	noticeJoin = 2 * time.Minute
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

// notify — записать уведомление n получателям recipients, кроме того, кто сам это сделал: actorID (0 — неизвестен) и
// действующего лица запроса (WithActor); нулевые id и повторы пропускаются. Записывается только тем, кто сейчас действующий
// сотрудник одной из ролей roles. Действие уже выполнено: ошибка — только в журнал, обрыв запроса запись не отменяет.
//
// ponytail: запись — после действия, отдельно от него: сервер упал между ними или БД отказала — уведомление потеряно; в
// транзакцию самого действия, если потери станут заметны.
func (s *Service) notify(ctx context.Context, actorID int64, roles []string, n repository.MarkingNotification, recipients ...int64) {
	if s.Notifications == nil {
		return
	}
	var items []repository.MarkingNotification
	for _, id := range recipients {
		if id != 0 && id != actorID && id != actorOf(ctx) && !slices.ContainsFunc(items, func(item repository.MarkingNotification) bool { return item.UserID == id }) {
			n.UserID = id
			items = append(items, n)
		}
	}
	if len(items) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	if err := s.Notifications.CreateMarkingNotifications(ctx, roles, items); err != nil {
		log.Printf("marking notification %s: %v", n.Kind, err)
	}
}

// joinNotice — последнее уведомление получателя id о той же накладной, что в n (среди видов among — событий этой накладной),
// — свежее (noticeJoin) непрочитанное вида kind: оно становится уведомлением n — два шага одного действия не дают двух
// уведомлений. Получатель — сам автор действия (как в notify) или уже не действующий сотрудник одной из ролей roles,
// объединять не с чем или запись не удалась (причина — в журнал) — false: уведомление пишется как обычно.
func (s *Service) joinNotice(ctx context.Context, actorID int64, roles []string, kind string, among []string, n repository.MarkingNotification, id int64) bool {
	if s.Notifications == nil || id == 0 || id == actorID || id == actorOf(ctx) {
		return false
	}
	n.UserID = id
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	joined, err := s.Notifications.JoinMarkingNotification(ctx, roles, kind, among, noticeJoin, n)
	if err != nil {
		log.Printf("marking notification %s: not joined: %v", n.Kind, err)
	}
	return joined
}

// readBill — сотрудник userID (0 — некому) закончил с накладной billID, или её больше нет: его непрочитанные задания о ней (виды
// kinds) прочитаны, и колокольчик их не считает. Сбой — в журнал: действие уже выполнено.
func (s *Service) readBill(ctx context.Context, userID, billID int64, kinds ...string) {
	if s.Notifications == nil || userID == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	if err := s.Notifications.ReadMarkingBillNotifications(ctx, userID, kinds, billID); err != nil {
		log.Printf("marking notifications %v: bill %d not read: %v", kinds, billID, err)
	}
}

// notifyAdmins — уведомление n всем действующим администраторам, кроме того, кто сам это сделал (actorID и WithActor).
func (s *Service) notifyAdmins(ctx context.Context, actorID int64, n repository.MarkingNotification) {
	if s.Notifications == nil {
		return
	}
	readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	admins, err := s.Notifications.MarkingAdmins(readCtx)
	if err != nil {
		log.Printf("marking notification %s: admins not read: %v", n.Kind, err)
		return
	}
	s.notify(ctx, actorID, toAdmin, n, admins...)
}

// NotifyImporterGone — сотрудник userID (name) перестал быть действующим импортёром (disabled — отключён, иначе сменил
// роль), а за ним закреплены заказы в работе (repository.MarkingImporterOrders): вести их некому, пока администратор не
// закрепит за другим. У отключённого импортёра в счёт идут и заказы, которые он создал сам (MarkingImporterOwnOrders): их
// не закрепляют, а передают другому импортёру целиком (repository.TransferMarkingFile). Сменивший роль действует и свои
// заказы открывает сам — они не в счёт; у отключённого не импортёра (клиент, поставщик; импортёр, которого одной правкой
// отключили и сменили ему роль) собственных заказов импортёра нет: его заказы закрепляют как обычно.
// Узнают все действующие администраторы — и тот, кто отключил: это не эхо его действия, а дело, которое после него осталось.
// О кодах на складе отключённого — отдельное уведомление (notifyImporterHeld), и без единого заказа.
//
// ponytail: повторная правка такого сотрудника со сменой роли или отключением напомнит ещё раз; запоминать, что уже
// напоминали, — если станет мешать.
func (s *Service) NotifyImporterGone(ctx context.Context, userID int64, name string, disabled bool) {
	if s.Notifications == nil {
		return
	}
	if disabled {
		s.notifyImporterHeld(ctx, userID, name)
	}
	readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	orders, err := s.Notifications.MarkingImporterOrders(readCtx, userID)
	var own int64
	if err == nil && disabled {
		own, err = s.Notifications.MarkingImporterOwnOrders(readCtx, userID)
	}
	if err != nil {
		log.Printf("marking notification %s: orders of %d not counted: %v", NoticeImporterGone, userID, err)
		return
	}
	count := int64(len(orders)) + own
	if count == 0 {
		return
	}
	detail := name + " больше не импортёр — закрепите заказы за другим"
	switch {
	case !disabled:
	case own == 0:
		detail = "Импортёр " + name + " отключён — закрепите заказы за другим"
	case len(orders) == 0:
		detail = "Импортёр " + name + " отключён — передайте его собственные заказы другому импортёру"
	default:
		detail = fmt.Sprintf("Импортёр %s отключён — закрепите заказы за другим; его собственные (%d) передайте другому импортёру", name, own)
	}
	s.notifyAdmins(WithActor(ctx, 0), 0, repository.MarkingNotification{Kind: NoticeImporterGone,
		Title: fmt.Sprintf("Заказы без импортёра: %d", count), Detail: detail})
}

// noticeDetail — вторая строка уведомления: непустые parts через « · ».
func noticeDetail(parts ...string) string {
	return strings.Join(slices.DeleteFunc(parts, func(part string) bool { return part == "" }), " · ")
}

// codesDetail — вторая строка «имя · кодов: N»: чья накладная и сколько в ней кодов.
func codesDetail(name string, codes int) string {
	return noticeDetail(name, fmt.Sprintf("кодов: %d", codes))
}

// orderNotice — уведомление kind о заказе file: вторая строка — имя файла и клиент заказа, если указан.
func orderNotice(kind, title string, file repository.MarkingFile) repository.MarkingNotification {
	return repository.MarkingNotification{Kind: kind, Title: title, Detail: noticeDetail(file.Name, file.ClientName), FileID: &file.ID}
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
		s.notify(ctx, userID, toImporter, orderNotice(NoticeOrderResent, "Заказ снова на модерации", file), importer)
	default:
		s.notify(ctx, userID, toImporter, orderNotice(NoticeOrderSent, "Новый заказ на модерацию", file), importer)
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
	s.notifyImporters(ctx, except, orderNotice(NoticeOrderFree, "Свободный заказ на модерации", file))
}

// notifyImporters — уведомление n всем действующим импортёрам, кроме except.
func (s *Service) notifyImporters(ctx context.Context, except int64, n repository.MarkingNotification) {
	if s.Notifications == nil {
		return
	}
	readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	importers, err := s.files.MarkingImporters(readCtx)
	if err != nil {
		log.Printf("marking notification %s: importers not read: %v", n.Kind, err)
		return
	}
	ids := make([]int64, len(importers))
	for i, importer := range importers {
		ids[i] = importer.ID
	}
	s.notify(ctx, except, toImporter, n, ids...)
}

// notifyReleased — с заказа before (каким он был до записи) снято закрепление: прежний импортёр узнаёт, если снял
// администратор (byAdmin), остальные — что заказ свободен, если ему ещё нужен импортёр (orderInWork): в заказе, где решение
// есть по каждой строке, модерировать нечего. Закрепления и не было — ничего не случилось.
func (s *Service) notifyReleased(ctx context.Context, before repository.MarkingFile, byAdmin bool) {
	previous := idOrZero(before.AssigneeID)
	if previous == 0 {
		return
	}
	if byAdmin && noticeVisible(before) {
		s.notify(ctx, 0, toImporter, unassignedNotice(before), previous)
	}
	before.AssigneeID = nil
	if _, free := orderImporter(before); free && orderInWork(before) {
		s.notifyFree(ctx, previous, before)
	}
}

// orderInWork — заказу file ещё нужен импортёр: есть строка без маркировки и без отказа либо просьба автора без ответа.
// То же условие, что у заказов без импортёра (repository.MarkingImporterOrders).
func orderInWork(file repository.MarkingFile) bool {
	return undecidedRows(file) || file.RowsAsked > 0 || file.EditAskedCount > 0
}

// undecidedRows — в заказе file есть строка без маркировки и без отказа.
func undecidedRows(file repository.MarkingFile) bool {
	return file.ReceivedCount+file.RejectedCount < file.RowCount
}

// notifyNeeded — запись добавила в свободный заказ before (каким он был до неё; after — его счётчики после) строки без решения,
// а до неё решение было у каждой: импортёр снова нужен — узнают все импортёры, как о любом свободном заказе. Просьба автора до
// записи не в счёт: о ней узнали администраторы (notifyLead), а не импортёры.
func (s *Service) notifyNeeded(ctx context.Context, before, after repository.MarkingFile) {
	if _, free := orderImporter(before); free && !undecidedRows(before) && undecidedRows(after) {
		s.notifyFree(ctx, 0, before)
	}
}

// notifyAssigned — администратор закрепил заказ before (каким он был до записи) за импортёром userID: узнают он и прежний
// импортёр, если заказ им виден. За ним же и был — ничего не случилось.
func (s *Service) notifyAssigned(ctx context.Context, before repository.MarkingFile, userID int64) {
	previous := idOrZero(before.AssigneeID)
	if previous == userID || !noticeVisible(before) {
		return
	}
	s.notify(ctx, 0, toImporter, orderNotice(NoticeOrderAssigned, "Администратор закрепил за вами заказ", before), userID)
	s.notify(ctx, 0, toImporter, unassignedNotice(before), previous)
}

// notifyRecalled — карго cargoID отозвало строки накладных recalled: импортёру каждой — своё, во второй строке — логист и сколько
// кодов отозвано; накладной без строк больше нет, и ссылки на неё — тоже, а прежнее «отправила накладную» прочитано.
func (s *Service) notifyRecalled(ctx context.Context, cargoID int64, recalled []repository.MarkingRecalledShipment) {
	if s.Notifications == nil {
		return
	}
	readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	cargo, err := s.files.UserByID(readCtx, cargoID)
	if err != nil {
		log.Printf("marking notification %s: cargo %d not read: %v", NoticeImporterBillRecalled, cargoID, err)
	}
	for _, shipment := range recalled {
		n := repository.MarkingNotification{Kind: NoticeImporterBillRecalled, BillID: &shipment.ID,
			Title: fmt.Sprintf("Логистика отозвала строки накладной № %d", shipment.ID), Detail: codesDetail(cmp.Or(cargo.Name, cargo.Email), shipment.Count)}
		if shipment.Deleted {
			n.Title, n.BillID = fmt.Sprintf("Логистика отозвала накладную № %d", shipment.ID), nil
			s.readBill(ctx, shipment.ImporterID, shipment.ID, NoticeImporterBill)
		}
		s.notify(ctx, cargoID, toImporter, n, shipment.ImporterID)
	}
}
