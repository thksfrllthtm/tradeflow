package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"io"
	"maps"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/config"
	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/auth"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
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

// markingRepository — память БД маркировок (решения, настройки, файлы) и хранилище исходников в памяти.
type markingRepository struct {
	saved    []string
	settings map[string]string
	files    map[int64]*repository.MarkingFile
	nextID   int64
	store    *photostore.Store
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

func (r *markingRepository) DeleteMarkingDecision(_ context.Context, field, sourceKey string) error {
	r.saved = slices.DeleteFunc(r.saved, func(s string) bool { return strings.HasPrefix(s, field+"|"+sourceKey+"|") })
	return nil
}

// ListMarkingDecisions — записи saved по порядку; автор — «Alina», даты — нулевые.
func (r *markingRepository) ListMarkingDecisions(context.Context) ([]repository.MarkingDecision, error) {
	items := []repository.MarkingDecision{}
	author := "Alina"
	for _, s := range r.saved {
		parts := strings.Split(s, "|")
		items = append(items, repository.MarkingDecision{Field: parts[0], Source: parts[2], Value: parts[3], CreatedBy: &author})
	}
	return items, nil
}

// UpdateMarkingDecision — как SQL репозитория: нет (field, oldKey) — ErrNotFound, новый ключ занят — ErrMarkingDecisionExists.
func (r *markingRepository) UpdateMarkingDecision(_ context.Context, field, oldKey, sourceKey, source, value string) error {
	has := func(key string) func(string) bool {
		return func(s string) bool { return strings.HasPrefix(s, field+"|"+key+"|") }
	}
	i := slices.IndexFunc(r.saved, has(oldKey))
	switch {
	case i < 0:
		return repository.ErrNotFound
	case sourceKey != oldKey && slices.ContainsFunc(r.saved, has(sourceKey)):
		return repository.ErrMarkingDecisionExists
	}
	r.saved[i] = strings.Join([]string{field, sourceKey, source, value}, "|")
	return nil
}

func (r *markingRepository) Setting(_ context.Context, key string) (string, error) {
	return r.settings[key], nil
}

func (r *markingRepository) SaveSetting(_ context.Context, key, value string, _ int64) error {
	r.settings[key] = value
	return nil
}

func (r *markingRepository) CreateMarkingFile(_ context.Context, file *repository.MarkingFile) error {
	r.nextID++
	file.ID, file.CreatedAt = r.nextID, time.Now()
	stored := *file
	r.files[file.ID] = &stored
	return nil
}

func (r *markingRepository) file(id int64) (*repository.MarkingFile, error) {
	if file, ok := r.files[id]; ok {
		return file, nil
	}
	return nil, repository.ErrNotFound
}

func (r *markingRepository) SetMarkingFileSource(_ context.Context, id int64, key string) error {
	file, err := r.file(id)
	if err == nil {
		file.SourceKey = key
	}
	return err
}

// MarkingFiles — как SQL репозитория: только файлы userID, новые сверху, имя загрузившего — «Alina» (сотрудник 1).
func (r *markingRepository) MarkingFiles(_ context.Context, userID int64) ([]repository.MarkingFileSummary, error) {
	items := []repository.MarkingFileSummary{}
	for _, id := range slices.Backward(slices.Sorted(maps.Keys(r.files))) {
		f := r.files[id]
		if userID != repository.AllUsers && (f.CreatedBy == nil || *f.CreatedBy != userID) {
			continue
		}
		items = append(items, repository.MarkingFileSummary{ID: f.ID, Name: f.Name, Sheet: f.Sheet, Rows: f.RowCount,
			Ready: f.ReadyCount, Ask: f.AskCount, Checked: f.CheckedAt != nil, Remarks: f.RemarkCount, ExportedAt: f.ExportedAt,
			HasSource: f.SourceKey != "", CreatedByName: "Alina", CreatedAt: f.CreatedAt})
	}
	return items, nil
}

func (r *markingRepository) MarkingFileOwner(_ context.Context, id int64) (int64, error) {
	file, err := r.file(id)
	if err != nil {
		return 0, err
	}
	if file.CreatedBy == nil {
		return 0, repository.ErrNotFound
	}
	return *file.CreatedBy, nil
}

func (r *markingRepository) MarkingFile(_ context.Context, id int64) (repository.MarkingFile, error) {
	file, err := r.file(id)
	if err != nil {
		return repository.MarkingFile{}, err
	}
	out := *file
	out.CreatedByName = "Alina"
	return out, nil
}

// SaveMarkingTable — как условный UPDATE репозитория: только на том же листе, пустая таблица — только поверх пустой.
func (r *markingRepository) SaveMarkingTable(_ context.Context, in *repository.MarkingFile, withRemarks bool) error {
	file, err := r.file(in.ID)
	if err != nil {
		return err
	}
	if file.Sheet != in.Sheet {
		return repository.ErrMarkingSheetChanged
	}
	if in.RowCount == 0 && file.RowCount > 0 {
		return repository.ErrMarkingTableNotEmpty
	}
	file.TableRows, file.RowCount, file.ReadyCount, file.AskCount = in.TableRows, in.RowCount, in.ReadyCount, in.AskCount
	if withRemarks {
		file.Remarks, file.RemarkCount = in.Remarks, in.RemarkCount
	}
	return nil
}

func (r *markingRepository) ReplaceMarkingSheet(_ context.Context, in *repository.MarkingFile) error {
	file, err := r.file(in.ID)
	if err != nil {
		return err
	}
	file.Sheets, file.Sheet, file.TableRows = in.Sheets, in.Sheet, in.TableRows
	file.RowCount, file.ReadyCount, file.AskCount = in.RowCount, in.ReadyCount, in.AskCount
	file.Remarks, file.RemarkCount, file.CheckCount, file.CheckAI = repository.JSON("[]"), 0, 0, repository.JSON("{}")
	file.CheckedAt, file.ExportedAt = nil, nil
	return nil
}

// SaveMarkingCheck — как условный UPDATE репозитория: только на том же листе.
func (r *markingRepository) SaveMarkingCheck(_ context.Context, in *repository.MarkingFile) error {
	file, err := r.file(in.ID)
	if err != nil {
		return err
	}
	if file.Sheet != in.Sheet {
		return repository.ErrMarkingSheetChanged
	}
	now := time.Now()
	file.Remarks, file.RemarkCount, file.CheckCount, file.CheckAI, file.CheckedAt = in.Remarks, in.RemarkCount, in.CheckCount, in.CheckAI, &now
	return nil
}

func (r *markingRepository) MarkMarkingExported(_ context.Context, id int64) error {
	file, err := r.file(id)
	if err == nil {
		now := time.Now()
		file.ExportedAt = &now
	}
	return err
}

func (r *markingRepository) DeleteMarkingFile(_ context.Context, id int64) error {
	if _, err := r.file(id); err != nil {
		return err
	}
	delete(r.files, id)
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

// markingServer — настоящий сервер и маршруты; вход — сессией сотрудника role ("" — без входа); БД и R2 — в памяти.
func markingServer(role string) (*Server, *markingRepository) {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
	server.auth = auth.NewAuthService(sessionUser{user: repository.User{ID: 1, Email: "a@test", Role: role}}, time.Hour)
	repo := &markingRepository{settings: map[string]string{}, files: map[int64]*repository.MarkingFile{}, store: photostore.NewMemory()}
	useSlots(server, repo, &markingSlot{name: "first"}, &markingSlot{name: "second"})
	return server, repo
}

// useSlots — сервис маркировок сервера поверх repo с этими слотами ИИ.
func useSlots(server *Server, repo *markingRepository, first, second marking.SlotModel, chosen ...marking.SlotModel) {
	server.marking = marking.NewService(repo, repo, repo.store, slotSource(first, second, chosen...))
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

// serveHandler — обработчик напрямую с вошедшим администратором: 204 gin отправляет только после журнала действий,
// а журналу нужна БД.
func serveHandler(method, route, target, body string, handler gin.HandlerFunc) *httptest.ResponseRecorder {
	router := gin.New()
	signedIn := func(c *gin.Context) { c.Set(userContextKey, repository.User{ID: 1, Role: repository.RoleAdmin}) }
	router.Handle(method, route, signedIn, handler)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(method, target, strings.NewReader(body)))
	return response
}

func markingGet(server *Server, target string) *httptest.ResponseRecorder {
	return serveMarking(server, true, httptest.NewRequest(http.MethodGet, target, nil))
}

func markingSend(server *Server, method, target, body string) *httptest.ResponseRecorder {
	return serveMarking(server, true, httptest.NewRequest(method, target, strings.NewReader(body)))
}

var markingRoutes = []struct{ method, path, body string }{
	{http.MethodGet, "/api/marking/files", ""},
	{http.MethodPost, "/api/marking/files", ""},
	{http.MethodGet, "/api/marking/files/1", ""},
	{http.MethodPut, "/api/marking/files/1", `{"sheet":"Sheet1","rows":[]}`},
	{http.MethodDelete, "/api/marking/files/1", ""},
	{http.MethodPost, "/api/marking/files/1/sheet", `{"sheet":"Лист1"}`},
	{http.MethodPost, "/api/marking/files/1/check", ""},
	{http.MethodPost, "/api/marking/files/1/photo-kinds", ""},
	{http.MethodGet, "/api/marking/files/1/export", ""},
	{http.MethodPost, "/api/marking/files/1/exported", ""},
	{http.MethodGet, "/api/marking/files/1/photos", ""},
	{http.MethodGet, "/api/marking/files/1/photos/2", ""},
	{http.MethodGet, "/api/marking/files/1/robot", ""},
	{http.MethodGet, "/api/marking/decisions", ""},
	{http.MethodPost, "/api/marking/decisions", `{"field":"lining","source":"Экокожа","value":"Искусственная кожа"}`},
	{http.MethodPut, "/api/marking/decisions", `{"field":"lining","oldSource":"Экокожа","source":"Экокожа","value":"Текстиль"}`},
	{http.MethodDelete, "/api/marking/decisions", `{"field":"lining","source":"Экокожа"}`},
	{http.MethodGet, "/api/marking/ai", ""},
	{http.MethodPut, "/api/marking/ai", `{"firstEnabled":true,"secondEnabled":true}`},
	{http.MethodGet, "/api/marking/rules", ""},
	{http.MethodPut, "/api/marking/rules", `{"groups":[]}`},
}

// Маркировки — администратору и маркировщику: без входа 401, остальным сотрудникам 403 на настоящих маршрутах;
// данные не меняются.
func TestMarkingRoutesRequireAdmin(t *testing.T) {
	for _, route := range markingRoutes {
		server, _ := markingServer(repository.RoleAdmin)
		response := serveMarking(server, false, httptest.NewRequest(route.method, route.path, strings.NewReader(route.body)))
		if response.Code != http.StatusUnauthorized {
			t.Errorf("без входа %s %s: %d", route.method, route.path, response.Code)
		}
		for _, role := range []string{repository.RoleInvoicer, repository.RoleTranslator, repository.RoleBroker, repository.RoleAccountant} {
			server, repo := markingServer(role)
			id := addFile(t, repo, "заказ.xlsx", checkRowsJSON, "")
			before := *repo.files[id]
			response := serveMarking(server, true, httptest.NewRequest(route.method, route.path, strings.NewReader(route.body)))
			if response.Code != http.StatusForbidden {
				t.Errorf("%s %s %s: %d", role, route.method, route.path, response.Code)
			}
			if len(repo.saved) != 0 || len(repo.settings) != 0 || len(repo.files) != 1 || !reflectEqualFile(before, *repo.files[id]) {
				t.Errorf("%s %s %s: изменены данные %v %v %d", role, route.method, route.path, repo.saved, repo.settings, len(repo.files))
			}
		}
	}
	// Администратор проходит проверку прав на тех же маршрутах.
	server, _ := markingServer(repository.RoleAdmin)
	for _, target := range []string{"/api/marking/ai", "/api/marking/files", "/api/marking/decisions"} {
		if response := markingGet(server, target); response.Code != http.StatusOK {
			t.Errorf("администратор GET %s: %d %s", target, response.Code, response.Body.String())
		}
	}
	// Маркировщик и модератор проходят в файлы, но не в настройки ИИ, правило и решения.
	for _, role := range []string{repository.RoleMarker, repository.RoleModerator} {
		marker, _ := markingServer(role)
		if response := markingGet(marker, "/api/marking/files"); response.Code != http.StatusOK {
			t.Errorf("%s GET /api/marking/files: %d %s", role, response.Code, response.Body.String())
		}
		if response := markingGet(marker, "/api/marking/ai"); response.Code != http.StatusForbidden {
			t.Errorf("%s GET /api/marking/ai: %d", role, response.Code)
		}
		// Правило маркировок — только администратору.
		marker, repo := markingServer(role)
		if response := markingGet(marker, "/api/marking/rules"); response.Code != http.StatusForbidden {
			t.Errorf("%s GET /api/marking/rules: %d", role, response.Code)
		}
		if response := markingSend(marker, http.MethodPut, "/api/marking/rules", `{"groups":[]}`); response.Code != http.StatusForbidden || len(repo.settings) != 0 {
			t.Errorf("%s PUT /api/marking/rules: %d, настройки %v", role, response.Code, repo.settings)
		}
		// Страница решений и их правка — только администратору; маркировщик и модератор ничего не меняют.
		marker, repo = markingServer(role)
		repo.saved = []string{"lining|экокожа|Экокожа|Искусственная кожа"}
		if response := markingGet(marker, "/api/marking/decisions"); response.Code != http.StatusForbidden {
			t.Errorf("%s GET /api/marking/decisions: %d", role, response.Code)
		}
		put := markingSend(marker, http.MethodPut, "/api/marking/decisions", `{"field":"lining","oldSource":"Экокожа","source":"Экокожа","value":"Текстиль"}`)
		if put.Code != http.StatusForbidden || repo.saved[0] != "lining|экокожа|Экокожа|Искусственная кожа" {
			t.Errorf("%s PUT /api/marking/decisions: %d, записи %v", role, put.Code, repo.saved)
		}
	}
}

func reflectEqualFile(a, b repository.MarkingFile) bool {
	left, _ := json.Marshal(a)
	right, _ := json.Marshal(b)
	return bytes.Equal(left, right)
}

// addFile — файл прямо в память БД (без разбора) на листе Sheet1; rows — таблица JSON, sourceKey — ключ исходника
// ("" — нет).
func addFile(t *testing.T, repo *markingRepository, name, rows, sourceKey string) int64 {
	t.Helper()
	user := int64(1)
	var count []json.RawMessage
	if err := json.Unmarshal([]byte(rows), &count); err != nil {
		t.Fatal(err)
	}
	file := repository.MarkingFile{Name: name, Sheets: repository.JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: repository.JSON(rows),
		RowCount: len(count), Remarks: repository.JSON("[]"), CheckAI: repository.JSON("{}"), SourceKey: sourceKey, CreatedBy: &user}
	if err := repo.CreateMarkingFile(context.Background(), &file); err != nil {
		t.Fatal(err)
	}
	return file.ID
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
	request := httptest.NewRequest(http.MethodPost, "/api/marking/files", &body)
	request.Header.Set("Content-Type", writer.FormDataContentType())
	return request
}

// fileKeys, listKeys — ключи ответов «файл» и строки списка из задания: frontend читает ровно их.
var (
	fileKeys = []string{"ai", "check", "createdAt", "createdByName", "exportedAt", "fields", "fileName", "hasSource", "id", "photoKinds", "rows", "sheet", "sheets"}
	listKeys = []string{"ask", "checked", "createdAt", "createdByName", "exportedAt", "hasSource", "id", "name", "ready", "remarks", "rows", "sheet"}
)

func jsonKeys(t *testing.T, raw []byte) []string {
	t.Helper()
	var object map[string]json.RawMessage
	if err := json.Unmarshal(raw, &object); err != nil {
		t.Fatalf("%v: %s", err, raw)
	}
	return slices.Sorted(maps.Keys(object))
}

// markingList — список файлов: ключи каждой строки — listKeys.
func markingList(t *testing.T, server *Server) []repository.MarkingFileSummary {
	t.Helper()
	response := markingGet(server, "/api/marking/files")
	if response.Code != http.StatusOK {
		t.Fatalf("список: %d %s", response.Code, response.Body.String())
	}
	var raw []json.RawMessage
	if err := json.Unmarshal(response.Body.Bytes(), &raw); err != nil {
		t.Fatalf("список: %v %s", err, response.Body.String())
	}
	for _, item := range raw {
		if keys := jsonKeys(t, item); !slices.Equal(keys, listKeys) {
			t.Errorf("ключи строки списка %v", keys)
		}
	}
	var items []repository.MarkingFileSummary
	json.Unmarshal(response.Body.Bytes(), &items)
	return items
}

type fileResponse struct {
	ID       int64    `json:"id"`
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
	Check      *marking.CheckResponse `json:"check"`
	ExportedAt *time.Time             `json:"exportedAt"`
	HasSource  bool                   `json:"hasSource"`
	CreatedBy  string                 `json:"createdByName"`
	CreatedAt  time.Time              `json:"createdAt"`
}

// decodeFile — ответ «файл»: ключи — fileKeys.
func decodeFile(t *testing.T, response *httptest.ResponseRecorder, code int) fileResponse {
	t.Helper()
	if response.Code != code {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	if keys := jsonKeys(t, response.Body.Bytes()); !slices.Equal(keys, fileKeys) {
		t.Errorf("ключи файла %v", keys)
	}
	var file fileResponse
	if err := json.Unmarshal(response.Body.Bytes(), &file); err != nil {
		t.Fatal(err)
	}
	return file
}

func errorField(response *httptest.ResponseRecorder) string {
	var body struct {
		Error struct{ Field string } `json:"error"`
	}
	json.Unmarshal(response.Body.Bytes(), &body)
	return body.Error.Field
}

func volkova(t *testing.T) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "service", "marking", "testdata", "volkova.xlsx"))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// Загрузка: ошибки файла — 400 и ничего не создано; удачная — 201, файл в БД, исходник в R2, тот же файл по GET и
// в списке со счётчиками.
func TestCreateMarkingFile(t *testing.T) {
	data := volkova(t)
	for _, tc := range []struct {
		name, fileName, sheet string
		content               []byte
		wantField             string
	}{
		{"не Excel", "заказ.csv", "", data, "file"},
		{"без файла", "", "", nil, "file"},
		{"битый xlsx", "заказ.xlsx", "", []byte("не excel"), "file"},
		{"нет листа", "volkova.xlsx", "Нет такого", data, "sheet"},
	} {
		server, repo := markingServer(repository.RoleAdmin)
		response := serveMarking(server, true, multipartRequest(t, tc.fileName, tc.content, tc.sheet))
		if response.Code != http.StatusBadRequest || errorField(response) != tc.wantField || len(repo.files) != 0 {
			t.Errorf("%s: %d %s, файлов %d", tc.name, response.Code, response.Body.String(), len(repo.files))
		}
	}

	server, repo := markingServer(repository.RoleAdmin)
	created := decodeFile(t, serveMarking(server, true, multipartRequest(t, "volkova.xlsx", data, "")), http.StatusCreated)
	if created.ID != 1 || created.FileName != "volkova.xlsx" || created.Sheet != "Обработка" || len(created.Sheets) != 3 ||
		len(created.Fields) != 22 || len(created.Rows) == 0 {
		t.Fatalf("ответ: id %d, файл %q, лист %q, листы %v, полей %d, строк %d", created.ID, created.FileName, created.Sheet,
			created.Sheets, len(created.Fields), len(created.Rows))
	}
	if created.Fields[0].Key != "brand" || len(created.Fields[0].Options) == 0 || created.Fields[1].Key != "article" || created.Fields[1].Options != nil {
		t.Errorf("поля: %+v", created.Fields[:2])
	}
	if created.AI == nil || created.AI.Used == nil || len(created.AI.Used) != 0 || created.AI.Error == nil || *created.AI.Error != "" {
		t.Errorf("ai: %+v", created.AI)
	}
	if created.Check != nil || created.ExportedAt != nil || !created.HasSource || created.CreatedBy != "Alina" || created.CreatedAt.IsZero() {
		t.Errorf("check %v, exportedAt %v, hasSource %v, загрузил %q %v", created.Check, created.ExportedAt, created.HasSource, created.CreatedBy, created.CreatedAt)
	}
	ask, ready := 0, 0
	for _, row := range created.Rows {
		if len(row.Cells) != 22 || row.SourceRow < 2 {
			t.Fatalf("строка %d: %d ячеек", row.SourceRow, len(row.Cells))
		}
		asks := 0
		for key, cell := range row.Cells {
			if cell.Status == marking.StatusPending {
				t.Errorf("строка %d, %s: pending в ответе", row.SourceRow, key)
			}
			if cell.Status == marking.StatusAsk {
				asks++
			}
		}
		ask += asks
		if asks == 0 {
			ready++
		}
	}

	// Исходник — в R2 под marking/1-…, ровно тот же файл.
	objects, _ := repo.store.List(context.Background())
	if len(objects) != 1 || !strings.HasPrefix(objects[0].Key, "marking/1-") || repo.files[1].SourceKey != objects[0].Key {
		t.Fatalf("объекты R2 %+v, ключ в БД %q", objects, repo.files[1].SourceKey)
	}
	source, size, release, err := repo.store.MarkingSourceFile(context.Background(), objects[0].Key)
	if err != nil {
		t.Fatal(err)
	}
	stored, _ := io.ReadAll(io.NewSectionReader(source, 0, size))
	release()
	if !bytes.Equal(stored, data) {
		t.Error("в R2 не тот файл")
	}

	opened := decodeFile(t, markingGet(server, "/api/marking/files/1"), http.StatusOK)
	if opened.FileName != created.FileName || opened.Sheet != created.Sheet || len(opened.Rows) != len(created.Rows) || !opened.HasSource ||
		opened.AI == nil || len(opened.AI.Used) != 0 || opened.AI.Used == nil || *opened.AI.Error != "" {
		t.Errorf("открыт: %+v", opened)
	}
	if !strings.Contains(markingGet(server, "/api/marking/files/1").Body.String(), `"check":null,"exportedAt":null`) {
		t.Error("check и exportedAt — null")
	}
	items := markingList(t, server)
	want := repository.MarkingFileSummary{ID: 1, Name: "volkova.xlsx", Sheet: "Обработка", Rows: len(created.Rows), Ready: ready, Ask: ask,
		HasSource: true, CreatedByName: "Alina"}
	if len(items) != 1 || items[0].CreatedAt.IsZero() {
		t.Fatalf("список %+v", items)
	}
	items[0].CreatedAt = time.Time{}
	if items[0] != want {
		t.Errorf("список %+v, ждали %+v", items[0], want)
	}
	if ask == 0 {
		t.Error("в примере без ИИ ждали вопросы")
	}

	// Второй файл — сверху; пустой список — [].
	serveMarking(server, true, multipartRequest(t, "второй.xlsx", data, ""))
	if items := markingList(t, server); len(items) != 2 || items[0].ID != 2 || items[0].Name != "второй.xlsx" {
		t.Errorf("порядок списка %+v", items)
	}
	empty, _ := markingServer(repository.RoleAdmin)
	if response := markingGet(empty, "/api/marking/files"); response.Body.String() != "[]" {
		t.Errorf("пустой список: %s", response.Body.String())
	}
}

// Выключенное хранилище (нет R2_*) или сбой R2 — файл создан без исходника, остальное работает; смена листа — 400.
func TestMarkingFileWithoutSource(t *testing.T) {
	disabled, err := photostore.New(photostore.Config{})
	if err != nil {
		t.Fatal(err)
	}
	for name, store := range map[string]*photostore.Store{"выключено": disabled, "сбой R2": photostore.NewFailing(errors.New("R2 недоступен"))} {
		server, repo := markingServer(repository.RoleAdmin)
		repo.store = store
		useSlots(server, repo, &markingSlot{name: "first"}, &markingSlot{name: "second"})
		created := decodeFile(t, serveMarking(server, true, multipartRequest(t, "volkova.xlsx", volkova(t), "")), http.StatusCreated)
		if created.HasSource || repo.files[created.ID].SourceKey != "" {
			t.Errorf("%s: hasSource %v, ключ %q", name, created.HasSource, repo.files[created.ID].SourceKey)
		}
		if items := markingList(t, server); len(items) != 1 || items[0].HasSource {
			t.Errorf("%s: список %+v", name, items)
		}
		response := markingSend(server, http.MethodPost, "/api/marking/files/1/sheet", `{"sheet":"Лист_1"}`)
		if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "Исходный файл не сохранён: загрузите его заново") {
			t.Errorf("%s: смена листа %d %s", name, response.Code, response.Body.String())
		}
		rows, _ := json.Marshal(created.Rows)
		if response := markingSend(server, http.MethodPut, "/api/marking/files/1", `{"sheet":"Обработка","rows":`+string(rows)+`}`); response.Code != http.StatusOK {
			t.Errorf("%s: сохранение %d %s", name, response.Code, response.Body.String())
		}
		if response := markingGet(server, "/api/marking/files/1/export"); response.Code != http.StatusOK {
			t.Errorf("%s: выгрузка %d", name, response.Code)
		}
		if response := serveHandler(http.MethodDelete, "/files/:id", "/files/1", "", server.deleteMarkingFile); response.Code != http.StatusNoContent || len(repo.files) != 0 {
			t.Errorf("%s: удаление %d %s", name, response.Code, response.Body.String())
		}
	}
}

// Две строки: в первой два вопроса (у одного — причина), вторая готова.
const twoRowsJSON = `[{"sourceRow":2,"cells":{"brand":{"source":"BONAVI","value":"BONAVI","status":"ok"},` +
	`"upper":{"source":"кожа","value":"","status":"ask","options":["Кожа","Натуральная кожа"],"note":"какая кожа"},` +
	`"lining":{"source":"Экокожа","value":"","status":"ask","reason":"boxes"}}},` +
	`{"sourceRow":3,"cells":{"brand":{"source":"BONAVI","value":"BONAVI","status":"fixed","by":"человек"},"heel":{"source":"","value":"мой текст","status":"ok"}}}]`

// fullRows — строки JSON, где недостающие из 22 полей — пустые ячейки ok (PUT принимает только строки со всеми полями).
func fullRows(t *testing.T, raw string) string {
	t.Helper()
	var rows []marking.Row
	if err := json.Unmarshal([]byte(raw), &rows); err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		for _, field := range marking.Fields() {
			if _, ok := row.Cells[field.Key]; !ok {
				row.Cells[field.Key] = marking.Cell{Status: marking.StatusOK}
			}
		}
	}
	out, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

// Сохранение таблицы: счётчики пересчитывает сервер; таблица возвращается как сохранили; неверный вход — 400 и
// ничего не записано; remarks нет — замечания не трогаются, есть — заменяются.
func TestSaveMarkingFile(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	id := addFile(t, repo, "заказ.xlsx", "[]", "")
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	two := fullRows(t, twoRowsJSON)
	if response := markingSend(server, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+two+`}`); response.Code != http.StatusOK {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	items := markingList(t, server)
	if items[0].Rows != 2 || items[0].Ready != 1 || items[0].Ask != 2 || items[0].Remarks != 0 || items[0].Checked {
		t.Errorf("счётчики %+v", items[0])
	}
	opened := decodeFile(t, markingGet(server, path), http.StatusOK)
	if len(opened.Rows) != 2 || opened.Rows[0].Cells["upper"].Note != "какая кожа" || opened.Rows[1].Cells["brand"].By != marking.ByHuman ||
		opened.Rows[1].Cells["heel"].Value != "мой текст" || opened.Rows[0].Cells["lining"].Reason != marking.ReasonBoxes ||
		opened.Rows[0].Cells["upper"].Reason != "" {
		t.Errorf("таблица %+v", opened.Rows)
	}

	before := *repo.files[id]
	row := func(sourceRow int, cells string) string {
		return `{"sheet":"Sheet1","rows":` + fullRows(t, `[{"sourceRow":`+strconv.Itoa(sourceRow)+`,"cells":{`+cells+`}}]`) + `}`
	}
	without := fullRows(t, `[{"sourceRow":7,"cells":{}}]`)
	without = strings.Replace(without, `"color":{"source":"","value":"","status":"ok"},`, "", 1)
	tooMany := `{"sheet":"Sheet1","rows":[` + strings.TrimSuffix(strings.Repeat(`{"cells":{}},`, marking.MaxRows+1), ",") + `]}`
	for _, tc := range []struct{ name, body, field, message string }{
		{"неверный статус", row(2, `"brand":{"value":"X","status":"pending"}`), "rows", "Неизвестный статус ячейки «pending»"},
		{"пустой статус", row(2, `"brand":{"value":"X"}`), "rows", "Неизвестный статус ячейки «»"},
		{"неизвестное поле", row(2, `"price":{"value":"1","status":"ok"}`), "rows", "Неизвестное поле «price»"},
		{"не все поля", `{"sheet":"Sheet1","rows":` + without + `}`, "rows", "Строка 7: нет поля «Цвет»"},
		{"sourceRow 0", row(0, ""), "rows", "Номер строки файла должен быть больше нуля"},
		{"без sourceRow", `{"sheet":"Sheet1","rows":` + strings.Replace(fullRows(t, `[{"sourceRow":1,"cells":{}}]`), `"sourceRow":1,`, "", 1) + `}`, "rows", "больше нуля"},
		{"дубль sourceRow", `{"sheet":"Sheet1","rows":` + fullRows(t, `[{"sourceRow":4,"cells":{}},{"sourceRow":4,"cells":{}}]`) + `}`, "rows", "Строка 4 повторяется"},
		{"больше 5000 строк", tooMany, "rows", "больше 5000"},
		{"не JSON", `таблица`, "rows", ""},
		{"поле замечания чужое", `{"sheet":"Sheet1","rows":` + two + `,"remarks":[{"rows":[2],"field":"price","text":"?"}]}`, "remarks", "price"},
		{"rows не массив", `{"sheet":"Sheet1","rows":{"sourceRow":1}}`, "rows", ""},
		{"без sheet", `{"rows":` + two + `}`, "sheet", "Не указан лист таблицы"},
		{"sheet null", `{"sheet":null,"rows":` + two + `}`, "sheet", "Не указан лист таблицы"},
		{"без rows", `{"sheet":"Sheet1","remarks":[]}`, "rows", "Нет строк таблицы"},
		{"rows null", `{"sheet":"Sheet1","rows":null,"remarks":[]}`, "rows", "Нет строк таблицы"},
		{"пустая таблица поверх непустой", `{"sheet":"Sheet1","rows":[],"remarks":[]}`, "rows", "Пустая таблица не сохраняется"},
	} {
		response := markingSend(server, http.MethodPut, path, tc.body)
		if response.Code != http.StatusBadRequest || errorField(response) != tc.field || !strings.Contains(response.Body.String(), tc.message) {
			t.Errorf("%s: %d %s", tc.name, response.Code, response.Body.String())
		}
		if !reflectEqualFile(before, *repo.files[id]) {
			t.Fatalf("%s: записано при ошибке", tc.name)
		}
	}

	// Таблица другого листа (лист файла сменили, страница устарела) — 409, ничего не записано.
	response := markingSend(server, http.MethodPut, path, `{"sheet":"Второй","rows":`+fullRows(t, checkRowsJSON)+`,"remarks":[]}`)
	if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Таблица относится к другому листу: обновите страницу") {
		t.Errorf("чужой лист: %d %s", response.Code, response.Body.String())
	}
	if !reflectEqualFile(before, *repo.files[id]) {
		t.Fatal("чужой лист: записано")
	}

	// Замечания: есть — заменяются (и их число), нет — остаются.
	remark := `{"rows":[2],"field":"upper","text":"Верх под вопросом","suggestion":"Кожа","byPhoto":false}`
	markingSend(server, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+two+`,"remarks":[`+remark+`,`+remark+`]}`)
	if items := markingList(t, server); items[0].Remarks != 2 {
		t.Errorf("замечаний %d", items[0].Remarks)
	}
	one := fullRows(t, `[{"sourceRow":3,"cells":{"brand":{"source":"X","value":"X","status":"ok"}}}]`)
	markingSend(server, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+one+`}`)
	if items := markingList(t, server); items[0].Remarks != 2 || items[0].Rows != 1 || items[0].Ready != 1 || items[0].Ask != 0 {
		t.Errorf("без remarks: %+v", items[0])
	}
	markingSend(server, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+one+`,"remarks":[]}`)
	if items := markingList(t, server); items[0].Remarks != 0 || string(repo.files[id].Remarks) != "[]" {
		t.Errorf("remarks []: %+v %s", items[0], repo.files[id].Remarks)
	}

	// Пустая таблица поверх пустой — можно.
	empty := addFile(t, repo, "пустой.xlsx", "[]", "")
	if response := markingSend(server, http.MethodPut, "/api/marking/files/"+strconv.FormatInt(empty, 10), `{"sheet":"Sheet1","rows":[]}`); response.Code != http.StatusOK || response.Body.String() != `{"rows":[]}` {
		t.Errorf("пустая поверх пустой: %d %s", response.Code, response.Body.String())
	}
}

// Большая таблица (3000 строк, все 15 полей сайта) укладывается в лимит тела PUT.
func TestSaveMarkingFileLargeTable(t *testing.T) {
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
	server, repo := markingServer(repository.RoleAdmin)
	id := addFile(t, repo, "заказ.xlsx", "[]", "")
	response := markingSend(server, http.MethodPut, "/api/marking/files/"+strconv.FormatInt(id, 10), `{"sheet":"Sheet1","rows":[`+strings.Join(rows, ",")+`]}`)
	if response.Code != http.StatusOK || repo.files[id].RowCount != 3000 || repo.files[id].ReadyCount != 3000 {
		t.Errorf("%d %s, строк %d", response.Code, response.Body.String(), repo.files[id].RowCount)
	}
}

// ruleCellsMatch — ячейки строки совпадают с want по значению, статусу и автору.
func ruleCellsMatch(t *testing.T, where string, cells map[string]marking.Cell, want map[string]marking.Cell) {
	t.Helper()
	for key, cell := range want {
		if got := cells[key]; got.Value != cell.Value || got.Status != cell.Status || got.By != cell.By {
			t.Errorf("%s, %s: %+v, ожидалось %+v", where, key, got, cell)
		}
	}
}

// leatherBootsRow — строка с полями сайта для правила маркировок: кожаные ботинки, sizes, gender; extra — свои ячейки.
func leatherBootsRow(t *testing.T, gender, sizes, extra string) string {
	t.Helper()
	return fullRows(t, `[{"sourceRow":2,"cells":{"upper":{"value":"Кожа","status":"ok"},"kind":{"value":"Ботинки","status":"ok"},`+
		`"gender":{"value":"`+gender+`","status":"ok"},"child":{"value":"Нет","status":"ok"},"sizes":{"value":"`+sizes+`","status":"ok"}`+extra+`}}]`)
}

// PUT файла пересчитывает ячейки правила и возвращает строки; непустая правка человека остаётся. Старый файл без
// ячеек правила получает их при открытии без записи в БД.
func TestSaveMarkingFileAppliesRules(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	id := addFile(t, repo, "заказ.xlsx", "[]", "")
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	rows := leatherBootsRow(t, "Женский", "36-1, 38-1",
		`,"kpved":{"value":"мой код","status":"ok","by":"человек"},"tnved":{"value":"старое","status":"ok","by":"правило"}`)
	response := markingSend(server, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+rows+`}`)
	var saved struct {
		Rows []marking.Row `json:"rows"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &saved) != nil || len(saved.Rows) != 1 {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	want := map[string]marking.Cell{
		"kpved":    {Value: "мой код", Status: marking.StatusOK, By: marking.ByHuman},
		"tnved":    {Value: "36: 6403911100; 38: 6403911800", Status: marking.StatusOK, By: marking.ByRule},
		"gpc":      {Value: "10001076", Status: marking.StatusOK, By: marking.ByRule},
		"document": {Value: "Декларация ЕАЭС № BY/112 11.01. ТР017 122.01 32853, 10.07.2026 – 13.07.2028", Status: marking.StatusOK, By: marking.ByRule},
		"producer": {Value: "温州市鹿城区嘉昇电子商务商行|Wenzhou Lucheng District Jiasheng E-commerce Firm", Status: marking.StatusOK, By: marking.ByRule},
	}
	ruleCellsMatch(t, "ответ PUT", saved.Rows[0].Cells, want)
	var stored []marking.Row
	if err := json.Unmarshal(repo.files[id].TableRows, &stored); err != nil || len(stored) != 1 {
		t.Fatalf("в БД: %v %s", err, repo.files[id].TableRows)
	}
	ruleCellsMatch(t, "в БД", stored[0].Cells, want)

	old := addFile(t, repo, "старый.xlsx", checkRowsJSON, "")
	before := *repo.files[old]
	opened := decodeFile(t, markingGet(server, "/api/marking/files/"+strconv.FormatInt(old, 10)), http.StatusOK)
	for _, row := range opened.Rows {
		if _, ok := row.Cells["tnved"]; !ok {
			t.Errorf("строка %d без ячеек правила: %+v", row.SourceRow, row.Cells)
		}
	}
	if !reflectEqualFile(before, *repo.files[old]) {
		t.Error("открытие записало файл")
	}
}

// Правило маркировок: по умолчанию — встроенное; сохранённое администратором действует на файлы при открытии;
// неверное — 400, ничего не сохранено.
func TestMarkingRules(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	response := markingGet(server, "/api/marking/rules")
	var rules marking.Rules
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &rules) != nil || len(rules.Groups) != 7 ||
		rules.Adult.Producer.TaxID != "923303027519" || !strings.Contains(response.Body.String(), `"taxId":"923303027519"`) {
		t.Fatalf("GET: %d %s", response.Code, response.Body.String())
	}
	if keys := jsonKeys(t, response.Body.Bytes()); !slices.Equal(keys, []string{"adult", "child", "groups"}) {
		t.Errorf("ключи правила %v", keys)
	}

	id := addFile(t, repo, "заказ.xlsx", leatherBootsRow(t, "Мужской", "40-1, 41-1", ""), "")
	rules.Groups[0].Men = " 6403911700 "
	body, _ := json.Marshal(rules)
	response = markingSend(server, http.MethodPut, "/api/marking/rules", string(body))
	var saved marking.Rules
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &saved) != nil || saved.Groups[0].Men != "6403911700" ||
		!strings.Contains(repo.settings["marking.rules"], `"men":"6403911700"`) {
		t.Fatalf("PUT: %d %s", response.Code, response.Body.String())
	}
	if again := markingGet(server, "/api/marking/rules"); !strings.Contains(again.Body.String(), `"men":"6403911700"`) {
		t.Errorf("GET после PUT: %s", again.Body.String())
	}
	opened := decodeFile(t, markingGet(server, "/api/marking/files/"+strconv.FormatInt(id, 10)), http.StatusOK)
	ruleCellsMatch(t, "файл после правки правила", opened.Rows[0].Cells, map[string]marking.Cell{
		"tnved": {Value: "40–41: 6403911700", Status: marking.StatusOK, By: marking.ByRule}})

	stored := repo.settings["marking.rules"]
	bad := saved
	bad.Groups = slices.Clone(saved.Groups)
	bad.Groups[0].Upper = []string{"Картон"}
	badBody, _ := json.Marshal(bad)
	for _, tc := range []struct{ name, body, message string }{
		{"неизвестный материал", string(badBody), "Строка 1 правила: материала верха «Картон» нет в списке сайта"},
		{"не JSON", "правило", "Не удалось прочитать правило"},
	} {
		response := markingSend(server, http.MethodPut, "/api/marking/rules", tc.body)
		if response.Code != http.StatusBadRequest || errorField(response) != "rules" || !strings.Contains(response.Body.String(), tc.message) {
			t.Errorf("%s: %d %s", tc.name, response.Code, response.Body.String())
		}
		if repo.settings["marking.rules"] != stored {
			t.Errorf("%s: правило изменено", tc.name)
		}
	}
}

// Данные робота m-ark: 200, форма ответа — контракт с роботом; ячейки правила считаются при запросе.
func TestMarkingFileRobot(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	id := addFile(t, repo, "заказ.xlsx", leatherBootsRow(t, "Женский", "36-1, 38-1", `,"article":{"value":"TEST-001","status":"ok"}`), "")
	response := markingGet(server, "/api/marking/files/"+strconv.FormatInt(id, 10)+"/robot")
	if response.Code != http.StatusOK {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	if keys := jsonKeys(t, response.Body.Bytes()); !slices.Equal(keys, []string{"etlMarkRobot", "file", "rows"}) {
		t.Errorf("ключи %v", keys)
	}
	var body struct {
		Version int               `json:"etlMarkRobot"`
		File    string            `json:"file"`
		Rows    []json.RawMessage `json:"rows"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || body.Version != 1 || body.File != "заказ.xlsx" || len(body.Rows) != 1 {
		t.Fatalf("%v %s", err, response.Body.String())
	}
	want := []string{"article", "color", "conformityDoc", "manufacturer", "problems", "sizeClassification", "sizes", "sourceRow"}
	if keys := jsonKeys(t, body.Rows[0]); !slices.Equal(keys, want) {
		t.Errorf("ключи строки %v", keys)
	}
	var row marking.RobotRow
	json.Unmarshal(body.Rows[0], &row)
	if row.SourceRow != 2 || row.Article != "TEST-001" || !slices.Equal(row.Sizes, []string{"36", "38"}) || len(row.Problems) != 0 ||
		row.ConformityDoc == nil || row.ConformityDoc.IssuedAt != "2026-07-10" || row.Manufacturer == nil || row.Manufacturer.TaxID != "923303027519" ||
		len(row.SizeClassification) != 2 || row.SizeClassification[1] != (marking.RobotSize{Size: "38", Category: "301811", TNVED: "6403911800", GPC: "10001076"}) {
		t.Errorf("строка %s", body.Rows[0])
	}
}

// Несуществующий файл — 404 на всех маршрутах с id; неверный id — 400.
func TestMarkingFileNotFound(t *testing.T) {
	server, _ := markingServer(repository.RoleAdmin)
	for _, route := range markingRoutes {
		if !strings.Contains(route.path, "/files/1") {
			continue
		}
		target := strings.Replace(route.path, "/files/1", "/files/99", 1)
		response := markingSend(server, route.method, target, route.body)
		if response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "Файл не найден") {
			t.Errorf("%s %s: %d %s", route.method, target, response.Code, response.Body.String())
		}
	}
	if response := markingGet(server, "/api/marking/files/abc"); response.Code != http.StatusBadRequest {
		t.Errorf("неверный id: %d", response.Code)
	}
}

// Файлы у каждого маркировщика свои: файл маркировщика 1 не виден в списке другого маркировщика, а маршруты
// с его id отвечают 404 «Файл не найден» как несуществующему, данные не меняются. Владелец и администратор
// работают с файлом. Файл без загрузившего (created_by NULL) — маркировщику 404, администратору виден.
func TestMarkingFilesOwnOnly(t *testing.T) {
	// as — сервер маркировок поверх repo, вход — сотрудником id с ролью role.
	as := func(repo *markingRepository, id int64, role string) *Server {
		server, _ := markingServer(role)
		server.auth = auth.NewAuthService(sessionUser{user: repository.User{ID: id, Email: "b@test", Role: role}}, time.Hour)
		useSlots(server, repo, &markingSlot{name: "first"}, &markingSlot{name: "second"})
		return server
	}
	expectHidden := func(t *testing.T, who string, server *Server, repo *markingRepository, id int64) {
		t.Helper()
		before := *repo.files[id]
		if response := markingGet(server, "/api/marking/files"); response.Code != http.StatusOK || response.Body.String() != "[]" {
			t.Errorf("%s: список %d %s", who, response.Code, response.Body.String())
		}
		for _, route := range markingRoutes {
			if !strings.Contains(route.path, "/files/1") {
				continue
			}
			target := strings.Replace(route.path, "/files/1", "/files/"+strconv.FormatInt(id, 10), 1)
			response := markingSend(server, route.method, target, route.body)
			if response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "Файл не найден") {
				t.Errorf("%s %s %s: %d %s", who, route.method, target, response.Code, response.Body.String())
			}
		}
		if len(repo.files) != 1 || !reflectEqualFile(before, *repo.files[id]) {
			t.Errorf("%s: изменён файл, файлов %d", who, len(repo.files))
		}
	}

	_, repo := markingServer(repository.RoleMarker)
	id := addFile(t, repo, "заказ.xlsx", checkRowsJSON, "") // загрузил сотрудник 1
	expectHidden(t, "другой маркировщик", as(repo, 2, repository.RoleMarker), repo, id)
	expectHidden(t, "модератор", as(repo, 3, repository.RoleModerator), repo, id)
	expectVisible := func(t *testing.T, who string, server *Server) {
		t.Helper()
		if opened := decodeFile(t, markingGet(server, "/api/marking/files/"+strconv.FormatInt(id, 10)), http.StatusOK); opened.ID != id || opened.FileName != "заказ.xlsx" {
			t.Errorf("%s: %+v", who, opened)
		}
		if items := markingList(t, server); len(items) != 1 || items[0].ID != id {
			t.Errorf("%s, список %+v", who, items)
		}
		if response := markingGet(server, "/api/marking/files/"+strconv.FormatInt(id, 10)+"/export"); response.Code != http.StatusOK {
			t.Errorf("%s, выгрузка %d %s", who, response.Code, response.Body.String())
		}
	}
	expectVisible(t, "владелец", as(repo, 1, repository.RoleMarker))
	expectVisible(t, "администратор", as(repo, 2, repository.RoleAdmin))

	repo.files[id].CreatedBy = nil
	expectHidden(t, "без загрузившего, сотрудник 1", as(repo, 1, repository.RoleMarker), repo, id)
	expectVisible(t, "без загрузившего, администратор", as(repo, 2, repository.RoleAdmin))
}

// twoSheetBook — xlsx с листами Sheet1 (одна строка заказа) и «Второй» (две строки).
func twoSheetBook(t *testing.T) []byte {
	t.Helper()
	header := []any{"Артикул", "Марка", "Наименование", "Пол", "Цвет", "Материал верха", "Материал подкладки", "Материал подошвы", "Размер", "Общее кол-во пар"}
	book := excelize.NewFile()
	defer book.Close()
	if _, err := book.NewSheet("Второй"); err != nil {
		t.Fatal(err)
	}
	sheets := map[string][][]any{
		"Sheet1": {header, {"S1", "BONAVI", "Кроссовки летние женские", "Ж", "Черный", "Текстиль", "Текстиль", "Резина", "36-40 (12221)", 8}},
		"Второй": {header, {"S2", "BONAVI", "Кроссовки летние женские", "Ж", "Черный", "Текстиль", "Текстиль", "Резина", "36-40 (12221)", 8},
			{"S3", "BONAVI", "Кроссовки летние женские", "Ж", "Белый", "Текстиль", "Текстиль", "Резина", "36-40 (12221)", 8}},
	}
	for sheet, rows := range sheets {
		for r, row := range rows {
			cell, _ := excelize.CoordinatesToCellName(1, r+1)
			if err := book.SetSheetRow(sheet, cell, &row); err != nil {
				t.Fatal(err)
			}
		}
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

// Смена листа: исходник из R2 разбирается заново по другому листу; проверка и отметка о выгрузке сбрасываются.
// noTempLeft — os.TempDir теста — пустая папка; в конце теста в ней не должно остаться временных файлов (исходник,
// скачанный для разбора или проверки, удаляется и при ошибке разбора).
func noTempLeft(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	for _, name := range []string{"TMPDIR", "TMP", "TEMP"} {
		t.Setenv(name, dir)
	}
	t.Cleanup(func() {
		if left, _ := os.ReadDir(dir); len(left) != 0 {
			t.Errorf("временные файлы не удалены: %v", left)
		}
	})
}

func TestChangeMarkingSheet(t *testing.T) {
	noTempLeft(t)
	server, repo := markingServer(repository.RoleAdmin)
	created := decodeFile(t, serveMarking(server, true, multipartRequest(t, "заказ.xlsx", twoSheetBook(t), "Sheet1")), http.StatusCreated)
	if created.Sheet != "Sheet1" || len(created.Rows) != 1 || !slices.Equal(created.Sheets, []string{"Sheet1", "Второй"}) {
		t.Fatalf("создан: лист %q, строк %d, листы %v", created.Sheet, len(created.Rows), created.Sheets)
	}
	now := time.Now()
	file := repo.files[created.ID]
	file.CheckedAt, file.ExportedAt, file.RemarkCount, file.Remarks = &now, &now, 1, repository.JSON(`[{"rows":[2],"field":"usage","text":"?","byPhoto":false}]`)

	path := "/api/marking/files/" + strconv.FormatInt(created.ID, 10) + "/sheet"
	for body, field := range map[string]string{`{"sheet":""}`: "sheet", `{"sheet":"Нет такого"}`: "sheet", `лист`: "sheet"} {
		if response := markingSend(server, http.MethodPost, path, body); response.Code != http.StatusBadRequest || errorField(response) != field {
			t.Errorf("%s: %d %s", body, response.Code, response.Body.String())
		}
	}
	changed := decodeFile(t, markingSend(server, http.MethodPost, path, `{"sheet":"Второй"}`), http.StatusOK)
	if changed.Sheet != "Второй" || len(changed.Rows) != 2 || changed.Rows[1].Cells["article"].Value != "S3" || changed.Check != nil ||
		changed.ExportedAt != nil || !changed.HasSource || changed.AI == nil || changed.AI.Used == nil {
		t.Errorf("после смены: лист %q, строк %d, check %v, exportedAt %v", changed.Sheet, len(changed.Rows), changed.Check, changed.ExportedAt)
	}
	items := markingList(t, server)
	if items[0].Sheet != "Второй" || items[0].Rows != 2 || items[0].Checked || items[0].Remarks != 0 || items[0].ExportedAt != nil {
		t.Errorf("список после смены %+v", items[0])
	}
}

// Две строки с одинаковым сочетанием (босоножки, зимняя обувь) — одно сочетание, замечание к обеим строкам.
const checkRowsJSON = `[{"sourceRow":5,"cells":{"brand":{"source":"BONAVI","value":"BONAVI","status":"ok"},
"kind":{"source":"Босоножки женские","value":"Босоножки","status":"fixed"},"usage":{"source":"Босоножки женские","value":"Зимняя обувь","status":"fixed"},
"sizes":{"source":"","value":"36-2, 37-4","status":"ok"}}},
{"sourceRow":6,"cells":{"brand":{"source":"BONAVI","value":"BONAVI","status":"ok"},
"kind":{"source":"Босоножки женские","value":"Босоножки","status":"fixed"},"usage":{"source":"Босоножки женские","value":"Зимняя обувь","status":"fixed"},
"sizes":{"source":"","value":"37-1, 36-3","status":"ok"}}}]`

// checkSlot — настроенная сценарная модель проверки: на любой запрос отвечает reply (настоящий ИИ не вызывается);
// beforeReply (если задан) выполняется перед ответом — «пока ИИ думал».
type checkSlot struct {
	markingSlot
	reply       string
	users       []string
	beforeReply func()
}

func (m *checkSlot) Configured() bool { return true }
func (m *checkSlot) AskJSON(_ context.Context, _, user string) (string, error) {
	m.calls++
	m.users = append(m.users, user)
	if m.beforeReply != nil {
		m.beforeReply()
	}
	return m.reply, nil
}

// checkServer — сервер администратора, первый слот маркировок — checkSlot.
func checkServer(reply string) (*Server, *markingRepository, *checkSlot) {
	server, repo := markingServer(repository.RoleAdmin)
	slot := &checkSlot{markingSlot: markingSlot{name: "checker"}, reply: reply}
	useSlots(server, repo, slot, &markingSlot{name: "second"})
	return server, repo, slot
}

// Проверка — по сохранённой таблице; замечания, число проверенных и итог ИИ сохраняются и приходят в «файле».
func TestCheckMarkingFile(t *testing.T) {
	noTempLeft(t)
	const reply = `{"items":[{"id":1,"field":"usage","text":"Босоножки, а сезон — зимняя обувь","suggestion":"летняя обувь"}]}`
	const want = `{"remarks":[{"rows":[5,6],"field":"usage","text":"Босоножки, а сезон — зимняя обувь","suggestion":"Летняя обувь","byPhoto":false}],` +
		`"checked":1,"ai":{"used":["checker"],"error":""}}`
	server, repo, slot := checkServer(reply)
	id := addFile(t, repo, "заказ.xlsx", checkRowsJSON, "")
	response := markingSend(server, http.MethodPost, "/api/marking/files/1/check", "")
	if response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("%d %s", response.Code, response.Body.String())
	}
	if slot.calls != 1 || strings.Contains(slot.users[0], "BONAVI") {
		t.Errorf("запросов %d: %v", slot.calls, slot.users)
	}
	if body := markingGet(server, "/api/marking/files/1").Body.String(); !strings.Contains(body, `"check":`+want+`,`) {
		t.Errorf("check в файле: %s", body[strings.Index(body, `"check"`):])
	}
	if items := markingList(t, server); !items[0].Checked || items[0].Remarks != 1 {
		t.Errorf("список %+v", items[0])
	}
	// Разобрали замечание — PUT с remarks: [] — проверка остаётся, замечаний нет.
	markingSend(server, http.MethodPut, "/api/marking/files/1", `{"sheet":"Sheet1","rows":`+fullRows(t, checkRowsJSON)+`,"remarks":[]}`)
	opened := decodeFile(t, markingGet(server, "/api/marking/files/1"), http.StatusOK)
	if opened.Check == nil || opened.Check.Remarks == nil || len(opened.Check.Remarks) != 0 || opened.Check.Checked != 1 {
		t.Errorf("после разбора: %+v", opened.Check)
	}
	if string(repo.files[id].Remarks) != "[]" {
		t.Errorf("замечания в БД %s", repo.files[id].Remarks)
	}

	// Замечаний нет — remarks: []; битый сохранённый исходник проверку не ломает (без фото).
	server, repo, slot = checkServer(`{"items":[]}`)
	key, _ := repo.store.PutMarkingSource(context.Background(), 1, "заказ.xlsx", strings.NewReader("не excel"), int64(len("не excel")))
	addFile(t, repo, "заказ.xlsx", checkRowsJSON, key)
	response = markingSend(server, http.MethodPost, "/api/marking/files/1/check", "")
	if want := `{"remarks":[],"checked":1,"ai":{"used":["checker"],"error":""}}`; response.Code != http.StatusOK || response.Body.String() != want || slot.calls != 1 {
		t.Errorf("без замечаний: %d %s", response.Code, response.Body.String())
	}
	if items := markingList(t, server); !items[0].Checked || items[0].Remarks != 0 {
		t.Errorf("список %+v", items[0])
	}

	// Модели не настроены — 400 «ИИ выключен», итог не записан.
	plain, repo := markingServer(repository.RoleAdmin)
	addFile(t, repo, "заказ.xlsx", checkRowsJSON, "")
	response = markingSend(plain, http.MethodPost, "/api/marking/files/1/check", "")
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "ИИ выключен: проверка недоступна") ||
		errorField(response) != "ai" || repo.files[1].CheckedAt != nil {
		t.Errorf("без ИИ: %d %s", response.Code, response.Body.String())
	}
}

// Лист сменили, пока ИИ проверял: замечания по строкам прежнего листа не сохраняются — 409, проверки в записи нет.
func TestCheckMarkingFileSheetChanged(t *testing.T) {
	server, repo, slot := checkServer(`{"items":[{"id":1,"field":"usage","text":"Босоножки, а сезон — зимняя обувь","suggestion":"летняя обувь"}]}`)
	id := addFile(t, repo, "заказ.xlsx", checkRowsJSON, "")
	slot.beforeReply = func() {
		// То же, что делает POST …/sheet: таблица другого листа, проверка сброшена.
		changed := repository.MarkingFile{ID: id, Sheets: repository.JSON(`["Sheet1","Второй"]`), Sheet: "Второй", TableRows: repository.JSON("[]")}
		if err := repo.ReplaceMarkingSheet(context.Background(), &changed); err != nil {
			t.Error(err)
		}
	}
	response := markingSend(server, http.MethodPost, "/api/marking/files/1/check", "")
	if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Лист сменили, пока шла проверка: запустите проверку ещё раз") || slot.calls != 1 {
		t.Errorf("%d %s, запросов %d", response.Code, response.Body.String(), slot.calls)
	}
	file := repo.files[id]
	if file.CheckedAt != nil || file.RemarkCount != 0 || string(file.Remarks) != "[]" || file.CheckCount != 0 || file.Sheet != "Второй" {
		t.Errorf("записано: checked %v, замечаний %d %s, лист %q", file.CheckedAt, file.RemarkCount, file.Remarks, file.Sheet)
	}
	if items := markingList(t, server); items[0].Checked || items[0].Remarks != 0 {
		t.Errorf("список %+v", items[0])
	}
	if opened := decodeFile(t, markingGet(server, "/api/marking/files/1"), http.StatusOK); opened.Check != nil {
		t.Errorf("check в файле: %+v", opened.Check)
	}
}

// visionSlot — checkSlot со зрением: на запрос по фото отвечает photoReply.
type visionSlot struct {
	checkSlot
	photoReply string
	photos     int
}

func (m *visionSlot) Vision() bool { return true }
func (m *visionSlot) AskJSONImages(context.Context, string, string, []string) (string, error) {
	m.photos++
	return m.photoReply, nil
}

// Фото для проверки берутся из сохранённого исходника (лист файла).
func TestCheckMarkingFilePhotosFromSource(t *testing.T) {
	noTempLeft(t)
	book := excelize.NewFile()
	defer book.Close()
	header := []any{"Артикул", "Цвет"}
	if err := book.SetSheetRow("Sheet1", "A1", &header); err != nil {
		t.Fatal(err)
	}
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 3, 2))); err != nil {
		t.Fatal(err)
	}
	if err := book.AddPictureFromBytes("Sheet1", "K2", &excelize.Picture{Extension: ".png", File: picture.Bytes()}); err != nil {
		t.Fatal(err)
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	server, repo := markingServer(repository.RoleAdmin)
	slot := &visionSlot{checkSlot: checkSlot{markingSlot: markingSlot{name: "checker"},
		reply: `{"items":[{"id":1,"field":"color","text":"в файле 蓝色","suggestion":"Голубой"}]}`}, photoReply: `{"value":"Темно-синий","sure":true}`}
	useSlots(server, repo, slot, &markingSlot{name: "second"})
	key, _ := repo.store.PutMarkingSource(context.Background(), 1, "заказ.xlsx", bytes.NewReader(buffer.Bytes()), int64(buffer.Len()))
	addFile(t, repo, "заказ.xlsx", `[{"sourceRow":2,"cells":{"color":{"source":"蓝色","value":"Синий","status":"fixed"}}}]`, key)
	response := markingSend(server, http.MethodPost, "/api/marking/files/1/check", "")
	if response.Code != http.StatusOK || slot.photos != 1 || !strings.Contains(response.Body.String(), `"suggestion":"Темно-синий","byPhoto":true`) {
		t.Errorf("%d %s, запросов по фото %d", response.Code, response.Body.String(), slot.photos)
	}
}

// Фото строк на странице файла — из сохранённого исходника .xls по листу файла: превью всех строк JSON, фото строки —
// PNG как в файле; у строки без фото — 404, номер не число — 400. Фото держатся в кэше: исходник уже удалён — отдаются.
// Файл без исходника — пустые превью.
func TestMarkingFilePhotos(t *testing.T) {
	noTempLeft(t)
	data, err := os.ReadFile(filepath.Join("..", "service", "marking", "testdata", "volkova_order.xls"))
	if err != nil {
		t.Fatal(err)
	}
	server, repo := markingServer(repository.RoleAdmin)
	key, _ := repo.store.PutMarkingSource(context.Background(), 1, "заказ.xls", bytes.NewReader(data), int64(len(data)))
	id := addFile(t, repo, "заказ.xls", "[]", key)
	repo.files[id].Sheet = "Обработка"

	response := markingGet(server, "/api/marking/files/1/photos")
	var thumbs struct {
		Photos map[string]string `json:"photos"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &thumbs); response.Code != http.StatusOK || err != nil {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	if len(thumbs.Photos) != 316 || !strings.HasPrefix(thumbs.Photos["6"], "data:image/jpeg;base64,") {
		t.Errorf("превью: %d, строка 6 %.40q", len(thumbs.Photos), thumbs.Photos["6"])
	}

	if err := repo.store.DeleteMarkingSource(context.Background(), key); err != nil {
		t.Fatal(err)
	}
	photo := markingGet(server, "/api/marking/files/1/photos/6")
	if photo.Code != http.StatusOK || photo.Header().Get("Content-Type") != "image/png" ||
		photo.Header().Get("Cache-Control") != "private, max-age=3600" || !bytes.HasPrefix(photo.Body.Bytes(), []byte("\x89PNG")) {
		t.Errorf("фото: %d %v %.20q", photo.Code, photo.Header(), photo.Body.String())
	}
	if response := markingGet(server, "/api/marking/files/1/photos/999"); response.Code != http.StatusNotFound {
		t.Errorf("строка без фото: %d %s", response.Code, response.Body.String())
	}
	for _, row := range []string{"abc", "0", "-1"} {
		if response := markingGet(server, "/api/marking/files/1/photos/"+row); response.Code != http.StatusBadRequest {
			t.Errorf("строка %q: %d %s", row, response.Code, response.Body.String())
		}
	}

	addFile(t, repo, "без исходника.xls", "[]", "")
	if response := markingGet(server, "/api/marking/files/2/photos"); response.Code != http.StatusOK || response.Body.String() != `{"photos":{}}` {
		t.Errorf("без исходника: %d %s", response.Code, response.Body.String())
	}
	if response := markingGet(server, "/api/marking/files/2/photos/2"); response.Code != http.StatusNotFound {
		t.Errorf("без исходника, фото строки: %d", response.Code)
	}
}

// Выгрузка: xlsx сохранённой таблицы с именем «<имя> — маркировки.xlsx»; ставит отметку о выгрузке; «Скопировать для
// сайта» — тоже.
func TestExportMarkingFile(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	addFile(t, repo, "заказ.xls", `[{"sourceRow":2,"cells":{"brand":{"value":"BONAVI","status":"ok"},"upper":{"value":"","status":"ask"}}}]`, "")
	response := markingGet(server, "/api/marking/files/1/export")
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
	if items := markingList(t, server); items[0].ExportedAt == nil {
		t.Error("выгрузка не отмечена")
	}
	if opened := decodeFile(t, markingGet(server, "/api/marking/files/1"), http.StatusOK); opened.ExportedAt == nil {
		t.Error("exportedAt в файле")
	}

	// «Скопировать для сайта» — 204 и отметка.
	addFile(t, repo, "второй.xlsx", "[]", "")
	if response := markingSend(server, http.MethodPost, "/api/marking/files/2/exported", ""); response.Code != http.StatusNoContent || repo.files[2].ExportedAt == nil {
		t.Errorf("exported: %d %s", response.Code, response.Body.String())
	}
}

// Удаление убирает запись и исходник в R2.
func TestDeleteMarkingFile(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	decodeFile(t, serveMarking(server, true, multipartRequest(t, "заказ.xlsx", twoSheetBook(t), "")), http.StatusCreated)
	if objects, _ := repo.store.List(context.Background()); len(objects) != 1 {
		t.Fatalf("объектов %d", len(objects))
	}
	if response := serveHandler(http.MethodDelete, "/files/:id", "/files/1", "", server.deleteMarkingFile); response.Code != http.StatusNoContent {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	if objects, _ := repo.store.List(context.Background()); len(objects) != 0 || len(repo.files) != 0 {
		t.Errorf("осталось объектов %d, файлов %d", len(objects), len(repo.files))
	}
	if response := markingGet(server, "/api/marking/files/1"); response.Code != http.StatusNotFound {
		t.Errorf("после удаления: %d", response.Code)
	}
}

// /api/photos/:key исходники маркировок не отдаёт, даже вошедшему администратору.
func TestPhotosDoNotServeMarkingSources(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	server.photos = repo.store
	key, err := repo.store.PutMarkingSource(context.Background(), 1, "заказ.xlsx", strings.NewReader("excel"), int64(len("excel")))
	if err != nil {
		t.Fatal(err)
	}
	for _, target := range []string{"/api/photos/" + key, "/api/photos/" + url.PathEscape(key), "/api/photos/" + strings.TrimPrefix(key, "marking/")} {
		if response := markingGet(server, target); response.Code != http.StatusNotFound || strings.Contains(response.Body.String(), "excel") {
			t.Errorf("%s: %d %s", target, response.Code, response.Body.String())
		}
	}
}

// Решения проверяются обработчиком напрямую: 204 gin отправляет только после журнала действий, а журналу нужна БД.
func TestSaveMarkingDecision(t *testing.T) {
	send := func(body string) (*httptest.ResponseRecorder, *markingRepository) {
		server, repo := markingServer(repository.RoleAdmin)
		return serveHandler(http.MethodPost, "/decisions", "/decisions", body, server.saveMarkingDecision), repo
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

// Забыть решение: ошибка — 400 с полем и ничего не удалено; успех — 204 и удалена только запись этого поля и текста.
func TestDeleteMarkingDecision(t *testing.T) {
	send := func(body string) (*httptest.ResponseRecorder, *markingRepository) {
		server, repo := markingServer(repository.RoleAdmin)
		repo.saved = []string{"lining|экокожа|Экокожа|Искусственная кожа", "upper|экокожа|Экокожа|Искусственная кожа", "oldfield|экокожа|Экокожа|Текстиль"}
		return serveHandler(http.MethodDelete, "/decisions", "/decisions", body, server.deleteMarkingDecision), repo
	}
	for _, tc := range []struct{ name, body, wantField string }{
		{"пустое поле", `{"field":"","source":"Экокожа"}`, "field"},
		{"нет поля", `{"source":"Экокожа"}`, "field"},
		{"пустой источник", `{"field":"lining","source":" "}`, "source"},
		{"длинный источник", `{"field":"lining","source":"` + strings.Repeat("я", 501) + `"}`, "source"},
		{"не JSON", `решение`, ""},
	} {
		response, repo := send(tc.body)
		if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"field":"`+tc.wantField+`"`) || len(repo.saved) != 3 {
			t.Errorf("%s: %d %s, осталось %v", tc.name, response.Code, response.Body.String(), repo.saved)
		}
	}
	response, repo := send(`{"field":"lining","source":" ЭКОКОЖА"}`)
	if response.Code != http.StatusNoContent || !slices.Equal(repo.saved, []string{"upper|экокожа|Экокожа|Искусственная кожа", "oldfield|экокожа|Экокожа|Текстиль"}) {
		t.Errorf("%d %s, осталось %v", response.Code, response.Body.String(), repo.saved)
	}
	// Поле, которого среди списков нет (страница показывает и такие решения), — тоже удаляется.
	response, repo = send(`{"field":"oldfield","source":"Экокожа"}`)
	if response.Code != http.StatusNoContent || !slices.Equal(repo.saved, []string{"lining|экокожа|Экокожа|Искусственная кожа", "upper|экокожа|Экокожа|Искусственная кожа"}) {
		t.Errorf("поле не список: %d %s, осталось %v", response.Code, response.Body.String(), repo.saved)
	}
}

// Страница решений: поля-списки со списками и все решения с автором.
func TestListMarkingDecisions(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	repo.saved = []string{"lining|экокожа|Экокожа|Искусственная кожа"}
	response := markingGet(server, "/api/marking/decisions")
	var got struct {
		Fields    []marking.Field `json:"fields"`
		Decisions []struct {
			Field, Source, Value, CreatedBy string
			CreatedAt, UpdatedAt            time.Time
		} `json:"decisions"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &got) != nil {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	if len(got.Fields) == 0 || slices.ContainsFunc(got.Fields, func(f marking.Field) bool { return len(f.Options) == 0 }) {
		t.Errorf("поля %+v", got.Fields)
	}
	if len(got.Decisions) != 1 || got.Decisions[0].Field != "lining" || got.Decisions[0].Source != "Экокожа" ||
		got.Decisions[0].Value != "Искусственная кожа" || got.Decisions[0].CreatedBy != "Alina" ||
		!strings.Contains(response.Body.String(), `"createdAt":`) || !strings.Contains(response.Body.String(), `"updatedAt":`) {
		t.Errorf("решения %s", response.Body.String())
	}
}

// Правка решения: ошибка — 400 с полем, нет решения — 404, новый текст занят — 409, ничего не изменено; успех — 204.
func TestUpdateMarkingDecision(t *testing.T) {
	initial := []string{"lining|экокожа|Экокожа|Искусственная кожа", "lining|флис|Флис|Текстиль"}
	send := func(body string) (*httptest.ResponseRecorder, *markingRepository) {
		server, repo := markingServer(repository.RoleAdmin)
		repo.saved = slices.Clone(initial)
		return serveHandler(http.MethodPut, "/decisions", "/decisions", body, server.updateMarkingDecision), repo
	}
	for _, tc := range []struct {
		name, body string
		code       int
		want       string
	}{
		{"значения нет в списке", `{"field":"lining","oldSource":"Экокожа","source":"Экокожа","value":"Экокожа"}`, http.StatusBadRequest, `"field":"value"`},
		{"поле не список", `{"field":"article","oldSource":"A1","source":"A1","value":"A1"}`, http.StatusBadRequest, `"field":"field"`},
		{"пустой источник", `{"field":"lining","oldSource":"Экокожа","source":" ","value":"Текстиль"}`, http.StatusBadRequest, `"field":"source"`},
		{"пустой прежний источник", `{"field":"lining","oldSource":"","source":"Экокожа","value":"Текстиль"}`, http.StatusBadRequest, `"field":"oldSource"`},
		{"не JSON", `решение`, http.StatusBadRequest, `"field":""`},
		{"нет решения", `{"field":"upper","oldSource":"Экокожа","source":"Экокожа","value":"Текстиль"}`, http.StatusNotFound, "Решение не найдено"},
		{"текст занят", `{"field":"lining","oldSource":"Экокожа","source":" ФЛИС","value":"Текстиль"}`, http.StatusConflict, "Для этого текста в этом поле решение уже есть"},
	} {
		response, repo := send(tc.body)
		if response.Code != tc.code || !strings.Contains(response.Body.String(), tc.want) || !slices.Equal(repo.saved, initial) {
			t.Errorf("%s: %d %s, записи %v", tc.name, response.Code, response.Body.String(), repo.saved)
		}
	}
	response, repo := send(`{"field":"lining","oldSource":"экокожа","source":"Кожзам","value":"Текстиль"}`)
	if response.Code != http.StatusNoContent || !slices.Equal(repo.saved, []string{"lining|кожзам|Кожзам|Текстиль", "lining|флис|Флис|Текстиль"}) {
		t.Errorf("%d %s, записи %v", response.Code, response.Body.String(), repo.saved)
	}
}

func TestMarkingAISettings(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	response := serveMarking(server, true, httptest.NewRequest(http.MethodGet, "/api/marking/ai", nil))
	// Слоты не настроены — выбора нет: models пустой массив.
	want := `{"first":{"name":"first","enabled":true,"available":false,"models":[]},"second":{"name":"second","enabled":true,"available":false,"models":[]},` +
		noPhoto + `}`
	if response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("GET: %d %s", response.Code, response.Body.String())
	}
	response = serveMarking(server, true, httptest.NewRequest(http.MethodPut, "/api/marking/ai", strings.NewReader(`{"firstEnabled":true,"secondEnabled":false}`)))
	want = `{"first":{"name":"first","enabled":true,"available":false,"models":[]},"second":{"name":"second","enabled":false,"available":false,"models":[]},` +
		noPhoto + `}`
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
	useSlots(server, repo, slot("claude-sonnet-5-5", claude), slot("deepseek-v4-pro", deepseek),
		slot("claude-opus-5-5", claude), slot("deepseek-flash", deepseek))
	put := func(body string) *httptest.ResponseRecorder {
		return serveMarking(server, true, httptest.NewRequest(http.MethodPut, "/api/marking/ai", strings.NewReader(body)))
	}

	response := serveMarking(server, true, httptest.NewRequest(http.MethodGet, "/api/marking/ai", nil))
	want := `{"first":{"name":"claude-sonnet-5-5","enabled":true,"available":true,"models":["claude-haiku-5-5","claude-sonnet-5-5","claude-opus-5-5"]},` +
		`"second":{"name":"deepseek-v4-pro","enabled":true,"available":true,"models":["deepseek-flash","deepseek-v4-pro"]},` + noPhoto + `}`
	if response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("GET: %d %s", response.Code, response.Body.String())
	}

	response = put(`{"firstEnabled":true,"secondEnabled":false,"firstModel":"claude-opus-5-5","secondModel":""}`)
	want = `{"first":{"name":"claude-opus-5-5","enabled":true,"available":true,"models":["claude-haiku-5-5","claude-sonnet-5-5","claude-opus-5-5"]},` +
		`"second":{"name":"deepseek-v4-pro","enabled":false,"available":true,"models":["deepseek-flash","deepseek-v4-pro"]},` + noPhoto + `}`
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

// noPhoto — настройки оценки по фото, когда ни одна модель слотов не смотрит фото: Sonnet по умолчанию недоступен.
const noPhoto = `"photo":{"name":"claude-sonnet-5-5","enabled":true,"available":false,"models":[]}`

// Оценка по фото: выбор — модели слотов со зрением; photoEnabled и photoModel меняют настройку, модель не из выбора —
// 400 с полем photoModel и ничего не сохранено.
func TestMarkingAIPhoto(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	claude := []string{"claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"}
	slot := func(name string) *visionSlot {
		return &visionSlot{checkSlot: checkSlot{markingSlot: markingSlot{name: name, models: claude}}}
	}
	useSlots(server, repo, slot("claude-sonnet-5-5"), &markingSlot{name: "second"}, slot("claude-haiku-5-5"))
	put := func(body string) *httptest.ResponseRecorder {
		return serveMarking(server, true, httptest.NewRequest(http.MethodPut, "/api/marking/ai", strings.NewReader(body)))
	}

	response := serveMarking(server, true, httptest.NewRequest(http.MethodGet, "/api/marking/ai", nil))
	want := `"photo":{"name":"claude-sonnet-5-5","enabled":true,"available":true,"models":["claude-haiku-5-5","claude-sonnet-5-5"]}}`
	if response.Code != http.StatusOK || !strings.HasSuffix(response.Body.String(), want) {
		t.Errorf("GET: %d %s", response.Code, response.Body.String())
	}

	response = put(`{"firstEnabled":true,"secondEnabled":true,"photoEnabled":false,"photoModel":"claude-haiku-5-5"}`)
	want = `"photo":{"name":"claude-haiku-5-5","enabled":false,"available":true,"models":["claude-haiku-5-5","claude-sonnet-5-5"]}}`
	if response.Code != http.StatusOK || !strings.HasSuffix(response.Body.String(), want) {
		t.Errorf("PUT: %d %s", response.Code, response.Body.String())
	}
	saved := map[string]string{"marking_ai_first_enabled": "true", "marking_ai_second_enabled": "true",
		"marking_photo_enabled": "false", "marking_photo_model": "claude-haiku-5-5"}
	if !maps.Equal(repo.settings, saved) {
		t.Errorf("настройки %v", repo.settings)
	}

	response = put(`{"firstEnabled":false,"secondEnabled":false,"photoEnabled":true,"photoModel":"claude-opus-5-5"}`)
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"field":"photoModel"`) {
		t.Errorf("модель не из выбора: %d %s", response.Code, response.Body.String())
	}
	if !maps.Equal(repo.settings, saved) {
		t.Errorf("записано при ошибке: %v", repo.settings)
	}
}

// Лист шире 200 столбцов — 400 с полем file.
func TestCreateMarkingFileTooWide(t *testing.T) {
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
