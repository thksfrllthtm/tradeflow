package marking

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// noticeLog — записанные уведомления в памяти; roles — роли получателей последней записи, admins — действующие администраторы,
// err — ошибка любого обращения, ctxErr — состояние контекста записи.
type noticeLog struct {
	items       []repository.MarkingNotification
	writes      int
	roles       []string
	admins      []int64
	opened      bool                           // маркировки заказа открыты
	orders      int64                          // заказов на модерации за импортёром (id — 1..orders)
	own         int64                          // заказов в работе, которые импортёр создал сам
	held        int64                          // кодов на складе импортёра, ещё не у клиента
	bills       repository.MarkingWaitingBills // накладные, ждущие сотрудника
	senders     map[int64]int64                // кто отправил накладную за клиента: записанное SetMarkingShipmentSender
	joinKind    string                         // вид уведомления, с которым объединяет JoinMarkingNotification; "" — не с чем
	joined      []repository.MarkingNotification
	joins       int      // обращений JoinMarkingNotification
	among       []string // виды и срок последнего из них
	within      time.Duration
	ownReads    int   // обращений MarkingImporterOwnOrders
	billsErr    error // ошибка только MarkingWaitingBills
	err, ctxErr error
}

func (r *noticeLog) MarkingAdmins(context.Context) ([]int64, error)          { return r.admins, r.err }
func (r *noticeLog) MarkingMarksOpened(context.Context, int64) (bool, error) { return r.opened, r.err }
func (r *noticeLog) MarkingImporterOrders(context.Context, int64) ([]int64, error) {
	ids := make([]int64, r.orders)
	for i := range ids {
		ids[i] = int64(i + 1)
	}
	return ids, r.err
}
func (r *noticeLog) MarkingImporterOwnOrders(context.Context, int64) (int64, error) {
	r.ownReads++
	return r.own, r.err
}
func (r *noticeLog) MarkingImporterHeld(context.Context, int64) (int64, error) { return r.held, r.err }
func (r *noticeLog) MarkingWaitingBills(context.Context, int64) (repository.MarkingWaitingBills, error) {
	if r.billsErr != nil {
		return repository.MarkingWaitingBills{}, r.billsErr
	}
	return r.bills, r.err
}
func (r *noticeLog) SetMarkingShipmentSender(ctx context.Context, id, userID int64) error {
	r.writes++
	r.ctxErr = ctx.Err()
	if r.err == nil {
		if r.senders == nil {
			r.senders = map[int64]int64{}
		}
		r.senders[id] = userID
	}
	return r.err
}
func (r *noticeLog) JoinMarkingNotification(ctx context.Context, roles []string, kind string, among []string, within time.Duration, n repository.MarkingNotification) (bool, error) {
	r.joins++
	r.roles, r.among, r.within, r.ctxErr = roles, among, within, ctx.Err()
	if r.err != nil || kind != r.joinKind {
		return false, r.err
	}
	r.joined = append(r.joined, n)
	return true, nil
}

func (r *noticeLog) CreateMarkingNotifications(ctx context.Context, roles []string, items []repository.MarkingNotification) error {
	r.writes++
	r.roles, r.ctxErr = roles, ctx.Err()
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

func (r *noticeLog) ReadMarkingBillNotifications(context.Context, int64, []string, int64) error {
	return r.err
}
func (r *noticeLog) ReadMarkingFileNotifications(context.Context, int64, string, int64) error {
	return r.err
}

func (r *noticeLog) DeleteMarkingNotifications(ctx context.Context, kind string, billID int64) error {
	r.ctxErr = ctx.Err()
	if r.err == nil {
		r.items = slices.DeleteFunc(r.items, func(n repository.MarkingNotification) bool {
			return n.Kind == kind && n.BillID != nil && *n.BillID == billID
		})
	}
	return r.err
}

// Получатели notify: без нулевых id, повторов и самого автора действия — названного явно или запомненного в запросе
// (WithActor); некому — запроса к БД нет; остальные поля — как в событии; роли получателей уходят в запись как заданы.
func TestNotifyRecipients(t *testing.T) {
	for _, tc := range []struct {
		name       string
		actor      int64
		recipients []int64
		want       []int64
	}{
		{"один", 1, []int64{2}, []int64{2}},
		{"кроме автора", 2, []int64{3, 2, 4}, []int64{3, 4}},
		{"кроме автора из запроса", 0, []int64{3, 9, 4}, []int64{3, 4}},
		{"автор и автор из запроса", 3, []int64{3, 9, 4}, []int64{4}},
		{"нулевые и повторы", 1, []int64{0, 2, 2, 0, 3, 2}, []int64{2, 3}},
		{"автор неизвестен", 0, []int64{0, 2}, []int64{2}},
		{"только автор", 2, []int64{2, 2}, nil},
		{"только нулевой", 1, []int64{0}, nil},
		{"никого", 1, nil, nil},
	} {
		notices := &noticeLog{}
		(&Service{Notifications: notices}).notify(WithActor(context.Background(), 9), tc.actor, toSender,
			repository.MarkingNotification{Kind: NoticeOrderSent, Title: "текст", Detail: "вторая", FileID: new(int64(7))}, tc.recipients...)
		var got []int64
		for _, item := range notices.items {
			got = append(got, item.UserID)
			if item.Kind != "order_sent" || item.Title != "текст" || item.Detail != "вторая" || item.FileID == nil || *item.FileID != 7 || item.BillID != nil {
				t.Errorf("%s: %+v", tc.name, item)
			}
		}
		writes, roles := 0, []string(nil)
		if len(tc.want) > 0 {
			writes, roles = 1, []string{repository.RoleClient, repository.RoleSupplier} // всем — одним запросом
		}
		if !slices.Equal(got, tc.want) || notices.writes != writes || !slices.Equal(notices.roles, roles) {
			t.Errorf("%s: получили %v (запросов %d, роли %q), ждали %v", tc.name, got, notices.writes, notices.roles, tc.want)
		}
	}
}

// Уведомления выключены (nil) — notify, список и отметка ничего не делают, список пустой, а не nil. Запрос оборвали — запись
// всё равно идёт с живым контекстом.
func TestNotificationsDisabledAndCancelled(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	off := &Service{}
	off.notify(ctx, 0, toImporter, repository.MarkingNotification{}, 2)
	if items, unread, err := off.NotificationList(ctx, 2, 0); items == nil || len(items) != 0 || unread != 0 || err != nil {
		t.Errorf("выключены, список: %#v %d %v", items, unread, err)
	}
	if err := off.ReadNotifications(ctx, 2, nil); err != nil {
		t.Errorf("выключены, прочитано: %v", err)
	}
	notices := &noticeLog{}
	(&Service{Notifications: notices}).notify(ctx, 0, toImporter, repository.MarkingNotification{}, 2)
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
		{"всё прошло", releaseFiles{}, nil, nil, []string{"order_unassigned", "order_free", "order_released"}},
		{"заказ не прочитан", releaseFiles{readErr: broken}, nil, nil, nil},
		{"импортёры не прочитаны", releaseFiles{listErr: broken}, nil, nil, []string{"order_unassigned", "order_released"}},
		{"запись не удалась", releaseFiles{}, broken, nil, []string{"order_unassigned", "order_free", "order_released"}},
		{"действие не удалось", releaseFiles{releaseErr: repository.ErrNotFound}, nil, repository.ErrNotFound, nil},
	} {
		files, notices := tc.files, &noticeLog{err: tc.write}
		files.file = repository.MarkingFile{ID: 7, Name: "заказ.xlsx", RowCount: 1, SentCount: 1, CreatedBy: new(int64(1)), CreatedByRole: repository.RoleClient, AssigneeID: new(int64(2))}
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
