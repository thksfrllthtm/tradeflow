package httpapi

// Склад импортёра: ввод кодов в оборот (имитация, без ISMET) и передача введённых клиенту — только импортёру
// (requireRoles на маршрутах), каждому — его склад и его операции. Страница «Приёмка» делает это по накладным от логиста.

import (
	"net/http"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/gin-gonic/gin"
)

// markingImporterStock — склад импортёра: {"rows":[…]} по строке на строку заказов с кодами в принятых им передачах.
func (s *Server) markingImporterStock(c *gin.Context) {
	rows, err := s.marking.ImporterStock(c.Request.Context(), currentUser(c).ID)
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"rows": rows})
}

// createMarkingImporterOperation — операция kind: JSON {"shipmentId":7,"items":[{"fileId":1,"sourceRow":5,"count":300}],"requestKey":"…"}:
// shipmentId — взять коды только этой накладной от логиста (необязателен: нет или 0 — всех принятых, меньше 0 — 400);
// ответ 201 — операция; повтор с тем же requestKey и тем же составом — 200 и уже созданная. Ошибка проверки или
// неверный requestKey — 400, ключ уже у другой операции или кодов для шага меньше (накладная чужая — их нет) — 409 (при нехватке — ещё и short).
func (s *Server) createMarkingImporterOperation(kind string) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2<<20)
		var input struct {
			ShipmentID int64                            `json:"shipmentId"`
			Items      []repository.MarkingShipmentItem `json:"items"`
			RequestKey *string                          `json:"requestKey"`
		}
		if c.ShouldBindJSON(&input) != nil {
			badRequest(c, "Не удалось прочитать операцию", "items")
			return
		}
		operation, created, err := s.marking.CreateImporterOperation(c.Request.Context(), currentUser(c).ID, kind, input.ShipmentID, input.RequestKey, input.Items)
		if err != nil {
			shipmentError(c, err, "Заказ не найден")
			return
		}
		code := http.StatusOK
		if created {
			code = http.StatusCreated
		}
		c.JSON(code, operation)
	}
}

// markingImporterOperationByKey — операция kind импортёра с ключом запроса :key, 200 и тот же JSON, что у создания;
// ключ не по формату — 400, такой операции у импортёра нет — 404.
func (s *Server) markingImporterOperationByKey(kind string) gin.HandlerFunc {
	return func(c *gin.Context) {
		operation, err := s.marking.ImporterOperationByKey(c.Request.Context(), currentUser(c).ID, kind, c.Param("key"))
		if err != nil {
			shipmentError(c, err, "Операция не найдена")
			return
		}
		c.JSON(http.StatusOK, operation)
	}
}
