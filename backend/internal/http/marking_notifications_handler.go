package httpapi

// Уведомления «Маркировок» (колокольчик в шапке): каждому — только свои, получатель — сотрудник из сессии.

import (
	"errors"
	"io"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
)

// listMarkingNotifications — {"items":[…],"unread":N}: свои уведомления, новые сверху; ?before=<id> — следующая страница
// (старше этого уведомления), не число — 400. unread — все непрочитанные, не только на странице.
func (s *Server) listMarkingNotifications(c *gin.Context) {
	var before int64
	if value := c.Query("before"); value != "" {
		var err error
		if before, err = strconv.ParseInt(value, 10, 64); err != nil || before < 0 {
			badRequest(c, "Некорректный номер уведомления", "before")
			return
		}
	}
	items, unread, err := s.marking.NotificationList(c.Request.Context(), currentUser(c).ID, before)
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items, "unread": unread})
}

// readMarkingNotifications — JSON {"ids":[1,2]}: отметить свои уведомления прочитанными; тела нет или ids пуст — все; 204.
// Чужие id не затрагиваются, неверное тело — 400.
func (s *Server) readMarkingNotifications(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var input struct {
		IDs []int64 `json:"ids"`
	}
	if err := c.ShouldBindJSON(&input); err != nil && !errors.Is(err, io.EOF) {
		badRequest(c, "Не удалось прочитать уведомления", "ids")
		return
	}
	if err := s.marking.ReadNotifications(c.Request.Context(), currentUser(c).ID, input.IDs); err != nil {
		internalError(c)
		return
	}
	c.Status(http.StatusNoContent)
}
