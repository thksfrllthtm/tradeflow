package httpapi

// Маркировки (администратор, импортер, модератор и клиент — requireMarking на маршрутах, логистика — только чтение своих
// строк заказов; доступ к файлу —
// requireMarkingFile; клиенту — без полей правила и «Наименования»; настройки ИИ и правило маркировок — только администратор):
// загруженные файлы (Excel поставщика → строки в порядке столбцов m-ark.asia), проверка, отправка на модерацию и
// возврат, переключатели и выбор моделей ИИ, правило маркировок.

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
	"github.com/gin-gonic/gin"
)

const (
	markingMaxFileBytes  = 200 << 20
	markingMaxPhotoBytes = 10 << 20
)

// markingError — ошибка пользователя 400, действие не для этого сотрудника 403, нет файла или своих кодов строки 404, лист сменили или запись удалила бы коды, переданные карго
// (смена статуса строки, удаление строки или заказа, смена листа), — 409, остальное — 500. Списки значений:
// поле не список и неверное значение — 400, нет среди добавленных — 404, встроенное, дубль, значение в правиле,
// потолок добавленных — 409.
func markingError(c *gin.Context, err error) {
	var validation *service.ValidationError
	var conflict *marking.ConflictError
	var forbidden *marking.ForbiddenError
	switch {
	case errors.As(err, &validation):
		badRequest(c, validation.Message, validation.Field)
	case errors.As(err, &forbidden):
		c.JSON(http.StatusForbidden, gin.H{"error": gin.H{"message": forbidden.Message, "code": "forbidden"}})
	case errors.As(err, &conflict):
		body := gin.H{"message": conflict.Message}
		if conflict.Short != nil {
			body["short"] = conflict.Short
		}
		c.JSON(http.StatusConflict, gin.H{"error": body})
	case errors.Is(err, repository.ErrMarkingCodesShipped):
		c.JSON(http.StatusConflict, gin.H{"error": gin.H{"message": marking.ShippedRowsMessage}})
	case errors.Is(err, repository.ErrMarkingOwnerChanged):
		c.JSON(http.StatusConflict, gin.H{"error": gin.H{"message": "Заказ передан другому сотруднику: обновите страницу"}})
	case errors.Is(err, marking.ErrOptionField):
		badRequest(c, err.Error(), "field")
	case errors.Is(err, marking.ErrOptionValue):
		badRequest(c, err.Error(), "value")
	case errors.Is(err, marking.ErrOptionNotFound), errors.Is(err, marking.ErrRowNotFound):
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
// и «Наименование», а коды строк — только открытые ему (решение есть у каждой строки заказа).
func markingClient(c *gin.Context) bool { return repository.OrderAuthorRole(currentUser(c).Role) }

// markingView — ответ «файл» (marking.FileView); клиенту и поставщику — без полей правила и «Наименования», а маркировки —
// только открытые ему (marking.ClientView).
func markingView(c *gin.Context, code int, view *marking.FileView) {
	if markingClient(c) {
		marking.ClientView(view, currentUser(c).Role)
	}
	c.JSON(code, view)
}

// markingCargoRowsKey — свои строки логиста в заказе ([]int по возрастанию; ставит requireMarkingFile).
const markingCargoRowsKey = "markingCargoRows"

// markingHolderKey — логист или импортёр (int64), которому отдаются только коды, с которыми он работает (ставит
// requireMarkingCodes); нет — 0: ограничения нет.
const markingHolderKey = "markingHolder"

// markingCargo — запрос логиста к заказу: его id и его строки (requireMarkingFile); не логист — 0 и nil.
func markingCargo(c *gin.Context) (int64, []int) {
	rows, ok := c.Get(markingCargoRowsKey)
	if !ok {
		return 0, nil
	}
	return currentUser(c).ID, rows.([]int)
}

// markingCargoRow — строка row своя логисту или запрос не логиста; иначе 404 «Строка не найдена» и false.
func markingCargoRow(c *gin.Context, row int) bool {
	if cargoID, rows := markingCargo(c); cargoID > 0 {
		if _, found := slices.BinarySearch(rows, row); !found {
			c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "Строка не найдена"}})
			return false
		}
	}
	return true
}

func (s *Server) listMarkingFiles(c *gin.Context) {
	items, err := s.marking.Files(c.Request.Context(), estimateScope(c), currentUser(c).Role)
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, items)
}

// markingClients — [{"id","name","noLogin","bin"}]: из кого выбирают клиента заказа и получателя передачи; noLogin и bin —
// только импортёру: noLogin — только true (у клиента нет входа, передать ему нельзя), bin — ИИН/БИН клиента из его же
// последнего акта (нет — поля нет).
func (s *Server) markingClients(c *gin.Context) {
	var importerID int64
	if user := currentUser(c); user.Role == repository.RoleImporter {
		importerID = user.ID
	}
	clients, err := s.marking.Clients(c.Request.Context(), importerID)
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, clients)
}

// setMarkingClient — JSON {"clientId": 12}: клиент созданного заказа: 204; не клиент или заблокирован — 400, уже не
// сменить — 409 (marking.Service.SetClient).
func (s *Server) setMarkingClient(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var input struct {
		ClientID int64 `json:"clientId"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Выберите клиента", "clientId")
		return
	}
	if err := s.marking.SetClient(c.Request.Context(), id, input.ClientID); err != nil {
		markingError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// createMarkingFile — multipart: file (.xlsx/.xls до markingMaxFileBytes), необязательный sheet, clientId — клиент
// заказа (обязателен всем, кроме клиента: у него — он сам), importerId — импортёр заказа (обязателен поставщику и
// клиенту, у остальных не смотрится); проверяет marking.Service.CreateFile до разбора. Ответ — файл после разбора словарём; parsing —
// остальное ещё решает ИИ в фоне.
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
	importerID, _ := strconv.ParseInt(c.PostForm("importerId"), 10, 64)
	view, err := s.marking.CreateFile(c.Request.Context(), file, header.Size, header.Filename, c.PostForm("sheet"), user.ID, user.Role, clientID, importerID)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusCreated, view)
}

// markingFile — заказ (marking.FileView); логисту — только его строки (marking.Service.CargoFile).
func (s *Server) markingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	if cargoID, rows := markingCargo(c); cargoID > 0 {
		view, err := s.marking.CargoFile(c.Request.Context(), id, cargoID, rows)
		if err != nil {
			markingError(c, err)
			return
		}
		c.JSON(http.StatusOK, view)
		return
	}
	view, err := s.marking.File(c.Request.Context(), id)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

// saveMarkingFile — JSON {"sheet":"…","rows":[…],"changed":[5],"removed":[6],"remarks":[…]}: таблица целиком листа sheet
// (лист файла другой — 409); sheet и rows обязательны; remarks нет — замечания не трогаются. changed есть — из rows берутся
// только строки с этими номерами (и новые), удаляются только removed, остальное — как сохранено сейчас
// (marking.Service.SaveChanges; заказ всё время меняют — 409). Ответ — {"rows":[…],"stale":false} с ячейками
// правила (клиенту — без них: его ячейки и замечания по полям правила не принимаются — и без маркировок, пока они ему не
// открыты; в отправленном заказе он меняет только строки, открытые для правки, иначе — 409); stale — строки изменили после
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
		Changed *[]int            `json:"changed"`
		Removed []int             `json:"removed"`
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
	var rows []marking.Row
	var stale bool
	var err error
	if input.Changed != nil {
		edit := marking.TableEdit{Changed: *input.Changed, Removed: input.Removed}
		rows, stale, err = s.marking.SaveChanges(c.Request.Context(), id, *input.Sheet, *input.Rows, edit, input.Remarks, client)
	} else {
		rows, stale, err = s.marking.SaveFile(c.Request.Context(), id, *input.Sheet, *input.Rows, input.Remarks, client)
	}
	if err != nil {
		markingError(c, err)
		return
	}
	if client {
		rows = marking.ClientRows(rows)
	}
	c.JSON(http.StatusOK, gin.H{"rows": rows, "stale": stale})
}

func (s *Server) deleteMarkingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	// Автор удаляет, только пока заказ его: доступ проверен (requireMarkingFile), но заказ могли успеть передать другому.
	user, by := currentUser(c), int64(0)
	if !user.IsAdmin() {
		by = user.ID
	}
	if err := s.marking.DeleteFile(c.Request.Context(), id, by); err != nil {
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

// checkMarkingFile — проверка таблицы; клиенту и поставщику в отправленном заказе — только строк, открытых для правки (нет
// таких — 409).
func (s *Server) checkMarkingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	result, err := s.marking.CheckFile(c.Request.Context(), id, markingClient(c))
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
// Логисту — только его строк.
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
	if cargoID, rows := markingCargo(c); cargoID > 0 {
		own := make(map[string]string, len(rows)) // новая карта: thumbs — из кэша фото сервиса
		for _, row := range rows {
			if thumb, ok := thumbs[strconv.Itoa(row)]; ok {
				own[strconv.Itoa(row)] = thumb
			}
		}
		thumbs = own
	}
	c.JSON(http.StatusOK, gin.H{"photos": thumbs})
}

// markingFilePhoto — фото строки :row как в Excel (PNG или JPEG); у строки фото нет или строка не логиста — 404.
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
	if !markingCargoRow(c, row) {
		return
	}
	photo, err := s.marking.FilePhoto(c.Request.Context(), id, row)
	if err != nil {
		markingError(c, err)
		return
	}
	sendMarkingPhoto(c, photo)
}

// sendMarkingPhoto — ответ с фото строки; nil — 404. Фото добавленной строки заменяют по тому же адресу, поэтому браузер
// каждый раз сверяет ETag (по содержимому): не изменилось — 304 без тела.
func sendMarkingPhoto(c *gin.Context, photo []byte) {
	if photo == nil {
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "У строки нет фото"}})
		return
	}
	sum := sha256.Sum256(photo)
	c.Header("Cache-Control", "private, no-cache")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("ETag", fmt.Sprintf(`"%x"`, sum[:16]))
	http.ServeContent(c.Writer, c.Request, "", time.Time{}, bytes.NewReader(photo))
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

// askMarkingRowEdit — владелец просит изменить строку :row с кодами или отклонённую в своём отправленном заказе; ответ — файл.
// Строки нет — 400, чужой заказ — 404, просить нельзя (коды не получены, отправлены или нанесены, просьба уже есть) — 409.
func (s *Server) askMarkingRowEdit(c *gin.Context) {
	id, row, ok := markingRowRef(c)
	if !ok {
		return
	}
	view, err := s.marking.AskRowEdit(c.Request.Context(), id, currentUser(c).ID, row)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

// cancelMarkingRowEdit — владелец отзывает просьбу изменить строку :row; ответ — файл, просьбы нет — 409.
func (s *Server) cancelMarkingRowEdit(c *gin.Context) {
	id, row, ok := markingRowRef(c)
	if !ok {
		return
	}
	view, err := s.marking.CancelRowEdit(c.Request.Context(), id, currentUser(c).ID, row)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

// decideMarkingRowEdit — JSON {"allow":true|false,"note":"…"}: ответ на просьбу изменить строку :row (allow — коды строки
// удаляются, строка открыта владельцу; отказ — с причиной note); ответ — файл. Нет allow или причины — 400, просьбы нет, коды
// нанесены или отправлены — 409.
func (s *Server) decideMarkingRowEdit(c *gin.Context) {
	id, row, ok := markingRowRef(c)
	if !ok {
		return
	}
	allow, note, ok := markingDecision(c)
	if !ok {
		return
	}
	view, err := s.marking.DecideRowEdit(c.Request.Context(), id, row, allow, note)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

// closeMarkingRowEdit — забрать разрешение на правку строки :row: она снова на модерации как есть, владельцу закрыта; ответ —
// файл. Строки нет — 400, строка не на правке — 409.
func (s *Server) closeMarkingRowEdit(c *gin.Context) {
	id, row, ok := markingRowRef(c)
	if !ok {
		return
	}
	view, err := s.marking.CloseRowEdit(c.Request.Context(), id, row)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

// markingDecision — тело ответа на просьбу {"allow":true|false,"note":"…"}; нет allow — 400 и false.
func markingDecision(c *gin.Context) (allow bool, note string, ok bool) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var input struct {
		Allow *bool  `json:"allow"`
		Note  string `json:"note"`
	}
	if c.ShouldBindJSON(&input) != nil || input.Allow == nil {
		badRequest(c, "Укажите allow", "allow")
		return false, "", false
	}
	return *input.Allow, input.Note, true
}

// addMarkingRow — пустая строка в конец таблицы заказа; ответ — файл. Клиенту в отправленном заказе — 409 (просьба —
// askMarkingRows).
func (s *Server) addMarkingRow(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	view, err := s.marking.AddRow(c.Request.Context(), id, markingClient(c))
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

// askMarkingRows — JSON {"count":3}: владелец просит добавить строки в свой отправленный заказ; ответ — файл. Число не то —
// 400, просьба уже есть или заказ не отправлен — 409.
func (s *Server) askMarkingRows(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var input struct {
		Count int `json:"count"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Укажите число строк", "count")
		return
	}
	view, err := s.marking.AskRows(c.Request.Context(), id, currentUser(c).ID, input.Count)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

// cancelMarkingRows — владелец отзывает просьбу о новых строках или убирает ответ с отказом; ответ — файл.
func (s *Server) cancelMarkingRows(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	view, err := s.marking.CancelRows(c.Request.Context(), id, currentUser(c).ID)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

// decideMarkingRows — JSON {"allow":true|false,"note":"…"}: ответ на просьбу о новых строках (allow — пустые строки
// добавлены и открыты владельцу; отказ — с причиной note); ответ — файл. Нет allow или причины — 400, просьбы нет — 409.
func (s *Server) decideMarkingRows(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	allow, note, ok := markingDecision(c)
	if !ok {
		return
	}
	view, err := s.marking.DecideRows(c.Request.Context(), id, allow, note)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

// setMarkingRowPhoto — multipart, поле photo (JPG или PNG до markingMaxPhotoBytes): фото добавленной строки :row; 204. Не
// картинка, больше или строка из файла — 400, строка закрыта или хранилище не настроено — 409.
func (s *Server) setMarkingRowPhoto(c *gin.Context) {
	id, row, ok := markingRowRef(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, markingMaxPhotoBytes+(1<<20))
	file, header, err := c.Request.FormFile("photo")
	if err == nil {
		defer file.Close()
	}
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) || err == nil && header.Size > markingMaxPhotoBytes {
		badRequest(c, fmt.Sprintf("Фото больше %d МБ", markingMaxPhotoBytes>>20), "photo")
		return
	}
	if err != nil {
		badRequest(c, "Выберите фото", "photo")
		return
	}
	data, err := io.ReadAll(file)
	if err != nil {
		badRequest(c, "Не удалось прочитать фото", "photo")
		return
	}
	if err := s.marking.SetRowPhoto(c.Request.Context(), id, row, data, markingClient(c)); err != nil {
		markingError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// markingRowCodes — коды маркировки строки :row: {"codes":["01…",…]}; нет кодов или клиенту они ещё не открыты — пустой
// массив. Логисту и импортёру, который заказ не ведёт, — только коды, с которыми он работает (requireMarkingCodes), нет их у
// строки — 404.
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
	codes, err := s.marking.MarkCodes(c.Request.Context(), id, row, markingClient(c), c.GetInt64(markingHolderKey))
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"codes": codes})
}

// markingRowRef — id заказа и номер строки :row из адреса; неверные — 400 и false.
func markingRowRef(c *gin.Context) (int64, int, bool) {
	id, ok := nctID(c)
	if !ok {
		return 0, 0, false
	}
	row, err := strconv.Atoi(c.Param("row"))
	if err != nil || row <= 0 {
		badRequest(c, "Неверный номер строки", "row")
		return 0, 0, false
	}
	return id, row, true
}

// setMarkingRowApplied — JSON {"applied":true|false}: владелец кодов заказа (клиент или поставщик; за клиента без входа —
// сотрудник, markingActor) отмечает или снимает «Коды нанесены» у строки :row; ответ — файл, как GET /api/marking/files/:id.
// Нет applied или строки — 400, сотруднику за клиента нельзя — 403, заказа нет или чужой — 404; у строки нет кодов или маркировки не открыты, коды строки уже у логистики (снять), заказ изменился — 409.
func (s *Server) setMarkingRowApplied(c *gin.Context) {
	id, row, ok := markingRowRef(c)
	if !ok {
		return
	}
	s.setMarkingApplied(c, id, []int{row})
}

// setMarkingRowsApplied — JSON {"rows":[номера строк],"applied":true|false}: то же, что setMarkingRowApplied, для
// нескольких строк сразу — всё или ничего; ошибка называет строку. Пустой rows — 400 «Выберите строки».
func (s *Server) setMarkingRowsApplied(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	s.setMarkingApplied(c, id, nil)
}

// setMarkingApplied — общая часть отметки «Коды нанесены»: rows — строка из адреса; nil — строки из тела (rows).
func (s *Server) setMarkingApplied(c *gin.Context, id int64, rows []int) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var input struct {
		Rows    []int `json:"rows"`
		Applied *bool `json:"applied"`
	}
	if c.ShouldBindJSON(&input) != nil || input.Applied == nil {
		badRequest(c, "Укажите applied", "applied")
		return
	}
	if rows == nil {
		rows = input.Rows
	}
	clientID, err := s.markingActor(c, id)
	if err != nil {
		markingError(c, err)
		return
	}
	view, err := s.marking.SetApplied(c.Request.Context(), id, clientID, rows, *input.Applied)
	if err != nil {
		markingError(c, err)
		return
	}
	markingView(c, http.StatusOK, view)
}

// markingRowCodesXLSX — коды строки :row файлом Excel (marking.Service.RowCodesXLSX: «<артикул>.xlsx», без него — «<код коробки>.xlsx» или
// «строка-<row>.xlsx»); нет кодов или клиенту они ещё не открыты — 404 «Кодов нет». Логисту и импортёру, который заказ не
// ведёт, — только коды, с которыми он работает (нет их у строки — 404 «Строка не найдена»).
func (s *Server) markingRowCodesXLSX(c *gin.Context) {
	id, row, ok := markingRowRef(c)
	if !ok {
		return
	}
	body, name, err := s.marking.RowCodesXLSX(c.Request.Context(), id, row, markingClient(c), c.GetInt64(markingHolderKey))
	sendCodesXLSX(c, body, name, fmt.Sprintf("codes-%d.xlsx", row), err)
}

// markingRowsCodesXLSX — коды строк ?rows=2,5,7 одним файлом Excel, имя — по артикулам, без них «коды-<id>.xlsx» (marking.Service.RowsCodesXLSX);
// rows нет или не по формату — 400; кодов нет ни у одной строки или клиенту они ещё не открыты — 404 «Кодов нет».
// Логисту и импортёру, который заказ не ведёт, — только коды, с которыми он работает; хоть у одной строки в rows их нет — 404
// «Строка не найдена».
func (s *Server) markingRowsCodesXLSX(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	var rows []int
	if text := c.Query("rows"); text != "" {
		for _, part := range strings.Split(text, ",") {
			row, err := strconv.Atoi(strings.TrimSpace(part))
			if err != nil || row <= 0 {
				badRequest(c, "Неверный номер строки", "rows")
				return
			}
			rows = append(rows, row)
		}
	}
	body, name, err := s.marking.RowsCodesXLSX(c.Request.Context(), id, rows, markingClient(c), c.GetInt64(markingHolderKey))
	sendCodesXLSX(c, body, name, fmt.Sprintf("codes-%d.xlsx", id), err)
}

// sendCodesXLSX — ответ файлом кодов body с именем name (fallback — ASCII-имя для filename, когда в name есть не ASCII);
// ошибка — markingError, файла нет — 404 «Кодов нет».
func sendCodesXLSX(c *gin.Context, body []byte, name, fallback string, err error) {
	if err != nil {
		markingError(c, err)
		return
	}
	if body == nil {
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "Кодов нет"}})
		return
	}
	if !strings.ContainsFunc(name, func(r rune) bool { return r > 127 }) { // filename — только ASCII, полное имя — в filename*
		fallback = name
	}
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"; filename*=UTF-8''%s`, fallback, url.PathEscape(name)))
	c.Data(http.StatusOK, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", body)
}

// submitMarkingFile — владелец (или администратор) отправляет готовый заказ на модерацию, а в уже отправленном — строки, открытые
// для правки: 204; не готов — 400; уже отправлен (без открытых строк или отправляет не автор и не администратор) или изменился
// во время отправки — 409.
func (s *Server) submitMarkingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	if err := s.marking.Submit(c.Request.Context(), id, currentUser(c).ID, currentUser(c).IsAdmin()); err != nil {
		markingError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// returnMarkingFile — импортер или администратор возвращает заказ с модерации на доработку: 204; заказ не на
// модерации, его коды уже у логистики или есть строка с отметкой «Коды нанесены» — 409.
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

// takeMarkingFile — импортер берёт свободный заказ в работу: 204; заказ уже взят или не на модерации — 409, не виден ему — 404.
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

// releaseMarkingFile — снять закрепление: импортер — своё (чужое — 403, не видный ему или ни разу не отправленный заказ — 404),
// администратор — любое (файл ещё обрабатывается — 409): 204.
func (s *Server) releaseMarkingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	if currentUser(c).IsAdmin() && !s.markingParsed(c, id) {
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

// assignMarkingFile — JSON {"userId": 12}: администратор закрепляет заказ за импортером: 204; собственный заказ
// импортёра не закрепляется, а передаётся (marking.Assign) — тоже 204. Не импортер, нет такого сотрудника, передача
// самому автору или заказ импортёра с закреплением — 400, файл ещё обрабатывается — 409.
func (s *Server) assignMarkingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok || !s.markingParsed(c, id) {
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
	from, err := s.marking.Assign(c.Request.Context(), id, *input.UserID)
	if err != nil {
		markingError(c, err)
		return
	}
	// В журнал действий: кому, а при передаче — и от кого: в самом заказе прежнего автора потом не узнать.
	note := fmt.Sprintf("импортёру %d", *input.UserID)
	if from != 0 {
		note = fmt.Sprintf("от импортёра %d импортёру %d", from, *input.UserID)
	}
	c.Set(actionNoteKey, note)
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
