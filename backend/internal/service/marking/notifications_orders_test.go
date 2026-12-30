package marking

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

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

// Коды выданы: маркировки уже были открыты — «готовы по строкам: N» владельцу и клиенту заказа сотрудника, кроме того, кто
// выдал; открылись этой же записью — только «маркировки готовы»; закрыты и после записи или строк с новыми кодами нет — никому.
func TestNotifyMoreMarks(t *testing.T) {
	const first, forStaff, more = "Маркировки готовы — можно наносить", "Маркировки готовы — клиент может наносить", "Готовы маркировки по строкам: 3"
	for _, tc := range []struct {
		name          string
		role          string // роль владельца
		owner, client int64
		actor         int64
		before, after bool // открыты до записи и после неё
		rows          int
		title         string
		want          []int64 // автор-сотрудник (4) — с заголовком forStaff вместо first
	}{
		{"клиент", repository.RoleClient, 1, 1, 2, true, true, 3, more, []int64{1}},
		{"поставщик: клиенту заказа — нет", repository.RoleSupplier, 1, 9, 2, true, true, 3, more, []int64{1}},
		{"заказ сотрудника", repository.RoleModerator, 4, 9, 2, true, true, 3, more, []int64{4, 9}},
		{"заказ сотрудника без клиента", repository.RoleModerator, 4, 0, 2, true, true, 3, more, []int64{4}},
		{"импортёр в своём заказе", repository.RoleImporter, 2, 9, 2, true, true, 3, more, []int64{9}},
		{"новых кодов нет", repository.RoleClient, 1, 1, 2, true, true, 0, "", nil},
		{"открылись этой записью", repository.RoleClient, 1, 1, 2, false, true, 3, first, []int64{1}},
		{"открылись этой записью, заказ сотрудника", repository.RoleModerator, 4, 9, 2, false, true, 3, first, []int64{4, 9}},
		{"закрыты и после записи", repository.RoleClient, 1, 1, 2, false, false, 3, "", nil},
	} {
		order := repository.MarkingFile{ID: 7, Name: "заказ.xlsx", SentCount: 1, CreatedBy: &tc.owner, CreatedByRole: tc.role}
		if tc.client != 0 {
			order.ClientID, order.ClientName = &tc.client, "Клиент заказа"
		}
		if tc.before {
			order.MarksOpenedAt = new(time.Now())
		}
		notices := &noticeLog{opened: tc.after}
		files := &accessFiles{actFiles: actFiles{orders: map[int64]repository.MarkingAccess{7: {Owner: tc.owner, OwnerRole: tc.role}}}}
		service, ctx := &Service{files: files, Notifications: notices}, WithActor(context.Background(), tc.actor)
		service.notifyMarksReady(ctx, order) // как в SetStages
		service.notifyMoreMarks(ctx, order, tc.rows)
		var users []int64
		for _, item := range notices.items {
			users = append(users, item.UserID)
			title := tc.title
			if title == first && item.UserID == 4 {
				title = forStaff
			}
			if item.Kind != "marks_ready" || item.Title != title || item.Detail != "заказ.xlsx" || item.FileID == nil || *item.FileID != 7 || item.BillID != nil {
				t.Errorf("%s: %+v", tc.name, item)
			}
		}
		if !slices.Equal(users, tc.want) {
			t.Errorf("%s: получили %v, ждали %v", tc.name, users, tc.want)
		}
	}
	(&Service{}).notifyMoreMarks(context.Background(), repository.MarkingFile{MarksOpenedAt: new(time.Now())}, 1) // выключены — без паники
}

// Клиент заказа сотрудника без входа: о маркировках ему не пишут, а автору — «можно наносить», действует он. Вход — свежий: в
// заказе, прочитанном раньше, клиента могли с тех пор сменить; не прочитан — как в заказе.
func TestMarksClient(t *testing.T) {
	const own, forStaff = "4 Маркировки готовы — можно наносить", "4 Маркировки готовы — клиент может наносить"
	broken := errors.New("БД недоступна")
	for _, tc := range []struct {
		name       string
		was, fresh bool // клиент без входа: в прочитанном заказе и сейчас
		err        error
		want       []string
	}{
		{"входит", false, false, nil, []string{forStaff, "9 Маркировки готовы — можно наносить"}},
		{"без входа", true, true, nil, []string{own}},
		{"сменили на клиента без входа", false, true, nil, []string{own}},
		{"сменили на клиента со входом", true, false, nil, []string{forStaff, "9 Маркировки готовы — можно наносить"}},
		{"не прочитан, был без входа", true, false, broken, []string{own}},
		{"не прочитан, входил", false, true, broken, []string{forStaff, "9 Маркировки готовы — можно наносить"}},
	} {
		files := &accessFiles{actFiles: actFiles{orders: map[int64]repository.MarkingAccess{7: {Owner: 4, OwnerRole: repository.RoleModerator, ClientNoLogin: tc.fresh}}}, err: tc.err}
		notices := &noticeLog{opened: true}
		(&Service{files: files, Notifications: notices}).notifyMarksReady(context.Background(), repository.MarkingFile{ID: 7, Name: "заказ.xlsx",
			CreatedBy: new(int64(4)), CreatedByRole: repository.RoleModerator, ClientID: new(int64(9)), ClientNoLogin: tc.was})
		var got []string
		for _, item := range notices.items {
			got = append(got, fmt.Sprint(item.UserID, " ", item.Title))
		}
		if !slices.Equal(got, tc.want) {
			t.Errorf("%s: %q, ждали %q", tc.name, got, tc.want)
		}
	}
}

// Закрепление снято: остальным импортёрам «свободный заказ» — только если заказу ещё нужен импортёр: есть строка без решения
// или просьба автора без ответа. Владельцу и (снял администратор) прежнему импортёру — всегда.
func TestReleaseFreeOnlyInWork(t *testing.T) {
	for _, tc := range []struct {
		name                 string
		received, rejected   int // из трёх строк
		rowsAsked, editAsked int
		free                 bool
	}{
		{"коды у всех строк", 3, 0, 0, 0, false},
		{"решение по каждой строке", 2, 1, 0, 0, false},
		{"отказ всем строкам", 0, 3, 0, 0, false},
		{"строка без решения", 1, 1, 0, 0, true},
		{"решений нет", 0, 0, 0, 0, true},
		{"просят добавить строки", 2, 1, 2, 0, true},
		{"просят изменить строку", 2, 1, 0, 1, true},
	} {
		for _, by := range []struct {
			name  string
			user  int64
			actor int64
			kinds []string // без order_free
		}{
			{"администратор", repository.AllUsers, 5, []string{"order_unassigned 2", "order_released 1"}},
			{"сам импортёр", 2, 2, []string{"order_released 1"}},
		} {
			files, notices := &releaseFiles{}, &noticeLog{}
			files.file = repository.MarkingFile{ID: 7, Name: "заказ.xlsx", SentCount: 3, RowCount: 3, ReceivedCount: tc.received, RejectedCount: tc.rejected,
				RowsAsked: tc.rowsAsked, EditAskedCount: tc.editAsked, CreatedBy: new(int64(1)), CreatedByRole: repository.RoleClient, AssigneeID: new(int64(2))}
			if err := (&Service{files: files, Notifications: notices}).Release(WithActor(context.Background(), by.actor), 7, by.user); err != nil {
				t.Fatalf("%s, %s: %v", tc.name, by.name, err)
			}
			want := slices.Clone(by.kinds)
			if tc.free {
				want = append(want, "order_free 3") // импортёры releaseFiles — 2 и 3
			}
			var got []string
			for _, item := range notices.items {
				got = append(got, fmt.Sprint(item.Kind, " ", item.UserID))
			}
			slices.Sort(got)
			slices.Sort(want)
			if !slices.Equal(got, want) {
				t.Errorf("%s, %s: %v, ждали %v", tc.name, by.name, got, want)
			}
		}
	}
}

// Склад импортёра 2 забыт: его уведомления importer_stock удалены у всех, и прочитанные; о другом импортёре, других видов с тем
// же номером и без номера — на месте. Запрос оборван — удаление идёт с живым контекстом; сбой и выключенные уведомления — без
// паники.
func TestForgetImporterStock(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	own, other := new(int64(2)), new(int64(3))
	items := []repository.MarkingNotification{
		{ID: 1, UserID: 5, Kind: "importer_stock", BillID: own},
		{ID: 2, UserID: 6, Kind: "importer_stock", BillID: own, ReadAt: new(time.Now())},
		{ID: 3, UserID: 5, Kind: "importer_stock", BillID: other},
		{ID: 4, UserID: 5, Kind: "cargo_bill_accepted", BillID: own},
		{ID: 5, UserID: 5, Kind: "importer_gone"},
	}
	for _, tc := range []struct {
		name string
		err  error
		want []int64
	}{{"удалены", nil, []int64{3, 4, 5}}, {"сбой", errors.New("БД недоступна"), []int64{1, 2, 3, 4, 5}}} {
		notices := &noticeLog{items: slices.Clone(items), err: tc.err}
		(&Service{Notifications: notices}).ForgetImporterStock(ctx, 2)
		var left []int64
		for _, item := range notices.items {
			left = append(left, item.ID)
		}
		if !slices.Equal(left, tc.want) || notices.ctxErr != nil {
			t.Errorf("%s: остались %v (контекст %v), ждали %v", tc.name, left, notices.ctxErr, tc.want)
		}
	}
	(&Service{}).ForgetImporterStock(ctx, 2)
}
