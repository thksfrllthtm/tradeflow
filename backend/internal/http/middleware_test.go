package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/config"
	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/auth"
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
		if got := sectionAllowed(repository.User{Role: repository.RoleImporter}, http.MethodGet, path); got != want {
			t.Errorf("sectionAllowed(%s) = %v, ожидалось %v", path, got, want)
		}
	}
	// Остальные роли белым списком не ограничены.
	if !sectionAllowed(repository.User{Role: repository.RoleInvoicer}, http.MethodGet, "/api/util-fee") {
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

// Поставщику открыты вход и «Маркировки» (файлы и отправка логистике — как клиенту, TestMarkingSupplierShipment): склад
// клиента, склады логистики и импортёра, правило, ИИ и любой другой
// раздел — 403, записи администратора не действуют. На своём черновике действия сотрудников — тоже 403.
func TestSupplierSections(t *testing.T) {
	if !repository.ValidRole("supplier") || repository.RoleSupplier != "supplier" {
		t.Fatal("роль supplier недопустима")
	}
	supplier, repo := markingServer(repository.RoleSupplier)
	id := addFile(t, repo, "заказ.xlsx", ruleAskRow(t), "")
	draft := markingPath(id)
	if response := markingGet(supplier, "/api/marking/files"); response.Code != http.StatusOK {
		t.Errorf("поставщик GET /api/marking/files: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(supplier, http.MethodPost, "/api/marking/files", "{}"); response.Code == http.StatusForbidden || response.Code == http.StatusNotFound {
		t.Errorf("поставщик POST /api/marking/files: %d %s", response.Code, response.Body.String())
	}
	if response := markingGet(supplier, draft); response.Code != http.StatusOK || ruleKeysIn(response.Body.String()) != nil {
		t.Errorf("поставщик GET своего черновика: %d %s", response.Code, response.Body.String())
	}
	before := *repo.files[id]
	for _, route := range []struct{ method, path string }{
		{http.MethodPost, draft + "/photo-kinds"},
		{http.MethodPost, draft + "/photo-names"},
		{http.MethodPost, draft + "/rules"},
		{http.MethodPut, draft + "/stages"},
		{http.MethodPost, draft + "/open-marks"},
		{http.MethodPost, draft + "/return"},
		{http.MethodPost, draft + "/take"},
		{http.MethodPost, draft + "/release"},
		{http.MethodPut, draft + "/assignee"},
		{http.MethodGet, draft + "/shipments"},
		{http.MethodGet, "/api/marking/ai"},
		{http.MethodGet, "/api/marking/rules"},
		{http.MethodPost, "/api/marking/options"},
		{http.MethodGet, "/api/marking/stock"},
		{http.MethodGet, "/api/marking/cargo-stock"},
		{http.MethodGet, "/api/marking/importers"},
		{http.MethodGet, "/api/marking/importer-shipments"},
		{http.MethodGet, "/api/marking/importer-stock"},
		{http.MethodPost, "/api/marking/importer-stock/circulate"},
		{http.MethodGet, "/api/marking/client-shipments"},
		{http.MethodPost, "/api/marking/client-shipments/1/accept"},
		{http.MethodGet, "/api/goods-estimates"},
		{http.MethodGet, "/api/hints"},
		{http.MethodGet, "/api/tnved-nomenclature"},
		{http.MethodGet, "/api/code-decisions"},
		{http.MethodGet, "/api/util-fee"},
		{http.MethodGet, "/api/employees"},
		{http.MethodGet, "/api/translator/documents"},
		{http.MethodGet, "/api/nct/status"},
	} {
		response := serveMarking(supplier, true, httptest.NewRequest(route.method, route.path, strings.NewReader("{}")))
		if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), `"code":"forbidden"`) {
			t.Errorf("поставщик %s %s: %d %s", route.method, route.path, response.Code, response.Body.String())
		}
	}
	if !reflectEqualFile(before, *repo.files[id]) || len(repo.settings) != 0 {
		t.Error("поставщик изменил данные запрещёнными действиями")
	}
	if response := markingGet(supplier, "/api/auth/me"); response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"role":"supplier"`) {
		t.Errorf("поставщик GET /api/auth/me: %d %s", response.Code, response.Body.String())
	}
	// Выход — без requireUser (роль не проверяется), белый список его тоже пропускает.
	if !sectionAllowed(repository.User{Role: repository.RoleSupplier}, http.MethodPost, "/api/auth/logout") {
		t.Error("поставщику закрыт выход")
	}
	open := repository.User{Role: repository.RoleSupplier, Access: repository.SectionAccess{repository.SectionEstimates: true}}
	if open.Can(repository.SectionEstimates) || sectionAllowed(open, http.MethodGet, "/api/goods-estimates") {
		t.Error("поставщику открыт раздел записью администратора")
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
		{http.MethodPost, "/api/nct/batches/1/rows/set"},
	} {
		response := httptest.NewRecorder()
		server.Router().ServeHTTP(response, httptest.NewRequest(route.method, route.path, nil))
		if response.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s: expected 401, got %d", route.method, route.path, response.Code)
		}
	}
}

// Разделы поверх роли (users.section_access) на настоящем Router: импортёру открытые разделы расширяют белый список,
// инвойсеру закрытые — 403, администратору записи не мешают, клиенту не помогают, переводчику со сметами открыты база
// решений и справочник товаров. Пройти — значит не 401 и не 403 (обработчики без БД могут ответить иначе).
func TestSectionAccessOverRole(t *testing.T) {
	for _, tc := range []struct {
		role         string
		access       repository.SectionAccess
		method, path string
		forbidden    bool
	}{
		{repository.RoleImporter, repository.SectionAccess{repository.SectionEstimates: true, repository.SectionUtilFee: true}, http.MethodGet, "/api/goods-estimates", false},
		{repository.RoleImporter, repository.SectionAccess{repository.SectionEstimates: true, repository.SectionUtilFee: true}, http.MethodPost, "/api/goods/calculate", false},
		{repository.RoleImporter, repository.SectionAccess{repository.SectionEstimates: true, repository.SectionUtilFee: true}, http.MethodGet, "/api/util-fee", false},
		{repository.RoleImporter, repository.SectionAccess{repository.SectionEstimates: true, repository.SectionUtilFee: true}, http.MethodGet, "/api/rates/nbk", false},
		{repository.RoleImporter, repository.SectionAccess{repository.SectionEstimates: true, repository.SectionUtilFee: true}, http.MethodGet, "/api/tnved-agent/sessions", false},
		{repository.RoleImporter, repository.SectionAccess{repository.SectionEstimates: true, repository.SectionUtilFee: true}, http.MethodPost, "/api/export-check", true},
		{repository.RoleImporter, repository.SectionAccess{repository.SectionEstimates: true, repository.SectionUtilFee: true}, http.MethodGet, "/api/ceramics/status", true},
		{repository.RoleInvoicer, repository.SectionAccess{repository.SectionEstimates: false, repository.SectionUtilFee: false}, http.MethodGet, "/api/goods-estimates", true},
		{repository.RoleInvoicer, repository.SectionAccess{repository.SectionEstimates: false, repository.SectionUtilFee: false}, http.MethodPost, "/api/goods/calculate", true},
		{repository.RoleInvoicer, repository.SectionAccess{repository.SectionEstimates: false, repository.SectionUtilFee: false}, http.MethodGet, "/api/util-fee", true},
		{repository.RoleInvoicer, repository.SectionAccess{repository.SectionEstimates: false, repository.SectionUtilFee: false}, http.MethodPost, "/api/util-fee", true},
		{repository.RoleInvoicer, repository.SectionAccess{repository.SectionEstimates: false, repository.SectionUtilFee: false}, http.MethodPost, "/api/util-fee/rows", true},
		{repository.RoleAdmin, repository.SectionAccess{repository.SectionEstimates: false}, http.MethodGet, "/api/goods-estimates", false},
		{repository.RoleClient, repository.SectionAccess{repository.SectionEstimates: true}, http.MethodGet, "/api/goods-estimates", true},
		{repository.RoleCargo, repository.SectionAccess{repository.SectionUtilFee: true}, http.MethodGet, "/api/util-fee", true},
		{repository.RoleTranslator, repository.SectionAccess{repository.SectionEstimates: true}, http.MethodGet, "/api/code-decisions", false},
		{repository.RoleTranslator, repository.SectionAccess{repository.SectionEstimates: true}, http.MethodGet, "/api/goods-estimates", false},
		{repository.RoleTranslator, nil, http.MethodGet, "/api/code-decisions", true},
		// «Изменить для всех» в НКТ — те же права, что у правки строки: инвойсеру без раздела NTIN — 403.
		{repository.RoleInvoicer, nil, http.MethodPost, "/api/nct/batches/1/rows/set", true},
		{repository.RoleInvoicer, nil, http.MethodPatch, "/api/nct/rows/1", true},
	} {
		server, _ := markingServer(tc.role)
		server.auth = auth.NewAuthService(sessionUser{user: repository.User{ID: 1, Email: "a@test", Role: tc.role, Access: tc.access}}, time.Hour)
		response := serveMarking(server, true, httptest.NewRequest(tc.method, tc.path, strings.NewReader("{}")))
		if (response.Code == http.StatusForbidden) != tc.forbidden || response.Code == http.StatusUnauthorized {
			t.Errorf("%s %v %s %s: %d %s", tc.role, tc.access, tc.method, tc.path, response.Code, response.Body.String())
		}
	}
	// /api/auth/me отдаёт записи; без записей — {}, не null.
	for access, want := range map[string]repository.SectionAccess{`"access":{}`: nil, `"access":{"estimates":true}`: {repository.SectionEstimates: true}} {
		server, _ := markingServer(repository.RoleImporter)
		server.auth = auth.NewAuthService(sessionUser{user: repository.User{ID: 1, Email: "a@test", Role: repository.RoleImporter, Access: want}}, time.Hour)
		if response := markingGet(server, "/api/auth/me"); response.Code != http.StatusOK || !strings.Contains(response.Body.String(), access) {
			t.Errorf("GET /api/auth/me: %d %s, ожидалось %s", response.Code, response.Body.String(), access)
		}
	}
}
