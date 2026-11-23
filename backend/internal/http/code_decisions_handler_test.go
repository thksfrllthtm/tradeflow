package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/config"
	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/gin-gonic/gin"
)

// Удаление нескольких записей: сотрудникам 403, администратору — 400 на пустой и слишком длинный список (до БД).
func TestDeleteCodeDecisionsRequiresAdminAndValidIDs(t *testing.T) {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
	send := func(role, body string) int {
		router := gin.New()
		signedIn := func(c *gin.Context) { c.Set(userContextKey, repository.User{ID: 7, Role: role}) }
		router.POST("/delete", signedIn, server.requireAdmin, server.deleteCodeDecisions)
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/delete", strings.NewReader(body)))
		return response.Code
	}
	if code := send(repository.RoleInvoicer, `{"ids":[1,2]}`); code != http.StatusForbidden {
		t.Fatalf("инвойсер: %d", code)
	}
	tooMany := "[" + strings.Repeat("1,", 1000) + "1]"
	for _, body := range []string{`{"ids":[]}`, `{}`, `{"ids":` + tooMany + `}`, `не json`} {
		if code := send(repository.RoleAdmin, body); code != http.StatusBadRequest {
			t.Fatalf("%.40s: %d", body, code)
		}
	}
	response := httptest.NewRecorder()
	server.Router().ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/code-decisions/delete", nil))
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("без входа: %d", response.Code)
	}
}
