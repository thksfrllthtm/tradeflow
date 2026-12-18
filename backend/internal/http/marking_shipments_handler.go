package httpapi

// Склад кодов клиента и передачи кодов карго (роли — requireRoles на маршрутах): склад, список карго и отправка —
// клиенту, принять, отклонить и выгрузить коды — карго, список передач — обоим (каждому свои).

import (
	"errors"
	"fmt"
	"io"
	"net/http"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/gin-gonic/gin"
)

// shipmentError — как markingError, но нет записи — 404 с missing (заказ или передача).
func shipmentError(c *gin.Context, err error, missing string) {
	if service.IsNotFound(err) {
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": missing}})
		return
	}
	markingError(c, err)
}

// markingStock — склад клиента: {"rows":[…]} по строке на строку его открытых заказов с кодами.
func (s *Server) markingStock(c *gin.Context) {
	rows, err := s.marking.Stock(c.Request.Context(), currentUser(c).ID)
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"rows": rows})
}

// markingCargos — {"cargos":[{"id","name"}]}: кому клиент может отправить коды.
func (s *Server) markingCargos(c *gin.Context) {
	cargos, err := s.marking.Cargos(c.Request.Context())
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"cargos": cargos})
}

// createMarkingShipment — JSON {"cargoId":7,"items":[{"fileId":1,"sourceRow":5,"count":300}],"requestKey":"…"}:
// передача кодов карго, ответ 201 — передача; повтор с тем же requestKey (необязателен) и тем же содержимым — 200 и
// уже созданная передача. Ошибка проверки, неверный requestKey или не тот карго — 400, заказа нет или чужой — 404,
// заказ не открыт клиенту, ключ уже у другой передачи или кодов на складе меньше — 409 (при нехватке — ещё и short:
// [{"fileId","sourceRow","stock"}] по позициям, которым не хватило).
func (s *Server) createMarkingShipment(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2<<20)
	var input struct {
		CargoID    int64                            `json:"cargoId"`
		Items      []repository.MarkingShipmentItem `json:"items"`
		RequestKey *string                          `json:"requestKey"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать передачу", "items")
		return
	}
	shipment, created, err := s.marking.CreateShipment(c.Request.Context(), currentUser(c).ID, input.CargoID, input.RequestKey, input.Items)
	if err != nil {
		shipmentError(c, err, "Заказ не найден")
		return
	}
	code := http.StatusOK
	if created {
		code = http.StatusCreated
	}
	c.JSON(code, shipment)
}

// markingShipmentByKey — передача клиента с ключом запроса :key, 200 и тот же JSON, что у отправки: так страница после
// обрыва связи узнаёт, создана ли передача (ответ — после идущей отправки этого клиента). Ключ не по формату — 400,
// у клиента такой передачи нет — 404.
func (s *Server) markingShipmentByKey(c *gin.Context) {
	shipment, err := s.marking.ShipmentByKey(c.Request.Context(), currentUser(c).ID, c.Param("key"))
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.JSON(http.StatusOK, shipment)
}

// listMarkingShipments — {"shipments":[…]}: клиенту — его передачи, карго — адресованные ему; новые сверху.
func (s *Server) listMarkingShipments(c *gin.Context) {
	user := currentUser(c)
	shipments, err := s.marking.Shipments(c.Request.Context(), user.ID, user.Role == repository.RoleCargo)
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"shipments": shipments})
}

// acceptMarkingShipment — JSON {"rows":[{"fileId":1,"sourceRow":5}]} (необязателен; нет тела или rows пуст — все ещё
// ждущие строки): карго принимает строки передачи; ответ — передача. Неверное тело или строки нет в передаче — 400, нет
// или чужая — 404, передача или строка уже решена — 409.
func (s *Server) acceptMarkingShipment(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var input struct {
		Rows []repository.MarkingShipmentRow `json:"rows"`
	}
	if err := c.ShouldBindJSON(&input); err != nil && !errors.Is(err, io.EOF) {
		badRequest(c, "Не удалось прочитать строки", "rows")
		return
	}
	shipment, err := s.marking.AcceptShipment(c.Request.Context(), id, currentUser(c).ID, input.Rows)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.JSON(http.StatusOK, shipment)
}

// rejectMarkingShipment — JSON {"note":"…","rows":[{"fileId":1,"sourceRow":5}]} (rows необязателен, пуст — все ещё
// ждущие строки): карго отклоняет строки передачи с причиной, их коды возвращаются на склад клиента; ответ — передача.
// Нет причины, неверное тело или строки нет в передаче — 400, нет или чужая — 404, передача или строка уже решена — 409.
func (s *Server) rejectMarkingShipment(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var input struct {
		Note string                          `json:"note"`
		Rows []repository.MarkingShipmentRow `json:"rows"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать причину", "note")
		return
	}
	shipment, err := s.marking.RejectShipment(c.Request.Context(), id, currentUser(c).ID, input.Rows, input.Note)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.JSON(http.StatusOK, shipment)
}

// markingShipmentCodes — коды принятых строк передачи файлом CSV (marking-codes-<id>.csv); нет или чужая — 404, ни одной
// принятой строки — 409. Коды в журнал не пишутся.
func (s *Server) markingShipmentCodes(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	body, err := s.marking.ShipmentCodesCSV(c.Request.Context(), id, currentUser(c).ID)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="marking-codes-%d.csv"`, id))
	c.Data(http.StatusOK, "text/csv; charset=utf-8", body)
}

// markingShipmentWaybill — накладная передачи файлом Excel («Накладная <id>.xlsx», запасное имя waybill-<id>.xlsx):
// отправителю и логистике, любой статус; нет или чужая — 404.
func (s *Server) markingShipmentWaybill(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	body, name, err := s.marking.ShipmentWaybillXLSX(c.Request.Context(), id, currentUser(c).ID)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	sendCodesXLSX(c, body, name, fmt.Sprintf("waybill-%d.xlsx", id), nil)
}
