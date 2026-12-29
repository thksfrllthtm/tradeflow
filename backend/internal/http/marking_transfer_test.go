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

// Собственный заказ импортёра 2 (действующего или отключённого) администратор передаёт импортёру 3: тот становится автором,
// остальное в заказе прежнее; уведомления — новому автору и прежнему, если тот действует. Отказ — не администратору (403),
// неподходящему получателю, самому автору и пока заказ закреплён (400, userId): заказ прежний, уведомлений нет. Возврат
// прежнему автору — такая же передача, отключённому — отказ.
func TestMarkingTransfer(t *testing.T) {
	const own, off = "Свой заказ импортер ведёт сам", "Сотрудник отключён"
	for _, tc := range []struct {
		name     string
		sent     int
		assignee *int64
		disabled bool // автор отключён
	}{{"не отправлен, автор действует", 0, nil, false}, {"на модерации, автор отключён", 1, nil, true},
		{"с закреплением, автор отключён", 1, new(orderImporter), true}, {"с закреплением, автор действует", 1, new(orderImporter), false}} {
		repo, o := assigneeSetup(t)
		notices := ordNotices(repo)
		file := repo.files[o.own]
		file.ClientID, file.SentCount, file.AssigneeID = new(orderClient), tc.sent, tc.assignee
		setDisabled(repo, 2, tc.disabled)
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
		passed := func(name string, to, from int64, told bool) {
			t.Helper()
			want := *file
			want.CreatedBy = &to
			if response := transferTo(admin, o.own, to); !markingDone(response) || !reflectEqualFile(want, *file) {
				t.Fatalf("%s, %s: %d %s, заказ %+v", tc.name, name, response.Code, response.Body.String(), *file)
			}
			sent := []notice{{to, "order_assigned", "Администратор передал вам заказ", "заказ.xlsx · Клиент заказа", o.own, 0}}
			if told {
				sent = append(sent, notice{from, "order_unassigned", "Администратор передал ваш заказ другому импортёру", "заказ.xlsx · Клиент заказа", o.own, 0})
			}
			notices.expect(t, tc.name+", "+name, sent...)
		}

		for user, role := range map[int64]string{1: repository.RoleClient, 2: repository.RoleImporter, 3: repository.RoleImporter, 4: repository.RoleModerator,
			11: repository.RoleSupplier, 12: repository.RoleCargo} {
			refused("не администратор: "+role, notices.on(as(repo, user, role)), 3, http.StatusForbidden, "")
		}
		refused("получатель — модератор", admin, 4, http.StatusBadRequest, "Закрепить заказ можно только за импортером")
		refused("получатель — клиент", admin, 1, http.StatusBadRequest, "Закрепить заказ можно только за импортером")
		refused("получатель отключён", admin, 8, http.StatusBadRequest, off)
		if tc.disabled {
			refused("получатель — сам отключённый автор", admin, 2, http.StatusBadRequest, off)
		}
		refused("получателя нет", admin, 99, http.StatusBadRequest, "Сотрудник не найден")
		if tc.assignee != nil {
			// Заказ ведёт закреплённый импортёр: молча его не лишают — сначала закрепление снимают.
			refused("закреплён", admin, 3, http.StatusBadRequest, "Заказ закреплён за импортёром: сначала снимите закрепление")
			file.AssigneeID = nil
		}
		if !tc.disabled {
			refused("получатель — сам автор", admin, 2, http.StatusBadRequest, own)
		}

		passed("передать", 3, 2, !tc.disabled)
		refused("передать ему же", admin, 3, http.StatusBadRequest, own)
		if tc.disabled {
			refused("вернуть отключённому", admin, 2, http.StatusBadRequest, off)
			setDisabled(repo, 2, false)
		}
		passed("вернуть прежнему автору", 2, 3, true)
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

// Автор удаляет свой заказ; пока шло удаление, администратор передал заказ другому импортёру — прежнему автору 409, заказ и
// исходник целы, удаляет его уже новый автор. Администратору передача не мешает.
func TestMarkingDeleteTransferred(t *testing.T) {
	for _, tc := range []struct {
		name        string
		user        int64
		role        string
		transferred bool // передан импортёру 3 между проверкой доступа и удалением
		conflict    bool
	}{
		{"автор", 2, repository.RoleImporter, false, false},
		{"автор, заказ передали", 2, repository.RoleImporter, true, true},
		{"администратор, заказ передали", 5, repository.RoleAdmin, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo, o := assigneeSetup(t)
			key, err := repo.store.PutMarkingSource(t.Context(), o.own, "заказ.xlsx", strings.NewReader("excel"), int64(len("excel")))
			if err != nil {
				t.Fatal(err)
			}
			repo.files[o.own].SourceKey = key
			objects := func(name string, want int) {
				t.Helper()
				if list, err := repo.store.List(t.Context()); err != nil || len(list) != want {
					t.Errorf("%s: исходников %d %v, ждали %d", name, len(list), err, want)
				}
			}
			want := *repo.files[o.own]
			want.CreatedBy = new(int64(3))
			if tc.transferred {
				repo.beforeDelete = func() {
					repo.beforeDelete = nil
					if response := transferTo(as(repo, 5, repository.RoleAdmin), o.own, 3); !markingDone(response) {
						t.Errorf("передать: %d %s", response.Code, response.Body.String())
					}
				}
			}
			response := markingSend(as(repo, tc.user, tc.role), http.MethodDelete, markingPath(o.own), "")
			if repo.beforeDelete != nil {
				t.Fatal("до удаления не дошло")
			}
			if !tc.conflict {
				if !markingDone(response) || repo.files[o.own] != nil {
					t.Errorf("удалить: %d %s", response.Code, response.Body.String())
				}
				objects("удалён", 0)
				return
			}
			if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Заказ передан другому сотруднику: обновите страницу") {
				t.Errorf("прежний автор: %d %s", response.Code, response.Body.String())
			}
			if file := repo.files[o.own]; file == nil || !reflectEqualFile(want, *file) {
				t.Fatalf("заказ после отказа: %+v, ждали %+v", file, want)
			}
			objects("отказ", 1)
			if response := markingSend(as(repo, 3, repository.RoleImporter), http.MethodDelete, markingPath(o.own), ""); !markingDone(response) || repo.files[o.own] != nil {
				t.Errorf("новый автор: %d %s", response.Code, response.Body.String())
			}
			objects("новый автор удалил", 0)
		})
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
