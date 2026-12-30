package httpapi

import (
	"fmt"
	"net/http"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/gin-gonic/gin"
)

// warehouseRecordsRoutes — склад: списанные коды, удалённые заказы, отказы и недостачи, путь кода.
func (s *Server) warehouseRecordsRoutes(routes *gin.RouterGroup) {
	routes.GET("/writeoffs", s.warehouseWriteoffs)
	routes.PATCH("/writeoffs/:id", s.setWarehouseWriteoffOurs)
	routes.GET("/writeoffs/:id/codes", s.warehouseWriteoffCodes)
	routes.GET("/deleted", s.warehouseDeletedFiles)
	routes.GET("/deleted/:id", s.warehouseDeletedFile)
	routes.GET("/refusals", s.warehouseRefusals)
	routes.GET("/code", s.warehouseCode)
}

// warehouseRows — ответ {"rows": rows} или ошибка (markingError: неверный месяц — 400).
func warehouseRows[T any](c *gin.Context, rows []T, err error) {
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"rows": rows})
}

// warehouseWriteoffs — списания за ?month=YYYY-MM (пусто — текущий).
func (s *Server) warehouseWriteoffs(c *gin.Context) {
	rows, err := s.warehouse.Writeoffs(c.Request.Context(), c.Query("month"))
	warehouseRows(c, rows, err)
}

// warehouseWriteoffID — id списания из адреса; 0 — у кодов без записанного списания, такой записи нет — 404, не число — 400.
func warehouseWriteoffID(c *gin.Context) (int64, bool) {
	if c.Param("id") == "0" {
		markingError(c, repository.ErrNotFound)
		return 0, false
	}
	return nctID(c)
}

// setWarehouseWriteoffOurs — JSON {"ours":true|false}: списание за счёт компании или клиента — 204; нет ours — 400, записи — 404.
func (s *Server) setWarehouseWriteoffOurs(c *gin.Context) {
	id, ok := warehouseWriteoffID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 1<<10)
	var input struct {
		Ours *bool `json:"ours"`
	}
	if c.ShouldBindJSON(&input) != nil || input.Ours == nil {
		badRequest(c, "Укажите ours", "ours")
		return
	}
	if err := s.warehouse.SetWriteoffOurs(c.Request.Context(), id, *input.Ours); err != nil {
		markingError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// warehouseWriteoffCodes — списанные коды события файлом Excel; записи нет — 404.
func (s *Server) warehouseWriteoffCodes(c *gin.Context) {
	id, ok := warehouseWriteoffID(c)
	if !ok {
		return
	}
	body, name, err := s.warehouse.WriteoffCodesXLSX(c.Request.Context(), id)
	sendCodesXLSX(c, body, name, fmt.Sprintf("written-codes-%d.xlsx", id), err)
}

// warehouseDeletedFiles — заказы, удалённые за ?month=YYYY-MM (пусто — текущий).
func (s *Server) warehouseDeletedFiles(c *gin.Context) {
	rows, err := s.warehouse.DeletedFiles(c.Request.Context(), c.Query("month"))
	warehouseRows(c, rows, err)
}

// warehouseDeletedFile — удалённый заказ с таблицей (id — снимка, не заказа); нет — 404.
func (s *Server) warehouseDeletedFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	file, err := s.warehouse.DeletedFile(c.Request.Context(), id)
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, file)
}

// warehouseRefusals — отказы и недостачи по накладным за ?month=YYYY-MM (пусто — текущий).
func (s *Server) warehouseRefusals(c *gin.Context) {
	rows, err := s.warehouse.Refusals(c.Request.Context(), c.Query("month"))
	warehouseRows(c, rows, err)
}

// warehouseCode — путь кода ?code=…; пустой — 400, не найден — 200 {"found":false}.
func (s *Server) warehouseCode(c *gin.Context) {
	code, err := s.warehouse.Code(c.Request.Context(), c.Query("code"))
	switch {
	case err != nil:
		markingError(c, err)
	case code == nil:
		c.JSON(http.StatusOK, gin.H{"found": false})
	default:
		c.JSON(http.StatusOK, code)
	}
}
