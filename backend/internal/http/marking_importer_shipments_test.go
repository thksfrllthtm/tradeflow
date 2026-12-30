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

// Склад карго и передачи импортёру — в памяти, как SQL marking_importer_shipments.go.

// atCargo — код у карго cargoID: в принятой им строке передачи клиента.
func (r *markingRepository) atCargo(code string, cargoID int64) bool {
	id := r.shipped[code]
	return id != 0 && r.shipments[id-1].CargoID == cargoID && r.cargoAccepted[code]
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
			client := file.CreatedBy
			if !repository.OrderAuthorRole(r.role(client)) {
				client = cmp.Or(file.ClientID, client)
			}
			row = &repository.MarkingCargoStockRow{FileID: file.ID, FileName: file.Name, FileCreatedAt: file.CreatedAt, SourceRow: code.SourceRow,
				ClientName: r.userName(client)}
			counts[k] = row
		}
		switch id := r.importerShipped[code.Code]; {
		case id == 0:
			row.AtCargo++
		case r.importerShipments[id-1].Status == repository.MarkingShipmentSent:
			row.Sent++
			row.SentTo, row.SentBills = r.addImporter(row.SentTo, id), addBill(row.SentBills, id)
		case r.importerShipments[id-1].Status == repository.MarkingShipmentAccepted:
			row.Accepted++
			row.AcceptedBy, row.AcceptedBills = r.addImporter(row.AcceptedBy, id), addBill(row.AcceptedBills, id)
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

// addImporter — names и имя импортёра передачи id через «, », без повторов.
func (r *markingRepository) addImporter(names string, id int64) string {
	shipment, _ := r.importerShipment(id)
	list := append(strings.Split(names, ", "), shipment.ImporterName)
	slices.Sort(list)
	return strings.TrimPrefix(strings.Join(slices.Compact(list), ", "), ", ")
}

// addBill — bills и номер накладной id через «, », без повторов, по возрастанию; id 0 — без изменений.
func addBill(bills string, id int64) string {
	if id == 0 {
		return bills
	}
	list := []int64{id}
	for text := range strings.SplitSeq(bills, ", ") {
		if n, err := strconv.ParseInt(text, 10, 64); err == nil {
			list = append(list, n)
		}
	}
	slices.Sort(list)
	return strings.Trim(strings.ReplaceAll(fmt.Sprint(slices.Compact(list)), " ", ", "), "[]")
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

// CreateMarkingImporterShipment — как транзакция репозитория: импортёр не действующий — ErrMarkingImporterGone, в
// заказах передачи есть коды, ждущие приёмки карго, — ErrMarkingCargoWaiting, ключ занят —
// ErrMarkingShipmentKeyTaken; каждой позиции — count самых ранних кодов строки у карго без передачи импортёру; не хватает — *MarkingStockShortError, ничего не записано.
func (r *markingRepository) CreateMarkingImporterShipment(_ context.Context, cargoID, importerID int64, requestKey string, items []repository.MarkingShipmentItem) (int64, error) {
	if importer, ok := r.users[importerID]; !ok || importer.Role != repository.RoleImporter || importer.DisabledAt != nil {
		return 0, repository.ErrMarkingImporterGone
	}
	for _, code := range r.codes {
		if id := r.shipped[code.Code]; id != 0 && r.shipments[id-1].CargoID == cargoID && r.shipments[id-1].Status == repository.MarkingShipmentSent &&
			!r.cargoAccepted[code.Code] && slices.ContainsFunc(items, func(item repository.MarkingShipmentItem) bool { return item.FileID == code.FileID }) {
			return 0, repository.ErrMarkingCargoWaiting
		}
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
	if out.ID == 0 {
		return out, false // удалена возвратом последней строки (RecallMarkingImporterShipmentRows)
	}
	out.CargoName, out.ImporterName = r.userName(&out.CargoID), r.userName(&out.ImporterID)
	if out.Direct {
		out.CargoName = repository.MarkingNoCargo
	}
	out.Undoable = r.undoImporterError(out) == nil
	return out, true
}

// undoImporterError — почему приёмку передачи импортёру нельзя отменить, как в репозитории (nil — можно).
func (r *markingRepository) undoImporterError(shipment repository.MarkingImporterShipment) error {
	var items []repository.MarkingShipmentItem
	json.Unmarshal(shipment.Items, &items)
	switch {
	case shipment.Status != repository.MarkingShipmentAccepted:
		return repository.ErrMarkingShipmentNotAccepted
	case !shipment.Direct && r.role(&shipment.CargoID) != repository.RoleCargo:
		return repository.ErrMarkingCargoGone
	case slices.ContainsFunc(items, func(item repository.MarkingShipmentItem) bool { return !item.Waiting() }):
		return repository.ErrMarkingShipmentPartial
	}
	for code, id := range r.importerShipped {
		if id == shipment.ID && r.circulated[code] != 0 {
			return repository.ErrMarkingShipmentCirculated
		}
	}
	return nil
}

// UndoMarkingImporterShipment — как транзакция репозитория: принятая передача импортёра снова ждёт решения, а без логистики —
// удалена (true), её коды снова у заказа.
func (r *markingRepository) UndoMarkingImporterShipment(_ context.Context, id, importerID int64) (bool, error) {
	shipment, ok := r.importerShipment(id)
	if !ok || shipment.ImporterID != importerID {
		return false, repository.ErrNotFound
	}
	if err := r.undoImporterError(shipment); err != nil {
		return false, err
	}
	if shipment.Direct {
		for code, bill := range r.importerShipped {
			if bill == id {
				r.shipments[r.shipped[code]-1] = repository.MarkingShipment{}
				delete(r.importerShipped, code)
				delete(r.cargoAccepted, code)
			}
		}
		for code, sent := range r.shipped {
			if r.shipments[sent-1].ID == 0 {
				delete(r.shipped, code)
			}
		}
		r.importerShipments[id-1] = repository.MarkingImporterShipment{}
		return true, nil
	}
	stored := &r.importerShipments[id-1]
	stored.Status, stored.DecidedAt = repository.MarkingShipmentSent, nil
	return false, nil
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

// MarkingImporterShipments — как в репозитории: Progress — только здесь, у принятой — по строке на позицию с id и ИИН/БИН
// клиента (числа — в тесте репозитория), у остальных — пустой; ИИН/БИН — из актов (MarkingHandoverBins).
func (r *markingRepository) MarkingImporterShipments(ctx context.Context, importerID int64) ([]repository.MarkingImporterShipment, error) {
	bins, err := r.MarkingHandoverBins(ctx, importerID)
	if err != nil {
		return nil, err
	}
	shipments := []repository.MarkingImporterShipment{}
	for i := len(r.importerShipments); i > 0; i-- {
		shipment, ok := r.importerShipment(int64(i))
		if ok && shipment.ImporterID == importerID {
			shipment.ImporterBin = bins[0]
			shipment.Progress = []repository.MarkingImporterProgress{}
			var items []repository.MarkingShipmentItem
			if err := json.Unmarshal(shipment.Items, &items); err != nil {
				return nil, err
			}
			for _, item := range items {
				if shipment.Status == repository.MarkingShipmentAccepted {
					row := repository.MarkingImporterProgress{FileID: item.FileID, SourceRow: item.SourceRow}
					if file := r.files[item.FileID]; file != nil && file.ClientID != nil {
						row.ClientID, row.ClientBin = *file.ClientID, bins[*file.ClientID]
					}
					for _, code := range r.codes {
						if k := r.clientShipped[code.Code]; k != 0 && r.importerShipped[code.Code] == shipment.ID && code.FileID == item.FileID && code.SourceRow == item.SourceRow {
							row.Recipient = addName(row.Recipient, r.userName(&r.clientShipments[k-1].ClientID))
						}
					}
					shipment.Progress = append(shipment.Progress, row)
				}
			}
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

// decideImporter — решение по передаче: только адресованная импортёру и ждущая приёмки, count (0 — не сверять) — её
// количество кодов (lockOwnMarkingImporterShipment).
func (r *markingRepository) decideImporter(id, importerID int64, count int, status, note string) error {
	shipment, ok := r.importerShipment(id)
	if !ok || shipment.ImporterID != importerID {
		return repository.ErrNotFound
	}
	if shipment.Status != repository.MarkingShipmentSent {
		return repository.ErrMarkingShipmentDecided
	}
	if count > 0 && count != shipment.CodeCount {
		return repository.ErrMarkingShipmentRowChanged
	}
	now := time.Now()
	stored := &r.importerShipments[id-1]
	stored.Status, stored.Note, stored.DecidedAt = status, note, &now
	return nil
}

// AcceptMarkingImporterShipment — как транзакция репозитория: коды недостачи missing — снова у карго, позиция без
// единого кода — rejected, с недостачей — accepted с Missing, остальные — accepted; без missing снимок не меняется.
func (r *markingRepository) AcceptMarkingImporterShipment(_ context.Context, id, importerID int64, count int, missing []repository.MarkingShipmentMissing, note string) error {
	if err := r.decideImporter(id, importerID, count, repository.MarkingShipmentAccepted, ""); err != nil || len(missing) == 0 {
		return err
	}
	stored := &r.importerShipments[id-1]
	var items []repository.MarkingShipmentItem
	if err := json.Unmarshal(stored.Items, &items); err != nil {
		return err
	}
	for i := range items {
		item := &items[i]
		item.Status, item.DecidedAt = repository.MarkingShipmentAccepted, stored.DecidedAt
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
			for _, code := range m.Codes {
				delete(r.importerShipped, code)
			}
		}
	}
	encoded, err := json.Marshal(items)
	stored.Items = encoded
	return err
}

// RejectMarkingImporterShipment — как транзакция репозитория: отклонённая возвращает коды карго.
func (r *markingRepository) RejectMarkingImporterShipment(_ context.Context, id, importerID int64, count int, note string) error {
	if err := r.decideImporter(id, importerID, count, repository.MarkingShipmentRejected, note); err != nil {
		return err
	}
	maps.DeleteFunc(r.importerShipped, func(_ string, shipment int64) bool { return shipment == id })
	return nil
}

// RecallMarkingImporterShipmentRows — как транзакция репозитория: строки rows из всех ждущих передач карго — снова у
// него, передача без позиций удалена (пустая запись с ID 0); хоть у одной строки ждущих нет — ErrMarkingShipmentDecided,
// ничего не изменено.
func (r *markingRepository) RecallMarkingImporterShipmentRows(_ context.Context, cargoID int64, rows []repository.MarkingShipmentRow) ([]repository.MarkingRecalledShipment, error) {
	recalled := func(item repository.MarkingShipmentItem) bool {
		return slices.Contains(shipmentRowKeys(rows), repository.MarkingShipmentRow{FileID: item.FileID, SourceRow: item.SourceRow})
	}
	found := map[repository.MarkingShipmentRow]bool{}
	changed := map[int64][]repository.MarkingShipmentItem{}
	for _, shipment := range r.importerShipments {
		if shipment.ID == 0 || shipment.CargoID != cargoID || shipment.Status != repository.MarkingShipmentSent {
			continue
		}
		var items []repository.MarkingShipmentItem
		if err := json.Unmarshal(shipment.Items, &items); err != nil {
			return nil, err
		}
		for _, item := range items {
			if recalled(item) {
				found[repository.MarkingShipmentRow{FileID: item.FileID, SourceRow: item.SourceRow}] = true
				changed[shipment.ID] = items
			}
		}
	}
	missing := slices.DeleteFunc(slices.Clone(shipmentRowKeys(rows)), func(key repository.MarkingShipmentRow) bool { return found[key] })
	for _, shipment := range r.importerShipments {
		if len(missing) == 0 || shipment.CargoID != cargoID {
			continue
		}
		var items []repository.MarkingShipmentItem
		if err := json.Unmarshal(shipment.Items, &items); err != nil {
			return nil, err
		}
		if slices.ContainsFunc(items, func(item repository.MarkingShipmentItem) bool {
			return slices.Contains(missing, repository.MarkingShipmentRow{FileID: item.FileID, SourceRow: item.SourceRow})
		}) {
			return nil, repository.ErrMarkingShipmentDecided
		}
	}
	if len(missing) > 0 {
		return nil, repository.ErrMarkingShipmentRowMissing
	}
	now := time.Now()
	var out []repository.MarkingRecalledShipment
	for _, id := range slices.Sorted(maps.Keys(changed)) {
		items := changed[id]
		stored := &r.importerShipments[id-1]
		before := stored.CodeCount
		items = slices.DeleteFunc(items, func(item repository.MarkingShipmentItem) bool {
			if recalled(item) {
				stored.CodeCount -= item.Count
				return true
			}
			return false
		})
		for _, code := range r.codes {
			if r.importerShipped[code.Code] == id && found[repository.MarkingShipmentRow{FileID: code.FileID, SourceRow: code.SourceRow}] {
				delete(r.importerShipped, code.Code)
			}
		}
		out = append(out, repository.MarkingRecalledShipment{ID: id, ImporterID: stored.ImporterID, Count: before - stored.CodeCount, Deleted: len(items) == 0})
		if len(items) == 0 {
			*stored = repository.MarkingImporterShipment{Items: repository.JSON("[]")}
			continue
		}
		encoded, err := json.Marshal(items)
		if err != nil {
			return nil, err
		}
		stored.Items, stored.ChangedAt = encoded, &now
	}
	return out, nil
}

// MarkingImporterShipmentCodes — коды передачи импортёру по заказу, строке и порядку выдачи.
func (r *markingRepository) MarkingImporterShipmentCodes(_ context.Context, id int64) ([]repository.MarkingCode, error) {
	codes := []repository.MarkingCode{}
	for _, code := range r.codes {
		if r.importerShipped[code.Code] == id {
			codes = append(codes, code)
		}
	}
	slices.SortStableFunc(codes, func(a, b repository.MarkingCode) int {
		return cmp.Or(cmp.Compare(a.FileID, b.FileID), cmp.Compare(a.SourceRow, b.SourceRow))
	})
	return codes, nil
}

// importerShipmentKeys, importerProgressKeys, cargoStockKeys — ключи ответов по контракту; progress — только в списке импортёра.
var (
	importerProgressKeys = []string{"accepted", "circulated", "clientAccepts", "clientBin", "clientId", "clientName", "clientWaiting", "fileId", "handed", "recipient", "returned", "sourceRow"}
	importerShipmentKeys = []string{"cargoDeleted", "cargoId", "cargoName", "changedAt", "clientName", "codeCount", "createdAt", "decidedAt", "direct", "id", "importerDeleted", "importerId",
		"importerName", "items", "note", "rejectedBySystem", "status", "undoable"}
	cargoStockKeys = []string{"accepted", "acceptedBy", "article", "atCargo", "circulated", "clientName", "fileCreatedAt", "fileId", "fileName", "handed", "name", "sent", "sentTo", "sizes", "sourceRow"}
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

// decodeImporterShipmentJSON — передача с ключами importerShipmentKeys и extra.
func decodeImporterShipmentJSON(t *testing.T, raw []byte, extra ...string) importerShipmentResponse {
	t.Helper()
	if keys := jsonKeys(t, raw); !slices.Equal(keys, slices.Sorted(slices.Values(slices.Concat(importerShipmentKeys, extra)))) {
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

// importerShipmentList — GET /api/marking/importer-shipments от server: 200, передачи по контракту, у каждой progress (не
// принята — [], а не null); importerBin — только после передачи клиенту с актом.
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
		extra := []string{"progress"}
		if slices.Contains(jsonKeys(t, raw), "importerBin") {
			extra = append(extra, "importerBin")
		}
		shipment := decodeImporterShipmentJSON(t, raw, extra...)
		var progress struct {
			Progress []json.RawMessage `json:"progress"`
		}
		json.Unmarshal(raw, &progress)
		if progress.Progress == nil || (len(progress.Progress) > 0) != (shipment.Status == repository.MarkingShipmentAccepted) {
			t.Errorf("progress передачи %s: %s", shipment.Status, raw)
		}
		for _, row := range progress.Progress {
			if keys := jsonKeys(t, row); !slices.Equal(keys, importerProgressKeys) {
				t.Errorf("ключи progress %v", keys)
			}
		}
		out = append(out, shipment)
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
		// Номера накладных — только если они есть (TestMarkingBillNumbersHTTP).
		keys := slices.DeleteFunc(jsonKeys(t, raw), func(key string) bool { return key == "sentBills" || key == "acceptedBills" })
		if !slices.Equal(keys, cargoStockKeys) {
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

// Отмена приёмки импортёром: принятая снова ждёт (undoable был true, стал false), повтор — 409; чужая — 404; с недостачей и
// с кодом в обороте — 409 с понятным текстом.
func TestMarkingImporterShipmentUndoHTTP(t *testing.T) {
	repo, id := cargoOrder(t)
	importer := as(repo, shipImporter, repository.RoleImporter)
	undo := func(server *Server, shipment int64, message string) {
		t.Helper()
		before := importerState(repo)
		if response := markingSend(server, http.MethodPost, importerShipmentPath(shipment, "undo"), ""); response.Code != http.StatusConflict ||
			!strings.Contains(response.Body.String(), message) || importerState(repo) != before {
			t.Errorf("ждали 409 %q: %d %s", message, response.Code, response.Body.String())
		}
	}
	s := shipToImporter(t, repo, id, shipImporter, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
	undo(importer, s, "Передача не принята")
	if got := decodeImporterShipment(t, markingSend(importer, http.MethodPost, importerShipmentPath(s, "accept"), ""), http.StatusOK); !got.Undoable {
		t.Errorf("принята: %+v", got)
	}
	if response := markingSend(as(repo, shipImporter2, repository.RoleImporter), http.MethodPost, importerShipmentPath(s, "undo"), ""); response.Code != http.StatusNotFound {
		t.Errorf("чужая: %d %s", response.Code, response.Body.String())
	}
	if got := decodeImporterShipment(t, markingSend(importer, http.MethodPost, importerShipmentPath(s, "undo"), ""), http.StatusOK); got.Status != repository.MarkingShipmentSent ||
		got.DecidedAt != nil || got.Undoable {
		t.Errorf("отменена: %+v", got)
	}
	undo(importer, s, "Передача не принята")
	decodeImporterShipment(t, markingSend(importer, http.MethodPost, importerShipmentPath(s, "accept"), ""), http.StatusOK)
	if response := markingSend(importer, http.MethodPost, "/api/marking/importer-stock/circulate", withDetails(operationBody(id, "", `[{"fileId":{file},"sourceRow":5,"count":1}]`))); response.Code != http.StatusCreated {
		t.Fatalf("в оборот: %d %s", response.Code, response.Body.String())
	}
	undo(importer, s, "введены в оборот")

	part := shipToImporter(t, repo, id, shipImporter, `[{"fileId":{file},"sourceRow":5,"count":1},{"fileId":{file},"sourceRow":6,"count":2}]`)
	decodeImporterShipment(t, markingSend(importer, http.MethodPost, importerShipmentPath(part, "accept"),
		fmt.Sprintf(`{"missing":[{"fileId":%d,"sourceRow":6,"boxes":[]}],"note":"нет"}`, id)), http.StatusOK)
	undo(importer, part, "с недостачей")
}

// Права на 8 маршрутов склада карго и передач импортёру: карго — склад, импортёры, отправка, по ключу (ключа нет —
// 404); список импортёров — ещё и поставщику; импортёру — список, принять, отклонить, отменить приёмку (ждущую — 409); клиенту, поставщику, модератору, администратору и инвойсеру — 403,
// данные не меняются; без входа — 401.
func TestMarkingImporterShipmentRoutesAccess(t *testing.T) {
	routes := []struct {
		method, path, body string
		allowed            []string
		code               int
	}{
		{http.MethodGet, "/api/marking/cargo-stock", "", []string{repository.RoleCargo}, http.StatusOK},
		{http.MethodGet, "/api/marking/importers", "", []string{repository.RoleCargo, repository.RoleSupplier, repository.RoleClient}, http.StatusOK},
		{http.MethodPost, "/api/marking/importer-shipments", `[{"fileId":{file},"sourceRow":6,"count":1}]`, []string{repository.RoleCargo}, http.StatusCreated},
		{http.MethodGet, "/api/marking/importer-shipments/by-key/missing", "", []string{repository.RoleCargo}, http.StatusNotFound},
		{http.MethodGet, "/api/marking/importer-shipments", "", []string{repository.RoleImporter}, http.StatusOK},
		{http.MethodPost, importerShipmentPath(1, "accept"), "", []string{repository.RoleImporter}, http.StatusOK},
		{http.MethodPost, importerShipmentPath(1, "reject"), `{"note":"брак"}`, []string{repository.RoleImporter}, http.StatusOK},
		{http.MethodPost, importerShipmentPath(1, "undo"), "", []string{repository.RoleImporter}, http.StatusConflict},
	}
	users := map[string]int64{repository.RoleClient: shipClient, repository.RoleCargo: shipCargo, repository.RoleImporter: shipImporter,
		repository.RoleModerator: 4, repository.RoleAdmin: 5, repository.RoleInvoicer: 10, repository.RoleSupplier: 11}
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

// Пока карго не решил все строки заказа, его принятые коды импортёру не уходят: 409 с текстом, без short, ничего не
// записано; повтор уже созданной передачи по ключу — она же. Накладная другого карго не мешает; решил — отправка проходит.
func TestMarkingImporterShipmentWaiting(t *testing.T) {
	repo, id := cargoOrder(t)
	cargo := as(repo, shipCargo, repository.RoleCargo)
	send := func(body string) *httptest.ResponseRecorder {
		return markingSend(cargo, http.MethodPost, "/api/marking/importer-shipments", body)
	}
	if response := markingSend(as(repo, shipClient, repository.RoleClient), http.MethodPost, "/api/marking/shipments",
		shipBody(shipCargo2, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`)); response.Code != http.StatusCreated {
		t.Fatalf("накладная другому карго: %d %s", response.Code, response.Body.String())
	}
	keyed := strings.Replace(importerBody(shipImporter, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`), "{", `{"requestKey":"k1",`, 1)
	first := decodeImporterShipment(t, send(keyed), http.StatusCreated)

	waiting := ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`)
	before, body := importerState(repo), importerBody(shipImporter, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`)
	if response := send(body); response.Code != http.StatusConflict || importerState(repo) != before ||
		response.Body.String() != `{"error":{"message":"Сначала примите или отклоните все накладные этого заказа"}}` {
		t.Errorf("строка ждёт: %d %s", response.Code, response.Body.String())
	}
	if again := decodeImporterShipment(t, send(keyed), http.StatusOK); again.ID != first.ID || importerState(repo) != before {
		t.Errorf("повтор по ключу, строка ждёт: %+v", again)
	}
	decodeShipment(t, markingSend(cargo, http.MethodPost, shipmentPath(waiting, "reject"), `{"note":"брак"}`), http.StatusOK)
	decodeImporterShipment(t, send(body), http.StatusCreated)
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
	delete(repo.users, orderImporter)
	response := markingGet(cargo, "/api/marking/importers")
	if response.Code != http.StatusOK || response.Body.String() != `{"importers":[{"id":3,"name":"petr@test"},{"id":2,"name":"Иван"}]}` {
		t.Errorf("импортёры: %d %s", response.Code, response.Body.String())
	}

	body := `{"importerId":2,"requestKey":"k1","items":[{"fileId":` + strconv.FormatInt(id, 10) + `,"sourceRow":5,"count":2,"name":"подмена"}]}`
	first := decodeImporterShipment(t, markingSend(cargo, http.MethodPost, "/api/marking/importer-shipments", body), http.StatusCreated)
	if first.Status != repository.MarkingShipmentSent || first.CodeCount != 2 || first.CargoID != shipCargo || first.CargoName != "Карго Восток" ||
		first.ImporterID != shipImporter || first.ImporterName != "Иван" || len(first.ItemList) != 1 ||
		!reflect.DeepEqual(first.ItemList[0], repository.MarkingShipmentItem{FileID: id, FileName: "заказ.xlsx", SourceRow: 5, Name: "Сапоги", Article: "A5", Sizes: "36-2, 37-4", Count: 2}) {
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
	// Логист отправляет со своих строк на экране заказа, а не со «склада».
	if want := `"message":"У вас меньше кодов, чем вы отправляете"`; !strings.Contains(response.Body.String(), want) {
		t.Errorf("текст нехватки: %s, ждали %s", response.Body.String(), want)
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
	if list := importerShipmentList(t, importer); len(list) != 2 || list[0].ID != second || list[1].ID != first.ID {
		t.Errorf("импортёр, список: %+v", list)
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

// Логист возвращает строку, ждущую импортёра, — 204 без тела, изменённую передачу импортёр принимает только с новым
// количеством; последняя строка — передачи больше нет. Импортёр: коробки, приёмка с недостачей (часть строки и целая
// строка) — их коды снова у логиста, на складе импортёра — приехавшее. Неверные запросы — 400 и 409 без изменений.
// Приёмка без тела принимает всё.
func TestMarkingImporterShipmentMissingHTTP(t *testing.T) {
	repo, id, box := boxOrder(t)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":6},{"fileId":{file},"sourceRow":6,"count":4}]`)
	cargo, importer := as(repo, shipCargo, repository.RoleCargo), as(repo, shipImporter, repository.RoleImporter)
	decodeShipment(t, markingSend(cargo, http.MethodPost, shipmentPath(1, "accept"), ""), http.StatusOK)
	const recallPath = "/api/marking/importer-shipments/recall"
	rows := func(row int) string { return fmt.Sprintf(`{"rows":[{"fileId":%d,"sourceRow":%d}]}`, id, row) }

	first := shipToImporter(t, repo, id, shipImporter, `[{"fileId":{file},"sourceRow":5,"count":6},{"fileId":{file},"sourceRow":6,"count":4}]`)
	if response := markingSend(cargo, http.MethodPost, recallPath, rows(6)); response.Code != http.StatusNoContent || response.Body.Len() != 0 {
		t.Fatalf("возврат: %d %s", response.Code, response.Body.String())
	}
	if list := importerShipmentList(t, importer); len(list) != 1 || list[0].CodeCount != 6 || list[0].ChangedAt == nil || len(list[0].ItemList) != 1 {
		t.Errorf("после возврата: %+v", list)
	}
	if got := cargoStock(t, repo, shipCargo); !maps.Equal(got, map[int][3]int{5: {0, 6, 0}, 6: {4, 0, 0}}) {
		t.Errorf("склад логиста после возврата: %v", got)
	}
	for _, tc := range []struct {
		name, path, body string
		server           *Server
		code             int
		message          string
	}{
		{"возврат, уже вернул", recallPath, rows(6), cargo, http.StatusConflict, "Эти коды импортёру не отправлены"},
		{"возврат, пусто", recallPath, `{"rows":[]}`, cargo, http.StatusBadRequest, "Выберите строки"},
		{"возврат, без тела", recallPath, "", cargo, http.StatusBadRequest, "Не удалось прочитать строки"},
		{"приёмка, старое количество", importerShipmentPath(first, "accept"), `{"count":10}`, importer, http.StatusConflict, "Логистика изменила передачу"},
		{"отказ, старое количество", importerShipmentPath(first, "reject"), `{"count":10,"note":"брак"}`, importer, http.StatusConflict, "Логистика изменила передачу"},
		{"приёмка, не JSON", importerShipmentPath(first, "accept"), `{"missing":1}`, importer, http.StatusBadRequest, "Не удалось прочитать недостачу"},
		{"недостача без причины", importerShipmentPath(first, "accept"), fmt.Sprintf(`{"missing":[{"fileId":%d,"sourceRow":5,"boxes":[%q]}]}`, id, box(5, 1)), importer,
			http.StatusBadRequest, "Укажите причину"},
		{"не приехало ничего", importerShipmentPath(first, "accept"), fmt.Sprintf(`{"note":"нет","missing":[{"fileId":%d,"sourceRow":5}]}`, id), importer,
			http.StatusBadRequest, "отклоните передачу"},
	} {
		before := allState(repo)
		if response := markingSend(tc.server, http.MethodPost, tc.path, tc.body); response.Code != tc.code || !strings.Contains(response.Body.String(), tc.message) ||
			allState(repo) != before {
			t.Errorf("%s: %d %s, ждали %d «%s» без изменений", tc.name, response.Code, response.Body.String(), tc.code, tc.message)
		}
	}
	if response := markingSend(cargo, http.MethodPost, recallPath, rows(5)); response.Code != http.StatusNoContent {
		t.Fatalf("возврат последней строки: %d %s", response.Code, response.Body.String())
	}
	if list := importerShipmentList(t, importer); len(list) != 0 {
		t.Errorf("пустая передача: %+v", list)
	}
	if response := markingSend(importer, http.MethodPost, importerShipmentPath(first, "accept"), ""); response.Code != http.StatusNotFound {
		t.Errorf("приёмка возвращённой: %d %s", response.Code, response.Body.String())
	}

	second := shipToImporter(t, repo, id, shipImporter, `[{"fileId":{file},"sourceRow":5,"count":6},{"fileId":{file},"sourceRow":6,"count":2}]`)
	response := markingGet(importer, importerShipmentPath(second, "boxes"))
	if want := fmt.Sprintf(`{"rows":[{"fileId":%d,"sourceRow":5,"boxes":[{"code":%q,"count":2},{"code":%q,"count":2},{"code":%q,"count":2}]},{"fileId":%d,"sourceRow":6,"boxes":[{"code":%q,"count":2}]}]}`,
		id, box(5, 1), box(5, 2), box(5, 3), id, box(6, 1)); response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("коробки: %d %s, ждали %s", response.Code, response.Body.String(), want)
	}
	response = markingSend(importer, http.MethodPost, importerShipmentPath(second, "accept"),
		fmt.Sprintf(`{"count":8,"note":"нет коробки","missing":[{"fileId":%d,"sourceRow":5,"boxes":[%q]},{"fileId":%d,"sourceRow":6}]}`, id, box(5, 2), id))
	var got importerShipmentResponse
	if err := json.Unmarshal(response.Body.Bytes(), &got); response.Code != http.StatusOK || err != nil || len(got.ItemList) != 2 {
		t.Fatalf("недостача: %d %s", response.Code, response.Body.String())
	}
	if five, six := got.ItemList[0], got.ItemList[1]; got.Status != "accepted" || got.CodeCount != 8 || five.Status != "accepted" || five.Missing != 2 ||
		!slices.Equal(five.MissingBoxes, []string{box(5, 2)}) || five.Note != "нет коробки" || six.Status != "rejected" || six.Note != "нет коробки" {
		t.Errorf("недостача: %s", response.Body.String())
	}
	if got := cargoStock(t, repo, shipCargo); !maps.Equal(got, map[int][3]int{5: {2, 0, 4}, 6: {4, 0, 0}}) {
		t.Errorf("склад логиста после недостачи: %v", got)
	}
	var stock struct {
		Rows []repository.MarkingImporterStockRow `json:"rows"`
	}
	response = markingGet(importer, "/api/marking/importer-stock")
	if err := json.Unmarshal(response.Body.Bytes(), &stock); err != nil || len(stock.Rows) != 1 || stock.Rows[0].SourceRow != 5 || stock.Rows[0].Accepted != 4 {
		t.Errorf("склад импортёра: %d %s", response.Code, response.Body.String())
	}
	if response := markingGet(importer, importerShipmentPath(second, "boxes")); response.Code != http.StatusOK || response.Body.String() != `{"rows":[]}` {
		t.Errorf("коробки решённой: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(cargo, http.MethodPost, recallPath, rows(5)); response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Импортёр уже принял") {
		t.Errorf("возврат принятой: %d %s", response.Code, response.Body.String())
	}

	third := shipToImporter(t, repo, id, shipImporter, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
	if all := decodeImporterShipment(t, markingSend(importer, http.MethodPost, importerShipmentPath(third, "accept"), ""), http.StatusOK); all.Status != "accepted" ||
		all.ItemList[0].Status != "" {
		t.Errorf("приёмка без тела: %+v", all)
	}
}

// После отмены приёмки передачу можно отклонить: коды снова у карго, причину он видит в своей передаче (по ключу). Логист
// сменил роль — отменить нельзя (409, undoable false в списке). Нет такой передачи — 404, неверный id — 400.
func TestMarkingImporterShipmentUndoReject(t *testing.T) {
	repo, id := cargoOrder(t)
	importer, cargo := as(repo, shipImporter, repository.RoleImporter), as(repo, shipCargo, repository.RoleCargo)
	post := func(shipment int64, action, body string, code int) importerShipmentResponse {
		t.Helper()
		return decodeImporterShipment(t, markingSend(importer, http.MethodPost, importerShipmentPath(shipment, action), body), code)
	}
	body := strings.Replace(importerBody(shipImporter, id, `[{"fileId":{file},"sourceRow":5,"count":3}]`), "{", `{"requestKey":"k1",`, 1)
	s := decodeImporterShipment(t, markingSend(cargo, http.MethodPost, "/api/marking/importer-shipments", body), http.StatusCreated).ID
	post(s, "accept", "", http.StatusOK)
	if got := cargoStock(t, repo, shipCargo)[5]; got != [3]int{0, 0, 3} {
		t.Errorf("принята: склад карго %v", got)
	}
	post(s, "undo", "", http.StatusOK)
	if got := cargoStock(t, repo, shipCargo)[5]; got != [3]int{0, 3, 0} || len(importerStock(t, repo, shipImporter)) != 0 {
		t.Errorf("отменена: склад карго %v, импортёра %v", got, importerStock(t, repo, shipImporter))
	}
	if got := post(s, "reject", `{"note":"привезли не то"}`, http.StatusOK); got.Status != repository.MarkingShipmentRejected || got.Undoable {
		t.Errorf("отклонена: %+v", got)
	}
	got := decodeImporterShipment(t, markingGet(cargo, "/api/marking/importer-shipments/by-key/k1"), http.StatusOK)
	if got.Note != "привезли не то" || got.RejectedBySystem || cargoStock(t, repo, shipCargo)[5] != [3]int{3, 0, 0} {
		t.Errorf("логисту: %+v, склад %v", got, cargoStock(t, repo, shipCargo)[5])
	}

	again := shipToImporter(t, repo, id, shipImporter, `[{"fileId":{file},"sourceRow":5,"count":3}]`)
	post(again, "accept", "", http.StatusOK)
	left := repo.users[shipCargo]
	left.Role = repository.RoleInvoicer
	repo.users[shipCargo] = left
	before := importerState(repo)
	for _, shipment := range importerShipmentList(t, importer) {
		if shipment.Undoable {
			t.Errorf("логист сменил роль: %+v", shipment)
		}
	}
	for path, code := range map[string]int{importerShipmentPath(again, "undo"): http.StatusConflict, importerShipmentPath(99, "undo"): http.StatusNotFound,
		"/api/marking/importer-shipments/x/undo": http.StatusBadRequest} {
		response := markingSend(importer, http.MethodPost, path, "")
		if response.Code != code || importerState(repo) != before || code == http.StatusConflict && !strings.Contains(response.Body.String(), "больше нет") {
			t.Errorf("%s: %d %s, ждали %d", path, response.Code, response.Body.String(), code)
		}
	}
}
