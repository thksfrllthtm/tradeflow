package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"maps"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/config"
	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/auth"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
	"github.com/gin-gonic/gin"
	"github.com/xuri/excelize/v2"
)

// sessionUser — сессия из cookie принадлежит этому сотруднику (остальные методы AuthRepository тесту не нужны).
type sessionUser struct {
	auth.AuthRepository
	user repository.User
}

func (s sessionUser) UserBySessionToken(context.Context, string) (repository.User, error) {
	return s.user, nil
}

// markingRepository — память решений и настроек маркировок без БД.
type markingRepository struct {
	saved    []string
	settings map[string]string
}

func (r *markingRepository) MarkingDecisions(context.Context) (map[string]string, error) {
	return map[string]string{}, nil
}

func (r *markingRepository) SaveMarkingDecision(_ context.Context, field, sourceKey, source, value string, userID int64) error {
	r.saved = append(r.saved, strings.Join([]string{field, sourceKey, source, value}, "|"))
	if userID != 1 {
		return errors.New("не тот сотрудник")
	}
	return nil
}

func (r *markingRepository) Setting(_ context.Context, key string) (string, error) {
	return r.settings[key], nil
}

func (r *markingRepository) SaveSetting(_ context.Context, key, value string, _ int64) error {
	r.settings[key] = value
	return nil
}

// markingSlot — модель слота; ни один тест не должен до неё дойти (ИИ в тестах не вызывается).
type markingSlot struct {
	name   string
	models []string
	calls  int
}

func (m *markingSlot) Name() string     { return m.name }
func (m *markingSlot) Configured() bool { return false }
func (m *markingSlot) Vision() bool     { return false }
func (m *markingSlot) Models() []string { return m.models }
func (m *markingSlot) AskJSONImages(context.Context, string, string, []string) (string, error) {
	m.calls++
	return "", errors.New("ИИ в тестах не вызывается")
}
func (m *markingSlot) AskJSON(context.Context, string, string) (string, error) {
	m.calls++
	return "", errors.New("ИИ в тестах не вызывается")
}

// markingServer — настоящий сервер и маршруты; вход — сессией сотрудника role ("" — без входа).
func markingServer(role string) (*Server, *markingRepository) {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
	server.auth = auth.NewAuthService(sessionUser{user: repository.User{ID: 1, Email: "a@test", Role: role}}, time.Hour)
	repo := &markingRepository{settings: map[string]string{}}
	server.marking = marking.NewService(repo, slotSource(&markingSlot{name: "first"}, &markingSlot{name: "second"}))
	return server, repo
}

// slotSource — источник слотов маркировок: выбранная модель из chosen по имени, иначе модель агента first, second.
func slotSource(first, second marking.SlotModel, chosen ...marking.SlotModel) func(bool, string) marking.SlotModel {
	return func(isFirst bool, model string) marking.SlotModel {
		for _, slot := range chosen {
			if slot.Name() == model {
				return slot
			}
		}
		if isFirst {
			return first
		}
		return second
	}
}

// serveMarking — запрос через настоящий Router. Журнал действий пишется в БД уже после ответа, а БД в тестах нет
// (s.actions nil): панику записи в журнал гасим, код и тело ответа к этому моменту уже записаны.
func serveMarking(server *Server, signedIn bool, request *http.Request) *httptest.ResponseRecorder {
	if signedIn {
		request.AddCookie(&http.Cookie{Name: "test_session", Value: "token"})
	}
	response := httptest.NewRecorder()
	func() {
		defer func() { _ = recover() }()
		server.Router().ServeHTTP(response, request)
	}()
	return response
}

var markingRoutes = []struct{ method, path, body string }{
	{http.MethodPost, "/api/marking/parse", ""},
	{http.MethodPost, "/api/marking/decisions", `{"field":"lining","source":"Экокожа","value":"Искусственная кожа"}`},
	{http.MethodPost, "/api/marking/export", `{"rows":[]}`},
	{http.MethodPost, "/api/marking/check", ""},
	{http.MethodGet, "/api/marking/ai", ""},
	{http.MethodPut, "/api/marking/ai", `{"firstEnabled":true,"secondEnabled":true}`},
}

// Маркировки — только администратору: без входа 401, сотрудникам 403 на настоящих маршрутах.
func TestMarkingRoutesRequireAdmin(t *testing.T) {
	for _, route := range markingRoutes {
		server, _ := markingServer(repository.RoleAdmin)
		response := serveMarking(server, false, httptest.NewRequest(route.method, route.path, strings.NewReader(route.body)))
		if response.Code != http.StatusUnauthorized {
			t.Errorf("без входа %s %s: %d", route.method, route.path, response.Code)
		}
		for _, role := range []string{repository.RoleInvoicer, repository.RoleTranslator, repository.RoleBroker, repository.RoleAccountant} {
			server, repo := markingServer(role)
			response := serveMarking(server, true, httptest.NewRequest(route.method, route.path, strings.NewReader(route.body)))
			if response.Code != http.StatusForbidden {
				t.Errorf("%s %s %s: %d", role, route.method, route.path, response.Code)
			}
			if len(repo.saved) != 0 || len(repo.settings) != 0 {
				t.Errorf("%s %s %s: изменены данные %v %v", role, route.method, route.path, repo.saved, repo.settings)
			}
		}
	}
	// Администратор проходит проверку прав на тех же маршрутах.
	server, _ := markingServer(repository.RoleAdmin)
	if response := serveMarking(server, true, httptest.NewRequest(http.MethodGet, "/api/marking/ai", nil)); response.Code != http.StatusOK {
		t.Errorf("администратор GET /api/marking/ai: %d %s", response.Code, response.Body.String())
	}
}

func multipartRequest(t *testing.T, fileName string, content []byte, sheet string) *http.Request {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	if fileName != "" {
		part, err := writer.CreateFormFile("file", fileName)
		if err != nil {
			t.Fatal(err)
		}
		part.Write(content)
	}
	if sheet != "" {
		writer.WriteField("sheet", sheet)
	}
	writer.Close()
	request := httptest.NewRequest(http.MethodPost, "/api/marking/parse", &body)
	request.Header.Set("Content-Type", writer.FormDataContentType())
	return request
}

func TestParseMarking(t *testing.T) {
	volkova, err := os.ReadFile(filepath.Join("..", "service", "marking", "testdata", "volkova.xlsx"))
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, fileName, sheet string
		content               []byte
		wantField             string
	}{
		{"не Excel", "заказ.csv", "", volkova, "file"},
		{"без файла", "", "", nil, "file"},
		{"битый xlsx", "заказ.xlsx", "", []byte("не excel"), "file"},
		{"нет листа", "volkova.xlsx", "Нет такого", volkova, "sheet"},
	} {
		server, _ := markingServer(repository.RoleAdmin)
		response := serveMarking(server, true, multipartRequest(t, tc.fileName, tc.content, tc.sheet))
		var body struct {
			Error struct{ Field string } `json:"error"`
		}
		json.Unmarshal(response.Body.Bytes(), &body)
		if response.Code != http.StatusBadRequest || body.Error.Field != tc.wantField {
			t.Errorf("%s: %d %s", tc.name, response.Code, response.Body.String())
		}
	}

	server, _ := markingServer(repository.RoleAdmin)
	response := serveMarking(server, true, multipartRequest(t, "volkova.xlsx", volkova, ""))
	if response.Code != http.StatusOK {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	var result struct {
		FileName string   `json:"fileName"`
		Sheets   []string `json:"sheets"`
		Sheet    string   `json:"sheet"`
		Fields   []struct {
			Key     string   `json:"key"`
			Options []string `json:"options"`
		} `json:"fields"`
		Rows []struct {
			SourceRow int                     `json:"sourceRow"`
			Cells     map[string]marking.Cell `json:"cells"`
		} `json:"rows"`
		AI *struct {
			Used  []string `json:"used"`
			Error *string  `json:"error"`
		} `json:"ai"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.FileName != "volkova.xlsx" || result.Sheet != "Обработка" || len(result.Sheets) != 3 || len(result.Fields) != 15 || len(result.Rows) == 0 {
		t.Fatalf("ответ: файл %q, лист %q, листы %v, полей %d, строк %d", result.FileName, result.Sheet, result.Sheets, len(result.Fields), len(result.Rows))
	}
	if result.Fields[0].Key != "brand" || len(result.Fields[0].Options) == 0 || result.Fields[1].Key != "article" || result.Fields[1].Options != nil {
		t.Errorf("поля: %+v", result.Fields[:2])
	}
	if result.AI == nil || result.AI.Used == nil || len(result.AI.Used) != 0 || result.AI.Error == nil || *result.AI.Error != "" {
		t.Errorf("ai: %s", response.Body.String()[strings.LastIndex(response.Body.String(), `"ai"`):])
	}
	for _, row := range result.Rows {
		if len(row.Cells) != 15 || row.SourceRow < 2 {
			t.Fatalf("строка %d: %d ячеек", row.SourceRow, len(row.Cells))
		}
		for key, cell := range row.Cells {
			if cell.Status == marking.StatusPending {
				t.Errorf("строка %d, %s: pending в ответе", row.SourceRow, key)
			}
		}
	}
}

// Решения проверяются обработчиком напрямую: 204 gin отправляет только после журнала действий, а журналу нужна БД.
func TestSaveMarkingDecision(t *testing.T) {
	send := func(body string) (*httptest.ResponseRecorder, *markingRepository) {
		server, repo := markingServer(repository.RoleAdmin)
		router := gin.New()
		signedIn := func(c *gin.Context) { c.Set(userContextKey, repository.User{ID: 1, Role: repository.RoleAdmin}) }
		router.POST("/decisions", signedIn, server.saveMarkingDecision)
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/decisions", strings.NewReader(body)))
		return response, repo
	}
	for _, tc := range []struct{ name, body, wantField string }{
		{"значения нет в списке", `{"field":"lining","source":"Экокожа","value":"Экокожа"}`, "value"},
		{"поле не список", `{"field":"article","source":"A1","value":"A1"}`, "field"},
		{"пустой источник", `{"field":"lining","source":" ","value":"Текстиль"}`, "source"},
		{"длинный источник", `{"field":"lining","source":"` + strings.Repeat("я", 501) + `","value":"Текстиль"}`, "source"},
		{"не JSON", `решение`, ""},
	} {
		response, repo := send(tc.body)
		if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"field":"`+tc.wantField+`"`) || len(repo.saved) != 0 {
			t.Errorf("%s: %d %s, записано %v", tc.name, response.Code, response.Body.String(), repo.saved)
		}
	}
	response, repo := send(`{"field":"lining","source":"ЭкоКожа ","value":"Искусственная кожа"}`)
	if response.Code != http.StatusNoContent || len(repo.saved) != 1 || repo.saved[0] != "lining|экокожа|ЭкоКожа |Искусственная кожа" {
		t.Errorf("%d %s, записано %v", response.Code, response.Body.String(), repo.saved)
	}
}

func TestExportMarking(t *testing.T) {
	server, _ := markingServer(repository.RoleAdmin)
	body := `{"fileName":"заказ.xls","rows":[{"cells":{"brand":{"value":"BONAVI","status":"ok"},"upper":{"value":"","status":"ask"}}}]}`
	response := serveMarking(server, true, httptest.NewRequest(http.MethodPost, "/api/marking/export", strings.NewReader(body)))
	if response.Code != http.StatusOK {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	if got := response.Header().Get("Content-Type"); got != "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" {
		t.Errorf("Content-Type %q", got)
	}
	disposition := response.Header().Get("Content-Disposition")
	const marker = "filename*=UTF-8''"
	at := strings.Index(disposition, marker)
	if at < 0 || !strings.HasPrefix(disposition, "attachment;") {
		t.Fatalf("Content-Disposition %q", disposition)
	}
	if name, err := url.PathUnescape(disposition[at+len(marker):]); err != nil || name != "заказ — маркировки.xlsx" {
		t.Errorf("имя файла %q (%v)", name, err)
	}
	book, err := excelize.OpenReader(bytes.NewReader(response.Body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	defer book.Close()
	if header, _ := book.GetCellValue(book.GetSheetName(0), "A1"); header != "Торговая марка" {
		t.Errorf("A1 %q", header)
	}
	if value, _ := book.GetCellValue(book.GetSheetName(0), "A2"); value != "BONAVI" {
		t.Errorf("A2 %q", value)
	}

	// Без имени файла — «маркировки.xlsx»; не JSON и больше 5000 строк — 400.
	response = serveMarking(server, true, httptest.NewRequest(http.MethodPost, "/api/marking/export", strings.NewReader(`{"rows":[]}`)))
	if disposition := response.Header().Get("Content-Disposition"); response.Code != http.StatusOK || !strings.HasSuffix(disposition, url.PathEscape("маркировки.xlsx")) {
		t.Errorf("без имени: %d %q", response.Code, disposition)
	}
	tooMany := `{"rows":[` + strings.TrimSuffix(strings.Repeat(`{"cells":{}},`, marking.MaxRows+1), ",") + `]}`
	for name, body := range map[string]string{"не JSON": "таблица", "больше 5000 строк": tooMany} {
		response := serveMarking(server, true, httptest.NewRequest(http.MethodPost, "/api/marking/export", strings.NewReader(body)))
		if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"field":"rows"`) {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
}

func TestMarkingAISettings(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	response := serveMarking(server, true, httptest.NewRequest(http.MethodGet, "/api/marking/ai", nil))
	// Слоты не настроены — выбора нет: models пустой массив.
	want := `{"first":{"name":"first","enabled":true,"available":false,"models":[]},"second":{"name":"second","enabled":true,"available":false,"models":[]}}`
	if response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("GET: %d %s", response.Code, response.Body.String())
	}
	response = serveMarking(server, true, httptest.NewRequest(http.MethodPut, "/api/marking/ai", strings.NewReader(`{"firstEnabled":true,"secondEnabled":false}`)))
	want = `{"first":{"name":"first","enabled":true,"available":false,"models":[]},"second":{"name":"second","enabled":false,"available":false,"models":[]}}`
	if response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("PUT: %d %s", response.Code, response.Body.String())
	}
	if repo.settings["marking_ai_first_enabled"] != "true" || repo.settings["marking_ai_second_enabled"] != "false" {
		t.Errorf("настройки %v", repo.settings)
	}
	response = serveMarking(server, true, httptest.NewRequest(http.MethodPut, "/api/marking/ai", strings.NewReader(`модели`)))
	if response.Code != http.StatusBadRequest {
		t.Errorf("PUT не JSON: %d", response.Code)
	}
}

// Без одного из переключателей — 400 и настройки не трогаются (иначе пропущенный молча выключал бы модель).
func TestMarkingAISettingsRequiresBoth(t *testing.T) {
	for _, body := range []string{`{"firstEnabled":true}`, `{"secondEnabled":false}`, `{}`, `{"firstEnabled":null,"secondEnabled":true}`} {
		server, repo := markingServer(repository.RoleAdmin)
		response := serveMarking(server, true, httptest.NewRequest(http.MethodPut, "/api/marking/ai", strings.NewReader(body)))
		if response.Code != http.StatusBadRequest || len(repo.settings) != 0 {
			t.Errorf("%s: %d %s, настройки %v", body, response.Code, response.Body.String(), repo.settings)
		}
	}
	server, repo := markingServer(repository.RoleAdmin)
	response := serveMarking(server, true, httptest.NewRequest(http.MethodPut, "/api/marking/ai", strings.NewReader(`{"firstEnabled":false,"secondEnabled":false}`)))
	if response.Code != http.StatusOK || repo.settings["marking_ai_first_enabled"] != "false" || repo.settings["marking_ai_second_enabled"] != "false" {
		t.Errorf("оба: %d %s, настройки %v", response.Code, response.Body.String(), repo.settings)
	}
}

// Выбор модели слота для маркировок: не задано — модель агента; не из списка — 400 и ничего не сохранено; без моделей
// в запросе выбор не сбрасывается.
func TestMarkingAIModels(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	claude := []string{"claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"}
	deepseek := []string{"deepseek-flash", "deepseek-v4-pro"}
	slot := func(name string, models []string) *checkSlot {
		return &checkSlot{markingSlot: markingSlot{name: name, models: models}}
	}
	server.marking = marking.NewService(repo, slotSource(slot("claude-sonnet-5-5", claude), slot("deepseek-v4-pro", deepseek),
		slot("claude-opus-5-5", claude), slot("deepseek-flash", deepseek)))
	put := func(body string) *httptest.ResponseRecorder {
		return serveMarking(server, true, httptest.NewRequest(http.MethodPut, "/api/marking/ai", strings.NewReader(body)))
	}

	response := serveMarking(server, true, httptest.NewRequest(http.MethodGet, "/api/marking/ai", nil))
	want := `{"first":{"name":"claude-sonnet-5-5","enabled":true,"available":true,"models":["claude-haiku-5-5","claude-sonnet-5-5","claude-opus-5-5"]},` +
		`"second":{"name":"deepseek-v4-pro","enabled":true,"available":true,"models":["deepseek-flash","deepseek-v4-pro"]}}`
	if response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("GET: %d %s", response.Code, response.Body.String())
	}

	response = put(`{"firstEnabled":true,"secondEnabled":false,"firstModel":"claude-opus-5-5","secondModel":""}`)
	want = `{"first":{"name":"claude-opus-5-5","enabled":true,"available":true,"models":["claude-haiku-5-5","claude-sonnet-5-5","claude-opus-5-5"]},` +
		`"second":{"name":"deepseek-v4-pro","enabled":false,"available":true,"models":["deepseek-flash","deepseek-v4-pro"]}}`
	if response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("PUT: %d %s", response.Code, response.Body.String())
	}
	saved := map[string]string{"marking_ai_first_enabled": "true", "marking_ai_second_enabled": "false", "marking_ai_first_model": "claude-opus-5-5"}
	if !maps.Equal(repo.settings, saved) {
		t.Errorf("настройки %v", repo.settings)
	}

	// Модель не из списка слота — 400 с полем, ни переключатели, ни вторая модель не сохранены.
	for body, field := range map[string]string{
		`{"firstEnabled":false,"secondEnabled":true,"firstModel":"claude-haiku-5-5","secondModel":"claude-opus-5-5"}`: "secondModel",
		`{"firstEnabled":false,"secondEnabled":true,"firstModel":"deepseek-flash","secondModel":"deepseek-flash"}`:    "firstModel",
	} {
		response := put(body)
		if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"field":"`+field+`"`) ||
			!strings.Contains(response.Body.String(), "в этом слоте выбрать нельзя") {
			t.Errorf("%s: %d %s", body, response.Code, response.Body.String())
		}
	}
	if !maps.Equal(repo.settings, saved) {
		t.Errorf("записано при ошибке: %v", repo.settings)
	}

	// Без моделей выбор не сбрасывается.
	response = put(`{"firstEnabled":true,"secondEnabled":true}`)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"first":{"name":"claude-opus-5-5"`) ||
		repo.settings["marking_ai_first_model"] != "claude-opus-5-5" {
		t.Errorf("без моделей: %d %s, настройки %v", response.Code, response.Body.String(), repo.settings)
	}
}

// checkSlot — настроенная сценарная модель проверки: на любой запрос отвечает reply (настоящий ИИ не вызывается).
type checkSlot struct {
	markingSlot
	reply string
	users []string
}

func (m *checkSlot) Configured() bool { return true }
func (m *checkSlot) AskJSON(_ context.Context, _, user string) (string, error) {
	m.calls++
	m.users = append(m.users, user)
	return m.reply, nil
}

// checkServer — сервер администратора, первый слот маркировок — checkSlot.
func checkServer(reply string) (*Server, *checkSlot) {
	server, repo := markingServer(repository.RoleAdmin)
	slot := &checkSlot{markingSlot: markingSlot{name: "checker"}, reply: reply}
	server.marking = marking.NewService(repo, slotSource(slot, &markingSlot{name: "second"}))
	return server, slot
}

// markingCheckRequest — multipart для /api/marking/check: поля формы и необязательный файл.
func markingCheckRequest(t *testing.T, fields map[string]string, fileName string, content []byte) *http.Request {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for key, value := range fields {
		writer.WriteField(key, value)
	}
	if fileName != "" {
		part, err := writer.CreateFormFile("file", fileName)
		if err != nil {
			t.Fatal(err)
		}
		part.Write(content)
	}
	writer.Close()
	request := httptest.NewRequest(http.MethodPost, "/api/marking/check", &body)
	request.Header.Set("Content-Type", writer.FormDataContentType())
	return request
}

// Две строки с одинаковым сочетанием (босоножки, зимняя обувь) — одно сочетание, замечание к обеим строкам.
const checkRowsJSON = `[{"sourceRow":5,"cells":{"brand":{"source":"BONAVI","value":"BONAVI","status":"ok"},
"kind":{"source":"Босоножки женские","value":"Босоножки","status":"fixed"},"usage":{"source":"Босоножки женские","value":"Зимняя обувь","status":"fixed"},
"sizes":{"source":"","value":"36-2, 37-4","status":"ok"}}},
{"sourceRow":6,"cells":{"brand":{"source":"BONAVI","value":"BONAVI","status":"ok"},
"kind":{"source":"Босоножки женские","value":"Босоножки","status":"fixed"},"usage":{"source":"Босоножки женские","value":"Зимняя обувь","status":"fixed"},
"sizes":{"source":"","value":"37-1, 36-3","status":"ok"}}}]`

func TestCheckMarking(t *testing.T) {
	const reply = `{"items":[{"id":1,"field":"usage","text":"Босоножки, а сезон — зимняя обувь","suggestion":"летняя обувь"}]}`
	server, slot := checkServer(reply)
	response := serveMarking(server, true, markingCheckRequest(t, map[string]string{"rows": checkRowsJSON}, "", nil))
	want := `{"remarks":[{"rows":[5,6],"field":"usage","text":"Босоножки, а сезон — зимняя обувь","suggestion":"Летняя обувь","byPhoto":false}],` +
		`"checked":1,"ai":{"used":["checker"],"error":""}}`
	if response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("%d %s", response.Code, response.Body.String())
	}
	if slot.calls != 1 || strings.Contains(slot.users[0], "BONAVI") {
		t.Errorf("запросов %d: %v", slot.calls, slot.users)
	}

	// Замечаний нет — remarks: [].
	server, _ = checkServer(`{"items":[]}`)
	response = serveMarking(server, true, markingCheckRequest(t, map[string]string{"rows": checkRowsJSON}, "", nil))
	if want := `{"remarks":[],"checked":1,"ai":{"used":["checker"],"error":""}}`; response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("без замечаний: %d %s", response.Code, response.Body.String())
	}

	// Файл .xls (фото нет) и битый .xlsx запрос не ломают: проверка идёт без фото.
	for _, name := range []string{"заказ.xls", "заказ.xlsx"} {
		server, slot := checkServer(reply)
		response := serveMarking(server, true, markingCheckRequest(t, map[string]string{"rows": checkRowsJSON, "sheet": "Лист1"}, name, []byte("не excel")))
		if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"byPhoto":false`) || slot.calls != 1 {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
}

func TestCheckMarkingErrors(t *testing.T) {
	for _, tc := range []struct {
		name   string
		fields map[string]string
	}{
		{"нет rows", map[string]string{"sheet": "Лист1"}},
		{"rows не JSON", map[string]string{"rows": "таблица"}},
		{"rows не массив", map[string]string{"rows": `{"sourceRow":1}`}},
	} {
		server, slot := checkServer(`{"items":[]}`)
		response := serveMarking(server, true, markingCheckRequest(t, tc.fields, "", nil))
		if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"field":"rows"`) || slot.calls != 0 {
			t.Errorf("%s: %d %s, запросов %d", tc.name, response.Code, response.Body.String(), slot.calls)
		}
	}
	// Больше 5000 строк — 400 по rows.
	server, slot := checkServer(`{"items":[]}`)
	tooMany := "[" + strings.TrimSuffix(strings.Repeat(`{"cells":{}},`, marking.MaxRows+1), ",") + "]"
	response := serveMarking(server, true, markingCheckRequest(t, map[string]string{"rows": tooMany}, "", nil))
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"field":"rows"`) || slot.calls != 0 {
		t.Errorf("больше 5000 строк: %d %s", response.Code, response.Body.String())
	}
	// Модели не настроены — 400 «ИИ выключен».
	plain, _ := markingServer(repository.RoleAdmin)
	response = serveMarking(plain, true, markingCheckRequest(t, map[string]string{"rows": checkRowsJSON}, "", nil))
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "ИИ выключен: проверка недоступна") ||
		!strings.Contains(response.Body.String(), `"field":"ai"`) {
		t.Errorf("без ИИ: %d %s", response.Code, response.Body.String())
	}
}

// Большая таблица (3000 строк, все 15 полей) вместе с небольшим .xlsx укладывается в лимит тела запроса.
func TestCheckMarkingLargeTable(t *testing.T) {
	cells := `"brand":{"source":"BONAVI","value":"BONAVI","status":"ok"},"article":{"source":"S1","value":"S1","status":"ok"},` +
		`"color":{"source":"Черный","value":"Черный","status":"ok"},"kind":{"source":"Кроссовки летние женские","value":"Кроссовки","status":"fixed"},` +
		`"child":{"source":"Ж","value":"Нет","status":"fixed"},"gender":{"source":"Ж","value":"Женский","status":"fixed"},` +
		`"usage":{"source":"Кроссовки летние женские","value":"Летняя обувь","status":"fixed"},"upper":{"source":"Текстиль","value":"Текстиль","status":"ok"},` +
		`"lining":{"source":"Экокожа","value":"Искусственная кожа","status":"ai"},"sole":{"source":"ПУ","value":"Полиуретан","status":"fixed"},` +
		`"heel":{"source":"","value":"","status":"ok"},"sizes":{"source":"36-40 (12221)","value":"36-2, 37-4","status":"ok"},` +
		`"boxes":{"source":"1","value":"1","status":"ok"},"pairsPerBox":{"source":"6","value":"6","status":"ok"},"totalPairs":{"source":"6","value":"6","status":"ok"}`
	rows := make([]string, 3000)
	for i := range rows {
		rows[i] = `{"sourceRow":` + strconv.Itoa(i+2) + `,"cells":{` + cells + `}}`
	}
	book := excelize.NewFile()
	defer book.Close()
	if err := book.SetCellStr("Sheet1", "A1", "Артикул"); err != nil {
		t.Fatal(err)
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	server, slot := checkServer(`{"items":[]}`)
	response := serveMarking(server, true, markingCheckRequest(t, map[string]string{"rows": "[" + strings.Join(rows, ",") + "]", "sheet": "Sheet1"},
		"заказ.xlsx", buffer.Bytes()))
	if want := `{"remarks":[],"checked":1,"ai":{"used":["checker"],"error":""}}`; response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("%d %s", response.Code, response.Body.String())
	}
	if slot.calls != 1 {
		t.Errorf("запросов %d", slot.calls)
	}
}

// Лист шире 200 столбцов — 400 с полем file.
func TestParseMarkingTooWide(t *testing.T) {
	book := excelize.NewFile()
	defer book.Close()
	row := []any{"Артикул"}
	for len(row) < 201 {
		row = append(row, "x")
	}
	if err := book.SetSheetRow(book.GetSheetName(0), "A1", &row); err != nil {
		t.Fatal(err)
	}
	if err := book.SetCellStr(book.GetSheetName(0), "A2", "A1"); err != nil {
		t.Fatal(err)
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	server, _ := markingServer(repository.RoleAdmin)
	response := serveMarking(server, true, multipartRequest(t, "широкий.xlsx", buffer.Bytes(), ""))
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"field":"file"`) ||
		!strings.Contains(response.Body.String(), "200 столбцов") {
		t.Errorf("%d %s", response.Code, response.Body.String())
	}
}
