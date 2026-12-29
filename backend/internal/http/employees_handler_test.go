package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/employees"
)

// Об оставшихся заказах администраторам напоминает только правка, после которой сотрудник не ведёт заказы: отключение и
// роль не импортёра. Имя, пароль, включение обратно и роль импортёра — нет.
func TestLeavesOrders(t *testing.T) {
	importer, moderator := employees.Employee{Role: repository.RoleImporter}, employees.Employee{Role: repository.RoleModerator}
	off := employees.Employee{Role: repository.RoleImporter, Disabled: true}
	for _, tc := range []struct {
		name     string
		update   employees.EmployeeUpdate
		employee employees.Employee
		want     bool
	}{
		{"отключили", employees.EmployeeUpdate{Disabled: new(true)}, off, true},
		{"сменили роль", employees.EmployeeUpdate{Role: new(repository.RoleModerator)}, moderator, true},
		{"сменили роль и отключили", employees.EmployeeUpdate{Role: new(repository.RoleModerator), Disabled: new(true)}, employees.Employee{Role: repository.RoleModerator, Disabled: true}, true},
		{"только имя", employees.EmployeeUpdate{Name: new("Иван")}, importer, false},
		{"имя отключённого", employees.EmployeeUpdate{Name: new("Иван")}, off, false},
		{"включили обратно", employees.EmployeeUpdate{Disabled: new(false)}, importer, false},
		{"включили бывшего импортёра", employees.EmployeeUpdate{Disabled: new(false)}, moderator, false},
		{"роль та же — импортёр", employees.EmployeeUpdate{Role: new(repository.RoleImporter)}, importer, false},
		{"стал импортёром", employees.EmployeeUpdate{Role: new(repository.RoleImporter)}, importer, false},
	} {
		if got := leavesOrders(tc.update, tc.employee); got != tc.want {
			t.Errorf("%s: %v, ждали %v", tc.name, got, tc.want)
		}
	}
}

// Уведомления о складе импортёра живут, пока он отключённый импортёр: включили обратно, сменили роль или удалили — исчезают у
// всех администраторов, и прочитанные; остаётся отключённым, правка имени или отказ — на месте. О другом импортёре и других
// видов с тем же номером — всегда на месте.
//
// Сотрудники — в настоящей базе (EmployeeService работает только с ней): свои импортёры, в конце удаляются. Уведомления и
// маркировки — в памяти.
func TestEmployeeImporterStockNotices(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL не задан")
	}
	database, err := repository.Open(url)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	for _, tc := range []struct {
		name         string
		method, body string
		code         int
		stay         bool // уведомления о складе остаются
	}{
		{"включили обратно", http.MethodPatch, `{"disabled":false}`, http.StatusOK, false},
		{"включили обратно с новым именем", http.MethodPatch, `{"name":"Пётр","disabled":false}`, http.StatusOK, false},
		{"сменили роль, остался отключён", http.MethodPatch, `{"role":"moderator"}`, http.StatusOK, false},
		{"сменили роль и отключили одной правкой", http.MethodPatch, `{"role":"moderator","disabled":true}`, http.StatusOK, false},
		{"удалили", http.MethodDelete, "", http.StatusOK, false},
		{"только имя", http.MethodPatch, `{"name":"Пётр"}`, http.StatusOK, true},
		{"прислали ту же роль", http.MethodPatch, `{"role":"importer"}`, http.StatusOK, true},
		{"правка не прошла", http.MethodPatch, `{"name":" ","disabled":false}`, http.StatusBadRequest, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			user, err := database.CreateEmployee(ctx, repository.User{Name: "Иван", Company: "ТОО Склад", PasswordHash: "hash", Role: repository.RoleImporter,
				Email: fmt.Sprintf("stock-notice-%d@test.kz", time.Now().UnixNano())})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if _, err := database.DeleteUser(ctx, user.ID, user.ID); err != nil && !errors.Is(err, repository.ErrNotFound) {
					t.Errorf("уборка: %v", err)
				}
			})
			_, repo := markingServer(repository.RoleAdmin)
			notices := ordNotices(repo) // администраторы — 5 и 6
			notices.held = 7
			admin := notices.on(as(repo, 5, repository.RoleAdmin))
			admin.employees = employees.NewEmployeeService(database)
			path := fmt.Sprintf("/api/employees/%d", user.ID)

			if response := markingSend(admin, http.MethodPatch, path, `{"disabled":true}`); response.Code != http.StatusOK {
				t.Fatalf("отключение: %d %s", response.Code, response.Body.String())
			}
			stock := bilEach([]int64{5, 6}, func(admin int64) notice {
				return notice{admin, "importer_stock", "На складе отключённого импортёра коды: 7", "Иван — введите их в оборот и передайте клиенту за него", 0, user.ID}
			})
			notices.expect(t, "отключение", stock...)

			back := notice{5, "importer_stock", "Коды вернулись на склад отключённого импортёра", "накладная № 1", 0, user.ID}
			others := []notice{{5, "importer_stock", "Коды вернулись на склад отключённого импортёра", "другой импортёр", 0, user.ID + 1},
				{6, "cargo_bill_accepted", "другой вид", "", 0, user.ID}}
			for _, one := range append([]notice{back}, others...) {
				notices.CreateMarkingNotifications(ctx, []string{repository.RoleAdmin},
					[]repository.MarkingNotification{{UserID: one.user, Kind: one.kind, Title: one.title, Detail: one.detail, BillID: &one.bill}})
			}
			notices.ReadMarkingNotifications(ctx, 6, nil) // у второго администратора всё прочитано

			notices.held = 0 // коды довели до клиента: иначе роль не сменить и не удалить
			if response := markingSend(admin, tc.method, path, tc.body); response.Code != tc.code {
				t.Fatalf("%d %s, ждали %d", response.Code, response.Body.String(), tc.code)
			}
			want := others
			if tc.stay {
				want = append(append(stock, back), others...)
			}
			notices.seen = 0 // сверяется всё, что осталось
			notices.expect(t, "осталось", want...)
		})
	}
}
