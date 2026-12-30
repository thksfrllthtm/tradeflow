package marking

// Уведомления по накладным (основа — notifications.go): логисту — что отправитель сделал с накладной ему и что решил импортёр по
// накладной логиста, отправителю — решение логиста, клиенту — накладные импортёра. Решения по накладной клиенту и отзыв строк у
// импортёра — рядом с самими действиями (client_shipments.go, notifyRecalled).

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// notifyCargo — отправитель накладной shipment что-то с ней сделал: узнаёт её логист, во второй строке — чья она. title — с
// местом для номера; ссылка на накладную — BillID.
func (s *Service) notifyCargo(ctx context.Context, kind, title string, shipment repository.MarkingShipment) {
	s.notify(ctx, shipment.ClientID, toCargo, repository.MarkingNotification{Kind: kind, Title: fmt.Sprintf(title, shipment.ID),
		Detail: shipment.ClientName, BillID: &shipment.ID}, shipment.CargoID)
}

// readDecidedCargoBill — в накладной логистике shipment не осталось ждущих строк: задания её логисту («вам отправили», «дослали
// строки») выполнены и прочитаны.
func (s *Service) readDecidedCargoBill(ctx context.Context, shipment repository.MarkingShipment) {
	if shipment.Status != repository.MarkingShipmentSent {
		s.readBill(ctx, shipment.CargoID, shipment.ID, NoticeCargoBillSent, NoticeCargoBillAdded)
	}
}

// noticeShipment — накладная логистике id, прочитанная до отзыва строк только ради уведомления: отозванную целиком потом не
// прочитать. Уведомления выключены или она не прочитана (причина — в журнал) — пустая: уведомлять некого.
func (s *Service) noticeShipment(ctx context.Context, id int64) repository.MarkingShipment {
	if s.Notifications == nil {
		return repository.MarkingShipment{}
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	shipment, err := s.files.MarkingShipment(ctx, id)
	if err != nil {
		if !errors.Is(err, repository.ErrNotFound) {
			log.Printf("marking shipment %d: not read for notification: %v", id, err)
		}
		return repository.MarkingShipment{}
	}
	return shipment
}

// notifySender — логист cargoID (0 — система: логиста отключили или удалили) решил строки rows накладной shipment (она — уже
// после решения; rows пуст — все, что ждали): узнаёт её отправитель. Заказ создал сотрудник — и он, но только если накладные
// этого заказа ему и так открыты (как в ActingClient): клиент заказа сам не входит и коды за него отправляет сотрудник, либо
// автор — импортёр. Автору заказа, чей клиент ведёт коды сам, номер накладной и причина отказа не положены. Накладную за
// клиента отправил не автор заказа, а другой сотрудник (shipment.SentBy; за чужого клиента отправляет только администратор —
// ActingClient) — узнаёт и он. title — с местом для номера; ссылка — на заказ первой решённой строки.
//
// mixed — текст (Title — без места для номера, Detail) на случай, когда это вторая половина одного действия: логист в окне приёмки
// часть строк принял (сайт шлёт приёмку первой), часть отклонил. Свежее непрочитанное «принято» по этой накладной тогда не
// дополняется вторым уведомлением, а становится этим — с текстом mixed (joinNotice); приёмку успели отменить — она уже не
// последнее событие накладной, и отказ пишется отдельно. nil — не объединять.
//
// ponytail: накладная с кодами нескольких заказов уведомляет владельца только первого заказа; всех — если сотрудники станут
// отправлять заказы разных авторов одной накладной.
func (s *Service) notifySender(ctx context.Context, cargoID int64, kind, title, detail string, mixed *repository.MarkingNotification, shipment repository.MarkingShipment, rows []repository.MarkingShipmentRow) {
	n := repository.MarkingNotification{Kind: kind, Title: fmt.Sprintf(title, shipment.ID), Detail: detail, BillID: &shipment.ID}
	if len(rows) > 0 {
		n.FileID = &rows[0].FileID
	} else if last := lastDecided(shipment); last != nil {
		n.FileID = &last.FileID
	}
	send := func(roles []string, id int64) {
		if mixed != nil {
			joined := n
			joined.Title, joined.Detail = mixed.Title, mixed.Detail
			if s.joinNotice(ctx, cargoID, roles, NoticeCargoBillAccepted, cargoDecisions, joined, id) {
				return
			}
		}
		s.notify(ctx, cargoID, roles, n, id)
	}
	send(toSender, shipment.ClientID)
	owner := s.billOwner(ctx, n.FileID)
	send(toOwner, owner)
	if sentBy := idOrZero(shipment.SentBy); sentBy != owner {
		send(toAdmin, sentBy)
	}
}

// cargoDecisions — виды уведомлений о решениях логиста по накладной: события одной накладной для её отправителя.
var cargoDecisions = []string{NoticeCargoBillAccepted, NoticeCargoBillRejected, NoticeCargoBillUndone}

// mixedNotice — текст уведомления, когда логист часть строк накладной shipment (после решения) принял, а часть отклонил с причиной
// note (notifySender). Недостача в принятой строке — и в заголовке, и её причиной рядом с причиной отказа: это уведомление
// заменяет «приняла коды — с недостачей».
func mixedNotice(shipment repository.MarkingShipment, note string) *repository.MarkingNotification {
	items, _ := shipmentItems(shipment) // состав не прочитан — как без недостачи
	short, notes := false, []string{}
	for _, item := range items {
		if item.Status == repository.MarkingShipmentAccepted && item.Missing > 0 {
			short = true
			if item.Note != "" && !slices.Contains(notes, item.Note) {
				notes = append(notes, item.Note)
			}
		}
	}
	n := &repository.MarkingNotification{Title: fmt.Sprintf("Логистика приняла часть кодов по накладной № %d, часть отклонила", shipment.ID), Detail: note}
	if short {
		n.Title = fmt.Sprintf("Логистика приняла часть кодов по накладной № %d с недостачей, часть отклонила", shipment.ID)
	}
	if len(notes) > 0 {
		n.Detail = "Недостача: " + strings.Join(notes, ", ") + " · отказ: " + note
	}
	return n
}

// undoDetail — вторая строка «логистика отменила приёмку» строк rows накладной before (до отмены): логист и сколько строк; среди
// них принятая с недостачей — напоминание: недостающие коды в накладную не вернулись (repository.UndoMarkingShipmentRows).
func undoDetail(cargoName string, before repository.MarkingShipment, rows []repository.MarkingShipmentRow) string {
	undone := map[shipmentItemKey]bool{}
	for _, row := range rows {
		undone[shipmentItemKey{row.FileID, row.SourceRow}] = true
	}
	items, _ := shipmentItems(before) // не прочитан — без напоминания
	left := ""
	if slices.ContainsFunc(items, func(item repository.MarkingShipmentItem) bool {
		return item.Missing > 0 && undone[shipmentItemKey{item.FileID, item.SourceRow}]
	}) {
		left = "недостающие коды остались у вас"
	}
	return noticeDetail(cargoName, fmt.Sprintf("строк: %d", len(undone)), left)
}

// billOwner — автор заказа fileID, которому накладные этого заказа открыты (условие — в notifySender); такого нет, заказ не
// назван или доступ не прочитан (причина — в журнал) — 0.
func (s *Service) billOwner(ctx context.Context, fileID *int64) int64 {
	if s.Notifications == nil || fileID == nil {
		return 0
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	access, err := s.files.MarkingFileAccess(ctx, *fileID)
	if err != nil {
		if !errors.Is(err, repository.ErrNotFound) {
			log.Printf("marking file %d: access not read for notification: %v", *fileID, err)
		}
		return 0
	}
	if !repository.OrderAuthorRole(access.OwnerRole) && (access.ClientNoLogin || access.OwnerRole == repository.RoleImporter) {
		return access.Owner
	}
	return 0
}

// markSender — накладную id клиента clientID отправил за него сотрудник (действующее лицо запроса — не сам клиент): запомнить
// его, чтобы решение логиста пришло и ему (notifySender). Не записалось — причина в журнал: накладная уже создана.
func (s *Service) markSender(ctx context.Context, id, clientID int64) {
	actor := actorOf(ctx)
	if s.Notifications == nil || actor == 0 || actor == clientID {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	if err := s.Notifications.SetMarkingShipmentSender(ctx, id, actor); err != nil {
		log.Printf("marking shipment %d: sender not saved: %v", id, err)
	}
}

// lastDecided — первая из строк накладной shipment, решённых последними: «все ждущие» решаются одним временем, а решённые
// раньше — не те. Состав пуст или не прочитан — nil.
func lastDecided(shipment repository.MarkingShipment) *repository.MarkingShipmentItem {
	items, err := shipmentItems(shipment)
	if err != nil || len(items) == 0 {
		return nil
	}
	decided := func(item repository.MarkingShipmentItem) time.Time {
		if item.DecidedAt == nil {
			return time.Time{}
		}
		return *item.DecidedAt
	}
	last := slices.MaxFunc(items, func(a, b repository.MarkingShipmentItem) int { return decided(a).Compare(decided(b)) })
	return &last
}

// notifyImporterDecision — импортёр importerID решил накладную логиста shipment (в виде для ответа: у удалённого логиста id — 0,
// наследнику-администратору уведомление не идёт): узнаёт логист. title — с местом для номера; detail — причина, пусто —
// вместо неё импортёр и сколько кодов в накладной; ссылка — на заказ первой позиции.
func (s *Service) notifyImporterDecision(ctx context.Context, importerID int64, kind, title, detail string, shipment repository.MarkingImporterShipment) {
	n := repository.MarkingNotification{Kind: kind, Title: fmt.Sprintf(title, shipment.ID), BillID: &shipment.ID,
		Detail: cmp.Or(detail, codesDetail(shipment.ImporterName, shipment.CodeCount))}
	var items []repository.MarkingShipmentItem
	if json.Unmarshal(shipment.Items, &items) == nil && len(items) > 0 {
		n.FileID = &items[0].FileID
	}
	s.notify(ctx, importerID, toCargo, n, shipment.CargoID)
}

// notifyOtherImporter — логист отправил импортёру накладную shipment с позициями items: импортёр каждого её заказа, если это не
// получатель, узнаёт, что коды ушли мимо него. Во второй строке — заказ, получатель и сколько кодов заказа; накладную он
// открыть не может, и номера её нет. Заказ, закреплённый за импортёром, но ему ещё не видный, — ничего.
func (s *Service) notifyOtherImporter(ctx context.Context, shipment repository.MarkingImporterShipment, items []repository.MarkingShipmentItem) {
	counts := map[int64]int{}
	for _, item := range items {
		counts[item.FileID] += item.Count
	}
	for _, id := range slices.Sorted(maps.Keys(counts)) {
		file, ok := s.noticeOrder(ctx, id)
		lead, _ := orderImporter(file)
		if !ok || lead == shipment.ImporterID || file.AssigneeID != nil && !noticeVisible(file) {
			continue
		}
		s.notify(ctx, shipment.CargoID, toImporter, repository.MarkingNotification{Kind: NoticeImporterBillOther, FileID: &id,
			Title: "Логистика отправила коды заказа другому импортёру", Detail: noticeDetail(file.Name, codesDetail(shipment.ImporterName, counts[id]))}, lead)
	}
}

// notifyHandover — импортёр importerID передал клиентам коды позиций items операцией operationID: узнаёт клиент каждой её накладной.
// Накладные не прочитаны — причина в журнал. Клиенту, которому принимать некому, накладной нет — нет и уведомления, а коды сразу у
// него: узнаёт автор заказа (notifyDelivered).
//
// ponytail: ради одной операции читаются все накладные импортёра клиентам (до предела списка); отдельный запрос по операции —
// когда накладных у импортёра станут сотни.
func (s *Service) notifyHandover(ctx context.Context, importerID, operationID int64, items []repository.MarkingShipmentItem) {
	if s.Notifications == nil {
		return
	}
	readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	shipments, err := s.files.MarkingClientShipments(readCtx, importerID, true)
	if err != nil {
		log.Printf("marking operation %d: client shipments not read for notification: %v", operationID, err)
		return
	}
	billed := map[int64]bool{} // заказы, коды которых ждут приёмки
	for _, shipment := range shipments {
		if shipment.OperationID != operationID {
			continue
		}
		s.notify(ctx, importerID, toClient, repository.MarkingNotification{Kind: NoticeClientBillSent, BillID: &shipment.ID,
			Title: fmt.Sprintf("Импортёр передал коды — примите накладную № %d", shipment.ID), Detail: codesDetail(shipment.ImporterName, shipment.CodeCount)}, shipment.ClientID)
		var own []repository.MarkingShipmentItem
		if err := json.Unmarshal(shipment.Items, &own); err != nil {
			log.Printf("marking client shipment %d: items not read for notification: %v", shipment.ID, err)
			return
		}
		for _, item := range own {
			billed[item.FileID] = true
		}
	}
	var delivered []int64
	for _, item := range items {
		if !billed[item.FileID] {
			delivered = append(delivered, item.FileID)
		}
	}
	s.notifyDelivered(ctx, "Коды переданы клиенту", importerID, 0, delivered)
}
