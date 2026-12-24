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

// MarkingImporterSteps — как SQL репозитория: по заказу строк с кодами импортёра importerID, ждущими его приёмки, ввода в оборот и
// передачи клиенту.
func (r *markingRepository) MarkingImporterSteps(_ context.Context, importerID int64, fileIDs []int64) (map[int64]repository.MarkingImporterSteps, error) {
	type row struct {
		file   int64
		source int
	}
	waiting, circulate, hand := map[row]bool{}, map[row]bool{}, map[row]bool{}
	for _, c := range r.codes {
		id := r.importerShipped[c.Code]
		if id == 0 || r.importerShipments[id-1].ImporterID != importerID || !slices.Contains(fileIDs, c.FileID) {
			continue
		}
		key := row{c.FileID, c.SourceRow}
		switch {
		case r.importerShipments[id-1].Status == repository.MarkingShipmentSent:
			waiting[key] = true
		case r.circulated[c.Code] == 0:
			circulate[key] = true
		case r.handed[c.Code] == 0:
			hand[key] = true
		}
	}
	steps := map[int64]repository.MarkingImporterSteps{}
	add := func(rows map[row]bool, count func(*repository.MarkingImporterSteps)) {
		for key := range rows {
			step := steps[key.file]
			count(&step)
			steps[key.file] = step
		}
	}
	add(waiting, func(s *repository.MarkingImporterSteps) { s.Waiting++ })
	add(circulate, func(s *repository.MarkingImporterSteps) { s.Circulate++ })
	add(hand, func(s *repository.MarkingImporterSteps) { s.Hand++ })
	return steps, nil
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
			{http.MethodPut, path + "/stages", "{}"}, {http.MethodPost, path + "/submit", ""}} {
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
// — введённые и не переданные), shipmentID > 0 — только из этой накладной; не хватает — *MarkingStockShortError, ничего не записано.
func (r *markingRepository) CreateMarkingImporterOperation(_ context.Context, importerID int64, kind string, shipmentID int64, requestKey string, items []repository.MarkingShipmentItem) (int64, error) {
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
				(shipmentID == 0 || r.importerShipped[code.Code] == shipmentID) && len(free) < item.Count {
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
	snapshot := make([]repository.MarkingOperationItem, len(items))
	for i, item := range items {
		snapshot[i] = repository.MarkingOperationItem{MarkingShipmentItem: item, ImporterShipmentID: shipmentID}
	}
	encoded, err := json.Marshal(snapshot)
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

// decodeOperation — ответ «операция импортёра» с кодом code: ключи — operationKeys, позиций — shipmentItemKeys и extra.
func decodeOperation(t *testing.T, response *httptest.ResponseRecorder, code int, extra ...string) operationResponse {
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
		if keys := jsonKeys(t, item); !slices.Equal(keys, slices.Sorted(slices.Values(slices.Concat(shipmentItemKeys, extra)))) {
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

// shipmentId: коды — только этой накладной от логиста, хотя у первой есть более ранние; нет поля или 0 — самые ранние из
// всех принятых. Меньше 0 или не число — 400; больше, чем в накладной, и чужая накладная — 409 short без данных о заказе,
// ничего не записано. progress есть только в списке импортёра: логисту и клиенту его не отдают.
func TestMarkingImporterOperationShipmentHTTP(t *testing.T) {
	repo, id := cargoOrder(t)
	repo.files[id].ClientID = new(shipClient)
	importer, cargo := as(repo, shipImporter, repository.RoleImporter), as(repo, shipCargo, repository.RoleCargo)
	arrive := func(count int) int64 {
		t.Helper()
		shipment := shipToImporter(t, repo, id, shipImporter, fmt.Sprintf(`[{"fileId":{file},"sourceRow":5,"count":%d}]`, count))
		decodeImporterShipment(t, markingSend(importer, http.MethodPost, importerShipmentPath(shipment, "accept"), ""), http.StatusOK)
		return shipment
	}
	first, second := arrive(2), arrive(1)
	// body — строка 5, count кодов; shipment — значение shipmentId ("" — без поля).
	body := func(shipment string, count int) string {
		out := operationBody(id, "", fmt.Sprintf(`[{"fileId":{file},"sourceRow":5,"count":%d}]`, count))
		if shipment != "" {
			out = `{"shipmentId":` + shipment + "," + out[1:]
		}
		return out
	}
	// marked — сколько кодов накладных first и second помечено шагом.
	marked := func(marks map[string]int64) (out [2]int) {
		for code := range marks {
			switch repo.importerShipped[code] {
			case first:
				out[0]++
			case second:
				out[1]++
			}
		}
		return out
	}
	refused := func(name string, server *Server, path, body string, code int, want string) {
		t.Helper()
		before := clientState(repo)
		response := markingSend(server, http.MethodPost, path, body)
		if text := response.Body.String(); response.Code != code || !strings.Contains(text, want) || strings.Contains(text, "Сапоги") || strings.Contains(text, "заказ.xlsx") {
			t.Errorf("%s %s: %d %s, ждали %d %s", name, path, response.Code, text, code, want)
		}
		if clientState(repo) != before {
			t.Errorf("%s %s: записано", name, path)
		}
	}
	short := func(stock int) string {
		return fmt.Sprintf(`"short":[{"fileId":%d,"sourceRow":5,"stock":%d}]`, id, stock)
	}
	inSecond := strconv.FormatInt(second, 10)

	refused("больше, чем в накладной", importer, circulatePath, body(inSecond, 2), http.StatusConflict, short(1))
	decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, body(inSecond, 1)), http.StatusCreated, "importerShipmentId")
	if got := marked(repo.circulated); got != [2]int{0, 1} {
		t.Errorf("в обороте по второй: %v", got)
	}
	decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, body("", 1)), http.StatusCreated)
	decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, body("0", 1)), http.StatusCreated)
	if got := marked(repo.circulated); got != [2]int{2, 1} {
		t.Errorf("в обороте без накладной: %v", got)
	}
	for _, path := range []string{circulatePath, handOverPath} {
		refused("меньше 0", importer, path, body("-1", 1), http.StatusBadRequest, `"shipmentId"`)
		refused("не число", importer, path, body(`"x"`, 1), http.StatusBadRequest, "Не удалось прочитать операцию")
		refused("чужой импортёр", as(repo, shipImporter2, repository.RoleImporter), path, body(inSecond, 1), http.StatusConflict, short(0))
	}
	decodeOperation(t, markingSend(importer, http.MethodPost, handOverPath, body(inSecond, 1)), http.StatusCreated, "importerShipmentId")
	if got := marked(repo.handed); got != [2]int{0, 1} {
		t.Errorf("передано по второй: %v", got)
	}
	decodeOperation(t, markingSend(importer, http.MethodPost, handOverPath, body("", 1)), http.StatusCreated)
	if got := marked(repo.handed); got != [2]int{1, 1} {
		t.Errorf("передано без накладной: %v", got)
	}

	if list := importerShipmentList(t, importer); len(list) != 2 || len(list[0].Progress) != 1 || list[0].Progress[0].SourceRow != 5 {
		t.Errorf("список импортёра: %+v", list)
	}
	keyed := strings.Replace(importerBody(shipImporter, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`), "{", `{"requestKey":"k1",`, 1)
	for name, response := range map[string]*httptest.ResponseRecorder{
		"логист, создание": markingSend(cargo, http.MethodPost, "/api/marking/importer-shipments", keyed),
		"логист, по ключу": markingGet(cargo, "/api/marking/importer-shipments/by-key/k1"),
		"клиент":           markingGet(as(repo, shipClient, repository.RoleClient), clientShipmentsPath),
	} {
		if text := response.Body.String(); response.Code >= http.StatusBadRequest || !strings.Contains(text, `"items"`) || strings.Contains(text, `"progress"`) {
			t.Errorf("%s: %d %s", name, response.Code, text)
		}
	}
}

// Повтор ключа: та же накладная от логиста — 200 и та же операция; другая или без накладной с теми же позициями — 409,
// ничего не записано. Операция без накладной в снимке (старая) — сверяются только позиции.
func TestMarkingImporterOperationKeyOtherShipment(t *testing.T) {
	repo, id := cargoOrder(t)
	importer := as(repo, shipImporter, repository.RoleImporter)
	arrive := func() int64 {
		t.Helper()
		shipment := shipToImporter(t, repo, id, shipImporter, `[{"fileId":{file},"sourceRow":5,"count":1}]`)
		decodeImporterShipment(t, markingSend(importer, http.MethodPost, importerShipmentPath(shipment, "accept"), ""), http.StatusOK)
		return shipment
	}
	first, second := arrive(), arrive()
	send := func(key string, shipment int64) *httptest.ResponseRecorder {
		t.Helper()
		body := operationBody(id, key, `[{"fileId":{file},"sourceRow":5,"count":1}]`)
		return markingSend(importer, http.MethodPost, circulatePath, fmt.Sprintf(`{"shipmentId":%d,%s`, shipment, body[1:]))
	}
	created := decodeOperation(t, send("k1", first), http.StatusCreated, "importerShipmentId")
	if again := decodeOperation(t, send("k1", first), http.StatusOK, "importerShipmentId"); again.ID != created.ID {
		t.Errorf("повтор: %d, ждали %d", again.ID, created.ID)
	}
	before := operationState(repo)
	for _, shipment := range []int64{second, 0} {
		if response := send("k1", shipment); response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "уже использован") {
			t.Errorf("накладная %d: %d %s", shipment, response.Code, response.Body.String())
		}
	}
	if operationState(repo) != before {
		t.Error("отказ изменил операции")
	}
	old := decodeOperation(t, send("k2", 0), http.StatusCreated)
	if again := decodeOperation(t, send("k2", second), http.StatusOK); again.ID != old.ID {
		t.Errorf("повтор старой: %d, ждали %d", again.ID, old.ID)
	}
}
