package employees

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/auth"
)

type fakeEmployeeRepository struct {
	users          map[int64]repository.User
	nextID         int64
	loggedOutUsers []int64
	estimates      map[int64]int64
	heldCodes      int64 // коды маркировки за сотрудником: удаление и смена роли — *MarkingCodesHeldError
	lastChanges    map[string]any
}

func newFakeEmployees(users ...repository.User) *fakeEmployeeRepository {
	f := &fakeEmployeeRepository{users: map[int64]repository.User{}, estimates: map[int64]int64{}}
	for _, user := range users {
		f.users[user.ID] = user
		if user.ID > f.nextID {
			f.nextID = user.ID
		}
	}
	return f
}

func (f *fakeEmployeeRepository) ListUsers(context.Context) ([]repository.User, error) {
	result := []repository.User{}
	for id := int64(1); id <= f.nextID; id++ {
		if user, ok := f.users[id]; ok {
			result = append(result, user)
		}
	}
	return result, nil
}

func (f *fakeEmployeeRepository) UserByID(_ context.Context, id int64) (repository.User, error) {
	user, ok := f.users[id]
	if !ok {
		return repository.User{}, repository.ErrNotFound
	}
	return user, nil
}

func (f *fakeEmployeeRepository) UserByEmail(_ context.Context, email string) (repository.User, error) {
	for _, user := range f.users {
		if user.Email == strings.ToLower(strings.TrimSpace(email)) {
			return user, nil
		}
	}
	return repository.User{}, repository.ErrNotFound
}

func (f *fakeEmployeeRepository) CreateEmployee(_ context.Context, user repository.User) (repository.User, error) {
	f.nextID++
	user.ID, user.Email = f.nextID, strings.ToLower(user.Email)
	f.users[user.ID] = user
	return user, nil
}

func (f *fakeEmployeeRepository) UpdateUser(_ context.Context, id int64, changes map[string]any) (repository.User, error) {
	user := f.users[id]
	f.lastChanges = changes
	if _, ok := changes["role"]; ok && f.heldCodes > 0 {
		return repository.User{}, &repository.MarkingCodesHeldError{Count: f.heldCodes}
	}
	for key, value := range changes {
		switch key {
		case "name":
			user.Name = value.(string)
		case "company":
			user.Company = value.(string)
		case "email":
			user.Email = strings.ToLower(value.(string))
		case "role":
			user.Role = value.(string)
		case "section_access":
			user.Access = value.(repository.SectionAccess)
		case "password_hash":
			user.PasswordHash = value.(string)
		case "disabled_at":
			if value == nil {
				user.DisabledAt = nil
			} else {
				at := value.(time.Time)
				user.DisabledAt = &at
			}
		}
	}
	f.users[id] = user
	return user, nil
}

func (f *fakeEmployeeRepository) CountActiveAdmins(context.Context) (int64, error) {
	var count int64
	for _, user := range f.users {
		if user.IsAdmin() && user.DisabledAt == nil {
			count++
		}
	}
	return count, nil
}

func (f *fakeEmployeeRepository) EstimateCountsByUser(context.Context) (map[int64]int64, error) {
	return f.estimates, nil
}

func (f *fakeEmployeeRepository) DeleteUser(_ context.Context, id, heirID int64) (int64, error) {
	if _, ok := f.users[id]; !ok {
		return 0, repository.ErrNotFound
	}
	if f.heldCodes > 0 {
		return 0, &repository.MarkingCodesHeldError{Count: f.heldCodes}
	}
	delete(f.users, id)
	moved := f.estimates[id]
	f.estimates[heirID] += moved
	delete(f.estimates, id)
	return moved, nil
}

func (f *fakeEmployeeRepository) DeleteUserSessions(_ context.Context, id int64) error {
	f.loggedOutUsers = append(f.loggedOutUsers, id)
	return nil
}

var (
	testAdmin    = repository.User{ID: 1, Email: "admin@example.com", Role: repository.RoleAdmin}
	testInvoicer = repository.User{ID: 2, Email: "inv@example.com", Role: repository.RoleInvoicer}
)

func ptr[T any](value T) *T { return &value }

func validationField(err error) string {
	var validation *service.ValidationError
	if errors.As(err, &validation) {
		return validation.Field
	}
	return ""
}

func TestEmployeeCreateValidatesAndHashesPassword(t *testing.T) {
	repo := newFakeEmployees(testAdmin)
	service := &EmployeeService{repository: repo}

	if _, err := service.Create(context.Background(), EmployeeInput{Name: "Инвойсер", Email: "new@example.com", Password: "password1", Role: "boss"}); validationField(err) != "role" {
		t.Fatalf("unknown role must be rejected, got %v", err)
	}
	if _, err := service.Create(context.Background(), EmployeeInput{Name: "Инвойсер", Email: "new@example.com", Password: "short", Role: repository.RoleInvoicer}); validationField(err) != "password" {
		t.Fatalf("short password must be rejected, got %v", err)
	}
	if _, err := service.Create(context.Background(), EmployeeInput{Name: "Дубль", Email: "ADMIN@example.com", Password: "password1", Role: repository.RoleInvoicer}); !errors.Is(err, auth.ErrEmailAlreadyExists) {
		t.Fatalf("existing email must be rejected, got %v", err)
	}
	created, err := service.Create(context.Background(), EmployeeInput{Name: " Переводчик ", Email: "tr@example.com", Password: "password1", Role: repository.RoleTranslator})
	if err != nil {
		t.Fatal(err)
	}
	stored := repo.users[created.ID]
	if created.Name != "Переводчик" || created.Role != repository.RoleTranslator || !auth.PasswordMatches(stored.PasswordHash, "password1") {
		t.Fatalf("unexpected employee %+v", created)
	}
}

func TestEmployeeUpdateProtectsAdministrators(t *testing.T) {
	repo := newFakeEmployees(testAdmin, testInvoicer)
	service := &EmployeeService{repository: repo}
	ctx := context.Background()

	if _, err := service.Update(ctx, testAdmin, testAdmin.ID, EmployeeUpdate{Role: ptr(repository.RoleInvoicer)}); validationField(err) != "role" {
		t.Fatalf("admin must not demote themselves, got %v", err)
	}
	if _, err := service.Update(ctx, testAdmin, testAdmin.ID, EmployeeUpdate{Disabled: ptr(true)}); validationField(err) != "disabled" {
		t.Fatalf("admin must not block themselves, got %v", err)
	}

	// A second admin may demote the first while another admin remains.
	promoted, err := service.Update(ctx, testAdmin, testInvoicer.ID, EmployeeUpdate{Role: ptr(repository.RoleAdmin)})
	if err != nil || promoted.Role != repository.RoleAdmin {
		t.Fatalf("promote: %+v %v", promoted, err)
	}
	if _, err := service.Update(ctx, repo.users[testInvoicer.ID], testAdmin.ID, EmployeeUpdate{Role: ptr(repository.RoleInvoicer)}); err != nil {
		t.Fatalf("demoting one of two admins must work: %v", err)
	}
	// Now testInvoicer is the only admin; testAdmin (no longer admin) tries to block them.
	if _, err := service.Update(ctx, repo.users[testAdmin.ID], testInvoicer.ID, EmployeeUpdate{Disabled: ptr(true)}); validationField(err) != "role" {
		t.Fatalf("the last active admin must not be blocked, got %v", err)
	}
}

func TestEmployeeBlockAndPasswordChangeEndSessions(t *testing.T) {
	repo := newFakeEmployees(testAdmin, testInvoicer)
	service := &EmployeeService{repository: repo}
	ctx := context.Background()

	blocked, err := service.Update(ctx, testAdmin, testInvoicer.ID, EmployeeUpdate{Disabled: ptr(true)})
	if err != nil || !blocked.Disabled {
		t.Fatalf("block: %+v %v", blocked, err)
	}
	if len(repo.loggedOutUsers) != 1 || repo.loggedOutUsers[0] != testInvoicer.ID {
		t.Fatalf("blocking must end the employee's sessions, got %v", repo.loggedOutUsers)
	}
	unblocked, err := service.Update(ctx, testAdmin, testInvoicer.ID, EmployeeUpdate{Disabled: ptr(false)})
	if err != nil || unblocked.Disabled {
		t.Fatalf("unblock: %+v %v", unblocked, err)
	}
	if _, err := service.Update(ctx, testAdmin, testInvoicer.ID, EmployeeUpdate{Password: ptr("new-password")}); err != nil {
		t.Fatal(err)
	}
	if !auth.PasswordMatches(repo.users[testInvoicer.ID].PasswordHash, "new-password") || len(repo.loggedOutUsers) != 2 {
		t.Fatalf("password change must store the new hash and end sessions, sessions ended: %v", repo.loggedOutUsers)
	}
}

func TestDeleteEmployeeHandsEstimatesToAdministrator(t *testing.T) {
	repo := newFakeEmployees(testAdmin, testInvoicer)
	repo.estimates[testInvoicer.ID] = 3
	service := &EmployeeService{repository: repo}
	moved, err := service.Delete(context.Background(), testAdmin, testInvoicer.ID)
	if err != nil || moved != 3 {
		t.Fatalf("expected 3 estimates moved, got %d, %v", moved, err)
	}
	if _, ok := repo.users[testInvoicer.ID]; ok || repo.estimates[testAdmin.ID] != 3 {
		t.Fatalf("employee must be gone and estimates with the administrator: %v %v", repo.users, repo.estimates)
	}
	list, _ := service.List(context.Background())
	if len(list) != 1 || list[0].EstimateCount != 3 {
		t.Fatalf("the list must count the administrator's estimates: %+v", list)
	}
}

func TestDeleteEmployeeRefusesSelfAndLastAdministrator(t *testing.T) {
	otherAdmin := repository.User{ID: 3, Email: "boss@example.com", Role: repository.RoleAdmin}
	blocked := time.Now()
	otherAdmin.DisabledAt = &blocked
	service := &EmployeeService{repository: newFakeEmployees(testAdmin, testInvoicer, otherAdmin)}
	if _, err := service.Delete(context.Background(), testAdmin, testAdmin.ID); validationField(err) != "id" {
		t.Fatalf("deleting yourself must be refused, got %v", err)
	}
	// A blocked administrator does not count: deleting them leaves the active one.
	if _, err := service.Delete(context.Background(), testAdmin, otherAdmin.ID); err != nil {
		t.Fatalf("a blocked administrator may be deleted: %v", err)
	}
	if _, err := service.Delete(context.Background(), testAdmin, 99); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("expected not found, got %v", err)
	}
}

// Коды маркировки за сотрудником — понятный отказ с их числом, сотрудник на месте.
func TestDeleteEmployeeRefusesMarkingCodes(t *testing.T) {
	repo := newFakeEmployees(testAdmin, testInvoicer)
	repo.heldCodes = 120
	_, err := (&EmployeeService{repository: repo}).Delete(context.Background(), testAdmin, testInvoicer.ID)
	want := "Кодов маркировки за сотрудником: 120. Сначала их нужно передать дальше. Пока можно отключить ему вход"
	var validation *service.ValidationError
	if !errors.As(err, &validation) || validation.Field != "id" || validation.Message != want {
		t.Fatalf("отказ: %v", err)
	}
	if _, ok := repo.users[testInvoicer.ID]; !ok {
		t.Fatal("сотрудник удалён")
	}
}

func TestUpdateEmployeeRoleRefusesMarkingCodes(t *testing.T) {
	repo := newFakeEmployees(testAdmin, testInvoicer)
	repo.heldCodes = 120
	employees := &EmployeeService{repository: repo}
	_, err := employees.Update(context.Background(), testAdmin, testInvoicer.ID, EmployeeUpdate{Role: ptr(repository.RoleTranslator)})
	want := "За сотрудником коды маркировки: 120. Сначала их нужно передать дальше. Пока можно отключить ему вход"
	var validation *service.ValidationError
	if !errors.As(err, &validation) || validation.Field != "role" || validation.Message != want {
		t.Fatalf("отказ: %v", err)
	}
	if got, err := employees.Update(context.Background(), testAdmin, testInvoicer.ID, EmployeeUpdate{Disabled: ptr(true)}); err != nil || !got.Disabled {
		t.Fatalf("отключение: %+v, %v", got, err)
	}
}

func TestUpdateEmployeeEmail(t *testing.T) {
	repo := newFakeEmployees(testAdmin, testInvoicer)
	service := &EmployeeService{repository: repo}
	updated, err := service.Update(context.Background(), testAdmin, testInvoicer.ID, EmployeeUpdate{Email: ptr(" New@Example.com ")})
	if err != nil || updated.Email != "new@example.com" {
		t.Fatalf("email must change, got %+v %v", updated, err)
	}
	if _, err := service.Update(context.Background(), testAdmin, testInvoicer.ID, EmployeeUpdate{Email: ptr("admin@example.com")}); !errors.Is(err, auth.ErrEmailAlreadyExists) {
		t.Fatalf("a taken email must be refused, got %v", err)
	}
	if _, err := service.Update(context.Background(), testAdmin, testInvoicer.ID, EmployeeUpdate{Email: ptr("not-an-email")}); validationField(err) != "email" {
		t.Fatalf("an invalid email must be refused, got %v", err)
	}
}

// Компания — только у импортёра и ему обязательна: без пробелов по краям, до 120 символов (не байт); у другой роли — "",
// смена роли с импортёра стирает её и без присланной; прежнее значение не записывается.
func TestEmployeeCompany(t *testing.T) {
	repo := newFakeEmployees(testAdmin)
	service := &EmployeeService{repository: repo}
	ctx := context.Background()
	input := func(email, role, company string) EmployeeInput {
		return EmployeeInput{Name: "Сотрудник", Company: company, Email: email, Password: "password1", Role: role}
	}
	const company = "ТОО «Восток»"
	limit := strings.Repeat("я", 120)

	importer, err := service.Create(ctx, input("imp@example.com", repository.RoleImporter, "  "+company+" "))
	if err != nil || importer.Company != company || repo.users[importer.ID].Company != company {
		t.Fatalf("создание импортёра: %+v %v", importer, err)
	}
	invoicer, err := service.Create(ctx, input("inv@example.com", repository.RoleInvoicer, company))
	if err != nil || invoicer.Company != "" || repo.users[invoicer.ID].Company != "" {
		t.Fatalf("компания у другой роли: %+v %v", invoicer, err)
	}
	if _, err := service.Create(ctx, input("long@example.com", repository.RoleImporter, limit+"я")); validationField(err) != "company" {
		t.Fatalf("создание, 121 символ: %v", err)
	}
	if _, err := service.Update(ctx, testAdmin, importer.ID, EmployeeUpdate{Company: ptr(limit + "я")}); validationField(err) != "company" {
		t.Fatalf("правка, 121 символ: %v", err)
	}

	if _, err := service.Update(ctx, testAdmin, importer.ID, EmployeeUpdate{Name: ptr("Новое имя"), Company: ptr(" " + company)}); err != nil {
		t.Fatal(err)
	}
	if want := map[string]any{"name": "Новое имя"}; !maps.Equal(repo.lastChanges, want) {
		t.Fatalf("прежняя компания записана: %v", repo.lastChanges)
	}
	for _, value := range []string{limit, "Запад"} {
		if got, err := service.Update(ctx, testAdmin, importer.ID, EmployeeUpdate{Company: &value}); err != nil || got.Company != value || repo.users[importer.ID].Company != value {
			t.Fatalf("правка на %q: %+v %v", value, got, err)
		}
	}
	// Импортёру компания обязательна: при создании, в правке и при смене роли на импортёра.
	if _, err := service.Create(ctx, input("empty@example.com", repository.RoleImporter, "  ")); validationField(err) != "company" {
		t.Fatalf("создание без компании: %v", err)
	}
	if _, err := service.Update(ctx, testAdmin, importer.ID, EmployeeUpdate{Company: ptr(" ")}); validationField(err) != "company" || repo.users[importer.ID].Company != "Запад" {
		t.Fatalf("правка на пустую: %v", err)
	}
	if _, err := service.Update(ctx, testAdmin, invoicer.ID, EmployeeUpdate{Role: ptr(repository.RoleImporter)}); validationField(err) != "company" || repo.users[invoicer.ID].Role != repository.RoleInvoicer {
		t.Fatalf("роль импортёра без компании: %v", err)
	}
	if got, err := service.Update(ctx, testAdmin, invoicer.ID, EmployeeUpdate{Role: ptr(repository.RoleImporter), Company: ptr(company)}); err != nil || got.Role != repository.RoleImporter || got.Company != company {
		t.Fatalf("роль импортёра с компанией: %+v %v", got, err)
	}
	// Импортёр, заведённый раньше без компании: блокировка проходит, правка данных без компании — нет.
	old := repo.users[invoicer.ID]
	old.Company = ""
	repo.users[invoicer.ID] = old
	if got, err := service.Update(ctx, testAdmin, invoicer.ID, EmployeeUpdate{Disabled: ptr(true)}); err != nil || !got.Disabled {
		t.Fatalf("блокировка импортёра без компании: %+v %v", got, err)
	}
	if _, err := service.Update(ctx, testAdmin, invoicer.ID, EmployeeUpdate{Name: ptr("Имя"), Company: ptr("")}); validationField(err) != "company" {
		t.Fatalf("правка импортёра без компании: %v", err)
	}

	got, err := service.Update(ctx, testAdmin, importer.ID, EmployeeUpdate{Role: ptr(repository.RoleInvoicer)})
	if err != nil || got.Role != repository.RoleInvoicer || got.Company != "" || repo.users[importer.ID].Company != "" {
		t.Fatalf("смена роли: %+v %v", got, err)
	}
}

// Разделы поверх роли: совпавшие с ролью записи не хранятся, неизвестный раздел — ошибка поля access, у клиента записей
// нет, смена роли перенормализует записи, сессии при этом не сбрасываются; без записей в JSON — {}, не null.
func TestUpdateEmployeeAccess(t *testing.T) {
	repo := newFakeEmployees(testAdmin, testInvoicer)
	service := &EmployeeService{repository: repo}
	ctx := context.Background()

	if list, _ := service.List(ctx); len(list) == 0 {
		t.Fatal("пустой список")
	} else if text, _ := json.Marshal(list[0]); !strings.Contains(string(text), `"access":{}`) {
		t.Fatalf("без записей access — {}: %s", text)
	}
	updated, err := service.Update(ctx, testAdmin, testInvoicer.ID, EmployeeUpdate{Access: &repository.SectionAccess{
		repository.SectionEstimates: false, repository.SectionUtilFee: true, repository.SectionNCT: true,
	}})
	want := repository.SectionAccess{repository.SectionEstimates: false, repository.SectionNCT: true}
	if err != nil || !maps.Equal(updated.Access, want) || !maps.Equal(repo.users[testInvoicer.ID].Access, want) {
		t.Fatalf("записи, совпавшие с ролью, убираются: %+v %v", updated.Access, err)
	}
	if _, err := service.Update(ctx, testAdmin, testInvoicer.ID, EmployeeUpdate{Access: &repository.SectionAccess{"marking": true}}); validationField(err) != "access" {
		t.Fatalf("неизвестный раздел: %v", err)
	}
	// Бухгалтеру ролью NTIN открыт, а сметы закрыты: обе записи совпали с новой ролью и убираются.
	updated, err = service.Update(ctx, testAdmin, testInvoicer.ID, EmployeeUpdate{Role: ptr(repository.RoleAccountant)})
	if err != nil || !maps.Equal(updated.Access, repository.SectionAccess{}) {
		t.Fatalf("смена роли перенормализует записи: %+v %v", updated.Access, err)
	}
	updated, err = service.Update(ctx, testAdmin, testInvoicer.ID, EmployeeUpdate{Access: &repository.SectionAccess{repository.SectionEstimates: true}})
	if err != nil || !maps.Equal(updated.Access, repository.SectionAccess{repository.SectionEstimates: true}) {
		t.Fatalf("бухгалтеру открываются сметы: %+v %v", updated.Access, err)
	}
	updated, err = service.Update(ctx, testAdmin, testInvoicer.ID, EmployeeUpdate{Role: ptr(repository.RoleClient), Access: &repository.SectionAccess{repository.SectionUtilFee: true}})
	if err != nil || updated.Access == nil || len(updated.Access) != 0 {
		t.Fatalf("у клиента записей нет: %+v %v", updated.Access, err)
	}
	if len(repo.loggedOutUsers) != 0 {
		t.Fatalf("смена доступа не сбрасывает сессии: %v", repo.loggedOutUsers)
	}
}
