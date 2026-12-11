package httpapi

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/config"
	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/gin-gonic/gin"
)

func TestGoodsCalculationRequiresSession(t *testing.T) {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
	request := httptest.NewRequest(http.MethodPost, "/api/goods/calculate", bytes.NewBufferString(`{}`))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()

	server.Router().ServeHTTP(response, request)

	if response.Code != http.StatusUnauthorized {
		t.Fatalf("expected status %d, got %d", http.StatusUnauthorized, response.Code)
	}
}

func TestEstimateRoutesRequireSession(t *testing.T) {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
	for _, route := range []struct{ method, path string }{
		{http.MethodGet, "/api/goods-estimates"},
		{http.MethodGet, "/api/rates/nbk"},
		{http.MethodPost, "/api/estimates/price-weights"},
		{http.MethodPost, "/api/estimates/price-check"},
		{http.MethodPost, "/api/estimates/price-history"},
	} {
		request := httptest.NewRequest(route.method, route.path, bytes.NewBufferString(`{}`))
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()

		server.Router().ServeHTTP(response, request)

		if response.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s: expected status %d, got %d", route.method, route.path, http.StatusUnauthorized, response.Code)
		}
	}
}

func TestRegisterValidatesBeforeDatabaseAccess(t *testing.T) {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
	request := httptest.NewRequest(http.MethodPost, "/api/auth/register", bytes.NewBufferString(`{"name":"","email":"bad","password":"short"}`))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()

	server.Router().ServeHTTP(response, request)

	if response.Code != http.StatusBadRequest {
		t.Fatalf("expected status %d, got %d", http.StatusBadRequest, response.Code)
	}
}

func TestAuthAttemptRateLimit(t *testing.T) {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
	for attempt := 0; attempt < 10; attempt++ {
		if !server.allowAuthAttempt("127.0.0.1", "employee@example.com") {
			t.Fatalf("attempt %d was unexpectedly limited", attempt+1)
		}
	}
	if server.allowAuthAttempt("127.0.0.1", "employee@example.com") {
		t.Fatal("11th attempt should be limited")
	}
}

// Лимит по email не зависит от IP (X-Forwarded-For подделывается), лимит по IP — от email.
func TestAuthAttemptRateLimitIsIndependentPerEmailAndIP(t *testing.T) {
	newServer := func() *Server {
		return NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
	}
	t.Run("email с разных IP", func(t *testing.T) {
		server := newServer()
		for i := 1; i <= 10; i++ {
			if !server.allowAuthAttempt(fmt.Sprintf("10.0.0.%d", i), "victim@x.kz") {
				t.Fatalf("попытка %d отклонена раньше лимита", i)
			}
		}
		if server.allowAuthAttempt("10.0.0.11", "victim@x.kz") {
			t.Fatal("11-я попытка на тот же email с нового IP должна быть отклонена")
		}
	})
	t.Run("IP с разными email", func(t *testing.T) {
		server := newServer()
		for i := 1; i <= 30; i++ {
			if !server.allowAuthAttempt("10.0.0.1", fmt.Sprintf("user%d@x.kz", i)) {
				t.Fatalf("попытка %d отклонена раньше лимита", i)
			}
		}
		if server.allowAuthAttempt("10.0.0.1", "user31@x.kz") {
			t.Fatal("31-я попытка с того же IP должна быть отклонена")
		}
	})
	t.Run("email нормализуется", func(t *testing.T) {
		server := newServer()
		for i := 1; i <= 10; i++ {
			email := "admin@x.kz"
			if i%2 == 0 {
				email = " Admin@X.kz "
			}
			if !server.allowAuthAttempt(fmt.Sprintf("10.0.1.%d", i), email) {
				t.Fatalf("попытка %d отклонена раньше лимита", i)
			}
		}
		if server.allowAuthAttempt("10.0.1.11", "ADMIN@x.kz") {
			t.Fatal("разное написание одного email должно идти в один счётчик")
		}
	})
	t.Run("отклонённая попытка не увеличивает счётчики", func(t *testing.T) {
		server := newServer()
		for i := 1; i <= 30; i++ {
			if !server.allowAuthAttempt("10.0.0.1", fmt.Sprintf("user%d@x.kz", i)) {
				t.Fatalf("попытка %d отклонена раньше лимита", i)
			}
		}
		for i := 0; i < 10; i++ {
			if server.allowAuthAttempt("10.0.0.1", "fresh@x.kz") {
				t.Fatal("IP исчерпал лимит, попытка должна быть отклонена")
			}
		}
		if !server.allowAuthAttempt("10.0.0.2", "fresh@x.kz") {
			t.Fatal("отклонённые попытки не должны были расходовать лимит email")
		}
	})
}

func TestUnknownAPIPathStaysJSON404(t *testing.T) {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
	response := httptest.NewRecorder()
	server.Router().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/unknown", nil))
	if response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "not_found") {
		t.Fatalf("expected JSON 404, got %d %q", response.Code, response.Body.String())
	}
}

func TestStaticSiteServedWithSPAFallback(t *testing.T) {
	base := t.TempDir()
	public := filepath.Join(base, "public")
	for name, body := range map[string]string{
		filepath.Join(base, "secret.txt"):           "SECRET",
		filepath.Join(public, "index.html"):         "<html>app</html>",
		filepath.Join(public, "assets", "app.js"):   "console.log(1)",
		filepath.Join(public, "tradeflow-c-32.png"): "png",
	} {
		if err := os.MkdirAll(filepath.Dir(name), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(name, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	router := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour, StaticDir: public}).Router()
	get := func(method, target string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(method, target, nil))
		return response
	}

	for _, target := range []string{"/", "/estimates/5", "/index.html", "/assets", "/../secret.txt", "/%2e%2e/secret.txt", "/assets/../../secret.txt"} {
		response := get(http.MethodGet, target)
		if response.Code != http.StatusOK || response.Body.String() != "<html>app</html>" || response.Header().Get("Cache-Control") != "no-cache" {
			t.Fatalf("%s: expected index.html with no-cache, got %d %q %q", target, response.Code, response.Body.String(), response.Header().Get("Cache-Control"))
		}
	}
	if response := get(http.MethodGet, "/assets/app.js"); response.Code != http.StatusOK || response.Body.String() != "console.log(1)" ||
		response.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" {
		t.Fatalf("asset: got %d %q %q", response.Code, response.Body.String(), response.Header().Get("Cache-Control"))
	}
	if response := get(http.MethodGet, "/tradeflow-c-32.png"); response.Code != http.StatusOK || response.Body.String() != "png" || response.Header().Get("Cache-Control") != "" {
		t.Fatalf("public file: got %d %q %q", response.Code, response.Body.String(), response.Header().Get("Cache-Control"))
	}
	if response := get(http.MethodHead, "/estimates/5"); response.Code != http.StatusOK || response.Body.Len() != 0 {
		t.Fatalf("HEAD: got %d %q", response.Code, response.Body.String())
	}
	for _, request := range []struct{ method, target string }{{http.MethodGet, "/api/nope"}, {http.MethodGet, "/api"}, {http.MethodPost, "/estimates/5"}, {http.MethodGet, "/assets/old-hash.js"}} {
		response := get(request.method, request.target)
		if response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "not_found") {
			t.Fatalf("%s %s: expected JSON 404, got %d %q", request.method, request.target, response.Code, response.Body.String())
		}
	}

	withoutStatic := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour}).Router()
	response := httptest.NewRecorder()
	withoutStatic.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/", nil))
	if response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "not_found") {
		t.Fatalf("without STATIC_DIR: expected JSON 404, got %d %q", response.Code, response.Body.String())
	}
}

func TestRegistrationCanBeDisabled(t *testing.T) {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour, RegistrationDisabled: true})
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/api/auth/register", strings.NewReader(`{"name":"A","email":"a@example.com","password":"long-enough-password"}`))
	request.Header.Set("Content-Type", "application/json")
	server.Router().ServeHTTP(response, request)
	if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), "registration_disabled") {
		t.Fatalf("expected 403 registration_disabled, got %d %q", response.Code, response.Body.String())
	}
}

// Проверка цен ИИ: неверное тело и товар без цены программы — 400 до обращения к ИИ (ключ задан, сети нет).
func TestPriceCheckRejectsInvalidRequest(t *testing.T) {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour, DeepSeekAPIKey: "test-key", DeepSeekModel: "deepseek-flash"})
	router := gin.New()
	router.POST("/price-check", func(c *gin.Context) { c.Set(userContextKey, repository.User{ID: 7, Role: repository.RoleInvoicer}) }, server.checkPrices)
	for name, body := range map[string]string{
		"не JSON":       `товары`,
		"без цены":      `{"currency":"USD","groups":[{"code":"8201100000","unit":"шт","products":[{"id":"p1","name":"Лопата","quantity":10}]}]}`,
		"нулевая цена":  `{"currency":"USD","groups":[{"code":"8201100000","unit":"шт","products":[{"id":"p1","name":"Лопата","quantity":10,"unitPrice":0}]}]}`,
		"отрицательная": `{"currency":"USD","groups":[{"code":"8201100000","unit":"шт","products":[{"id":"p1","name":"Лопата","quantity":10,"unitPrice":-1}]}]}`,
		"без групп":     `{"currency":"USD","groups":[]}`,
	} {
		request := httptest.NewRequest(http.MethodPost, "/price-check", strings.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request)
		if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"field":"groups"`) {
			t.Fatalf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
}
