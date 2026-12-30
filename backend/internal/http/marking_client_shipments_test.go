package httpapi

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// Накладные импортёра клиенту — в памяти, как SQL marking_client_shipments.go.

// waitsClient — код в накладной клиенту, ещё ждущей приёмки.
func (r *markingRepository) waitsClient(code string) bool {
	id := r.clientShipped[code]
	return id != 0 && r.clientShipments[id-1].Status == repository.MarkingShipmentSent
}

// otherRecipient — имя получателя накладной клиенту с кодом c, если это не клиент заказа; иначе "".
func (r *markingRepository) otherRecipient(c repository.MarkingCode) string {
	k := r.clientShipped[c.Code]
	if k == 0 {
		return ""
	}
	to, client := r.clientShipments[k-1].ClientID, r.files[c.FileID].ClientID
	if client != nil && *client == to {
		return ""
	}
	return r.userName(&to)
}

// addName — name в списке имён через «, » без повторов, по алфавиту; "" — без изменений.
func addName(names, name string) string {
	if name == "" {
		return names
	}
	list := []string{name}
	if names != "" {
		list = append(list, strings.Split(names, ", ")...)
	}
	slices.Sort(list)
	return strings.Join(slices.Compact(list), ", ")
}

// shipToClients — накладные операции operation: по одной на получателя заказов items (клиент заказа или покупатель вместо
// него по redirect), который входит сам, с кодами picked; у позиций заказа другого клиента названия заказа нет.
func (r *markingRepository) shipToClients(operation repository.MarkingImporterOperation, items []repository.MarkingShipmentItem, picked []string, redirect map[int64]int64) error {
	byClient, recipients := map[int64][]repository.MarkingShipmentItem{}, map[int64]int64{}
	for _, item := range items {
		if id := r.files[item.FileID].ClientID; id != nil {
			to, other := redirect[*id]
			if other {
				item.FileName = ""
			} else {
				to = *id
			}
			if r.role(&to) == repository.RoleClient && !r.userNoLogin(to) {
				byClient[to] = append(byClient[to], item)
				recipients[item.FileID] = to
			}
		}
	}
	for _, client := range slices.Sorted(maps.Keys(byClient)) {
		shipment := repository.MarkingClientShipment{ID: int64(len(r.clientShipments) + 1), OperationID: operation.ID, Status: repository.MarkingShipmentSent,
			ImporterID: operation.ImporterID, ClientID: client, CreatedAt: time.Now()}
		for _, item := range byClient[client] {
			shipment.CodeCount += item.Count
		}
		encoded, err := json.Marshal(byClient[client])
		if err != nil {
			return err
		}
		shipment.Items = encoded
		r.clientShipments = append(r.clientShipments, shipment)
		if r.clientShipped == nil {
			r.clientShipped = map[string]int64{}
		}
		for _, code := range r.codes {
			if slices.Contains(picked, code.Code) && recipients[code.FileID] == client {
				r.clientShipped[code.Code] = shipment.ID
			}
		}
	}
	return nil
}

func (r *markingRepository) MarkingClientShipment(_ context.Context, id int64) (repository.MarkingClientShipment, error) {
	if id < 1 || id > int64(len(r.clientShipments)) || r.clientShipments[id-1].ID == 0 { // ID 0 — отозвана
		return repository.MarkingClientShipment{}, repository.ErrNotFound
	}
	out := r.clientShipments[id-1]
	out.ImporterName, out.ClientName = r.userName(&out.ImporterID), r.userName(&out.ClientID)
	out.Undoable = out.Status == repository.MarkingShipmentAccepted && r.clientUndoRefused(out) == nil
	if out.OperationID != 0 { // накладная логистики — из операции передачи
		var items []repository.MarkingOperationItem
		if err := json.Unmarshal(r.importerOperations[out.OperationID-1].Items, &items); err != nil {
			return out, err
		}
		out.ImporterShipmentID = items[0].ImporterShipmentID
	}
	return out, nil
}

func (r *markingRepository) MarkingClientShipments(ctx context.Context, userID int64, importer bool) ([]repository.MarkingClientShipment, error) {
	shipments := []repository.MarkingClientShipment{}
	for i := len(r.clientShipments); i > 0; i-- {
		shipment, err := r.MarkingClientShipment(ctx, int64(i))
		if err == nil && (importer && shipment.ImporterID == userID || !importer && shipment.ClientID == userID) {
			shipments = append(shipments, shipment)
		}
	}
	return shipments, nil
}

func (r *markingRepository) MarkingClientShipmentCodes(_ context.Context, id int64) ([]repository.MarkingCode, error) {
	codes := []repository.MarkingCode{}
	for _, code := range r.codes {
		if r.clientShipped[code.Code] == id {
			codes = append(codes, code)
		}
	}
	slices.SortStableFunc(codes, func(a, b repository.MarkingCode) int {
		return cmp.Or(cmp.Compare(a.FileID, b.FileID), cmp.Compare(a.SourceRow, b.SourceRow))
	})
	return codes, nil
}

// waitingClient — ждущая накладная id с проверками lockMarkingClientShipment: own — чья она.
func (r *markingRepository) waitingClient(id int64, count int, own func(repository.MarkingClientShipment) bool) (*repository.MarkingClientShipment, error) {
	shipment, err := r.MarkingClientShipment(context.Background(), id)
	switch {
	case err != nil:
		return nil, err
	case !own(shipment):
		return nil, repository.ErrNotFound
	case shipment.Status != repository.MarkingShipmentSent:
		return nil, repository.ErrMarkingShipmentDecided
	case count > 0 && count != shipment.CodeCount:
		return nil, repository.ErrMarkingShipmentRowChanged
	}
	return &r.clientShipments[id-1], nil
}

// clientCodesBack — коды снова у импортёра в обороте.
func (r *markingRepository) clientCodesBack(codes ...string) {
	for _, code := range codes {
		delete(r.clientShipped, code)
		delete(r.handed, code)
	}
}

func (r *markingRepository) clientCodes(id int64) []string {
	var out []string
	for code, shipment := range r.clientShipped {
		if shipment == id {
			out = append(out, code)
		}
	}
	return out
}

func (r *markingRepository) AcceptMarkingClientShipment(_ context.Context, id, clientID int64, count int, missing []repository.MarkingShipmentMissing, note string) error {
	stored, err := r.waitingClient(id, count, func(s repository.MarkingClientShipment) bool { return s.ClientID == clientID })
	if err != nil {
		return err
	}
	now := time.Now()
	stored.Status, stored.DecidedAt = repository.MarkingShipmentAccepted, &now
	if len(missing) == 0 {
		return nil
	}
	var items []repository.MarkingShipmentItem
	if err := json.Unmarshal(stored.Items, &items); err != nil {
		return err
	}
	for i := range items {
		item := &items[i]
		item.Status, item.DecidedAt = repository.MarkingShipmentAccepted, &now
		for _, m := range missing {
			if m.FileID != item.FileID || m.SourceRow != item.SourceRow {
				continue
			}
			item.Note = note
			if len(m.Codes) >= item.Count {
				item.Status = repository.MarkingShipmentRejected
			} else {
				item.Missing, item.MissingBoxes = len(m.Codes), m.Boxes
			}
			r.clientCodesBack(m.Codes...)
		}
	}
	stored.Items, err = json.Marshal(items)
	return err
}

func (r *markingRepository) RejectMarkingClientShipment(_ context.Context, id, clientID int64, count int, note string) error {
	stored, err := r.waitingClient(id, count, func(s repository.MarkingClientShipment) bool { return s.ClientID == clientID })
	if err != nil {
		return err
	}
	now := time.Now()
	stored.Status, stored.Note, stored.DecidedAt = repository.MarkingShipmentRejected, note, &now
	r.clientCodesBack(r.clientCodes(id)...)
	return nil
}

// clientUndoRefused — почему приёмку накладной не отменить (nil — можно), как UndoMarkingClientShipment.
func (r *markingRepository) clientUndoRefused(shipment repository.MarkingClientShipment) error {
	var items []repository.MarkingShipmentItem
	if err := json.Unmarshal(shipment.Items, &items); err != nil {
		return err
	}
	switch {
	case shipment.Status != repository.MarkingShipmentAccepted:
		return repository.ErrMarkingShipmentNotAccepted
	case shipment.ImporterDeleted || r.role(&shipment.ImporterID) != repository.RoleImporter:
		return repository.ErrMarkingImporterGone
	case slices.ContainsFunc(items, func(item repository.MarkingShipmentItem) bool { return !item.Waiting() }):
		return repository.ErrMarkingShipmentPartial
	}
	return nil
}

func (r *markingRepository) UndoMarkingClientShipment(ctx context.Context, id, clientID int64) error {
	shipment, err := r.MarkingClientShipment(ctx, id)
	if err == nil && shipment.ClientID != clientID {
		err = repository.ErrNotFound
	}
	if err == nil {
		err = r.clientUndoRefused(shipment)
	}
	if err == nil {
		r.clientShipments[id-1].Status, r.clientShipments[id-1].DecidedAt = repository.MarkingShipmentSent, nil
	}
	return err
}

func (r *markingRepository) RecallMarkingClientShipment(_ context.Context, id, importerID int64) error {
	stored, err := r.waitingClient(id, 0, func(s repository.MarkingClientShipment) bool { return s.ImporterID == importerID })
	if err != nil {
		return err
	}
	r.clientCodesBack(r.clientCodes(id)...)
	*stored = repository.MarkingClientShipment{Items: repository.JSON("[]")}
	return nil
}

// clientShipmentKeys — ключи накладной клиенту по контракту.
var clientShipmentKeys = []string{"clientDeleted", "clientId", "clientName", "codeCount", "createdAt", "decidedAt", "id", "importerDeleted", "importerId",
	"importerName", "items", "note", "rejectedBySystem", "status", "undoable"}

const clientShipmentsPath = "/api/marking/client-shipments"

func clientShipmentPath(id int64, action string) string {
	return clientShipmentsPath + "/" + strconv.FormatInt(id, 10) + "/" + action
}

type clientShipmentResponse struct {
	repository.MarkingClientShipment
	ItemList []repository.MarkingShipmentItem `json:"items"`
}

func decodeClientShipmentJSON(t *testing.T, raw []byte) clientShipmentResponse {
	t.Helper()
	if keys := jsonKeys(t, raw); !slices.Equal(keys, clientShipmentKeys) {
		t.Errorf("ключи накладной клиенту %v", keys)
	}
	var out clientShipmentResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("%v: %s", err, raw)
	}
	return out
}

func decodeClientShipment(t *testing.T, response *httptest.ResponseRecorder) clientShipmentResponse {
	t.Helper()
	if response.Code != http.StatusOK {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	return decodeClientShipmentJSON(t, response.Body.Bytes())
}

// clientShipmentList — GET client-shipments от server: 200, накладные по контракту.
func clientShipmentList(t *testing.T, server *Server) []clientShipmentResponse {
	t.Helper()
	response := markingGet(server, clientShipmentsPath)
	var body struct {
		Shipments []json.RawMessage `json:"shipments"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &body) != nil || body.Shipments == nil {
		t.Fatalf("список накладных: %d %s", response.Code, response.Body.String())
	}
	out := []clientShipmentResponse{}
	for _, raw := range body.Shipments {
		out = append(out, decodeClientShipmentJSON(t, raw))
	}
	return out
}

// clientState — снимок накладных и передачи кодов клиенту: неудачный запрос ничего не меняет.
func clientState(repo *markingRepository) string {
	encoded, _ := json.Marshal(struct {
		S []repository.MarkingClientShipment
		C map[string]int64
	}{repo.clientShipments, repo.clientShipped})
	return string(encoded) + operationState(repo)
}

// supplierOrder — заказ создал поставщик (сотрудник 1), клиент заказа — shipStranger: строки 5 (6 кодов, 3 коробки) и 6
// (4 кода, 2 коробки) у импортёра 2 в обороте.
func supplierOrder(t *testing.T) (repo *markingRepository, id int64, box func(row, n int) string) {
	t.Helper()
	repo, id, box = boxOrder(t)
	repo.users[shipClient] = repository.User{ID: shipClient, Name: "Поставщик", Role: repository.RoleSupplier}
	repo.files[id].ClientID = new(shipStranger)
	const items = `[{"fileId":{file},"sourceRow":5,"count":6},{"fileId":{file},"sourceRow":6,"count":4}]`
	response := markingSend(as(repo, shipClient, repository.RoleSupplier), http.MethodPost, "/api/marking/shipments", shipBody(shipCargo, id, items))
	shipment := decodeShipment(t, response, http.StatusCreated).ID
	decodeShipment(t, markingSend(as(repo, shipCargo, repository.RoleCargo), http.MethodPost, shipmentPath(shipment, "accept"), ""), http.StatusOK)
	importer := as(repo, shipImporter, repository.RoleImporter)
	arrived := shipToImporter(t, repo, id, shipImporter, items)
	decodeImporterShipment(t, markingSend(importer, http.MethodPost, importerShipmentPath(arrived, "accept"), ""), http.StatusOK)
	decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, withDetails(operationBody(id, "", items))), http.StatusCreated)
	return repo, id, box
}

// handOver — импортёр 2 передаёт клиенту items: id созданной накладной (последней).
func handOver(t *testing.T, repo *markingRepository, id int64, items string) int64 {
	t.Helper()
	decodeOperation(t, markingSend(as(repo, shipImporter, repository.RoleImporter), http.MethodPost, handOverPath, withAct(repo, operationBody(id, "", items))), http.StatusCreated)
	return int64(len(repo.clientShipments))
}

// clientStockRow — строка 5 или 6 склада импортёра 2: [в обороте, ждут клиента, у клиента].
func clientStockRow(t *testing.T, repo *markingRepository, source int) [3]int {
	t.Helper()
	importerStock(t, repo, shipImporter) // ключи строк — по контракту
	var body struct {
		Rows []repository.MarkingImporterStockRow `json:"rows"`
	}
	response := markingGet(as(repo, shipImporter, repository.RoleImporter), "/api/marking/importer-stock")
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	for _, row := range body.Rows {
		if row.SourceRow == source {
			if row.ClientName != "Другой клиент" {
				t.Errorf("клиент заказа на складе: %q", row.ClientName)
			}
			return [3]int{row.Circulated, row.ClientWaiting, row.Handed}
		}
	}
	return [3]int{}
}

// Права: список — клиенту и импортёру, коробки и решение — клиенту, отзыв — импортёру (заказ создал он); остальным (поставщику —
// создателю заказа, логисту, модератору, администратору) — 403 без изменений, без входа — 401.
func TestMarkingClientShipmentRoutesAccess(t *testing.T) {
	users := map[string]int64{repository.RoleAdmin: 5, repository.RoleClient: shipStranger, repository.RoleSupplier: shipClient, repository.RoleCargo: shipCargo,
		repository.RoleImporter: shipImporter, repository.RoleModerator: 4, repository.RoleInvoicer: 10, repository.RoleTranslator: 11}
	client, importer := []string{repository.RoleClient}, []string{repository.RoleImporter}
	for _, route := range []struct {
		method, path, body string
		allowed            []string
		code               int
	}{
		{http.MethodGet, clientShipmentsPath, "", []string{repository.RoleClient, repository.RoleImporter}, http.StatusOK},
		{http.MethodGet, clientShipmentPath(1, "boxes"), "", client, http.StatusOK},
		{http.MethodGet, clientShipmentPath(1, "rows"), "", client, http.StatusOK},
		{http.MethodGet, clientShipmentPath(1, "photos/1/5"), "", client, http.StatusNotFound}, // фото в заказе нет
		{http.MethodPost, clientShipmentPath(1, "accept"), "", client, http.StatusOK},
		{http.MethodPost, clientShipmentPath(1, "reject"), `{"note":"брак"}`, client, http.StatusOK},
		{http.MethodPost, clientShipmentPath(1, "undo"), "", client, http.StatusConflict}, // ещё не принята
		{http.MethodPost, clientShipmentPath(1, "recall"), "", importer, http.StatusNoContent},
	} {
		for role, user := range users {
			repo, id, _ := supplierOrder(t)
			handOver(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
			repo.files[id].CreatedBy = new(shipImporter) // отзывает импортёр только накладную заказа, который создал сам
			before := clientState(repo)
			response := markingSend(as(repo, user, role), route.method, route.path, route.body)
			if slices.Contains(route.allowed, role) {
				if response.Code != route.code || route.code == http.StatusNoContent && response.Body.Len() != 0 {
					t.Errorf("%s %s %s: %d %s, ждали %d", role, route.method, route.path, response.Code, response.Body.String(), route.code)
				}
				continue
			}
			if response.Code != http.StatusForbidden || clientState(repo) != before {
				t.Errorf("%s %s %s: %d %s, ждали 403 без изменений", role, route.method, route.path, response.Code, response.Body.String())
			}
		}
		repo, id, _ := supplierOrder(t)
		handOver(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
		before := clientState(repo)
		request := httptest.NewRequest(route.method, route.path, strings.NewReader(route.body))
		if response := serveMarking(as(repo, shipStranger, repository.RoleClient), false, request); response.Code != http.StatusUnauthorized || clientState(repo) != before {
			t.Errorf("без входа %s %s: %d", route.method, route.path, response.Code)
		}
	}
}

// Накладная логистики, из которой переданы коды, — только отправителю: импортёру и администратору за отключённого; передана без
// накладной — поля нет. Клиенту её нет ни в списке, ни в ответах на приёмку и отказ (decodeClientShipment — точные ключи).
func TestMarkingClientShipmentFromImporterShipment(t *testing.T) {
	repo, id, _ := supplierOrder(t) // накладная логистики 1 — у импортёра 2
	const arrived = 1
	importer, client := as(repo, shipImporter, repository.RoleImporter), as(repo, shipStranger, repository.RoleClient)
	for _, shipment := range []string{`{"shipmentId":1,`, `{`, `{"shipmentId":1,`} {
		extra := []string{"importerShipmentId"}
		if shipment == "{" {
			extra = nil
		}
		body := strings.Replace(withAct(repo, operationBody(id, "", bilJoin(bilItem(id, 5, 1)))), "{", shipment, 1)
		decodeOperation(t, markingSend(importer, http.MethodPost, handOverPath, body), http.StatusCreated, extra...)
	}
	// from — накладная клиенту → importerShipmentId в ответе (-1 — поля нет).
	from := func(server *Server, query string) map[int64]int64 {
		t.Helper()
		response := markingGet(server, clientShipmentsPath+query)
		var body struct {
			Shipments []struct {
				ID   int64  `json:"id"`
				From *int64 `json:"importerShipmentId"`
			} `json:"shipments"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &body); response.Code != http.StatusOK || err != nil {
			t.Fatalf("список: %d %s %v", response.Code, response.Body.String(), err)
		}
		out := map[int64]int64{}
		for _, shipment := range body.Shipments {
			out[shipment.ID] = -1
			if shipment.From != nil {
				out[shipment.ID] = *shipment.From
			}
		}
		return out
	}
	check := func(name string, got, want map[int64]int64) {
		t.Helper()
		if !maps.Equal(got, want) {
			t.Errorf("%s: %v, ждали %v", name, got, want)
		}
	}
	sender, hidden := map[int64]int64{1: arrived, 2: -1, 3: arrived}, map[int64]int64{1: -1, 2: -1, 3: -1}
	check("импортёр", from(importer, ""), sender)
	check("клиент", from(client, ""), hidden)
	check("клиент с параметром", from(client, "?importer=2"), hidden)
	setDisabled(repo, shipImporter, true)
	check("администратор за отключённого", from(as(repo, 5, repository.RoleAdmin), "?importer=2"), sender)

	decodeClientShipment(t, markingSend(client, http.MethodPost, clientShipmentPath(1, "accept"), ""))
	decodeClientShipment(t, markingSend(client, http.MethodPost, clientShipmentPath(3, "reject"), `{"note":"брак"}`))
	check("клиент после решений", from(client, ""), hidden)
	check("импортёр после решений", from(importer, ""), sender)
}

// Заказ создал поставщик: накладная и коробки доступны клиенту заказа, сам заказ — нет (404, в списке его нет). Передача
// клиенту — ответ прежний, коды ждут клиента; приёмка с недостачей — часть строки и целая строка снова у импортёра;
// отказ с причиной, отзыв, решённая — 409, неверное тело — 400, чужие — 404; ничего лишнего не меняется.
func TestMarkingClientShipmentFlow(t *testing.T) {
	repo, id, box := supplierOrder(t)
	client, importer := as(repo, shipStranger, repository.RoleClient), as(repo, shipImporter, repository.RoleImporter)
	first := handOver(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":6},{"fileId":{file},"sourceRow":6,"count":2}]`)
	if got := clientStockRow(t, repo, 5); got != [3]int{0, 6, 0} {
		t.Errorf("склад после передачи: %v", got)
	}
	if path := codePathOf(t, markingGet(as(repo, 5, repository.RoleAdmin), markingPath(id))); path["5"].ClientWaiting != 6 || path["5"].Circulated != 6 || path["5"].Handed != 0 {
		t.Errorf("путь кодов: %+v", path)
	}
	for name, server := range map[string]*Server{"клиент": client, "импортёр": importer} {
		list := clientShipmentList(t, server)
		if len(list) != 1 || list[0].ID != first || list[0].Status != "sent" || list[0].CodeCount != 8 || list[0].ImporterID != shipImporter ||
			list[0].ImporterName != "Иван" || list[0].ClientID != shipStranger || list[0].ClientName != "Другой клиент" || len(list[0].ItemList) != 2 ||
			list[0].ItemList[0].Name != "Сапоги" || list[0].ItemList[0].Status != "" {
			t.Errorf("%s, список: %+v", name, list)
		}
	}
	for name, server := range map[string]*Server{"другой клиент": as(repo, 12, repository.RoleClient), "другой импортёр": as(repo, shipImporter2, repository.RoleImporter)} {
		if list := clientShipmentList(t, server); len(list) != 0 {
			t.Errorf("%s видит накладные: %+v", name, list)
		}
	}

	// Заказ поставщика клиенту закрыт, коробки накладной — открыты.
	for _, path := range []string{markingPath(id), markingPath(id) + "/marks/5", markingPath(id) + "/photos", markingPath(id) + "/codes.xlsx?rows=5"} {
		if response := markingGet(client, path); response.Code != http.StatusNotFound {
			t.Errorf("клиент открыл заказ поставщика %s: %d %s", path, response.Code, response.Body.String())
		}
	}
	if list := markingList(t, client); len(list) != 0 {
		t.Errorf("заказ поставщика в списке клиента: %+v", list)
	}
	response := markingGet(client, clientShipmentPath(first, "boxes"))
	if want := fmt.Sprintf(`{"rows":[{"fileId":%d,"sourceRow":5,"boxes":[{"code":%q,"count":2},{"code":%q,"count":2},{"code":%q,"count":2}]},{"fileId":%d,"sourceRow":6,"boxes":[{"code":%q,"count":2}]}]}`,
		id, box(5, 1), box(5, 2), box(5, 3), id, box(6, 1)); response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("коробки: %d %s, ждали %s", response.Code, response.Body.String(), want)
	}

	stranger := as(repo, 12, repository.RoleClient)
	missing := fmt.Sprintf(`"missing":[{"fileId":%d,"sourceRow":5,"boxes":[%q]},{"fileId":%d,"sourceRow":6}]`, id, box(5, 2), id)
	refused := func(name string, server *Server, method, path, body string, code int, message string) {
		t.Helper()
		before := clientState(repo)
		if response := markingSend(server, method, path, body); response.Code != code || !strings.Contains(response.Body.String(), message) || clientState(repo) != before {
			t.Errorf("%s: %d %s, ждали %d «%s» без изменений", name, response.Code, response.Body.String(), code, message)
		}
	}
	accept, reject, recall := clientShipmentPath(first, "accept"), clientShipmentPath(first, "reject"), clientShipmentPath(first, "recall")
	refused("чужой клиент, коробки", stranger, http.MethodGet, clientShipmentPath(first, "boxes"), "", http.StatusNotFound, "Передача не найдена")
	refused("чужой клиент принимает", stranger, http.MethodPost, accept, "", http.StatusNotFound, "Передача не найдена")
	refused("чужой клиент, недостача", stranger, http.MethodPost, accept, `{"note":"нет",`+missing+`}`, http.StatusNotFound, "Передача не найдена")
	refused("чужой клиент отклоняет", stranger, http.MethodPost, reject, `{"note":"нет"}`, http.StatusNotFound, "Передача не найдена")
	refused("чужой импортёр отзывает", as(repo, shipImporter2, repository.RoleImporter), http.MethodPost, recall, "", http.StatusNotFound, "Передача не найдена")
	// Заказ создал поставщик, импортёр его только обрабатывает: накладную не отзывает и до решения клиента, и после; own — заказ его.
	refused("отозвать в заказе поставщика", importer, http.MethodPost, recall, "", http.StatusForbidden, "создал не импортёр")
	own := func(mine bool) {
		repo.files[id].CreatedBy = new(shipClient)
		if mine {
			repo.files[id].CreatedBy = new(shipImporter)
		}
	}
	refused("нет такой", client, http.MethodPost, clientShipmentPath(99, "accept"), "", http.StatusNotFound, "Передача не найдена")
	refused("id не число", client, http.MethodPost, clientShipmentsPath+"/x/accept", "", http.StatusBadRequest, "")
	refused("приёмка, другое количество", client, http.MethodPost, accept, `{"count":7}`, http.StatusConflict, "Передача изменилась")
	refused("отказ, другое количество", client, http.MethodPost, reject, `{"count":7,"note":"брак"}`, http.StatusConflict, "Передача изменилась")
	refused("отказ без причины", client, http.MethodPost, reject, `{"note":" "}`, http.StatusBadRequest, "Укажите причину")
	refused("отказ, без тела", client, http.MethodPost, reject, "", http.StatusBadRequest, "Не удалось прочитать причину")
	refused("недостача без причины", client, http.MethodPost, accept, `{`+missing+`}`, http.StatusBadRequest, "Укажите причину")
	refused("не JSON", client, http.MethodPost, accept, `{"missing":1}`, http.StatusBadRequest, "Не удалось прочитать недостачу")
	refused("коробки нет", client, http.MethodPost, accept, fmt.Sprintf(`{"note":"нет","missing":[{"fileId":%d,"sourceRow":5,"boxes":["нет"]}]}`, id), http.StatusBadRequest, "Такой коробки нет")
	refused("не приехало ничего", client, http.MethodPost, accept, fmt.Sprintf(`{"note":"нет","missing":[{"fileId":%d,"sourceRow":5},{"fileId":%d,"sourceRow":6}]}`, id, id),
		http.StatusBadRequest, "отклоните передачу")
	refused("тело больше лимита", client, http.MethodPost, reject, `{"note":"`+strings.Repeat("a", 64<<10)+`"}`, http.StatusBadRequest, "Не удалось прочитать причину")

	// С недостачей в ответе у позиций — missing и missingBoxes.
	got := decodeClientShipment(t, markingSend(client, http.MethodPost, accept, `{"count":8,"note":"нет коробки",`+missing+`}`))
	if five, six := got.ItemList[0], got.ItemList[1]; got.Status != "accepted" || got.DecidedAt == nil || got.CodeCount != 8 || five.Status != "accepted" ||
		five.Missing != 2 || !slices.Equal(five.MissingBoxes, []string{box(5, 2)}) || five.Note != "нет коробки" || six.Status != "rejected" || six.Note != "нет коробки" {
		t.Errorf("недостача: %+v", got)
	}
	if five, six := clientStockRow(t, repo, 5), clientStockRow(t, repo, 6); five != [3]int{2, 0, 4} || six != [3]int{4, 0, 0} {
		t.Errorf("склад после недостачи: %v %v", five, six)
	}
	refused("принять ещё раз", client, http.MethodPost, accept, "", http.StatusConflict, "уже приняли или отклонили")
	refused("отозвать принятую в заказе поставщика", importer, http.MethodPost, recall, "", http.StatusForbidden, "создал не импортёр")
	own(true)
	refused("отозвать принятую", importer, http.MethodPost, recall, "", http.StatusConflict, "Клиент уже принял или отклонил")
	own(false)
	if response := markingGet(client, clientShipmentPath(first, "boxes")); response.Code != http.StatusOK || response.Body.String() != `{"rows":[]}` {
		t.Errorf("коробки решённой: %d %s", response.Code, response.Body.String())
	}

	second := handOver(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
	if got := decodeClientShipment(t, markingSend(client, http.MethodPost, clientShipmentPath(second, "reject"), `{"count":2,"note":" брак "}`)); got.Status != "rejected" ||
		got.Note != "брак" || got.RejectedBySystem {
		t.Errorf("отказ: %+v", got)
	}
	third := handOver(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
	own(true)
	if response := markingSend(importer, http.MethodPost, clientShipmentPath(third, "recall"), ""); response.Code != http.StatusNoContent || response.Body.Len() != 0 {
		t.Fatalf("отзыв: %d %s", response.Code, response.Body.String())
	}
	if got := clientStockRow(t, repo, 5); got != [3]int{2, 0, 4} {
		t.Errorf("склад после отзыва: %v", got)
	}
	own(false)
	refused("принять отозванную", client, http.MethodPost, clientShipmentPath(third, "accept"), "", http.StatusNotFound, "Передача не найдена")
	fourth := handOver(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
	if got := decodeClientShipment(t, markingSend(client, http.MethodPost, clientShipmentPath(fourth, "accept"), "")); got.Status != "accepted" || got.ItemList[0].Status != "" {
		t.Errorf("приёмка без тела: %+v", got)
	}
	if got := clientStockRow(t, repo, 5); got != [3]int{0, 0, 6} {
		t.Errorf("склад после приёмки: %v", got)
	}

	// Удалённые импортёр и клиент: имена остаются, id наследника наружу не отдаётся.
	repo.clientShipments[fourth-1].ImporterDeleted, repo.clientShipments[fourth-1].ClientDeleted = true, true
	if list := clientShipmentList(t, client); list[0].ImporterID != 0 || list[0].ClientID != 0 || !list[0].ImporterDeleted || !list[0].ClientDeleted {
		t.Errorf("удалённые стороны: %+v", list[0])
	}
}

// Строки и фото накладной — её получателю: импортёру (решённая) и клиенту заказа поставщика (ждущая и принятая), которому
// сам заказ закрыт. Поля — сайта, без «Знак…» и правила; строк заказа не из накладной нет ни в строках, ни в фото; чужая
// накладная — 404. Исходника нет — строки без фото, заказ удалён — строк нет.
func TestMarkingShipmentRowsHTTP(t *testing.T) {
	noTempLeft(t)
	data, err := os.ReadFile(filepath.Join("..", "service", "marking", "testdata", "volkova_order.xls"))
	if err != nil {
		t.Fatal(err)
	}
	repo, id, box := supplierOrder(t)
	key, err := repo.store.PutMarkingSource(context.Background(), id, "заказ.xls", bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	repo.files[id].Name, repo.files[id].Sheet, repo.files[id].SourceKey = "заказ.xls", "Обработка", key
	setCells(t, repo, id, "brand", map[int]string{6: "BONAVI"})
	setCells(t, repo, id, "color", map[int]string{6: ""})
	setCells(t, repo, id, "document", map[int]string{6: "СЕКРЕТ"})
	setCells(t, repo, id, "circulationMark", map[int]string{6: "Нет"})
	shipment := handOver(t, repo, id, `[{"fileId":{file},"sourceRow":6,"count":2}]`)
	client, importer := as(repo, shipStranger, repository.RoleClient), as(repo, shipImporter, repository.RoleImporter)

	type table struct {
		Fields []map[string]any `json:"fields"`
		Rows   []struct {
			FileID    int64             `json:"fileId"`
			SourceRow int               `json:"sourceRow"`
			Cells     map[string]string `json:"cells"`
			BoxCode   string            `json:"boxCode"`
			Photo     string            `json:"photo"`
		} `json:"rows"`
	}
	fields := []string{"brand", "article", "name", "color", "kind", "child", "gender", "usage", "upper", "lining", "sole", "heel", "sizes", "boxes",
		"pairsPerBox", "totalPairs"}
	read := func(name string, server *Server, path string, sources ...int) table {
		t.Helper()
		response := markingGet(server, path)
		var out table
		if err := json.Unmarshal(response.Body.Bytes(), &out); response.Code != http.StatusOK || err != nil || out.Rows == nil {
			t.Fatalf("%s: %d %s", name, response.Code, response.Body.String())
		}
		var keys []string
		for _, field := range out.Fields {
			if title, _ := field["title"].(string); len(field) != 2 || title == "" {
				t.Errorf("%s, поле: %v", name, field)
			}
			keys = append(keys, fmt.Sprint(field["key"]))
		}
		if !slices.Equal(keys, fields) {
			t.Errorf("%s, поля: %v", name, keys)
		}
		var got []int
		for _, row := range out.Rows {
			got = append(got, row.SourceRow)
			for key, value := range row.Cells {
				if !slices.Contains(fields, key) || value == "" {
					t.Errorf("%s, строка %d: лишняя ячейка %s=%q", name, row.SourceRow, key, value)
				}
			}
			if row.FileID != id || row.BoxCode == "" || !strings.HasPrefix(box(row.SourceRow, 1), row.BoxCode+"-") {
				t.Errorf("%s, строка: %+v", name, row)
			}
		}
		if !slices.Equal(got, sources) {
			t.Errorf("%s, строки %v, ждали %v", name, got, sources)
		}
		return out
	}
	photo := func(path string, row int) string { return fmt.Sprintf("%s/%d/%d", path, id, row) }

	// Заказ клиенту закрыт, его строка из накладной — открыта, и после приёмки тоже.
	if response := markingGet(client, markingPath(id)); response.Code != http.StatusNotFound {
		t.Fatalf("клиент открыл заказ поставщика: %d", response.Code)
	}
	for _, state := range []string{"ждущая", "принятая"} {
		row := read("клиент, "+state, client, clientShipmentPath(shipment, "rows"), 6).Rows[0]
		if row.Cells["brand"] != "BONAVI" || row.Cells["article"] != "A6" || row.Cells["name"] != "Ботинки" || !strings.HasPrefix(row.Photo, "data:image/jpeg;base64,") {
			t.Errorf("%s, строка: %v %.40q", state, row.Cells, row.Photo)
		}
		if state == "ждущая" {
			decodeClientShipment(t, markingSend(client, http.MethodPost, clientShipmentPath(shipment, "accept"), ""))
		}
	}
	read("импортёр, принятая", importer, importerShipmentPath(1, "rows"), 5, 6)

	for name, tc := range map[string]struct {
		server *Server
		path   string
	}{"клиент": {client, clientShipmentPath(shipment, "photos")}, "импортёр": {importer, importerShipmentPath(1, "photos")}} {
		response := markingGet(tc.server, photo(tc.path, 6))
		if response.Code != http.StatusOK || response.Header().Get("Content-Type") != "image/png" || response.Header().Get("Cache-Control") != "private, no-cache" ||
			!bytes.HasPrefix(response.Body.Bytes(), []byte("\x89PNG")) {
			t.Errorf("%s, фото: %d %v %.20q", name, response.Code, response.Header(), response.Body.String())
		}
		// У строки 7 заказа фото есть, но в накладной её нет.
		if response := markingGet(as(repo, 5, repository.RoleAdmin), markingPath(id)+"/photos/7"); response.Code != http.StatusOK {
			t.Fatalf("фото строки 7 заказа: %d", response.Code)
		}
		for path, code := range map[string]int{photo(tc.path, 7): http.StatusNotFound, fmt.Sprintf("%s/%d/6", tc.path, id+1): http.StatusNotFound,
			tc.path + "/x/6": http.StatusBadRequest, photo(tc.path, 0): http.StatusBadRequest} {
			if response := markingGet(tc.server, path); response.Code != code {
				t.Errorf("%s, %s: %d, ждали %d", name, path, response.Code, code)
			}
		}
	}

	stranger, other := as(repo, 12, repository.RoleClient), as(repo, shipImporter2, repository.RoleImporter)
	for path, server := range map[string]*Server{
		clientShipmentPath(shipment, "rows"): stranger, photo(clientShipmentPath(shipment, "photos"), 6): stranger, clientShipmentPath(99, "rows"): client,
		importerShipmentPath(1, "rows"): other, photo(importerShipmentPath(1, "photos"), 6): other, importerShipmentPath(99, "rows"): importer,
	} {
		if response := markingGet(server, path); response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "Передача не найдена") {
			t.Errorf("чужая %s: %d %s", path, response.Code, response.Body.String())
		}
	}

	// Новый сервер — без фото в кэше.
	if err := repo.store.DeleteMarkingSource(context.Background(), key); err != nil {
		t.Fatal(err)
	}
	client = as(repo, shipStranger, repository.RoleClient)
	if row := read("без исходника", client, clientShipmentPath(shipment, "rows"), 6).Rows[0]; row.Photo != "" {
		t.Errorf("без исходника, фото: %.40q", row.Photo)
	}
	delete(repo.files, id)
	read("заказ удалён", client, clientShipmentPath(shipment, "rows"))
}

// Поля правила в строках накладной — только импортёру: ТН ВЭД и документ по текущему правилу (в таблице заказа стоят
// старые) и части документа. Клиенту в накладной заказа поставщика их нет.
func TestMarkingShipmentRowsRuleHTTP(t *testing.T) {
	repo, id, _ := supplierOrder(t)
	repo.files[id].RulesAppliedAt = new(time.Now())
	setCells(t, repo, id, "tnved", map[int]string{5: "СТАРЫЙ КОД"})
	setCells(t, repo, id, "document", map[int]string{5: "СТАРЫЙ ДОКУМЕНТ"})
	shipment := handOver(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2}]`)

	response := markingGet(as(repo, shipImporter, repository.RoleImporter), importerShipmentPath(1, "rows"))
	var body struct {
		Rows []struct {
			SourceRow int             `json:"sourceRow"`
			Rule      json.RawMessage `json:"rule"`
		} `json:"rows"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || response.Code != http.StatusOK || len(body.Rows) != 2 || body.Rows[0].SourceRow != 5 {
		t.Fatalf("импортёр: %d %s", response.Code, response.Body.String())
	}
	const want = `{"tnved":"36–37: 6404199000","document":"Декларация ЕАЭС № BY/112 11.01. ТР017 122.01 32853, 10.07.2026 – 13.07.2028",` +
		`"parts":{"kind":"Декларация","number":"ЕАЭС № BY/112 11.01. ТР017 122.01 32853","from":"2026-07-10","to":"2028-07-13"}}`
	if got := string(body.Rows[0].Rule); got != want {
		t.Errorf("rule импортёру: %s, ждали %s", got, want)
	}

	response = markingGet(as(repo, shipStranger, repository.RoleClient), clientShipmentPath(shipment, "rows"))
	text := response.Body.String()
	if response.Code != http.StatusOK || !strings.Contains(text, `"sourceRow":5`) {
		t.Fatalf("клиент: %d %s", response.Code, text)
	}
	for _, hidden := range []string{`"rule"`, "6404199000", "Декларация", "СТАРЫЙ"} {
		if strings.Contains(text, hidden) {
			t.Errorf("клиенту ушло %s: %s", hidden, text)
		}
	}
}
