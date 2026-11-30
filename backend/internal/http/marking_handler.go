package httpapi

// Маркировки (администратор и маркировщик, requireMarking на маршрутах; файлы — маркировщику только свои, администратору все, requireOwnMarkingFile;
// настройки ИИ — только администратор): загруженные файлы (Excel поставщика → строки в
// порядке столбцов m-ark.asia), решения человека, проверка, выгрузка Excel, переключатели и выбор моделей ИИ.

import (
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"path"
	"strings"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
	"github.com/gin-gonic/gin"
)

const markingMaxFileBytes = 200 << 20

// markingError — ошибка пользователя 400, нет файла 404, лист сменили — 409, остальное — 500.
func markingError(c *gin.Context, err error) {
	var validation *service.ValidationError
	var conflict *marking.ConflictError
	switch {
	case errors.As(err, &validation):
		badRequest(c, validation.Message, validation.Field)
	case errors.As(err, &conflict):
		c.JSON(http.StatusConflict, gin.H{"error": gin.H{"message": conflict.Message}})
	case service.IsNotFound(err):
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "Файл не найден"}})
	default:
		internalError(c)
	}
}

func (s *Server) listMarkingFiles(c *gin.Context) {
	items, err := s.marking.Files(c.Request.Context(), estimateScope(c))
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, items)
}

// createMarkingFile — multipart: file (.xlsx/.xls до markingMaxFileBytes), необязательный sheet.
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
	view, err := s.marking.CreateFile(c.Request.Context(), file, header.Size, header.Filename, c.PostForm("sheet"), currentUser(c).ID)
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusCreated, view)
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
	c.JSON(http.StatusOK, view)
}

// saveMarkingFile — JSON {"sheet":"…","rows":[…],"remarks":[…]}: таблица целиком листа sheet (лист файла другой —
// 409); sheet и rows обязательны; remarks нет — замечания не трогаются.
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
	if err := s.marking.SaveFile(c.Request.Context(), id, *input.Sheet, *input.Rows, input.Remarks); err != nil {
		markingError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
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
	c.JSON(http.StatusOK, view)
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
	c.JSON(http.StatusOK, result)
}

func (s *Server) exportMarkingFile(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	fileName, buffer, err := s.marking.ExportFile(c.Request.Context(), id)
	if err != nil {
		markingError(c, err)
		return
	}
	name := "маркировки.xlsx"
	if base := strings.TrimSpace(strings.TrimSuffix(fileName, path.Ext(fileName))); base != "" {
		name = base + " — маркировки.xlsx"
	}
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="marking.xlsx"; filename*=UTF-8''%s`, url.PathEscape(name)))
	c.Data(http.StatusOK, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer.Bytes())
}

func (s *Server) markMarkingExported(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	if err := s.marking.MarkExported(c.Request.Context(), id); err != nil {
		markingError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) saveMarkingDecision(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var input struct {
		Field  string `json:"field"`
		Source string `json:"source"`
		Value  string `json:"value"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать решение", "")
		return
	}
	if err := s.marking.SaveDecision(c.Request.Context(), input.Field, input.Source, input.Value, currentUser(c).ID); err != nil {
		markingError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) listMarkingDecisions(c *gin.Context) {
	decisions, err := s.marking.ListDecisions(c.Request.Context())
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, decisions)
}

// updateMarkingDecision — изменить решение (field, oldSource): нет такого — 404, новый текст занят — 409.
func (s *Server) updateMarkingDecision(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var input struct {
		Field     string `json:"field"`
		OldSource string `json:"oldSource"`
		Source    string `json:"source"`
		Value     string `json:"value"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать решение", "")
		return
	}
	err := s.marking.UpdateDecision(c.Request.Context(), input.Field, input.OldSource, input.Source, input.Value)
	switch {
	case service.IsNotFound(err):
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "Решение не найдено"}})
	case err != nil:
		markingError(c, err)
	default:
		c.Status(http.StatusNoContent)
	}
}

func (s *Server) deleteMarkingDecision(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var input struct {
		Field  string `json:"field"`
		Source string `json:"source"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать решение", "")
		return
	}
	if err := s.marking.DeleteDecision(c.Request.Context(), input.Field, input.Source); err != nil {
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
	}
	if c.ShouldBindJSON(&input) != nil || input.FirstEnabled == nil || input.SecondEnabled == nil {
		badRequest(c, "Укажите firstEnabled и secondEnabled", "")
		return
	}
	settings, err := s.marking.SetAISettings(c.Request.Context(), *input.FirstEnabled, *input.SecondEnabled,
		input.FirstModel, input.SecondModel, currentUser(c).ID)
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, settings)
}
