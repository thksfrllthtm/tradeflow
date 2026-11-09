package httpapi

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service/tnvedagent"

	"github.com/gin-gonic/gin"
)

// documentsBase — коды с сохранёнными ответами «Документы для ввоза» (?q= — начало кода или слова товара).
func (s *Server) documentsBase(c *gin.Context) {
	page, err := s.agent.DocumentsBase(c.Request.Context(), c.Query("q"))
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, page)
}

// documentsBaseCode — карточка кода: все ответы, справка tnved.info и акты из ответов.
func (s *Server) documentsBaseCode(c *gin.Context) {
	entry, err := s.agent.DocumentsBaseCode(c.Request.Context(), c.Param("code"))
	if err != nil {
		s.agentError(c, err)
		return
	}
	c.JSON(http.StatusOK, entry)
}

// documentsSources — акты и документы в кэше программы (?q= — слова заголовка или адреса).
func (s *Server) documentsSources(c *gin.Context) {
	items, err := s.agent.DocumentsSources(c.Request.Context(), c.Query("q"))
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

// documentsComparisons — вкладка «Сравнение»: источники «Документов для ввоза» (справка tnved.info и
// локальная база актов) по последним запускам и сводка.
func (s *Server) documentsComparisons(c *gin.Context) {
	page, err := s.agent.DocumentsComparisons(c.Request.Context())
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, page)
}

// reviewComparisonDifference — разбор расхождения «нужно у справки, нет у локальной базы»: кто ошибся.
func (s *Server) reviewComparisonDifference(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	var input struct {
		Key     string `json:"key"`
		Verdict string `json:"verdict"`
	}
	if err != nil || id <= 0 || c.ShouldBindJSON(&input) != nil || input.Key == "" || (input.Verdict != "local_wrong" && input.Verdict != "tnved_wrong") {
		badRequest(c, "Укажите меру и кто ошибся: local_wrong или tnved_wrong", "verdict")
		return
	}
	err = s.agent.ReviewComparisonDifference(c.Request.Context(), id, input.Key, input.Verdict, currentUser(c).ID)
	switch {
	case errors.Is(err, tnvedagent.ErrNotNeedsDifference):
		badRequest(c, "Разбирать можно только расхождение «нужно у справки, нет у локальной базы»", "key")
	case err != nil:
		s.agentError(c, err)
	default:
		c.Status(http.StatusNoContent)
	}
}

// documentsComparison — одно сравнение: акты и меры обоих источников с цитатами.
func (s *Server) documentsComparison(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		badRequest(c, "Некорректный номер сравнения", "")
		return
	}
	row, err := s.agent.DocumentsComparison(c.Request.Context(), id)
	if err != nil {
		s.agentError(c, err)
		return
	}
	c.JSON(http.StatusOK, row)
}

// documentsSource — откуда «Документы для ввоза» сейчас берут меры: tnved, local или both.
func (s *Server) documentsSource(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"source": s.agent.DocumentsSource()})
}

// changeDocumentsSource — администратор переключил источник; действует со следующего запуска «Документов».
func (s *Server) changeDocumentsSource(c *gin.Context) {
	var input struct {
		Source string `json:"source"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Укажите источник: tnved, local или both", "source")
		return
	}
	err := s.agent.ChangeDocumentsSource(c.Request.Context(), input.Source, currentUser(c).ID)
	if errors.Is(err, tnvedagent.ErrLocalActsEmpty) {
		badRequest(c, "Локальная база актов пуста — сначала загрузите акты", "source")
		return
	}
	if err != nil {
		s.agentError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"source": s.agent.DocumentsSource()})
}
