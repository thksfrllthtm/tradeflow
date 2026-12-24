package httpapi

// Склад кодов клиента и передачи кодов карго (роли — requireRoles на маршрутах): склад, список карго и отправка —
// клиенту (отправка — и сотруднику за клиента, который сам войти не может: markingActor), принять, отклонить, отменить
// приёмку и коробки ждущих строк — логисту, список передач и накладная — обоим (каждому свои).

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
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

// markingActor — от чьего имени запрос к кодам заказов fileIDs (marking.Service.ActingClient): клиент и поставщик — он сам,
// сотрудник — клиент заказов, за которого он действует; нельзя — ошибка для markingError (403, 404 или 400).
func (s *Server) markingActor(c *gin.Context, fileIDs ...int64) (int64, error) {
	user := currentUser(c)
	return s.marking.ActingClient(c.Request.Context(), user.ID, user.Role, fileIDs)
}

// sendMarkingShipment — ответ 200 с передачей; сотруднику — только позиции заказов fileIDs (marking.OrderShipment).
func sendMarkingShipment(c *gin.Context, shipment repository.MarkingShipment, fileIDs []int64) {
	if !markingClient(c) {
		var err error
		if shipment, err = marking.OrderShipment(shipment, fileIDs); err != nil {
			markingError(c, err)
			return
		}
	}
	c.JSON(http.StatusOK, shipment)
}

// shipmentFiles — id заказов позиций items.
func shipmentFiles(items []repository.MarkingShipmentItem) []int64 {
	ids := make([]int64, len(items))
	for i, item := range items {
		ids[i] = item.FileID
	}
	return ids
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
// уже созданная передача. Сотрудник отправляет от имени клиента всех заказов items (markingActor; нельзя — 403). Ошибка
// проверки, неверный requestKey, не тот карго или заказы разных клиентов — 400, заказа нет или чужой — 404,
// заказ не открыт клиенту, ключ уже у другой передачи или кодов на складе меньше — 409 (при нехватке — ещё и short:
// [{"fileId","sourceRow","stock"}] по позициям, которым не хватило). {"direct":true} вместо cargoId — импортёр (другим — 403) передаёт
// коды без логистики, сразу в свою приёмку.
func (s *Server) createMarkingShipment(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2<<20)
	var input struct {
		CargoID    int64                            `json:"cargoId"`
		Direct     bool                             `json:"direct"`
		Items      []repository.MarkingShipmentItem `json:"items"`
		RequestKey *string                          `json:"requestKey"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать передачу", "items")
		return
	}
	if user := currentUser(c); input.Direct {
		if user.Role != repository.RoleImporter {
			c.JSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Отправить без логистики может только импортёр"}})
			return
		}
		input.CargoID = user.ID
	}
	clientID, err := s.markingActor(c, shipmentFiles(input.Items)...)
	if err != nil {
		shipmentError(c, err, "Заказ не найден")
		return
	}
	shipment, created, err := s.marking.CreateShipment(c.Request.Context(), clientID, input.CargoID, input.Direct, input.RequestKey, input.Items)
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

// addMarkingShipmentItems — JSON {"items":[{"fileId":1,"sourceRow":5,"count":300}]}: отправитель досылает коды строк в
// свою накладную :id, пока она ждёт приёмки; ответ 200 — накладная (сотруднику за клиента — только строки этих заказов;
// нельзя — 403). Неверное тело, ошибка проверки — 400, заказа или
// накладной нет или они чужие — 404, заказ не открыт, накладная или строка в ней уже решена, кодов на складе меньше —
// 409 (при нехватке — ещё и short, как у отправки).
func (s *Server) addMarkingShipmentItems(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2<<20)
	var input struct {
		Items []repository.MarkingShipmentItem `json:"items"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать строки", "items")
		return
	}
	files := shipmentFiles(input.Items)
	clientID, err := s.markingActor(c, files...)
	if err != nil {
		shipmentError(c, err, "Накладная или заказ не найдены")
		return
	}
	shipment, err := s.marking.AddShipmentItems(c.Request.Context(), id, clientID, input.Items)
	if err != nil {
		shipmentError(c, err, "Накладная или заказ не найдены")
		return
	}
	sendMarkingShipment(c, shipment, files)
}

// recallMarkingShipmentRows — JSON {"rows":[{"fileId":1,"sourceRow":5}]}: отправитель убирает ждущие строки из своей
// накладной :id, их коды — снова на складе; ответ 200 — накладная, а если строк не осталось и накладная удалена — 204
// без тела. Сотрудник — за клиента заказов rows (markingActor; нельзя — 403), ответ — только строки этих заказов. Неверное
// тело, rows пуст или строки нет в накладной — 400, нет или чужая — 404, строка или накладная уже решена — 409.
func (s *Server) recallMarkingShipmentRows(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2<<20)
	var input struct {
		Rows []repository.MarkingShipmentRow `json:"rows"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать строки", "rows")
		return
	}
	files := make([]int64, len(input.Rows))
	for i, row := range input.Rows {
		files[i] = row.FileID
	}
	clientID, err := s.markingActor(c, files...)
	if err != nil {
		shipmentError(c, err, "Накладная не найдена")
		return
	}
	shipment, deleted, err := s.marking.RecallShipmentRows(c.Request.Context(), id, clientID, input.Rows)
	switch {
	case err != nil:
		shipmentError(c, err, "Накладная не найдена")
	case deleted:
		c.Status(http.StatusNoContent)
		c.Writer.WriteHeaderNow() // сразу, а не после журнала действий (recordAction)
	default:
		sendMarkingShipment(c, shipment, files)
	}
}

// markingShipmentByKey — передача клиента с ключом запроса :key, 200 и тот же JSON, что у отправки: так страница после
// обрыва связи узнаёт, создана ли передача (ответ — после идущей отправки этого клиента). Ключ не по формату — 400,
// у клиента такой передачи нет — 404. Сотруднику обязателен ?fileId= — заказ передачи: ищется передача его клиента
// (markingActor; нельзя — 403), в которой этот заказ есть; ответ — только его строки.
func (s *Server) markingShipmentByKey(c *gin.Context) {
	var files []int64
	if !markingClient(c) {
		id, err := strconv.ParseInt(c.Query("fileId"), 10, 64)
		if err != nil || id <= 0 {
			badRequest(c, "Укажите заказ", "fileId")
			return
		}
		files = []int64{id}
	}
	clientID, err := s.markingActor(c, files...)
	if err != nil {
		shipmentError(c, err, "Заказ не найден")
		return
	}
	shipment, err := s.marking.ShipmentByKey(c.Request.Context(), clientID, c.Param("key"))
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	if files != nil {
		if shipment, err = marking.OrderShipment(shipment, files); err == nil && shipment.CodeCount == 0 {
			err = repository.ErrNotFound // передача клиента есть, но не этого заказа
		}
		if err != nil {
			shipmentError(c, err, "Передача не найдена")
			return
		}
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

// markingFileShipments — {"shipments":[…]}: передачи со строками заказа :id (в items — только они), новые сверху, только
// чтение: администратору — всегда, другому сотруднику — передачи клиента, за которого он действует (markingActor; нельзя —
// 403). Заказа нет или чужой — 404.
func (s *Server) markingFileShipments(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	var clientID int64 // администратору — все
	if !currentUser(c).IsAdmin() {
		var err error
		if clientID, err = s.markingActor(c, id); err != nil {
			shipmentError(c, err, "Заказ не найден")
			return
		}
	}
	shipments, err := s.marking.FileShipments(c.Request.Context(), id, clientID)
	if err != nil {
		shipmentError(c, err, "Заказ не найден")
		return
	}
	c.JSON(http.StatusOK, gin.H{"shipments": shipments})
}

// acceptMarkingShipment — JSON {"rows":[{"fileId":1,"sourceRow":5,"count":300,"missingBoxes":["15271-010-004"]}],
// "note":"…"} (необязателен; нет тела или rows пуст — все ещё ждущие строки; count — сколько кодов строки видел карго,
// необязателен): карго принимает строки передачи; missingBoxes — коробки строки, которые не приехали: их коды
// возвращаются на склад клиента, note тогда обязательна; ответ — передача. Неверное тело, нет причины, строки или
// коробки нет в передаче, не приехали все коробки строки — 400, нет или чужая — 404, передача или строка уже решена или
// количество строки изменилось — 409.
func (s *Server) acceptMarkingShipment(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2<<20)
	var input struct {
		Rows []marking.AcceptRow `json:"rows"`
		Note string              `json:"note"`
	}
	if err := c.ShouldBindJSON(&input); err != nil && !errors.Is(err, io.EOF) {
		badRequest(c, "Не удалось прочитать строки", "rows")
		return
	}
	shipment, err := s.marking.AcceptShipment(c.Request.Context(), id, currentUser(c).ID, input.Rows, input.Note)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.JSON(http.StatusOK, shipment)
}

// rejectMarkingShipment — JSON {"note":"…","rows":[{"fileId":1,"sourceRow":5,"count":300}]} (rows необязателен, пуст —
// все ещё ждущие строки; count — как у acceptMarkingShipment): карго отклоняет строки передачи с причиной, их коды
// возвращаются на склад клиента; ответ — передача. Нет причины, неверное тело или строки нет в передаче — 400, нет или
// чужая — 404, передача или строка уже решена или количество строки изменилось — 409.
func (s *Server) rejectMarkingShipment(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2<<20)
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

// undoMarkingShipmentRows — JSON {"rows":[{"fileId":1,"sourceRow":5}]}: карго отменяет ошибочную приёмку строк передачи
// :id — они снова ждут приёмки; ответ — передача. Неверное тело, rows пуст или строки нет в передаче — 400, нет или
// чужая — 404, строка не принята или её коды уже отправлены импортёру — 409.
func (s *Server) undoMarkingShipmentRows(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2<<20)
	var input struct {
		Rows []repository.MarkingShipmentRow `json:"rows"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать строки", "rows")
		return
	}
	shipment, err := s.marking.UndoShipmentRows(c.Request.Context(), id, currentUser(c).ID, input.Rows)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.JSON(http.StatusOK, shipment)
}

// markingShipmentBoxes — {"rows":[{"fileId","sourceRow","boxes":[{"code":"15271-010-001","count":12}]}]}: карго —
// коробки ждущих строк передачи :id (boxes пуст — у строки нет кода коробки); нет или чужая — 404.
func (s *Server) markingShipmentBoxes(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	rows, err := s.marking.ShipmentBoxes(c.Request.Context(), id, currentUser(c).ID)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.JSON(http.StatusOK, gin.H{"rows": rows})
}

// markingShipmentWaybill — накладная передачи файлом Excel («Накладная <id>.xlsx», запасное имя waybill-<id>.xlsx):
// отправителю и логистике, любой статус; администратору — любая, другому сотруднику — если действует за отправителя по всем
// её заказам (marking.Service.WaybillUser; нельзя — 403); нет или чужая — 404.
func (s *Server) markingShipmentWaybill(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	user := currentUser(c)
	viewer, err := s.marking.WaybillUser(c.Request.Context(), id, user.ID, user.Role)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	body, name, err := s.marking.ShipmentWaybillXLSX(c.Request.Context(), id, viewer)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	sendCodesXLSX(c, body, name, fmt.Sprintf("waybill-%d.xlsx", id), nil)
}
