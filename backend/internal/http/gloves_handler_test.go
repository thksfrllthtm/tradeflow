package httpapi

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io/fs"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/config"
	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/auth"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/gloves"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/goods"
	"github.com/xuri/excelize/v2"
)

// gloveModels — справочник моделей в памяти.
type gloveModels struct{ saved []repository.GloveModel }

func (r *gloveModels) GloveModelsByKeys(context.Context, []string) ([]repository.GloveModel, error) {
	return nil, nil
}
func (r *gloveModels) GloveModels(context.Context) ([]repository.GloveModel, error) { return nil, nil }
func (r *gloveModels) UpsertGloveModels(_ context.Context, models []repository.GloveModel) error {
	r.saved = models
	return nil
}

func glovesServer(role string) (*Server, *gloveModels) {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
	server.auth = auth.NewAuthService(sessionUser{user: repository.User{ID: 1, Email: "a@test", Role: role}}, time.Hour)
	server.goods = goods.NewGoodsService() // без базы: ставки — из снимка строки
	repo := &gloveModels{}
	server.gloves = gloves.NewService(repo, nil)
	return server, repo
}

// glovesUpload — запрос разбора: files — поле формы → {имя файла, файл из testdata сервиса}.
func glovesUpload(t *testing.T, files map[string][2]string) *http.Request {
	t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	for field, file := range files {
		data, err := os.ReadFile("../service/gloves/testdata/" + file[1])
		if err != nil {
			t.Fatal(err)
		}
		part, err := form.CreateFormFile(field, file[0])
		if err != nil {
			t.Fatal(err)
		}
		if _, err := part.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	form.Close()
	request := httptest.NewRequest(http.MethodPost, "/api/gloves/parse", &body)
	request.Header.Set("Content-Type", form.FormDataContentType())
	return request
}

// Права: без входа 401, без раздела «Сметы» 403; импортёру с открытыми сметами раздел доступен. Базы нет: список партий
// пуст, любая партия — 404.
func TestGlovesAccess(t *testing.T) {
	for _, route := range []struct {
		method, path string
		allowed      int // ответ тому, кому раздел открыт
	}{
		{http.MethodPost, "/api/gloves/parse", http.StatusBadRequest},
		{http.MethodPost, "/api/gloves/parse-wagon", http.StatusBadRequest},
		{http.MethodPost, "/api/gloves/check", http.StatusBadRequest},
		{http.MethodPost, "/api/gloves/models", http.StatusBadRequest},
		{http.MethodPost, "/api/gloves/documents", http.StatusBadRequest},
		{http.MethodGet, "/api/gloves/batches", http.StatusOK},
		{http.MethodGet, "/api/gloves/batches/1/files", http.StatusNotFound},
		{http.MethodPut, "/api/gloves/batches/1/files", http.StatusNotFound},
		{http.MethodGet, "/api/gloves/batches/1/files/detail", http.StatusNotFound},
	} {
		path := route.method + " " + route.path
		send := func(role string, access repository.SectionAccess, signedIn bool) int {
			server, _ := glovesServer(role)
			server.auth = auth.NewAuthService(sessionUser{user: repository.User{ID: 1, Role: role, Access: access}}, time.Hour)
			return serveMarking(server, signedIn, httptest.NewRequest(route.method, route.path, strings.NewReader("не JSON"))).Code
		}
		if code := send(repository.RoleAdmin, nil, false); code != http.StatusUnauthorized {
			t.Errorf("без входа %s: %d", path, code)
		}
		for _, role := range []string{repository.RoleTranslator, repository.RoleAccountant, repository.RoleImporter, repository.RoleClient, repository.RoleCargo} {
			if code := send(role, nil, true); code != http.StatusForbidden {
				t.Errorf("%s %s: %d", role, path, code)
			}
		}
		if code := send(repository.RoleInvoicer, nil, true); code != route.allowed {
			t.Errorf("инвойсер %s: %d", path, code)
		}
		if code := send(repository.RoleImporter, repository.SectionAccess{repository.SectionEstimates: true}, true); code != route.allowed {
			t.Errorf("импортёр со сметами %s: %d", path, code)
		}
	}
}

func TestGlovesParse(t *testing.T) {
	server, _ := glovesServer(repository.RoleInvoicer)
	detail, wagon := [2]string{"手套明细.xlsx", "detail_gl60.xlsx"}, [2]string{"вагон.XLS", "wagon_gl60.xls"}
	response := serveMarking(server, true, glovesUpload(t, map[string][2]string{"detail": detail, "wagon": wagon}))
	var result gloves.ParseResult
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &result) != nil {
		t.Fatalf("%d %.300s", response.Code, response.Body.String())
	}
	if len(result.Rows) != 15 || result.Wagon == nil || len(result.Wagon.Lines) != 4 {
		t.Fatalf("строк %d, вагон %+v", len(result.Rows), result.Wagon)
	}
	response = serveMarking(server, true, glovesUpload(t, map[string][2]string{"detail": detail}))
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"wagon":null`) {
		t.Errorf("без вагона: %d %.300s", response.Code, response.Body.String())
	}
	for name, tc := range map[string]struct {
		files map[string][2]string
		want  string
	}{
		"нет detail":        {map[string][2]string{"wagon": wagon}, "Загрузите файл поставщика"},
		"detail не xlsx":    {map[string][2]string{"detail": {"файл.xls", "wagon_gl60.xls"}}, "Файл поставщика — только Excel .xlsx"},
		"вагон не Excel":    {map[string][2]string{"detail": detail, "wagon": {"вагон.pdf", "wagon_gl60.xls"}}, "Файл вагона — Excel .xls или .xlsx"},
		"detail не таблица": {map[string][2]string{"detail": {"файл.xlsx", "wagon_gl60.xls"}}, "Файл поставщика не читается: нужен файл Excel .xlsx"},
	} {
		if response := serveMarking(server, true, glovesUpload(t, tc.files)); response.Code != http.StatusBadRequest || errorMessage(response) != tc.want {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
}

func TestGlovesCheck(t *testing.T) {
	server, _ := glovesServer(repository.RoleInvoicer)
	check := func(body string) *httptest.ResponseRecorder {
		return markingSend(server, http.MethodPost, "/api/gloves/check", body)
	}
	const wagon = `"wagon":{"lines":[{"group":"rubber","name":"乳胶手套","places":"10","pairs":"100","grossKg":"50"}],"total":null}`
	row := `{"code":"` + gloves.SampleNames[0].Code + `","places":"10","pairs":"100","grossKg":"50"}`
	if response := check(`{"rows":[` + row + `],` + wagon + `}`); response.Code != http.StatusOK || response.Body.String() != `{"warnings":[]}` {
		t.Errorf("сходится: %d %s", response.Code, response.Body.String())
	}
	response := check(`{"rows":[` + strings.Replace(row, `"10"`, `"9"`, 1) + `],` + wagon + `}`)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), "Итого мест: в файле поставщика 9, в файле вагона 10") {
		t.Errorf("не сходится: %d %s", response.Code, response.Body.String())
	}
	for name, body := range map[string]string{
		"нет вагона": `{"rows":[]}`, "вагон null": `{"rows":[],"wagon":null}`, "не JSON": `{`,
		"много строк": `{"rows":[` + strings.Repeat("{},", maxGloveCheckRows) + `{}],` + wagon + `}`,
	} {
		if response := check(body); response.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
}

// Число с огромной степенью в любом поле — 400, а не долгое сложение.
func TestGlovesCheckHugeNumbers(t *testing.T) {
	server, _ := glovesServer(repository.RoleInvoicer)
	const good = `{"code":"","places":"1","pairs":"1","grossKg":"1"}`
	for _, field := range []string{"places", "pairs", "grossKg"} {
		for _, number := range []string{`"1e999999999"`, `1e999999999`, `"1e-999999999"`} {
			bad := strings.Replace(good, `"`+field+`":"1"`, `"`+field+`":`+number, 1)
			for name, body := range map[string]string{
				"строка": `{"rows":[` + good + `,` + bad + `],"wagon":{"lines":[],"total":null}}`,
				"вагон":  `{"rows":[` + good + `],"wagon":{"lines":[` + bad + `],"total":null}}`,
				"итого":  `{"rows":[` + good + `],"wagon":{"lines":[],"total":` + bad + `}}`,
			} {
				if response := markingSend(server, http.MethodPost, "/api/gloves/check", body); response.Code != http.StatusBadRequest || errorMessage(response) != "Проверьте строки партии" {
					t.Errorf("%s, %s %s: %d %.200s", name, field, number, response.Code, response.Body.String())
				}
			}
		}
	}
}

func TestGlovesModels(t *testing.T) {
	server, repo := glovesServer(repository.RoleInvoicer)
	const path = "/api/gloves/models"
	response := markingSend(server, http.MethodPost, path, `{"models":[{"model":"K点","name":"Перчатки","code":"123","brand":""}]}`)
	if response.Code != http.StatusBadRequest || errorMessage(response) != "Модель K点: код ТН ВЭД — ровно 10 цифр" || repo.saved != nil {
		t.Errorf("плохой код: %d %s, записано %v", response.Code, response.Body.String(), repo.saved)
	}
	response = serveHandler(http.MethodPost, path, path, `{"models":[{"model":"K点","name":"Перчатки","code":"6116102000","brand":"Капкан"}]}`, server.saveGloveModels)
	if response.Code != http.StatusNoContent || len(repo.saved) != 1 || repo.saved[0].Brand != "Капкан" || *repo.saved[0].UpdatedBy != 1 {
		t.Errorf("запись: %d %s, %+v", response.Code, response.Body.String(), repo.saved)
	}
}

func TestGlovesDocuments(t *testing.T) {
	server, _ := glovesServer(repository.RoleInvoicer)
	input := goods.GoodsCalculationInput{
		AssessmentDate: "2026-12-29", UsdKzt: "500", DeliveryMode: "total", DeliveryTotalUsd: "840", PackageWeightKg: "0.3",
		Gloves: &goods.GlovesBatch{Number: "ГЛ-61", InvoiceDate: "2026-12-29", Brands: map[string]string{"a": "Капкан"}},
		Items: []goods.GoodsItemInput{{ID: "a", Name: gloves.SampleNames[0].Name, Code: "4015190000", Pairs: "2400", Places: "10", PairsPerPlace: "240",
			GrossKg: "150", NetSource: "calculated", PricePerPair: "0.25", CostCurrency: "USD",
			DirectorySnapshot: map[string]any{"name": "Перчатки", "code": "4015190000", "duty": map[string]any{"type": "percentage", "percent": "5"},
				"vat": map[string]any{"type": "percentage", "percent": "12"}}}},
	}
	send := func() *httptest.ResponseRecorder {
		body, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		return markingSend(server, http.MethodPost, "/api/gloves/documents", string(body))
	}
	response := send()
	if response.Code != http.StatusOK || response.Header().Get("Content-Type") != "application/zip" {
		t.Fatalf("%d %.300s", response.Code, response.Body.String())
	}
	if got := response.Header().Get("Content-Disposition"); got != `attachment; filename="gloves.zip"; filename*=UTF-8''%D0%93%D0%9B-61.zip` {
		t.Errorf("Content-Disposition: %s", got)
	}
	archive, err := zip.NewReader(bytes.NewReader(response.Body.Bytes()), int64(response.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, file := range archive.File {
		names = append(names, file.Name)
	}
	want, pdf := []string{"ГЛ-61.xlsx", "ГЛ-61 Марка.xlsx", "Спецификация ГЛ-61.docx", "Транспортные расходы ГЛ-61.docx"}, "missing"
	_, noSoffice := exec.LookPath("soffice")
	_, noLibreoffice := exec.LookPath("libreoffice")
	if noSoffice == nil || noLibreoffice == nil {
		want, pdf = append(want, "Спецификация ГЛ-61.pdf"), ""
	}
	if !slices.Equal(names, want) || response.Header().Get("X-Gloves-Pdf") != pdf {
		t.Errorf("файлы %q, X-Gloves-Pdf %q", names, response.Header().Get("X-Gloves-Pdf"))
	}

	input.Items[0].PricePerPair = ""
	if response := send(); response.Code != http.StatusBadRequest || errorMessage(response) != "Строка 1: нет цены. Сначала подберите цены под кассу" {
		t.Errorf("без цены: %d %s", response.Code, response.Body.String())
	}
	input.Gloves = nil
	if response := send(); response.Code != http.StatusBadRequest || errorMessage(response) != "У сметы нет данных партии перчаток" {
		t.Errorf("без партии: %d %s", response.Code, response.Body.String())
	}
}

// Числа документов — из расчёта сметы. Ожидания посчитаны вручную (курс 500, доставка 840 по весу брутто, сбор
// 20000 поровну):
//
//	строка a: 24000 × 0.1234 = 2961.60; нетто 1500.5 − 0.3 × 100 = 1470.5; доставка 840 × 1500.5 / 2000 = 630.21;
//	  ТС (2961.60 + 630.21) × 500 = 1795905; пошлина 5 % = 89795.25; НДС 16 % × (1795905 + 89795.25 + 10000) = 303312.04
//	строка c: 1200 × 0.5 = 600; нетто 499.5 − 0.3 × 10 = 496.5; доставка 209.79;
//	  ТС (600 + 209.79) × 500 = 404895; пошлина 10 % = 40489.50; НДС 16 % × (404895 + 40489.50 + 10000) = 72861.52
//	растаможка: 89795.25 + 40489.50 + 303312.04 + 72861.52 + 20000 = 526458.31
//	касса 11000.5 × 500 = 5500250; остаток 5500250 − 526458.31 = 4973791.69
func TestGlovesDocumentsNumbers(t *testing.T) {
	server, _ := glovesServer(repository.RoleInvoicer)
	item := func(id, name, code, pairs, places, perPlace, gross, price, duty string) goods.GoodsItemInput {
		return goods.GoodsItemInput{ID: id, Name: name, Code: code, Pairs: pairs, Places: places, PairsPerPlace: perPlace, GrossKg: gross,
			NetSource: "calculated", PricePerPair: price, CostCurrency: "USD",
			DirectorySnapshot: map[string]any{"name": "Карточка", "code": code, "duty": map[string]any{"type": "percentage", "percent": duty},
				"vat": map[string]any{"type": "percentage", "percent": "16"}}}
	}
	input := goods.GoodsCalculationInput{
		AssessmentDate: "2026-12-29", UsdKzt: "500", DeliveryMode: "total", DeliveryTotalUsd: "840", PackageWeightKg: "0.3", CustomsFeeKzt: "20000",
		ResultTools: &goods.GoodsResultTools{Budget: &goods.GoodsBudgetState{Amount: "11000.5"}},
		Gloves:      &goods.GlovesBatch{Number: "GL-61", InvoiceDate: "2026-12-29", Brands: map[string]string{"b": "Чужая", "c": "Капкан"}},
		Items: []goods.GoodsItemInput{
			item("a", "Перчатки резиновые", "4015190000", "24000", "100", "240", "1500.5", "0.1234", "5"),
			item("b", "Перчатки выключенные", "6116930000", "700", "7", "100", "70", "9.99", "5"),
			item("c", "Перчатки с покрытием", "6116102000", "1200", "10", "120", "499.5", "0.5", "10"),
		},
	}
	input.Items[1].Excluded = true
	body, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	response := markingSend(server, http.MethodPost, "/api/gloves/documents", string(body))
	if response.Code != http.StatusOK {
		t.Fatalf("%d %.300s", response.Code, response.Body.String())
	}
	read := func(archive []byte, name string) []byte {
		t.Helper()
		files, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
		if err != nil {
			t.Fatal(err)
		}
		data, err := fs.ReadFile(files, name)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}

	invoice := map[string]string{
		"B21": "Перчатки резиновые", "C21": "24000", "D21": "100", "E21": "1500.5", "F21": "1470.5", "G21": "4015190000", "H21": "0.1234", "I21": "2961.6",
		"B22": "Перчатки с покрытием", "C22": "1200", "D22": "10", "E22": "499.5", "F22": "496.5", "G22": "6116102000", "H22": "0.5", "I22": "600",
		"B23": "итого/总计", "D23": "110", "E23": "2000", "F23": "1967", "I23": "3561.6",
	}
	marka := map[string]string{"J21": "", "J22": "Капкан", "E25": "840", "G25": "11000.5", "G26": "500", "G28": "5500250", "G30": "526458.31", "G32": "4973791.69"}
	for name, wants := range map[string][]map[string]string{"GL-61.xlsx": {invoice}, "GL-61 Марка.xlsx": {invoice, marka}} {
		book, err := excelize.OpenReader(bytes.NewReader(read(response.Body.Bytes(), name)))
		if err != nil {
			t.Fatal(err)
		}
		defer book.Close()
		for _, want := range wants {
			for cell, value := range want {
				if got, err := book.GetCellValue("Лист1", cell, excelize.Options{RawCellValue: true}); err != nil || got != value {
					t.Errorf("%s %s = %q, нужно %q (%v)", name, cell, got, value, err)
				}
			}
		}
		if found, err := book.SearchSheet("Лист1", "Перчатки выключенные"); err != nil || len(found) != 0 {
			t.Errorf("%s: выключенная строка в %v (%v)", name, found, err)
		}
	}

	var texts []string
	document := read(read(response.Body.Bytes(), "Спецификация GL-61.docx"), "word/document.xml")
	for _, text := range regexp.MustCompile(`<w:t(?: [^>]*)?>([^<]*)</w:t>`).FindAllSubmatch(document, -1) {
		texts = append(texts, string(text[1]))
	}
	spec := strings.Join(texts, "|")
	if !strings.Contains(spec, "|Перчатки резиновые|24000|0,1234|2961,60|Перчатки с покрытием|1200|0,5000|600,00|") || strings.Contains(spec, "выключенные") {
		t.Errorf("спецификация: %s", spec)
	}
}

// Подсказку по фото просим у основной модели агента; не смотрит фото — ошибка без запроса.
func TestGlovesVisionUsesMainModel(t *testing.T) {
	var asked []string
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Model string }
		_ = json.NewDecoder(r.Body).Decode(&body)
		asked = append(asked, body.Model)
		_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"{\"index\":1}"},"finish_reason":"stop"}]}`))
	}))
	defer model.Close()
	for _, sees := range []bool{true, false} {
		asked = nil
		server := NewServer(nil, config.Config{TNVEDAIAPIKey: "key", TNVEDAIBaseURL: model.URL, TNVEDAIModel: "main-model", TNVEDAIVision: sees})
		reply, err := glovesVision{server.agent}.AskJSONImages(t.Context(), "system", "user", []string{"data:image/png;base64,AA=="})
		if sees && (err != nil || reply != `{"index":1}` || !slices.Equal(asked, []string{"main-model"})) || !sees && (err == nil || asked != nil) {
			t.Errorf("фото %v: %q %v, спросили %v", sees, reply, err, asked)
		}
	}
}
