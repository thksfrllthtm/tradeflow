package httpapi

import (
	"cmp"
	"context"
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
)

// Склад карго и передачи импортёру — в памяти, как SQL marking_importer_shipments.go.

// atCargo — код у карго cargoID: в принятой им передаче клиента.
func (r *markingRepository) atCargo(code string, cargoID int64) bool {
	id := r.shipped[code]
	return id != 0 && r.shipments[id-1].CargoID == cargoID && r.shipments[id-1].Status == repository.MarkingShipmentAccepted
}

// MarkingCargoStock — как SQL репозитория: коды принятых карго передач клиентов по заказу и строке — у карго,
// отправлены импортёру, у импортёра; новые заказы сверху, внутри — по строке.
func (r *markingRepository) MarkingCargoStock(_ context.Context, cargoID int64) ([]repository.MarkingCargoStockRow, error) {
	counts := map[[2]int64]*repository.MarkingCargoStockRow{}
	for _, code := range r.codes {
		if !r.atCargo(code.Code, cargoID) {
			continue
		}
		file := r.files[code.FileID]
		k := [2]int64{code.FileID, int64(code.SourceRow)}
		row := counts[k]
		if row == nil {
			row = &repository.MarkingCargoStockRow{FileID: file.ID, FileName: file.Name, FileCreatedAt: file.CreatedAt, SourceRow: code.SourceRow,
				ClientName: r.userName(file.CreatedBy)}
			counts[k] = row
		}
		switch id := r.importerShipped[code.Code]; {
		case id == 0:
			row.AtCargo++
		case r.importerShipments[id-1].Status == repository.MarkingShipmentSent:
			row.Sent++
		case r.importerShipments[id-1].Status == repository.MarkingShipmentAccepted:
			row.Accepted++
		}
	}
	rows := []repository.MarkingCargoStockRow{}
	for _, row := range counts {
		rows = append(rows, *row)
	}
	slices.SortFunc(rows, func(a, b repository.MarkingCargoStockRow) int {
		return cmp.Or(cmp.Compare(b.FileID, a.FileID), cmp.Compare(a.SourceRow, b.SourceRow))
	})
	return rows, nil
}

// MarkingImporters — как SQL репозитория: действующие импортёры по имени (или email).
func (r *markingRepository) MarkingImporters(context.Context) ([]repository.MarkingImporter, error) {
	importers := []repository.MarkingImporter{}
	for _, id := range slices.Sorted(maps.Keys(r.users)) {
		if user := r.users[id]; user.Role == repository.RoleImporter && user.DisabledAt == nil {
			importers = append(importers, repository.MarkingImporter{ID: id, Name: r.userName(&id)})
		}
	}
	slices.SortStableFunc(importers, func(a, b repository.MarkingImporter) int { return strings.Compare(a.Name, b.Name) })
	return importers, nil
}

// CreateMarkingImporterShipment — как транзакция репозитория: импортёр не действующий — ErrMarkingImporterGone, ключ
// занят — ErrMarkingShipmentKeyTaken; каждой позиции — count самых ранних кодов строки у карго без передачи
// импортёру; не хватает — *MarkingStockShortError, ничего не записано.
func (r *markingRepository) CreateMarkingImporterShipment(_ context.Context, cargoID, importerID int64, requestKey string, items []repository.MarkingShipmentItem) (int64, error) {
	if importer, ok := r.users[importerID]; !ok || importer.Role != repository.RoleImporter || importer.DisabledAt != nil {
		return 0, repository.ErrMarkingImporterGone
	}
	if requestKey != "" {
		if _, err := r.MarkingImporterShipmentByKey(context.Background(), cargoID, requestKey); err == nil {
			return 0, repository.ErrMarkingShipmentKeyTaken
		}
	}
	var picked []string
	var short []repository.MarkingStockShort
	total := 0
	for _, item := range items {
		var free []string
		for _, code := range r.codes {
			if code.FileID == item.FileID && code.SourceRow == item.SourceRow && r.atCargo(code.Code, cargoID) && r.importerShipped[code.Code] == 0 &&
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
	id := int64(len(r.importerShipments) + 1)
	if r.importerShipped == nil {
		r.importerShipped = map[string]int64{}
	}
	for _, code := range picked {
		r.importerShipped[code] = id
	}
	shipment := repository.MarkingImporterShipment{ID: id, Status: repository.MarkingShipmentSent, CargoID: cargoID, ImporterID: importerID,
		CodeCount: total, CreatedAt: time.Now(), Items: encoded}
	if requestKey != "" {
		shipment.RequestKey = &requestKey
	}
	r.importerShipments = append(r.importerShipments, shipment)
	return id, nil
}

// importerShipment — передача импортёру id с именами карго и импортёра.
func (r *markingRepository) importerShipment(id int64) (repository.MarkingImporterShipment, bool) {
	if id < 1 || id > int64(len(r.importerShipments)) {
		return repository.MarkingImporterShipment{}, false
	}
	out := r.importerShipments[id-1]
	out.CargoName, out.ImporterName = r.userName(&out.CargoID), r.userName(&out.ImporterID)
	return out, true
}

func (r *markingRepository) MarkingImporterShipmentByKey(_ context.Context, cargoID int64, key string) (repository.MarkingImporterShipment, error) {
	for _, stored := range r.importerShipments {
		if stored.CargoID == cargoID && stored.RequestKey != nil && *stored.RequestKey == key {
			shipment, _ := r.importerShipment(stored.ID)
			return shipment, nil
		}
	}
	return repository.MarkingImporterShipment{}, repository.ErrNotFound
}

func (r *markingRepository) MarkingImporterShipments(_ context.Context, userID int64, importer bool) ([]repository.MarkingImporterShipment, error) {
	shipments := []repository.MarkingImporterShipment{}
	for i := len(r.importerShipments); i > 0; i-- {
		shipment, _ := r.importerShipment(int64(i))
		if !importer && shipment.CargoID == userID || importer && shipment.ImporterID == userID {
			shipments = append(shipments, shipment)
		}
	}
	return shipments, nil
}

func (r *markingRepository) MarkingImporterShipment(_ context.Context, id int64) (repository.MarkingImporterShipment, error) {
	if shipment, ok := r.importerShipment(id); ok {
		return shipment, nil
	}
	return repository.MarkingImporterShipment{}, repository.ErrNotFound
}

// decideImporter — как decideMarkingImporterShipment: только адресованная импортёру и ждущая приёмки.
func (r *markingRepository) decideImporter(id, importerID int64, status, note string) error {
	shipment, ok := r.importerShipment(id)
	if !ok || shipment.ImporterID != importerID {
		return repository.ErrNotFound
	}
	if shipment.Status != repository.MarkingShipmentSent {
		return repository.ErrMarkingShipmentDecided
	}
	now := time.Now()
	stored := &r.importerShipments[id-1]
	stored.Status, stored.Note, stored.DecidedAt = status, note, &now
	return nil
}

func (r *markingRepository) AcceptMarkingImporterShipment(_ context.Context, id, importerID int64) error {
	return r.decideImporter(id, importerID, repository.MarkingShipmentAccepted, "")
}

// RejectMarkingImporterShipment — как транзакция репозитория: отклонённая возвращает коды карго.
func (r *markingRepository) RejectMarkingImporterShipment(_ context.Context, id, importerID int64, note string) error {
	if err := r.decideImporter(id, importerID, repository.MarkingShipmentRejected, note); err != nil {
		return err
	}
	maps.DeleteFunc(r.importerShipped, func(_ string, shipment int64) bool { return shipment == id })
	return nil
}

// importerShipmentKeys, cargoStockKeys — ключи ответов по контракту.
var (
	importerShipmentKeys = []string{"cargoDeleted", "cargoId", "cargoName", "codeCount", "createdAt", "decidedAt", "id", "importerDeleted", "importerId",
		"importerName", "items", "note", "rejectedBySystem", "status"}
	cargoStockKeys = []string{"accepted", "article", "atCargo", "clientName", "fileCreatedAt", "fileId", "fileName", "name", "sent", "sizes", "sourceRow"}
)

const (
	shipImporter  = int64(2) // «Иван»
	shipImporter2 = int64(3) // petr@test
)

// cargoOrder — shipmentOrder, клиент 1 отправил карго 6 строку 5 (3 кода из 6) и строку 6 (2 из 4), карго принял.
func cargoOrder(t *testing.T) (*markingRepository, int64) {
	t.Helper()
	repo, id := shipmentOrder(t)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":3},{"fileId":{file},"sourceRow":6,"count":2}]`)
	decodeShipment(t, markingSend(as(repo, shipCargo, repository.RoleCargo), http.MethodPost, shipmentPath(1, "accept"), ""), http.StatusOK)
	return repo, id
}

// importerBody — тело отправки импортёру importer: items — как в shipBody.
func importerBody(importer, file int64, items string) string {
	return fmt.Sprintf(`{"importerId":%d,"items":%s}`, importer, strings.ReplaceAll(items, "{file}", strconv.FormatInt(file, 10)))
}

func importerShipmentPath(id int64, action string) string {
	return "/api/marking/importer-shipments/" + strconv.FormatInt(id, 10) + "/" + action
}

type importerShipmentResponse struct {
	repository.MarkingImporterShipment
	ItemList []repository.MarkingShipmentItem `json:"items"`
}

// decodeImporterShipment — ответ «передача импортёру» с кодом code: ключи — importerShipmentKeys, позиций —
// shipmentItemKeys.
func decodeImporterShipment(t *testing.T, response *httptest.ResponseRecorder, code int) importerShipmentResponse {
	t.Helper()
	if response.Code != code {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	return decodeImporterShipmentJSON(t, response.Body.Bytes())
}

func decodeImporterShipmentJSON(t *testing.T, raw []byte) importerShipmentResponse {
	t.Helper()
	if keys := jsonKeys(t, raw); !slices.Equal(keys, importerShipmentKeys) {
		t.Errorf("ключи передачи импортёру %v", keys)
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
	var out importerShipmentResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("%v: %s", err, raw)
	}
	return out
}

// shipToImporter — карго 6 отправляет импортёру importer позиции items; ответ — 201, id передачи.
func shipToImporter(t *testing.T, repo *markingRepository, id, importer int64, items string) int64 {
	t.Helper()
	response := markingSend(as(repo, shipCargo, repository.RoleCargo), http.MethodPost, "/api/marking/importer-shipments", importerBody(importer, id, items))
	return decodeImporterShipment(t, response, http.StatusCreated).ID
}

// importerShipmentList — GET /api/marking/importer-shipments от server: 200, передачи по контракту.
func importerShipmentList(t *testing.T, server *Server) []importerShipmentResponse {
	t.Helper()
	response := markingGet(server, "/api/marking/importer-shipments")
	var body struct {
		Shipments []json.RawMessage `json:"shipments"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &body) != nil || body.Shipments == nil {
		t.Fatalf("список передач импортёру: %d %s", response.Code, response.Body.String())
	}
	out := []importerShipmentResponse{}
	for _, raw := range body.Shipments {
		out = append(out, decodeImporterShipmentJSON(t, raw))
	}
	return out
}

// cargoStock — склад карго cargo по строкам: [у карго, отправлены, у импортёра]; ключи строк — cargoStockKeys.
func cargoStock(t *testing.T, repo *markingRepository, cargo int64) map[int][3]int {
	t.Helper()
	response := markingGet(as(repo, cargo, repository.RoleCargo), "/api/marking/cargo-stock")
	var body struct {
		Rows []json.RawMessage `json:"rows"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &body) != nil || body.Rows == nil {
		t.Fatalf("склад карго: %d %s", response.Code, response.Body.String())
	}
	out := map[int][3]int{}
	for _, raw := range body.Rows {
		if keys := jsonKeys(t, raw); !slices.Equal(keys, cargoStockKeys) {
			t.Errorf("ключи строки склада карго %v", keys)
		}
		var row repository.MarkingCargoStockRow
		json.Unmarshal(raw, &row)
		out[row.SourceRow] = [3]int{row.AtCargo, row.Sent, row.Accepted}
	}
	return out
}

// importerState — снимок передач импортёрам и пометок кодов: запрос без права ничего не меняет.
func importerState(repo *markingRepository) string {
	encoded, _ := json.Marshal(struct {
		S []repository.MarkingImporterShipment
		C map[string]int64
	}{repo.importerShipments, repo.importerShipped})
	return string(encoded)
}

// Права на 7 маршрутов склада карго и передач импортёру: карго — склад, импортёры, отправка, по ключу (ключа нет —
// 404) и список; импортёру — список, принять, отклонить; клиенту, модератору, администратору и инвойсеру — 403,
// данные не меняются; без входа — 401.
func TestMarkingImporterShipmentRoutesAccess(t *testing.T) {
	routes := []struct {
		method, path, body string
		allowed            []string
		code               int
	}{
		{http.MethodGet, "/api/marking/cargo-stock", "", []string{repository.RoleCargo}, http.StatusOK},
		{http.MethodGet, "/api/marking/importers", "", []string{repository.RoleCargo}, http.StatusOK},
		{http.MethodPost, "/api/marking/importer-shipments", `[{"fileId":{file},"sourceRow":6,"count":1}]`, []string{repository.RoleCargo}, http.StatusCreated},
		{http.MethodGet, "/api/marking/importer-shipments/by-key/missing", "", []string{repository.RoleCargo}, http.StatusNotFound},
		{http.MethodGet, "/api/marking/importer-shipments", "", []string{repository.RoleCargo, repository.RoleImporter}, http.StatusOK},
		{http.MethodPost, importerShipmentPath(1, "accept"), "", []string{repository.RoleImporter}, http.StatusOK},
		{http.MethodPost, importerShipmentPath(1, "reject"), `{"note":"брак"}`, []string{repository.RoleImporter}, http.StatusOK},
	}
	users := map[string]int64{repository.RoleClient: shipClient, repository.RoleCargo: shipCargo, repository.RoleImporter: shipImporter,
		repository.RoleModerator: 4, repository.RoleAdmin: 5, repository.RoleInvoicer: 10}
	for _, route := range routes {
		for role, user := range users {
			repo, id := cargoOrder(t)
			shipToImporter(t, repo, id, shipImporter, `[{"fileId":{file},"sourceRow":5,"count":1}]`)
			body := route.body
			if route.method == http.MethodPost && route.path == "/api/marking/importer-shipments" {
				body = importerBody(shipImporter, id, route.body)
			}
			before := importerState(repo)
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
			if importerState(repo) != before {
				t.Errorf("%s %s %s: изменены передачи", role, route.method, route.path)
			}
		}
		repo, id := cargoOrder(t)
		before := importerState(repo)
		request := httptest.NewRequest(route.method, route.path, strings.NewReader(importerBody(shipImporter, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`)))
		if response := serveMarking(as(repo, shipCargo, repository.RoleCargo), false, request); response.Code != http.StatusUnauthorized || importerState(repo) != before {
			t.Errorf("без входа %s %s: %d", route.method, route.path, response.Code)
		}
	}
	for path, want := range map[string]bool{"/api/marking/cargo-stock": true, "/api/marking/importers": true, "/api/marking/importer-shipments": true,
		"/api/marking/importer-shipments/:id/accept": true, "/api/marking/importersX": false, "/api/marking/importer": false} {
		if got := sectionAllowed(repository.User{Role: repository.RoleCargo}, http.MethodGet, path); got != want {
			t.Errorf("sectionAllowed(cargo, %s) = %v, ожидалось %v", path, got, want)
		}
	}
}

// Путь кодов: карго отправляет часть кодов строки импортёру (снимок — со склада карго), склад карго — у карго,
// отправлены, у импортёра; импортёр принимает; вторую передачу отклоняет с причиной — коды снова у карго; без причины
// — 400; решённая — 409. Повтор с тем же ключом — 200 и та же передача, по ключу — она же. Не импортёр — 400, count 0
// — 400, кодов у карго меньше — 409 с short, ничего не записано.
func TestMarkingImporterShipmentFlow(t *testing.T) {
	repo, id := cargoOrder(t)
	cargo, importer := as(repo, shipCargo, repository.RoleCargo), as(repo, shipImporter, repository.RoleImporter)
	if got := cargoStock(t, repo, shipCargo); !maps.Equal(got, map[int][3]int{5: {3, 0, 0}, 6: {2, 0, 0}}) {
		t.Errorf("склад карго до отправки: %v", got)
	}
	response := markingGet(cargo, "/api/marking/importers")
	if response.Code != http.StatusOK || response.Body.String() != `{"importers":[{"id":3,"name":"petr@test"},{"id":2,"name":"Иван"}]}` {
		t.Errorf("импортёры: %d %s", response.Code, response.Body.String())
	}

	body := `{"importerId":2,"requestKey":"k1","items":[{"fileId":` + strconv.FormatInt(id, 10) + `,"sourceRow":5,"count":2,"name":"подмена"}]}`
	first := decodeImporterShipment(t, markingSend(cargo, http.MethodPost, "/api/marking/importer-shipments", body), http.StatusCreated)
	if first.Status != repository.MarkingShipmentSent || first.CodeCount != 2 || first.CargoID != shipCargo || first.CargoName != "Карго Восток" ||
		first.ImporterID != shipImporter || first.ImporterName != "Иван" || len(first.ItemList) != 1 ||
		first.ItemList[0] != (repository.MarkingShipmentItem{FileID: id, FileName: "заказ.xlsx", SourceRow: 5, Name: "Сапоги", Article: "A5", Sizes: "36-2, 37-4", Count: 2}) {
		t.Errorf("передача импортёру: %+v", first)
	}
	if again := decodeImporterShipment(t, markingSend(cargo, http.MethodPost, "/api/marking/importer-shipments", body), http.StatusOK); again.ID != first.ID {
		t.Errorf("повтор по ключу: %+v", again)
	}
	if byKey := decodeImporterShipment(t, markingGet(cargo, "/api/marking/importer-shipments/by-key/k1"), http.StatusOK); byKey.ID != first.ID {
		t.Errorf("по ключу: %+v", byKey)
	}
	if response := markingSend(cargo, http.MethodPost, "/api/marking/importer-shipments", strings.Replace(body, `"count":2`, `"count":1`, 1)); response.Code != http.StatusConflict {
		t.Errorf("тот же ключ, другой состав: %d %s", response.Code, response.Body.String())
	}
	if got := cargoStock(t, repo, shipCargo); !maps.Equal(got, map[int][3]int{5: {1, 2, 0}, 6: {2, 0, 0}}) {
		t.Errorf("склад карго после отправки: %v", got)
	}

	before := importerState(repo)
	for name, tc := range map[string]struct {
		body string
		code int
	}{
		"получатель — карго":    {importerBody(shipCargo2, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`), http.StatusBadRequest},
		"получатель — клиент":   {importerBody(shipClient, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`), http.StatusBadRequest},
		"без позиций":           {importerBody(shipImporter, id, `[]`), http.StatusBadRequest},
		"count 0":               {importerBody(shipImporter, id, `[{"fileId":{file},"sourceRow":5,"count":0}]`), http.StatusBadRequest},
		"строка дважды":         {importerBody(shipImporter, id, `[{"fileId":{file},"sourceRow":6,"count":1},{"fileId":{file},"sourceRow":6,"count":1}]`), http.StatusBadRequest},
		"больше, чем у карго":   {importerBody(shipImporter, id, `[{"fileId":{file},"sourceRow":5,"count":2},{"fileId":{file},"sourceRow":6,"count":1}]`), http.StatusConflict},
		"строка не у карго (7)": {importerBody(shipImporter, id, `[{"fileId":{file},"sourceRow":7,"count":1}]`), http.StatusConflict},
		"неверный ключ запроса": {`{"importerId":2,"requestKey":"плохой","items":[]}`, http.StatusBadRequest},
		"не читается":           {`{"importerId":"2"}`, http.StatusBadRequest},
	} {
		response := markingSend(cargo, http.MethodPost, "/api/marking/importer-shipments", tc.body)
		if response.Code != tc.code || importerState(repo) != before {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
	response = markingSend(cargo, http.MethodPost, "/api/marking/importer-shipments", importerBody(shipImporter, id, `[{"fileId":{file},"sourceRow":5,"count":2},{"fileId":{file},"sourceRow":6,"count":1}]`))
	if want := fmt.Sprintf(`"short":[{"fileId":%d,"sourceRow":5,"stock":1}]`, id); !strings.Contains(response.Body.String(), want) {
		t.Errorf("нехватка: %s, ждали %s", response.Body.String(), want)
	}

	accepted := decodeImporterShipment(t, markingSend(importer, http.MethodPost, importerShipmentPath(first.ID, "accept"), ""), http.StatusOK)
	if accepted.Status != repository.MarkingShipmentAccepted || accepted.DecidedAt == nil {
		t.Errorf("принятая: %+v", accepted)
	}
	if response := markingSend(importer, http.MethodPost, importerShipmentPath(first.ID, "reject"), `{"note":"поздно"}`); response.Code != http.StatusConflict {
		t.Errorf("отклонение принятой: %d %s", response.Code, response.Body.String())
	}
	if got := cargoStock(t, repo, shipCargo); !maps.Equal(got, map[int][3]int{5: {1, 0, 2}, 6: {2, 0, 0}}) {
		t.Errorf("склад карго после приёмки: %v", got)
	}

	second := shipToImporter(t, repo, id, shipImporter, `[{"fileId":{file},"sourceRow":6,"count":2},{"fileId":{file},"sourceRow":5,"count":1}]`)
	if got := cargoStock(t, repo, shipCargo); !maps.Equal(got, map[int][3]int{5: {0, 1, 2}, 6: {0, 2, 0}}) {
		t.Errorf("склад карго после второй: %v", got)
	}
	for _, note := range []string{`{"note":"  "}`, `{"note":"` + strings.Repeat("я", 501) + `"}`} {
		if response := markingSend(importer, http.MethodPost, importerShipmentPath(second, "reject"), note); response.Code != http.StatusBadRequest {
			t.Errorf("причина %.20s: %d %s", note, response.Code, response.Body.String())
		}
	}
	rejected := decodeImporterShipment(t, markingSend(importer, http.MethodPost, importerShipmentPath(second, "reject"), `{"note":" брак "}`), http.StatusOK)
	if rejected.Status != repository.MarkingShipmentRejected || rejected.Note != "брак" || rejected.RejectedBySystem || len(rejected.ItemList) != 2 {
		t.Errorf("отклонённая: %+v", rejected)
	}
	if got := cargoStock(t, repo, shipCargo); !maps.Equal(got, map[int][3]int{5: {1, 0, 2}, 6: {2, 0, 0}}) {
		t.Errorf("склад карго после отклонения: %v", got)
	}
	// Склад клиента не меняется: коды у карго и дальше — «у карго».
	if got := stockCounts(t, repo); got[5] != [3]int{3, 0, 3} || got[6] != [3]int{2, 0, 2} {
		t.Errorf("склад клиента: %v", got)
	}
	for name, server := range map[string]*Server{"карго": cargo, "импортёр": importer} {
		if list := importerShipmentList(t, server); len(list) != 2 || list[0].ID != second || list[1].ID != first.ID {
			t.Errorf("%s, список: %+v", name, list)
		}
	}
}

// Чужое: другой импортёр не принимает и не отклоняет передачу, адресованную первому, — 404, передача не тронута, в
// его списке пусто; другой карго не видит чужих передач и склада и не отправляет чужие коды — 409 short.
func TestMarkingImporterShipmentsForeign(t *testing.T) {
	repo, id := cargoOrder(t)
	shipToImporter(t, repo, id, shipImporter, `[{"fileId":{file},"sourceRow":5,"count":1}]`)
	other := as(repo, shipImporter2, repository.RoleImporter)
	for _, tc := range []struct{ path, body string }{
		{importerShipmentPath(1, "accept"), ""},
		{importerShipmentPath(1, "reject"), `{"note":"не моё"}`},
		{importerShipmentPath(99, "accept"), ""},
	} {
		before := importerState(repo)
		if response := markingSend(other, http.MethodPost, tc.path, tc.body); response.Code != http.StatusNotFound ||
			!strings.Contains(response.Body.String(), "Передача не найдена") || importerState(repo) != before {
			t.Errorf("чужой импортёр %s: %d %s", tc.path, response.Code, response.Body.String())
		}
	}
	if response := markingSend(other, http.MethodPost, "/api/marking/importer-shipments/x/accept", ""); response.Code != http.StatusBadRequest {
		t.Errorf("id не число: %d %s", response.Code, response.Body.String())
	}
	if list := importerShipmentList(t, other); len(list) != 0 {
		t.Errorf("чужой импортёр видит передачи: %+v", list)
	}
	otherCargo := as(repo, shipCargo2, repository.RoleCargo)
	if list := importerShipmentList(t, otherCargo); len(list) != 0 {
		t.Errorf("чужой карго видит передачи: %+v", list)
	}
	if got := cargoStock(t, repo, shipCargo2); len(got) != 0 {
		t.Errorf("чужой карго видит склад: %v", got)
	}
	before := importerState(repo)
	response := markingSend(otherCargo, http.MethodPost, "/api/marking/importer-shipments", importerBody(shipImporter, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`))
	if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), `"stock":0`) || importerState(repo) != before {
		t.Errorf("чужой карго отправляет чужие коды: %d %s", response.Code, response.Body.String())
	}
	// Карго не принимает передачу импортёру, импортёр не отправляет.
	if response := markingSend(as(repo, shipCargo, repository.RoleCargo), http.MethodPost, importerShipmentPath(1, "accept"), ""); response.Code != http.StatusForbidden {
		t.Errorf("карго принимает: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(as(repo, shipImporter, repository.RoleImporter), http.MethodPost, "/api/marking/importer-shipments",
		importerBody(shipImporter, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`)); response.Code != http.StatusForbidden {
		t.Errorf("импортёр отправляет: %d %s", response.Code, response.Body.String())
	}
}
