package marking

// Уведомления о заказе: его владельцу (создатель: клиент, поставщик или сотрудник), клиенту заказа сотрудника и тому, кто
// отвечает на просьбы автора. Основа и события импортёру — notifications.go.

import (
	"context"
	"errors"
	"fmt"
	"log"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// ownerNotice — уведомление kind владельцу заказа file: вторая строка — имя файла и клиент заказа, если это не сам владелец.
func ownerNotice(kind, title string, file repository.MarkingFile) repository.MarkingNotification {
	if file.ClientID == nil || *file.ClientID == idOrZero(file.CreatedBy) {
		file.ClientName = ""
	}
	return orderNotice(kind, title, file)
}

// notifyOwner — уведомление n владельцу заказа file, пока он в роли, которая ведёт свои заказы (toOwner). Владельца удалили —
// заказ перешёл администратору-наследнику, и события заказа теперь его.
func (s *Service) notifyOwner(ctx context.Context, n repository.MarkingNotification, file repository.MarkingFile) {
	s.notify(ctx, 0, toOwner, n, idOrZero(file.CreatedBy))
}

// notifyLead — просьба автора заказа file тому, кто его ведёт (orderImporter), а вести некому — импортёра нет, его отключили
// или сменили ему роль — администраторам: иначе она не дошла бы ни до кого. Импортёр не прочитан — считается действующим:
// сбой чтения не повод слать просьбу всем администраторам.
func (s *Service) notifyLead(ctx context.Context, actorID int64, n repository.MarkingNotification, file repository.MarkingFile) {
	if s.Notifications == nil {
		return
	}
	lead, _ := orderImporter(file)
	readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	if lead == 0 || errors.Is(s.checkUser(readCtx, lead, repository.RoleImporter, repository.ErrNotFound), repository.ErrNotFound) {
		s.notifyAdmins(ctx, actorID, n)
		return
	}
	s.notify(ctx, actorID, toImporter, n, lead)
}

// notifyMarksReady — запись заказа before (каким он был до неё) открыла маркировки клиенту (repository.openReadyMarks):
// узнают владелец и клиент заказа сотрудника. Вторая строка — только имя файла: сотрудника, который завёл заказ, клиенту не
// показывают. Были открыты и раньше — ничего не случилось.
//
// ponytail: две одновременные записи могут дать два уведомления; дедупликация — если станет заметно.
func (s *Service) notifyMarksReady(ctx context.Context, before repository.MarkingFile) {
	if s.Notifications == nil || before.MarksOpenedAt != nil {
		return
	}
	readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	opened, err := s.Notifications.MarkingMarksOpened(readCtx, before.ID)
	if err != nil {
		log.Printf("marking notification %s: file %d not read: %v", NoticeMarksReady, before.ID, err)
		return
	}
	if !opened {
		return
	}
	s.notifyMarks(ctx, repository.MarkingNotification{Kind: NoticeMarksReady, Title: "Маркировки готовы — можно наносить", Detail: before.Name, FileID: &before.ID}, before)
}

// notifyMoreMarks — импортёр выдал коды rows строкам заказа before (каким он был до записи), маркировки которого клиенту
// уже открыты: строку открывали для правки или добавили позже. Без этого владелец узнал бы о новых кодах, только открыв
// заказ. Открылись этой же записью — скажет notifyMarksReady.
func (s *Service) notifyMoreMarks(ctx context.Context, before repository.MarkingFile, rows int) {
	if s.Notifications == nil || before.MarksOpenedAt == nil || rows == 0 {
		return
	}
	s.notifyMarks(ctx, repository.MarkingNotification{Kind: NoticeMarksReady, Title: fmt.Sprintf("Готовы маркировки по строкам: %d", rows),
		Detail: before.Name, FileID: &before.ID}, before)
}

// notifyMarks — уведомление n о маркировках заказа file: владельцу и клиенту заказа сотрудника.
func (s *Service) notifyMarks(ctx context.Context, n repository.MarkingNotification, file repository.MarkingFile) {
	s.notifyOwner(ctx, n, file)
	if client := idOrZero(file.ClientID); !repository.OrderAuthorRole(file.CreatedByRole) && client != idOrZero(file.CreatedBy) {
		s.notify(ctx, 0, toClient, n, client)
	}
}
