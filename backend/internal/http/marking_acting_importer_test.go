package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
)

// Склад отключённого импортёра ведёт администратор (?importer=<id>), и он же узнаёт о кодах, которые там лежат.

const actImporterMessage = "Склад импортёра ведёт сам импортёр: администратор действует только за отключённого"

// actScene — заказ клиента 1 с исходником (у строки 6 есть фото) на складах двух импортёров: 2 принял накладную 1 (строка 5 —
// 2 кода, 6 — 1), 3, теперь отключённый, — накладную 2 (3 и 2), ещё одна ему ждёт (3). Каждый ввёл в оборот 2 кода строки 5
// (ключ c<id>) и передал клиенту один (ключ h<id>): накладные клиенту 1 и 2 ждут.
func actScene(t *testing.T) (*markingRepository, int64) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "service", "marking", "testdata", "volkova_order.xls"))
	if err != nil {
		t.Fatal(err)
	}
	repo, id := shipmentOrder(t)
	key, err := repo.store.PutMarkingSource(context.Background(), id, "заказ.xls", bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	file := repo.files[id]
	file.Name, file.Sheet, file.SourceKey, file.ClientID = "заказ.xls", "Обработка", key, new(shipClient)
	bill := ship(t, repo, id, bilJoin(bilItem(id, 5, 6), bilItem(id, 6, 4)))
	decodeShipment(t, markingSend(as(repo, shipCargo, repository.RoleCargo), http.MethodPost, shipmentPath(bill, "accept"), ""), http.StatusOK)
	for _, stock := range []struct {
		user      int64
		five, six int // сколько кодов строк 5 и 6 принял
	}{{shipImporter, 2, 1}, {shipImporter2, 3, 2}} {
		importer := as(repo, stock.user, repository.RoleImporter)
		arrived := shipToImporter(t, repo, id, stock.user, bilJoin(bilItem(id, 5, stock.five), bilItem(id, 6, stock.six)))
		decodeImporterShipment(t, markingSend(importer, http.MethodPost, importerShipmentPath(arrived, "accept"), ""), http.StatusOK)
		decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath,
			withDetails(operationBody(id, fmt.Sprintf("c%d", stock.user), bilJoin(bilItem(id, 5, 2))))), http.StatusCreated)
		decodeOperation(t, markingSend(importer, http.MethodPost, handOverPath,
			withAct(repo, operationBody(id, fmt.Sprintf("h%d", stock.user), bilJoin(bilItem(id, 5, 1))))), http.StatusCreated)
	}
	shipToImporter(t, repo, id, shipImporter2, bilJoin(bilItem(id, 5, 1)))
	setDisabled(repo, shipImporter2, true)
	return repo, id
}

// actReads — чтения склада импортёра user по накладной bill и его ключам операций.
func actReads(file, bill, user int64) []string {
	return []string{"/api/marking/importer-shipments", importerShipmentPath(bill, "rows"), importerShipmentPath(bill, fmt.Sprintf("photos/%d/6", file)),
		"/api/marking/importer-stock", fmt.Sprintf("%s/by-key/c%d", circulatePath, user), fmt.Sprintf("%s/by-key/h%d", handOverPath, user)}
}

// Чей склад открыт на 8 маршрутах: импортёру — всегда его собственный, администратору — отключённого импортёра из параметра;
// ответы — те же, что у самого импортёра, операции — на нём, повтор по ключу — та же операция, чужой склад прежний.
// Остальным, без параметра и за действующего — 403, не импортёр — 404, без входа — 401: ничего не изменено.
func TestMarkingActingImporterAccess(t *testing.T) {
	const own = "Импортёр действует сам: администратор ведёт склад только отключённого импортёра"
	for _, tc := range []struct {
		name    string
		user    int64
		role    string
		query   string
		store   int64 // чей склад открыт; 0 — отказ
		code    int
		message string
	}{
		{"импортёр", shipImporter, repository.RoleImporter, "", shipImporter, 0, ""},
		{"импортёр просит склад отключённого", shipImporter, repository.RoleImporter, "?importer=3", shipImporter, 0, ""},
		{"импортёр, параметр не число", shipImporter, repository.RoleImporter, "?importer=x", shipImporter, 0, ""},
		{"администратор за отключённого", 5, repository.RoleAdmin, "?importer=3", shipImporter2, 0, ""},
		{"администратор без параметра", 5, repository.RoleAdmin, "", 0, http.StatusForbidden, actImporterMessage},
		{"администратор, пусто", 5, repository.RoleAdmin, "?importer=", 0, http.StatusForbidden, actImporterMessage},
		{"администратор, не число", 5, repository.RoleAdmin, "?importer=x", 0, http.StatusForbidden, actImporterMessage},
		{"администратор, 0", 5, repository.RoleAdmin, "?importer=0", 0, http.StatusForbidden, actImporterMessage},
		{"администратор, меньше 0", 5, repository.RoleAdmin, "?importer=-3", 0, http.StatusForbidden, actImporterMessage},
		{"администратор, слишком большое", 5, repository.RoleAdmin, "?importer=99999999999999999999", 0, http.StatusForbidden, actImporterMessage},
		{"администратор за действующего", 5, repository.RoleAdmin, "?importer=2", 0, http.StatusForbidden, own},
		{"администратор, нет сотрудника", 5, repository.RoleAdmin, "?importer=99", 0, http.StatusNotFound, "Импортёр не найден"},
		{"администратор за клиента", 5, repository.RoleAdmin, "?importer=1", 0, http.StatusNotFound, "Импортёр не найден"},
		{"администратор за отключённого логиста", 5, repository.RoleAdmin, "?importer=8", 0, http.StatusNotFound, "Импортёр не найден"},
		{"клиент", shipClient, repository.RoleClient, "?importer=3", 0, http.StatusForbidden, "только импортёр"},
		{"поставщик", 11, repository.RoleSupplier, "?importer=3", 0, http.StatusForbidden, "только импортёр"},
		{"логист", shipCargo, repository.RoleCargo, "?importer=3", 0, http.StatusForbidden, ""},
		{"модератор", 4, repository.RoleModerator, "?importer=3", 0, http.StatusForbidden, "только импортёр"},
		{"инвойсер", 10, repository.RoleInvoicer, "?importer=3", 0, http.StatusForbidden, ""},
		{"без входа", 0, repository.RoleAdmin, "?importer=3", 0, http.StatusUnauthorized, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo, id := actScene(t)
			server := as(repo, tc.user, tc.role)
			state := func() string { return clientState(repo) + importerState(repo) }
			send := func(method, path, body string) *httptest.ResponseRecorder {
				return serveMarking(server, tc.user != 0, httptest.NewRequest(method, path+tc.query, strings.NewReader(body)))
			}
			writes := []struct{ kind, path, body string }{
				{repository.MarkingOperationCirculate, circulatePath, withDetails(operationBody(id, "new", bilJoin(bilItem(id, 6, 1))))},
				{repository.MarkingOperationHandover, handOverPath, withAct(repo, operationBody(id, "new", bilJoin(bilItem(id, 5, 1))))},
			}
			before := state()
			if tc.store == 0 {
				refused := func(method, path, body string) {
					t.Helper()
					if response := send(method, path, body); response.Code != tc.code || !strings.Contains(response.Body.String(), tc.message) {
						t.Errorf("%s %s: %d %s, ждали %d %s", method, path, response.Code, response.Body.String(), tc.code, tc.message)
					}
				}
				for _, path := range actReads(id, 2, shipImporter2) {
					refused(http.MethodGet, path, "")
				}
				for _, write := range writes {
					refused(http.MethodPost, write.path, write.body)
				}
				if state() != before {
					t.Error("отказ изменил данные")
				}
				return
			}

			owner := as(repo, tc.store, repository.RoleImporter)
			for _, path := range actReads(id, tc.store-1, tc.store) { // накладная 1 — у импортёра 2, накладная 2 — у 3
				want := markingGet(owner, path)
				if got := send(http.MethodGet, path, ""); want.Code != http.StatusOK || got.Code != http.StatusOK || got.Body.String() != want.Body.String() {
					t.Errorf("%s: %d %.300s, ждали как у импортёра %d: %d %.300s", path, got.Code, got.Body.String(), tc.store, want.Code, want.Body.String())
				}
			}
			if state() != before {
				t.Error("чтение изменило данные")
			}
			other := shipImporter + shipImporter2 - tc.store
			otherStock := importerStock(t, repo, other)
			for _, write := range writes {
				count := len(repo.importerOperations)
				created := decodeOperation(t, send(http.MethodPost, write.path, write.body), http.StatusCreated)
				again := decodeOperation(t, send(http.MethodPost, write.path, write.body), http.StatusOK)
				if len(repo.importerOperations) != count+1 || again.ID != created.ID {
					t.Fatalf("%s: операций %d, было %d; повтор %d, первая %d", write.kind, len(repo.importerOperations), count, again.ID, created.ID)
				}
				if stored := repo.importerOperations[count]; stored.ImporterID != tc.store || stored.Kind != write.kind || stored.CodeCount != 1 {
					t.Errorf("%s: записана %+v, ждали за импортёром %d", write.kind, stored, tc.store)
				}
			}
			// [принят, в обороте, у клиента]: переданное ждёт клиента — ни там, ни там.
			want := map[int64]map[int][3]int{shipImporter: {5: {0, 0, 0}, 6: {0, 1, 0}}, shipImporter2: {5: {1, 0, 0}, 6: {1, 1, 0}}}[tc.store]
			if got := importerStock(t, repo, tc.store); !maps.Equal(got, want) {
				t.Errorf("склад импортёра %d: %v, ждали %v", tc.store, got, want)
			}
			if got := importerStock(t, repo, other); !maps.Equal(got, otherStock) {
				t.Errorf("склад другого импортёра: %v, был %v", got, otherStock)
			}
			if bills := repo.clientShipments; len(bills) != 3 || bills[2].ImporterID != tc.store || bills[2].ClientID != shipClient || bills[2].CodeCount != 1 {
				t.Errorf("накладная клиенту: %+v", bills)
			}
		})
	}
}

// Администратор за отключённого импортёра 3: чужие накладные (действующего и отключённого), чужие ключи операций — 404, чужие
// коды в его накладной и нехватка — 409; импортёру 2 параметр чужую накладную не открывает. Ничего не изменено.
func TestMarkingActingImporterForeign(t *testing.T) {
	repo, id := actScene(t)
	admin, ivan := as(repo, 5, repository.RoleAdmin), as(repo, shipImporter, repository.RoleImporter)
	before := clientState(repo) + importerState(repo)
	for _, disabled := range []bool{false, true} {
		setDisabled(repo, shipImporter, disabled)
		for name, tc := range map[string]struct {
			server      *Server
			bill, owner int64
		}{"администратор": {admin, 1, shipImporter}, "администратор, накладной нет": {admin, 99, shipImporter}, "импортёр 2": {ivan, 2, shipImporter2}} {
			reads := actReads(id, tc.bill, tc.owner)
			for _, path := range append(reads[1:3], reads[4:]...) {
				if response := markingGet(tc.server, path+"?importer=3"); response.Code != http.StatusNotFound {
					t.Errorf("%s, %s: %d %.200s, ждали 404", name, path, response.Code, response.Body.String())
				}
			}
		}
	}
	items := bilJoin(bilItem(id, 5, 1))
	inBill := strings.TrimSuffix(withDetails(operationBody(id, "", items)), "}") + `,"shipmentId":1}`
	for name, tc := range map[string][2]string{"коды чужой накладной": {circulatePath, inBill},
		"в оборот больше, чем есть":   {circulatePath, withDetails(operationBody(id, "", bilJoin(bilItem(id, 5, 2))))},
		"клиенту больше, чем введено": {handOverPath, withAct(repo, operationBody(id, "", bilJoin(bilItem(id, 5, 2))))}} {
		if response := markingSend(admin, http.MethodPost, tc[0]+"?importer=3", tc[1]); response.Code != http.StatusConflict {
			t.Errorf("%s: %d %s, ждали 409", name, response.Code, response.Body.String())
		}
	}
	if clientState(repo)+importerState(repo) != before {
		t.Error("отказ изменил данные")
	}
}

// Решения по накладным логиста, их коробки, а у накладных клиенту — коробки, строки, фото и решение администратору закрыты и за
// отключённого импортёра — 403, ничего не изменено. Список и отзыв накладных клиенту открыты: TestMarkingActingImporterClientBills, …Recall.
func TestMarkingActingImporterClosed(t *testing.T) {
	repo, id := actScene(t)
	admin := as(repo, 5, repository.RoleAdmin)
	photo := fmt.Sprintf("photos/%d/5", id)
	before := clientState(repo) + importerState(repo)
	for _, route := range []struct{ method, path, body string }{
		{http.MethodPost, importerShipmentPath(3, "accept"), ""},
		{http.MethodPost, importerShipmentPath(3, "reject"), `{"note":"брак"}`},
		{http.MethodPost, importerShipmentPath(2, "undo"), ""},
		{http.MethodGet, importerShipmentPath(3, "boxes"), ""},
		{http.MethodGet, clientShipmentPath(2, "boxes"), ""},
		{http.MethodGet, clientShipmentPath(2, "rows"), ""},
		{http.MethodGet, clientShipmentPath(2, photo), ""},
		{http.MethodPost, clientShipmentPath(2, "accept"), ""},
		{http.MethodPost, clientShipmentPath(2, "reject"), `{"note":"брак"}`},
	} {
		for _, query := range []string{"", "?importer=3"} {
			if response := markingSend(admin, route.method, route.path+query, route.body); response.Code != http.StatusForbidden {
				t.Errorf("%s %s%s: %d %s, ждали 403", route.method, route.path, query, response.Code, response.Body.String())
			}
		}
	}
	if clientState(repo)+importerState(repo) != before {
		t.Error("отказ изменил данные")
	}
}

// Администратор отзывает ждущую накладную клиенту отключённого импортёра 3, и по заказу клиента: накладной нет, коды снова у
// импортёра в обороте, уведомления — клиенту и всем администраторам, и отозвавшему; склад и накладная импортёра 2 прежние. Сам
// импортёр 3 ту же накладную не отзывает.
func TestMarkingActingImporterRecall(t *testing.T) {
	repo, _ := actScene(t)
	s := actAdmins(t, repo)
	recall := clientShipmentPath(2, "recall")
	before := clientState(repo)
	response := markingSend(s.as(shipImporter2), http.MethodPost, recall, "")
	if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), "создал не импортёр") || clientState(repo) != before {
		t.Errorf("сам импортёр: %d %s, ждали 403 без изменений", response.Code, response.Body.String())
	}
	s.notices.expect(t, "сам импортёр")

	stock := func(name string, want map[int][3]int) { // [принят, в обороте, у клиента]
		t.Helper()
		if got := importerStock(t, repo, shipImporter2); !maps.Equal(got, want) {
			t.Errorf("%s: склад импортёра 3 %v, ждали %v", name, got, want)
		}
	}
	stock("до отзыва", map[int][3]int{5: {1, 1, 0}, 6: {2, 0, 0}})
	other := importerStock(t, repo, shipImporter)
	s.post("администратор", 5, recall+"?importer=3", "", http.StatusNoContent,
		append(bilEach([]int64{5, 13}, func(user int64) notice {
			return notice{user, "importer_stock", "Коды вернулись на склад отключённого импортёра", "petr@test · накладная № 2 · Клиент · накладная отозвана", 0, shipImporter2}
		}), bilRecalled(shipClient, 2))...)
	stock("после отзыва", map[int][3]int{5: {1, 2, 0}, 6: {2, 0, 0}})
	if got := importerStock(t, repo, shipImporter); !maps.Equal(got, other) {
		t.Errorf("склад импортёра 2: %v, был %v", got, other)
	}
	if list := clientShipmentList(t, s.as(shipClient)); len(list) != 1 || list[0].ID != 1 || list[0].Status != repository.MarkingShipmentSent {
		t.Errorf("накладные клиента после отзыва: %+v", list)
	}
	s.post("ещё раз", 5, recall+"?importer=3", "", http.StatusNotFound)
}

// Отказы в отзыве накладной клиенту: чужая — 404 (импортёру параметр importer чужую не открывает), решённая клиентом — 409,
// остальным ролям, без параметра и за действующего — 403, не импортёр — 404. Ничего не изменено, уведомлений нет.
func TestMarkingActingImporterRecallRefused(t *testing.T) {
	const own, only = "Импортёр действует сам", "Отозвать передачу клиенту может только импортёр"
	for _, tc := range []struct {
		name    string
		user    int64
		role    string
		bill    int64
		query   string
		decided string // решение клиента по накладной до отзыва
		code    int
		message string
	}{
		{"накладная другого импортёра", 5, repository.RoleAdmin, 1, "?importer=3", "", http.StatusNotFound, "Передача не найдена"},
		{"накладной нет", 5, repository.RoleAdmin, 99, "?importer=3", "", http.StatusNotFound, "Передача не найдена"},
		{"клиент принял", 5, repository.RoleAdmin, 2, "?importer=3", "accept", http.StatusConflict, "Клиент уже принял или отклонил эту передачу"},
		{"клиент отклонил", 5, repository.RoleAdmin, 2, "?importer=3", "reject", http.StatusConflict, "Клиент уже принял или отклонил эту передачу"},
		{"без параметра", 5, repository.RoleAdmin, 2, "", "", http.StatusForbidden, actImporterMessage},
		{"параметр не число", 5, repository.RoleAdmin, 2, "?importer=x", "", http.StatusForbidden, actImporterMessage},
		{"параметр меньше 0", 5, repository.RoleAdmin, 2, "?importer=-3", "", http.StatusForbidden, actImporterMessage},
		{"за действующего", 5, repository.RoleAdmin, 1, "?importer=2", "", http.StatusForbidden, own},
		{"за клиента", 5, repository.RoleAdmin, 2, "?importer=1", "", http.StatusNotFound, "Импортёр не найден"},
		{"сотрудника нет", 5, repository.RoleAdmin, 2, "?importer=99", "", http.StatusNotFound, "Импортёр не найден"},
		{"действующий импортёр, чужая", shipImporter, repository.RoleImporter, 2, "?importer=3", "", http.StatusNotFound, "Передача не найдена"},
		{"клиент", shipClient, repository.RoleClient, 2, "?importer=3", "", http.StatusForbidden, only},
		{"поставщик", 11, repository.RoleSupplier, 2, "?importer=3", "", http.StatusForbidden, only},
		{"логист", shipCargo, repository.RoleCargo, 2, "?importer=3", "", http.StatusForbidden, "Раздел недоступен"},
		{"модератор", 4, repository.RoleModerator, 2, "?importer=3", "", http.StatusForbidden, only},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo, _ := actScene(t)
			s := actAdmins(t, repo)
			if tc.decided != "" {
				decodeClientShipment(t, markingSend(as(repo, shipClient, repository.RoleClient), http.MethodPost, clientShipmentPath(tc.bill, tc.decided), `{"note":"брак"}`))
			}
			before := clientState(repo) + importerState(repo)
			response := markingSend(s.notices.on(as(repo, tc.user, tc.role)), http.MethodPost, clientShipmentPath(tc.bill, "recall")+tc.query, "")
			if response.Code != tc.code || !strings.Contains(response.Body.String(), tc.message) {
				t.Errorf("%d %s, ждали %d %s", response.Code, response.Body.String(), tc.code, tc.message)
			}
			if clientState(repo)+importerState(repo) != before {
				t.Error("отказ изменил данные")
			}
			s.notices.expect(t, tc.name)
		})
	}
}

// Список накладных клиенту: администратору — отправленные отключённым импортёром из параметра, импортёру — его, клиенту —
// адресованные ему: им параметр ничего не меняет. Остальным, без параметра и за действующего — 403, не импортёр — 404.
func TestMarkingActingImporterClientBills(t *testing.T) {
	const own, only = "Импортёр действует сам", "Передачи кодов клиенту доступны только клиенту и импортёру"
	repo, _ := actScene(t) // накладная 1 — от импортёра 2, 2 — от отключённого 3, обе клиенту 1
	before := clientState(repo) + importerState(repo)
	for _, tc := range []struct {
		name    string
		user    int64
		role    string
		query   string
		bills   []int64 // новые сверху; при отказе — nil
		code    int
		message string
	}{
		{"администратор за отключённого", 5, repository.RoleAdmin, "?importer=3", []int64{2}, http.StatusOK, ""},
		{"администратор без параметра", 5, repository.RoleAdmin, "", nil, http.StatusForbidden, actImporterMessage},
		{"администратор, не число", 5, repository.RoleAdmin, "?importer=x", nil, http.StatusForbidden, actImporterMessage},
		{"администратор, 0", 5, repository.RoleAdmin, "?importer=0", nil, http.StatusForbidden, actImporterMessage},
		{"администратор за действующего", 5, repository.RoleAdmin, "?importer=2", nil, http.StatusForbidden, own},
		{"администратор за клиента", 5, repository.RoleAdmin, "?importer=1", nil, http.StatusNotFound, "Импортёр не найден"},
		{"администратор, сотрудника нет", 5, repository.RoleAdmin, "?importer=99", nil, http.StatusNotFound, "Импортёр не найден"},
		{"импортёр", shipImporter, repository.RoleImporter, "", []int64{1}, http.StatusOK, ""},
		{"импортёр просит чужие", shipImporter, repository.RoleImporter, "?importer=3", []int64{1}, http.StatusOK, ""},
		{"клиент", shipClient, repository.RoleClient, "", []int64{2, 1}, http.StatusOK, ""},
		{"клиент с параметром", shipClient, repository.RoleClient, "?importer=3", []int64{2, 1}, http.StatusOK, ""},
		{"другой клиент с параметром", shipStranger, repository.RoleClient, "?importer=3", []int64{}, http.StatusOK, ""},
		{"поставщик", 11, repository.RoleSupplier, "?importer=3", nil, http.StatusForbidden, only},
		{"логист", shipCargo, repository.RoleCargo, "?importer=3", nil, http.StatusForbidden, "Раздел недоступен"},
		{"модератор", 4, repository.RoleModerator, "?importer=3", nil, http.StatusForbidden, only},
	} {
		response := markingGet(as(repo, tc.user, tc.role), clientShipmentsPath+tc.query)
		if response.Code != tc.code || !strings.Contains(response.Body.String(), tc.message) {
			t.Errorf("%s: %d %s, ждали %d %s", tc.name, response.Code, response.Body.String(), tc.code, tc.message)
			continue
		}
		var body struct {
			Shipments []json.RawMessage `json:"shipments"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if tc.bills == nil {
			if body.Shipments != nil {
				t.Errorf("%s: отказ с накладными %s", tc.name, response.Body.String())
			}
			continue
		}
		got := []int64{}
		for _, raw := range body.Shipments {
			got = append(got, decodeClientShipmentJSON(t, raw).ID)
		}
		if body.Shipments == nil || !slices.Equal(got, tc.bills) {
			t.Errorf("%s: накладные %v, ждали %v", tc.name, got, tc.bills)
		}
	}
	if clientState(repo)+importerState(repo) != before {
		t.Error("чтение изменило данные")
	}
}

// actAdmins — сценарий bilSetup с администраторами 5 (действует он) и 13.
func actAdmins(t *testing.T, repo *markingRepository) bilScene {
	s := bilSetup(t, repo)
	repo.users[13] = repository.User{ID: 13, Name: "Второй администратор", Role: repository.RoleAdmin}
	s.notices.admins = []int64{5, 13}
	return s
}

// actStock — уведомление о складе импортёра 2 обоим администраторам: ссылки на заказ нет, вместо накладной — id импортёра.
func actStock(title, detail string) []notice {
	return bilEach([]int64{5, 13}, func(user int64) notice { return notice{user, "importer_stock", title, detail, 0, shipImporter} })
}

// Администратор передал коды за отключённого импортёра — клиенту обычное уведомление о накладной, больше никому.
func TestMarkingActingImporterHandOverNotice(t *testing.T) {
	repo, id := actScene(t)
	s := actAdmins(t, repo)
	s.post("в оборот", 5, circulatePath+"?importer=3", withDetails(operationBody(id, "", bilJoin(bilItem(id, 6, 1)))), http.StatusCreated)
	s.post("клиенту", 5, handOverPath+"?importer=3", withAct(repo, operationBody(id, "", bilJoin(bilItem(id, 5, 1)))), http.StatusCreated, bilSentBy("petr@test", shipClient, 3, 1))
}

// Импортёра отключили, а на его складе коды — всем администраторам, и отключившему; заказы — отдельным уведомлением, одно от
// другого не зависит. Кодов нет или он не отключён, а сменил роль — ничего.
func TestMarkingImporterStockNoticeHeld(t *testing.T) {
	orders := func(detail string) []notice {
		return bilEach([]int64{5, 13}, func(user int64) notice {
			return notice{user, "importer_gone", "Заказы без импортёра: 3", detail, 0, 0}
		})
	}
	held := actStock("На складе отключённого импортёра коды: 7", "Иван — введите их в оборот и передайте клиенту за него")
	for _, tc := range []struct {
		name         string
		held, orders int64
		disabled     bool
		want         []notice
	}{
		{"коды без заказов", 7, 0, true, held},
		{"коды и заказы", 7, 3, true, append(orders("Импортёр Иван отключён — закрепите заказы за другим"), held...)},
		{"заказы без кодов", 0, 3, true, orders("Импортёр Иван отключён — закрепите заказы за другим")},
		{"ничего", 0, 0, true, nil},
		{"сменил роль", 7, 0, false, nil},
	} {
		_, repo := markingServer(repository.RoleAdmin)
		s := actAdmins(t, repo)
		s.notices.held, s.notices.orders = tc.held, tc.orders
		s.as(5).marking.NotifyImporterGone(marking.WithActor(context.Background(), 5), shipImporter, "Иван", tc.disabled)
		s.notices.expect(t, tc.name, tc.want...)
	}
}

// Коды накладной клиенту вернулись импортёру 2: действующему — уведомление ему, об отключённом узнают все администраторы, и тот,
// кто отключил клиента; удалён или уже не импортёр — никому. Клиент принял всё — на склад ничего не вернулось. Принятое, кто бы ни
// был импортёром, — итог автору заказа.
func TestMarkingImporterStockNoticeReturned(t *testing.T) {
	for _, act := range []struct {
		name                string
		note                string // причина возврата; "" — возврата нет
		kind, title, detail string // уведомление действующему импортёру
		run                 func(s bilScene, id int64, box func(row, n int) string, want []notice)
	}{
		{"клиент отклонил", "брак", "client_bill_rejected", "Клиент отклонил накладную № 1", "Другой клиент · брак",
			func(s bilScene, _ int64, _ func(row, n int) string, want []notice) {
				s.post("отклонить", shipStranger, clientShipmentPath(1, "reject"), `{"note":" брак "}`, http.StatusOK, want...)
			}},
		{"клиент принял с недостачей", "нет коробки", "client_bill_accepted", "Клиент принял накладную № 1 с недостачей", "Другой клиент · нет коробки",
			func(s bilScene, id int64, box func(row, n int) string, want []notice) {
				body := fmt.Sprintf(`{"note":"нет коробки","missing":[{"fileId":%d,"sourceRow":5,"boxes":[%q]}]}`, id, box(5, 2))
				s.post("недостача", shipStranger, clientShipmentPath(1, "accept"), body, http.StatusOK, want...)
			}},
		{"клиент принял всё", "", "client_bill_accepted", "Клиент принял накладную № 1", "Другой клиент",
			func(s bilScene, _ int64, _ func(row, n int) string, want []notice) {
				s.post("принять", shipStranger, clientShipmentPath(1, "accept"), "", http.StatusOK, want...)
			}},
		{"отклонила система", "Клиент отключён", "client_bill_rejected", "Накладная № 1 отклонена — коды вернулись к вам", "Другой клиент · Клиент отключён",
			func(s bilScene, _ int64, _ func(row, n int) string, want []notice) {
				bill := &s.repo.clientShipments[0]
				bill.Status, bill.RejectedBySystem, bill.Note = repository.MarkingShipmentRejected, true, "Клиент отключён"
				s.staffLeft("клиента отключили", repository.MarkingWaitingBills{Client: []int64{1}}, want...)
			}},
	} {
		for _, state := range []struct {
			name          string
			change        func(*repository.User)
			deleted       bool
			admins, owner bool // кому уведомление
		}{
			{"действует", func(*repository.User) {}, false, false, true},
			{"отключён", bilDisable, false, true, false},
			{"удалён", bilDisable, true, false, false},
			{"отключён и сменил роль", func(user *repository.User) { bilDisable(user); bilInvoicer(user) }, false, false, false},
		} {
			t.Run(act.name+", импортёр "+state.name, func(t *testing.T) {
				repo, id, box := supplierOrder(t)
				s := actAdmins(t, repo)
				handOver(t, repo, id, bilJoin(bilItem(id, 5, 4)))
				s.user(shipImporter, state.change)
				repo.clientShipments[0].ImporterDeleted = state.deleted
				var want []notice
				if state.owner {
					want = []notice{{shipImporter, act.kind, act.title, act.detail, 0, 1}}
				}
				if state.admins && act.note != "" {
					want = actStock("Коды вернулись на склад отключённого импортёра", "Иван · накладная № 1 · Другой клиент · "+act.note)
				}
				if act.kind == "client_bill_accepted" {
					want = append(want, notice{shipClient, "order_delivered", "Клиент принял коды", "заказ.xlsx · Другой клиент", id, 0})
				}
				act.run(s, id, box, want)
			})
		}
	}
}

// Накладную клиенту импортёр 2 отзывает, если автор заказа — он сам или другой импортёр (заказ передали); заказ остальных или
// неизвестного автора — 403, ничего не изменено. По тому же правилу решение клиента приходит ему со ссылкой на заказ.
func TestMarkingRecallTransferredOrder(t *testing.T) {
	refused := func(t *testing.T, s bilScene) {
		t.Helper()
		before := clientState(s.repo)
		response := markingSend(s.as(shipImporter), http.MethodPost, clientShipmentPath(1, "recall"), "")
		if response.Code != http.StatusForbidden || clientState(s.repo) != before ||
			!strings.Contains(response.Body.String(), "В накладной есть заказ, который создал не импортёр: отозвать её нельзя, её может отклонить клиент") {
			t.Errorf("отзыв: %d %s, ждали 403 без изменений", response.Code, response.Body.String())
		}
		s.notices.expect(t, "отзыв запрещён")
	}
	for _, tc := range []struct {
		name     string
		author   *int64
		disabled bool
		importer bool // автор — импортёр
	}{
		{"сам импортёр", new(shipImporter), false, true},
		{"другой импортёр", new(shipImporter2), false, true},
		{"другой импортёр, отключён", new(shipImporter2), true, true},
		{"клиент", new(shipStranger), false, false},
		{"поставщик", new(shipClient), false, false},
		{"модератор", new(int64(4)), false, false},
		{"администратор", new(int64(5)), false, false},
		{"автор неизвестен", nil, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			scene := func() (bilScene, int64) {
				repo, id, _ := supplierOrder(t)
				s := actAdmins(t, repo)
				handOver(t, repo, id, bilJoin(bilItem(id, 5, 2)))
				repo.files[id].CreatedBy = tc.author
				setDisabled(repo, shipImporter2, tc.disabled)
				return s, id
			}
			s, id := scene()
			link := int64(0)
			if tc.importer {
				link = id
				s.post("новый автор чужую накладную не отзывает", shipImporter2, clientShipmentPath(1, "recall"), "", http.StatusNotFound)
				s.post("отзыв", shipImporter, clientShipmentPath(1, "recall"), "", http.StatusNoContent, bilRecalled(shipStranger, 1))
			} else {
				refused(t, s)
			}
			s, _ = scene()
			s.post("клиент отклонил", shipStranger, clientShipmentPath(1, "reject"), `{"note":"брак"}`, http.StatusOK,
				notice{shipImporter, "client_bill_rejected", "Клиент отклонил накладную № 1", "Другой клиент · брак", link, 1})
		})
	}

	// В накладной два заказа: отзывается, только если оба — импортёров.
	s, own, staff := bilCirculated(t)
	s.repo.files[staff].ClientID = new(shipClient)
	handOver(t, s.repo, own, bilJoin(bilItem(staff, 5, 1), bilItem(own, 5, 1)))
	if len(s.repo.clientShipments) != 1 {
		t.Fatalf("накладных %d, ждали одну", len(s.repo.clientShipments))
	}
	refused(t, s)
	s.repo.files[own].CreatedBy = new(shipImporter2)
	s.post("оба заказа — импортёров", shipImporter, clientShipmentPath(1, "recall"), "", http.StatusNoContent, bilRecalled(shipClient, 1))
}
