package marking

// Уведомления о заказе: его владельцу (создатель: клиент, поставщик или сотрудник), клиенту заказа сотрудника и тому, кто
// отвечает на просьбы автора. Основа и события импортёру — notifications.go.

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log"
	"slices"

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
// узнают владелец и клиент заказа сотрудника (marksClient). Вторая строка — только имя файла: сотрудника, который завёл заказ,
// клиенту не показывают. Коды наносит клиент заказа, а не автор-сотрудник (правило — ActingClient), — автору заголовок об этом;
// автор-импортёр в своём заказе наносит сам. Были открыты и раньше — ничего не случилось.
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
	n := repository.MarkingNotification{Kind: NoticeMarksReady, Title: "Маркировки готовы — можно наносить", Detail: before.Name, FileID: &before.ID}
	owner, client := n, s.marksClient(ctx, before)
	if client != 0 && before.CreatedByRole != repository.RoleImporter {
		owner.Title = "Маркировки готовы — клиент может наносить"
	}
	s.notifyOwner(ctx, owner, before)
	s.notify(ctx, 0, toClient, n, client)
}

// notifyMoreMarks — импортёр выдал коды rows строкам заказа before (каким он был до записи), маркировки которого клиенту
// уже открыты: строку открывали для правки или добавили позже. Без этого владелец узнал бы о новых кодах, только открыв
// заказ. Открылись этой же записью — скажет notifyMarksReady.
func (s *Service) notifyMoreMarks(ctx context.Context, before repository.MarkingFile, rows int) {
	if s.Notifications == nil || before.MarksOpenedAt == nil || rows == 0 {
		return
	}
	n := repository.MarkingNotification{Kind: NoticeMarksReady, Title: fmt.Sprintf("Готовы маркировки по строкам: %d", rows), Detail: before.Name, FileID: &before.ID}
	s.notifyOwner(ctx, n, before)
	s.notify(ctx, 0, toClient, n, s.marksClient(ctx, before))
}

// notifyRevoked — у rows строк заказа file (счётчики — после записи, MarksOpenedAt — до неё) стёрты коды, уже открытые владельцу:
// узнают те же, кому приходит «маркировки готовы», — прежние коды наносить нельзя, новая выдача даст другие. Кодов в заказе не
// осталось — клиенту заказа сотрудника он больше не открыт (repository: markingHolder): ссылки нет, а его прежние «готовы» по этому
// заказу прочитаны — они вели бы на отказ.
func (s *Service) notifyRevoked(ctx context.Context, file repository.MarkingFile, rows int) {
	if s.Notifications == nil || file.MarksOpenedAt == nil || rows == 0 {
		return
	}
	n := repository.MarkingNotification{Kind: NoticeMarksRevoked, Title: fmt.Sprintf("Отозваны маркировки по строкам: %d", rows),
		Detail: noticeDetail(file.Name, "прежние коды недействительны"), FileID: &file.ID}
	s.notifyOwner(ctx, n, file)
	client := s.marksClient(ctx, file)
	if client != 0 && file.ReceivedCount == 0 {
		n.FileID = nil
		writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
		defer cancel()
		if err := s.Notifications.ReadMarkingFileNotifications(writeCtx, client, NoticeMarksReady, file.ID); err != nil {
			log.Printf("marking notifications %s: file %d not read: %v", NoticeMarksReady, file.ID, err)
		}
	}
	s.notify(ctx, 0, toClient, n, client)
}

// marksClient — клиент заказа file, которому, кроме автора, пишут о маркировках: только у заказа сотрудника (у клиента и поставщика
// коды ведёт сам автор) и только если клиент входит сам — без входа за него действует автор. Иначе — 0. Вход проверяется
// заново: в file клиента могли сменить уже после чтения (SetClient); не прочитано (причина — в журнал) — как в file.
func (s *Service) marksClient(ctx context.Context, file repository.MarkingFile) int64 {
	client := idOrZero(file.ClientID)
	if client == 0 || repository.OrderAuthorRole(file.CreatedByRole) || client == idOrZero(file.CreatedBy) {
		return 0
	}
	noLogin := file.ClientNoLogin
	readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	if access, err := s.files.MarkingFileAccess(readCtx, file.ID); err == nil {
		noLogin = access.ClientNoLogin
	} else if !errors.Is(err, repository.ErrNotFound) {
		log.Printf("marking file %d: access not read for notification: %v", file.ID, err)
	}
	if noLogin {
		return 0
	}
	return client
}

// notifyDeleted — заказ file (каким он был) удалил администратор или, если byOwner, сам автор: узнают импортёр, который его вёл и
// видел, а от администратора — и автор. Ссылки нет — открывать нечего. Вызывать только после удаления: уведомления заказа
// удаляются вместе с ним.
func (s *Service) notifyDeleted(ctx context.Context, file repository.MarkingFile, byOwner bool) {
	title := "Заказ удалён администратором"
	if byOwner {
		title = "Заказ удалён владельцем"
	}
	if noticeVisible(file) {
		n := orderNotice(NoticeOrderDeleted, title, file)
		n.FileID = nil
		s.notify(ctx, 0, toImporter, n, idOrZero(file.AssigneeID))
	}
	if !byOwner {
		n := ownerNotice(NoticeOrderDeleted, title, file)
		n.FileID = nil
		s.notifyOwner(ctx, n, file)
	}
}

// notifyDelivered — коды заказов files (повторы — один раз) дошли до клиента clientID (0 — до клиента самого заказа; его нет — ничего):
// узнаёт автор каждого, если это не сам клиент и не импортёр importerID, который передал коды. Коды принял другой покупатель, а
// не клиент заказа, — заголовок про покупателя, а имени клиента заказа во второй строке нет: поставщику имя покупателя не
// показывается (ClientView). Номера накладной клиенту в заголовке нет по той же причине.
func (s *Service) notifyDelivered(ctx context.Context, title string, importerID, clientID int64, files []int64) {
	for _, id := range slices.Compact(slices.Sorted(slices.Values(files))) {
		file, ok := s.noticeOrder(ctx, id)
		owner, client := idOrZero(file.CreatedBy), cmp.Or(clientID, idOrZero(file.ClientID))
		if !ok || client == 0 || owner == client || owner == importerID {
			continue
		}
		title := title
		if client != idOrZero(file.ClientID) {
			title, file.ClientName = "Покупатель принял коды", ""
		}
		s.notifyOwner(ctx, orderNotice(NoticeOrderDelivered, title, file), file)
	}
}
