package httpapi

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// setDisabled — отключить сотрудника id или включить обратно.
func setDisabled(repo *markingRepository, id int64, disabled bool) {
	user := repo.users[id]
	user.DisabledAt = nil
	if disabled {
		user.DisabledAt = new(time.Now())
	}
	repo.users[id] = user
}

// transferTo — PUT импортёра заказа id от server.
func transferTo(server *Server, id, user int64) *httptest.ResponseRecorder {
	return markingSend(server, http.MethodPut, markingPath(id)+"/assignee", fmt.Sprintf(`{"userId":%d}`, user))
}

// Собственный заказ отключённого импортёра 2 администратор передаёт импортёру 3: тот становится автором, остальное в
// заказе прежнее, уведомление — только ему. Отказ — не администратору (403), пока автор действующий, неподходящему
// получателю и пока заказ закреплён (400, userId): заказ прежний, уведомлений нет. Второй раз не передать: автор уже
// действующий.
func TestMarkingTransfer(t *testing.T) {
	const own = "Свой заказ импортер ведёт сам"
	for _, tc := range []struct {
		name     string
		sent     int
		assignee *int64
	}{{"не отправлен", 0, nil}, {"на модерации", 1, nil}, {"с закреплением", 1, new(orderImporter)}} {
		repo, o := assigneeSetup(t)
		notices := ordNotices(repo)
		file := repo.files[o.own]
		file.ClientID, file.SentCount, file.AssigneeID = new(orderClient), tc.sent, tc.assignee
		admin := notices.on(as(repo, 5, repository.RoleAdmin))
		refused := func(name string, server *Server, user int64, code int, message string) {
			t.Helper()
			before := *file
			response := transferTo(server, o.own, user)
			if response.Code != code || !strings.Contains(response.Body.String(), message) || code == http.StatusBadRequest && errorField(response) != "userId" {
				t.Errorf("%s, %s: %d %s, ждали %d %s", tc.name, name, response.Code, response.Body.String(), code, message)
			}
			if !reflectEqualFile(before, *file) {
				t.Errorf("%s, %s: заказ изменён", tc.name, name)
			}
			notices.expect(t, tc.name+", "+name)
		}

		refused("автор действующий", admin, 3, http.StatusBadRequest, own)
		setDisabled(repo, 2, true)
		for user, role := range map[int64]string{1: repository.RoleClient, 2: repository.RoleImporter, 3: repository.RoleImporter, 4: repository.RoleModerator,
			11: repository.RoleSupplier, 12: repository.RoleCargo} {
			refused("не администратор: "+role, notices.on(as(repo, user, role)), 3, http.StatusForbidden, "")
		}
		refused("получатель — модератор", admin, 4, http.StatusBadRequest, "Закрепить заказ можно только за импортером")
		refused("получатель — клиент", admin, 1, http.StatusBadRequest, "Закрепить заказ можно только за импортером")
		refused("получатель отключён", admin, 8, http.StatusBadRequest, "Сотрудник отключён")
		refused("получатель — сам отключённый автор", admin, 2, http.StatusBadRequest, "Сотрудник отключён")
		refused("получателя нет", admin, 99, http.StatusBadRequest, "Сотрудник не найден")
		if tc.assignee != nil {
			// Заказ ведёт закреплённый импортёр: молча его не лишают — сначала закрепление снимают.
			refused("закреплён", admin, 3, http.StatusBadRequest, "Заказ закреплён за импортёром: сначала снимите закрепление")
			file.AssigneeID = nil
		}

		want := *file
		want.CreatedBy = new(int64(3))
		if response := transferTo(admin, o.own, 3); !markingDone(response) || !reflectEqualFile(want, *file) {
			t.Fatalf("%s, передать: %d %s, заказ %+v", tc.name, response.Code, response.Body.String(), *file)
		}
		notices.expect(t, tc.name+", передать", notice{3, "order_assigned", "Администратор передал вам заказ", "заказ.xlsx · Клиент заказа", o.own, 0})

		refused("передать ещё раз", admin, orderImporter, http.StatusBadRequest, own)
		refused("передать ему же", admin, 3, http.StatusBadRequest, own)
	}
}

// После передачи новый импортёр — владелец: меняет и удаляет заказ; до передачи — только просмотр, как и потом у третьего
// импортёра и у прежнего автора, которого включили обратно.
func TestMarkingTransferAccess(t *testing.T) {
	const stage = `{"rows":[2],"stage":"processing"}`
	repo, o := assigneeSetup(t)
	id := o.own
	former, heir, third := as(repo, 2, repository.RoleImporter), as(repo, 3, repository.RoleImporter), as(repo, orderImporter, repository.RoleImporter)
	readOnly := func(name string, server *Server) {
		t.Helper()
		before := *repo.files[id]
		for _, response := range []*httptest.ResponseRecorder{stagesPut(server, id, stage), markingSend(server, http.MethodDelete, markingPath(id), "")} {
			if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), "Заказ ведёт другой импортер: только просмотр") {
				t.Errorf("%s, изменить: %d %s", name, response.Code, response.Body.String())
			}
		}
		if response := markingGet(server, markingPath(id)); response.Code != http.StatusOK {
			t.Errorf("%s, открыть: %d %s", name, response.Code, response.Body.String())
		}
		if repo.files[id] == nil || !reflectEqualFile(before, *repo.files[id]) {
			t.Fatalf("%s: заказ изменён", name)
		}
	}
	readOnly("новый до передачи", heir)
	setDisabled(repo, 2, true)
	if response := transferTo(as(repo, 5, repository.RoleAdmin), id, 3); !markingDone(response) {
		t.Fatalf("передать: %d %s", response.Code, response.Body.String())
	}
	setDisabled(repo, 2, false)
	readOnly("третий импортёр", third)
	readOnly("прежний автор", former)
	if response := stagesPut(heir, id, stage); response.Code != http.StatusOK || repo.files[id].ProcessingCount != 1 {
		t.Errorf("новый, статус строки: %d %s", response.Code, response.Body.String())
	}
	if response := stagesPut(heir, id, `{"rows":[2],"stage":""}`); response.Code != http.StatusOK {
		t.Errorf("новый, снять статус: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(heir, http.MethodDelete, markingPath(id), ""); !markingDone(response) || repo.files[id] != nil {
		t.Errorf("новый, удалить: %d %s", response.Code, response.Body.String())
	}
}

// Заказ с выданными кодами передан: «Коды нанесены» за клиента (он входит сам) отмечает новый автор-импортёр, прежний — уже нет
// (чужой заказ для действий с кодами — 404, marking.ActingClient).
func TestMarkingTransferActsForClient(t *testing.T) {
	repo, id := staffOrder(t)
	repo.users[3] = repository.User{ID: 3, Name: "Пётр", Role: repository.RoleImporter}
	former, heir := as(repo, 2, repository.RoleImporter), as(repo, 3, repository.RoleImporter)
	decodeMarks(t, resolveLast(former, id)) // решение есть у каждой строки — маркировки открыты
	if response := setApplied(heir, id, 5, true); response.Code != http.StatusNotFound {
		t.Errorf("новый до передачи: %d %s", response.Code, response.Body.String())
	}
	setDisabled(repo, 2, true)
	if response := transferTo(as(repo, 5, repository.RoleAdmin), id, 3); !markingDone(response) {
		t.Fatalf("передать: %d %s", response.Code, response.Body.String())
	}
	setDisabled(repo, 2, false)
	if response := setApplied(former, id, 5, true); response.Code != http.StatusNotFound || appliedCount(t, heir, id) != 0 {
		t.Errorf("прежний автор: %d %s", response.Code, response.Body.String())
	}
	if response := setApplied(heir, id, 5, true); response.Code != http.StatusOK || appliedCount(t, heir, id) != 1 {
		t.Errorf("новый автор: %d %s", response.Code, response.Body.String())
	}
}
