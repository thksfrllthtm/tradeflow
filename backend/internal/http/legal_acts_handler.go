package httpapi

// Обновление локальной базы актов (вкладка «Изменения актов» базы документов): проверка, редакции на одобрение,
// предложенные коды для кодов прошлой редакции ТН ВЭД. Всё — только администратор; запуск проверки по
// расписанию (внешний вызов без сессии) — по токену LEGAL_ACTS_CHECK_TOKEN.

import (
	"crypto/subtle"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/legalacts"
	"github.com/gin-gonic/gin"
)

const legalActsListLimit = 300

// startLegalActsCheck — «Проверить сейчас».
func (s *Server) startLegalActsCheck(c *gin.Context) {
	user := currentUser(c)
	s.legalActsCheck(c, "manual", &user.ID)
}

// scheduledLegalActsCheck — проверка по расписанию (GitHub Actions каждый день): заголовок X-Check-Token.
// Токен не задан — маршрута как будто нет. Проверка раз в неделю: на этой неделе уже была — 200 без проверки.
// Ежедневный вызов догоняет понедельничный запуск, который GitHub пропустил.
func (s *Server) scheduledLegalActsCheck(c *gin.Context) {
	token := s.config.LegalActsCheckToken
	if token == "" {
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "Не найдено"}})
		return
	}
	if subtle.ConstantTimeCompare([]byte(c.GetHeader("X-Check-Token")), []byte(token)) != 1 {
		unauthorized(c)
		return
	}
	checks, err := s.actions.LegalActsChecks(c.Request.Context(), 1)
	if err != nil {
		internalError(c)
		return
	}
	if len(checks) > 0 && checkedThisWeek(checks[0].StartedAt, time.Now()) {
		c.JSON(http.StatusOK, gin.H{"skipped": "Проверка на этой неделе уже была", "lastStartedAt": checks[0].StartedAt})
		return
	}
	s.legalActsCheck(c, "schedule", nil)
}

// checkedThisWeek — проверка начата с начала недели: понедельник 03:00 UTC (08:00 в Казахстане).
func checkedThisWeek(last, now time.Time) bool {
	now = now.UTC()
	monday := time.Date(now.Year(), now.Month(), now.Day()-(int(now.Weekday())+6)%7, 3, 0, 0, 0, time.UTC)
	if monday.After(now) {
		monday = monday.AddDate(0, 0, -7)
	}
	return !last.Before(monday)
}

func (s *Server) legalActsCheck(c *gin.Context, trigger string, userID *int64) {
	check, err := s.legalActs.StartCheck(c.Request.Context(), trigger, userID)
	if errors.Is(err, repository.ErrCheckRunning) {
		c.JSON(http.StatusConflict, gin.H{"error": gin.H{"message": "Проверка актов уже идёт"}})
		return
	}
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusAccepted, check)
}

func (s *Server) legalActsChecks(c *gin.Context) {
	checks, err := s.actions.LegalActsChecks(c.Request.Context(), 10)
	if err != nil {
		internalError(c)
		return
	}
	// Изменяющие решения — на момент запроса: отчёт проверки сохранён раз и не знает об отметках «Учтено».
	amendments, err := s.actions.OpenAmendments(c.Request.Context())
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": checks, "amendments": amendments})
}

// legalActRevisions — ?status=pending (по умолчанию), approved, rejected, superseded или all.
func (s *Server) legalActRevisions(c *gin.Context) {
	status := c.DefaultQuery("status", "pending")
	switch status {
	case "pending", "approved", "rejected", "superseded":
	case "all":
		status = ""
	default:
		badRequest(c, "Неизвестный статус редакции", "status")
		return
	}
	rows, err := s.actions.LegalActRevisionRows(c.Request.Context(), status, legalActsListLimit)
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": rows})
}

// legalActRevision — редакция со сравнением, отчётом разбора и пометкой «внимательно» (без текста).
func (s *Server) legalActRevision(c *gin.Context) {
	id, ok := revisionID(c)
	if !ok {
		return
	}
	revision, err := s.actions.LegalActRevisionByID(c.Request.Context(), id)
	if errors.Is(err, repository.ErrNotFound) {
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "Редакция не найдена"}})
		return
	}
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"id": revision.ID, "actId": revision.ActID, "revisionDate": revision.RevisionDate, "source": revision.Source, "sourceUrl": revision.SourceURL,
		"status": revision.Status, "fetchedAt": revision.FetchedAt, "approvedAt": revision.ApprovedAt, "parseReport": revision.ParseReport,
		"apiProblem": revision.APIProblem, "diff": revision.Diff, "attention": revision.Attention,
	})
}

func (s *Server) approveLegalActRevision(c *gin.Context) { s.decideLegalActRevision(c, true) }
func (s *Server) rejectLegalActRevision(c *gin.Context)  { s.decideLegalActRevision(c, false) }

func (s *Server) decideLegalActRevision(c *gin.Context, approve bool) {
	id, ok := revisionID(c)
	if !ok {
		return
	}
	user := currentUser(c)
	var err error
	if approve {
		err = s.actions.ApproveLegalActRevision(c.Request.Context(), id, user.ID)
	} else {
		err = s.actions.RejectLegalActRevision(c.Request.Context(), id, user.ID)
	}
	switch {
	case errors.Is(err, repository.ErrNotFound):
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "Редакция не найдена"}})
	case errors.Is(err, repository.ErrRevisionNotPending):
		c.JSON(http.StatusConflict, gin.H{"error": gin.H{"message": "Решение по этой редакции уже принято"}})
	case err != nil:
		internalError(c)
	default:
		c.Status(http.StatusNoContent)
	}
}

func revisionID(c *gin.Context) (int64, bool) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		badRequest(c, "Некорректный номер редакции", "")
		return 0, false
	}
	return id, true
}

// legalActSuggestions — коды прошлой редакции ТН ВЭД с предложенными новыми кодами.
func (s *Server) legalActSuggestions(c *gin.Context) {
	groups, err := s.actions.SuggestionGroups(c.Request.Context())
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": groups})
}

// applyLegalActSuggestion — администратор выбрал новый код (code) для кода прошлой редакции (codePrefix) или
// отклонил предложение (reject).
func (s *Server) applyLegalActSuggestion(c *gin.Context) {
	var input struct {
		CodePrefix string `json:"codePrefix"`
		Code       string `json:"code"`
		Reject     bool   `json:"reject"`
	}
	if err := c.ShouldBindJSON(&input); err != nil || !digitsBetween(input.CodePrefix, 2, 10) || (!input.Reject && !digitsBetween(input.Code, 2, 10)) {
		badRequest(c, "Укажите старый код и новый код (2–10 цифр)", "code")
		return
	}
	if !input.Reject {
		exists, err := s.actions.NomenclatureHasPrefix(c.Request.Context(), input.Code)
		if err != nil {
			internalError(c)
			return
		}
		if !exists {
			badRequest(c, "Такого кода нет в текущей номенклатуре ТН ВЭД", "code")
			return
		}
	}
	updated, err := s.actions.ApplySuggestion(c.Request.Context(), input.CodePrefix, input.Code, input.Reject)
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, gin.H{"updated": updated})
}

func digitsBetween(value string, low, high int) bool {
	if len(value) < low || len(value) > high {
		return false
	}
	return strings.Trim(value, "0123456789") == ""
}

// resolveLegalActAmendment — администратор отметил изменяющее решение как учтённое (больше не показывается).
func (s *Server) resolveLegalActAmendment(c *gin.Context) {
	var input struct {
		AmendingCode string `json:"amendingCode"`
		ActID        int64  `json:"actId"`
	}
	if err := c.ShouldBindJSON(&input); err != nil || input.AmendingCode == "" || input.ActID <= 0 {
		badRequest(c, "Укажите изменяющее решение и акт", "")
		return
	}
	err := s.actions.ResolveAmendment(c.Request.Context(), input.AmendingCode, input.ActID)
	if errors.Is(err, repository.ErrNotFound) {
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "Изменение не найдено или уже отмечено"}})
		return
	}
	if err != nil {
		internalError(c)
		return
	}
	c.Status(http.StatusNoContent)
}

// legalActsList — «Локальная база актов»: акты; q из цифр — по коду ТН ВЭД, иначе по названию.
func (s *Server) legalActsList(c *gin.Context) {
	q := strings.TrimSpace(c.Query("q"))
	code := strings.ReplaceAll(q, " ", "")
	text := ""
	if code == "" || strings.Trim(code, "0123456789") != "" {
		code, text = "", q
	}
	acts, err := s.actions.LegalActRows(c.Request.Context(), code, text)
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": acts})
}

// legalActRevisionItems — строки перечня редакции с цитатами.
func (s *Server) legalActRevisionItems(c *gin.Context) {
	id, ok := revisionID(c)
	if !ok {
		return
	}
	items, err := s.actions.RevisionItems(c.Request.Context(), id)
	if err != nil {
		internalError(c)
		return
	}
	rows := make([]gin.H, 0, len(items))
	for _, item := range items {
		rows = append(rows, gin.H{
			"id": item.ID, "code": item.CodePrefix, "partial": item.IsPartial, "exclusion": item.IsExclusion, "itemText": item.ItemText,
			"docText": item.DocText, "requiredDoc": item.RequiredDoc, "section": item.SectionRef, "quote": item.SourceQuote,
			"validFrom": item.ValidFrom, "validTo": item.ValidTo, "needsReview": item.NeedsReview, "reviewNote": item.ReviewNote,
			"suggestedCodes": item.SuggestedCodes, "suggestionStatus": item.SuggestionStatus,
		})
	}
	c.JSON(http.StatusOK, gin.H{"items": rows})
}

// legalActRevisionText — текст редакции: абзацы и строки таблиц через перевод строки.
func (s *Server) legalActRevisionText(c *gin.Context) {
	id, ok := revisionID(c)
	if !ok {
		return
	}
	content, err := s.actions.LegalActRevisionContent(c.Request.Context(), id)
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, gin.H{"text": legalacts.PlainText([]byte(content))})
}
