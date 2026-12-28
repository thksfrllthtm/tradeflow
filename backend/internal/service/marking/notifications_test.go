package marking

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// noticeLog — записанные уведомления в памяти; role — роль получателей последней записи, err — ошибка любого обращения, ctxErr — состояние контекста записи.
type noticeLog struct {
	items       []repository.MarkingNotification
	writes      int
	role        string
	err, ctxErr error
}

func (r *noticeLog) CreateMarkingNotifications(ctx context.Context, role string, items []repository.MarkingNotification) error {
	r.writes++
	r.role, r.ctxErr = role, ctx.Err()
	r.items = append(r.items, items...)
	return r.err
}

func (r *noticeLog) MarkingNotifications(context.Context, int64, int64, int) ([]repository.MarkingNotification, error) {
	return r.items, r.err
}

func (r *noticeLog) MarkingNotificationsUnread(context.Context, int64) (int, error) {
	return len(r.items), r.err
}

func (r *noticeLog) ReadMarkingNotifications(context.Context, int64, []int64) error { return r.err }

// Получатели notify: без нулевых id, повторов и самого автора действия; некому — запроса к БД нет; остальные поля — как в
// событии. Запись — только импортёрам.
func TestNotifyRecipients(t *testing.T) {
	for _, tc := range []struct {
		name       string
		actor      int64
		recipients []int64
		want       []int64
	}{
		{"один", 1, []int64{2}, []int64{2}},
		{"кроме автора", 2, []int64{3, 2, 4}, []int64{3, 4}},
		{"нулевые и повторы", 1, []int64{0, 2, 2, 0, 3, 2}, []int64{2, 3}},
		{"автор неизвестен", 0, []int64{0, 2}, []int64{2}},
		{"только автор", 2, []int64{2, 2}, nil},
		{"только нулевой", 1, []int64{0}, nil},
		{"никого", 1, nil, nil},
	} {
		notices := &noticeLog{}
		(&Service{Notifications: notices}).notify(context.Background(), tc.actor,
			repository.MarkingNotification{Kind: NoticeOrderSent, Title: "текст", Detail: "вторая", FileID: new(int64(7))}, tc.recipients...)
		var got []int64
		for _, item := range notices.items {
			got = append(got, item.UserID)
			if item.Kind != "order_sent" || item.Title != "текст" || item.Detail != "вторая" || item.FileID == nil || *item.FileID != 7 || item.BillID != nil {
				t.Errorf("%s: %+v", tc.name, item)
			}
		}
		writes, role := 0, ""
		if len(tc.want) > 0 {
			writes, role = 1, repository.RoleImporter // всем — одним запросом
		}
		if !slices.Equal(got, tc.want) || notices.writes != writes || notices.role != role {
			t.Errorf("%s: получили %v (запросов %d, роль %q), ждали %v", tc.name, got, notices.writes, notices.role, tc.want)
		}
	}
}

// Уведомления выключены (nil) — notify, список и отметка ничего не делают, список пустой, а не nil. Запрос оборвали — запись
// всё равно идёт с живым контекстом.
func TestNotificationsDisabledAndCancelled(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	off := &Service{}
	off.notify(ctx, 0, repository.MarkingNotification{}, 2)
	if items, unread, err := off.NotificationList(ctx, 2, 0); items == nil || len(items) != 0 || unread != 0 || err != nil {
		t.Errorf("выключены, список: %#v %d %v", items, unread, err)
	}
	if err := off.ReadNotifications(ctx, 2, nil); err != nil {
		t.Errorf("выключены, прочитано: %v", err)
	}
	notices := &noticeLog{}
	(&Service{Notifications: notices}).notify(ctx, 0, repository.MarkingNotification{}, 2)
	if len(notices.items) != 1 || notices.ctxErr != nil {
		t.Errorf("запрос оборван: %+v, контекст записи %v", notices.items, notices.ctxErr)
	}
}

// accessFiles — доступ к заказам в памяти, как actFiles; err — ошибка чтения, reads — сколько раз читали, ctxErr — состояние
// контекста чтения.
type accessFiles struct {
	actFiles
	err, ctxErr error
	reads       int
}

func (r *accessFiles) MarkingFileAccess(ctx context.Context, id int64) (repository.MarkingAccess, error) {
	r.reads++
	r.ctxErr = ctx.Err()
	if r.err != nil {
		return repository.MarkingAccess{}, r.err
	}
	return r.actFiles.MarkingFileAccess(ctx, id)
}

// Заказ накладной для ссылки — первой позиции и только созданный импортёром накладной; чужой, не прочитан или состав пуст —
// нет, без паники. Уведомления выключены — заказы не читаются; запрос оборван — читаются с живым контекстом.
func TestBillOrder(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	for _, tc := range []struct {
		name, items string
		err         error
		off         bool
		want        int64
		reads       int
	}{
		{name: "свой", items: `[{"fileId":7,"sourceRow":5},{"fileId":8,"sourceRow":2}]`, want: 7, reads: 1},
		{name: "чужой", items: `[{"fileId":8,"sourceRow":2},{"fileId":7,"sourceRow":5}]`, reads: 1},
		{name: "заказа нет", items: `[{"fileId":99,"sourceRow":5}]`, reads: 1},
		{name: "доступ не прочитан", items: `[{"fileId":7,"sourceRow":5}]`, err: errors.New("БД недоступна"), reads: 1},
		{name: "пустой состав", items: `[]`},
		{name: "null", items: `null`},
		{name: "состава нет"},
		{name: "битый JSON", items: `{`},
		{name: "выключены", items: `[{"fileId":7,"sourceRow":5}]`, off: true},
	} {
		files := &accessFiles{actFiles: actFiles{orders: map[int64]repository.MarkingAccess{7: {Owner: 2}, 8: {Owner: 1, Assignee: new(int64(2))}}}, err: tc.err}
		service := &Service{files: files, Notifications: &noticeLog{}}
		if tc.off {
			service.Notifications = nil
		}
		got := idOrZero(service.billOrder(ctx, repository.MarkingClientShipment{ImporterID: 2, Items: repository.JSON(tc.items)}))
		if got != tc.want || files.reads != tc.reads || files.ctxErr != nil {
			t.Errorf("%s: %d (чтений %d, контекст %v), ждали %d (%d)", tc.name, got, files.reads, files.ctxErr, tc.want, tc.reads)
		}
	}
}

// releaseFiles — заказ в памяти: чтение отвечает readErr, снятие закрепления — releaseErr, список импортёров — listErr.
type releaseFiles struct {
	FileRepository
	file                         repository.MarkingFile
	readErr, releaseErr, listErr error
	released                     int
}

func (r *releaseFiles) MarkingFile(context.Context, int64) (repository.MarkingFile, error) {
	return r.file, r.readErr
}

func (r *releaseFiles) ReleaseMarkingFile(context.Context, int64, int64) error {
	r.released++
	return r.releaseErr
}

func (r *releaseFiles) MarkingImporters(context.Context) ([]repository.MarkingImporter, error) {
	return []repository.MarkingImporter{{ID: 2}, {ID: 3}}, r.listErr
}

// Уведомление — «по возможности»: заказ или импортёры не прочитались, запись не удалась — действие всё равно выполнено без
// ошибки; само действие не удалось — его ошибка, и уведомлений нет.
func TestNotificationsDoNotBreakAction(t *testing.T) {
	broken := errors.New("БД недоступна")
	for _, tc := range []struct {
		name  string
		files releaseFiles
		write error
		want  error
		kinds []string
	}{
		{"всё прошло", releaseFiles{}, nil, nil, []string{"order_unassigned", "order_free"}},
		{"заказ не прочитан", releaseFiles{readErr: broken}, nil, nil, nil},
		{"импортёры не прочитаны", releaseFiles{listErr: broken}, nil, nil, []string{"order_unassigned"}},
		{"запись не удалась", releaseFiles{}, broken, nil, []string{"order_unassigned", "order_free"}},
		{"действие не удалось", releaseFiles{releaseErr: repository.ErrNotFound}, nil, repository.ErrNotFound, nil},
	} {
		files, notices := tc.files, &noticeLog{err: tc.write}
		files.file = repository.MarkingFile{ID: 7, Name: "заказ.xlsx", SentCount: 1, CreatedBy: new(int64(1)), CreatedByRole: repository.RoleClient, AssigneeID: new(int64(2))}
		err := (&Service{files: &files, Notifications: notices}).Release(context.Background(), 7, repository.AllUsers)
		var kinds []string
		for _, item := range notices.items {
			kinds = append(kinds, item.Kind)
		}
		if !errors.Is(err, tc.want) || files.released != 1 || !slices.Equal(kinds, tc.kinds) {
			t.Errorf("%s: %v, снято %d раз, уведомления %v", tc.name, err, files.released, kinds)
		}
	}
}
