package employees

// Employee management for administrators: list, create, change name/email/role/password,
// block and delete (estimates and directory authorship pass to the administrator).

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"strings"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/auth"
)

type Employee struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
	// Компания импортёра (у остальных ролей — ""): в «Маркировках» показывается вместо имени.
	Company   string `json:"company"`
	Email     string `json:"email"`
	Role      string `json:"role"`
	Disabled  bool   `json:"disabled"`
	CreatedAt string `json:"createdAt"`
	// Разделы, открытые или закрытые поверх роли (без записей — {}, не null).
	Access repository.SectionAccess `json:"access"`
	// Сколько смет товаров у сотрудника.
	EstimateCount int64 `json:"estimateCount"`
}

type EmployeeInput struct {
	Name     string `json:"name"`
	Company  string `json:"company"`
	Email    string `json:"email"`
	Password string `json:"password"`
	Role     string `json:"role"`
}

// EmployeeUpdate changes only the fields that are set.
type EmployeeUpdate struct {
	Name     *string `json:"name"`
	Company  *string `json:"company"`
	Email    *string `json:"email"`
	Role     *string `json:"role"`
	Disabled *bool   `json:"disabled"`
	Password *string `json:"password"`
	// Access заменяет записи разделов поверх роли целиком.
	Access *repository.SectionAccess `json:"access"`
}

type employeeRepository interface {
	ListUsers(context.Context) ([]repository.User, error)
	UserByID(context.Context, int64) (repository.User, error)
	UserByEmail(context.Context, string) (repository.User, error)
	CreateEmployee(context.Context, repository.User) (repository.User, error)
	UpdateUser(context.Context, int64, map[string]any) (repository.User, error)
	CountActiveAdmins(context.Context) (int64, error)
	DeleteUserSessions(context.Context, int64) error
	EstimateCountsByUser(context.Context) (map[int64]int64, error)
	DeleteUser(context.Context, int64, int64) (int64, error)
}

type EmployeeService struct {
	repository employeeRepository
}

func NewEmployeeService(repo *repository.Repository) *EmployeeService {
	if repo == nil {
		return &EmployeeService{}
	}
	return &EmployeeService{repository: repo}
}

func (s *EmployeeService) List(ctx context.Context) ([]Employee, error) {
	users, err := s.repository.ListUsers(ctx)
	if err != nil {
		return nil, err
	}
	counts, err := s.repository.EstimateCountsByUser(ctx)
	if err != nil {
		return nil, err
	}
	result := make([]Employee, 0, len(users))
	for _, user := range users {
		employee := employeeFromUser(user)
		employee.EstimateCount = counts[user.ID]
		result = append(result, employee)
	}
	return result, nil
}

// Delete удаляет сотрудника; его сметы и записи справочников переходят к actor. Нельзя удалить
// себя, последнего активного администратора и сотрудника, за которым коды маркировки, ещё не переданные дальше: логиста,
// импортёра, клиента или поставщика (repository.MarkingCodesHeldError). Возвращает число переданных смет.
func (s *EmployeeService) Delete(ctx context.Context, actor repository.User, id int64) (int64, error) {
	if id == actor.ID {
		return 0, &service.ValidationError{Field: "id", Message: "Нельзя удалить себя"}
	}
	target, err := s.repository.UserByID(ctx, id)
	if err != nil {
		return 0, err
	}
	if target.IsAdmin() && target.DisabledAt == nil {
		admins, err := s.repository.CountActiveAdmins(ctx)
		if err != nil {
			return 0, err
		}
		if admins <= 1 {
			return 0, &service.ValidationError{Field: "id", Message: "Это последний администратор: сначала назначьте другого"}
		}
	}
	moved, err := s.repository.DeleteUser(ctx, id, actor.ID)
	var held *repository.MarkingCodesHeldError
	if errors.As(err, &held) {
		return 0, &service.ValidationError{Field: "id", Message: fmt.Sprintf(
			"Кодов маркировки за сотрудником: %d. Сначала их нужно передать дальше. Пока можно отключить ему вход", held.Count)}
	}
	return moved, err
}

func (s *EmployeeService) Create(ctx context.Context, input EmployeeInput) (Employee, error) {
	name, err := validateEmployeeName(input.Name)
	if err != nil {
		return Employee{}, err
	}
	email := strings.TrimSpace(input.Email)
	if !auth.ValidEmail(email) {
		return Employee{}, &service.ValidationError{Field: "email", Message: "Введите корректный email"}
	}
	if !repository.ValidRole(input.Role) {
		return Employee{}, &service.ValidationError{Field: "role", Message: "Выберите роль"}
	}
	company, err := employeeCompany(input.Role, input.Company, true)
	if err != nil {
		return Employee{}, err
	}
	if err := auth.ValidateNewPassword(input.Password); err != nil {
		return Employee{}, err
	}
	if _, err := s.repository.UserByEmail(ctx, email); err == nil {
		return Employee{}, auth.ErrEmailAlreadyExists
	} else if !errors.Is(err, repository.ErrNotFound) {
		return Employee{}, err
	}
	hash, err := auth.HashPassword(input.Password)
	if err != nil {
		return Employee{}, fmt.Errorf("hash password: %w", err)
	}
	user, err := s.repository.CreateEmployee(ctx, repository.User{Name: name, Company: company, Email: email, PasswordHash: string(hash), Role: input.Role})
	if err != nil {
		if auth.IsUniqueViolation(err) {
			return Employee{}, auth.ErrEmailAlreadyExists
		}
		return Employee{}, fmt.Errorf("create employee: %w", err)
	}
	return employeeFromUser(user), nil
}

// Update applies an administrator's changes. The administrator cannot take
// the admin role away from themselves or block themselves, and the last active
// administrator cannot be demoted or blocked — otherwise nobody could manage
// employees any more. Сменить роль сотруднику, за которым в ней коды маркировки, нельзя
// (repository.UpdateUser).
func (s *EmployeeService) Update(ctx context.Context, actor repository.User, id int64, update EmployeeUpdate) (Employee, error) {
	target, err := s.repository.UserByID(ctx, id)
	if err != nil {
		return Employee{}, err
	}
	changes := map[string]any{}
	logout := false
	losesAdmin := false

	if update.Name != nil {
		name, err := validateEmployeeName(*update.Name)
		if err != nil {
			return Employee{}, err
		}
		changes["name"] = name
	}
	if update.Email != nil && !strings.EqualFold(strings.TrimSpace(*update.Email), target.Email) {
		email := strings.TrimSpace(*update.Email)
		if !auth.ValidEmail(email) {
			return Employee{}, &service.ValidationError{Field: "email", Message: "Введите корректный email"}
		}
		if other, err := s.repository.UserByEmail(ctx, email); err == nil && other.ID != id {
			return Employee{}, auth.ErrEmailAlreadyExists
		} else if err != nil && !errors.Is(err, repository.ErrNotFound) {
			return Employee{}, err
		}
		changes["email"] = email
	}
	if update.Role != nil && *update.Role != target.Role {
		if !repository.ValidRole(*update.Role) {
			return Employee{}, &service.ValidationError{Field: "role", Message: "Выберите роль"}
		}
		if id == actor.ID {
			return Employee{}, &service.ValidationError{Field: "role", Message: "Нельзя снять роль администратора с себя"}
		}
		changes["role"] = *update.Role
		losesAdmin = target.IsAdmin()
	}
	// Компания — под итоговую роль: перестал быть импортёром — стирается, даже если её не прислали.
	role, company := target.Role, target.Company
	if update.Role != nil {
		role = *update.Role
	}
	if update.Company != nil {
		company = *update.Company
	}
	if company, err = employeeCompany(role, company, update.Company != nil || role != target.Role); err != nil {
		return Employee{}, err
	}
	if company != target.Company {
		changes["company"] = company
	}
	// Записи разделов — под новую роль: пришли новые или сменилась роль (совпавшие с ролью убираются, у администратора,
	// клиента и карго записей нет). Сессии не сбрасываются: сотрудник читается из БД на каждый запрос.
	if role, roleChanged := changes["role"].(string); update.Access != nil || roleChanged {
		if !roleChanged {
			role = target.Role
		}
		source := target.Access
		if update.Access != nil {
			source = *update.Access
		}
		access, err := repository.NormalizeAccess(role, source)
		if err != nil {
			return Employee{}, &service.ValidationError{Field: "access", Message: "Неизвестный раздел"}
		}
		if !maps.Equal(access, target.Access) {
			changes["section_access"] = access
		}
	}
	if update.Disabled != nil && *update.Disabled != (target.DisabledAt != nil) {
		if *update.Disabled {
			if id == actor.ID {
				return Employee{}, &service.ValidationError{Field: "disabled", Message: "Нельзя заблокировать себя"}
			}
			changes["disabled_at"] = time.Now().UTC()
			logout = true
			losesAdmin = losesAdmin || target.IsAdmin()
		} else {
			changes["disabled_at"] = nil
		}
	}
	if update.Password != nil {
		if err := auth.ValidateNewPassword(*update.Password); err != nil {
			return Employee{}, err
		}
		hash, err := auth.HashPassword(*update.Password)
		if err != nil {
			return Employee{}, fmt.Errorf("hash password: %w", err)
		}
		changes["password_hash"] = string(hash)
		logout = true
	}
	if len(changes) == 0 {
		return employeeFromUser(target), nil
	}
	if losesAdmin && target.DisabledAt == nil {
		admins, err := s.repository.CountActiveAdmins(ctx)
		if err != nil {
			return Employee{}, err
		}
		if admins <= 1 {
			return Employee{}, &service.ValidationError{Field: "role", Message: "Это последний администратор: сначала назначьте другого"}
		}
	}

	updated, err := s.repository.UpdateUser(ctx, id, changes)
	if err != nil {
		if auth.IsUniqueViolation(err) {
			return Employee{}, auth.ErrEmailAlreadyExists
		}
		var held *repository.MarkingCodesHeldError
		if errors.As(err, &held) {
			return Employee{}, &service.ValidationError{Field: "role", Message: fmt.Sprintf(
				"За сотрудником коды маркировки: %d. Сначала их нужно передать дальше. Пока можно отключить ему вход", held.Count)}
		}
		return Employee{}, err
	}
	if logout {
		if err := s.repository.DeleteUserSessions(ctx, id); err != nil {
			return Employee{}, fmt.Errorf("end employee sessions: %w", err)
		}
	}
	return employeeFromUser(updated), nil
}

func employeeFromUser(user repository.User) Employee {
	return Employee{
		ID: user.ID, Name: user.Name, Company: user.Company, Email: user.Email, Role: user.Role,
		Disabled: user.DisabledAt != nil, CreatedAt: user.CreatedAt.UTC().Format(time.RFC3339), Access: user.Access,
	}
}

// employeeCompany — компания для записи: до 120 символов; не импортёру — всегда "". Импортёру она обязательна (required):
// при создании, при смене роли на импортёра и когда её прислали. Остальные правки импортёра, заведённого раньше без
// компании (блокировка, пароль, доступ), проходят и с пустой.
func employeeCompany(role, company string, required bool) (string, error) {
	company = strings.TrimSpace(company)
	if len([]rune(company)) > 120 {
		return "", &service.ValidationError{Field: "company", Message: "Название компании — до 120 символов"}
	}
	if role != repository.RoleImporter {
		return "", nil
	}
	if company == "" && required {
		return "", &service.ValidationError{Field: "company", Message: "Укажите компанию импортёра"}
	}
	return company, nil
}

func validateEmployeeName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || len([]rune(name)) > 120 {
		return "", &service.ValidationError{Field: "name", Message: "Укажите имя (до 120 символов)"}
	}
	return name, nil
}
