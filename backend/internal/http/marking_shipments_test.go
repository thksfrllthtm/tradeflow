package httpapi

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
	"github.com/xuri/excelize/v2"
)

// Сотрудники склада и передач (поверх markedOrder: клиент 1, импортер 2, модератор 4, администратор 5): карго 6
// «Карго Восток», карго 7 без имени (email), заблокированный карго 8, другой клиент 9, инвойсер 10.
const (
	shipClient   = int64(1)
	shipCargo    = int64(6)
	shipCargo2   = int64(7)
	shipDisabled = int64(8)
	shipStranger = int64(9)
)

// shipmentKeys, shipmentItemKeys, stockKeys — ключи ответов по контракту: frontend читает ровно их.
var (
	shipmentKeys = []string{"cargoDeleted", "cargoId", "cargoName", "clientId", "clientName", "codeCount", "createdAt", "decidedAt", "id", "items", "note",
		"rejectedBySystem", "status"}
	shipmentItemKeys = []string{"article", "bySystem", "count", "decidedAt", "fileId", "fileName", "name", "note", "sizes", "sourceRow", "status"}
	stockKeys        = []string{"accepted", "article", "fileCreatedAt", "fileId", "fileName", "name", "sent", "sizes", "sourceRow", "stock"}
)

// setCells — ячейки field строк заказа id (номер строки → значение).
func setCells(t *testing.T, repo *markingRepository, id int64, field string, values map[int]string) {
	t.Helper()
	var rows []marking.Row
	if err := json.Unmarshal(repo.files[id].TableRows, &rows); err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if value, ok := values[row.SourceRow]; ok {
			row.Cells[field] = marking.Cell{Value: value, Status: marking.StatusOK}
		}
	}
	encoded, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	repo.files[id].TableRows = encoded
}

// shipmentOrder — markedOrder (строка 5 — 6 кодов, 6 — 4, 7 отклонена) с наименованием и артикулом строк 5 «Сапоги»
// A5 и 6 «Ботинки» A6, открытый клиенту 1, у строк 5 и 6 — «Коды нанесены» (без отметки строку не отправить);
// сотрудники передач — как в константах выше.
func shipmentOrder(t *testing.T) (*markingRepository, int64) {
	t.Helper()
	repo, id := markedOrder(t)
	now := time.Now()
	for user, u := range map[int64]repository.User{shipCargo: {Name: "Карго Восток", Role: repository.RoleCargo},
		shipCargo2: {Email: "cargo2@test", Role: repository.RoleCargo}, shipDisabled: {Name: "Бывший карго", Role: repository.RoleCargo, DisabledAt: &now},
		shipStranger: {Name: "Другой клиент", Role: repository.RoleClient}, 10: {Name: "Инвойсер", Role: repository.RoleInvoicer}} {
		u.ID = user
		repo.users[user] = u
	}
	setCells(t, repo, id, "name", map[int]string{5: "Сапоги", 6: "Ботинки"})
	setCells(t, repo, id, "article", map[int]string{5: "A5", 6: "A6"})
	decodeMarks(t, openMarks(as(repo, 5, repository.RoleAdmin), id))
	applyRows(t, repo, id, 5, 6)
	return repo, id
}

// shipBody — тело отправки карго cargo: items — JSON-массив позиций, где {file} — id заказа.
func shipBody(cargo, file int64, items string) string {
	return fmt.Sprintf(`{"cargoId":%d,"items":%s}`, cargo, strings.ReplaceAll(items, "{file}", strconv.FormatInt(file, 10)))
}

// ship — клиент 1 отправляет карго 6 позиции items (как в shipBody); ответ — 201, id передачи.
func ship(t *testing.T, repo *markingRepository, id int64, items string) int64 {
	t.Helper()
	response := markingSend(as(repo, shipClient, repository.RoleClient), http.MethodPost, "/api/marking/shipments", shipBody(shipCargo, id, items))
	return decodeShipment(t, response, http.StatusCreated).ID
}

func shipmentPath(id int64, action string) string {
	return "/api/marking/shipments/" + strconv.FormatInt(id, 10) + "/" + action
}

type shipmentResponse struct {
	repository.MarkingShipment
	ItemList []repository.MarkingShipmentItem `json:"items"`
}

// decodeShipment — ответ «передача» с кодом code: ключи — shipmentKeys, ключи позиций — shipmentItemKeys.
func decodeShipment(t *testing.T, response *httptest.ResponseRecorder, code int) shipmentResponse {
	t.Helper()
	if response.Code != code {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	return decodeShipmentJSON(t, response.Body.Bytes())
}

func decodeShipmentJSON(t *testing.T, raw []byte) shipmentResponse {
	t.Helper()
	if keys := jsonKeys(t, raw); !slices.Equal(keys, shipmentKeys) {
		t.Errorf("ключи передачи %v", keys)
	}
	var items struct {
		Items []json.RawMessage `json:"items"`
	}
	json.Unmarshal(raw, &items)
	for _, item := range items.Items {
		if keys := jsonKeys(t, item); !slices.Equal(keys, shipmentItemKeys) {
			t.Errorf("ключи позиции %v", keys)
		}
	}
	var out shipmentResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("%v: %s", err, raw)
	}
	return out
}

// shipmentList — GET /api/marking/shipments от server: 200, передачи по контракту.
func shipmentList(t *testing.T, server *Server) []shipmentResponse {
	t.Helper()
	response := markingGet(server, "/api/marking/shipments")
	var body struct {
		Shipments []json.RawMessage `json:"shipments"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &body) != nil || body.Shipments == nil {
		t.Fatalf("список передач: %d %s", response.Code, response.Body.String())
	}
	out := []shipmentResponse{}
	for _, raw := range body.Shipments {
		out = append(out, decodeShipmentJSON(t, raw))
	}
	return out
}

// stockRows — GET /api/marking/stock клиента 1: 200, строки по контракту.
func stockRows(t *testing.T, repo *markingRepository, client int64) []repository.MarkingStockRow {
	t.Helper()
	response := markingGet(as(repo, client, repository.RoleClient), "/api/marking/stock")
	var body struct {
		Rows []json.RawMessage `json:"rows"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &body) != nil || body.Rows == nil {
		t.Fatalf("склад: %d %s", response.Code, response.Body.String())
	}
	var rows []repository.MarkingStockRow
	for _, raw := range body.Rows {
		if keys := jsonKeys(t, raw); !slices.Equal(keys, stockKeys) {
			t.Errorf("ключи строки склада %v", keys)
		}
		var row repository.MarkingStockRow
		json.Unmarshal(raw, &row)
		rows = append(rows, row)
	}
	return rows
}

// stockCounts — склад клиента 1 по строкам: [на складе, отправлены, у карго].
func stockCounts(t *testing.T, repo *markingRepository) map[int][3]int {
	t.Helper()
	out := map[int][3]int{}
	for _, row := range stockRows(t, repo, shipClient) {
		out[row.SourceRow] = [3]int{row.Stock, row.Sent, row.Accepted}
	}
	return out
}

// shipState — снимок передач и пометок кодов: запрос без права ничего не меняет.
func shipState(repo *markingRepository) string {
	encoded, _ := json.Marshal(struct {
		S []repository.MarkingShipment
		C map[string]int64
	}{repo.shipments, repo.shipped})
	return string(encoded)
}

// Права на 8 маршрутов склада и передач: клиенту — склад, карго, отправка, передача по ключу (здесь ключа нет — 404) и
// список; карго — список, принять, отклонить, выгрузить; импортеру, модератору, администратору, инвойсеру и чужой из двух ролей — 403, данные не меняются; без входа — 401.
func TestMarkingShipmentRoutesAccess(t *testing.T) {
	routes := []struct {
		method, path, body string
		allowed            []string
		code               int
		accepted           bool // передача 1 перед запросом принята
	}{
		{http.MethodGet, "/api/marking/stock", "", []string{repository.RoleClient}, http.StatusOK, false},
		{http.MethodGet, "/api/marking/cargos", "", []string{repository.RoleClient}, http.StatusOK, false},
		{http.MethodPost, "/api/marking/shipments", `[{"fileId":{file},"sourceRow":6,"count":1}]`, []string{repository.RoleClient}, http.StatusCreated, false},
		{http.MethodGet, "/api/marking/shipments/by-key/missing", "", []string{repository.RoleClient}, http.StatusNotFound, false},
		{http.MethodGet, "/api/marking/shipments", "", []string{repository.RoleClient, repository.RoleCargo}, http.StatusOK, false},
		{http.MethodPost, shipmentPath(1, "accept"), "", []string{repository.RoleCargo}, http.StatusOK, false},
		{http.MethodPost, shipmentPath(1, "reject"), `{"note":"брак"}`, []string{repository.RoleCargo}, http.StatusOK, false},
		{http.MethodGet, shipmentPath(1, "codes"), "", []string{repository.RoleCargo}, http.StatusOK, true},
	}
	users := map[string]int64{repository.RoleClient: shipClient, repository.RoleCargo: shipCargo, repository.RoleImporter: 2,
		repository.RoleModerator: 4, repository.RoleAdmin: 5, repository.RoleInvoicer: 10}
	for _, route := range routes {
		for role, user := range users {
			repo, id := shipmentOrder(t)
			ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
			if route.accepted {
				decodeShipment(t, markingSend(as(repo, shipCargo, repository.RoleCargo), http.MethodPost, shipmentPath(1, "accept"), ""), http.StatusOK)
			}
			body := route.body
			if route.method == http.MethodPost && route.path == "/api/marking/shipments" {
				body = shipBody(shipCargo, id, route.body)
			}
			before := shipState(repo)
			response := serveMarking(as(repo, user, role), true, httptest.NewRequest(route.method, route.path, strings.NewReader(body)))
			if slices.Contains(route.allowed, role) {
				if response.Code != route.code {
					t.Errorf("%s %s %s: %d %s, ждали %d", role, route.method, route.path, response.Code, response.Body.String(), route.code)
				}
				continue
			}
			if response.Code != http.StatusForbidden {
				t.Errorf("%s %s %s: %d %s, ждали 403", role, route.method, route.path, response.Code, response.Body.String())
			}
			if shipState(repo) != before {
				t.Errorf("%s %s %s: изменены передачи", role, route.method, route.path)
			}
		}
		repo, id := shipmentOrder(t)
		ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
		before := shipState(repo)
		request := httptest.NewRequest(route.method, route.path, strings.NewReader(shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`)))
		if response := serveMarking(as(repo, shipCargo, repository.RoleCargo), false, request); response.Code != http.StatusUnauthorized || shipState(repo) != before {
			t.Errorf("без входа %s %s: %d", route.method, route.path, response.Code)
		}
	}
}

// Карго открыты только вход, передачи кодов и чтение своих строк заказов: остальное в «Маркировках» (правка файлов, склад, список карго, отправка, настройки) и любой
// другой раздел — 403; белый список — по целому сегменту пути.
func TestMarkingCargoSections(t *testing.T) {
	repo, id := shipmentOrder(t)
	cargo := as(repo, shipCargo, repository.RoleCargo)
	file := markingPath(id)
	for _, route := range []struct {
		method, path, body string
		section            bool // закрыт белым списком (code forbidden), а не ролью маршрута
	}{
		{http.MethodPost, "/api/marking/files", "", true},
		{http.MethodPut, file, `{"sheet":"Sheet1","rows":[]}`, true},
		{http.MethodDelete, file, "", true},
		{http.MethodPut, file + "/stages", `{"rows":[5],"stage":""}`, true},
		{http.MethodGet, "/api/marking/stock", "", true},
		{http.MethodGet, "/api/marking/cargos", "", true},
		{http.MethodGet, "/api/marking/ai", "", true},
		{http.MethodGet, "/api/marking/rules", "", true},
		{http.MethodPost, "/api/marking/options", `{}`, true},
		{http.MethodPost, "/api/marking/shipments", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`), false},
		{http.MethodGet, "/api/goods-estimates", "", true},
		{http.MethodGet, "/api/hints", "", true},
		{http.MethodGet, "/api/tnved-nomenclature", "", true},
		{http.MethodGet, "/api/code-decisions", "", true},
		{http.MethodGet, "/api/util-fee", "", true},
		{http.MethodGet, "/api/employees", "", true},
		{http.MethodGet, "/api/translator/documents", "", true},
	} {
		before, codes := *repo.files[id], len(repo.codes)
		response := serveMarking(cargo, true, httptest.NewRequest(route.method, route.path, strings.NewReader(route.body)))
		if response.Code != http.StatusForbidden || route.section && !strings.Contains(response.Body.String(), `"code":"forbidden"`) {
			t.Errorf("карго %s %s: %d %s", route.method, route.path, response.Code, response.Body.String())
		}
		if !reflectEqualFile(before, *repo.files[id]) || len(repo.codes) != codes || len(repo.shipments) != 0 {
			t.Errorf("карго %s %s: изменены данные", route.method, route.path)
		}
	}
	// Заказы логист только читает и только со своими строками: передач ему нет — список пуст, заказ — 404.
	for path, want := range map[string]int{"/api/marking/files": http.StatusOK, file: http.StatusNotFound, file + "/marks/5": http.StatusNotFound} {
		if response := markingGet(cargo, path); response.Code != want || want == http.StatusOK && response.Body.String() != "[]" {
			t.Errorf("карго GET %s: %d %s", path, response.Code, response.Body.String())
		}
	}
	if response := markingGet(cargo, "/api/auth/me"); response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"role":"cargo"`) {
		t.Errorf("карго GET /api/auth/me: %d %s", response.Code, response.Body.String())
	}
	for path, want := range map[string]bool{"/api/marking/shipments": true, "/api/marking/shipments/:id/accept": true, "/api/marking/shipmentsX": false,
		"/api/marking": false, "/api/marking/stock": false, "/api/marking/files/:id": true, "/api/marking/filesX": false, "/api/auth/me": true} {
		if got := sectionAllowed(repository.User{Role: repository.RoleCargo}, http.MethodGet, path); got != want {
			t.Errorf("sectionAllowed(cargo, %s) = %v, ожидалось %v", path, got, want)
		}
	}
	if !repository.ValidRole(repository.RoleCargo) || repository.RoleCargo != "cargo" {
		t.Error("роль cargo недопустима")
	}
}

// Чужое: карго не принимает, не отклоняет и не выгружает передачу другого карго — 404, передача не тронута; в списке
// каждому — только свои. Другой клиент не видит чужих передач и склада и не отправляет коды из чужого заказа — 404.
func TestMarkingShipmentsForeign(t *testing.T) {
	repo, id := shipmentOrder(t)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
	other := as(repo, shipCargo2, repository.RoleCargo)
	for _, tc := range []struct{ method, path, body string }{
		{http.MethodPost, shipmentPath(1, "accept"), ""},
		{http.MethodPost, shipmentPath(1, "reject"), `{"note":"не моё"}`},
		{http.MethodGet, shipmentPath(1, "codes"), ""},
		{http.MethodPost, shipmentPath(99, "accept"), ""},
	} {
		before := shipState(repo)
		if response := markingSend(other, tc.method, tc.path, tc.body); response.Code != http.StatusNotFound ||
			!strings.Contains(response.Body.String(), "Передача не найдена") || shipState(repo) != before {
			t.Errorf("чужой карго %s %s: %d %s", tc.method, tc.path, response.Code, response.Body.String())
		}
	}
	if response := markingSend(other, http.MethodPost, "/api/marking/shipments/x/accept", ""); response.Code != http.StatusBadRequest {
		t.Errorf("id не число: %d %s", response.Code, response.Body.String())
	}
	// Принятую тоже: коды выгружает только её карго.
	decodeShipment(t, markingSend(as(repo, shipCargo, repository.RoleCargo), http.MethodPost, shipmentPath(1, "accept"), ""), http.StatusOK)
	if response := markingGet(other, shipmentPath(1, "codes")); response.Code != http.StatusNotFound || strings.Contains(response.Body.String(), "Заказ;") {
		t.Errorf("чужой карго, коды принятой: %d %s", response.Code, response.Body.String())
	}
	if list := shipmentList(t, other); len(list) != 0 {
		t.Errorf("чужой карго видит передачи: %+v", list)
	}
	if list := shipmentList(t, as(repo, shipCargo, repository.RoleCargo)); len(list) != 1 || list[0].ID != 1 {
		t.Errorf("карго: %+v", list)
	}
	if list := shipmentList(t, as(repo, shipClient, repository.RoleClient)); len(list) != 1 || list[0].ID != 1 || list[0].ClientID != shipClient {
		t.Errorf("клиент: %+v", list)
	}

	stranger := as(repo, shipStranger, repository.RoleClient)
	if list := shipmentList(t, stranger); len(list) != 0 {
		t.Errorf("другой клиент видит передачи: %+v", list)
	}
	if rows := stockRows(t, repo, shipStranger); len(rows) != 0 {
		t.Errorf("другой клиент видит склад: %+v", rows)
	}
	before := shipState(repo)
	response := markingSend(stranger, http.MethodPost, "/api/marking/shipments", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`))
	if response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "Заказ не найден") || shipState(repo) != before {
		t.Errorf("другой клиент, чужой заказ: %d %s", response.Code, response.Body.String())
	}
}

// Отправка: ошибки входа и строка без «Коды нанесены» (строки нет, у неё нет кодов) — 400, нет заказа — 404, заказ не
// открыт или кодов меньше — 409, ничего не записано; удачная —
// 201 и передача по контракту, наименование, артикул и размеры — из заказа (присланные клиентом не используются);
// склад после неё — по строкам.
func TestCreateMarkingShipmentHTTP(t *testing.T) {
	repo, id := shipmentOrder(t)
	client := as(repo, shipClient, repository.RoleClient)
	many := make([]string, 5001)
	for i := range many {
		many[i] = fmt.Sprintf(`{"fileId":{file},"sourceRow":%d,"count":1}`, i+1)
	}
	row5 := `[{"fileId":{file},"sourceRow":5,"count":1}]`
	for _, tc := range []struct {
		name, body string
		code       int
		message    string
	}{
		{"не JSON", "не JSON", http.StatusBadRequest, "Не удалось прочитать передачу"},
		{"без карго", strings.Replace(shipBody(0, id, row5), `"cargoId":0,`, "", 1), http.StatusBadRequest, "Выберите логистику"},
		{"карго 0", shipBody(0, id, row5), http.StatusBadRequest, "Выберите логистику"},
		{"не карго", shipBody(2, id, row5), http.StatusBadRequest, "Выберите логистику"},
		{"клиент вместо карго", shipBody(shipStranger, id, row5), http.StatusBadRequest, "Выберите логистику"},
		{"карго заблокирован", shipBody(shipDisabled, id, row5), http.StatusBadRequest, "Выберите логистику"},
		{"карго нет", shipBody(999, id, row5), http.StatusBadRequest, "Выберите логистику"},
		{"пустые позиции", shipBody(shipCargo, id, `[]`), http.StatusBadRequest, "Выберите строки для передачи"},
		{"без позиций", fmt.Sprintf(`{"cargoId":%d}`, shipCargo), http.StatusBadRequest, "Выберите строки для передачи"},
		{"count 0", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":5,"count":0}]`), http.StatusBadRequest, "Строка 5: укажите, сколько кодов отправить"},
		{"count < 0", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":5,"count":-3}]`), http.StatusBadRequest, "Строка 5: укажите, сколько кодов отправить"},
		{"без count", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":5}]`), http.StatusBadRequest, "Строка 5: укажите, сколько кодов отправить"},
		{"повтор строки", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":5,"count":1},{"fileId":{file},"sourceRow":5,"count":2}]`), http.StatusBadRequest, "Строка 5 повторяется"},
		{"5001 позиция", shipBody(shipCargo, id, "["+strings.Join(many, ",")+"]"), http.StatusBadRequest, "Слишком много строк за раз: больше 5000"},
		{"200001 код", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":5,"count":200001}]`), http.StatusBadRequest, "Слишком много кодов за раз: больше 200000"},
		{"сумма больше 200000", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":5,"count":100000},{"fileId":{file},"sourceRow":6,"count":100001}]`), http.StatusBadRequest, "Слишком много кодов за раз: больше 200000"},
		{"огромный count", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":5,"count":9223372036854775807},{"fileId":{file},"sourceRow":6,"count":9223372036854775807}]`), http.StatusBadRequest, "Слишком много кодов за раз: больше 200000"},
		{"нет заказа", shipBody(shipCargo, id, `[{"fileId":999,"sourceRow":5,"count":1}]`), http.StatusNotFound, "Заказ не найден"},
		{"кодов меньше", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":5,"count":7}]`), http.StatusConflict, "На складе меньше кодов, чем вы отправляете"},
		{"строки нет", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":99,"count":1}]`), http.StatusBadRequest, "Строка «99» заказа «заказ.xlsx»: сначала нанесите коды"},
		{"строка без кодов", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":7,"count":1}]`), http.StatusBadRequest, "Строка «7» заказа «заказ.xlsx»: сначала нанесите коды"},
		{"одной из позиций не хватает", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":6,"count":4},{"fileId":{file},"sourceRow":5,"count":7}]`), http.StatusConflict, "На складе меньше кодов"},
	} {
		response := markingSend(client, http.MethodPost, "/api/marking/shipments", tc.body)
		if response.Code != tc.code || !strings.Contains(response.Body.String(), tc.message) {
			t.Errorf("%s: %d %.300s", tc.name, response.Code, response.Body.String())
		}
		if len(repo.shipments) != 0 || len(repo.shipped) != 0 {
			t.Fatalf("%s: записано", tc.name)
		}
	}
	// Заказ не открыт клиенту (вернули, отозвали) — 409.
	opened := repo.files[id].MarksOpenedAt
	repo.files[id].MarksOpenedAt = nil
	if response := markingSend(client, http.MethodPost, "/api/marking/shipments", shipBody(shipCargo, id, row5)); response.Code != http.StatusConflict ||
		!strings.Contains(response.Body.String(), "Маркировки заказа «заказ.xlsx» ещё не открыты") || len(repo.shipments) != 0 || len(repo.shipped) != 0 {
		t.Errorf("не открыт: %d %s", response.Code, response.Body.String())
	}
	repo.files[id].MarksOpenedAt = opened

	body := shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":6,"count":3,"fileName":"подделка","name":"x","article":"y","sizes":"z"},`+
		`{"fileId":{file},"sourceRow":5,"count":2}]`)
	response := markingSend(client, http.MethodPost, "/api/marking/shipments", body)
	created := decodeShipment(t, response, http.StatusCreated)
	want := []repository.MarkingShipmentItem{
		{FileID: id, FileName: "заказ.xlsx", SourceRow: 6, Name: "Ботинки", Article: "A6", Sizes: "37-1, 36-3", Count: 3, Status: "sent"},
		{FileID: id, FileName: "заказ.xlsx", SourceRow: 5, Name: "Сапоги", Article: "A5", Sizes: "36-2, 37-4", Count: 2, Status: "sent"},
	}
	if created.ID != 1 || created.Status != "sent" || created.Note != "" || created.ClientID != shipClient || created.ClientName != "Клиент" ||
		created.CargoID != shipCargo || created.CargoName != "Карго Восток" || created.CodeCount != 5 || created.CreatedAt.IsZero() ||
		created.DecidedAt != nil || !slices.Equal(created.ItemList, want) || !strings.Contains(response.Body.String(), `"decidedAt":null`) {
		t.Errorf("передача: %s", response.Body.String())
	}
	rows := stockRows(t, repo, shipClient)
	if len(rows) != 2 || rows[0].SourceRow != 5 || rows[0].Name != "Сапоги" || rows[0].Article != "A5" || rows[0].Sizes != "36-2, 37-4" ||
		rows[0].FileName != "заказ.xlsx" || rows[0].FileID != id || rows[1].SourceRow != 6 || rows[1].Name != "Ботинки" {
		t.Errorf("склад: %+v", rows)
	}
	if counts := stockCounts(t, repo); !maps.Equal(counts, map[int][3]int{5: {4, 2, 0}, 6: {1, 3, 0}}) {
		t.Errorf("счётчики склада: %v", counts)
	}
	// Те же коды второй раз не уходят: в строке 6 остался один.
	if response := markingSend(client, http.MethodPost, "/api/marking/shipments", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":6,"count":2}]`)); response.Code != http.StatusConflict ||
		len(repo.shipments) != 1 {
		t.Errorf("повторная передача: %d %s", response.Code, response.Body.String())
	}
	if second := ship(t, repo, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`); second != 2 {
		t.Errorf("вторая передача: %d", second)
	}
	if list := shipmentList(t, client); len(list) != 2 || list[0].ID != 2 || list[1].ID != 1 {
		t.Errorf("список клиента — новые сверху: %+v", list)
	}
	// Список карго — только действующие карго, без заблокированного и не карго.
	response = markingGet(client, "/api/marking/cargos")
	var cargos struct {
		Cargos []repository.MarkingCargo `json:"cargos"`
	}
	json.Unmarshal(response.Body.Bytes(), &cargos)
	got := map[int64]string{}
	for _, cargo := range cargos.Cargos {
		got[cargo.ID] = cargo.Name
	}
	if response.Code != http.StatusOK || !maps.Equal(got, map[int64]string{shipCargo: "Карго Восток", shipCargo2: "cargo2@test"}) {
		t.Errorf("карго: %d %s", response.Code, response.Body.String())
	}
}

// Принять и отклонить: удачно — 200 и передача; уже решённая — 409; отклонение без причины и с причиной длиннее 500
// знаков — 400, ничего не записано; отклонённая возвращает коды на склад.
func TestDecideMarkingShipmentHTTP(t *testing.T) {
	repo, id := shipmentOrder(t)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`)
	cargo := as(repo, shipCargo, repository.RoleCargo)
	for body, want := range map[string]string{
		`{}`:             "Укажите причину отклонения",
		`{"note":"   "}`: "Укажите причину отклонения",
		`{"note":"` + strings.Repeat("я", 501) + `"}`: "Причина длиннее 500 знаков",
		`не JSON`: "Не удалось прочитать причину",
	} {
		before := shipState(repo)
		if response := markingSend(cargo, http.MethodPost, shipmentPath(1, "reject"), body); response.Code != http.StatusBadRequest ||
			!strings.Contains(response.Body.String(), want) || shipState(repo) != before {
			t.Errorf("%.30s: %d %s", body, response.Code, response.Body.String())
		}
	}

	accepted := decodeShipment(t, markingSend(cargo, http.MethodPost, shipmentPath(1, "accept"), ""), http.StatusOK)
	if accepted.ID != 1 || accepted.Status != "accepted" || accepted.DecidedAt == nil || accepted.Note != "" || accepted.CargoName != "Карго Восток" {
		t.Errorf("принята: %+v", accepted)
	}
	for _, tc := range []struct{ action, body string }{{"accept", ""}, {"reject", `{"note":"брак"}`}} {
		before := shipState(repo)
		if response := markingSend(cargo, http.MethodPost, shipmentPath(1, tc.action), tc.body); response.Code != http.StatusConflict ||
			!strings.Contains(response.Body.String(), "Передачу уже приняли или отклонили") || shipState(repo) != before {
			t.Errorf("принятая, %s: %d %s", tc.action, response.Code, response.Body.String())
		}
	}

	rejected := decodeShipment(t, markingSend(cargo, http.MethodPost, shipmentPath(2, "reject"), `{"note":"  нет коробки  "}`), http.StatusOK)
	if rejected.Status != "rejected" || rejected.Note != "нет коробки" || rejected.DecidedAt == nil {
		t.Errorf("отклонена: %+v", rejected)
	}
	if counts := stockCounts(t, repo); !maps.Equal(counts, map[int][3]int{5: {4, 0, 2}, 6: {4, 0, 0}}) {
		t.Errorf("склад после решений: %v", counts)
	}
	for _, tc := range []struct{ action, body string }{{"accept", ""}, {"reject", `{"note":"ещё раз"}`}} {
		if response := markingSend(cargo, http.MethodPost, shipmentPath(2, tc.action), tc.body); response.Code != http.StatusConflict {
			t.Errorf("отклонённая, %s: %d %s", tc.action, response.Code, response.Body.String())
		}
	}
	// Причина ровно 500 знаков — можно (знаки, а не байты).
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":6,"count":4}]`)
	long := strings.Repeat("я", 500)
	if third := decodeShipment(t, markingSend(cargo, http.MethodPost, shipmentPath(3, "reject"), `{"note":"`+long+`"}`), http.StatusOK); third.Note != long {
		t.Errorf("500 знаков: %d знаков", len([]rune(third.Note)))
	}
}

// Приёмка по строкам: клиенту — 403, чужому карго — 404, строки нет в передаче и неверное тело — 400, отклонение без
// причины — 400, ничего не записано. Принятая строка — 200, передача ещё sent, у строки accepted и decidedAt, её коды у
// карго и в CSV (ждущей строки — нет; пока принятых нет — 409); повтор решения строки — 409. Отклонение последней
// ждущей — передача accepted, у строки причина, коды — на склад; дальше — 409 «Передачу уже приняли».
func TestDecideMarkingShipmentRowsHTTP(t *testing.T) {
	repo, id := shipmentOrder(t)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2},{"fileId":{file},"sourceRow":6,"count":1}]`)
	cargo := as(repo, shipCargo, repository.RoleCargo)
	rows := func(source int) string { return fmt.Sprintf(`{"rows":[{"fileId":%d,"sourceRow":%d}]}`, id, source) }
	for _, tc := range []struct {
		name   string
		server *Server
		action string
		body   string
		code   int
		want   string
	}{
		{"клиент", as(repo, shipClient, repository.RoleClient), "accept", rows(5), http.StatusForbidden, ""},
		{"чужой карго", as(repo, shipCargo2, repository.RoleCargo), "accept", rows(5), http.StatusNotFound, "Передача не найдена"},
		{"чужой карго, отклонить", as(repo, shipCargo2, repository.RoleCargo), "reject", `{"note":"нет","rows":[{"fileId":1,"sourceRow":5}]}`, http.StatusNotFound, "Передача не найдена"},
		{"строки нет", cargo, "accept", rows(99), http.StatusBadRequest, "Такой строки нет в передаче"},
		{"строка другого заказа", cargo, "accept", `{"rows":[{"fileId":999,"sourceRow":5}]}`, http.StatusBadRequest, "Такой строки нет в передаче"},
		{"не JSON", cargo, "accept", "не JSON", http.StatusBadRequest, "Не удалось прочитать строки"},
		{"без причины", cargo, "reject", rows(6), http.StatusBadRequest, "Укажите причину отклонения"},
	} {
		before := shipState(repo)
		response := markingSend(tc.server, http.MethodPost, shipmentPath(1, tc.action), tc.body)
		if response.Code != tc.code || !strings.Contains(response.Body.String(), tc.want) || shipState(repo) != before {
			t.Errorf("%s: %d %s", tc.name, response.Code, response.Body.String())
		}
	}
	if response := markingGet(cargo, shipmentPath(1, "codes")); response.Code != http.StatusConflict {
		t.Errorf("CSV без принятых строк: %d %s", response.Code, response.Body.String())
	}

	partial := decodeShipment(t, markingSend(cargo, http.MethodPost, shipmentPath(1, "accept"), rows(5)), http.StatusOK)
	if partial.Status != "sent" || partial.DecidedAt != nil || len(partial.ItemList) != 2 ||
		partial.ItemList[0].SourceRow != 5 || partial.ItemList[0].Status != "accepted" || partial.ItemList[0].DecidedAt == nil ||
		partial.ItemList[1].SourceRow != 6 || partial.ItemList[1].Status != "sent" || partial.ItemList[1].DecidedAt != nil {
		t.Errorf("принята строка 5: %+v", partial)
	}
	if counts := stockCounts(t, repo); !maps.Equal(counts, map[int][3]int{5: {4, 0, 2}, 6: {3, 1, 0}}) {
		t.Errorf("склад после строки 5: %v", counts)
	}
	five := rowCodes(t, as(repo, 5, repository.RoleAdmin), id, 5)
	response := markingGet(cargo, shipmentPath(1, "codes"))
	reader := csv.NewReader(bytes.NewReader(bytes.TrimPrefix(response.Body.Bytes(), []byte("\xEF\xBB\xBF"))))
	reader.Comma = ';'
	records, err := reader.ReadAll()
	want := [][]string{{"Заказ", "Артикул", "Наименование", "Код"}, {"заказ.xlsx", "A5", "Сапоги", five[0]}, {"заказ.xlsx", "A5", "Сапоги", five[1]}}
	if response.Code != http.StatusOK || err != nil || !slices.EqualFunc(records, want, slices.Equal) {
		t.Errorf("CSV частично принятой: %d %v\n%q\nждали\n%q", response.Code, err, records, want)
	}

	for _, tc := range []struct{ action, body string }{{"accept", rows(5)}, {"reject", `{"note":"брак","rows":[{"fileId":` + strconv.FormatInt(id, 10) + `,"sourceRow":5}]}`}} {
		before := shipState(repo)
		if response := markingSend(cargo, http.MethodPost, shipmentPath(1, tc.action), tc.body); response.Code != http.StatusConflict ||
			!strings.Contains(response.Body.String(), "Строка уже принята или отклонена") || shipState(repo) != before {
			t.Errorf("повтор строки 5, %s: %d %s", tc.action, response.Code, response.Body.String())
		}
	}

	done := decodeShipment(t, markingSend(cargo, http.MethodPost, shipmentPath(1, "reject"),
		`{"note":"нет коробки","rows":[{"fileId":`+strconv.FormatInt(id, 10)+`,"sourceRow":6}]}`), http.StatusOK)
	if done.Status != "accepted" || done.DecidedAt == nil || done.Note != "" || done.ItemList[0].Status != "accepted" ||
		done.ItemList[1].Status != "rejected" || done.ItemList[1].Note != "нет коробки" || done.ItemList[1].DecidedAt == nil {
		t.Errorf("решены все: %+v", done)
	}
	if counts := stockCounts(t, repo); !maps.Equal(counts, map[int][3]int{5: {4, 0, 2}, 6: {4, 0, 0}}) {
		t.Errorf("склад после отклонения строки 6: %v", counts)
	}
	if response := markingSend(cargo, http.MethodPost, shipmentPath(1, "accept"), ""); response.Code != http.StatusConflict ||
		!strings.Contains(response.Body.String(), "Передачу уже приняли или отклонили") {
		t.Errorf("решённая: %d %s", response.Code, response.Body.String())
	}
}

// Выгрузка кодов: только у принятой (ждущая и отклонённая — 409); CSV для Excel — BOM, «;», заголовок, по строке на код
// по заказу, строке и порядку выдачи; текст клиента с «=» — с апострофом, код — как есть.
func TestMarkingShipmentCodesCSVHTTP(t *testing.T) {
	repo, id := shipmentOrder(t)
	repo.files[id].Name = "=заказ.xlsx"
	setCells(t, repo, id, "article", map[int]string{6: "=1+1"})
	for i := range repo.codes {
		if repo.codes[i].SourceRow == 5 {
			repo.codes[i].Code = "=CODE-" + repo.codes[i].Code[6:]
			break
		}
	}
	admin := as(repo, 5, repository.RoleAdmin)
	five, six := rowCodes(t, admin, id, 5), rowCodes(t, admin, id, 6)
	if !strings.HasPrefix(five[0], "=CODE-") {
		t.Fatalf("первый код строки 5: %q", five[0])
	}
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":6,"count":2},{"fileId":{file},"sourceRow":5,"count":2}]`)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`)
	cargo := as(repo, shipCargo, repository.RoleCargo)
	decodeShipment(t, markingSend(cargo, http.MethodPost, shipmentPath(2, "reject"), `{"note":"брак"}`), http.StatusOK)
	for _, shipment := range []int64{1, 2} {
		if response := markingGet(cargo, shipmentPath(shipment, "codes")); response.Code != http.StatusConflict ||
			!strings.Contains(response.Body.String(), "Коды можно выгрузить только у принятых строк") {
			t.Errorf("передача %d не принята: %d %s", shipment, response.Code, response.Body.String())
		}
	}
	decodeShipment(t, markingSend(cargo, http.MethodPost, shipmentPath(1, "accept"), ""), http.StatusOK)
	response := markingGet(cargo, shipmentPath(1, "codes"))
	if response.Code != http.StatusOK || response.Header().Get("Content-Type") != "text/csv; charset=utf-8" ||
		response.Header().Get("Content-Disposition") != `attachment; filename="marking-codes-1.csv"` {
		t.Fatalf("выгрузка: %d %v %s", response.Code, response.Header(), response.Body.String())
	}
	body := response.Body.Bytes()
	if !bytes.HasPrefix(body, []byte("\xEF\xBB\xBFЗаказ;Артикул;Наименование;Код\n")) {
		t.Fatalf("начало файла: %q", body[:min(len(body), 80)])
	}
	reader := csv.NewReader(bytes.NewReader(body[3:]))
	reader.Comma = ';'
	records, err := reader.ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	want := [][]string{
		{"Заказ", "Артикул", "Наименование", "Код"},
		{"'=заказ.xlsx", "A5", "Сапоги", five[0]},
		{"'=заказ.xlsx", "A5", "Сапоги", five[1]},
		{"'=заказ.xlsx", "'=1+1", "Ботинки", six[0]},
		{"'=заказ.xlsx", "'=1+1", "Ботинки", six[1]},
	}
	// Код — как выдан (в том числе начало с «=»); «;» и кавычки внутри кода csv берёт в кавычки, разбор возвращает его целиком.
	if !slices.EqualFunc(records, want, slices.Equal) {
		t.Errorf("CSV:\n%q\nждали\n%q", records, want)
	}
}

// Изменение заказа, которое удалило бы коды в передаче карго, — 409 (не 500), ничего не записано: смена статуса строки,
// удаление строки сохранением таблицы (проверка до записи), удаление заказа. Строки без переданных кодов меняются; после
// отклонения передачи — и эти.
func TestMarkingShippedRowsConflict(t *testing.T) {
	repo, id := shipmentOrder(t)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`)
	admin := as(repo, 5, repository.RoleAdmin)
	conflict := func(name, method, path, body string) {
		t.Helper()
		before, codes := *repo.files[id], slices.Clone(repo.codes)
		response := markingSend(admin, method, path, body)
		if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), marking.ShippedRowsMessage) {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
		if file, ok := repo.files[id]; !ok || !reflectEqualFile(before, *file) || !slices.Equal(codes, repo.codes) {
			t.Errorf("%s: записано", name)
		}
	}
	for _, body := range []string{`{"rows":[5],"stage":""}`, `{"rows":[5],"stage":"processing"}`, `{"rows":[5,6],"stage":"rejected","note":"брак"}`} {
		conflict("статус "+body, http.MethodPut, markingPath(id)+"/stages", body)
	}
	var rows []marking.Row
	if err := json.Unmarshal(repo.files[id].TableRows, &rows); err != nil {
		t.Fatal(err)
	}
	without := func(n int) string {
		kept := slices.DeleteFunc(slices.Clone(rows), func(row marking.Row) bool { return row.SourceRow == n })
		encoded, _ := json.Marshal(kept)
		return `{"sheet":"Sheet1","rows":` + string(encoded) + `}`
	}
	conflict("удаление строки 5", http.MethodPut, markingPath(id), without(5))
	conflict("удаление заказа", http.MethodDelete, markingPath(id), "")

	// Строка 6 без переданных кодов: статус меняется, коды удаляются; повторная выдача строке 5 её коды не трогает.
	decodeFile(t, stagesPut(admin, id, `{"rows":[6],"stage":""}`), http.StatusOK)
	decodeFile(t, stagesPut(admin, id, `{"rows":[5],"stage":"received"}`), http.StatusOK)
	if len(rowCodes(t, admin, id, 6)) != 0 || len(rowCodes(t, admin, id, 5)) != 6 {
		t.Errorf("коды: строка 5 — %d, 6 — %d", len(rowCodes(t, admin, id, 5)), len(rowCodes(t, admin, id, 6)))
	}

	decodeShipment(t, markingSend(as(repo, shipCargo, repository.RoleCargo), http.MethodPost, shipmentPath(1, "reject"), `{"note":"брак"}`), http.StatusOK)
	if response := markingSend(admin, http.MethodPut, markingPath(id), without(5)); response.Code != http.StatusOK {
		t.Fatalf("удаление строки после отклонения: %d %s", response.Code, response.Body.String())
	}
	if _, ok := storedRows(t, repo, id)[5]; ok || len(rowCodes(t, admin, id, 5)) != 0 {
		t.Errorf("строка 5 после отклонения не удалена")
	}
	if response := markingSend(admin, http.MethodDelete, markingPath(id), ""); !markingDone(response) || repo.files[id] != nil {
		t.Errorf("удаление заказа после отклонения: %d %s", response.Code, response.Body.String())
	}
}

// Смена листа заказа с кодами в передаче карго — 409, лист и коды прежние; после отклонения передачи — проходит.
func TestMarkingShippedSheetConflict(t *testing.T) {
	noTempLeft(t)
	repo, _ := shipmentOrder(t)
	client, admin := as(repo, shipClient, repository.RoleClient), as(repo, 5, repository.RoleAdmin)
	id := decodeFile(t, serveMarking(client, true, multipartRequest(t, "заказ.xlsx", twoSheetBook(t), "Sheet1")), http.StatusCreated).ID
	repo.files[id].SentCount = repo.files[id].RowCount
	decodeFile(t, stagesPut(admin, id, `{"all":true,"stage":"received"}`), http.StatusOK)
	decodeMarks(t, openMarks(admin, id))
	codes := len(repo.codes)
	var row int
	for _, code := range repo.codes {
		if code.FileID == id {
			row = code.SourceRow
			break
		}
	}
	applyRows(t, repo, id, row)
	ship(t, repo, id, fmt.Sprintf(`[{"fileId":{file},"sourceRow":%d,"count":1}]`, row))
	before := *repo.files[id]
	response := markingSend(admin, http.MethodPost, markingPath(id)+"/sheet", `{"sheet":"Второй"}`)
	if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), marking.ShippedRowsMessage) {
		t.Errorf("смена листа: %d %s", response.Code, response.Body.String())
	}
	if !reflectEqualFile(before, *repo.files[id]) || len(repo.codes) != codes {
		t.Errorf("смена листа записана: лист %q, кодов %d", repo.files[id].Sheet, len(repo.codes))
	}
	decodeShipment(t, markingSend(as(repo, shipCargo, repository.RoleCargo), http.MethodPost, shipmentPath(1, "reject"), `{"note":"брак"}`), http.StatusOK)
	decodeFile(t, markingSend(admin, http.MethodPost, markingPath(id)+"/sheet", `{"sheet":"Второй"}`), http.StatusOK)
	if repo.files[id].Sheet != "Второй" || len(rowCodes(t, admin, id, row)) != 0 {
		t.Errorf("после отклонения: лист %q", repo.files[id].Sheet)
	}
}

// keyBody — тело отправки карго cargo с ключом запроса key (JSON-строка как есть).
func keyBody(cargo, file int64, key, items string) string {
	body := shipBody(cargo, file, items)
	return body[:len(body)-1] + `,"requestKey":` + key + `}`
}

// Ключ запроса: не по формату — 400 (поле requestKey), ничего не записано; повтор с тем же ключом и содержимым (порядок
// позиций не важен) — 200 и та же передача, вторая не создаётся, даже если кодов уже нет, заказ закрыт или карго
// отключён; тот же ключ с другим карго, составом или количеством — 409 без short; ключ другого клиента не находится;
// одновременный запрос с тем же ключом успел первым — ответ его передачей (или 409, если содержимое другое).
func TestMarkingShipmentRequestKeyHTTP(t *testing.T) {
	repo, id := shipmentOrder(t)
	client := as(repo, shipClient, repository.RoleClient)
	items := `[{"fileId":{file},"sourceRow":5,"count":2},{"fileId":{file},"sourceRow":6,"count":1}]`
	for name, key := range map[string]string{
		"пустой": `""`, "65 знаков": `"` + strings.Repeat("a", 65) + `"`, "пробел": `"a b"`, "кириллица": `"ключ"`, "слеш": `"a/b"`, "точка": `"a.b"`,
	} {
		response := markingSend(client, http.MethodPost, "/api/marking/shipments", keyBody(shipCargo, id, key, items))
		if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"field":"requestKey"`) || len(repo.shipments) != 0 {
			t.Errorf("ключ %s: %d %s", name, response.Code, response.Body.String())
		}
	}
	// Без ключа и с null — как раньше: каждая отправка — новая передача.
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`)
	decodeShipment(t, markingSend(client, http.MethodPost, "/api/marking/shipments", keyBody(shipCargo, id, "null", `[{"fileId":{file},"sourceRow":5,"count":1}]`)), http.StatusCreated)

	key := `"` + strings.Repeat("Az09_-", 10) + `abcd"` // 64 знака
	first := decodeShipment(t, markingSend(client, http.MethodPost, "/api/marking/shipments", keyBody(shipCargo, id, key, items)), http.StatusCreated)
	state := shipState(repo)
	repeat := func(name, body string) {
		t.Helper()
		again := decodeShipment(t, markingSend(client, http.MethodPost, "/api/marking/shipments", body), http.StatusOK)
		if again.ID != first.ID || again.CodeCount != 3 || shipState(repo) != state {
			t.Errorf("%s: %+v, ждали передачу %d", name, again, first.ID)
		}
	}
	repeat("повтор", keyBody(shipCargo, id, key, items))
	repeat("другой порядок", keyBody(shipCargo, id, key, `[{"fileId":{file},"sourceRow":6,"count":1},{"fileId":{file},"sourceRow":5,"count":2}]`))

	for name, body := range map[string]string{
		"другой карго":      keyBody(shipCargo2, id, key, items),
		"другое количество": keyBody(shipCargo, id, key, `[{"fileId":{file},"sourceRow":5,"count":3},{"fileId":{file},"sourceRow":6,"count":1}]`),
		"лишняя строка":     keyBody(shipCargo, id, key, items[:len(items)-1]+`,{"fileId":{file},"sourceRow":7,"count":1}]`),
		"меньше строк":      keyBody(shipCargo, id, key, `[{"fileId":{file},"sourceRow":5,"count":2}]`),
		"строка дважды":     keyBody(shipCargo, id, key, `[{"fileId":{file},"sourceRow":5,"count":2},{"fileId":{file},"sourceRow":5,"count":2}]`),
	} {
		response := markingSend(client, http.MethodPost, "/api/marking/shipments", body)
		if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Этот запрос уже использован для другой передачи: обновите страницу") ||
			strings.Contains(response.Body.String(), "short") || shipState(repo) != state {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}

	// Кодов на складе уже нет, заказ закрыт, карго отключён — повтор всё равно отдаёт созданную передачу.
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2},{"fileId":{file},"sourceRow":6,"count":3}]`)
	state = shipState(repo)
	repeat("кодов нет", keyBody(shipCargo, id, key, items))
	opened := repo.files[id].MarksOpenedAt
	repo.files[id].MarksOpenedAt = nil
	cargo := repo.users[shipCargo]
	now := time.Now()
	cargo.DisabledAt = &now
	repo.users[shipCargo] = cargo
	repeat("заказ закрыт, карго отключён", keyBody(shipCargo, id, key, items))
	repo.files[id].MarksOpenedAt = opened
	cargo.DisabledAt = nil
	repo.users[shipCargo] = cargo

	// Тот же ключ у другого клиента — не находится: его запрос проверяется как обычный (чужой заказ — 404).
	response := markingSend(as(repo, shipStranger, repository.RoleClient), http.MethodPost, "/api/marking/shipments", keyBody(shipCargo, id, key, items))
	if response.Code != http.StatusNotFound || shipState(repo) != state {
		t.Errorf("ключ другого клиента: %d %s", response.Code, response.Body.String())
	}

	// Одновременный запрос с тем же ключом успел первым: ответ — его передача, вторая не создаётся.
	repo, id = shipmentOrder(t)
	client = as(repo, shipClient, repository.RoleClient)
	repo.beforeShipment = func() {
		if _, err := repo.CreateMarkingShipment(t.Context(), shipClient, shipCargo, "race", []repository.MarkingShipmentItem{{FileID: id, SourceRow: 5, Count: 2}}); err != nil {
			t.Fatal(err)
		}
	}
	won := decodeShipment(t, markingSend(client, http.MethodPost, "/api/marking/shipments", keyBody(shipCargo, id, `"race"`, `[{"fileId":{file},"sourceRow":5,"count":2}]`)), http.StatusOK)
	if won.ID != 1 || len(repo.shipments) != 1 || len(repo.shipped) != 2 {
		t.Errorf("одновременный повтор: %+v, передач %d", won, len(repo.shipments))
	}
	// Успевший первым — с другим содержимым: 409, своя передача не создаётся.
	repo.beforeShipment = func() {
		if _, err := repo.CreateMarkingShipment(t.Context(), shipClient, shipCargo, "race2", []repository.MarkingShipmentItem{{FileID: id, SourceRow: 6, Count: 1}}); err != nil {
			t.Fatal(err)
		}
	}
	response = markingSend(client, http.MethodPost, "/api/marking/shipments", keyBody(shipCargo, id, `"race2"`, `[{"fileId":{file},"sourceRow":5,"count":1}]`))
	if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Этот запрос уже использован") || len(repo.shipments) != 2 || len(repo.shipped) != 3 {
		t.Errorf("одновременный запрос с другим содержимым: %d %s", response.Code, response.Body.String())
	}
}

// Передача по ключу запроса: своя — 200 и тот же JSON, что ответ на отправку; неизвестный и чужой ключ — 404, ключ не
// по формату — 400 (поле requestKey); карго, администратору, импортеру — 403, без входа — 401. Маршруты передачи по id
// рядом с by-key работают как раньше.
func TestMarkingShipmentByKeyHTTP(t *testing.T) {
	repo, id := shipmentOrder(t)
	client := as(repo, shipClient, repository.RoleClient)
	posted := markingSend(client, http.MethodPost, "/api/marking/shipments", keyBody(shipCargo, id, `"key-1"`, `[{"fileId":{file},"sourceRow":5,"count":2}]`))
	created := decodeShipment(t, posted, http.StatusCreated)
	path := "/api/marking/shipments/by-key/"
	got := markingGet(client, path+"key-1")
	if decodeShipment(t, got, http.StatusOK).ID != created.ID || got.Body.String() != posted.Body.String() {
		t.Errorf("своя: %s, ждали %s", got.Body.String(), posted.Body.String())
	}
	state := shipState(repo)
	for _, tc := range []struct {
		name   string
		server *Server
		key    string
		code   int
		want   string
	}{
		{"неизвестный", client, "key-2", http.StatusNotFound, "Передача не найдена"},
		{"чужой", as(repo, shipStranger, repository.RoleClient), "key-1", http.StatusNotFound, "Передача не найдена"},
		{"пробел", client, "a%20b", http.StatusBadRequest, `"field":"requestKey"`},
		{"кириллица", client, "%D0%BA%D0%BB%D1%8E%D1%87", http.StatusBadRequest, `"field":"requestKey"`},
		{"65 знаков", client, strings.Repeat("a", 65), http.StatusBadRequest, "Неверный ключ запроса: обновите страницу"},
		{"карго", as(repo, shipCargo, repository.RoleCargo), "key-1", http.StatusForbidden, "только клиенту"},
		{"администратор", as(repo, 5, repository.RoleAdmin), "key-1", http.StatusForbidden, "только клиенту"},
		{"импортер", as(repo, 2, repository.RoleImporter), "key-1", http.StatusForbidden, "только клиенту"},
	} {
		if response := markingGet(tc.server, path+tc.key); response.Code != tc.code || !strings.Contains(response.Body.String(), tc.want) {
			t.Errorf("%s: %d %s", tc.name, response.Code, response.Body.String())
		}
	}
	if response := serveMarking(client, false, httptest.NewRequest(http.MethodGet, path+"key-1", nil)); response.Code != http.StatusUnauthorized {
		t.Errorf("без входа: %d %s", response.Code, response.Body.String())
	}
	if shipState(repo) != state {
		t.Error("запрос по ключу изменил передачи")
	}
	accepted := decodeShipment(t, markingSend(as(repo, shipCargo, repository.RoleCargo), http.MethodPost, shipmentPath(created.ID, "accept"), ""), http.StatusOK)
	if accepted.Status != repository.MarkingShipmentAccepted {
		t.Errorf("принять рядом с by-key: %+v", accepted)
	}
	if response := markingGet(as(repo, shipCargo, repository.RoleCargo), shipmentPath(created.ID, "codes")); response.Code != http.StatusOK {
		t.Errorf("коды рядом с by-key: %d %s", response.Code, response.Body.String())
	}
}

// Карго отключили между проверкой и записью передачи — 400 «Выберите карго» (поле cargoId), ничего не записано.
func TestMarkingShipmentCargoGoneHTTP(t *testing.T) {
	repo, id := shipmentOrder(t)
	repo.beforeShipment = func() {
		cargo := repo.users[shipCargo]
		now := time.Now()
		cargo.DisabledAt = &now
		repo.users[shipCargo] = cargo
	}
	response := markingSend(as(repo, shipClient, repository.RoleClient), http.MethodPost, "/api/marking/shipments", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`))
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"field":"cargoId"`) || !strings.Contains(response.Body.String(), "Выберите логистику") ||
		len(repo.shipments) != 0 || len(repo.shipped) != 0 {
		t.Errorf("карго отключён во время отправки: %d %s", response.Code, response.Body.String())
	}
}

// Нехватка кодов — 409 с short: по каждой позиции, которой не хватило (по заказу и строке), сколько кодов есть (0 —
// все коды строки уже отправлены; строки без кодов не доходят сюда — у них нет «Коды нанесены», 400); позиции, которым
// хватило, — не в списке; ничего не записано. Заказ не открыт — 409 без short.
func TestMarkingShipmentShortHTTP(t *testing.T) {
	repo, id := shipmentOrder(t)
	client := as(repo, shipClient, repository.RoleClient)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`)
	short := func(name, items string, want []repository.MarkingStockShort) {
		t.Helper()
		state := shipState(repo)
		response := markingSend(client, http.MethodPost, "/api/marking/shipments", shipBody(shipCargo, id, items))
		var body struct {
			Error struct {
				Message string                         `json:"message"`
				Short   []repository.MarkingStockShort `json:"short"`
			} `json:"error"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if response.Code != http.StatusConflict || body.Error.Message != "На складе меньше кодов, чем вы отправляете" || !slices.Equal(body.Error.Short, want) ||
			!strings.Contains(response.Body.String(), `"short":[{"fileId":`) || shipState(repo) != state {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
	short("нехватка", `[{"fileId":{file},"sourceRow":6,"count":4},{"fileId":{file},"sourceRow":5,"count":9}]`,
		[]repository.MarkingStockShort{{FileID: id, SourceRow: 5, Stock: 5}})
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":6,"count":4}]`)
	short("все отправлены", `[{"fileId":{file},"sourceRow":6,"count":2},{"fileId":{file},"sourceRow":5,"count":9}]`,
		[]repository.MarkingStockShort{{FileID: id, SourceRow: 5, Stock: 5}, {FileID: id, SourceRow: 6, Stock: 0}})
	repo.files[id].MarksOpenedAt = nil
	response := markingSend(client, http.MethodPost, "/api/marking/shipments", shipBody(shipCargo, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`))
	if response.Code != http.StatusConflict || strings.Contains(response.Body.String(), "short") {
		t.Errorf("не открыт: %d %s", response.Code, response.Body.String())
	}
}

// Признаки «отклонено системой» и «карго удалён» — в ответах клиенту и карго. У передачи удалённого карго (cargo_id —
// администратор-наследник 5) клиенту — сохранённое имя карго и cargoId 0: ни имени, ни id наследника.
func TestMarkingShipmentSystemFlagsHTTP(t *testing.T) {
	repo, id := shipmentOrder(t)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`)
	client := as(repo, shipClient, repository.RoleClient)
	list := shipmentList(t, client)
	if len(list) != 2 || list[0].RejectedBySystem || list[0].CargoDeleted || list[0].CargoName != "Карго Восток" {
		t.Errorf("обычные передачи: %+v", list)
	}
	const heir = int64(5)
	heirName := repo.userName(new(heir))
	deleted := func(i int) {
		name := "Урумчи Логистик"
		repo.shipments[i].CargoID, repo.shipments[i].CargoDeletedName = heir, &name
	}
	repo.shipments[0].Status, repo.shipments[0].RejectedBySystem = repository.MarkingShipmentRejected, true
	deleted(0)
	repo.shipments[1].RejectedBySystem = true
	response := markingGet(client, "/api/marking/shipments")
	list = shipmentList(t, client)
	if len(list) != 2 || !list[1].RejectedBySystem || !list[1].CargoDeleted || list[1].CargoName != "Урумчи Логистик" || list[1].CargoID != 0 ||
		!list[0].RejectedBySystem || list[0].CargoDeleted || list[0].CargoName != "Карго Восток" || list[0].CargoID != shipCargo ||
		strings.Contains(response.Body.String(), heirName) || strings.Contains(response.Body.String(), `"cargoId":5`) {
		t.Errorf("признаки: %s", response.Body.String())
	}
	// Ответы карго — как в базе.
	if cargo := shipmentList(t, as(repo, shipCargo, repository.RoleCargo)); len(cargo) != 1 || !cargo[0].RejectedBySystem || cargo[0].CargoID != shipCargo {
		t.Errorf("карго: %+v", cargo)
	}

	// Ответ на отправку: и созданная, и повтор по ключу — тоже без id наследника.
	body := keyBody(shipCargo, id, `"k1"`, `[{"fileId":{file},"sourceRow":5,"count":1}]`)
	created := decodeShipment(t, markingSend(client, http.MethodPost, "/api/marking/shipments", body), http.StatusCreated)
	if created.CargoID != shipCargo || created.CargoDeleted {
		t.Errorf("созданная: %+v", created)
	}
	deleted(int(created.ID - 1))
	response = markingSend(client, http.MethodPost, "/api/marking/shipments", body)
	again := decodeShipment(t, response, http.StatusOK)
	if again.ID != created.ID || again.CargoID != 0 || again.CargoName != "Урумчи Логистик" || !again.CargoDeleted ||
		strings.Contains(response.Body.String(), heirName) || repo.shipments[created.ID-1].CargoID != heir {
		t.Errorf("повтор, карго удалён: %s", response.Body.String())
	}
}

// «Ход работы» в ответах заказа: файл — codePath по строкам (в передачах карго, у импортёра, в обороте, передано
// клиенту), список — строк целиком и частью на этапах карго, импортёра, ввода в оборот и передачи клиенту. Строка 5
// (6 кодов) проходит путь целиком, строка 6 (4 кода) — одним кодом. Ждущие приёмки и отклонённые передачи импортёру
// в «у импортёра» не считаются; отклонённая передача карго уменьшает счёт; клиенту с закрытыми маркировками — пусто
// и 0, сотрудникам — как было.
func TestMarkingShippedCountsHTTP(t *testing.T) {
	type path = repository.MarkingRowCodePath
	type progress = [8]int // shipped, shippedPart, importer, importerPart, circulated, circulatedPart, handed, handedPart
	repo, id := shipmentOrder(t)
	client, admin := as(repo, shipClient, repository.RoleClient), as(repo, 5, repository.RoleAdmin)
	cargo, importer := as(repo, shipCargo, repository.RoleCargo), as(repo, shipImporter, repository.RoleImporter)
	codePath := func(server *Server) map[int]path {
		t.Helper()
		response := markingGet(server, markingPath(id))
		decodeFile(t, response, http.StatusOK)
		var body struct {
			CodePath map[int]path `json:"codePath"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || body.CodePath == nil {
			t.Fatalf("codePath: %v %s", err, response.Body.String())
		}
		return body.CodePath
	}
	listed := func(server *Server) progress {
		t.Helper()
		for _, item := range markingList(t, server) {
			if item.ID == id {
				return progress{item.Shipped, item.ShippedPart, item.Importer, item.ImporterPart, item.Circulated, item.CirculatedPart,
					item.Handed, item.HandedPart}
			}
		}
		t.Fatalf("заказа %d нет в списке", id)
		return progress{}
	}
	check := func(name string, server *Server, file map[int]path, list progress) {
		t.Helper()
		if got := codePath(server); !maps.Equal(got, file) {
			t.Errorf("%s: файл codePath %v, ждали %v", name, got, file)
		}
		if got := listed(server); got != list {
			t.Errorf("%s: список %v, ждали %v", name, got, list)
		}
	}
	send := func(server *Server, path, body string, code int) {
		t.Helper()
		if response := markingSend(server, http.MethodPost, path, body); response.Code != code {
			t.Fatalf("%s: %d %s", path, response.Code, response.Body.String())
		}
	}
	items := func(rows string) string { return strings.ReplaceAll(rows, "{file}", strconv.FormatInt(id, 10)) }

	shipment := ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":6},{"fileId":{file},"sourceRow":6,"count":1}]`)
	check("отправлено карго", admin, map[int]path{5: {Shipped: 6}, 6: {Shipped: 1}}, progress{1, 1})
	extra := ship(t, repo, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`)
	check("вторая передача карго", admin, map[int]path{5: {Shipped: 6}, 6: {Shipped: 2}}, progress{1, 1})
	send(cargo, shipmentPath(extra, "reject"), `{"note":"брак"}`, http.StatusOK)
	send(cargo, shipmentPath(shipment, "accept"), "", http.StatusOK)
	check("вторая отклонена", admin, map[int]path{5: {Shipped: 6}, 6: {Shipped: 1}}, progress{1, 1})

	whole := shipToImporter(t, repo, id, shipImporter, `[{"fileId":{file},"sourceRow":5,"count":6}]`)
	rejected := shipToImporter(t, repo, id, shipImporter, `[{"fileId":{file},"sourceRow":6,"count":1}]`)
	check("ждут приёмки импортёром", admin, map[int]path{5: {Shipped: 6}, 6: {Shipped: 1}}, progress{1, 1})
	send(importer, importerShipmentPath(whole, "accept"), "", http.StatusOK)
	send(importer, importerShipmentPath(rejected, "reject"), `{"note":"брак"}`, http.StatusOK)
	check("строка 5 у импортёра, передача строки 6 отклонена", admin, map[int]path{5: {Shipped: 6, Importer: 6}, 6: {Shipped: 1}}, progress{1, 1, 1})
	part := shipToImporter(t, repo, id, shipImporter, `[{"fileId":{file},"sourceRow":6,"count":1}]`)
	send(importer, importerShipmentPath(part, "accept"), "", http.StatusOK)
	check("строка 6 у импортёра частью", admin, map[int]path{5: {Shipped: 6, Importer: 6}, 6: {Shipped: 1, Importer: 1}}, progress{1, 1, 1, 1})

	send(importer, circulatePath, `{"items":`+items(`[{"fileId":{file},"sourceRow":5,"count":6},{"fileId":{file},"sourceRow":6,"count":1}]`)+`}`, http.StatusCreated)
	send(importer, handOverPath, `{"items":`+items(`[{"fileId":{file},"sourceRow":5,"count":2},{"fileId":{file},"sourceRow":6,"count":1}]`)+`}`, http.StatusCreated)
	inProgress := map[int]path{5: {Shipped: 6, Importer: 6, Circulated: 6, Handed: 2}, 6: {Shipped: 1, Importer: 1, Circulated: 1, Handed: 1}}
	check("клиенту передана часть", admin, inProgress, progress{1, 1, 1, 1, 1, 1, 0, 2})
	check("клиент", client, inProgress, progress{1, 1, 1, 1, 1, 1, 0, 2})

	opened := repo.files[id].MarksOpenedAt
	repo.files[id].MarksOpenedAt = nil
	check("клиент, маркировки закрыты", client, map[int]path{}, progress{})
	check("администратор, маркировки закрыты", admin, inProgress, progress{1, 1, 1, 1, 1, 1, 0, 2})
	repo.files[id].MarksOpenedAt = opened

	send(importer, handOverPath, `{"items":`+items(`[{"fileId":{file},"sourceRow":5,"count":4}]`)+`}`, http.StatusCreated)
	check("строка 5 передана клиенту целиком", client, map[int]path{5: {Shipped: 6, Importer: 6, Circulated: 6, Handed: 6},
		6: {Shipped: 1, Importer: 1, Circulated: 1, Handed: 1}}, progress{1, 1, 1, 1, 1, 1, 1, 1})
}

// Накладная передачи: отправителю (клиент или поставщик-владелец) и логистике-получателю — 200, файл Excel с номером в
// заголовке, имя — «Накладная 1.xlsx» в filename*, ASCII-запасное waybill-1.xlsx; другому клиенту и другой логистике —
// 404; импортёру, модератору, администратору и инвойсеру — 403; без входа — 401.
func TestMarkingShipmentWaybillHTTP(t *testing.T) {
	repo, id := shipmentOrder(t)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
	path := shipmentPath(1, "waybill.xlsx")
	for name, server := range map[string]*Server{
		"клиент-отправитель":    as(repo, shipClient, repository.RoleClient),
		"поставщик-отправитель": as(repo, shipClient, repository.RoleSupplier),
		"логистика-получатель":  as(repo, shipCargo, repository.RoleCargo),
	} {
		response := markingGet(server, path)
		if response.Code != http.StatusOK || response.Header().Get("Content-Type") != "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" {
			t.Errorf("%s: %d %s %s", name, response.Code, response.Header().Get("Content-Type"), response.Body.String())
			continue
		}
		if got := response.Header().Get("Content-Disposition"); got !=
			`attachment; filename="waybill-1.xlsx"; filename*=UTF-8''%D0%9D%D0%B0%D0%BA%D0%BB%D0%B0%D0%B4%D0%BD%D0%B0%D1%8F%201.xlsx` {
			t.Errorf("%s: имя файла %s", name, got)
		}
		book, err := excelize.OpenReader(bytes.NewReader(response.Body.Bytes()))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if title, _ := book.GetCellValue("Накладная", "A1"); !strings.HasPrefix(title, "Накладная № 1 от ") {
			t.Errorf("%s: заголовок %q", name, title)
		}
		book.Close()
	}
	for name, tc := range map[string]struct {
		server  *Server
		code    int
		message string
	}{
		"другой клиент":    {as(repo, shipStranger, repository.RoleClient), http.StatusNotFound, "Передача не найдена"},
		"другой поставщик": {as(repo, shipStranger, repository.RoleSupplier), http.StatusNotFound, "Передача не найдена"},
		"другая логистика": {as(repo, shipCargo2, repository.RoleCargo), http.StatusNotFound, "Передача не найдена"},
		"нет такой":        {as(repo, shipClient, repository.RoleClient), http.StatusNotFound, "Передача не найдена"},
		"импортёр":         {as(repo, 2, repository.RoleImporter), http.StatusForbidden, "Накладная передачи доступна клиенту, поставщику и логистике"},
		"модератор":        {as(repo, 4, repository.RoleModerator), http.StatusForbidden, "Накладная передачи доступна клиенту, поставщику и логистике"},
		"администратор":    {as(repo, 5, repository.RoleAdmin), http.StatusForbidden, "Накладная передачи доступна клиенту, поставщику и логистике"},
		"инвойсер":         {as(repo, 10, repository.RoleInvoicer), http.StatusForbidden, ""},
	} {
		target := path
		if name == "нет такой" {
			target = shipmentPath(99, "waybill.xlsx")
		}
		if response := markingGet(tc.server, target); response.Code != tc.code || !strings.Contains(response.Body.String(), tc.message) {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
	if response := serveMarking(as(repo, shipClient, repository.RoleClient), false, httptest.NewRequest(http.MethodGet, path, nil)); response.Code != http.StatusUnauthorized {
		t.Errorf("без входа: %d", response.Code)
	}
}
