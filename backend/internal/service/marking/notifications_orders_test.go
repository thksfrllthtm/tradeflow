package marking

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// Заказы без импортёра — всем действующим администраторам, и тому, кто сам отключил импортёра или сменил ему роль; без ссылки
// на заказ. Собственные заказы — только у отключённого: сменившему роль они не считаются и не читаются. Заказов нет или их
// число не прочитано — никому.
func TestNotifyImporterGone(t *testing.T) {
	for _, tc := range []struct {
		name        string
		disabled    bool
		orders, own int64
		err         error
		title       string
		detail      string // "" — уведомлений нет
	}{
		{"отключён", true, 3, 0, nil, "Заказы без импортёра: 3", "Импортёр Иван отключён — закрепите заказы за другим"},
		{"отключён, только собственные", true, 0, 2, nil, "Заказы без импортёра: 2", "Импортёр Иван отключён — передайте его собственные заказы другому импортёру"},
		{"отключён, и те и другие", true, 3, 2, nil, "Заказы без импортёра: 5", "Импортёр Иван отключён — закрепите заказы за другим; его собственные (2) передайте другому импортёру"},
		{"сменил роль", false, 3, 0, nil, "Заказы без импортёра: 3", "Иван больше не импортёр — закрепите заказы за другим"},
		{"сменил роль, есть собственные", false, 3, 2, nil, "Заказы без импортёра: 3", "Иван больше не импортёр — закрепите заказы за другим"},
		{"сменил роль, только собственные", false, 0, 2, nil, "", ""},
		{"отключён, заказов нет", true, 0, 0, nil, "", ""},
		{"сменил роль, заказов нет", false, 0, 0, nil, "", ""},
		{"заказы не прочитаны", true, 3, 2, errors.New("БД недоступна"), "", ""},
	} {
		notices := &noticeLog{admins: []int64{5, 6}, orders: tc.orders, own: tc.own, err: tc.err}
		(&Service{Notifications: notices}).NotifyImporterGone(WithActor(context.Background(), 5), 2, "Иван", tc.disabled)
		var users []int64
		for _, item := range notices.items {
			users = append(users, item.UserID)
			if item.Kind != "importer_gone" || item.Title != tc.title || item.Detail != tc.detail || item.FileID != nil || item.BillID != nil {
				t.Errorf("%s: %+v", tc.name, item)
			}
		}
		var want []int64
		var roles []string
		if tc.detail != "" {
			want, roles = []int64{5, 6}, []string{repository.RoleAdmin}
		}
		if !slices.Equal(users, want) || !slices.Equal(notices.roles, roles) {
			t.Errorf("%s: получили %v (роли %q), ждали %v", tc.name, users, notices.roles, want)
		}
		if !tc.disabled && notices.ownReads != 0 {
			t.Errorf("%s: собственные заказы прочитаны", tc.name)
		}
	}
	(&Service{}).NotifyImporterGone(context.Background(), 2, "Иван", true) // уведомления выключены — без паники
}

// leadFiles — сотрудник заказа в памяти: чтение отвечает err.
type leadFiles struct {
	FileRepository
	err error
}

func (r leadFiles) UserByID(context.Context, int64) (repository.User, error) {
	return repository.User{ID: 2, Role: repository.RoleImporter}, r.err
}

// Сбой чтения ради уведомления: администраторы или открытые маркировки не прочитаны — уведомлений нет; импортёр не прочитан —
// просьба всё равно ему, а не администраторам; импортёра больше нет — администраторам.
func TestOrderNoticesReadFailure(t *testing.T) {
	broken := errors.New("БД недоступна")
	ctx := context.Background()
	order := repository.MarkingFile{ID: 7, Name: "заказ.xlsx", SentCount: 1, CreatedBy: new(int64(1)), CreatedByRole: repository.RoleClient, AssigneeID: new(int64(2))}
	ask := func(s *Service) { s.notifyLead(ctx, 1, orderNotice(NoticeEditAsked, "просьба", order), order) }
	for _, tc := range []struct {
		name    string
		notices noticeLog
		users   error // ошибка чтения импортёра
		run     func(s *Service)
		want    []int64
	}{
		{"администраторы не прочитаны", noticeLog{err: broken}, nil, func(s *Service) { s.notifyAdmins(ctx, 0, repository.MarkingNotification{}) }, nil},
		{"открытие не прочитано", noticeLog{opened: true, err: broken}, nil, func(s *Service) { s.notifyMarksReady(ctx, order) }, nil},
		{"открытие прочитано", noticeLog{opened: true}, nil, func(s *Service) { s.notifyMarksReady(ctx, order) }, []int64{1}},
		{"импортёр не прочитан", noticeLog{}, broken, ask, []int64{2}},
		{"импортёра больше нет", noticeLog{}, repository.ErrNotFound, ask, []int64{5, 6}},
	} {
		notices := tc.notices
		notices.admins = []int64{5, 6}
		tc.run(&Service{files: leadFiles{err: tc.users}, Notifications: &notices})
		var users []int64
		for _, item := range notices.items {
			users = append(users, item.UserID)
		}
		if !slices.Equal(users, tc.want) {
			t.Errorf("%s: получили %v, ждали %v", tc.name, users, tc.want)
		}
	}
}
