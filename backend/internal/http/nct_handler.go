package httpapi

// «Регистрация в НКТ»: партии из инвойсов, строки-заявки, отправка в Национальный каталог товаров,
// справочники и настройки модуля. Пока только администратор.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/nct"
	"github.com/gin-gonic/gin"
)

const nctMaxFileBytes = 30 << 20

func nctError(c *gin.Context, err error) {
	var validation *service.ValidationError
	var apiErr *nct.APIError
	switch {
	case errors.As(err, &validation):
		badRequest(c, validation.Message, validation.Field)
	case service.IsNotFound(err):
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "Не найдено"}})
	case errors.Is(err, nct.ErrNotConfigured):
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": gin.H{"message": "Ключи API НКТ не заданы на сервере (NCT_API_KEY_<компания>)", "code": "nct_not_configured"}})
	case errors.As(err, &apiErr):
		c.JSON(http.StatusBadGateway, gin.H{"error": gin.H{"message": apiErr.Error(), "code": "nct_error"}})
	default:
		internalError(c)
	}
}

func nctID(c *gin.Context) (int64, bool) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		badRequest(c, "Неверный идентификатор", "id")
		return 0, false
	}
	return id, true
}

// nctFile — файл из multipart-поля file.
func nctFile(c *gin.Context) ([]byte, string, bool) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, nctMaxFileBytes)
	file, header, err := c.Request.FormFile("file")
	if err != nil {
		var sizeErr *http.MaxBytesError
		if errors.As(err, &sizeErr) {
			badRequest(c, "Файл больше 30 МБ", "file")
		} else {
			badRequest(c, "Выберите файл Excel (.xlsx)", "file")
		}
		return nil, "", false
	}
	defer file.Close()
	data, err := io.ReadAll(file)
	if err != nil {
		internalError(c)
		return nil, "", false
	}
	return data, header.Filename, true
}

func (s *Server) nctStatus(c *gin.Context) {
	status, err := s.nct.Status(c.Request.Context())
	if err != nil {
		nctError(c, err)
		return
	}
	c.JSON(http.StatusOK, status)
}

func (s *Server) nctSettings(c *gin.Context) {
	settings, err := s.nct.Settings(c.Request.Context())
	if err != nil {
		nctError(c, err)
		return
	}
	c.JSON(http.StatusOK, settings)
}

func (s *Server) saveNCTSettings(c *gin.Context) {
	var input nct.Settings
	if err := c.ShouldBindJSON(&input); err != nil {
		badRequest(c, "Неверные настройки", "")
		return
	}
	settings, err := s.nct.SaveSettings(c.Request.Context(), input, currentUser(c).ID)
	if err != nil {
		nctError(c, err)
		return
	}
	c.JSON(http.StatusOK, settings)
}

func (s *Server) importNCTDictionaries(c *gin.Context) {
	data, _, ok := nctFile(c)
	if !ok {
		return
	}
	counts, err := s.nct.ImportTemplate(c.Request.Context(), data)
	if err != nil {
		nctError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"counts": counts})
}

func (s *Server) refreshNCTDictionaries(c *gin.Context) {
	counts, err := s.nct.RefreshDictionaries(c.Request.Context())
	if err != nil {
		var apiErr *nct.APIError
		if !errors.As(err, &apiErr) && !errors.Is(err, nct.ErrNotConfigured) {
			c.JSON(http.StatusBadGateway, gin.H{"error": gin.H{"message": err.Error(), "code": "nct_error"}})
			return
		}
		nctError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"counts": counts})
}

func (s *Server) listNCTBatches(c *gin.Context) {
	items, err := s.nct.Batches(c.Request.Context())
	if err != nil {
		nctError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

// createNCTBatch — multipart: file (инвойс .xlsx), invoiceNumber (название инвойса), company (компания с ключом НКТ) и
// mapping (JSON: sheet, headerRow, name, hsCode, manufacturer, gtin — необязательная, shoes — обувь: тогда gtin обязательна).
func (s *Server) createNCTBatch(c *gin.Context) {
	data, filename, ok := nctFile(c)
	if !ok {
		return
	}
	var mapping nct.Mapping
	if err := json.Unmarshal([]byte(c.PostForm("mapping")), &mapping); err != nil {
		badRequest(c, "Выберите колонки наименования, HC code и производителя", "mapping")
		return
	}
	id, err := s.nct.CreateBatch(c.Request.Context(), currentUser(c).ID, c.PostForm("company"), c.PostForm("invoiceNumber"), filename, data, mapping)
	if err != nil {
		nctError(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"id": id})
}

func (s *Server) getNCTBatch(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	view, err := s.nct.Batch(c.Request.Context(), id)
	if err != nil {
		nctError(c, err)
		return
	}
	c.JSON(http.StatusOK, view)
}

func (s *Server) deleteNCTBatch(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	// Отправленную партию удаляет только администратор — проверка здесь, на сервере.
	if err := s.nct.DeleteBatch(c.Request.Context(), id, currentUser(c).IsAdmin()); err != nil {
		nctError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) exportNCTBatch(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	data, name, err := s.nct.Export(c.Request.Context(), id, c.Query("format"))
	if err != nil {
		nctError(c, err)
		return
	}
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="nct.xlsx"; filename*=UTF-8''%s`, url.PathEscape(name)))
	c.Data(http.StatusOK, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", data)
}

func (s *Server) sendNCTRows(c *gin.Context) {
	var input struct {
		RowIDs []int64 `json:"rowIds"`
	}
	if err := c.ShouldBindJSON(&input); err != nil {
		badRequest(c, "Выберите строки для отправки", "rowIds")
		return
	}
	if err := s.nct.Send(c.Request.Context(), input.RowIDs); err != nil {
		nctError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) confirmNCTRows(c *gin.Context) {
	var input struct {
		RowIDs []int64 `json:"rowIds"`
	}
	if err := c.ShouldBindJSON(&input); err != nil || len(input.RowIDs) == 0 {
		badRequest(c, "Выберите строки", "rowIds")
		return
	}
	count, err := s.nct.ConfirmRows(c.Request.Context(), input.RowIDs, currentUser(c).ID)
	if err != nil {
		nctError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"confirmed": count})
}

func (s *Server) listNCTUnits(c *gin.Context) {
	names, err := s.nct.MeasureUnits(c.Request.Context())
	if err != nil {
		nctError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": names})
}

func (s *Server) listNCTCountries(c *gin.Context) {
	items, err := s.nct.Countries(c.Request.Context())
	if err != nil {
		nctError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (s *Server) searchNCTOKTRU(c *gin.Context) {
	items, err := s.nct.SearchOKTRU(c.Request.Context(), c.Query("q"))
	if err != nil {
		nctError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (s *Server) refreshNCTStatuses(c *gin.Context) {
	s.nct.Refresh()
	c.Status(http.StatusNoContent)
}

func (s *Server) updateNCTRow(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	var input struct {
		Fields         nct.Fields `json:"fields"`
		OKTRUConfirmed bool       `json:"oktruConfirmed"`
	}
	if err := c.ShouldBindJSON(&input); err != nil {
		badRequest(c, "Неверные поля строки", "")
		return
	}
	row, err := s.nct.UpdateRow(c.Request.Context(), id, input.Fields, input.OKTRUConfirmed, currentUser(c).ID)
	if err != nil {
		nctError(c, err)
		return
	}
	c.JSON(http.StatusOK, row)
}

// setNCTRows — «Изменить для всех»: страна или единица в строках партии одним запросом (rowIds пусто — во всех).
func (s *Server) setNCTRows(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	var input struct {
		RowIDs []int64 `json:"rowIds"`
		Field  string  `json:"field"`
		Value  string  `json:"value"`
	}
	if err := c.ShouldBindJSON(&input); err != nil {
		badRequest(c, "Неверный запрос", "")
		return
	}
	updated, err := s.nct.SetRowsField(c.Request.Context(), id, input.RowIDs, input.Field, input.Value)
	if err != nil {
		nctError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"updated": updated})
}

func (s *Server) decideNCTDuplicate(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	var input struct {
		Decision string `json:"decision"`
		NTIN     string `json:"ntin"`
	}
	if err := c.ShouldBindJSON(&input); err != nil {
		badRequest(c, "Выберите решение", "decision")
		return
	}
	if err := s.nct.DuplicateDecision(c.Request.Context(), id, input.Decision, input.NTIN); err != nil {
		nctError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) publishNCTRow(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	if err := s.nct.Publish(c.Request.Context(), id); err != nil {
		nctError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) recreateNCTRow(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	if err := s.nct.Recreate(c.Request.Context(), id); err != nil {
		nctError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) deleteNCTRequest(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	if err := s.nct.DeleteRequest(c.Request.Context(), id); err != nil {
		nctError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) cancelNCTRequest(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	if err := s.nct.Cancel(c.Request.Context(), id); err != nil {
		nctError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) resetNCTRow(c *gin.Context) {
	id, ok := nctID(c)
	if !ok {
		return
	}
	if err := s.nct.Reset(c.Request.Context(), id); err != nil {
		nctError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
