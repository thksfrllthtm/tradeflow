package httpapi

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// Склад импортёра, ввод в оборот и передача клиенту — в памяти, как SQL marking_importer_operations.go.

// atImporter — код у импортёра importerID: в принятой им передаче от карго.
func (r *markingRepository) atImporter(code string, importerID int64) bool {
	id := r.importerShipped[code]
	return id != 0 && r.importerShipments[id-1].ImporterID == importerID && r.importerShipments[id-1].Status == repository.MarkingShipmentAccepted
}

// holdsCodes — у импортёра importerID есть коды заказа fileID, как markingImporterHolds.
func (r *markingRepository) holdsCodes(importerID, fileID int64) bool {
	return slices.ContainsFunc(r.codes, func(code repository.MarkingCode) bool {
		return code.FileID == fileID && r.atImporter(code.Code, importerID)
	})
}

func (r *markingRepository) MarkingImporterFiles(_ context.Context, importerID int64, ids []int64) ([]int64, error) {
	return slices.DeleteFunc(slices.Clone(ids), func(id int64) bool { return !r.holdsCodes(importerID, id) }), nil
}

// Заказ сотрудника не на модерации: импортёр, принявший его коды от логистики, видит его в списке и только читает;
// другому импортёру его нет.
func TestImporterReadsOrderWithOwnCodes(t *testing.T) {
	repo, id := importerOrder(t)
	moderator, client := int64(4), int64(1)
	repo.users[moderator] = repository.User{ID: moderator, Role: repository.RoleModerator}
	file := repo.files[id]
	file.CreatedBy, file.ClientID, file.AssigneeID, file.SentCount = &moderator, &client, nil, 0
	repo.files[id] = file
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	for importer, want := range map[int64]struct {
		read, write int
		listed      bool
	}{shipImporter: {http.StatusOK, http.StatusForbidden, true}, shipImporter2: {http.StatusNotFound, http.StatusNotFound, false}} {
		server := as(repo, importer, repository.RoleImporter)
		for _, read := range []string{path, path + "/photos", path + "/marks/5"} {
			if got := markingGet(server, read); got.Code != want.read {
				t.Errorf("импортёр %d, GET %s: %d %s", importer, read, got.Code, got.Body.String())
			}
		}
		for _, change := range [][3]string{{http.MethodPut, path, "{}"}, {http.MethodDelete, path, ""}, {http.MethodPut, path + "/client", `{"clientId":1}`},
			{http.MethodPut, path + "/stages", "{}"}, {http.MethodPost, path + "/submit", ""}, {http.MethodPost, path + "/open-marks", ""}} {
			if got := markingSend(server, change[0], change[1], change[2]); got.Code != want.write {
				t.Errorf("импортёр %d, %s %s: %d %s", importer, change[0], change[1], got.Code, got.Body.String())
			}
		}
		var list []repository.MarkingFileSummary
		response := markingGet(server, "/api/marking/files")
		json.Unmarshal(response.Body.Bytes(), &list)
		listed := slices.ContainsFunc(list, func(item repository.MarkingFileSummary) bool { return item.ID == id && item.HoldsCodes })
		if response.Code != http.StatusOK || listed != want.listed {
			t.Errorf("импортёр %d, список: %d %s", importer, response.Code, response.Body.String())
		}
	}
}

// MarkingImporterStock — как SQL репозитория: коды принятых импортёром передач по заказу и строке — принят, в
// обороте, ждёт клиента, у клиента; новые заказы сверху, внутри — по строке. Returned — только в тесте репозитория.
func (r *markingRepository) MarkingImporterStock(_ context.Context, importerID int64) ([]repository.MarkingImporterStockRow, error) {
	counts := map[[2]int64]*repository.MarkingImporterStockRow{}
	for _, code := range r.codes {
		if !r.atImporter(code.Code, importerID) {
			continue
		}
		file := r.files[code.FileID]
		k := [2]int64{code.FileID, int64(code.SourceRow)}
		row := counts[k]
		if row == nil {
			row = &repository.MarkingImporterStockRow{FileID: file.ID, FileName: file.Name, FileCreatedAt: file.CreatedAt, SourceRow: code.SourceRow,
				ClientName: r.userName(cmp.Or(file.ClientID, file.CreatedBy))}
			counts[k] = row
		}
		switch {
		case r.waitsClient(code.Code):
			row.ClientWaiting++
		case r.handed[code.Code] != 0:
			row.Handed++
		case r.circulated[code.Code] != 0:
			row.Circulated++
		default:
			row.Accepted++
		}
	}
	rows := []repository.MarkingImporterStockRow{}
	for _, row := range counts {
		rows = append(rows, *row)
	}
	slices.SortFunc(rows, func(a, b repository.MarkingImporterStockRow) int {
		return cmp.Or(cmp.Compare(b.FileID, a.FileID), cmp.Compare(a.SourceRow, b.SourceRow))
	})
	return rows, nil
}

// CreateMarkingImporterOperation — как транзакция репозитория: ключ этого вида занят — ErrMarkingShipmentKeyTaken;
// каждой позиции — count самых ранних кодов строки у импортёра, доступных для шага (в оборот — не введённые, клиенту
// — введённые и не переданные); не хватает — *MarkingStockShortError, ничего не записано.
func (r *markingRepository) CreateMarkingImporterOperation(_ context.Context, importerID int64, kind, requestKey string, items []repository.MarkingShipmentItem) (int64, error) {
	if requestKey != "" {
		if _, err := r.MarkingImporterOperationByKey(context.Background(), importerID, kind, requestKey); err == nil {
			return 0, repository.ErrMarkingShipmentKeyTaken
		}
	}
	marks, available := &r.circulated, func(code string) bool { return r.circulated[code] == 0 }
	if kind == repository.MarkingOperationHandover {
		marks, available = &r.handed, func(code string) bool { return r.circulated[code] != 0 && r.handed[code] == 0 }
	}
	var picked []string
	var short []repository.MarkingStockShort
	total := 0
	for _, item := range items {
		var free []string
		for _, code := range r.codes {
			if code.FileID == item.FileID && code.SourceRow == item.SourceRow && r.atImporter(code.Code, importerID) && available(code.Code) &&
				len(free) < item.Count {
				free = append(free, code.Code)
			}
		}
		if len(free) != item.Count {
			short = append(short, repository.MarkingStockShort{FileID: item.FileID, SourceRow: item.SourceRow, Stock: len(free)})
		}
		picked = append(picked, free...)
		total += item.Count
	}
	if short != nil {
		return 0, &repository.MarkingStockShortError{Short: short}
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		return 0, err
	}
	id := int64(len(r.importerOperations) + 1)
	if *marks == nil {
		*marks = map[string]int64{}
	}
	for _, code := range picked {
		(*marks)[code] = id
	}
	operation := repository.MarkingImporterOperation{ID: id, ImporterID: importerID, Kind: kind, CodeCount: total, CreatedAt: time.Now(), Items: encoded}
	if requestKey != "" {
		operation.RequestKey = &requestKey
	}
	r.importerOperations = append(r.importerOperations, operation)
	if kind == repository.MarkingOperationHandover {
		return id, r.shipToClients(operation, items, picked)
	}
	return id, nil
}

func (r *markingRepository) MarkingImporterOperationByKey(_ context.Context, importerID int64, kind, key string) (repository.MarkingImporterOperation, error) {
	for _, operation := range r.importerOperations {
		if operation.ImporterID == importerID && operation.Kind == kind && operation.RequestKey != nil && *operation.RequestKey == key {
			return operation, nil
		}
	}
	return repository.MarkingImporterOperation{}, repository.ErrNotFound
}

func (r *markingRepository) MarkingImporterOperation(_ context.Context, id int64) (repository.MarkingImporterOperation, error) {
	if id < 1 || id > int64(len(r.importerOperations)) {
		return repository.MarkingImporterOperation{}, repository.ErrNotFound
	}
	return r.importerOperations[id-1], nil
}

// operationKeys, importerStockKeys — ключи ответов по контракту.
var (
	operationKeys     = []string{"codeCount", "createdAt", "id", "items", "kind"}
	importerStockKeys = []string{"accepted", "article", "circulated", "clientName", "clientWaiting", "fileCreatedAt", "fileId", "fileName", "handed", "name",
		"returned", "sizes", "sourceRow"}
)

const (
	circulatePath = "/api/marking/importer-stock/circulate"
	handOverPath  = "/api/marking/importer-stock/hand-over"
)

// importerOrder — cargoOrder, карго отправил импортёру 2 все свои коды (строка 5 — 3, строка 6 — 2), импортёр принял.
func importerOrder(t *testing.T) (*markingRepository, int64) {
	t.Helper()
	repo, id := cargoOrder(t)
	shipment := shipToImporter(t, repo, id, shipImporter, `[{"fileId":{file},"sourceRow":5,"count":3},{"fileId":{file},"sourceRow":6,"count":2}]`)
	decodeImporterShipment(t, markingSend(as(repo, shipImporter, repository.RoleImporter), http.MethodPost, importerShipmentPath(shipment, "accept"), ""), http.StatusOK)
	return repo, id
}

// operationBody — тело операции: items — как в shipBody ({file} — id заказа), key — ключ запроса ("" — без ключа).
func operationBody(file int64, key, items string) string {
	body := `{"items":` + strings.ReplaceAll(items, "{file}", strconv.FormatInt(file, 10))
	if key != "" {
		body += `,"requestKey":"` + key + `"`
	}
	return body + "}"
}

type operationResponse struct {
	repository.MarkingImporterOperation
	ItemList []repository.MarkingShipmentItem `json:"items"`
}

// decodeOperation — ответ «операция импортёра» с кодом code: ключи — operationKeys, позиций — shipmentItemKeys.
func decodeOperation(t *testing.T, response *httptest.ResponseRecorder, code int) operationResponse {
	t.Helper()
	if response.Code != code {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	raw := response.Body.Bytes()
	if keys := jsonKeys(t, raw); !slices.Equal(keys, operationKeys) {
		t.Errorf("ключи операции %v", keys)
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
	var out operationResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("%v: %s", err, raw)
	}
	return out
}

// importerStock — склад импортёра importer по строкам: [принят, в обороте, передан]; ключи строк — importerStockKeys.
func importerStock(t *testing.T, repo *markingRepository, importer int64) map[int][3]int {
	t.Helper()
	response := markingGet(as(repo, importer, repository.RoleImporter), "/api/marking/importer-stock")
	var body struct {
		Rows []json.RawMessage `json:"rows"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &body) != nil || body.Rows == nil {
		t.Fatalf("склад импортёра: %d %s", response.Code, response.Body.String())
	}
	out := map[int][3]int{}
	for _, raw := range body.Rows {
		if keys := jsonKeys(t, raw); !slices.Equal(keys, importerStockKeys) {
			t.Errorf("ключи строки склада импортёра %v", keys)
		}
		var row repository.MarkingImporterStockRow
		json.Unmarshal(raw, &row)
		out[row.SourceRow] = [3]int{row.Accepted, row.Circulated, row.Handed}
	}
	return out
}

// operationState — снимок операций и пометок кодов: запрос без права ничего не меняет.
func operationState(repo *markingRepository) string {
	encoded, _ := json.Marshal(struct {
		O    []repository.MarkingImporterOperation
		C, H map[string]int64
	}{repo.importerOperations, repo.circulated, repo.handed})
	return string(encoded)
}

// Права на 5 маршрутов склада импортёра: только импортёру (по ключу — ключа нет, 404); карго, клиенту, модератору,
// администратору и инвойсеру — 403, данные не меняются; без входа — 401.
func TestMarkingImporterOperationRoutesAccess(t *testing.T) {
	routes := []struct {
		method, path, items string
		code                int
	}{
		{http.MethodGet, "/api/marking/importer-stock", "", http.StatusOK},
		{http.MethodPost, circulatePath, `[{"fileId":{file},"sourceRow":5,"count":1}]`, http.StatusCreated},
		{http.MethodGet, circulatePath + "/by-key/missing", "", http.StatusNotFound},
		{http.MethodPost, handOverPath, `[{"fileId":{file},"sourceRow":5,"count":1}]`, http.StatusCreated},
		{http.MethodGet, handOverPath + "/by-key/missing", "", http.StatusNotFound},
	}
	users := map[string]int64{repository.RoleClient: shipClient, repository.RoleCargo: shipCargo, repository.RoleImporter: shipImporter,
		repository.RoleModerator: 4, repository.RoleAdmin: 5, repository.RoleInvoicer: 10}
	for _, route := range routes {
		for role, user := range users {
			repo, id := importerOrder(t)
			decodeOperation(t, markingSend(as(repo, shipImporter, repository.RoleImporter), http.MethodPost, circulatePath,
				operationBody(id, "", `[{"fileId":{file},"sourceRow":5,"count":1}]`)), http.StatusCreated)
			body := ""
			if route.items != "" {
				body = operationBody(id, "", route.items)
			}
			before := operationState(repo)
			response := serveMarking(as(repo, user, role), true, httptest.NewRequest(route.method, route.path, strings.NewReader(body)))
			if role == repository.RoleImporter {
				if response.Code != route.code {
					t.Errorf("%s %s %s: %d %s, ждали %d", role, route.method, route.path, response.Code, response.Body.String(), route.code)
				}
				continue
			}
			if response.Code != http.StatusForbidden {
				t.Errorf("%s %s %s: %d %s, ждали 403", role, route.method, route.path, response.Code, response.Body.String())
			}
			if operationState(repo) != before {
				t.Errorf("%s %s %s: изменены операции", role, route.method, route.path)
			}
		}
		repo, id := importerOrder(t)
		before := operationState(repo)
		request := httptest.NewRequest(route.method, route.path, strings.NewReader(operationBody(id, "", `[{"fileId":{file},"sourceRow":5,"count":1}]`)))
		if response := serveMarking(as(repo, shipImporter, repository.RoleImporter), false, request); response.Code != http.StatusUnauthorized || operationState(repo) != before {
			t.Errorf("без входа %s %s: %d", route.method, route.path, response.Code)
		}
	}
}

// Путь кодов у импортёра: часть кодов строки — в оборот (снимок — со склада импортёра), повтор с тем же ключом — 200
// и та же операция, по ключу — она же, тот же ключ с другим составом — 409; передать клиенту не введённые в оборот —
// 409 short (stock — сколько введено), введённые — 201 (ключ свой у каждого шага); склад — принят, в обороте, передан.
// Ошибки ввода — 400, нехватка в оборот — 409 short, ничего не записано.
func TestMarkingImporterOperationFlow(t *testing.T) {
	repo, id := importerOrder(t)
	importer := as(repo, shipImporter, repository.RoleImporter)
	if got := importerStock(t, repo, shipImporter); !maps.Equal(got, map[int][3]int{5: {3, 0, 0}, 6: {2, 0, 0}}) {
		t.Errorf("склад импортёра до операций: %v", got)
	}
	response := markingGet(importer, "/api/marking/importer-stock")
	if !strings.Contains(response.Body.String(), `"clientName":"`+repo.userName(repo.files[id].CreatedBy)+`"`) {
		t.Errorf("владелец заказа: %s", response.Body.String())
	}

	body := operationBody(id, "k1", `[{"fileId":{file},"sourceRow":5,"count":2,"name":"подмена"}]`)
	first := decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, body), http.StatusCreated)
	if first.Kind != repository.MarkingOperationCirculate || first.CodeCount != 2 || first.CreatedAt.IsZero() || len(first.ItemList) != 1 ||
		!reflect.DeepEqual(first.ItemList[0], repository.MarkingShipmentItem{FileID: id, FileName: "заказ.xlsx", SourceRow: 5, Name: "Сапоги", Article: "A5", Sizes: "36-2, 37-4", Count: 2}) {
		t.Errorf("ввод в оборот: %+v", first)
	}
	if again := decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, body), http.StatusOK); again.ID != first.ID {
		t.Errorf("повтор по ключу: %+v", again)
	}
	if byKey := decodeOperation(t, markingGet(importer, circulatePath+"/by-key/k1"), http.StatusOK); byKey.ID != first.ID {
		t.Errorf("по ключу: %+v", byKey)
	}
	if response := markingGet(importer, handOverPath+"/by-key/k1"); response.Code != http.StatusNotFound {
		t.Errorf("ключ ввода в оборот у передачи клиенту: %d %s", response.Code, response.Body.String())
	}
	if response := markingGet(importer, circulatePath+"/by-key/плохой"); response.Code != http.StatusBadRequest {
		t.Errorf("неверный ключ по ключу: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(importer, http.MethodPost, circulatePath, strings.Replace(body, `"count":2`, `"count":1`, 1)); response.Code != http.StatusConflict {
		t.Errorf("тот же ключ, другой состав: %d %s", response.Code, response.Body.String())
	}
	if got := importerStock(t, repo, shipImporter); !maps.Equal(got, map[int][3]int{5: {1, 2, 0}, 6: {2, 0, 0}}) {
		t.Errorf("склад после ввода в оборот: %v", got)
	}

	before := operationState(repo)
	for name, tc := range map[string]struct {
		path, body, short string
		code              int
	}{
		"клиенту не введённые":      {handOverPath, operationBody(id, "", `[{"fileId":{file},"sourceRow":6,"count":1}]`), `{"fileId":{file},"sourceRow":6,"stock":0}`, http.StatusConflict},
		"клиенту больше введённых":  {handOverPath, operationBody(id, "", `[{"fileId":{file},"sourceRow":5,"count":3}]`), `{"fileId":{file},"sourceRow":5,"stock":2}`, http.StatusConflict},
		"в оборот больше, чем есть": {circulatePath, operationBody(id, "", `[{"fileId":{file},"sourceRow":5,"count":2},{"fileId":{file},"sourceRow":6,"count":1}]`), `{"fileId":{file},"sourceRow":5,"stock":1}`, http.StatusConflict},
		"строка не у импортёра (7)": {circulatePath, operationBody(id, "", `[{"fileId":{file},"sourceRow":7,"count":1}]`), `{"fileId":{file},"sourceRow":7,"stock":0}`, http.StatusConflict},
		"без позиций":               {circulatePath, operationBody(id, "", `[]`), "", http.StatusBadRequest},
		"count 0":                   {handOverPath, operationBody(id, "", `[{"fileId":{file},"sourceRow":5,"count":0}]`), "", http.StatusBadRequest},
		"строка дважды":             {circulatePath, operationBody(id, "", `[{"fileId":{file},"sourceRow":6,"count":1},{"fileId":{file},"sourceRow":6,"count":1}]`), "", http.StatusBadRequest},
		"неверный ключ запроса":     {handOverPath, `{"requestKey":"плохой","items":[]}`, "", http.StatusBadRequest},
		"не читается":               {circulatePath, `{"items":"x"}`, "", http.StatusBadRequest},
		"ключ ввода в оборот занят": {circulatePath, operationBody(id, "k1", `[{"fileId":{file},"sourceRow":6,"count":1}]`), "", http.StatusConflict},
	} {
		response := markingSend(importer, http.MethodPost, tc.path, tc.body)
		if response.Code != tc.code || operationState(repo) != before {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
		if want := `"short":[` + strings.ReplaceAll(tc.short, "{file}", strconv.FormatInt(id, 10)) + `]`; tc.short != "" && !strings.Contains(response.Body.String(), want) {
			t.Errorf("%s: %s, ждали %s", name, response.Body.String(), want)
		}
	}

	handBody := operationBody(id, "k1", `[{"fileId":{file},"sourceRow":5,"count":2}]`)
	handed := decodeOperation(t, markingSend(importer, http.MethodPost, handOverPath, handBody), http.StatusCreated)
	if handed.Kind != repository.MarkingOperationHandover || handed.CodeCount != 2 || handed.ID == first.ID || len(handed.ItemList) != 1 || handed.ItemList[0].Name != "Сапоги" {
		t.Errorf("передача клиенту: %+v", handed)
	}
	if again := decodeOperation(t, markingSend(importer, http.MethodPost, handOverPath, handBody), http.StatusOK); again.ID != handed.ID {
		t.Errorf("повтор передачи по ключу: %+v", again)
	}
	if byKey := decodeOperation(t, markingGet(importer, handOverPath+"/by-key/k1"), http.StatusOK); byKey.ID != handed.ID {
		t.Errorf("передача по ключу: %+v", byKey)
	}
	if got := importerStock(t, repo, shipImporter); !maps.Equal(got, map[int][3]int{5: {1, 0, 2}, 6: {2, 0, 0}}) {
		t.Errorf("склад после передачи клиенту: %v", got)
	}
	// Переданные клиенту — уже не в обороте у импортёра: второй раз не передаются.
	response = markingSend(importer, http.MethodPost, handOverPath, operationBody(id, "", `[{"fileId":{file},"sourceRow":5,"count":1}]`))
	if want := fmt.Sprintf(`"short":[{"fileId":%d,"sourceRow":5,"stock":0}]`, id); response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), want) {
		t.Errorf("повторная передача: %d %s", response.Code, response.Body.String())
	}
	// Склад карго не меняется: коды у импортёра.
	if got := cargoStock(t, repo, shipCargo); !maps.Equal(got, map[int][3]int{5: {0, 0, 3}, 6: {0, 0, 2}}) {
		t.Errorf("склад карго: %v", got)
	}
}

// Чужое: другой импортёр не видит склада первого, не вводит в оборот и не передаёт его коды — 409 short (stock 0),
// ничего не записано; операции первого по ключу ему не видны — 404. Коды ждущей приёмки передачи — ещё не у импортёра.
func TestMarkingImporterOperationsForeign(t *testing.T) {
	repo, id := importerOrder(t)
	importer, other := as(repo, shipImporter, repository.RoleImporter), as(repo, shipImporter2, repository.RoleImporter)
	decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, operationBody(id, "k1", `[{"fileId":{file},"sourceRow":5,"count":1}]`)), http.StatusCreated)
	if got := importerStock(t, repo, shipImporter2); len(got) != 0 {
		t.Errorf("чужой импортёр видит склад: %v", got)
	}
	before := operationState(repo)
	for _, path := range []string{circulatePath, handOverPath} {
		response := markingSend(other, http.MethodPost, path, operationBody(id, "", `[{"fileId":{file},"sourceRow":5,"count":1}]`))
		if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), `"stock":0`) || operationState(repo) != before {
			t.Errorf("чужой импортёр %s: %d %s", path, response.Code, response.Body.String())
		}
	}
	if response := markingGet(other, circulatePath+"/by-key/k1"); response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "Операция не найдена") {
		t.Errorf("чужая операция по ключу: %d %s", response.Code, response.Body.String())
	}

	// Передача импортёру 3, ещё не принятая: её коды у импортёра 3 не на складе.
	repo, id = cargoOrder(t)
	shipToImporter(t, repo, id, shipImporter2, `[{"fileId":{file},"sourceRow":5,"count":1}]`)
	if got := importerStock(t, repo, shipImporter2); len(got) != 0 {
		t.Errorf("склад до приёмки: %v", got)
	}
	response := markingSend(as(repo, shipImporter2, repository.RoleImporter), http.MethodPost, circulatePath, operationBody(id, "", `[{"fileId":{file},"sourceRow":5,"count":1}]`))
	if response.Code != http.StatusConflict {
		t.Errorf("в оборот до приёмки: %d %s", response.Code, response.Body.String())
	}
}
