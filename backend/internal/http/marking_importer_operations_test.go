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
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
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
// Без details из базы читается пустое значение, как у настоящей базы с NULL. redirect — клиент заказа → покупатель: не
// действующий клиент со входом или такого клиента у заказов нет — ErrMarkingRecipientGone.
func (r *markingRepository) CreateMarkingImporterOperation(_ context.Context, importerID int64, kind string, shipmentID int64, requestKey string, items []repository.MarkingShipmentItem, details repository.JSON, redirect map[int64]int64) (int64, error) {
	for client, to := range redirect {
		if r.role(&to) != repository.RoleClient || r.userNoLogin(to) || !slices.ContainsFunc(items, func(item repository.MarkingShipmentItem) bool {
			file := r.files[item.FileID]
			return file != nil && file.ClientID != nil && *file.ClientID == client
		}) {
			return 0, repository.ErrMarkingRecipientGone
		}
	}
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
	operation := repository.MarkingImporterOperation{ID: id, ImporterID: importerID, Kind: kind, CodeCount: total, CreatedAt: time.Now(), Items: encoded, Details: details}
	if requestKey != "" {
		operation.RequestKey = &requestKey
	}
	r.importerOperations = append(r.importerOperations, operation)
	if kind == repository.MarkingOperationHandover {
		return id, r.shipToClients(operation, items, picked, redirect)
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

// MarkingOrderClients — как SQL репозитория: клиенты заказов fileIDs без повторов, по id.
func (r *markingRepository) MarkingOrderClients(_ context.Context, fileIDs []int64) ([]repository.MarkingOrderClient, error) {
	names := map[int64]string{}
	for _, id := range fileIDs {
		if file := r.files[id]; file != nil && file.ClientID != nil {
			names[*file.ClientID] = r.userName(file.ClientID)
		}
	}
	var clients []repository.MarkingOrderClient
	for _, id := range slices.Sorted(maps.Keys(names)) {
		clients = append(clients, repository.MarkingOrderClient{ID: id, Name: names[id]})
	}
	return clients, nil
}

// MarkingHandoverBins — как SQL репозитория: ИИН/БИН из актов передач импортёра importerID, последний побеждает; 0 — продавец.
func (r *markingRepository) MarkingHandoverBins(_ context.Context, importerID int64) (map[int64]string, error) {
	bins := map[int64]string{}
	for _, operation := range r.importerOperations {
		if operation.ImporterID != importerID || operation.Kind != repository.MarkingOperationHandover || operation.Details == nil {
			continue
		}
		var act marking.HandoverDetails
		if err := json.Unmarshal(operation.Details, &act); err != nil {
			return nil, err
		}
		bins[0] = act.SellerBin
		for _, buyer := range act.Buyers {
			bins[buyer.ClientID] = buyer.Bin
		}
	}
	return bins, nil
}

func (r *markingRepository) MarkingImporterOperation(_ context.Context, id int64) (repository.MarkingImporterOperation, error) {
	if id < 1 || id > int64(len(r.importerOperations)) {
		return repository.MarkingImporterOperation{}, repository.ErrNotFound
	}
	return r.importerOperations[id-1], nil
}

// operationKeys, importerStockKeys — ключи ответов по контракту.
var (
	operationKeys     = []string{"codeCount", "createdAt", "details", "id", "items", "kind"}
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

// withDetails — тело операции body с правильными данными декларации под его items: каждой позиции — один товар.
func withDetails(body string) string {
	var input struct {
		Items []repository.MarkingShipmentItem `json:"items"`
	}
	json.Unmarshal([]byte(body), &input) // нечитаемые items — тело для отказа, товаров нет
	goods := make([]string, len(input.Items))
	for i, item := range input.Items {
		goods[i] = fmt.Sprintf(`{"fileId":%d,"sourceRow":%d,"sizes":"36–37","tnved":"6403911100","declarationItem":%d,"originCountry":"CN"}`, item.FileID, item.SourceRow, i+1)
	}
	return strings.TrimSuffix(body, "}") + `,"details":{"declaration":{"number":"55403/241226/0012345","registeredAt":"2026-12-24","customsCode":"55403",` +
		`"decisionCode":"10","decidedAt":"2026-12-24T16:20","exportCountry":"CN","packageCode":""},` +
		`"document":{"kind":"Сертификат","number":"ЕАЭС KG 417/043.CN.02.12345","issuedAt":"2025-07-10"},"goods":[` + strings.Join(goods, ",") + `]}}`
}

// withAct — тело операции body с правильными данными акта под заказы его items: покупатели — их клиенты в repo.
func withAct(repo *markingRepository, body string) string {
	var input struct {
		Items []repository.MarkingShipmentItem `json:"items"`
	}
	json.Unmarshal([]byte(body), &input) // нечитаемые items — тело для отказа, покупателей нет
	var files []int64
	for _, item := range input.Items {
		files = append(files, item.FileID)
	}
	clients, _ := repo.MarkingOrderClients(context.Background(), files)
	buyers := make([]string, len(clients))
	for i, client := range clients {
		buyers[i] = fmt.Sprintf(`{"clientId":%d,"bin":"987654321098"}`, client.ID)
	}
	return strings.TrimSuffix(body, "}") + `,"details":{"sellerBin":"123456789012","operationType":"Реализация","paperNumber":"","paperDate":"",` +
		`"buyers":[` + strings.Join(buyers, ",") + `]}}`
}

// withStepDetails — тело операции body с данными для шага path: withDetails или withAct.
func withStepDetails(repo *markingRepository, path, body string) string {
	if path == handOverPath {
		return withAct(repo, body)
	}
	return withDetails(body)
}

type operationResponse struct {
	repository.MarkingImporterOperation
	ItemList    []repository.MarkingShipmentItem `json:"items"`
	RawDetails  json.RawMessage                  `json:"details"`
	Circulation *marking.CirculationDetails      `json:"-"` // details ввода в оборот
	Act         *marking.HandoverDetails         `json:"-"` // details передачи клиенту
}

// decodeOperation — ответ «операция импортёра» с кодом code: ключи — operationKeys, позиций — shipmentItemKeys и extra;
// details — по виду операции: Circulation или Act.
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
	var details any = &out.Circulation
	if out.Kind == repository.MarkingOperationHandover {
		details = &out.Act
	}
	if err := json.Unmarshal(out.RawDetails, details); err != nil || out.Circulation == nil && out.Act == nil {
		t.Errorf("details операции %s: %s, %v", out.Kind, out.RawDetails, err)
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
				withDetails(operationBody(id, "", `[{"fileId":{file},"sourceRow":5,"count":1}]`))), http.StatusCreated)
			body := ""
			if route.items != "" {
				body = withStepDetails(repo, route.path, operationBody(id, "", route.items))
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
		request := httptest.NewRequest(route.method, route.path, strings.NewReader(withDetails(operationBody(id, "", `[{"fileId":{file},"sourceRow":5,"count":1}]`))))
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

	body := withDetails(operationBody(id, "k1", `[{"fileId":{file},"sourceRow":5,"count":2,"name":"подмена"}]`))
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
		response := markingSend(importer, http.MethodPost, tc.path, withStepDetails(repo, tc.path, tc.body))
		if response.Code != tc.code || operationState(repo) != before {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
		if want := `"short":[` + strings.ReplaceAll(tc.short, "{file}", strconv.FormatInt(id, 10)) + `]`; tc.short != "" && !strings.Contains(response.Body.String(), want) {
			t.Errorf("%s: %s, ждали %s", name, response.Body.String(), want)
		}
	}

	handBody := withAct(repo, operationBody(id, "k1", `[{"fileId":{file},"sourceRow":5,"count":2}]`))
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
	response = markingSend(importer, http.MethodPost, handOverPath, withAct(repo, operationBody(id, "", `[{"fileId":{file},"sourceRow":5,"count":1}]`)))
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
	decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, withDetails(operationBody(id, "k1", `[{"fileId":{file},"sourceRow":5,"count":1}]`))), http.StatusCreated)
	if got := importerStock(t, repo, shipImporter2); len(got) != 0 {
		t.Errorf("чужой импортёр видит склад: %v", got)
	}
	before := operationState(repo)
	for _, path := range []string{circulatePath, handOverPath} {
		response := markingSend(other, http.MethodPost, path, withStepDetails(repo, path, operationBody(id, "", `[{"fileId":{file},"sourceRow":5,"count":1}]`)))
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
	response := markingSend(as(repo, shipImporter2, repository.RoleImporter), http.MethodPost, circulatePath, withDetails(operationBody(id, "", `[{"fileId":{file},"sourceRow":5,"count":1}]`)))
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
	// body — строка 5, count кодов, данные — для шага path; shipment — значение shipmentId ("" — без поля).
	body := func(path, shipment string, count int) string {
		out := withStepDetails(repo, path, operationBody(id, "", fmt.Sprintf(`[{"fileId":{file},"sourceRow":5,"count":%d}]`, count)))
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

	refused("больше, чем в накладной", importer, circulatePath, body(circulatePath, inSecond, 2), http.StatusConflict, short(1))
	decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, body(circulatePath, inSecond, 1)), http.StatusCreated, "importerShipmentId")
	if got := marked(repo.circulated); got != [2]int{0, 1} {
		t.Errorf("в обороте по второй: %v", got)
	}
	decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, body(circulatePath, "", 1)), http.StatusCreated)
	decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, body(circulatePath, "0", 1)), http.StatusCreated)
	if got := marked(repo.circulated); got != [2]int{2, 1} {
		t.Errorf("в обороте без накладной: %v", got)
	}
	for _, path := range []string{circulatePath, handOverPath} {
		refused("меньше 0", importer, path, body(path, "-1", 1), http.StatusBadRequest, `"shipmentId"`)
		refused("не число", importer, path, body(path, `"x"`, 1), http.StatusBadRequest, "Не удалось прочитать операцию")
	}
	// Чужой импортёр: кодов строки у него нет. Покупателей в акте сервер сверяет только с заказами его собственных строк,
	// поэтому назвал ли он клиента чужого заказа верно, по ответу не узнать — отказ тот же, что с любым другим покупателем.
	stranger := as(repo, shipImporter2, repository.RoleImporter)
	noBuyers := regexp.MustCompile(`"buyers":\[[^\]]*\]`).ReplaceAllString(body(handOverPath, inSecond, 1), `"buyers":[]`)
	guessed := strings.Replace(noBuyers, `"buyers":[]`, `"buyers":[{"clientId":999,"bin":"987654321098"}]`, 1)
	refused("чужой импортёр", stranger, circulatePath, body(circulatePath, inSecond, 1), http.StatusConflict, short(0))
	refused("чужой импортёр без покупателей", stranger, handOverPath, noBuyers, http.StatusConflict, short(0))
	for name, request := range map[string]string{"с клиентом заказа": body(handOverPath, inSecond, 1), "с выдуманным клиентом": guessed} {
		refused("чужой импортёр "+name, stranger, handOverPath, request, http.StatusBadRequest, `"field":"details.buyers"`)
	}
	decodeOperation(t, markingSend(importer, http.MethodPost, handOverPath, body(handOverPath, inSecond, 1)), http.StatusCreated, "importerShipmentId")
	if got := marked(repo.handed); got != [2]int{0, 1} {
		t.Errorf("передано по второй: %v", got)
	}
	decodeOperation(t, markingSend(importer, http.MethodPost, handOverPath, body(handOverPath, "", 1)), http.StatusCreated)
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
		body := withDetails(operationBody(id, key, `[{"fileId":{file},"sourceRow":5,"count":1}]`))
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

// Данные декларации у ввода в оборот: нет или null — 400 details, неверное поле — 400 с путём к нему, ничего не
// записано; верные — 201, в ответе и по ключу — те же данные без лишних пробелов.
func TestMarkingImporterOperationDetailsHTTP(t *testing.T) {
	repo, id := importerOrder(t)
	importer := as(repo, shipImporter, repository.RoleImporter)
	plain := operationBody(id, "k1", `[{"fileId":{file},"sourceRow":5,"count":2}]`)
	body := withDetails(plain)
	before := operationState(repo)
	for name, tc := range map[string]struct{ body, field string }{
		"без details":     {plain, "details"},
		"details null":    {strings.TrimSuffix(plain, "}") + `,"details":null}`, "details"},
		"номер ДТ":        {strings.Replace(body, "55403/241226/0012345", "55403-241226-0012345", 1), "details.declaration.number"},
		"ТН ВЭД товара":   {strings.Replace(body, "6403911100", "6403", 1), "details.goods.0.tnved"},
		"details — текст": {strings.TrimSuffix(plain, "}") + `,"details":"x"}`, "items"}, // тело не читается
	} {
		response := markingSend(importer, http.MethodPost, circulatePath, tc.body)
		var out struct {
			Error struct{ Message, Field string } `json:"error"`
		}
		json.Unmarshal(response.Body.Bytes(), &out)
		if response.Code != http.StatusBadRequest || out.Error.Field != tc.field || out.Error.Message == "" {
			t.Errorf("%s: %d %s, ждали 400 и поле %s", name, response.Code, response.Body.String(), tc.field)
		}
	}
	if operationState(repo) != before {
		t.Error("отказ изменил операции")
	}

	want := &marking.CirculationDetails{
		Declaration: marking.CirculationDeclaration{Number: "55403/241226/0012345", RegisteredAt: "2026-12-24", CustomsCode: "55403", DecisionCode: "10",
			DecidedAt: "2026-12-24T16:20", ExportCountry: "CN"},
		Document: marking.CirculationDocument{Kind: "Сертификат", Number: "ЕАЭС KG 417/043.CN.02.12345", IssuedAt: "2025-07-10"},
		Goods:    []marking.CirculationGood{{FileID: id, SourceRow: 5, Sizes: "36–37", Tnved: "6403911100", DeclarationItem: 1, OriginCountry: "CN"}},
	}
	created := decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, strings.Replace(body, `"6403911100"`, `" 6403911100 "`, 1)), http.StatusCreated)
	if !reflect.DeepEqual(created.Circulation, want) {
		t.Errorf("details в ответе: %+v, ждали %+v", created.Circulation, want)
	}
	if byKey := decodeOperation(t, markingGet(importer, circulatePath+"/by-key/k1"), http.StatusOK); !reflect.DeepEqual(byKey.Circulation, want) {
		t.Errorf("details по ключу: %+v, ждали %+v", byKey.Circulation, want)
	}
}

// Акт у передачи клиенту: нет или null — 400 details, неверное поле — 400 с путём к нему, ничего не записано;
// верный — 201, в ответе и по ключу — акт с именем покупателя из базы.
func TestMarkingImporterOperationActHTTP(t *testing.T) {
	repo, id := importerOrder(t)
	repo.files[id].ClientID = new(shipClient)
	importer := as(repo, shipImporter, repository.RoleImporter)
	items := `[{"fileId":{file},"sourceRow":5,"count":2}]`
	decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, withDetails(operationBody(id, "", items))), http.StatusCreated)
	plain := operationBody(id, "k1", items)
	body := withAct(repo, plain)
	before := operationState(repo)
	for name, tc := range map[string]struct{ body, field string }{
		"без details":        {plain, "details"},
		"details null":       {strings.TrimSuffix(plain, "}") + `,"details":null}`, "details"},
		"details — текст":    {strings.TrimSuffix(plain, "}") + `,"details":"x"}`, "items"}, // тело не читается
		"продавец":           {strings.Replace(body, "123456789012", "1234", 1), "details.sellerBin"},
		"тип операции":       {strings.Replace(body, "Реализация", "Возврат", 1), "details.operationType"},
		"номер документа":    {strings.Replace(body, `"paperNumber":""`, `"paperNumber":"`+strings.Repeat("я", 201)+`"`, 1), "details.paperNumber"},
		"дата документа":     {strings.Replace(body, `"paperDate":""`, `"paperDate":"25.12.2026"`, 1), "details.paperDate"},
		"покупатель другой":  {strings.Replace(body, `"clientId":1`, `"clientId":9`, 1), "details.buyers"},
		"ИИН/БИН покупателя": {strings.Replace(body, "987654321098", "9876", 1), "details.buyers.0.bin"},
	} {
		response := markingSend(importer, http.MethodPost, handOverPath, tc.body)
		var out struct {
			Error struct{ Message, Field string } `json:"error"`
		}
		json.Unmarshal(response.Body.Bytes(), &out)
		if response.Code != http.StatusBadRequest || out.Error.Field != tc.field || out.Error.Message == "" {
			t.Errorf("%s: %d %s, ждали 400 и поле %s", name, response.Code, response.Body.String(), tc.field)
		}
	}
	if operationState(repo) != before {
		t.Error("отказ изменил операции")
	}

	want := &marking.HandoverDetails{SellerBin: "123456789012", OperationType: "Реализация",
		Buyers: []marking.HandoverBuyer{{ClientID: shipClient, Name: "Клиент", Bin: "987654321098"}}}
	created := decodeOperation(t, markingSend(importer, http.MethodPost, handOverPath, body), http.StatusCreated)
	if !reflect.DeepEqual(created.Act, want) {
		t.Errorf("акт в ответе: %+v, ждали %+v", created.Act, want)
	}
	if byKey := decodeOperation(t, markingGet(importer, handOverPath+"/by-key/k1"), http.StatusOK); !reflect.DeepEqual(byKey.Act, want) {
		t.Errorf("акт по ключу: %+v, ждали %+v", byKey.Act, want)
	}
}

// Передача строк клиента заказа другому клиенту: ошибки — 400 с полем и текстом без записи; 201 — накладную видит и решает
// покупатель (без названия чужого заказа), клиент заказа — нет, заказ остаётся за ним, покупателю закрыт. На странице
// заказа получателя и число ждущих у него видят клиент заказа, импортёр, модератор и администратор; поставщик и логист —
// ни одного из двух полей, ни до приёмки, ни после.
func TestMarkingHandOverRedirectHTTP(t *testing.T) {
	repo, id := importerOrder(t)
	repo.files[id].ClientID = new(shipClient)
	repo.users[903] = repository.User{ID: 903, Name: "Отключённый", Role: repository.RoleClient, DisabledAt: new(time.Now())}
	repo.users[904] = repository.User{ID: 904, Name: "Без входа", Email: "904@clients.invalid", Role: repository.RoleClient}
	importer, client, buyer := as(repo, shipImporter, repository.RoleImporter), as(repo, shipClient, repository.RoleClient), as(repo, shipStranger, repository.RoleClient)
	items := `[{"fileId":{file},"sourceRow":5,"count":2}]`
	decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, withDetails(operationBody(id, "", items))), http.StatusCreated)
	body := func(buyers string) string {
		return strings.TrimSuffix(operationBody(id, "", items), "}") + `,"details":{"sellerBin":"123456789012","operationType":"Реализация","paperNumber":"","paperDate":"","buyers":[` + buyers + `]}}`
	}
	before := clientState(repo)
	for _, tc := range []struct{ name, buyers, field, message string }{
		{"вместо не клиента заказа", `{"clientId":1,"orderClientId":9,"bin":"987654321001"}`, "details.buyers", "Покупатели в заказах изменились: обновите страницу"},
		{"без orderClientId", `{"clientId":9,"bin":"987654321001"}`, "details.buyers", "Покупатели в заказах изменились: обновите страницу"},
		{"и сам, и другой", `{"clientId":1,"bin":"123456789012"},{"clientId":9,"orderClientId":1,"bin":"987654321001"}`, "details.buyers", "Покупатели в заказах изменились: обновите страницу"},
		{"отключён", `{"clientId":903,"orderClientId":1,"bin":"987654321001"}`, "details.buyers.0.clientId", "Выберите действующего клиента"},
		{"не клиент", `{"clientId":4,"orderClientId":1,"bin":"987654321001"}`, "details.buyers.0.clientId", "Выберите действующего клиента"},
		{"ИИН/БИН", `{"clientId":9,"orderClientId":1,"bin":"98765432100"}`, "details.buyers.0.bin", "ИИН/БИН покупателя — 12 цифр"},
		{"без входа", `{"clientId":904,"orderClientId":1,"bin":"987654321001"}`, "details.buyers", "Клиенту нельзя передать: он отключён или у него нет входа"},
	} {
		response := markingSend(importer, http.MethodPost, handOverPath, body(tc.buyers))
		var out struct {
			Error struct{ Message, Field string } `json:"error"`
		}
		json.Unmarshal(response.Body.Bytes(), &out)
		if response.Code != http.StatusBadRequest || out.Error.Field != tc.field || out.Error.Message != tc.message {
			t.Errorf("%s: %d %s, ждали 400, %s «%s»", tc.name, response.Code, response.Body.String(), tc.field, tc.message)
		}
	}
	if clientState(repo) != before {
		t.Error("отказ изменил операции или накладные")
	}

	created := decodeOperation(t, markingSend(importer, http.MethodPost, handOverPath, body(`{"clientId":9,"orderClientId":1,"name":"подмена","bin":"987654321001"}`)), http.StatusCreated)
	if want := []marking.HandoverBuyer{{ClientID: shipStranger, Name: "Другой клиент", Bin: "987654321001", OrderClientID: shipClient}}; !reflect.DeepEqual(created.Act.Buyers, want) {
		t.Errorf("покупатели в ответе: %+v, ждали %+v", created.Act.Buyers, want)
	}
	for name, server := range map[string]*Server{"покупатель": buyer, "импортёр": importer} {
		if list := clientShipmentList(t, server); len(list) != 1 || list[0].ClientID != shipStranger || list[0].CodeCount != 2 || len(list[0].ItemList) != 1 ||
			list[0].ItemList[0].Name != "Сапоги" || list[0].ItemList[0].FileName != "" {
			t.Errorf("%s, накладные: %+v", name, list)
		}
	}
	if list := clientShipmentList(t, client); len(list) != 0 {
		t.Errorf("клиент заказа видит накладную другому: %+v", list)
	}
	for _, action := range []string{"accept", "reject"} {
		if response := markingSend(client, http.MethodPost, clientShipmentPath(1, action), `{"note":"брак"}`); response.Code != http.StatusNotFound {
			t.Errorf("клиент заказа, %s: %d %s", action, response.Code, response.Body.String())
		}
	}
	if response := markingGet(buyer, markingPath(id)); response.Code != http.StatusNotFound {
		t.Errorf("покупатель открыл чужой заказ: %d", response.Code)
	}
	if got := repo.files[id].ClientID; got == nil || *got != shipClient {
		t.Errorf("клиент заказа: %v", got)
	}
	for name, server := range map[string]*Server{"клиент заказа": client, "импортёр": importer} {
		list := markingList(t, server)
		i := slices.IndexFunc(list, func(file repository.MarkingFileSummary) bool { return file.ID == id })
		if i < 0 || list[i].ClientWaiting != 0 || list[i].CirculatedPart != 1 {
			t.Errorf("%s, список заказов: %+v", name, list)
		}
	}
	for _, row := range importerShipmentList(t, importer)[0].Progress {
		if want := map[int]string{5: "Другой клиент", 6: ""}[row.SourceRow]; row.Recipient != want || row.ClientID != shipClient {
			t.Errorf("progress строки %d: получатель %q, клиент %d", row.SourceRow, row.Recipient, row.ClientID)
		}
	}

	// page — страница заказа каждой роли: waiting — сколько кодов ждут у покупателя, handed — сколько он принял.
	page := func(name string, waiting, handed int) {
		t.Helper()
		for _, tc := range []struct {
			role   string
			id     int64
			author string // роль создателя заказа (сотрудник 1), "" — заказ создал сам id
			sees   bool
		}{
			{repository.RoleClient, shipClient, repository.RoleClient, true},
			{repository.RoleImporter, shipImporter, repository.RoleClient, true},
			{repository.RoleAdmin, 5, repository.RoleClient, true},
			{repository.RoleModerator, 4, "", true},
			{repository.RoleCargo, shipCargo, repository.RoleClient, false},
			{repository.RoleSupplier, shipClient, repository.RoleSupplier, false},
		} {
			owner := repo.users[shipClient]
			repo.files[id].CreatedBy = new(tc.id)
			if tc.author != "" {
				repo.files[id].CreatedBy = new(shipClient)
				repo.users[shipClient] = repository.User{ID: shipClient, Name: owner.Name, Role: tc.author}
			}
			response := markingGet(as(repo, tc.id, tc.role), markingPath(id))
			repo.files[id].CreatedBy, repo.users[shipClient] = new(shipClient), owner
			if response.Code != http.StatusOK {
				t.Errorf("%s, %s: %d %s", name, tc.role, response.Code, response.Body.String())
				continue
			}
			want := repository.MarkingRowCodePath{Shipped: 3, Accepted: 3, Importer: 3, Circulated: 2, ClientWaiting: waiting, Handed: handed}
			if tc.sees {
				want.Recipient, want.OtherWaiting, want.ClientBills = "Другой клиент", waiting, "1"
			}
			if tc.role != repository.RoleClient && tc.role != repository.RoleSupplier {
				want.ImporterBills = "1"
			}
			if got := codePathOf(t, response)["5"]; got != want {
				t.Errorf("%s, %s: %+v, ждали %+v", name, tc.role, got, want)
			}
			for _, secret := range []string{`"recipient"`, `"otherWaiting"`, "Другой клиент"} {
				if !tc.sees && strings.Contains(response.Body.String(), secret) {
					t.Errorf("%s, %s: в ответе есть %s", name, tc.role, secret)
				}
			}
		}
	}
	page("ждут покупателя", 2, 0)
	decodeClientShipment(t, markingSend(buyer, http.MethodPost, clientShipmentPath(1, "accept"), ""))
	page("покупатель принял", 0, 2)
}

// ИИН/БИН для следующего акта: до первой передачи в списке накладных импортёра importerBin нет, clientBin пуст; после —
// оба из акта.
func TestMarkingImporterShipmentsBinsHTTP(t *testing.T) {
	repo, id := importerOrder(t)
	repo.files[id].ClientID = new(shipClient)
	importer := as(repo, shipImporter, repository.RoleImporter)
	items := `[{"fileId":{file},"sourceRow":5,"count":1}]`
	decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, withDetails(operationBody(id, "", items))), http.StatusCreated)
	type shipment struct {
		ImporterBin *string `json:"importerBin"`
		Progress    []struct {
			SourceRow int    `json:"sourceRow"`
			ClientID  int64  `json:"clientId"`
			ClientBin string `json:"clientBin"`
		} `json:"progress"`
	}
	list := func() shipment {
		t.Helper()
		response := markingGet(importer, "/api/marking/importer-shipments")
		var body struct{ Shipments []shipment }
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || response.Code != http.StatusOK || len(body.Shipments) != 1 || len(body.Shipments[0].Progress) != 2 {
			t.Fatalf("список: %d %s", response.Code, response.Body.String())
		}
		return body.Shipments[0]
	}

	got := list()
	if got.ImporterBin != nil {
		t.Errorf("importerBin до передачи: %q", *got.ImporterBin)
	}
	for _, row := range got.Progress {
		if row.ClientID != shipClient || row.ClientBin != "" {
			t.Errorf("progress до передачи: %+v", row)
		}
	}

	decodeOperation(t, markingSend(importer, http.MethodPost, handOverPath, withAct(repo, operationBody(id, "", items))), http.StatusCreated)
	got = list()
	if got.ImporterBin == nil || *got.ImporterBin != "123456789012" {
		t.Errorf("importerBin после передачи: %v", got.ImporterBin)
	}
	for _, row := range got.Progress { // ИИН/БИН — клиента, поэтому и у строки 6, которую не передавали
		if row.ClientID != shipClient || row.ClientBin != "987654321098" {
			t.Errorf("progress после передачи: %+v", row)
		}
	}
}
