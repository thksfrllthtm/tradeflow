package httpapi

// Маркировки (администратор, импортер, модератор и клиент — requireMarking на маршрутах; доступ к файлу —
// requireMarkingFile; клиенту — без полей правила и «Наименования»; настройки ИИ и правило маркировок — только администратор):
// загруженные файлы (Excel поставщика → строки в порядке столбцов m-ark.asia), проверка, отправка на модерацию и
// возврат, переключатели и выбор моделей ИИ, правило маркировок.

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
	"github.com/gin-gonic/gin"
)

const markingMaxFileBytes = 200 << 20

// markingError — ошибка пользователя 400, нет файла 404, лист сменили или запись удалила бы коды, переданные карго
// (смена статуса строки, удаление строки или заказа, смена листа), — 409, остальное — 500. Списки значений:
// поле не список и неверное значение — 400, нет среди добавленных — 404, встроенное, дубль, значение в правиле,
// потолок добавленных — 409.
func markingError(c *gin.Context, err error) {
	var validation *service.ValidationError
	var conflict *marking.ConflictError
	switch {
	case errors.As(err, &validation):
		badRequest(c, validation.Message, validation.Field)
	case errors.As(err, &conflict):
		body := gin.H{"message": conflict.Message}
		if conflict.Short != nil {
			body["short"] = conflict.Short
		}
		c.JSON(http.StatusConflict, gin.H{"error": body})
	case errors.Is(err, repository.ErrMarkingCodesShipped):
		c.JSON(http.StatusConflict, gin.H{"error": gin.H{"message": marking.ShippedRowsMessage}})
	case errors.Is(err, marking.ErrOptionField):
		badRequest(c, err.Error(), "field")
	case errors.Is(err, marking.ErrOptionValue):
		badRequest(c, err.Error(), "value")
	case errors.Is(err, marking.ErrOptionNotFound):
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": err.Error()}})
	case errors.Is(err, marking.ErrOptionBuiltin), errors.Is(err, marking.ErrOptionExists), errors.Is(err, marking.ErrOptionInRule),
		errors.Is(err, marking.ErrOptionLast), errors.Is(err, marking.ErrOptionLimit):
		c.JSON(http.StatusConflict, gin.H{"error": gin.H{"message": err.Error()}})
	case service.IsNotFound(err):
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "Файл не найден"}})
	default:
		internalError(c)
	}
}

// markingClient — запрос клиента или поставщика (repository.OrderAuthorRole): им не отдаются поля правила маркировок
// и «Наименование», а коды строк — только после «Открыть клиенту».
func markingClient(c *gin.Context) bool { return repository.OrderAuthorRole(currentUser(c).Role) }

// markingView — ответ «файл» (marking.FileView); клиенту — без полей правила и «Наименования», а маркировки — только
// открытые ему (marking.ClientView).
func markingView(c *gin.Context, code int, view *marking.FileView) {
	if markingClient(c) {
		marking.ClientView(view)
	}
	c.JSON(code, view)
}

func (s *Server) listMarkingFiles(c *gin.Context) {
	items, err := s.marking.Files(c.Request.Context(), estimateScope(c), currentUser(c).Role)
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, items)
}

// markingClients — [{"id","name"}]: из кого выбирают клиента заказа.
func (s *Server) markingClients(c *gin.Context) {
	clients, err := s.marking.Clients(c.Request.Context())
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, clients)
}

// createMarkingFile — multipart: file (.xlsx/.xls до markingMaxFileBytes), необязательный sheet, clientId — клиент
// заказа (обязателен всем, кроме клиента: у него — он сам; проверяет marking.Service.CreateFile до разбора).
func (s *Server) createMarkingFile(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, markingMaxFileBytes+(1<<20))
	file, header, err := c.Request.FormFile("file")
	if err != nil {
		badRequest(c, fmt.Sprintf("Выберите файл Excel размером до %d МБ", markingMaxFileBytes>>20), "file")
		return
	}
	defer file.Close()
	if header.Size > markingMaxFileBytes {
		badRequest(c, fmt.Sprintf("Файл больше %d МБ не поддерживается", markingMaxFileBytes>>20), "file")
		return
	}
	if name := strings.ToLower(header.Filename); !strings.HasSuffix(name, ".xlsx") && !strings.HasSuffix(name, ".xls") {
		badRequest(c, "Поддерживаются только файлы Excel .xlsx и .xls", "file")
		return
	}
	// multipart.File — io.ReaderAt: разбор читает его напрямую, в R2 он же пишется потоком, без копии в памяти.
	user := currentUser(c)
	clientID, _ := strconv.ParseInt(c.PostForm("clientId"), 10, 64) // неверное — 0: «Выберите клиента»
	view, err := s.marking.CreateFile(c.Request.Context(), file, header.Size, header.Filename, c.PostForm("sheet"), user.ID, user.Role, clientID)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusCreated, view)
}

func (s *Server) markingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	view, err := s.marking.File(c.Request.Context(), id)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

// saveMarkingFile — JSON {"sheet":"…","rows":[…],"remarks":[…]}: таблица целиком листа sheet (лист файла другой —
// 409); sheet и rows обязательны; remarks нет — замечания не трогаются. Ответ — {"rows":[…],"stale":false} с ячейками
// правила (клиенту — без них: его ячейки и замечания по полям правила не принимаются — и без полученных маркировок:
// сохраняет он только неотправленный заказ, а у того они всегда закрыты); stale — строки изменили после
// проверки, перед отправкой нужна новая.
func (s *Server) saveMarkingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 20<<20)
	var input struct {
		Sheet   *string           `json:"sheet"`
		Rows    *[]marking.Row    `json:"rows"`
		Remarks *[]marking.Remark `json:"remarks"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать таблицу", "rows")
		return
	}
	if input.Sheet == nil {
		badRequest(c, "Не указан лист таблицы", "sheet")
		return
	}
	if input.Rows == nil {
		badRequest(c, "Нет строк таблицы", "rows")
		return
	}
	client := markingClient(c)
	rows, stale, err := s.marking.SaveFile(c.Request.Context(), id, *input.Sheet, *input.Rows, input.Remarks, client)
	if err != nil {
		markingError(c, err)
		return
	}
	if client {
		rows = marking.HideMarks(marking.ClientRows(rows))
	}
	c.JSON(http.StatusOK, gin.H{"rows": rows, "stale": stale})
}

func (s *Server) deleteMarkingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	if err := s.marking.DeleteFile(c.Request.Context(), id); err != nil {
		markingError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) changeMarkingSheet(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var input struct {
		Sheet string `json:"sheet"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать лист", "sheet")
		return
	}
	view, err := s.marking.ChangeSheet(c.Request.Context(), id, input.Sheet)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

func (s *Server) checkMarkingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	result, err := s.marking.CheckFile(c.Request.Context(), id)
	if err != nil {
		markingError(c, err)
		return
	}
	if markingClient(c) {
		result.Remarks = marking.ClientRemarks(result.Remarks)
	}
	c.JSON(http.StatusOK, result)
}

// markingPhotoKinds — «Оценить по фото»: вид обуви по фото всех строк файла.
func (s *Server) markingPhotoKinds(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	view, err := s.marking.PhotoKinds(c.Request.Context(), id)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

// markingPhotoNames — «Наименования по фото»: наименование по фото строк файла с пустым наименованием.
func (s *Server) markingPhotoNames(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	view, err := s.marking.PhotoNames(c.Request.Context(), id)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

// applyMarkingRules — «Заполнить по правилу»: столбцы правила файла; пустые наименования — 400.
func (s *Server) applyMarkingRules(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	view, err := s.marking.ApplyFileRules(c.Request.Context(), id)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

// markingFilePhotos — превью фото строк: {"photos": {"6": "data:image/jpeg;base64,…"}}, ключ — sourceRow; нет фото — {}.
func (s *Server) markingFilePhotos(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	thumbs, err := s.marking.FileThumbs(c.Request.Context(), id)
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"photos": thumbs})
}

// markingFilePhoto — фото строки :row как в Excel (PNG или JPEG); у строки фото нет — 404.
func (s *Server) markingFilePhoto(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	row, err := strconv.Atoi(c.Param("row"))
	if err != nil || row <= 0 {
		badRequest(c, "Неверный номер строки", "row")
		return
	}
	photo, err := s.marking.FilePhoto(c.Request.Context(), id, row)
	if err != nil {
		markingError(c, err)
		return
	}
	if photo == nil {
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "У строки нет фото"}})
		return
	}
	c.Header("Cache-Control", "private, max-age=3600")
	c.Data(http.StatusOK, http.DetectContentType(photo), photo)
}

// setMarkingStages — JSON {"rows":[5,6],"all":false,"stage":"received","note":""}: статус строк заказа (этап 3, выдача
// кодов); ответ — файл. Ошибка проверки — 400, заказ клиента не отправлен или изменился во время записи — 409.
func (s *Server) setMarkingStages(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 256<<10)
	var input struct {
		Rows  []int  `json:"rows"`
		All   bool   `json:"all"`
		Stage string `json:"stage"`
		Note  string `json:"note"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать статусы строк", "rows")
		return
	}
	view, err := s.marking.SetStages(c.Request.Context(), id, input.Rows, input.All, input.Stage, input.Note)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

// openMarkingMarks — открыть клиенту маркировки его заказа: ответ — файл; не у всех строк есть маркировка или отказ —
// 400; заказ не клиента, не на модерации или изменился во время записи — 409.
func (s *Server) openMarkingMarks(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	view, err := s.marking.OpenMarks(c.Request.Context(), id)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

// markingRowCodes — коды маркировки строки :row: {"codes":["01…",…]}; нет кодов или клиенту они ещё не открыты — пустой
// массив.
func (s *Server) markingRowCodes(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	row, err := strconv.Atoi(c.Param("row"))
	if err != nil || row <= 0 {
		badRequest(c, "Неверный номер строки", "row")
		return
	}
	codes, err := s.marking.MarkCodes(c.Request.Context(), id, row, markingClient(c))
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"codes": codes})
}

// submitMarkingFile — владелец (или администратор) отправляет готовый заказ на модерацию: 204; не готов — 400; уже
// отправлен или изменился во время отправки — 409.
func (s *Server) submitMarkingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	if err := s.marking.Submit(c.Request.Context(), id); err != nil {
		markingError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// returnMarkingFile — импортер или администратор возвращает заказ с модерации на доработку: 204; заказ не на
// модерации — 409.
func (s *Server) returnMarkingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	if err := s.marking.Return(c.Request.Context(), id); err != nil {
		markingError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// takeMarkingFile — импортер берёт свободный заказ в работу: 204; заказ уже взят или не на модерации — 409.
func (s *Server) takeMarkingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	if err := s.marking.Take(c.Request.Context(), id, currentUser(c).ID); err != nil {
		markingError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// withdrawMarkingFile — владелец возвращает свой отправленный заказ себе на правку, пока его никто не взял: 204; заказ
// уже взят или не на модерации — 409; нет или чужой — 404.
func (s *Server) withdrawMarkingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	if err := s.marking.Withdraw(c.Request.Context(), id, currentUser(c).ID); err != nil {
		markingError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// releaseMarkingFile — снять закрепление: импортер — своё (чужое — 403), администратор — любое: 204.
func (s *Server) releaseMarkingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	err := s.marking.Release(c.Request.Context(), id, estimateScope(c))
	if errors.Is(err, repository.ErrMarkingNotAssignee) {
		c.JSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Заказ закреплён не за вами", "code": "forbidden"}})
		return
	}
	if err != nil {
		markingError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// assignMarkingFile — JSON {"userId": 12}: администратор закрепляет заказ за импортером: 204; не импортер, нет такого
// сотрудника или заказ импортера — 400.
func (s *Server) assignMarkingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var input struct {
		UserID *int64 `json:"userId"`
	}
	if c.ShouldBindJSON(&input) != nil || input.UserID == nil {
		badRequest(c, "Укажите импортера", "userId")
		return
	}
	if err := s.marking.Assign(c.Request.Context(), id, *input.UserID); err != nil {
		markingError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) markingAI(c *gin.Context) {
	settings, err := s.marking.AISettings(c.Request.Context())
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, settings)
}

func (s *Server) changeMarkingAI(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var input struct {
		FirstEnabled  *bool  `json:"firstEnabled"`
		SecondEnabled *bool  `json:"secondEnabled"`
		FirstModel    string `json:"firstModel"`
		SecondModel   string `json:"secondModel"`
		PhotoEnabled  *bool  `json:"photoEnabled"` // nil — не менять
		PhotoModel    string `json:"photoModel"`
	}
	if c.ShouldBindJSON(&input) != nil || input.FirstEnabled == nil || input.SecondEnabled == nil {
		badRequest(c, "Укажите firstEnabled и secondEnabled", "")
		return
	}
	settings, err := s.marking.SetAISettings(c.Request.Context(), *input.FirstEnabled, *input.SecondEnabled,
		input.FirstModel, input.SecondModel, input.PhotoEnabled, input.PhotoModel, currentUser(c).ID)
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, settings)
}

func (s *Server) markingRules(c *gin.Context) {
	rules, err := s.marking.Rules(c.Request.Context())
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, rules)
}

// changeMarkingRules — тело — правило маркировок целиком; ответ — сохранённое правило.
func (s *Server) changeMarkingRules(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 256<<10)
	var input marking.Rules
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать правило", "rules")
		return
	}
	rules, err := s.marking.SaveRules(c.Request.Context(), input, currentUser(c).ID)
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, rules)
}

// markingOptionInput — тело POST/PUT /api/marking/options.
type markingOptionInput struct {
	Field string `json:"field"`
	Value string `json:"value"`
	To    string `json:"to"`
}

// markingOptionBody — тело запроса со списком значений; не читается — 400 и false.
func markingOptionBody(c *gin.Context) (markingOptionInput, bool) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var input markingOptionInput
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать значение", "value")
		return input, false
	}
	return input, true
}

// markingOptions — ответ {"field","options","added"} (added — всегда массив) и, если value не пусто, "value".
func markingOptions(c *gin.Context, field marking.Field, value string) {
	added := field.Added
	if added == nil {
		added = []string{}
	}
	body := gin.H{"field": field.Key, "options": field.Options, "added": added}
	if value != "" {
		body["value"] = value
	}
	c.JSON(http.StatusOK, body)
}

// addMarkingOption — {"field","value"}: дописать значение в список поля; value в ответе — написание в списке
// (существующее, если такое уже было).
func (s *Server) addMarkingOption(c *gin.Context) {
	input, ok := markingOptionBody(c)
	if !ok {
		return
	}
	field, value, err := s.marking.AddOption(c.Request.Context(), input.Field, input.Value, currentUser(c).ID)
	if err != nil {
		markingError(c, err)
		return
	}
	markingOptions(c, field, value)
}

// renameMarkingOption — {"field","value","to"}: переименовать добавленное значение.
func (s *Server) renameMarkingOption(c *gin.Context) {
	input, ok := markingOptionBody(c)
	if !ok {
		return
	}
	field, err := s.marking.RenameOption(c.Request.Context(), input.Field, input.Value, input.To, currentUser(c).ID)
	if err != nil {
		markingError(c, err)
		return
	}
	markingOptions(c, field, strings.TrimSpace(input.To))
}

// deleteMarkingOption — ?field=…&value=…: удалить добавленное значение или скрыть встроенное.
func (s *Server) deleteMarkingOption(c *gin.Context) {
	field, err := s.marking.DeleteOption(c.Request.Context(), c.Query("field"), c.Query("value"), currentUser(c).ID)
	if err != nil {
		markingError(c, err)
		return
	}
	markingOptions(c, field, "")
}
