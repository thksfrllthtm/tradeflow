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

// routerAs runs requireAdmin for a signed-in user with the given role.
func routerAs(role string) *gin.Engine {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
	router := gin.New()
	signedIn := func(c *gin.Context) { c.Set(userContextKey, repository.User{ID: 7, Role: role}) }
	router.POST("/admin-only", signedIn, server.requireAdmin, func(c *gin.Context) { c.Status(http.StatusNoContent) })
	router.GET("/translator-only", signedIn, server.requireTranslator, func(c *gin.Context) { c.Status(http.StatusNoContent) })
	router.GET("/not-translator", signedIn, server.requireNotTranslator, func(c *gin.Context) { c.Status(http.StatusNoContent) })
	router.GET("/nct-only", signedIn, server.requireNCT, func(c *gin.Context) { c.Status(http.StatusNoContent) })
	router.GET("/estimates", signedIn, server.requireEstimates, func(c *gin.Context) { c.Status(http.StatusNoContent) })
	router.GET("/ceramics", signedIn, server.requireCeramics, func(c *gin.Context) { c.Status(http.StatusNoContent) })
	router.GET("/marking", signedIn, server.requireMarking, func(c *gin.Context) { c.Status(http.StatusNoContent) })
	router.GET("/export-check", signedIn, server.requireExportCheck, func(c *gin.Context) { c.Status(http.StatusNoContent) })
	router.GET("/scope", signedIn, func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"scope": estimateScope(c)}) })
	return router
}

func TestRequireAdminAllowsOnlyAdministrators(t *testing.T) {
	for role, want := range map[string]int{
		repository.RoleAdmin:      http.StatusNoContent,
		repository.RoleInvoicer:   http.StatusForbidden,
		repository.RoleTranslator: http.StatusForbidden,
		repository.RoleBroker:     http.StatusForbidden,
		repository.RoleAccountant: http.StatusForbidden,
		repository.RoleImporter:   http.StatusForbidden,
		repository.RoleClient:     http.StatusForbidden,
		repository.RoleModerator:  http.StatusForbidden,
		"":                        http.StatusForbidden,
	} {
		response := httptest.NewRecorder()
		routerAs(role).ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/admin-only", nil))
		if response.Code != want {
			t.Fatalf("role %q: expected %d, got %d", role, want, response.Code)
		}
	}
}

func TestRequireTranslatorAllowsTranslatorsAndAdministrators(t *testing.T) {
	for role, want := range map[string]int{
		repository.RoleAdmin:      http.StatusNoContent,
		repository.RoleTranslator: http.StatusNoContent,
		repository.RoleBroker:     http.StatusForbidden,
		repository.RoleInvoicer:   http.StatusForbidden,
		repository.RoleAccountant: http.StatusForbidden,
		repository.RoleImporter:   http.StatusForbidden,
		repository.RoleClient:     http.StatusForbidden,
		repository.RoleModerator:  http.StatusForbidden,
		"":                        http.StatusForbidden,
	} {
		response := httptest.NewRecorder()
		routerAs(role).ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/translator-only", nil))
		if response.Code != want {
			t.Fatalf("role %q: expected %d, got %d", role, want, response.Code)
		}
	}
}

func TestRequireNCTAllowsAccountantsAndAdministrators(t *testing.T) {
	for role, want := range map[string]int{
		repository.RoleAdmin:      http.StatusNoContent,
		repository.RoleAccountant: http.StatusNoContent,
		repository.RoleInvoicer:   http.StatusForbidden,
		repository.RoleTranslator: http.StatusForbidden,
		repository.RoleBroker:     http.StatusForbidden,
		repository.RoleImporter:   http.StatusForbidden,
		repository.RoleClient:     http.StatusForbidden,
		repository.RoleModerator:  http.StatusForbidden,
		"":                        http.StatusForbidden,
	} {
		response := httptest.NewRecorder()
		routerAs(role).ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/nct-only", nil))
		if response.Code != want {
			t.Fatalf("role %q: expected %d, got %d", role, want, response.Code)
		}
	}
}

func TestRequireMarkingAllowsImportersClientsAndAdministrators(t *testing.T) {
	for role, want := range map[string]int{
		repository.RoleAdmin:      http.StatusNoContent,
		repository.RoleImporter:   http.StatusNoContent,
		repository.RoleClient:     http.StatusNoContent,
		repository.RoleModerator:  http.StatusNoContent,
		repository.RoleInvoicer:   http.StatusForbidden,
		repository.RoleTranslator: http.StatusForbidden,
		repository.RoleBroker:     http.StatusForbidden,
		repository.RoleAccountant: http.StatusForbidden,
		"":                        http.StatusForbidden,
	} {
		response := httptest.NewRecorder()
		routerAs(role).ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/marking", nil))
		if response.Code != want {
			t.Fatalf("role %q: expected %d, got %d", role, want, response.Code)
		}
	}
}

// Импортеру — вход, «Маркировки», чат справки на главной, группа «Коды ТН ВЭД» и GET /api/hints; клиенту — только вход
// и «Маркировки» (белые списки requireUser на настоящем Router). Остальное — 403 forbidden; для администратора те же
// маршруты не 403, то есть закрывают белый список и проверки ролей, а не сам маршрут.
func TestRequireUserLimitsImporterAndClient(t *testing.T) {
	for _, route := range []struct{ method, path string }{
		{http.MethodGet, "/api/util-fee"},
		{http.MethodPost, "/api/util-fee"},
		{http.MethodGet, "/api/rates/nbk"},
		{http.MethodPost, "/api/goods/parse-xlsx"},
		{http.MethodGet, "/api/goods-estimates"},
		{http.MethodPost, "/api/export-check"},
		{http.MethodGet, "/api/ceramics/status"},
		{http.MethodGet, "/api/translator/documents"},
		{http.MethodGet, "/api/nct/status"},
		// Подбор кода по сметам закрывает requireEstimates, хотя /api/tnved-agent/ в белом списке импортера.
		{http.MethodGet, "/api/tnved-agent/sessions"},
		{http.MethodPost, "/api/tnved-agent/sessions"},
	} {
		for _, role := range []string{repository.RoleImporter, repository.RoleClient} {
			limited, _ := markingServer(role)
			response := serveMarking(limited, true, httptest.NewRequest(route.method, route.path, nil))
			if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), `"code":"forbidden"`) {
				t.Errorf("%s %s %s: %d %s", role, route.method, route.path, response.Code, response.Body.String())
			}
		}
		admin, _ := markingServer(repository.RoleAdmin)
		if response := serveMarking(admin, true, httptest.NewRequest(route.method, route.path, nil)); response.Code == http.StatusForbidden {
			t.Errorf("администратор %s %s: 403 — проверка не отличает импортера", route.method, route.path)
		}
	}
	// PUT /api/hints и импорт справочников правит только администратор: импортеру 403, хотя чтение открыто. Клиенту
	// открыты только вход и «Маркировки».
	for _, route := range []struct {
		method, path     string
		importer, client bool // запрещено
	}{
		{http.MethodPut, "/api/hints", true, true},
		{http.MethodPost, "/api/tnved-nomenclature/import", true, true},
		{http.MethodPost, "/api/code-decisions/import", true, true},
		{http.MethodGet, "/api/hints", false, true},
		{http.MethodGet, "/api/auth/me", false, false},
		{http.MethodGet, "/api/marking/files", false, false},
		{http.MethodGet, "/api/tnved-nomenclature", false, true},
		{http.MethodPost, "/api/tnved-nomenclature/lookup", false, true},
		{http.MethodGet, "/api/tnved-antidumping", false, true},
		{http.MethodGet, "/api/risk-indicators", false, true},
		{http.MethodGet, "/api/trademarks", false, true},
		{http.MethodGet, "/api/product-directory", false, true},
		{http.MethodGet, "/api/code-decisions", false, true},
		{http.MethodGet, "/api/tnved-agent/reference", false, true},
		{http.MethodGet, "/api/photos/x", false, true},
	} {
		for role, forbidden := range map[string]bool{repository.RoleImporter: route.importer, repository.RoleClient: route.client} {
			limited, _ := markingServer(role)
			response := serveMarking(limited, true, httptest.NewRequest(route.method, route.path, strings.NewReader("{}")))
			if (response.Code == http.StatusForbidden) != forbidden || response.Code == http.StatusUnauthorized {
				t.Errorf("%s %s %s: %d %s", role, route.method, route.path, response.Code, response.Body.String())
			}
		}
	}
	for _, role := range []string{repository.RoleImporter, repository.RoleClient} {
		limited, _ := markingServer(role)
		if response := markingGet(limited, "/api/auth/me"); response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"role":"`+role+`"`) {
			t.Errorf("%s GET /api/auth/me: %d %s", role, response.Code, response.Body.String())
		}
	}
	// Префикс — целый сегмент пути: /api/trademarksX под /api/trademarks не попадает.
	for path, want := range map[string]bool{"/api/trademarks": true, "/api/trademarks/logo": true, "/api/trademarksX": false, "/api/authX": false} {
		if got := sectionAllowed(repository.RoleImporter, http.MethodGet, path); got != want {
			t.Errorf("sectionAllowed(%s) = %v, ожидалось %v", path, got, want)
		}
	}
	// Остальные роли белым списком не ограничены.
	if !sectionAllowed(repository.RoleInvoicer, http.MethodGet, "/api/util-fee") {
		t.Error("инвойсер ограничен белым списком")
	}
}

// Импортер и клиент — допустимые роли, прежнего «маркировщика» больше нет.
func TestValidRoleImporterAndClient(t *testing.T) {
	for role, want := range map[string]bool{"importer": true, "client": true, "marker": false, "moderator": true} {
		if got := repository.ValidRole(role); got != want {
			t.Errorf("ValidRole(%q) = %v, ожидалось %v", role, got, want)
		}
	}
}

func TestRequireEstimatesBlocksTranslatorsAccountantsAndImporters(t *testing.T) {
	for role, want := range map[string]int{
		repository.RoleAdmin:      http.StatusNoContent,
		repository.RoleInvoicer:   http.StatusNoContent,
		repository.RoleBroker:     http.StatusNoContent,
		repository.RoleTranslator: http.StatusForbidden,
		repository.RoleAccountant: http.StatusForbidden,
		repository.RoleImporter:   http.StatusForbidden,
		repository.RoleModerator:  http.StatusNoContent,
	} {
		response := httptest.NewRecorder()
		routerAs(role).ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/estimates", nil))
		if response.Code != want {
			t.Fatalf("role %q: expected %d, got %d", role, want, response.Code)
		}
	}
}

func TestRequireCeramicsBlocksTranslatorsAccountantsBrokersAndImporters(t *testing.T) {
	for role, want := range map[string]int{
		repository.RoleAdmin:      http.StatusNoContent,
		repository.RoleInvoicer:   http.StatusNoContent,
		repository.RoleBroker:     http.StatusForbidden,
		repository.RoleTranslator: http.StatusForbidden,
		repository.RoleAccountant: http.StatusForbidden,
		repository.RoleImporter:   http.StatusForbidden,
		repository.RoleModerator:  http.StatusNoContent,
	} {
		response := httptest.NewRecorder()
		routerAs(role).ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/ceramics", nil))
		if response.Code != want {
			t.Fatalf("role %q: expected %d, got %d", role, want, response.Code)
		}
	}
}

func TestRequireExportCheckBlocksAccountantsBrokersAndImporters(t *testing.T) {
	for role, want := range map[string]int{
		repository.RoleAdmin:      http.StatusNoContent,
		repository.RoleInvoicer:   http.StatusNoContent,
		repository.RoleBroker:     http.StatusForbidden,
		repository.RoleTranslator: http.StatusNoContent,
		repository.RoleAccountant: http.StatusForbidden,
		repository.RoleImporter:   http.StatusForbidden,
		repository.RoleModerator:  http.StatusNoContent,
	} {
		response := httptest.NewRecorder()
		routerAs(role).ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/export-check", nil))
		if response.Code != want {
			t.Fatalf("role %q: expected %d, got %d", role, want, response.Code)
		}
	}
}

func TestRequireNotTranslatorBlocksOnlyTranslators(t *testing.T) {
	for role, want := range map[string]int{
		repository.RoleAdmin:      http.StatusNoContent,
		repository.RoleInvoicer:   http.StatusNoContent,
		repository.RoleBroker:     http.StatusNoContent,
		repository.RoleAccountant: http.StatusNoContent,
		repository.RoleTranslator: http.StatusForbidden,
		// Импортеру справочник товаров и база решений открыты, как бухгалтеру.
		repository.RoleImporter:  http.StatusNoContent,
		repository.RoleModerator: http.StatusNoContent,
	} {
		response := httptest.NewRecorder()
		routerAs(role).ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/not-translator", nil))
		if response.Code != want {
			t.Fatalf("role %q: expected %d, got %d", role, want, response.Code)
		}
	}
}

func TestEstimateScopeLetsOnlyAdministratorsSeeEveryone(t *testing.T) {
	for role, want := range map[string]string{
		repository.RoleAdmin:      `{"scope":-1}`,
		repository.RoleInvoicer:   `{"scope":7}`,
		repository.RoleBroker:     `{"scope":7}`,
		repository.RoleAccountant: `{"scope":7}`,
		repository.RoleImporter:   `{"scope":7}`,
		repository.RoleClient:     `{"scope":7}`,
		repository.RoleModerator:  `{"scope":7}`,
	} {
		response := httptest.NewRecorder()
		routerAs(role).ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/scope", nil))
		if response.Body.String() != want {
			t.Fatalf("role %q: expected %s, got %s", role, want, response.Body.String())
		}
	}
}

func TestEmployeesAndDirectoryChangesRequireSession(t *testing.T) {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
	for _, route := range []struct{ method, path string }{
		{http.MethodGet, "/api/employees"},
		{http.MethodPost, "/api/employees"},
		{http.MethodPost, "/api/product-directory"},
		{http.MethodPatch, "/api/product-directory/1"},
		{http.MethodGet, "/api/tnved-nomenclature"},
		{http.MethodPost, "/api/tnved-nomenclature/lookup"},
		{http.MethodPost, "/api/tnved-nomenclature/import"},
		{http.MethodPost, "/api/util-fee"},
		{http.MethodPost, "/api/export-check"},
		{http.MethodPost, "/api/tnved-kz-rates/excel"},
		{http.MethodPost, "/api/tnved-kz-rates/import-pdf"},
		{http.MethodPost, "/api/tnved-kz-rates/import"},
		{http.MethodGet, "/api/code-decisions"},
		{http.MethodPost, "/api/code-decisions"},
		{http.MethodPost, "/api/code-decisions/import"},
		{http.MethodPost, "/api/code-decisions/1/verify"},
		{http.MethodGet, "/api/tnved-agent/status"},
		{http.MethodPost, "/api/tnved-agent/sessions"},
		{http.MethodGet, "/api/tnved-agent/sessions/1"},
		{http.MethodPost, "/api/tnved-agent/sessions/1/apply"},
		{http.MethodPost, "/api/tnved-agent/sessions/1/documents"},
		{http.MethodGet, "/api/translator/documents"},
		{http.MethodPost, "/api/translator/documents"},
		{http.MethodDelete, "/api/translator/documents/1"},
		{http.MethodPost, "/api/translator/documents/1/translate"},
		{http.MethodGet, "/api/translator/documents/1/export"},
		{http.MethodPatch, "/api/translator/segments/1"},
		{http.MethodPost, "/api/translator/segments/1/retranslate"},
		{http.MethodGet, "/api/nct/batches"},
		{http.MethodPut, "/api/nct/settings"},
		{http.MethodPost, "/api/nct/dictionaries/import"},
	} {
		response := httptest.NewRecorder()
		server.Router().ServeHTTP(response, httptest.NewRequest(route.method, route.path, nil))
		if response.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s: expected 401, got %d", route.method, route.path, response.Code)
		}
	}
}
