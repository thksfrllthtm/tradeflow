package httpapi

// Маркировки (только администратор, requireAdmin на маршрутах): Excel поставщика → строки в порядке столбцов
// m-ark.asia, решения человека, выгрузка Excel, переключатели и выбор моделей ИИ.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
	"github.com/gin-gonic/gin"
)

const markingMaxFileBytes = 50 << 20

// markingError — ошибка пользователя 400, остальное — 500.
func markingError(c *gin.Context, err error) {
	var validation *service.ValidationError
	if errors.As(err, &validation) {
		badRequest(c, validation.Message, validation.Field)
		return
	}
	internalError(c)
}

func (s *Server) parseMarking(c *gin.Context) {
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
	result, err := s.marking.Process(c.Request.Context(), file, header.Size, header.Filename, c.PostForm("sheet"))
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, result)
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

func (s *Server) exportMarking(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 20<<20)
	var input struct {
		FileName string        `json:"fileName"`
		Rows     []marking.Row `json:"rows"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать таблицу", "rows")
		return
	}
	buffer, err := marking.Export(input.Rows)
	if err != nil {
		markingError(c, err)
		return
	}
	name := "маркировки.xlsx"
	if base := strings.TrimSpace(strings.TrimSuffix(input.FileName, path.Ext(input.FileName))); base != "" {
		name = base + " — маркировки.xlsx"
	}
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="marking.xlsx"; filename*=UTF-8''%s`, url.PathEscape(name)))
	c.Data(http.StatusOK, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer.Bytes())
}

// checkMarking — multipart: rows — таблица страницы JSON-строкой; file и sheet — необязательные исходный Excel и лист
// (фото — только из .xlsx до markingMaxFileBytes; иначе проверка без фото).
func (s *Server) checkMarking(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, markingMaxFileBytes+(20<<20)) // файл и таблица
	var rows []marking.Row
	if json.Unmarshal([]byte(c.PostForm("rows")), &rows) != nil {
		badRequest(c, "Не удалось прочитать таблицу", "rows")
		return
	}
	var source io.ReaderAt
	var size int64
	var fileName string
	if file, header, err := c.Request.FormFile("file"); err == nil {
		defer file.Close()
		if header.Size <= markingMaxFileBytes && strings.HasSuffix(strings.ToLower(header.Filename), ".xlsx") {
			source, size, fileName = file, header.Size, header.Filename
		}
	}
	result, err := s.marking.Check(c.Request.Context(), rows, source, size, fileName, c.PostForm("sheet"))
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, result)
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
