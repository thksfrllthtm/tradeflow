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
	"strconv"
	"strings"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
	"github.com/xuri/excelize/v2"
)

// shipCargo3 — логист без единой передачи.
const shipCargo3 = int64(11)

// cargoRowsOrder — shipmentOrder (строка 5 — 6 кодов, 6 — 4, 7 отклонена импортером), у строки 5 — 3 коробки по 2 пары:
// клиент 1 отдал логисту A (6) передачей 1 коды строк 5 (первые 2) и 6 (1), логист A отклонил строку 6 (строка 5 ждёт
// его приёмки); передачей 2 — логисту B (7) третий код строки 5. Остальные коды — на складе клиента. Логист C (11)
// передач не получал.
func cargoRowsOrder(t *testing.T) (*markingRepository, int64) {
	t.Helper()
	repo, id := shipmentOrder(t)
	repo.users[shipCargo3] = repository.User{ID: shipCargo3, Name: "Карго Запад", Role: repository.RoleCargo}
	setCells(t, repo, id, "boxes", map[int]string{5: "3"})
	setCells(t, repo, id, "pairsPerBox", map[int]string{5: "2"})
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":2},{"fileId":{file},"sourceRow":6,"count":1}]`)
	decodeShipment(t, markingSend(as(repo, shipCargo, repository.RoleCargo), http.MethodPost, shipmentPath(1, "reject"),
		fmt.Sprintf(`{"note":"брак","rows":[{"fileId":%d,"sourceRow":6}]}`, id)), http.StatusOK)
	decodeShipment(t, markingSend(as(repo, shipClient, repository.RoleClient), http.MethodPost, "/api/marking/shipments",
		shipBody(shipCargo2, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`)), http.StatusCreated)
	return repo, id
}

// rowCodeList — коды строки row заказа id в порядке выдачи (все, как в БД).
func rowCodeList(repo *markingRepository, id int64, row int) []string {
	var codes []string
	for _, code := range repo.codes {
		if code.FileID == id && code.SourceRow == row {
			codes = append(codes, code.Code)
		}
	}
	return codes
}

// codesBook — строки листа «Коды» ответа-файла Excel без заголовка; ответ не 200 — сбой теста.
func codesBook(t *testing.T, response *httptest.ResponseRecorder) [][]string {
	t.Helper()
	if response.Code != http.StatusOK {
		t.Fatalf("файл кодов: %d %s", response.Code, response.Body.String())
	}
	book, err := excelize.OpenReader(bytes.NewReader(response.Body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	defer book.Close()
	lines, err := book.GetRows("Коды")
	if err != nil || len(lines) == 0 {
		t.Fatalf("лист «Коды»: %v %v", lines, err)
	}
	return lines[1:]
}

// cargoListItem — единственная строка списка заказов server как JSON-объект (ключи — listKeys); строк не одна — сбой.
func cargoListItem(t *testing.T, server *Server) map[string]any {
	t.Helper()
	if items := markingList(t, server); len(items) != 1 {
		t.Fatalf("строк списка %d: %+v", len(items), items)
	}
	var raw []map[string]any
	if err := json.Unmarshal(markingGet(server, "/api/marking/files").Body.Bytes(), &raw); err != nil {
		t.Fatal(err)
	}
	return raw[0]
}

// codePathOf — codePath ответа «файл».
func codePathOf(t *testing.T, response *httptest.ResponseRecorder) map[string]repository.MarkingRowCodePath {
	t.Helper()
	var body struct {
		CodePath map[string]repository.MarkingRowCodePath `json:"codePath"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	return body.CodePath
}

// Список заказов логиста: только заказ с его строками; rows — его строк (отклонённая им не в счёте), ждут его приёмки —
// по его строкам, ход работы — по его кодам и от его кодов в строке (2 из 6 кодов строки 5 у него — строка целиком),
// sent — его строк (заказ на модерации), импортер заказа; всё остальное о заказе (вопросы, проверка, этапы импортера, «Коды
// нанесены», «свободен») — пусто. После приёмки строки 5 — она в принятых (accepted). Клиент видит тот же заказ со всеми строками и счётчиками.
func TestMarkingCargoFilesList(t *testing.T) {
	repo, id := cargoRowsOrder(t)
	cargo := as(repo, shipCargo, repository.RoleCargo)
	want := map[string]any{
		"id": float64(id), "name": "заказ.xlsx", "rows": float64(1), "sent": float64(1), "cargoWaiting": float64(1), "accepted": float64(0),
		"acceptedPart": float64(0), "shipped": float64(1), "shippedPart": float64(0), "importer": float64(0), "importerPart": float64(0), "circulated": float64(0),
		"circulatedPart": float64(0), "handed": float64(0), "handedPart": float64(0),
		"ready": float64(0), "ask": float64(0), "checked": false, "remarks": float64(0), "checkedRows": float64(0), "processing": float64(0),
		"received": float64(0), "rejected": float64(0), "applied": float64(0), "waiting": float64(0), "aiSkipped": false, "hasSource": false,
		"returnedAt": nil, "importerId": float64(2), "importerName": "Иван", "free": false,
	}
	check := func(name string, want map[string]any) {
		t.Helper()
		item := cargoListItem(t, cargo)
		for key, value := range want {
			if item[key] != value {
				t.Errorf("%s: %s = %v, ждали %v", name, key, item[key], value)
			}
		}
	}
	check("до приёмки", want)

	decodeShipment(t, markingSend(cargo, http.MethodPost, shipmentPath(1, "accept"), ""), http.StatusOK)
	accepted := maps.Clone(want)
	accepted["cargoWaiting"], accepted["accepted"] = float64(0), float64(1)
	check("после приёмки строки 5", accepted)

	// Клиент — по-прежнему все свои заказы и все строки этого.
	var own *repository.MarkingFileSummary
	clientList := markingList(t, as(repo, shipClient, repository.RoleClient))
	for i := range clientList {
		if clientList[i].ID == id {
			own = &clientList[i]
		}
	}
	if len(clientList) < 2 || own == nil || own.Rows != 3 || own.Received != 2 || own.Rejected != 1 || own.Applied != 2 {
		t.Errorf("клиент: %d заказов, этот %+v", len(clientList), own)
	}
}

// Заказ логисту: только его строка 5 (строка 6 отклонена им, 7 ему не отправляли), без полей правила и «Наименования»,
// без проверки и «свободен», с импортером заказа; путь кодов — только строки 5 и только по его 2 кодам. Клиент видит все 3 строки.
func TestMarkingCargoFileView(t *testing.T) {
	repo, id := cargoRowsOrder(t)
	repo.files[id].CheckedAt, repo.files[id].CheckCount = new(repo.files[id].CreatedAt), 3 // проверка есть — логисту её не видно
	response := markingGet(as(repo, shipCargo, repository.RoleCargo), markingPath(id))
	file := decodeFile(t, response, http.StatusOK)
	view := decodeMarks(t, response)
	if slices.Contains(jsonKeys(t, response.Body.Bytes()), "rule") {
		t.Error("логисту отданы значения правила (rule)")
	}
	if len(view.Rows) != 1 || view.Rows[0].SourceRow != 5 || view.Rows[0].Marks != 6 || view.Rows[0].BoxNo == 0 {
		t.Errorf("строки логиста: %+v", view.Rows)
	}
	if _, ok := view.Rows[0].Cells["name"]; ok || ruleKeysIn(response.Body.String()) != nil {
		t.Errorf("логисту — поля правила или «Наименование»: %s", response.Body.String())
	}
	for _, field := range file.Fields {
		if field.Key == "name" {
			t.Errorf("поле «Наименование» логисту: %+v", file.Fields)
		}
	}
	if file.Check != nil || !sameID(file.ImporterID, new(int64(2))) || file.ImporterName != "Иван" || file.Free || file.RulesApplied || !file.Sent {
		t.Errorf("заказ логисту: check %v, importer %v %q, free %v, rules %v, sent %v", file.Check, file.ImporterID, file.ImporterName,
			file.Free, file.RulesApplied, file.Sent)
	}
	if path := codePathOf(t, response); !maps.Equal(path, map[string]repository.MarkingRowCodePath{"5": {Shipped: 2}}) {
		t.Errorf("путь кодов логисту: %v", path)
	}

	client := decodeMarks(t, markingGet(as(repo, shipClient, repository.RoleClient), markingPath(id)))
	if rows := len(client.Rows); rows != 3 {
		t.Errorf("клиент видит %d строк", rows)
	}
	if adminFile := decodeFile(t, markingGet(as(repo, 5, repository.RoleAdmin), markingPath(id)), http.StatusOK); adminFile.Check == nil {
		t.Error("администратору — без проверки")
	}
}

// Маркировки закрыты клиенту (marks_opened_at NULL), а коды строки 5 уже у логиста: логисту строка — «получено», с
// числом кодов и номером коробки, путь кодов — по его кодам, marksOpenedAt — null; клиенту в той же ситуации маркировки
// скрыты (строка «на обработке», без числа и коробки, путь кодов пуст).
func TestMarkingCargoFileMarksClosed(t *testing.T) {
	repo, id := cargoRowsOrder(t)
	repo.files[id].MarksOpenedAt = nil
	response := markingGet(as(repo, shipCargo, repository.RoleCargo), markingPath(id))
	view := decodeMarks(t, response)
	if row := view.row(5); len(view.Rows) != 1 || row.Stage != marking.StageReceived || row.Marks != 6 || row.BoxNo == 0 {
		t.Errorf("логисту строка 5: %+v", view.Rows)
	}
	if view.MarksOpenedAt != nil {
		t.Errorf("логисту marksOpenedAt %v", view.MarksOpenedAt)
	}
	if path := codePathOf(t, response); !maps.Equal(path, map[string]repository.MarkingRowCodePath{"5": {Shipped: 2}}) {
		t.Errorf("путь кодов логисту: %v", path)
	}
	if codes := rowCodes(t, as(repo, shipCargo, repository.RoleCargo), id, 5); len(codes) != 2 {
		t.Errorf("коды логисту: %v", codes)
	}

	response = markingGet(as(repo, shipClient, repository.RoleClient), markingPath(id))
	client := decodeMarks(t, response)
	if row := client.row(5); row.Stage != marking.StageProcessing || row.Marks != 0 || row.BoxNo != 0 || client.MarksOpenedAt != nil {
		t.Errorf("клиенту строка 5: %+v", row)
	}
	if path := codePathOf(t, response); len(path) != 0 {
		t.Errorf("путь кодов клиенту: %v", path)
	}
	noMarks(t, "клиент, маркировки закрыты", repo, id)
}

// Коды логисту: строки 5 — только его 2 кода (ни кода логиста B, ни кодов склада), в Excel — с номерами коробок по
// всем кодам строки (его коды — первые 2, коробка -001); ?rows=5 — то же; строка 6 (отклонена им), 7 (не отправляли) и
// ?rows=5,7 — 404 «Строка не найдена». Логист B видит в той же строке только свой третий код (коробка -002) и не видит
// строку 6. Логист C без передач и заказ, которого нет, — 404 «Файл не найден». После отклонения логистом B передачи
// целиком заказ ему больше не виден.
func TestMarkingCargoRowCodes(t *testing.T) {
	repo, id := cargoRowsOrder(t)
	five := rowCodeList(repo, id, 5)
	if len(five) != 6 {
		t.Fatalf("кодов строки 5: %v", five)
	}
	box := strconv.FormatInt(storedRows(t, repo, id)[5].BoxNo, 10) + "-003"
	cargoA, cargoB := as(repo, shipCargo, repository.RoleCargo), as(repo, shipCargo2, repository.RoleCargo)
	path := markingPath(id)
	failed := func(name string, server *Server, target string, code int, message string) {
		t.Helper()
		if response := markingGet(server, target); response.Code != code || !strings.Contains(response.Body.String(), message) {
			t.Errorf("%s GET %s: %d %s", name, target, response.Code, response.Body.String())
		}
	}

	if codes := rowCodes(t, cargoA, id, 5); !slices.Equal(codes, five[:2]) {
		t.Errorf("логист A, коды строки 5: %v, ждали %v", codes, five[:2])
	}
	wantA := [][]string{{box + "-001", "A5", five[0]}, {box + "-001", "A5", five[1]}}
	for _, target := range []string{path + "/rows/5/codes.xlsx", path + "/codes.xlsx?rows=5"} {
		if lines := codesBook(t, markingGet(cargoA, target)); !slices.EqualFunc(lines, wantA, slices.Equal) {
			t.Errorf("логист A, %s: %v, ждали %v", target, lines, wantA)
		}
	}
	for _, target := range []string{path + "/marks/6", path + "/marks/7", path + "/rows/6/codes.xlsx", path + "/rows/7/codes.xlsx",
		path + "/codes.xlsx?rows=6", path + "/codes.xlsx?rows=5,7", path + "/photos/6", path + "/photos/7"} {
		failed("логист A", cargoA, target, http.StatusNotFound, "Строка не найдена")
	}
	failed("логист A", cargoA, path+"/codes.xlsx?rows=5,x", http.StatusBadRequest, "Неверный номер строки")

	if codes := rowCodes(t, cargoB, id, 5); !slices.Equal(codes, five[2:3]) {
		t.Errorf("логист B, коды строки 5: %v, ждали %v", codes, five[2:3])
	}
	if lines := codesBook(t, markingGet(cargoB, path+"/rows/5/codes.xlsx")); !slices.EqualFunc(lines, [][]string{{box + "-002", "A5", five[2]}}, slices.Equal) {
		t.Errorf("логист B, Excel строки 5: %v", lines)
	}
	if view := decodeMarks(t, markingGet(cargoB, path)); len(view.Rows) != 1 || view.Rows[0].SourceRow != 5 {
		t.Errorf("логист B, строки: %+v", view.Rows)
	}
	failed("логист B", cargoB, path+"/marks/6", http.StatusNotFound, "Строка не найдена")

	cargoC := as(repo, shipCargo3, repository.RoleCargo)
	if response := markingGet(cargoC, "/api/marking/files"); response.Code != http.StatusOK || response.Body.String() != "[]" {
		t.Errorf("логист C, список: %d %s", response.Code, response.Body.String())
	}
	for _, target := range []string{path, path + "/photos", path + "/photos/5", path + "/marks/5", path + "/rows/5/codes.xlsx", path + "/codes.xlsx?rows=5"} {
		failed("логист C", cargoC, target, http.StatusNotFound, "Файл не найден")
	}
	failed("логист A, заказа нет", cargoA, markingPath(999), http.StatusNotFound, "Файл не найден")
	failed("логист A, коды заказа, которого нет", cargoA, markingPath(999)+"/marks/5", http.StatusNotFound, "Файл не найден")

	decodeShipment(t, markingSend(cargoB, http.MethodPost, shipmentPath(2, "reject"), `{"note":"не наш груз"}`), http.StatusOK)
	if response := markingGet(cargoB, "/api/marking/files"); response.Code != http.StatusOK || response.Body.String() != "[]" {
		t.Errorf("логист B после отклонения, список: %d %s", response.Code, response.Body.String())
	}
	failed("логист B после отклонения", cargoB, path+"/marks/5", http.StatusNotFound, "Файл не найден")
	if codes := rowCodes(t, cargoA, id, 5); !slices.Equal(codes, five[:2]) {
		t.Errorf("логист A после отклонения B: %v", codes)
	}
}

// Строка, отклонённая логистом и отправленная ему снова новой передачей, — снова его: в заказе, в списке (rows 2, ждут
// приёмки обе), коды — только коды новой передачи.
func TestMarkingCargoRowShippedAgain(t *testing.T) {
	repo, id := cargoRowsOrder(t)
	cargo := as(repo, shipCargo, repository.RoleCargo)
	path := markingPath(id)
	if response := markingGet(cargo, path+"/marks/6"); response.Code != http.StatusNotFound {
		t.Fatalf("строка 6 до повторной отправки: %d %s", response.Code, response.Body.String())
	}
	again := ship(t, repo, id, `[{"fileId":{file},"sourceRow":6,"count":2}]`)
	var want []string
	for _, code := range repo.codes {
		if code.FileID == id && code.SourceRow == 6 && repo.shipped[code.Code] == again {
			want = append(want, code.Code)
		}
	}
	if codes := rowCodes(t, cargo, id, 6); len(want) != 2 || !slices.Equal(codes, want) {
		t.Errorf("коды строки 6: %v, ждали %v", codes, want)
	}
	if view := decodeMarks(t, markingGet(cargo, path)); len(view.Rows) != 2 || view.Rows[0].SourceRow != 5 || view.Rows[1].SourceRow != 6 {
		t.Errorf("строки логиста: %+v", view.Rows)
	}
	if item := cargoListItem(t, cargo); item["rows"] != float64(2) || item["cargoWaiting"] != float64(2) || item["accepted"] != float64(0) {
		t.Errorf("список: %v", item)
	}
}

// Фото логисту: превью — только его строк (те же, что у администратора), фото чужой строки — 404 «Строка не найдена»;
// после повторной отправки строки 6 — её превью и фото есть.
func TestMarkingCargoPhotos(t *testing.T) {
	noTempLeft(t)
	repo, id := cargoRowsOrder(t)
	data, err := os.ReadFile(filepath.Join("..", "service", "marking", "testdata", "volkova_order.xls"))
	if err != nil {
		t.Fatal(err)
	}
	key, err := repo.store.PutMarkingSource(context.Background(), 1, "заказ.xls", bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	repo.files[id].SourceKey, repo.files[id].Sheet, repo.files[id].Name = key, "Обработка", "заказ.xls"
	thumbs := func(server *Server) map[string]string {
		t.Helper()
		response := markingGet(server, markingPath(id)+"/photos")
		var body struct {
			Photos map[string]string `json:"photos"`
		}
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &body) != nil || body.Photos == nil {
			t.Fatalf("превью: %d %.200s", response.Code, response.Body.String())
		}
		return body.Photos
	}
	all := thumbs(as(repo, 5, repository.RoleAdmin))
	if len(all) < 2 || all["6"] == "" {
		t.Fatalf("превью администратора: %d, строка 6 %v", len(all), all["6"] != "")
	}
	only := func(rows ...string) map[string]string {
		out := map[string]string{}
		for _, row := range rows {
			if thumb, ok := all[row]; ok {
				out[row] = thumb
			}
		}
		return out
	}
	cargo := as(repo, shipCargo, repository.RoleCargo)
	if got := thumbs(cargo); !maps.Equal(got, only("5")) {
		t.Errorf("превью логиста: строки %v", slices.Sorted(maps.Keys(got)))
	}
	if response := markingGet(cargo, markingPath(id)+"/photos/6"); response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "Строка не найдена") {
		t.Errorf("фото чужой строки: %d %s", response.Code, response.Body.String())
	}
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":6,"count":1}]`)
	if got := thumbs(cargo); !maps.Equal(got, only("5", "6")) {
		t.Errorf("превью логиста после повторной отправки: строки %v", slices.Sorted(maps.Keys(got)))
	}
	if photo := markingGet(cargo, markingPath(id)+"/photos/6"); photo.Code != http.StatusOK || !bytes.HasPrefix(photo.Body.Bytes(), []byte("\x89PNG")) {
		t.Errorf("фото своей строки: %d %.40q", photo.Code, photo.Body.String())
	}
}

// Логист с доступом к заказу только читает: любой не-GET маршрут «Маркировок» и GET вне белого списка — 403
// (code forbidden), ни заказ, ни коды, ни передачи, ни настройки не меняются.
func TestMarkingCargoReadOnly(t *testing.T) {
	repo, id := cargoRowsOrder(t)
	cargo := as(repo, shipCargo, repository.RoleCargo)
	file := markingPath(id)
	if response := markingGet(cargo, file); response.Code != http.StatusOK {
		t.Fatalf("заказ логисту не виден: %d %s", response.Code, response.Body.String())
	}
	readOnly := "Логистика только просматривает свои строки заказов"
	for _, route := range []struct{ method, path, body, message string }{
		{http.MethodPost, "/api/marking/files", "", readOnly},
		{http.MethodPut, file, `{"sheet":"Sheet1","rows":[]}`, readOnly},
		{http.MethodDelete, file, "", readOnly},
		{http.MethodPost, file + "/sheet", `{"sheet":"Sheet1"}`, readOnly},
		{http.MethodPost, file + "/check", "", readOnly},
		{http.MethodPost, file + "/photo-kinds", "", readOnly},
		{http.MethodPost, file + "/photo-names", "", readOnly},
		{http.MethodPost, file + "/rules", "", readOnly},
		{http.MethodPost, file + "/submit", "", readOnly},
		{http.MethodPost, file + "/withdraw", "", readOnly},
		{http.MethodPost, file + "/return", "", readOnly},
		{http.MethodPost, file + "/take", "", readOnly},
		{http.MethodPost, file + "/release", "", readOnly},
		{http.MethodPut, file + "/assignee", `{"importerId":2}`, readOnly},
		{http.MethodPost, file + "/rows/5/applied", `{"applied":false}`, readOnly},
		{http.MethodPost, file + "/rows/applied", `{"rows":[5],"applied":false}`, readOnly},
		{http.MethodPut, file + "/stages", `{"rows":[5],"stage":"rejected","note":"x"}`, readOnly},
		{http.MethodGet, file + "/shipments", "", readOnly},
		{http.MethodPut, "/api/marking/ai", `{"firstEnabled":true,"secondEnabled":true}`, ""},
		{http.MethodPut, "/api/marking/rules", `{"groups":[]}`, ""},
		{http.MethodPost, "/api/marking/options", `{}`, ""},
		{http.MethodPut, "/api/marking/options", `{}`, ""},
		{http.MethodDelete, "/api/marking/options", `{}`, ""},
		{http.MethodGet, "/api/marking/clients", "", ""},
		{http.MethodGet, "/api/marking/ai", "", ""},
		{http.MethodGet, "/api/marking/rules", "", ""},
		{http.MethodGet, "/api/marking/stock", "", ""},
		{http.MethodGet, "/api/marking/cargos", "", ""},
		{http.MethodGet, "/api/marking/importer-stock", "", ""},
	} {
		before, codes, shipments, settings := *repo.files[id], slices.Clone(repo.codes), shipState(repo), maps.Clone(repo.settings)
		response := serveMarking(cargo, true, httptest.NewRequest(route.method, route.path, strings.NewReader(route.body)))
		if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), `"code":"forbidden"`) ||
			!strings.Contains(response.Body.String(), route.message) {
			t.Errorf("логист %s %s: %d %s", route.method, route.path, response.Code, response.Body.String())
		}
		if !reflectEqualFile(before, *repo.files[id]) || !slices.Equal(codes, repo.codes) || shipState(repo) != shipments ||
			!maps.Equal(settings, repo.settings) {
			t.Errorf("логист %s %s: изменены данные", route.method, route.path)
		}
	}
}
