package httpapi

import (
	"fmt"
	"net/http"
	"strconv"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/gin-gonic/gin"
)

const markingImporterKey = "marking_importer"

// actingImporter — после requireUser на маршрутах склада импортёра: чей это склад (marking.Service.ActingImporter) —
// импортёру его собственный (параметр importer не читается), администратору — отключённого импортёра ?importer=<id>. Id —
// в контекст (markingImporter); остальным ролям — 403 с message.
func (s *Server) actingImporter(message string) gin.HandlerFunc {
	return func(c *gin.Context) {
		user := currentUser(c)
		if user.Role != repository.RoleImporter && user.Role != repository.RoleAdmin {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": message, "code": "forbidden"}})
			return
		}
		asked, err := strconv.ParseInt(c.Query("importer"), 10, 64)
		if err != nil {
			asked = 0 // параметра нет или он не число
		}
		if user.Role == repository.RoleAdmin && asked > 0 {
			c.Set(actionNoteKey, fmt.Sprintf("импортёр %d", asked)) // в журнал действий: за кого действует администратор — и при отказе
		}
		importer, err := s.marking.ActingImporter(c.Request.Context(), user.ID, user.Role, asked)
		if err != nil {
			shipmentError(c, err, "Импортёр не найден")
			c.Abort()
			return
		}
		c.Set(markingImporterKey, importer)
		c.Next()
	}
}

// markingImporter — id импортёра, чей склад открыт запросу; только на маршрутах с actingImporter.
func markingImporter(c *gin.Context) int64 { return c.MustGet(markingImporterKey).(int64) }
