package marking

// Склад отключённого импортёра: принятые им коды остаются за ним, а войти и довести их до клиента он не может — ввод в
// оборот и передачу клиенту делает за него администратор (ActingImporter), как сотрудник за клиента без входа
// (ActingClient). Что такие коды есть, администраторы узнают из уведомлений (NoticeImporterStock).

import (
	"context"
	"errors"
	"fmt"
	"log"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// ActingImporter — чей склад импортёра (id) открыт пользователю userID с ролью role: импортёру — всегда только его
// собственный (importerID не важен), администратору — склад импортёра importerID, если тот отключён. Импортёр не назван
// (0) или действующий, роль другая — ForbiddenError; сотрудника нет или он не импортёр — repository.ErrNotFound.
func (s *Service) ActingImporter(ctx context.Context, userID int64, role string, importerID int64) (int64, error) {
	if role == repository.RoleImporter {
		return userID, nil
	}
	if role != repository.RoleAdmin || importerID <= 0 {
		return 0, &ForbiddenError{Message: "Склад импортёра ведёт сам импортёр: администратор действует только за отключённого"}
	}
	importer, err := s.files.UserByID(ctx, importerID)
	switch {
	case err != nil:
		return 0, err
	case importer.Role != repository.RoleImporter:
		return 0, repository.ErrNotFound
	case importer.DisabledAt == nil:
		return 0, &ForbiddenError{Message: "Импортёр действует сам: администратор ведёт склад только отключённого импортёра"}
	}
	return importerID, nil
}

// notifyImporterHeld — импортёра importerID (name) отключили, а на его складе коды, ещё не переданные клиенту: узнают
// администраторы. Кодов нет или они не посчитаны (причина — в журнал) — ничего.
func (s *Service) notifyImporterHeld(ctx context.Context, importerID int64, name string) {
	readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	held, err := s.Notifications.MarkingImporterHeld(readCtx, importerID)
	if err != nil {
		log.Printf("marking notification %s: codes of %d not counted: %v", NoticeImporterStock, importerID, err)
		return
	}
	if held > 0 {
		s.notifyImporterStock(ctx, importerID, fmt.Sprintf("На складе отключённого импортёра коды: %d", held),
			name+" — введите их в оборот и передайте клиенту за него")
	}
}

// notifyStockReturned — коды накладной клиенту shipment (в виде для ответа: у удалённого импортёра id — 0) вернулись
// импортёру по причине note: он отключён и сам этого не увидит — узнают администраторы. Действующему импортёру пишет
// вызывающий; сотрудник не прочитан — причина в журнал.
func (s *Service) notifyStockReturned(ctx context.Context, shipment repository.MarkingClientShipment, note string) {
	if s.Notifications == nil || shipment.ImporterID == 0 {
		return
	}
	readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	importer, err := s.files.UserByID(readCtx, shipment.ImporterID)
	if err != nil {
		if !errors.Is(err, repository.ErrNotFound) {
			log.Printf("marking notification %s: importer %d not read: %v", NoticeImporterStock, shipment.ImporterID, err)
		}
		return
	}
	if importer.Role == repository.RoleImporter && importer.DisabledAt != nil {
		s.notifyImporterStock(ctx, importer.ID, "Коды вернулись на склад отключённого импортёра",
			fmt.Sprintf("%s · накладная № %d · %s · %s", shipment.ImporterName, shipment.ID, shipment.ClientName, note))
	}
}

// ForgetImporterStock — импортёр importerID больше не отключённый импортёр (включён обратно, сменил роль или удалён): его
// склад администратор уже не ведёт (ActingImporter), и уведомления о складе вели бы на отказ — они удаляются, и прочитанные.
// Сбой — в журнал: правка сотрудника уже сделана.
func (s *Service) ForgetImporterStock(ctx context.Context, importerID int64) {
	if s.Notifications == nil {
		return
	}
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	if err := s.Notifications.DeleteMarkingNotifications(writeCtx, NoticeImporterStock, importerID); err != nil {
		log.Printf("marking notification %s: notices of %d not deleted: %v", NoticeImporterStock, importerID, err)
	}
}

// notifyImporterStock — уведомление о складе отключённого импортёра importerID всем действующим администраторам, и тому, кто
// действует: это не эхо его действия, а дело, которое после него осталось.
//
// ponytail: в BillID — id импортёра, а не накладной: по нему сайт строит ссылку на его склад. Накладные ищут по видам
// (JoinMarkingNotification), с ними он не спутается; отдельный столбец — если таких видов станет больше.
func (s *Service) notifyImporterStock(ctx context.Context, importerID int64, title, detail string) {
	s.notifyAdmins(WithActor(ctx, 0), 0, repository.MarkingNotification{Kind: NoticeImporterStock, Title: title, Detail: detail, BillID: &importerID})
}
