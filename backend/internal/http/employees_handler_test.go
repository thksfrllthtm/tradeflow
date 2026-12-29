package httpapi

import (
	"testing"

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
