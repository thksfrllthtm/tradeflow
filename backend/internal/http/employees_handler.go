package httpapi

// Employee management (administrators only): list, create, change name/email/role/password,
// block, delete.

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/auth"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/employees"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
	"github.com/gin-gonic/gin"
)

func (s *Server) listEmployees(c *gin.Context) {
	employees, err := s.employees.List(c.Request.Context())
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": employees})
}

func (s *Server) createEmployee(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 12<<10)
	var input employees.EmployeeInput
	if err := c.ShouldBindJSON(&input); err != nil {
		badRequest(c, "Заполните имя, email, пароль и роль", "")
		return
	}
	employee, err := s.employees.Create(c.Request.Context(), input)
	if !handleEmployeeError(c, err) {
		return
	}
	c.JSON(http.StatusCreated, gin.H{"item": employee})
}

func (s *Server) updateEmployee(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id < 1 {
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "Сотрудник не найден"}})
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 12<<10)
	var update employees.EmployeeUpdate
	if err := c.ShouldBindJSON(&update); err != nil {
		badRequest(c, "Некорректные данные сотрудника", "")
		return
	}
	// До правки: после отключения или смены роли уже не узнать, какие накладные его ждали (система их отклонит).
	var work marking.StaffWork
	if update.Disabled != nil || update.Role != nil {
		work = s.marking.StaffWork(c.Request.Context(), id)
	}
	employee, err := s.employees.Update(c.Request.Context(), currentUser(c), id, update)
	// И при ошибке: правка могла записаться, а упасть — сброс сессий после неё. Уведомляется только то, что изменилось.
	s.marking.NotifyStaffLeft(c.Request.Context(), work)
	if !handleEmployeeError(c, err) {
		return
	}
	// Импортёра отключили или сменили ему роль, а заказы на модерации за ним остались: вести их некому — администраторам
	// уходит уведомление (заказов нет — ничего). Правка уже сделана, уведомление её не отменяет.
	if leavesOrders(update, employee) {
		s.marking.NotifyImporterGone(c.Request.Context(), employee.ID, employee.Name, employee.Disabled)
	}
	// Включили обратно или сменили роль: склад он ведёт сам (или он уже не импортёр) — уведомления о его складе не нужны.
	// ponytail: решает по ответу своей правки, а не по базе — если второй администратор в тот же миг снова отключит импортёра,
	// его свежее уведомление сотрётся; понадобится — перенести условие в сам DELETE (NOT EXISTS отключённый импортёр).
	if (update.Disabled != nil || update.Role != nil) && !(employee.Role == repository.RoleImporter && employee.Disabled) {
		s.marking.ForgetImporterStock(c.Request.Context(), employee.ID)
	}
	c.JSON(http.StatusOK, gin.H{"item": employee})
}

// leavesOrders — правка update оставила сотрудника employee (каким он стал) без права вести заказы маркировок: его отключили
// или прислали роль, и она не импортёр. Был ли он импортёром, здесь не видно: у того, кто заказов не вёл, закреплённых за
// ним нет, а собственные заказы считаются только у импортёра (repository.MarkingImporterOwnOrders).
// Другие правки (имя, пароль, включение обратно) — нет: иначе об оставшихся заказах напоминала бы каждая.
func leavesOrders(update employees.EmployeeUpdate, employee employees.Employee) bool {
	return update.Disabled != nil && *update.Disabled || update.Role != nil && employee.Role != repository.RoleImporter
}

// deleteEmployee removes an employee; their estimates and directory entries pass to the
// administrator. Answers with the number of estimates moved.
func (s *Server) deleteEmployee(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id < 1 {
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "Сотрудник не найден"}})
		return
	}
	// До удаления: закрепление за ним снимется, а ждавшие его накладные система отклонит — потом их не найти.
	work := s.marking.StaffWork(c.Request.Context(), id)
	moved, err := s.employees.Delete(c.Request.Context(), currentUser(c), id)
	s.marking.NotifyStaffLeft(c.Request.Context(), work) // и при ошибке — как в updateEmployee
	if !handleEmployeeError(c, err) {
		return
	}
	s.marking.ForgetImporterStock(c.Request.Context(), id) // удалённого импортёра не открыть: уведомления о его складе не нужны
	c.JSON(http.StatusOK, gin.H{"movedEstimates": moved})
}

// handleEmployeeError writes the error response and reports whether the
// request may continue.
func handleEmployeeError(c *gin.Context, err error) bool {
	if err == nil {
		return true
	}
	var validation *service.ValidationError
	switch {
	case errors.As(err, &validation):
		badRequest(c, validation.Message, validation.Field)
	case errors.Is(err, auth.ErrEmailAlreadyExists):
		c.JSON(http.StatusConflict, gin.H{"error": gin.H{"message": "Сотрудник с таким email уже есть", "field": "email"}})
	case errors.Is(err, repository.ErrNotFound):
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "Сотрудник не найден"}})
	default:
		internalError(c)
	}
	return false
}
