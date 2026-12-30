package httpapi

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
)

// noticeMemory — уведомления в памяти (marking.NotificationRepository), общие для серверов сценария (on).
type noticeMemory struct {
	items []repository.MarkingNotification
	// users — сотрудники сценария (repo.users): задан — запись, как в базе, только действующим сотрудникам одной из ролей
	// события (repository.CreateMarkingNotifications, TestMarkingNotificationsActiveRole); nil — всем подряд.
	users  map[int64]repository.User
	admins []int64             // действующие администраторы
	opened func(id int64) bool // открыты ли маркировки заказа; nil — нет
	orders int64               // заказов на модерации за импортёром (id — work)
	work   []int64             // id этих заказов; nil — 1..orders
	own    int64               // заказов в работе, которые импортёр создал сам
	held   int64               // кодов на складе импортёра, ещё не у клиента
	bills  repository.MarkingWaitingBills
	sender func(id, userID int64) // запись того, кто отправил накладную за клиента; nil — не пишется
	seen   int                    // сколько уже проверил expect
	lastID int64                  // id последнего записанного: удаление номера не освобождает
}

// DeleteMarkingNotifications — как в базе: вида kind с накладной billID у всех получателей, и прочитанные.
func (n *noticeMemory) DeleteMarkingNotifications(_ context.Context, kind string, billID int64) error {
	var kept []repository.MarkingNotification
	seen := n.seen
	for i, item := range n.items {
		if item.Kind != kind || item.BillID == nil || *item.BillID != billID {
			kept = append(kept, item)
		} else if i < n.seen {
			seen--
		}
	}
	n.items, n.seen = kept, seen
	return nil
}

func (n *noticeMemory) MarkingAdmins(context.Context) ([]int64, error) { return n.admins, nil }
func (n *noticeMemory) MarkingMarksOpened(_ context.Context, id int64) (bool, error) {
	return n.opened != nil && n.opened(id), nil
}
func (n *noticeMemory) MarkingImporterOrders(context.Context, int64) ([]int64, error) {
	if n.work != nil {
		return n.work, nil
	}
	ids := make([]int64, n.orders)
	for i := range ids {
		ids[i] = int64(i + 1)
	}
	return ids, nil
}
func (n *noticeMemory) MarkingImporterOwnOrders(context.Context, int64) (int64, error) {
	return n.own, nil
}
func (n *noticeMemory) MarkingImporterHeld(context.Context, int64) (int64, error) { return n.held, nil }
func (n *noticeMemory) MarkingWaitingBills(context.Context, int64) (repository.MarkingWaitingBills, error) {
	return n.bills, nil
}
func (n *noticeMemory) SetMarkingShipmentSender(_ context.Context, id, userID int64) error {
	if n.sender != nil {
		n.sender(id, userID)
	}
	return nil
}

// JoinMarkingNotification — как в базе: последнее уведомление видов among того же получателя о той же накладной, если оно вида
// kind, не прочитано и записано не раньше чем within назад, получает вид и текст with; получатель — как в
// CreateMarkingNotifications, только действующий сотрудник одной из ролей roles.
func (n *noticeMemory) JoinMarkingNotification(_ context.Context, roles []string, kind string, among []string, within time.Duration, with repository.MarkingNotification) (bool, error) {
	if user, known := n.users[with.UserID]; n.users != nil && (!known || user.DisabledAt != nil || !slices.Contains(roles, user.Role)) {
		return false, nil
	}
	for i := len(n.items) - 1; i >= 0; i-- {
		item := &n.items[i]
		if item.UserID != with.UserID || item.BillID == nil || with.BillID == nil || *item.BillID != *with.BillID || !slices.Contains(among, item.Kind) {
			continue
		}
		if item.Kind != kind || item.ReadAt != nil || time.Since(item.CreatedAt) > within {
			return false, nil
		}
		item.Kind, item.Title, item.Detail = with.Kind, with.Title, with.Detail
		return true, nil
	}
	return false, nil
}

func (n *noticeMemory) CreateMarkingNotifications(_ context.Context, roles []string, items []repository.MarkingNotification) error {
	for _, item := range items {
		if user, known := n.users[item.UserID]; n.users != nil && (!known || user.DisabledAt != nil || !slices.Contains(roles, user.Role)) {
			continue
		}
		n.lastID++
		item.ID, item.CreatedAt = n.lastID, time.Now()
		n.items = append(n.items, item)
	}
	return nil
}

func (n *noticeMemory) MarkingNotifications(_ context.Context, userID, before int64, limit int) ([]repository.MarkingNotification, error) {
	out := []repository.MarkingNotification{}
	for _, item := range slices.Backward(n.items) {
		if item.UserID == userID && (before == 0 || item.ID < before) && len(out) < limit {
			out = append(out, item)
		}
	}
	return out, nil
}

func (n *noticeMemory) MarkingNotificationsUnread(_ context.Context, userID int64) (count int, err error) {
	for _, item := range n.items {
		if item.UserID == userID && item.ReadAt == nil {
			count++
		}
	}
	return count, nil
}

func (n *noticeMemory) ReadMarkingNotifications(_ context.Context, userID int64, ids []int64) error {
	for i := range n.items {
		if item := &n.items[i]; item.UserID == userID && item.ReadAt == nil && (len(ids) == 0 || slices.Contains(ids, item.ID)) {
			item.ReadAt = new(time.Now())
		}
	}
	return nil
}

// ReadMarkingBillNotifications, ReadMarkingFileNotifications — как в базе: непрочитанные этого получателя, этих видов, об этой
// накладной или заказе.
func (n *noticeMemory) ReadMarkingBillNotifications(_ context.Context, userID int64, kinds []string, billID int64) error {
	n.markRead(func(item repository.MarkingNotification) bool {
		return item.UserID == userID && slices.Contains(kinds, item.Kind) && item.BillID != nil && *item.BillID == billID
	})
	return nil
}
func (n *noticeMemory) ReadMarkingFileNotifications(_ context.Context, userID int64, kind string, fileID int64) error {
	n.markRead(func(item repository.MarkingNotification) bool {
		return item.UserID == userID && item.Kind == kind && item.FileID != nil && *item.FileID == fileID
	})
	return nil
}
func (n *noticeMemory) markRead(match func(repository.MarkingNotification) bool) {
	for i := range n.items {
		if item := &n.items[i]; item.ReadAt == nil && match(*item) {
			item.ReadAt = new(time.Now())
		}
	}
}

// on — server с этими уведомлениями. После withChecker и useSlots: они создают сервис маркировок заново.
func (n *noticeMemory) on(server *Server) *Server {
	server.marking.Notifications = n
	return server
}

// notice — уведомление для сравнения: user — получатель, file и bill — 0, если ссылки нет.
type notice struct {
	user                int64
	kind, title, detail string
	file, bill          int64
}

// noticeOf — записанное уведомление для сравнения.
func noticeOf(item repository.MarkingNotification) notice {
	one := notice{user: item.UserID, kind: item.Kind, title: item.Title, detail: item.Detail}
	if item.FileID != nil {
		one.file = *item.FileID
	}
	if item.BillID != nil {
		one.bill = *item.BillID
	}
	return one
}

// expect — с прошлой проверки записаны ровно want (порядок не важен); без want — ничего.
func (n *noticeMemory) expect(t *testing.T, name string, want ...notice) {
	t.Helper()
	var got []notice
	for _, item := range n.items[n.seen:] {
		got = append(got, noticeOf(item))
	}
	n.seen = len(n.items)
	order := func(a, b notice) int {
		return cmp.Or(cmp.Compare(a.user, b.user), cmp.Compare(a.kind, b.kind), cmp.Compare(a.file, b.file))
	}
	slices.SortFunc(got, order)
	slices.SortFunc(want, order)
	if !slices.Equal(got, want) {
		t.Errorf("%s: уведомления\n%+v, ждали\n%+v", name, got, want)
	}
}

const (
	noticesPath    = "/api/marking/notifications"
	noticeReadPath = noticesPath + "/read"
)

// Уведомления — шести ролям маркировок (список — 200, прочитано — 204), остальным сотрудникам — 403, без входа — 401; отказ
// ничего не отмечает.
func TestMarkingNotificationRoutesAccess(t *testing.T) {
	for _, tc := range []struct {
		role    string
		allowed bool
	}{
		{repository.RoleAdmin, true}, {repository.RoleImporter, true}, {repository.RoleModerator, true}, {repository.RoleClient, true},
		{repository.RoleSupplier, true}, {repository.RoleCargo, true}, {repository.RoleInvoicer, false}, {repository.RoleTranslator, false},
	} {
		server, _ := markingServer(tc.role)
		notices := &noticeMemory{}
		notices.on(server)
		notices.CreateMarkingNotifications(context.Background(), nil, []repository.MarkingNotification{{UserID: 1, Kind: "order_sent"}})
		list, read := http.StatusOK, http.StatusNoContent
		if !tc.allowed {
			list, read = http.StatusForbidden, http.StatusForbidden
		}
		for _, method := range []string{http.MethodGet, http.MethodPost} {
			path, want := noticesPath, list
			if method == http.MethodPost {
				path, want = noticeReadPath, read
			}
			if response := serveMarking(server, false, httptest.NewRequest(method, path, nil)); response.Code != http.StatusUnauthorized || notices.items[0].ReadAt != nil {
				t.Errorf("%s без входа %s: %d", tc.role, path, response.Code)
			}
			if response := markingSend(server, method, path, ""); response.Code != want {
				t.Errorf("%s %s: %d %s, ждали %d", tc.role, path, response.Code, response.Body.String(), want)
			}
		}
		if got := notices.items[0].ReadAt != nil; got != tc.allowed {
			t.Errorf("%s: прочитано %v", tc.role, got)
		}
	}
	// Логисту открыт раздел уведомлений, а не всё с похожим началом адреса.
	for path, want := range map[string]bool{noticesPath: true, noticeReadPath: true, noticesPath + "X": false} {
		if got := sectionAllowed(repository.User{Role: repository.RoleCargo}, http.MethodGet, path); got != want {
			t.Errorf("sectionAllowed(cargo, %s) = %v", path, got)
		}
	}
}

// noticeList — GET уведомлений: id по порядку и unread; ключи ответа и уведомлений — по контракту (получателя нет), items — не null.
func noticeList(t *testing.T, server *Server, query string) (ids []int64, unread int) {
	t.Helper()
	response := markingGet(server, noticesPath+query)
	var body struct {
		Items  []json.RawMessage `json:"items"`
		Unread int               `json:"unread"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &body) != nil || body.Items == nil {
		t.Fatalf("список%s: %d %s", query, response.Code, response.Body.String())
	}
	if keys := jsonKeys(t, response.Body.Bytes()); !slices.Equal(keys, []string{"items", "unread"}) {
		t.Errorf("ключи ответа %v", keys)
	}
	for _, raw := range body.Items {
		if keys := jsonKeys(t, raw); !slices.Equal(keys, []string{"billId", "createdAt", "detail", "fileId", "id", "kind", "readAt", "title"}) {
			t.Errorf("ключи уведомления %v", keys)
		}
		var item struct{ ID int64 }
		json.Unmarshal(raw, &item)
		ids = append(ids, item.ID)
	}
	return ids, body.Unread
}

// Каждый видит только свои уведомления, страницами по 30, новые сверху; unread — все непрочитанные. Прочитано — по ids (чужие
// не затрагиваются), без тела или с пустыми ids — все свои. Неверные before и тело — 400, ничего не отмечено. Код 204 через
// Router — действие не пишется в журнал (журнала в тестах нет: запись в него сорвала бы ответ).
func TestMarkingNotificationsOwnOnly(t *testing.T) {
	_, repo := markingServer(repository.RoleImporter)
	notices := &noticeMemory{}
	ivan, petr := notices.on(as(repo, 2, repository.RoleImporter)), notices.on(as(repo, 3, repository.RoleImporter))
	if ids, unread := noticeList(t, ivan, ""); len(ids) != 0 || unread != 0 {
		t.Errorf("пусто: %v %d", ids, unread)
	}
	for i := range 32 { // Петру — id 2, остальные 31 — Ивану
		user := int64(2)
		if i == 1 {
			user = 3
		}
		notices.CreateMarkingNotifications(context.Background(), nil, []repository.MarkingNotification{{UserID: user, Kind: "order_sent", Title: "т"}})
	}
	first, unread := noticeList(t, ivan, "")
	if len(first) != 30 || first[0] != 32 || first[29] != 3 || unread != 31 {
		t.Errorf("первая страница: %v, unread %d", first, unread)
	}
	if ids, unread := noticeList(t, ivan, "?before=3"); !slices.Equal(ids, []int64{1}) || unread != 31 {
		t.Errorf("вторая страница: %v, unread %d", ids, unread)
	}
	if ids, unread := noticeList(t, petr, ""); !slices.Equal(ids, []int64{2}) || unread != 1 {
		t.Errorf("другому: %v, unread %d", ids, unread)
	}
	for _, before := range []string{"x", "-1", "1.5", "99999999999999999999"} {
		if response := markingGet(ivan, noticesPath+"?before="+before); response.Code != http.StatusBadRequest || errorField(response) != "before" {
			t.Errorf("before=%s: %d %s", before, response.Code, response.Body.String())
		}
	}
	for name, body := range map[string]string{"не JSON": "x", "ids не список": `{"ids":1}`, "id не число": `{"ids":["1"]}`, "оборвано": `{"ids":[1`,
		"больше лимита": `{"ids":[` + strings.Repeat("1,", 40<<10) + `1]}`} {
		if response := markingSend(ivan, http.MethodPost, noticeReadPath, body); response.Code != http.StatusBadRequest || errorField(response) != "ids" {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
	read := func(name string, server *Server, body string, ivanLeft, petrLeft int) {
		t.Helper()
		if response := markingSend(server, http.MethodPost, noticeReadPath, body); response.Code != http.StatusNoContent || response.Body.Len() != 0 {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
		_, i := noticeList(t, ivan, "")
		_, p := noticeList(t, petr, "")
		if i != ivanLeft || p != petrLeft {
			t.Errorf("%s: непрочитанных %d и %d, ждали %d и %d", name, i, p, ivanLeft, petrLeft)
		}
	}
	read("только чужое", ivan, `{"ids":[2]}`, 31, 1)
	read("своё и чужое", ivan, `{"ids":[1,2]}`, 30, 1)
	read("без тела — все свои", ivan, "", 0, 1)
	for _, body := range []string{`{}`, `{"ids":[]}`, `{"ids":null}`} {
		notices.items[1].ReadAt = nil
		read("все "+body, petr, body, 0, 0)
	}
	if !notRecorded["POST "+noticeReadPath] {
		t.Error("прочитано пишется в журнал действий")
	}
}

// Отправка на модерацию: закреплённому импортёру — новый или снова (после возврата), без импортёра — всем действующим; заказ
// самого импортёра — никому. Закрепление, снятое самой отправкой (импортёр отключён), — заказ свободен. Без проверки и при
// гонке отправки нет — уведомлений нет.
func TestMarkingNoticesSubmit(t *testing.T) {
	const detail = "заказ.xlsx · Клиент заказа"
	sent := func(user int64) notice {
		return notice{user, "order_sent", "Новый заказ на модерацию", detail, 1, 0}
	}
	free := func(user int64) notice {
		return notice{user, "order_free", "Свободный заказ на модерации", detail, 1, 0}
	}
	everyone := []notice{free(2), free(3), free(orderImporter)}
	for _, tc := range []struct {
		name          string
		owner, sender string // роль автора заказа; роль отправителя, "" — сам автор
		assignee      int64
		returned      bool
		dropped       bool // отправка снимает закрепление
		noClient      bool
		want          []notice
	}{
		{name: "закреплён", owner: repository.RoleClient, assignee: 2, want: []notice{sent(2)}},
		{name: "закреплён, поставщик", owner: repository.RoleSupplier, assignee: 2, want: []notice{sent(2)}},
		{name: "закреплён, отправил администратор", owner: repository.RoleClient, sender: repository.RoleAdmin, assignee: 2, want: []notice{sent(2)}},
		{name: "закреплён, без клиента", owner: repository.RoleClient, assignee: 2, noClient: true,
			want: []notice{{2, "order_sent", "Новый заказ на модерацию", "заказ.xlsx", 1, 0}}},
		{name: "возвращён, закреплён", owner: repository.RoleClient, assignee: 2, returned: true,
			want: []notice{{2, "order_resent", "Заказ снова на модерации", detail, 1, 0}}},
		{name: "свободный", owner: repository.RoleClient, want: everyone},
		{name: "свободный, отправил администратор", owner: repository.RoleClient, sender: repository.RoleAdmin, want: everyone},
		{name: "свободный, модератор", owner: repository.RoleModerator, want: everyone},
		{name: "возвращён, свободный", owner: repository.RoleClient, returned: true, want: everyone},
		{name: "закрепление снято отправкой", owner: repository.RoleClient, assignee: 8, dropped: true, want: everyone},
		{name: "импортёр — свой", owner: repository.RoleImporter},
		{name: "заказ импортёра отправил администратор", owner: repository.RoleImporter, sender: repository.RoleAdmin},
	} {
		_, repo := markingServer(tc.owner)
		repo.users[1] = repository.User{ID: 1, Name: "Автор", Role: tc.owner}
		repo.users[2] = repository.User{ID: 2, Name: "Иван", Role: repository.RoleImporter}
		repo.users[3] = repository.User{ID: 3, Name: "Пётр", Role: repository.RoleImporter}
		repo.users[8] = repository.User{ID: 8, Name: "Бывший", Role: repository.RoleImporter, DisabledAt: new(time.Now())}
		id := addFile(t, repo, "заказ.xlsx", ruleAskRow(t), "")
		file := repo.files[id]
		if !tc.noClient {
			file.ClientID = new(orderClient)
		}
		if tc.assignee != 0 {
			file.AssigneeID = &tc.assignee
		}
		if tc.returned {
			file.ReturnedAt = new(time.Now())
		}
		notices := &noticeMemory{}
		owner := notices.on(withChecker(as(repo, 1, tc.owner), repo))
		submit := func(server *Server) *httptest.ResponseRecorder {
			return markingSend(server, http.MethodPost, markingPath(id)+"/submit", "")
		}
		if response := submit(owner); response.Code != http.StatusBadRequest {
			t.Fatalf("%s, без проверки: %d %s", tc.name, response.Code, response.Body.String())
		}
		if response := markingSend(owner, http.MethodPost, markingPath(id)+"/check", ""); response.Code != http.StatusOK {
			t.Fatalf("%s, проверка: %d %s", tc.name, response.Code, response.Body.String())
		}
		repo.beforeSent = func() { file.UpdatedAt = file.UpdatedAt.Add(time.Microsecond) }
		if response := submit(owner); response.Code != http.StatusConflict {
			t.Fatalf("%s, гонка: %d %s", tc.name, response.Code, response.Body.String())
		}
		notices.expect(t, tc.name+", не отправлен")
		repo.beforeSent = nil
		if tc.dropped {
			repo.beforeSent = func() { file.AssigneeID = nil } // как MarkMarkingSent репозитория
		}
		sender := owner
		if tc.sender != "" {
			sender = notices.on(as(repo, 5, tc.sender))
		}
		if response := submit(sender); !markingDone(response) || file.SentCount != 1 {
			t.Fatalf("%s: %d %s", tc.name, response.Code, response.Body.String())
		}
		notices.expect(t, tc.name, tc.want...)
	}
}

// Снять закрепление: администратор — прежнему импортёру (на неотправленный — без ссылки) и, если заказ отправлен, остальным
// действующим; импортёр сам — только остальным. Владельцу заказа — всегда, если закрепление было: кто его снял; импортёру,
// который заказ ещё не видел, — ничего. Не закреплён, отказ — никому.
func TestMarkingNoticesRelease(t *testing.T) {
	repo, o := assigneeSetup(t)
	repo.users[8] = repository.User{ID: 8, Name: "Бывший", Role: repository.RoleImporter, DisabledAt: new(time.Now())}
	for _, id := range []int64{o.taken, o.returned, o.mine} {
		repo.files[id].ClientID = new(orderClient)
	}
	repo.files[o.draft].AssigneeID = new(int64(2)) // клиент выбрал импортёра, но ещё не отправил
	repo.files[o.other].AssigneeID, repo.files[o.other].SentCount = new(int64(2)), 1
	const detail = "заказ.xlsx · Клиент заказа"
	free := func(user, id int64) notice {
		return notice{user, "order_free", "Свободный заказ на модерации", detail, id, 0}
	}
	unassigned := func(user int64, detail string, link int64) notice {
		return notice{user, "order_unassigned", "Администратор снял с вас заказ", detail, link, 0}
	}
	const refused, dropped = "Импортёр отказался от заказа", "Администратор снял импортёра с заказа"
	released := func(owner int64, title, detail string, id int64) notice {
		return notice{owner, "order_released", title, detail, id, 0}
	}
	notices := &noticeMemory{users: repo.users}
	ivan, petr, admin := notices.on(as(repo, 2, repository.RoleImporter)), notices.on(as(repo, 3, repository.RoleImporter)), notices.on(as(repo, 5, repository.RoleAdmin))
	for _, tc := range []struct {
		name   string
		server *Server
		id     int64
		code   int // 0 — снято
		want   []notice
	}{
		{"чужое", ivan, o.taken, http.StatusForbidden, nil},
		{"не отправлен, импортёр", ivan, o.draft, http.StatusNotFound, nil},
		{"нет заказа", admin, 99, http.StatusNotFound, nil},
		{"не закреплён", admin, o.free, 0, nil},
		{"импортёр сам", petr, o.taken, 0, []notice{free(2, o.taken), free(orderImporter, o.taken), released(1, refused, detail, o.taken)}},
		{"уже снят", admin, o.taken, 0, nil},
		{"администратор, отправлен", admin, o.mine, 0, []notice{unassigned(2, detail, o.mine), free(3, o.mine), free(orderImporter, o.mine),
			released(1, dropped, detail, o.mine)}},
		{"администратор, возвращён", admin, o.returned, 0, []notice{unassigned(2, detail, 0), released(1, dropped, detail, o.returned)}},
		{"администратор, импортёр ещё не видел", admin, o.draft, 0, []notice{released(1, dropped, "заказ.xlsx", o.draft)}},
		{"администратор, автор — импортёр", admin, o.other, 0, []notice{unassigned(2, "заказ.xlsx", o.other), released(3, dropped, "заказ.xlsx", o.other)}},
	} {
		response := markingSend(tc.server, http.MethodPost, markingPath(tc.id)+"/release", "")
		if tc.code == 0 && (!markingDone(response) || repo.files[tc.id].AssigneeID != nil) || tc.code != 0 && response.Code != tc.code {
			t.Errorf("%s: %d %s", tc.name, response.Code, response.Body.String())
		}
		notices.expect(t, tc.name, tc.want...)
	}
	// Импортёр сам отказался от возвращённого: заказ не на модерации — брать нечего, узнаёт только владелец.
	repo.files[o.returned].AssigneeID = new(int64(2))
	if response := markingSend(ivan, http.MethodPost, markingPath(o.returned)+"/release", ""); !markingDone(response) {
		t.Errorf("отказ от возвращённого: %d %s", response.Code, response.Body.String())
	}
	notices.expect(t, "отказ от возвращённого", released(1, refused, detail, o.returned))
}

// Законченный заказ (решение по каждой строке) при снятии закрепления — не «свободный»: только владельцу и прежнему импортёру,
// если снял администратор. Строка без решения или просьба автора без ответа — узнают и остальные импортёры.
func TestMarkingNoticesReleaseDecided(t *testing.T) {
	const detail = "заказ.xlsx · Клиент"
	for _, tc := range []struct {
		name  string
		order func(t *testing.T) (*markingRepository, int64)
		ask   ordStep // просьба владельца до снятия; пусто — нет
		free  bool
	}{
		{"законченный", markedOrder, ordStep{}, false},
		{"строка без решения", pendingOrder, ordStep{}, true},
		{"просит добавить строки", markedOrder, ordStep{path: "/rows-request", body: `{"count":2}`,
			want: []notice{{2, "rows_asked", "Просят добавить строки: 2", detail, 0, 0}}}, true},
		{"просит изменить строку", markedOrder, ordStep{path: "/rows/5/edit-request",
			want: []notice{{2, "edit_asked", "Просят изменить строку 1", detail + " · Сандалии", 0, 0}}}, true},
	} {
		for _, actor := range []int64{2, 5} { // импортёр сам; администратор
			name := fmt.Sprintf("%s, снял %d", tc.name, actor)
			repo, id := tc.order(t)
			notices := ordNotices(repo)
			ordOwners[0].set(repo, id)
			if tc.ask.path != "" {
				ask := tc.ask
				ask.name, ask.server, ask.method, ask.code = "просьба", notices.on(as(repo, 1, repository.RoleClient)), http.MethodPost, http.StatusOK
				ask.want = slices.Clone(ask.want)
				ask.want[0].file = id
				ordRun(t, name, notices, id, []ordStep{ask})
			}
			want := []notice{{1, "order_released", "Импортёр отказался от заказа", "заказ.xlsx", id, 0}}
			if actor == 5 {
				want = []notice{{1, "order_released", "Администратор снял импортёра с заказа", "заказ.xlsx", id, 0},
					{2, "order_unassigned", "Администратор снял с вас заказ", detail, id, 0}}
			}
			if tc.free {
				for _, user := range []int64{3, orderImporter} {
					want = append(want, notice{user, "order_free", "Свободный заказ на модерации", detail, id, 0})
				}
			}
			server := notices.on(as(repo, actor, repo.users[actor].Role))
			ordRun(t, name, notices, id, []ordStep{{"снял", server, http.MethodPost, "/release", "", 0, want}})
			if repo.files[id].AssigneeID != nil {
				t.Errorf("%s: закрепление осталось", name)
			}
		}
	}
}

// Накладная логистики, из которой переданы коды (importerBillId), — в списке только у уведомления, где она есть.
func TestMarkingNotificationImporterBillJSON(t *testing.T) {
	_, repo := markingServer(repository.RoleImporter)
	notices := &noticeMemory{items: []repository.MarkingNotification{
		{ID: 1, UserID: 2, Kind: "client_bill_rejected", BillID: new(int64(9))},
		{ID: 2, UserID: 2, Kind: "client_bill_accepted", BillID: new(int64(8)), ImporterBillID: 7},
	}}
	response := markingGet(notices.on(as(repo, 2, repository.RoleImporter)), noticesPath)
	var body struct {
		Items []map[string]any `json:"items"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &body) != nil || len(body.Items) != 2 {
		t.Fatalf("список: %d %s", response.Code, response.Body.String())
	}
	if got := body.Items[0]; got["billId"] != 8.0 || got["importerBillId"] != 7.0 {
		t.Errorf("с накладной логистики: %v", got)
	}
	if value, ok := body.Items[1]["importerBillId"]; ok || body.Items[1]["billId"] != 9.0 {
		t.Errorf("без накладной логистики: %v, есть %v", body.Items[1], value)
	}
}

// Закрепить: новому импортёру — «закрепил», прежнему — «снял» (на неотправленный — без ссылки), владельцу заказа — «закрепил
// за импортёром»; ещё не виден импортёрам — только владельцу; за тем же, отказ — никому.
func TestMarkingNoticesAssign(t *testing.T) {
	repo, o := assigneeSetup(t)
	repo.users[8] = repository.User{ID: 8, Name: "Бывший", Role: repository.RoleImporter, DisabledAt: new(time.Now())}
	repo.files[o.free].ClientID = new(orderClient)
	assigned := func(user, id int64, detail string) notice {
		return notice{user, "order_assigned", "Администратор закрепил за вами заказ", detail, id, 0}
	}
	unassigned := func(user, link int64) notice {
		return notice{user, "order_unassigned", "Администратор снял с вас заказ", "заказ.xlsx", link, 0}
	}
	owner := func(id int64, detail string) notice {
		return notice{1, "order_importer", "Администратор закрепил заказ за импортёром", detail, id, 0}
	}
	notices := &noticeMemory{users: repo.users}
	admin, ivan := notices.on(as(repo, 5, repository.RoleAdmin)), notices.on(as(repo, 2, repository.RoleImporter))
	for _, tc := range []struct {
		name     string
		server   *Server
		id, user int64
		code     int // 0 — закреплён
		want     []notice
	}{
		{"не администратор", ivan, o.taken, 2, http.StatusForbidden, nil},
		{"отключённый", admin, o.free, 8, http.StatusBadRequest, nil},
		{"не импортёр", admin, o.free, 4, http.StatusBadRequest, nil},
		{"заказ импортёра — за ним же", admin, o.other, 3, http.StatusBadRequest, nil},
		{"нет заказа", admin, 99, 2, http.StatusNotFound, nil},
		{"свободный", admin, o.free, 3, 0, []notice{assigned(3, o.free, "заказ.xlsx · Клиент заказа"), owner(o.free, "заказ.xlsx · Клиент заказа")}},
		{"за тем же", admin, o.free, 3, 0, nil},
		{"перезакрепил отправленный", admin, o.taken, 2, 0, []notice{assigned(2, o.taken, "заказ.xlsx"), unassigned(3, o.taken), owner(o.taken, "заказ.xlsx")}},
		{"перезакрепил возвращённый", admin, o.returned, 3, 0, []notice{assigned(3, o.returned, "заказ.xlsx"), unassigned(2, 0), owner(o.returned, "заказ.xlsx")}},
		{"не отправлен", admin, o.draft, 2, 0, []notice{owner(o.draft, "заказ.xlsx")}},
		{"не отправлен, перезакрепил", admin, o.draft, 3, 0, []notice{owner(o.draft, "заказ.xlsx")}},
	} {
		response := markingSend(tc.server, http.MethodPut, markingPath(tc.id)+"/assignee", fmt.Sprintf(`{"userId":%d}`, tc.user))
		if tc.code == 0 && (!markingDone(response) || !sameID(repo.files[tc.id].AssigneeID, &tc.user)) || tc.code != 0 && response.Code != tc.code {
			t.Errorf("%s: %d %s", tc.name, response.Code, response.Body.String())
		}
		notices.expect(t, tc.name, tc.want...)
	}
}

// Просьбы автора об изменении строки и о новых строках — закреплённому импортёру; отказ, повтор и отзыв просьбы — никому;
// вести заказ некому (импортёра нет, он отключён или сменил роль) — всем действующим администраторам, а не ему.
func TestMarkingNoticesAsk(t *testing.T) {
	repo, id := markedOrder(t)
	repo.files[id].ClientID = new(orderClient)
	repo.users[5] = repository.User{ID: 5, Name: "Админ", Role: repository.RoleAdmin}
	repo.users[6] = repository.User{ID: 6, Name: "Второй админ", Role: repository.RoleAdmin}
	o := newEditOrder(t, repo, id)
	notices := &noticeMemory{users: repo.users, admins: []int64{5, 6}}
	notices.on(o.client)
	notices.on(o.importer)
	const detail = "заказ.xlsx · Клиент заказа"
	const edit, rows = "/rows/5/edit-request", "/rows-request"

	o.send("строки нет", o.client, http.MethodPost, "/rows/77/edit-request", "", http.StatusBadRequest, "")
	o.send("не автор", o.importer, http.MethodPost, edit, "", http.StatusForbidden, "")
	o.send("число 0", o.client, http.MethodPost, rows, `{"count":0}`, http.StatusBadRequest, "")
	notices.expect(t, "отказы")
	o.send("просьба", o.client, http.MethodPost, edit, "", http.StatusOK, `"edit":"asked"`)
	notices.expect(t, "изменить строку", notice{2, "edit_asked", "Просят изменить строку 1", detail + " · Сандалии", id, 0})
	o.send("просьба о строках", o.client, http.MethodPost, rows, `{"count":12}`, http.StatusOK, `"rowsAsked":12`)
	notices.expect(t, "добавить строки", notice{2, "rows_asked", "Просят добавить строки: 12", detail, id, 0})
	o.send("повтор", o.client, http.MethodPost, edit, "", http.StatusConflict, "")
	o.send("повтор о строках", o.client, http.MethodPost, rows, `{"count":3}`, http.StatusConflict, "")
	o.send("отзыв", o.client, http.MethodDelete, edit, "", http.StatusOK, "")
	o.send("отзыв о строках", o.client, http.MethodDelete, rows, "", http.StatusOK, "")
	notices.expect(t, "повтор и отзыв")

	ivan := repo.users[2]
	disabled, demoted := ivan, ivan
	disabled.DisabledAt, demoted.Role = new(time.Now()), repository.RoleInvoicer
	for _, tc := range []struct {
		name     string
		assignee *int64
		importer repository.User // импортёр 2 сейчас
		want     []int64
	}{
		{"без импортёра", nil, ivan, []int64{5, 6}},
		{"импортёр отключён", new(int64(2)), disabled, []int64{5, 6}},
		{"импортёр сменил роль", new(int64(2)), demoted, []int64{5, 6}},
		{"импортёр снова действующий", new(int64(2)), ivan, []int64{2}},
	} {
		repo.files[id].AssigneeID, repo.users[2] = tc.assignee, tc.importer
		o.send(tc.name, o.client, http.MethodPost, edit, "", http.StatusOK, "")
		o.send(tc.name+", строки", o.client, http.MethodPost, rows, `{"count":1}`, http.StatusOK, "")
		var want []notice
		for _, user := range tc.want {
			want = append(want, notice{user, "edit_asked", "Просят изменить строку 1", detail + " · Сандалии", id, 0}, notice{user, "rows_asked", "Просят добавить строки: 1", detail, id, 0})
		}
		notices.expect(t, tc.name, want...)
		o.send(tc.name+", отзыв", o.client, http.MethodDelete, edit, "", http.StatusOK, "")
		o.send(tc.name+", отзыв строк", o.client, http.MethodDelete, rows, "", http.StatusOK, "")
	}
}

// Исправленные строки отправленного заказа снова на модерации — закреплённому импортёру, кто бы их ни отправил (автор или
// администратор); импортёра нет — администраторам, кроме отправившего, а импортёрам — что свободный заказ снова ждёт
// импортёра; отправить нельзя или нечего — никому.
func TestMarkingNoticesRowsResent(t *testing.T) {
	resent := func(users ...int64) (list []notice) {
		for _, user := range users {
			list = append(list, notice{user, "rows_resent", "Исправленные строки снова на модерации", "заказ.xlsx", 1, 0})
		}
		return list
	}
	free := func(list []notice) []notice {
		for _, user := range []int64{2, orderImporter} {
			list = append(list, notice{user, "order_free", "Свободный заказ на модерации", "заказ.xlsx", 1, 0})
		}
		return list
	}
	for _, tc := range []struct {
		name       string
		admin      bool
		unassigned bool
		want       []notice
	}{{"автор", false, false, resent(2)}, {"администратор", true, false, resent(2)}, {"без импортёра", false, true, free(resent(5, 6))},
		{"без импортёра, администратор", true, true, free(resent(6))}} {
		o := addedRowOrder(t)
		o.repo.users[5] = repository.User{ID: 5, Name: "Админ", Role: repository.RoleAdmin}
		o.repo.users[6] = repository.User{ID: 6, Name: "Второй админ", Role: repository.RoleAdmin}
		notices := &noticeMemory{users: o.repo.users, admins: []int64{5, 6}}
		notices.on(o.client)
		notices.on(o.importer)
		o.fillAdded()
		o.send("нет фото", o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, "")
		o.photo("фото", o.client, 3, pngPicture(t, 9), http.StatusOK, "")
		o.send("импортёр", o.importer, http.MethodPost, "/submit", "", http.StatusConflict, "")
		notices.expect(t, tc.name+", не отправлено")
		server := o.client
		if tc.admin {
			server = notices.on(as(o.repo, 5, repository.RoleAdmin))
		}
		if tc.unassigned {
			o.repo.files[o.id].AssigneeID = nil
		}
		o.send(tc.name, server, http.MethodPost, "/submit", "", http.StatusOK, "")
		notices.expect(t, tc.name, tc.want...)
		o.send("открытых нет", server, http.MethodPost, "/submit", "", http.StatusConflict, "")
		notices.expect(t, tc.name+", второй раз")
	}
}

// Накладная логиста — её импортёру и один раз (повтор по ключу — нет), а ведущему заказ, если это не он, — что коды ушли другому,
// без номера накладной; отзыв строк — импортёру каждой затронутой
// накладной, у опустевшей ссылки нет; отказы — никому.
func TestMarkingNoticesImporterBill(t *testing.T) {
	repo, id := cargoOrder(t)
	notices := &noticeMemory{}
	cargo := notices.on(as(repo, shipCargo, repository.RoleCargo))
	send := func(name, body string, code int) {
		t.Helper()
		if response := markingSend(cargo, http.MethodPost, "/api/marking/importer-shipments", body); response.Code != code {
			t.Fatalf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
	recall := func(name string, code int, rows ...int) {
		t.Helper()
		var list []string
		for _, row := range rows {
			list = append(list, fmt.Sprintf(`{"fileId":%d,"sourceRow":%d}`, id, row))
		}
		if response := markingSend(cargo, http.MethodPost, "/api/marking/importer-shipments/recall", `{"rows":[`+strings.Join(list, ",")+`]}`); response.Code != code {
			t.Fatalf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
	send("не импортёр", importerBody(shipClient, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`), http.StatusBadRequest)
	send("нет столько", importerBody(shipImporter, id, `[{"fileId":{file},"sourceRow":5,"count":9}]`), http.StatusConflict)
	notices.expect(t, "не отправлена")

	keyed := strings.Replace(importerBody(shipImporter, id, `[{"fileId":{file},"sourceRow":5,"count":2},{"fileId":{file},"sourceRow":6,"count":1}]`), "{", `{"requestKey":"k1",`, 1)
	send("первая", keyed, http.StatusCreated)
	notices.expect(t, "первая", notice{shipImporter, "importer_bill", "Логистика отправила накладную № 1", "Карго Восток · кодов: 3", 0, 1})
	send("повтор по ключу", keyed, http.StatusOK)
	notices.expect(t, "повтор по ключу")
	send("вторая", importerBody(shipImporter2, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`), http.StatusCreated)
	notices.expect(t, "вторая", notice{shipImporter2, "importer_bill", "Логистика отправила накладную № 2", "Карго Восток · кодов: 1", 0, 2},
		notice{shipImporter, "importer_bill_other", "Логистика отправила коды заказа другому импортёру", "заказ.xlsx · petr@test · кодов: 1", id, 0})

	recall("не отправляли", http.StatusConflict, 5, 7)
	notices.expect(t, "не отозвано")
	recall("строка из двух накладных", http.StatusNoContent, 5)
	notices.expect(t, "отзыв", notice{shipImporter, "importer_bill_recalled", "Логистика отозвала строки накладной № 1", "Карго Восток · кодов: 2", 0, 1},
		notice{shipImporter2, "importer_bill_recalled", "Логистика отозвала накладную № 2", "Карго Восток · кодов: 1", 0, 0})
	recall("последняя строка", http.StatusNoContent, 6)
	notices.expect(t, "последняя строка", notice{shipImporter, "importer_bill_recalled", "Логистика отозвала накладную № 1", "Карго Восток · кодов: 1", 0, 0})
}

// Решение клиента по накладной — её импортёру: принял, принял с недостачей, отклонил с причиной; отказы и повтор — никому;
// импортёр удалён — его накладных решение никому, и наследнику тоже. Ссылка на заказ — только если импортёр создал его сам: в заказе,
// который он лишь ведёт, накладной нет.
func TestMarkingNoticesClientBill(t *testing.T) {
	repo, id, box := supplierOrder(t)
	notices := &noticeMemory{}
	client, stranger := notices.on(as(repo, shipStranger, repository.RoleClient)), notices.on(as(repo, 12, repository.RoleClient))
	decide := func(name string, server *Server, bill int64, action, body string, code int, want ...notice) {
		t.Helper()
		if response := markingSend(server, http.MethodPost, clientShipmentPath(bill, action), body); response.Code != code {
			t.Fatalf("%s: %d %s", name, response.Code, response.Body.String())
		}
		notices.expect(t, name, want...)
	}
	bill := handOver(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
	title := func(format string, bill int64) string { return fmt.Sprintf(format, bill) }
	// Автору-поставщику — только итог: что приняли.
	delivered := func(user int64, bill int64) notice {
		return notice{user, "order_delivered", "Клиент принял коды", "заказ.xlsx · Другой клиент", id, 0}
	}
	decide("чужой принимает", stranger, bill, "accept", "", http.StatusNotFound)
	decide("чужой отклоняет", stranger, bill, "reject", `{"note":"нет"}`, http.StatusNotFound)
	decide("другое количество", client, bill, "accept", `{"count":7}`, http.StatusConflict)
	decide("отклоняет без причины", client, bill, "reject", `{"note":" "}`, http.StatusBadRequest)
	decide("принял", client, bill, "accept", "", http.StatusOK,
		notice{shipImporter, "client_bill_accepted", title("Клиент принял накладную № %d", bill), "Другой клиент", 0, bill}, delivered(1, bill)) // заказ создал поставщик
	decide("принял ещё раз", client, bill, "accept", "", http.StatusConflict)
	decide("отклонил принятую", client, bill, "reject", `{"note":"поздно"}`, http.StatusConflict)

	bill = handOver(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":4}]`)
	missing := `"missing":[{"fileId":` + strconv.FormatInt(id, 10) + `,"sourceRow":5,"boxes":[` + strconv.Quote(box(5, 2)) + `]}]`
	decide("недостача без причины", client, bill, "accept", `{`+missing+`}`, http.StatusBadRequest)
	decide("принял с недостачей", client, bill, "accept", `{"note":"нет коробки",`+missing+`}`, http.StatusOK,
		notice{shipImporter, "client_bill_accepted", title("Клиент принял накладную № %d с недостачей", bill), "Другой клиент · нет коробки", 0, bill}, delivered(1, bill))

	reject := func(name string, link int64) {
		t.Helper()
		bill = handOver(t, repo, id, `[{"fileId":{file},"sourceRow":6,"count":2}]`)
		decide(name, client, bill, "reject", `{"note":" брак "}`, http.StatusOK,
			notice{shipImporter, "client_bill_rejected", title("Клиент отклонил накладную № %d", bill), "Другой клиент · брак", link, bill})
	}
	reject("отклонил, заказ поставщика", 0)
	repo.files[id].CreatedBy = new(shipImporter)
	reject("отклонил, заказ импортёра", id)
	bill = handOver(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2}]`) // вернувшаяся недостача
	decide("принял, заказ импортёра", client, bill, "accept", "", http.StatusOK,
		notice{shipImporter, "client_bill_accepted", title("Клиент принял накладную № %d", bill), "Другой клиент", id, bill})

	for action, body := range map[string]string{"accept": "", "reject": `{"note":"брак"}`} {
		bill = handOver(t, repo, id, `[{"fileId":{file},"sourceRow":6,"count":2}]`)
		repo.clientShipments[bill-1].ImporterDeleted = true
		var want []notice
		if action == "accept" { // автору заказа — итог, как и при действующем импортёре
			want = append(want, delivered(shipImporter, bill))
		}
		decide("импортёр удалён, "+action, client, bill, action, body, http.StatusOK, want...)
	}
}

var _ marking.NotificationRepository = (*noticeMemory)(nil)
