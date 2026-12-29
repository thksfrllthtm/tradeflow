package httpapi

// Склад импортёра: ввод кодов в оборот (имитация: отметка и данные декларации, без ISMET) и передача введённых
// клиенту с данными акта — импортёру, каждому — его склад и его операции, а за отключённого — администратору
// (actingImporter на маршрутах). Страница
// «Приёмка» делает это по накладным от логиста.

import (
	"encoding/json"
	"net/http"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
	"github.com/gin-gonic/gin"
)

// markingImporterStock — склад импортёра: {"rows":[…]} по строке на строку заказов с кодами в принятых им передачах.
func (s *Server) markingImporterStock(c *gin.Context) {
	rows, err := s.marking.ImporterStock(c.Request.Context(), markingImporter(c))
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"rows": rows})
}

// createMarkingImporterOperation — операция kind: JSON {"shipmentId":7,"items":[{"fileId":1,"sourceRow":5,"count":300}],"requestKey":"…",
// "details":{"declaration":{"number":"55403/241226/0012345","registeredAt":"2026-12-24","customsCode":"55403","decisionCode":"10",
// "decidedAt":"2026-12-24T15:30","exportCountry":"CN","packageCode":""},"document":{"kind":"Декларация","number":"…","issuedAt":"2026-01-15"},
// "goods":[{"fileId":1,"sourceRow":5,"sizes":"36–37","tnved":"6403911100","declarationItem":1,"originCountry":"CN"}]}}:
// details обязательны; выше — ввода в оборот (marking.CirculationDetails), у передачи клиенту — акт (marking.HandoverDetails):
// {"sellerBin":"123456789012","operationType":"Реализация","paperNumber":"","paperDate":"","buyers":[{"clientId":5,"bin":"987654321098"}]},
// buyers — все клиенты заказов из items, в ответе у каждого ещё name; передать строки клиента заказа другому —
// {"clientId":7,"orderClientId":5,"bin":"…"}: clientId — кому (действующий клиент со входом, иначе 400), orderClientId — чьи строки;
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
			Details    json.RawMessage                  `json:"details"` // разбирается по kind
		}
		err := c.ShouldBindJSON(&input)
		var details *marking.CirculationDetails
		var act *marking.HandoverDetails
		if err == nil && len(input.Details) > 0 { // null — nil
			if kind == repository.MarkingOperationHandover {
				err = json.Unmarshal(input.Details, &act)
			} else {
				err = json.Unmarshal(input.Details, &details)
			}
		}
		if err != nil {
			badRequest(c, "Не удалось прочитать операцию", "items")
			return
		}
		operation, created, err := s.marking.CreateImporterOperation(c.Request.Context(), markingImporter(c), kind, input.ShipmentID, input.RequestKey, input.Items, details, act)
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
		operation, err := s.marking.ImporterOperationByKey(c.Request.Context(), markingImporter(c), kind, c.Param("key"))
		if err != nil {
			shipmentError(c, err, "Операция не найдена")
			return
		}
		c.JSON(http.StatusOK, operation)
	}
}
