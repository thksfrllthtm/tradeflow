package httpapi

// Склад карго и передачи кодов импортёру (роли — requireRoles на маршрутах): склад, список импортёров, отправка,
// возврат ждущих строк и передача по ключу — логисту, принять, отклонить, отменить приёмку, строки с фото, коробки и список
// передач — импортёру (адресованные ему).

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strconv"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
	"github.com/gin-gonic/gin"
)

// markingCargoStock — склад карго: {"rows":[…]} по строке на строку заказов с кодами в принятых им передачах.
func (s *Server) markingCargoStock(c *gin.Context) {
	rows, err := s.marking.CargoStock(c.Request.Context(), currentUser(c).ID)
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"rows": rows})
}

// markingImporters — {"importers":[{"id","name"}]}: кому карго может отправить коды и кого поставщик или клиент выбирает импортёром заказа.
func (s *Server) markingImporters(c *gin.Context) {
	importers, err := s.marking.Importers(c.Request.Context())
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"importers": importers})
}

// createMarkingImporterShipment — JSON {"importerId":2,"items":[{"fileId":1,"sourceRow":5,"count":300}],"requestKey":"…"}:
// передача кодов импортёру, ответ 201 — передача; повтор с тем же requestKey и тем же содержимым — 200 и уже созданная.
// Ошибка проверки, неверный requestKey или не тот импортёр — 400, ключ уже у другой передачи или кодов у карго
// меньше — 409 (при нехватке — ещё и short, как у createMarkingShipment).
func (s *Server) createMarkingImporterShipment(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2<<20)
	var input struct {
		ImporterID int64                            `json:"importerId"`
		Items      []repository.MarkingShipmentItem `json:"items"`
		RequestKey *string                          `json:"requestKey"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать передачу", "items")
		return
	}
	shipment, created, err := s.marking.CreateImporterShipment(c.Request.Context(), currentUser(c).ID, input.ImporterID, input.RequestKey, input.Items)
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

// markingImporterShipmentByKey — передача карго с ключом запроса :key, 200 и тот же JSON, что у отправки; ключ не по
// формату — 400, у карго такой передачи нет — 404.
func (s *Server) markingImporterShipmentByKey(c *gin.Context) {
	shipment, err := s.marking.ImporterShipmentByKey(c.Request.Context(), currentUser(c).ID, c.Param("key"))
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.JSON(http.StatusOK, shipment)
}

// listMarkingImporterShipments — {"shipments":[…]}: импортёру — адресованные ему (actingImporter); новые
// сверху. У каждой — progress: по строкам принятой, сколько её кодов в обороте и у клиента, клиент заказа и его
// ИИН/БИН (не принята — []), и importerBin — ИИН/БИН самого импортёра (нет — поля нет): оба — из его последних актов,
// подставить в следующий.
func (s *Server) listMarkingImporterShipments(c *gin.Context) {
	shipments, err := s.marking.ImporterShipments(c.Request.Context(), markingImporter(c))
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"shipments": shipments})
}

// recallMarkingImporterShipmentRows — JSON {"rows":[{"fileId":1,"sourceRow":5}]}: карго возвращает себе строки из всех
// своих передач импортёрам, ещё ждущих приёмки (передача без строк удаляется); ответ — 204 без тела. Неверное тело или
// rows пуст — 400, хоть у одной строки ждущих кодов у импортёра нет — 409.
func (s *Server) recallMarkingImporterShipmentRows(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2<<20)
	var input struct {
		Rows []repository.MarkingShipmentRow `json:"rows"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать строки", "rows")
		return
	}
	if err := s.marking.RecallImporterRows(c.Request.Context(), currentUser(c).ID, input.Rows); err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.Status(http.StatusNoContent)
	c.Writer.WriteHeaderNow() // сразу, а не после журнала действий (recordAction)
}

// markingImporterShipmentBoxes — коробки ждущей приёмки передачи :id импортёру, JSON — как у markingShipmentBoxes; нет
// или чужая — 404.
func (s *Server) markingImporterShipmentBoxes(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	rows, err := s.marking.ImporterShipmentBoxes(c.Request.Context(), id, currentUser(c).ID)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.JSON(http.StatusOK, gin.H{"rows": rows})
}

// markingImporterShipmentRows — строки передачи :id импортёру (shipmentRows), у каждой — ещё поля правила "rule":
// {"tnved":"36–37: 6403911100","document":"Декларация …","parts":{"kind":"Декларация","number":"…","from":"2026-01-15","to":""}};
// parts нет — документа с таким текстом в правиле нет.
func (s *Server) markingImporterShipmentRows(c *gin.Context) {
	shipmentRows(c, markingImporter(c), s.marking.ImporterShipmentRows)
}

// markingImporterShipmentPhoto — фото строки передачи :id импортёру (shipmentPhoto).
func (s *Server) markingImporterShipmentPhoto(c *gin.Context) {
	shipmentPhoto(c, markingImporter(c), s.marking.ImporterShipmentPhoto)
}

// shipmentRows — строки накладной :id её получателю userID, в любом состоянии: {"fields":[{"key","title"}],"rows":[{"fileId":1,
// "sourceRow":5,"cells":{"brand":"…"},"boxCode":"15274-001","photo":"data:image/jpeg;base64,…"}]} — только строки
// накладной; удалённых из заказа нет, boxCode и photo могут быть пустыми. Нет или чужая — 404.
func shipmentRows(c *gin.Context, userID int64, rows func(ctx context.Context, id, userID int64) (*marking.ShipmentTable, error)) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	table, err := rows(c.Request.Context(), id, userID)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.JSON(http.StatusOK, table)
}

// shipmentPhoto — фото строки :row заказа :file из накладной :id её получателю userID, ответ — как у markingFilePhoto. Накладной
// нет, она чужая, строки в ней нет или у строки нет фото — 404.
func shipmentPhoto(c *gin.Context, userID int64, photo func(ctx context.Context, id, userID, fileID int64, sourceRow int) ([]byte, error)) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	file, err := strconv.ParseInt(c.Param("file"), 10, 64)
	if err != nil || file <= 0 {
		badRequest(c, "Неверный идентификатор", "file")
		return
	}
	row, err := strconv.Atoi(c.Param("row"))
	if err != nil || row <= 0 {
		badRequest(c, "Неверный номер строки", "row")
		return
	}
	data, err := photo(c.Request.Context(), id, userID, file, row)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	sendMarkingPhoto(c, data)
}

// shipmentDecision — тело решения по передаче, которую решают целиком (импортёру, клиенту): Count — сколько кодов в ней
// видел получатель (0 — не сверять), Missing — что не приехало (только приёмка), Note — причина.
type shipmentDecision struct {
	Count   int                                 `json:"count"`
	Missing []repository.MarkingShipmentMissing `json:"missing"`
	Note    string                              `json:"note"`
}

// bindShipmentAcceptance — :id и тело приёмки (нет тела — принять всё); не читается — ответ 400 и ok false.
func bindShipmentAcceptance(c *gin.Context) (id int64, input shipmentDecision, ok bool) {
	if id, ok = nctID(c); !ok {
		return id, input, false
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2<<20)
	if err := c.ShouldBindJSON(&input); err != nil && !errors.Is(err, io.EOF) {
		badRequest(c, "Не удалось прочитать недостачу", "missing")
		return id, input, false
	}
	return id, input, true
}

// bindShipmentRejection — :id и тело отказа (note, count); не читается — ответ 400 и ok false.
func bindShipmentRejection(c *gin.Context) (id int64, input shipmentDecision, ok bool) {
	if id, ok = nctID(c); !ok {
		return id, input, false
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать причину", "note")
		return id, input, false
	}
	return id, input, true
}

// acceptMarkingImporterShipment — JSON {"count":300,"missing":[{"fileId":1,"sourceRow":5,"boxes":["15271-010-004"]}],
// "note":"…"} (необязателен; нет тела — принять всё): импортёр принимает передачу; count — сколько кодов в ней он видел
// (необязателен), missing — что не приехало (boxes пуст — вся строка): их коды возвращаются карго, note тогда
// обязательна; ответ — передача. Неверное тело, нет причины, коробки нет в передаче, не приехало ничего — 400, нет или
// чужая — 404, уже решена или количество кодов изменилось — 409.
func (s *Server) acceptMarkingImporterShipment(c *gin.Context) {
	id, input, ok := bindShipmentAcceptance(c)
	if !ok {
		return
	}
	shipment, err := s.marking.AcceptImporterShipment(c.Request.Context(), id, currentUser(c).ID, input.Count, input.Missing, input.Note)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.JSON(http.StatusOK, shipment)
}

// undoMarkingImporterShipment — импортёр отменяет ошибочную приёмку передачи :id целиком (тела нет): она снова ждёт
// решения; ответ — передача. Нет или чужая — 404; не принята, принята с недостачей, коды уже в обороте или логиста больше
// нет — 409. Передача без логистики удаляется, её коды снова у заказа — 204 без тела.
func (s *Server) undoMarkingImporterShipment(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	shipment, deleted, err := s.marking.UndoImporterShipment(c.Request.Context(), id, currentUser(c).ID)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	if deleted {
		c.Status(http.StatusNoContent)
		c.Writer.WriteHeaderNow() // сразу, а не после журнала действий (recordAction)
		return
	}
	c.JSON(http.StatusOK, shipment)
}

// rejectMarkingImporterShipment — JSON {"note":"…","count":300} (count необязателен, как у
// acceptMarkingImporterShipment): импортёр отклоняет передачу с причиной, коды возвращаются карго; ответ — передача. Нет
// причины — 400, нет или чужая — 404, уже решена или количество кодов изменилось — 409.
func (s *Server) rejectMarkingImporterShipment(c *gin.Context) {
	id, input, ok := bindShipmentRejection(c)
	if !ok {
		return
	}
	shipment, err := s.marking.RejectImporterShipment(c.Request.Context(), id, currentUser(c).ID, input.Count, input.Note)
	if err != nil {
		shipmentError(c, err, "Передача не найдена")
		return
	}
	c.JSON(http.StatusOK, shipment)
}
