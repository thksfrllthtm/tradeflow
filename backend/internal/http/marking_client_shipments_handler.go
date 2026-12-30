package httpapi

// Накладные импортёра клиенту (роли — на маршрутах): список — клиенту адресованные ему, импортёру отправленные им;
// принять, отклонить, отменить приёмку, строки с фото и коробки — клиенту, отозвать — импортёру. Список отправленных и отзыв — ещё
// администратору за отключённого импортёра (actingImporter).

import (
	"net/http"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/gin-gonic/gin"
)

// listMarkingClientShipments — {"shipments":[…]}: клиенту — адресованные ему, импортёру — отправленные им, администратору —
// отправленные отключённым импортёром ?importer=<id> (actingImporter на маршруте); новые сверху.
func (s *Server) listMarkingClientShipments(c *gin.Context) {
	user := currentUser(c)
	id, sent := user.ID, false
	if user.Role != repository.RoleClient {
		id, sent = markingImporter(c), true
	}
	shipments, err := s.marking.ClientShipments(c.Request.Context(), id, sent)
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"shipments": shipments})
}

// markingClientShipmentBoxes — коробки ждущей приёмки накладной :id клиенту, как markingImporterShipmentBoxes.
func (s *Server) markingClientShipmentBoxes(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	rows, err := s.marking.ClientShipmentBoxes(c.Request.Context(), id, currentUser(c).ID)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.JSON(http.StatusOK, gin.H{"rows": rows})
}

// markingClientShipmentRows — строки накладной :id клиенту (shipmentRows).
func (s *Server) markingClientShipmentRows(c *gin.Context) {
	shipmentRows(c, currentUser(c).ID, s.marking.ClientShipmentRows)
}

// markingClientShipmentPhoto — фото строки накладной :id клиенту (shipmentPhoto).
func (s *Server) markingClientShipmentPhoto(c *gin.Context) {
	shipmentPhoto(c, currentUser(c).ID, s.marking.ClientShipmentPhoto)
}

// acceptMarkingClientShipment — клиент принимает накладную :id; тело, ответ и ошибки — как у
// acceptMarkingImporterShipment, коды недостачи возвращаются импортёру.
func (s *Server) acceptMarkingClientShipment(c *gin.Context) {
	id, input, ok := bindShipmentAcceptance(c)
	if !ok {
		return
	}
	shipment, err := s.marking.AcceptClientShipment(c.Request.Context(), id, currentUser(c).ID, input.Count, input.Missing, input.Note)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.JSON(http.StatusOK, shipment)
}

// rejectMarkingClientShipment — клиент отклоняет накладную :id с причиной; тело, ответ и ошибки — как у
// rejectMarkingImporterShipment, коды возвращаются импортёру.
func (s *Server) rejectMarkingClientShipment(c *gin.Context) {
	id, input, ok := bindShipmentRejection(c)
	if !ok {
		return
	}
	shipment, err := s.marking.RejectClientShipment(c.Request.Context(), id, currentUser(c).ID, input.Count, input.Note)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.JSON(http.StatusOK, shipment)
}

// undoMarkingClientShipment — клиент отменяет ошибочную приёмку накладной :id целиком (тела нет): она снова ждёт его решения;
// ответ — накладная. Нет или чужая — 404; не принята, принята с недостачей или импортёра больше нет — 409.
func (s *Server) undoMarkingClientShipment(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	shipment, err := s.marking.UndoClientShipment(c.Request.Context(), id, currentUser(c).ID)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.JSON(http.StatusOK, shipment)
}

// recallMarkingClientShipment — импортёр отзывает свою ждущую накладную :id целиком (тела нет): накладная удаляется,
// коды снова у него в обороте; ответ — 204 без тела. Нет или чужая — 404, клиент уже решил — 409. Администратор так
// отзывает накладную отключённого импортёра ?importer=<id> (actingImporter) — любую ждущую, и по заказу клиента.
func (s *Server) recallMarkingClientShipment(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	if err := s.marking.RecallClientShipment(c.Request.Context(), id, markingImporter(c), currentUser(c).IsAdmin()); err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.Status(http.StatusNoContent)
	c.Writer.WriteHeaderNow() // сразу, а не после журнала действий (recordAction)
}
