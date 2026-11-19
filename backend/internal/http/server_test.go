package httpapi

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/config"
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
