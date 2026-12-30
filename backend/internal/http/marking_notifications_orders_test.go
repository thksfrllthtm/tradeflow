package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
)

// ordNotices — уведомления сценария repo, как в базе: только действующим сотрудникам роли события; администраторы — 5 и 6,
// импортёр 8 отключён; маркировки открыты — как у заказа в памяти.
func ordNotices(repo *markingRepository) *noticeMemory {
	repo.users[5] = repository.User{ID: 5, Name: "Админ", Role: repository.RoleAdmin}
	repo.users[6] = repository.User{ID: 6, Name: "Второй админ", Role: repository.RoleAdmin}
	repo.users[8] = repository.User{ID: 8, Name: "Бывший", Role: repository.RoleImporter, DisabledAt: new(time.Now())}
	return &noticeMemory{users: repo.users, admins: []int64{5, 6}, opened: func(id int64) bool {
		file, ok := repo.files[id]
		return ok && file.MarksOpenedAt != nil
	}}
}

// ordOwner — владелец заказа и его клиент (0 — нет); detail — вторая строка владельцу, staff — импортёру: клиент в ней всегда,
// а владельцу — только если это не он сам.
type ordOwner struct {
	name          string
	user          repository.User
	client        int64
	detail, staff string
}

var ordOwners = []ordOwner{
	{"клиент", repository.User{ID: 1, Name: "Клиент", Role: repository.RoleClient}, 1, "заказ.xlsx", "заказ.xlsx · Клиент"},
	{"поставщик", repository.User{ID: 1, Name: "Поставщик", Role: repository.RoleSupplier}, orderClient, "заказ.xlsx · Клиент заказа", "заказ.xlsx · Клиент заказа"},
	{"поставщик без клиента", repository.User{ID: 1, Name: "Поставщик", Role: repository.RoleSupplier}, 0, "заказ.xlsx", "заказ.xlsx"},
	{"модератор", repository.User{ID: 4, Name: "Модератор", Role: repository.RoleModerator}, orderClient, "заказ.xlsx · Клиент заказа", "заказ.xlsx · Клиент заказа"},
}

// set — заказ id теперь этого владельца и его клиента.
func (owner ordOwner) set(repo *markingRepository, id int64) {
	repo.users[owner.user.ID] = owner.user
	repo.files[id].CreatedBy, repo.files[id].ClientID = new(owner.user.ID), nil
	if owner.client != 0 {
		repo.files[id].ClientID = new(owner.client)
	}
}

// ordStep — запрос path заказа от server: code (0 — успех без тела) и ровно эти уведомления.
type ordStep struct {
	name               string
	server             *Server
	method, path, body string
	code               int
	want               []notice
}

func ordRun(t *testing.T, name string, notices *noticeMemory, id int64, steps []ordStep) {
	t.Helper()
	for _, step := range steps {
		response := markingSend(step.server, step.method, markingPath(id)+step.path, step.body)
		if step.code == 0 && !markingDone(response) || step.code != 0 && response.Code != step.code {
			t.Fatalf("%s, %s: %d %.500s, ждали %d", name, step.name, response.Code, response.Body.String(), step.code)
		}
		notices.expect(t, name+", "+step.name, step.want...)
	}
}

// Закрепление заказа и возврат — владельцу любого вида: кто и что сделал, вторая строка — файл и клиент, если это не он сам;
// взял импортёр — файл и он.
// Отказ в действии, закрепление за тем же и снятие незакреплённого — никому; администраторам — ничего.
func TestMarkingOrderNoticesOwner(t *testing.T) {
	for _, owner := range ordOwners {
		repo, o := assigneeSetup(t)
		id := o.free
		notices := ordNotices(repo)
		owner.set(repo, id)
		ivan, petr, admin := notices.on(as(repo, 2, repository.RoleImporter)), notices.on(as(repo, 3, repository.RoleImporter)), notices.on(as(repo, 5, repository.RoleAdmin))
		self := notices.on(as(repo, owner.user.ID, owner.user.Role))
		own := func(kind, title string) notice { return notice{owner.user.ID, kind, title, owner.detail, id, 0} }
		staff := func(user int64, kind, title string) notice { return notice{user, kind, title, owner.staff, id, 0} }
		free := func(user int64) notice {
			return staff(user, "order_free", "Свободный заказ на модерации")
		}
		const post, put = http.MethodPost, http.MethodPut
		ordRun(t, owner.name, notices, id, []ordStep{
			{"взять владельцу нельзя", self, post, "/take", "", http.StatusForbidden, nil},
			{"взять", ivan, post, "/take", "", 0, []notice{{owner.user.ID, "order_taken", "Импортёр взял заказ в работу", "заказ.xlsx · Иван", id, 0}}},
			{"взять взятый", petr, post, "/take", "", http.StatusConflict, nil},
			{"снять чужое", petr, post, "/release", "", http.StatusForbidden, nil},
			{"закрепить за тем же", admin, put, "/assignee", `{"userId":2}`, 0, nil},
			{"закрепить за отключённым", admin, put, "/assignee", `{"userId":8}`, http.StatusBadRequest, nil},
			{"закрепить не администратору", ivan, put, "/assignee", `{"userId":3}`, http.StatusForbidden, nil},
			{"закрепить за другим", admin, put, "/assignee", `{"userId":3}`, 0, []notice{own("order_importer", "Администратор закрепил заказ за импортёром"),
				staff(3, "order_assigned", "Администратор закрепил за вами заказ"), staff(2, "order_unassigned", "Администратор снял с вас заказ")}},
			{"импортёр отказался", petr, post, "/release", "", 0, []notice{own("order_released", "Импортёр отказался от заказа"), free(2), free(orderImporter)}},
			{"снять незакреплённый", admin, post, "/release", "", 0, nil},
			{"закрепить свободный", admin, put, "/assignee", `{"userId":2}`, 0, []notice{own("order_importer", "Администратор закрепил заказ за импортёром"),
				staff(2, "order_assigned", "Администратор закрепил за вами заказ")}},
			{"администратор снял", admin, post, "/release", "", 0, []notice{own("order_released", "Администратор снял импортёра с заказа"),
				staff(2, "order_unassigned", "Администратор снял с вас заказ"), free(3), free(orderImporter)}},
			{"вернуть незакреплённый", admin, post, "/return", "", 0, []notice{own("order_returned", "Заказ вернули на доработку")}},
			{"вернуть возвращённый", admin, post, "/return", "", http.StatusConflict, nil},
		})
	}
}

// Заказ вернули: владельцу и закреплённому импортёру, кроме того, кто вернул; отключённому — нет. Возврат не удался (чужой
// импортёр, заказ уже отозвали) — никому.
func TestMarkingOrderNoticesReturn(t *testing.T) {
	const title = "Заказ вернули на доработку"
	client, importer := notice{1, "order_returned", title, "заказ.xlsx", 1, 0}, notice{2, "order_returned", title, "заказ.xlsx · Клиент", 1, 0}
	for _, tc := range []struct {
		name            string
		owner, assignee int64
		actor           int64
		disabled        int64
		moved           int64 // стал логистом: заказов больше не ведёт
		race            bool
		asked           int  // владелец просил добавить столько строк, ответа не было
		coded, plain    bool // и изменить единственную строку заказа: с кодами, без кодов
		code            int
		want            []notice
	}{
		{name: "администратор", owner: 1, assignee: 2, actor: 5, want: []notice{client, importer}},
		// Возврат закрывает просьбы владельца без ответа: ему об этом — в том же уведомлении.
		{name: "с просьбой владельца", owner: 1, assignee: 2, actor: 2, asked: 3,
			want: []notice{{1, "order_returned", title, "заказ.xlsx · просьбы закрыты: строки добавьте и исправьте сами", 1, 0}}},
		// Строку с кодами он сам не изменит: просьба о ней остаётся до отправки.
		{name: "с просьбой о строке с кодами", owner: 1, assignee: 2, actor: 2, coded: true,
			want: []notice{{1, "order_returned", title, "заказ.xlsx · просьба о строке с кодами остаётся: ответ после отправки", 1, 0}}},
		{name: "с просьбой о строке без кодов", owner: 1, assignee: 2, actor: 2, plain: true,
			want: []notice{{1, "order_returned", title, "заказ.xlsx · просьбы закрыты: строки добавьте и исправьте сами", 1, 0}}},
		{name: "с обеими просьбами", owner: 1, assignee: 2, actor: 2, asked: 1, coded: true, want: []notice{{1, "order_returned", title,
			"заказ.xlsx · просьбы закрыты: строки добавьте и исправьте сами · просьба о строке с кодами остаётся: ответ после отправки", 1, 0}}},
		{name: "сам импортёр", owner: 1, assignee: 2, actor: 2, want: []notice{client}},
		{name: "импортёр отключён", owner: 1, assignee: 2, actor: 5, disabled: 2, want: []notice{client}},
		{name: "владелец отключён", owner: 1, assignee: 2, actor: 5, disabled: 1, want: []notice{importer}},
		// Роль автора в заказе не хранится: автору, который больше не ведёт заказы, события прежнего заказа не положены.
		{name: "владелец стал логистом", owner: 1, assignee: 2, actor: 5, moved: 1, want: []notice{importer}},
		{name: "импортёр стал логистом", owner: 1, assignee: 2, actor: 5, moved: 2, want: []notice{client}},
		{name: "владелец — импортёр", owner: 2, actor: 5, want: []notice{importer}},
		{name: "владелец — импортёр, вернул сам", owner: 2, actor: 2},
		{name: "владелец — администратор, вернул сам", owner: 5, assignee: 2, actor: 5, want: []notice{importer}},
		{name: "чужой импортёр", owner: 1, assignee: 2, actor: 3, code: http.StatusForbidden},
		{name: "заказ отозвали", owner: 1, assignee: 2, actor: 5, race: true, code: http.StatusConflict},
	} {
		repo, _ := assigneeSetup(t)
		repo.files = map[int64]*repository.MarkingFile{}
		repo.nextID = 0
		id := addFile(t, repo, "заказ.xlsx", ruleAskRow(t), "")
		file := repo.files[id]
		file.CreatedBy, file.ClientID, file.SentCount, file.RowsAsked = &tc.owner, new(int64(1)), 1, tc.asked
		kept := 0
		if tc.coded || tc.plain {
			var rows []marking.Row
			if err := json.Unmarshal(file.TableRows, &rows); err != nil {
				t.Fatal(err)
			}
			rows[0].Edit, file.EditAskedCount = marking.EditAsked, 1
			if tc.coded {
				rows[0].Marks, kept = 2, 1
			}
			file.TableRows, _ = json.Marshal(rows)
		}
		if tc.assignee != 0 {
			file.AssigneeID = &tc.assignee
		}
		notices := ordNotices(repo)
		if user, ok := repo.users[tc.disabled]; ok {
			user.DisabledAt = new(time.Now())
			repo.users[tc.disabled] = user
		}
		if user, ok := repo.users[tc.moved]; ok {
			user.Role = repository.RoleCargo
			repo.users[tc.moved] = user
		}
		if tc.race {
			repo.beforeReturned = func() { file.SentCount = 0 }
		}
		ordRun(t, tc.name, notices, id, []ordStep{{"возврат", notices.on(as(repo, tc.actor, repo.users[tc.actor].Role)), http.MethodPost, "/return", "", tc.code, tc.want}})
		if tc.code == 0 && (file.RowsAsked != 0 || file.EditAskedCount != kept) {
			t.Errorf("%s: просят строк %d, правок %d", tc.name, file.RowsAsked, file.EditAskedCount)
		}
	}
}

// Отклонённые строки — владельцу: число впервые отклонённых этим действием и причина (без клиента заказа). Другая причина у уже
// отклонённых, другой статус, отказ и гонка — никому; владельцу, который отклонил сам, — тоже.
func TestMarkingOrderNoticesRejected(t *testing.T) {
	for _, owner := range ordOwners[:2] {
		repo, id := pendingOrder(t)
		notices := ordNotices(repo)
		owner.set(repo, id)
		ivan, petr := notices.on(as(repo, 2, repository.RoleImporter)), notices.on(as(repo, 3, repository.RoleImporter))
		self := notices.on(as(repo, 1, owner.user.Role))
		rejected := func(count int, note string) []notice {
			return []notice{{1, "rows_rejected", fmt.Sprintf("Отклонены строки: %d", count), "заказ.xlsx · " + note, id, 0}}
		}
		stages := func(name string, server *Server, body string, code int, want []notice) ordStep {
			return ordStep{name, server, http.MethodPut, "/stages", body, code, want}
		}
		ordRun(t, owner.name, notices, id, []ordStep{
			stages("без причины", ivan, `{"rows":[5],"stage":"rejected","note":" "}`, http.StatusBadRequest, nil),
			stages("нет строки", ivan, `{"rows":[5,77],"stage":"rejected","note":"брак"}`, http.StatusBadRequest, nil),
			stages("другой импортёр", petr, `{"rows":[5],"stage":"rejected","note":"брак"}`, http.StatusForbidden, nil),
			stages("владелец", self, `{"rows":[5],"stage":"rejected","note":"брак"}`, http.StatusConflict, nil),
			stages("на обработке", ivan, `{"rows":[7],"stage":"processing"}`, http.StatusOK, nil),
			stages("одна, номер дважды", ivan, `{"rows":[6,6],"stage":"rejected","note":" нет пар "}`, http.StatusOK, rejected(1, "нет пар")),
			stages("другая причина", ivan, `{"rows":[6],"stage":"rejected","note":"брак"}`, http.StatusOK, nil),
			stages("все, одна уже отклонена", ivan, `{"rows":[5,6,7],"stage":"rejected","note":"брак"}`, http.StatusOK, rejected(2, "брак")),
			stages("снято", ivan, `{"rows":[5],"stage":""}`, http.StatusOK, nil),
		})
		repo.beforeStages = func() { repo.files[id].UpdatedAt = time.Now().Add(time.Hour) }
		ordRun(t, owner.name, notices, id, []ordStep{stages("гонка", ivan, `{"rows":[5],"stage":"rejected","note":"брак"}`, http.StatusConflict, nil)})
	}

	repo, o := assigneeSetup(t)
	notices := ordNotices(repo)
	const body = `{"rows":[2],"stage":"rejected","note":"брак"}`
	for _, tc := range []struct {
		name string
		user int64
		want []notice
	}{{"импортёр в своём заказе", 2, nil}, {"администратор в заказе импортёра", 5, []notice{{2, "rows_rejected", "Отклонены строки: 1", "заказ.xlsx · брак", o.own, 0}}}} {
		server := notices.on(as(repo, tc.user, repo.users[tc.user].Role))
		ordRun(t, tc.name, notices, o.own, []ordStep{{"отклонил", server, http.MethodPut, "/stages", body, http.StatusOK, tc.want},
			{"снял", server, http.MethodPut, "/stages", `{"rows":[2],"stage":""}`, http.StatusOK, nil}})
	}
}

// Ответ на просьбу изменить строку или добавить строки — её автору, кто бы ни ответил: разрешили — файл (и клиент, если это не
// он), отказали — файл и причина. Отказ в действии, повторный ответ и закрытие правки — никому; отключённому автору — тоже.
func TestMarkingOrderNoticesDecided(t *testing.T) {
	const edit, decision, ask, rows = "/rows/5/edit-request", "/rows/5/edit-decision", "/rows-request", "/rows-decision"
	const post, yes, no = http.MethodPost, `{"allow":true}`, `{"allow":false,"note":" уже поздно "}`
	for _, owner := range ordOwners[:2] {
		for _, actor := range []int64{2, 5} { // импортёр, который ведёт заказ; администратор
			name := fmt.Sprintf("%s, отвечает %d", owner.name, actor)
			repo, id := markedOrder(t)
			notices := ordNotices(repo)
			owner.set(repo, id)
			author, petr, answer := notices.on(as(repo, 1, owner.user.Role)), notices.on(as(repo, 3, repository.RoleImporter)), notices.on(as(repo, actor, repo.users[actor].Role))
			own := func(kind, title, detail string) []notice { return []notice{{1, kind, title, detail, id, 0}} }
			asked := []notice{{2, "edit_asked", "Просят изменить строку 1", owner.staff + " · Сандалии", id, 0}}
			rowsAsked := []notice{{2, "rows_asked", "Просят добавить строки: 2", owner.staff, id, 0}}
			ordRun(t, name, notices, id, []ordStep{
				{"ответ без просьбы", answer, post, decision, yes, http.StatusConflict, nil},
				{"просьба", author, post, edit, "", http.StatusOK, asked},
				{"отказ без причины", answer, post, decision, `{"allow":false}`, http.StatusBadRequest, nil},
				{"другой импортёр", petr, post, decision, no, http.StatusForbidden, nil},
				{"отказ", answer, post, decision, no, http.StatusOK, own("edit_decided", "В изменении строки отказано", "заказ.xlsx · уже поздно")},
				{"второй отказ", answer, post, decision, no, http.StatusConflict, nil},
				{"снова просьба", author, post, edit, "", http.StatusOK, asked},
				{"разрешение", answer, post, decision, yes, http.StatusOK, own("edit_decided", "Вам разрешили изменить строку", owner.detail)},
				{"закрытие правки", answer, http.MethodDelete, decision, "", http.StatusOK, nil},

				{"ответ без просьбы о строках", answer, post, rows, yes, http.StatusConflict, nil},
				{"просьба о строках", author, post, ask, `{"count":2}`, http.StatusOK, rowsAsked},
				{"отказ о строках без причины", answer, post, rows, `{"allow":false}`, http.StatusBadRequest, nil},
				{"другой импортёр о строках", petr, post, rows, yes, http.StatusForbidden, nil},
				{"отказ о строках", answer, post, rows, no, http.StatusOK, own("rows_decided", "В добавлении строк отказано", "заказ.xlsx · уже поздно")},
				{"снова просьба о строках", author, post, ask, `{"count":2}`, http.StatusOK, rowsAsked},
				{"разрешение о строках", answer, post, rows, yes, http.StatusOK, own("rows_decided", "Вам разрешили добавить строки", owner.detail)},
				{"ещё просьба о строках", author, post, ask, `{"count":2}`, http.StatusOK, rowsAsked},
			})
			disabled := repo.users[1]
			disabled.DisabledAt = new(time.Now())
			repo.users[1] = disabled
			ordRun(t, name, notices, id, []ordStep{{"автор отключён", answer, post, rows, no, http.StatusOK, nil}})
		}
	}
}

// ordReady — «маркировки готовы» заказа id сотрудникам users: вторая строка — только имя файла. Автору-сотруднику (не импортёру)
// вместе с клиентом заказа — что наносить может клиент: сам он не может.
func ordReady(id int64, users ...int64) (list []notice) {
	for _, user := range users {
		title := "Маркировки готовы — можно наносить"
		if user == 4 && slices.Contains(users, orderClient) {
			title = "Маркировки готовы — клиент может наносить"
		}
		list = append(list, notice{user, "marks_ready", title, "заказ.xlsx", id, 0})
	}
	return list
}

// ordRevoked — «отозваны маркировки по строкам: rows» заказа id тем же, кому «готовы»; closed — кодов в заказе не осталось: клиенту
// заказа сотрудника он больше не открыт, и ссылки у него нет.
func ordRevoked(id int64, rows int, closed bool, users ...int64) (list []notice) {
	for _, user := range users {
		link := id
		if closed && user == orderClient {
			link = 0
		}
		list = append(list, notice{user, "marks_revoked", fmt.Sprintf("Отозваны маркировки по строкам: %d", rows), "заказ.xlsx · прежние коды недействительны", link, 0})
	}
	return list
}

// Коды получила последняя строка — маркировки открылись: узнают владелец заказа и клиент заказа сотрудника (клиент заказа
// поставщика — нет), кроме того, кто выдал коды, и отключённых. Повторная выдача — никому; коды сняли — отозваны, тем же; выдали
// снова — ещё раз. Гонка и заказ сотрудника без клиента (маркировки не открываются) — никому.
func TestMarkingOrderNoticesMarksReady(t *testing.T) {
	for _, tc := range []struct {
		name          string
		owner, client int64
		role          string // роль владельца
		actor         int64
		disabled      int64
		want          []int64
	}{
		{name: "клиент — владелец", owner: 1, client: 1, role: repository.RoleClient, actor: 2, want: []int64{1}},
		{name: "поставщик с клиентом", owner: 1, client: orderClient, role: repository.RoleSupplier, actor: 2, want: []int64{1}},
		{name: "поставщик, выдал администратор", owner: 1, role: repository.RoleSupplier, actor: 5, want: []int64{1}},
		{name: "владелец отключён", owner: 1, client: 1, role: repository.RoleClient, actor: 2, disabled: 1},
		{name: "модератор с клиентом", owner: 4, client: orderClient, role: repository.RoleModerator, actor: 5, want: []int64{4, orderClient}},
		{name: "модератор, клиент отключён", owner: 4, client: orderClient, role: repository.RoleModerator, actor: 5, disabled: orderClient, want: []int64{4}},
		{name: "импортёр с клиентом, выдал сам", owner: 2, client: orderClient, role: repository.RoleImporter, actor: 2, want: []int64{orderClient}},
		{name: "импортёр с клиентом, выдал администратор", owner: 2, client: orderClient, role: repository.RoleImporter, actor: 5, want: []int64{2, orderClient}},
		{name: "администратор с клиентом, выдал сам", owner: 5, client: orderClient, role: repository.RoleAdmin, actor: 5, want: []int64{orderClient}},
		{name: "модератор без клиента", owner: 4, role: repository.RoleModerator, actor: 5},
	} {
		repo, o := assigneeSetup(t)
		id := o.free
		notices := ordNotices(repo)
		ordOwner{user: repository.User{ID: tc.owner, Name: "Владелец", Role: tc.role}, client: tc.client}.set(repo, id)
		if tc.role == repository.RoleClient || tc.role == repository.RoleSupplier {
			repo.files[id].AssigneeID = new(int64(2))
		} else {
			repo.files[id].SentCount = 0 // заказ сотрудника открывается и без модерации
		}
		readyForCodes(t, repo, id)
		if user, ok := repo.users[tc.disabled]; ok {
			user.DisabledAt = new(time.Now())
			repo.users[tc.disabled] = user
		}
		server := notices.on(as(repo, tc.actor, repo.users[tc.actor].Role))
		stage := func(name, stage string, code int, want []notice) ordStep {
			return ordStep{name, server, http.MethodPut, "/stages", `{"rows":[2],"stage":"` + stage + `"}`, code, want}
		}
		repo.beforeStages = func() { repo.files[id].UpdatedAt = repo.files[id].UpdatedAt.Add(time.Microsecond) }
		ordRun(t, tc.name, notices, id, []ordStep{stage("гонка", "received", http.StatusConflict, nil)})
		repo.beforeStages = nil
		ordRun(t, tc.name, notices, id, []ordStep{
			stage("на обработке", "processing", http.StatusOK, nil),
			stage("получена", "received", http.StatusOK, ordReady(id, tc.want...)),
			stage("получена ещё раз", "received", http.StatusOK, nil),
			stage("снята — закрылись", "", http.StatusOK, ordRevoked(id, 1, true, tc.want...)),
			stage("получена снова", "received", http.StatusOK, ordReady(id, tc.want...)),
		})
	}
}

// Маркировки открывает не только выдача кодов: отказ последней строке, удаление последней строки без решения, повторная отправка
// возвращённого заказа и клиент, указанный заказу сотрудника. Уже открытые — правка таблицы и новая строка — никому,
// а отказ строке с кодами — ещё и отзыв кодов.
func TestMarkingOrderNoticesMarksReadyOther(t *testing.T) {
	// remove — тело PUT, которое удаляет из таблицы строку 7.
	remove := func(server *Server, id int64) string {
		return strings.TrimSuffix(tableBody(t, server, id, nil), "}") + `,"changed":[],"removed":[7]}`
	}
	const post, put = http.MethodPost, http.MethodPut

	repo, id := pendingOrder(t) // заказ клиента 1, строка 7 без решения
	notices := ordNotices(repo)
	ivan := notices.on(as(repo, 2, repository.RoleImporter))
	ordRun(t, "отказ последней", notices, id, []ordStep{
		{"отказ", ivan, put, "/stages", `{"rows":[7],"stage":"rejected","note":"нет пар"}`, http.StatusOK,
			append(ordReady(id, 1), notice{1, "rows_rejected", "Отклонены строки: 1", "заказ.xlsx · нет пар", id, 0})},
		{"та же таблица", ivan, put, "", tableBody(t, ivan, id, nil), http.StatusOK, nil},
		{"отказ другой", ivan, put, "/stages", `{"rows":[6],"stage":"rejected","note":"брак"}`, http.StatusOK,
			append(ordRevoked(id, 1, false, 1), notice{1, "rows_rejected", "Отклонены строки: 1", "заказ.xlsx · брак", id, 0})},
		{"новая строка", ivan, post, "/rows", "", http.StatusOK, nil},
	})

	repo, id = pendingOrder(t)
	notices = ordNotices(repo)
	admin := notices.on(as(repo, 5, repository.RoleAdmin))
	ordRun(t, "удаление последней", notices, id, []ordStep{
		{"новая строка", admin, post, "/rows", "", http.StatusOK, nil},
		{"строка 7", admin, put, "", remove(admin, id), http.StatusOK, nil}, // осталась новая строка 8
	})
	repo, id = pendingOrder(t)
	notices = ordNotices(repo)
	admin = notices.on(as(repo, 5, repository.RoleAdmin))
	ordRun(t, "удаление последней", notices, id, []ordStep{{"строка 7", admin, put, "", remove(admin, id), http.StatusOK, ordReady(id, 1)}})

	// Возвращённый заказ с кодами: отправил сам владелец — ему ничего, администратор — владельцу.
	for _, sender := range []int64{1, 5} {
		repo, id := sentOrder(t)
		repo.users[2] = repository.User{ID: 2, Name: "Иван", Role: repository.RoleImporter}
		repo.files[id].AssigneeID = new(int64(2))
		notices := ordNotices(repo)
		readyForCodes(t, repo, id)
		admin := notices.on(as(repo, 5, repository.RoleAdmin))
		returned := func(user int64) notice {
			return notice{user, "order_returned", "Заказ вернули на доработку", "заказ.xlsx", id, 0}
		}
		sent := []notice{{2, "order_resent", "Заказ снова на модерации", "заказ.xlsx", id, 0}}
		if sender == 5 {
			sent = append(sent, ordReady(id, 1)...)
		}
		ordRun(t, fmt.Sprintf("отправил %d", sender), notices, id, []ordStep{
			{"коды", admin, put, "/stages", `{"rows":[2],"stage":"received"}`, http.StatusOK, ordReady(id, 1)},
			{"возврат", admin, post, "/return", "", 0, []notice{returned(1), returned(2)}},
			{"снова на модерации", notices.on(as(repo, sender, repo.users[sender].Role)), post, "/submit", "", 0, sent},
		})
	}

	// Клиент заказа сотрудника: указали — маркировки открылись владельцу и ему, кроме того, кто указал.
	for _, tc := range []struct {
		name  string
		actor int64
		want  []int64
	}{{"указал владелец", 2, []int64{orderClient}}, {"указал администратор", 5, []int64{2, orderClient}}} {
		repo, o := assigneeSetup(t)
		notices := ordNotices(repo)
		readyForCodes(t, repo, o.own)
		server := notices.on(as(repo, tc.actor, repo.users[tc.actor].Role))
		client := func(name string, user int64, code int, want []notice) ordStep {
			return ordStep{name, server, put, "/client", fmt.Sprintf(`{"clientId":%d}`, user), code, want}
		}
		ordRun(t, tc.name, notices, o.own, []ordStep{
			client("кодов ещё нет", 1, 0, nil),
			client("не клиент", 3, http.StatusBadRequest, nil),
		})
		repo.files[o.own].ClientID = nil
		ordRun(t, tc.name, notices, o.own, []ordStep{
			{"коды без клиента", server, put, "/stages", `{"rows":[2],"stage":"received"}`, http.StatusOK, nil},
			client("клиент", orderClient, 0, ordReady(o.own, tc.want...)),
			client("уже открыты", 1, http.StatusConflict, nil),
		})
	}
}

// ordMore — «готовы маркировки по строкам: rows» заказа id сотрудникам users.
func ordMore(id int64, rows int, users ...int64) (list []notice) {
	for _, user := range users {
		list = append(list, notice{user, "marks_ready", fmt.Sprintf("Готовы маркировки по строкам: %d", rows), "заказ.xlsx", id, 0})
	}
	return list
}

// Импортёр разрешил изменить строку открытого заказа, владелец исправил и отправил её, импортёр снова выдал коды — владелец
// узнаёт, сколько строк готово. Повторная выдача той же строке — никому.
func TestMarkingOrderNoticesMoreMarksAfterEdit(t *testing.T) {
	const post, put = http.MethodPost, http.MethodPut
	for _, owner := range ordOwners[:2] {
		repo, id := markedOrder(t)
		notices := ordNotices(repo)
		owner.set(repo, id)
		o := newEditOrder(t, repo, id)
		notices.on(o.client)
		notices.on(o.importer)
		staff := func(kind, title, detail string) []notice { return []notice{{2, kind, title, detail, id, 0}} }
		ordRun(t, owner.name, notices, id, []ordStep{
			{"просьба", o.client, post, "/rows/5/edit-request", "", http.StatusOK, staff("edit_asked", "Просят изменить строку 1", owner.staff+" · Сандалии")},
			{"разрешение", o.importer, post, "/rows/5/edit-decision", `{"allow":true}`, http.StatusOK,
				[]notice{{1, "edit_decided", "Вам разрешили изменить строку", owner.detail, id, 0}}},
		})
		if len(rowCodeList(repo, id, 5)) != 0 || repo.files[id].MarksOpenedAt == nil {
			t.Fatalf("%s: после разрешения коды строки остались или маркировки закрылись", owner.name)
		}
		edited := tableBody(t, o.client, id, func(rows map[int]*marking.Row) { setValue(rows[5], "article", "NEW") })
		ordRun(t, owner.name, notices, id, []ordStep{
			{"правка", o.client, put, "", edited, http.StatusOK, nil},
			{"проверка", o.client, post, "/check", "", http.StatusOK, nil},
			{"отправка", o.client, post, "/submit", "", http.StatusOK, staff("rows_resent", "Исправленные строки снова на модерации", owner.staff)},
			{"коды снова", o.importer, put, "/stages", `{"rows":[5],"stage":"received"}`, http.StatusOK, ordMore(id, 1, 1)},
			{"ещё раз", o.importer, put, "/stages", `{"rows":[5],"stage":"received"}`, http.StatusOK, nil},
		})
	}
}

// Коды строкам при открытых маркировках: число — только строки, получившие коды сейчас; узнают владелец и клиент заказа
// сотрудника, кроме выдавшего. Гонка — никому; сняли коды — отозваны, тем же; сняли все (закрылись) и выдали снова — одно
// «маркировки готовы».
func TestMarkingOrderNoticesMoreMarks(t *testing.T) {
	for _, tc := range []struct {
		name          string
		owner, client int64
		role          string
		actor         int64
		want          []int64
	}{
		{"клиент", 1, 1, repository.RoleClient, 2, []int64{1}},
		{"поставщик с клиентом", 1, orderClient, repository.RoleSupplier, 5, []int64{1}},
		{"модератор с клиентом", 4, orderClient, repository.RoleModerator, 2, []int64{4, orderClient}},
		{"импортёр с клиентом, выдал сам", 2, orderClient, repository.RoleImporter, 2, []int64{orderClient}},
		{"импортёр с клиентом, выдал администратор", 2, orderClient, repository.RoleImporter, 5, []int64{2, orderClient}},
	} {
		repo, id := markedOrder(t) // 5 и 6 с кодами, 7 отклонена
		var rows []marking.Row
		if err := json.Unmarshal(repo.files[id].TableRows, &rows); err != nil {
			t.Fatal(err)
		}
		rows[2].Cells["totalPairs"] = marking.Cell{Value: "1", Status: marking.StatusOK} // чтобы коды можно было выдать и строке 7
		repo.files[id].TableRows, _ = json.Marshal(rows)
		notices := ordNotices(repo)
		ordOwner{user: repository.User{ID: tc.owner, Name: "Владелец", Role: tc.role}, client: tc.client}.set(repo, id)
		if tc.role == repository.RoleImporter {
			repo.files[id].AssigneeID = nil
		}
		server := notices.on(as(repo, tc.actor, repo.users[tc.actor].Role))
		stage := func(name, rows, stage string, code int, want []notice) ordStep {
			return ordStep{name, server, http.MethodPut, "/stages", `{"rows":` + rows + `,"stage":"` + stage + `"}`, code, want}
		}
		ordRun(t, tc.name, notices, id, []ordStep{stage("снята одна", "[5]", "", http.StatusOK, ordRevoked(id, 1, false, tc.want...))})
		repo.beforeStages = func() { repo.files[id].UpdatedAt = repo.files[id].UpdatedAt.Add(time.Microsecond) }
		ordRun(t, tc.name, notices, id, []ordStep{stage("гонка", "[5]", "received", http.StatusConflict, nil)})
		repo.beforeStages = nil
		ordRun(t, tc.name, notices, id, []ordStep{
			stage("две новые и одна с кодами", "[5,6,7]", "received", http.StatusOK, ordMore(id, 2, tc.want...)),
			stage("новых нет", "[5,6,7]", "received", http.StatusOK, nil),
			stage("сняты все — закрылись", "[5,6,7]", "", http.StatusOK, ordRevoked(id, 3, true, tc.want...)),
			stage("часть, ещё закрыты", "[5,6]", "received", http.StatusOK, nil),
			stage("последняя — открылись", "[7]", "received", http.StatusOK, ordReady(id, tc.want...)),
		})
	}
}

// Сотрудника убрали: заказы, с которых снялось закрепление, — владельцам, в том числе самому администратору; действующим
// импортёрам — один заказ со ссылкой, несколько — одним уведомлением; возвращённый брать нечего — только владельцу. Заказ
// остался закреплён (импортёра отключили) или его уже нет — никому.
func TestMarkingOrderNoticesStaffLeft(t *testing.T) {
	repo, o := assigneeSetup(t)
	repo.files[o.taken].AssigneeID = new(int64(2)) // всё — за Иваном
	repo.files[o.mine].ClientID = new(orderClient)
	notices := ordNotices(repo)
	owner := func(user, id int64, detail string) notice {
		return notice{user, "order_released", "Импортёр заказа удалён — заказ ждёт другого импортёра", detail, id, 0}
	}
	const file, withClient = "заказ.xlsx", "заказ.xlsx · Клиент заказа"
	importers := []int64{3, orderImporter}
	free := func(title, detail string, id int64) []notice {
		return bilEach(importers, func(user int64) notice { return notice{user, "order_free", title, detail, id, 0} })
	}
	one := func(id int64, detail string) []notice {
		return free("Свободный заказ на модерации", detail, id)
	}
	left := func(name string, freed, held []int64, want ...notice) {
		t.Helper()
		notices.work = slices.Concat(freed, held)
		server := notices.on(as(repo, 5, repository.RoleAdmin))
		ctx := marking.WithActor(context.Background(), 5)
		work := server.marking.StaffWork(ctx, 2) // до правки
		for _, id := range freed {
			repo.files[id].AssigneeID = nil
		}
		server.marking.NotifyStaffLeft(ctx, work)
		notices.expect(t, name, want...)
		for _, id := range freed {
			repo.files[id].AssigneeID = new(int64(2))
		}
	}
	left("ничего не ждало", nil, nil)
	left("остались закреплены", nil, []int64{o.taken, o.mine, 99})

	delete(repo.users, 2) // удалили
	left("один", []int64{o.mine}, nil, append(one(o.mine, withClient), owner(1, o.mine, withClient))...)
	left("один свободен, другой закреплён", []int64{o.taken}, []int64{o.mine}, append(one(o.taken, file), owner(1, o.taken, file))...)
	left("возвращён", []int64{o.returned}, nil, owner(1, o.returned, file))
	left("свободен и возвращён", []int64{o.mine, o.returned}, nil,
		append(one(o.mine, withClient), owner(1, o.mine, withClient), owner(1, o.returned, file))...)
	left("несколько", []int64{o.taken, o.mine}, nil,
		append(free("Свободные заказы на модерации: 2", "", 0), owner(1, o.taken, file), owner(1, o.mine, withClient))...)
	repo.files[o.taken].CreatedBy = new(int64(5))
	left("владелец — сам администратор", []int64{o.taken}, nil, append(one(o.taken, file), owner(5, o.taken, file))...)
}
