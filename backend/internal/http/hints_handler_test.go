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

const hintsBody = `{"categories":[{"title":"Цены","text":"x"}]}`

// Справочник подсказок: без входа — 401 и на чтение, и на запись; сотрудник (не администратор) не может сохранить — 403.
func TestHintsPermissions(t *testing.T) {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
	for _, method := range []string{http.MethodGet, http.MethodPut} {
		response := httptest.NewRecorder()
		server.Router().ServeHTTP(response, httptest.NewRequest(method, "/api/hints", strings.NewReader(hintsBody)))
		if response.Code != http.StatusUnauthorized {
			t.Fatalf("без входа %s: %d", method, response.Code)
		}
	}
	for _, role := range []string{repository.RoleInvoicer, repository.RoleTranslator} {
		router := gin.New()
		signedIn := func(c *gin.Context) { c.Set(userContextKey, repository.User{ID: 7, Role: role}) }
		router.PUT("/hints", signedIn, server.requireAdmin, server.saveHints)
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(http.MethodPut, "/hints", strings.NewReader(hintsBody)))
		if response.Code != http.StatusForbidden {
			t.Fatalf("%s сохраняет справочник: %d", role, response.Code)
		}
	}
}

// Неверный справочник отклоняется до записи в базу: пустое название, слишком много категорий, слишком длинный текст.
func TestHintsValidation(t *testing.T) {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
	router := gin.New()
	router.PUT("/hints", func(c *gin.Context) { c.Set(userContextKey, repository.User{ID: 1, Role: repository.RoleAdmin}) }, server.saveHints)
	many := strings.TrimSuffix(strings.Repeat(`{"title":"a","text":""},`, hintsMaxCategories+1), ",")
	for name, body := range map[string]string{
		"пустое название": `{"categories":[{"title":"  ","text":"x"}]}`,
		"много категорий": `{"categories":[` + many + `]}`,
		"длинный текст":   `{"categories":[{"title":"Цены","text":"` + strings.Repeat("я", hintsMaxRunes) + `"}]}`,
		"не JSON":         `категории`,
	} {
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(http.MethodPut, "/hints", strings.NewReader(body)))
		if response.Code != http.StatusBadRequest {
			t.Fatalf("%s: %d", name, response.Code)
		}
	}
}

// Сохранённое значение: пусто — нет категорий; JSON — категории; простой текст первой версии — одна категория «Общее».
func TestParseHints(t *testing.T) {
	if got := parseHints(""); len(got) != 0 {
		t.Fatalf("пусто: %v", got)
	}
	if got := parseHints(`[{"title":"Цены","text":"НДС 12%"}]`); len(got) != 1 || got[0].Title != "Цены" || got[0].Text != "НДС 12%" {
		t.Fatalf("JSON: %v", got)
	}
	if got := parseHints("старый текст"); len(got) != 1 || got[0].Title != hintsFallbackTitle || got[0].Text != "старый текст" {
		t.Fatalf("простой текст: %v", got)
	}
}
