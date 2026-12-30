package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/config"
	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/auth"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/gloves"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/goods"
)

// glovesUploadTo — glovesUpload на другой адрес.
func glovesUploadTo(t *testing.T, method, path string, files map[string][2]string) *http.Request {
	t.Helper()
	request := glovesUpload(t, files)
	request.Method, request.URL.Path = method, path
	return request
}

// zeros — бесконечные нули: большой файл запроса без памяти под него.
type zeros struct{}

func (zeros) Read(p []byte) (int, error) { clear(p); return len(p), nil }

// glovesBigUpload — запрос с одним файлом из size нулей.
func glovesBigUpload(method, path, field, name string, size int64) *http.Request {
	head := "--big\r\nContent-Disposition: form-data; name=\"" + field + "\"; filename=\"" + name + "\"\r\n\r\n"
	request := httptest.NewRequest(method, path, io.MultiReader(strings.NewReader(head), io.LimitReader(zeros{}, size), strings.NewReader("\r\n--big--\r\n")))
	request.Header.Set("Content-Type", "multipart/form-data; boundary=big")
	return request
}

// serveGlovesUpload отправляет запрос и убирает временные файлы формы, как это делает http.Server.
func serveGlovesUpload(server *Server, request *http.Request) *httptest.ResponseRecorder {
	response := serveMarking(server, true, request)
	if request.MultipartForm != nil {
		_ = request.MultipartForm.RemoveAll()
	}
	return response
}

func TestGlovesParseWagon(t *testing.T) {
	server, _ := glovesServer(repository.RoleInvoicer)
	const path = "/api/gloves/parse-wagon"
	response := serveMarking(server, true, glovesUploadTo(t, http.MethodPost, path, map[string][2]string{"wagon": {"вагон.XLS", "wagon_gl60.xls"}}))
	var result struct{ Wagon gloves.Wagon }
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &result) != nil {
		t.Fatalf("%d %.300s", response.Code, response.Body.String())
	}
	var got []string
	for _, line := range result.Wagon.Lines {
		got = append(got, line.Places.String()+" "+line.Pairs.String()+" "+line.GrossKg.String())
	}
	if want := []string{"500 309600 15200", "422 261200 11110", "280 112000 10640", "250 30000 7950"}; !slices.Equal(got, want) {
		t.Errorf("строки вагона %q, ждали %q", got, want)
	}
	if total := result.Wagon.Total; total == nil || total.Places.String() != "1452" || total.Pairs.String() != "712800" || total.GrossKg.String() != "44900" {
		t.Errorf("итого: %+v", total)
	}
	for name, tc := range map[string]struct {
		request *http.Request
		want    string
	}{
		"нет файла":         {glovesUploadTo(t, http.MethodPost, path, nil), "Загрузите файл вагона"},
		"файл в чужом поле": {glovesUploadTo(t, http.MethodPost, path, map[string][2]string{"detail": {"файл.xlsx", "detail_gl60.xlsx"}}), "Загрузите файл вагона"},
		"не Excel":          {glovesUploadTo(t, http.MethodPost, path, map[string][2]string{"wagon": {"вагон.pdf", "wagon_gl60.xls"}}), "Файл вагона — Excel .xls или .xlsx"},
		"не таблица":        {glovesUploadTo(t, http.MethodPost, path, map[string][2]string{"wagon": {"вагон.xlsx", "wagon_gl60.xls"}}), "Файл вагона не читается: нужен файл Excel .xls или .xlsx"},
		"больше 20 МБ":      {glovesBigUpload(http.MethodPost, path, "wagon", "a.xls", 20<<20+1), "Файл вагона — до 20 МБ"},
		"запрос велик":      {glovesBigUpload(http.MethodPost, path, "wagon", "a.xls", 22<<20), "Файл вагона — до 20 МБ"},
		"не форма":          {httptest.NewRequest(http.MethodPost, path, strings.NewReader("{}")), "Файл вагона не прочитан"},
	} {
		if response := serveGlovesUpload(server, tc.request); response.Code != http.StatusBadRequest || errorMessage(response) != tc.want {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
}

// Без базы: партий нет — пустой список (не null), номер не числом — 400, любая партия — 404.
func TestGloveBatchesWithoutDatabase(t *testing.T) {
	server, _ := glovesServer(repository.RoleInvoicer)
	if response := markingGet(server, "/api/gloves/batches"); response.Code != http.StatusOK || response.Body.String() != `{"batches":[]}` {
		t.Errorf("список: %d %s", response.Code, response.Body.String())
	}
	for id, want := range map[string]int{"abc": http.StatusBadRequest, "0": http.StatusBadRequest, "-1": http.StatusBadRequest, "1": http.StatusNotFound} {
		for _, route := range [][2]string{{http.MethodGet, "/files"}, {http.MethodPut, "/files"}, {http.MethodGet, "/files/detail"}, {http.MethodGet, "/files/wagon"}} {
			if response := markingSend(server, route[0], "/api/gloves/batches/"+id+route[1], ""); response.Code != want {
				t.Errorf("%s %s%s: %d %s", route[0], id, route[1], response.Code, response.Body.String())
			}
		}
	}
}

func TestStoredFileName(t *testing.T) {
	for name, want := range map[string]string{
		"手套 明细.xlsx":                      "手套 明细.xlsx",
		"/tmp/папка/файл.xlsx":            "файл.xlsx",
		`C:\Users\me\файл.xlsx`:           "файл.xlsx",
		`../..\файл.xls`:                  "файл.xls",
		"фа\x00й\r\nл\t.xlsx":             "файл.xlsx",
		"фа\xffйл.xls":                    "фа\uFFFDйл.xls",
		strings.Repeat("я", 250) + ".xls": strings.Repeat("я", 250) + ".xls",
	} {
		if got := storedFileName(name); got != want {
			t.Errorf("%q: %q, ждали %q", name, got, want)
		}
	}
	// Длинное имя обрезается до 255 символов, расширение остаётся целым.
	long := storedFileName(strings.Repeat("я", 300) + ".xlsx")
	if got := utf8.RuneCountInString(long); got != 255 || !strings.HasSuffix(long, ".xlsx") {
		t.Errorf("длинное имя: %d символов, конец %q", got, long[len(long)-10:])
	}
}

// Партии и их файлы целиком на настоящей базе (TEST_DATABASE_URL, иначе тест пропускается): сотрудник видит и меняет только
// свои партии, администратор — все; смета без блока gloves — не партия. Свои сотрудники и сметы в конце удаляются.
func TestGloveBatchesDatabase(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL не задан")
	}
	database, err := repository.Open(databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	signIn := func(name, role string) (*Server, int64) {
		t.Helper()
		user, err := database.CreateEmployee(ctx, repository.User{Name: name, PasswordHash: "hash", Role: role, Email: fmt.Sprintf("glove-batches-%d@test.kz", time.Now().UnixNano())})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := database.DeleteUser(ctx, user.ID, user.ID); err != nil {
				t.Errorf("уборка: %v", err)
			}
		})
		server := NewServer(database, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
		server.auth = auth.NewAuthService(sessionUser{user: user}, time.Hour)
		return server, user.ID
	}
	owner, ownerID := signIn("Анна", repository.RoleInvoicer)
	other, _ := signIn("Борис", repository.RoleInvoicer)
	admin, _ := signIn("Админ", repository.RoleAdmin)

	estimates := goods.NewGoodsEstimateService(database)
	estimate := func(name, patch string) int64 {
		t.Helper()
		created, err := estimates.CreateEstimate(ctx, ownerID, goods.GoodsEstimateInput{Name: name, AssessmentDate: "2026-12-29"})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := estimates.DeleteEstimate(ctx, created.ID, ownerID); err != nil && !errors.Is(err, repository.ErrNotFound) {
				t.Errorf("уборка: %v", err)
			}
		})
		var draft goods.GoodsDraftPatch
		if err := json.Unmarshal([]byte(patch), &draft); err != nil {
			t.Fatal(err)
		}
		if _, err := estimates.PatchEstimateDraft(ctx, created.ID, ownerID, draft); err != nil {
			t.Fatal(err)
		}
		return created.ID
	}
	plain := estimate("Обычная", `{"input":{"items":[]}}`)
	batch := estimate("Имя сметы", `{"input":{"gloves":{"number":"GL-61","invoiceDate":"2026-12-29","wagon":"7701346","models":{"a":"K点"},"wagonTotals":{"lines":[{"places":"10"}],"total":null}},
		"items":[{"id":"a","places":"100","pairs":"24000"},{"id":"b","places":"7","pairs":"700","excluded":true}],"resultTools":{"budget":{"amount":"11000.5","gapMin":"-50","gapMax":"100"}}},
		"result":{"usdKzt":"500","items":[],"totals":{"totalCostUsd":"2961.60","customsPaymentsKzt":"526458.31"}}}`)

	record, err := estimates.GetEstimate(ctx, batch, ownerID)
	if err != nil {
		t.Fatal(err)
	}
	var totals any
	if saved := record.Input.Gloves; saved == nil || saved.Models["a"] != "K点" || json.Unmarshal(saved.WagonTotals, &totals) != nil ||
		!reflect.DeepEqual(totals, map[string]any{"lines": []any{map[string]any{"places": "10"}}, "total": nil}) {
		t.Errorf("открытая партия: %+v", saved)
	}

	// Список. В базе могут быть и другие партии: у администратора ищем свои.
	list := func(server *Server) (mine []goods.GloveBatchSummary, count int) {
		t.Helper()
		response := markingGet(server, "/api/gloves/batches")
		var body struct{ Batches []goods.GloveBatchSummary }
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &body) != nil {
			t.Fatalf("список: %d %.300s", response.Code, response.Body.String())
		}
		for _, one := range body.Batches {
			if one.ID == batch || one.ID == plain {
				mine = append(mine, one)
			}
		}
		return mine, len(body.Batches)
	}
	want := goods.GloveBatchSummary{ID: batch, Number: "GL-61", InvoiceDate: "2026-12-29", Wagon: "7701346", Places: "100", Pairs: "24000",
		TotalCostUSD: "2961.60", CustomsPaymentsKZT: "526458.31", UsdKzt: "500", CashUSD: "11000.5", GapMin: "-50", GapMax: "100", UpdatedAt: record.UpdatedAt}
	if got, count := list(owner); count != 1 || len(got) != 1 || got[0] != want {
		t.Errorf("владелец: %+v, ждали %+v", got, want)
	}
	if got, count := list(other); count != 0 {
		t.Errorf("другой сотрудник: %d партий, %+v", count, got)
	}
	want.OwnerName = "Анна"
	if got, _ := list(admin); len(got) != 1 || got[0] != want {
		t.Errorf("администратор: %+v, ждали %+v", got, want)
	}

	// Файлы.
	address := func(id int64) string { return fmt.Sprintf("/api/gloves/batches/%d/files", id) }
	put := func(server *Server, id int64, files map[string][2]string) *httptest.ResponseRecorder {
		t.Helper()
		return serveGlovesUpload(server, glovesUploadTo(t, http.MethodPut, address(id), files))
	}
	expectFiles := func(step string, server *Server, want string) {
		t.Helper()
		if response := markingGet(server, address(batch)); response.Code != http.StatusOK || response.Body.String() != want {
			t.Errorf("%s: %d %s, ждали %s", step, response.Code, response.Body.String(), want)
		}
	}
	sample := func(name string) []byte {
		t.Helper()
		data, err := os.ReadFile("../service/gloves/testdata/" + name)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	detailData, wagonData := sample("detail_gl60.xlsx"), sample("wagon_gl60.xls")
	detail, wagon := [2]string{`C:\папка\手套 明细.XLSX`, "detail_gl60.xlsx"}, [2]string{"вагон.xls", "wagon_gl60.xls"}

	expectFiles("файлов ещё нет", owner, `{"files":[]}`)
	if response := markingGet(owner, address(batch)+"/detail"); response.Code != http.StatusNotFound || errorMessage(response) != "Файл не сохранён вместе с партией" {
		t.Errorf("скачать, когда файла нет: %d %s", response.Code, response.Body.String())
	}
	if response := put(owner, batch, map[string][2]string{"detail": detail, "wagon": wagon}); response.Code != http.StatusNoContent {
		t.Fatalf("запись: %d %s", response.Code, response.Body.String())
	}
	saved := fmt.Sprintf(`{"files":[{"kind":"detail","name":"手套 明细.XLSX","size":%d},{"kind":"wagon","name":"вагон.xls","size":%d}]}`, len(detailData), len(wagonData))
	expectFiles("владелец", owner, saved)
	expectFiles("администратор", admin, saved)

	// Чужая партия, смета без перчаток и отсутствующая — 404 по всем адресам, файлы на месте.
	for name, tc := range map[string]struct {
		server *Server
		id     int64
	}{
		"чужая партия": {other, batch}, "смета без перчаток": {owner, plain}, "смета без перчаток, администратор": {admin, plain}, "нет сметы": {admin, 1 << 60},
	} {
		for route, response := range map[string]*httptest.ResponseRecorder{
			"список": markingGet(tc.server, address(tc.id)), "файл": markingGet(tc.server, address(tc.id)+"/detail"),
			"запись": put(tc.server, tc.id, map[string][2]string{"wagon": {"чужой.xls", "wagon_gl60.xls"}}),
		} {
			if response.Code != http.StatusNotFound {
				t.Errorf("%s, %s: %d %.200s", name, route, response.Code, response.Body.String())
			}
		}
	}
	for name, tc := range map[string]struct {
		request *http.Request
		want    string
	}{
		"нет файлов":        {glovesUploadTo(t, http.MethodPut, address(batch), nil), "Загрузите файл поставщика или файл вагона"},
		"поставщик не xlsx": {glovesUploadTo(t, http.MethodPut, address(batch), map[string][2]string{"detail": {"файл.xls", "wagon_gl60.xls"}}), "Файл поставщика — только Excel .xlsx"},
		"вагон не Excel":    {glovesUploadTo(t, http.MethodPut, address(batch), map[string][2]string{"detail": detail, "wagon": {"вагон.pdf", "wagon_gl60.xls"}}), "Файл вагона — Excel .xls или .xlsx"},
		"поставщик велик":   {glovesBigUpload(http.MethodPut, address(batch), "detail", "a.xlsx", 64<<20+1), "Файл поставщика больше 64 МБ вместе с партией не сохраняется"},
		"вагон велик":       {glovesBigUpload(http.MethodPut, address(batch), "wagon", "a.xls", 64<<20+1), "Файл вагона больше 64 МБ вместе с партией не сохраняется"},
		"запрос велик":      {glovesBigUpload(http.MethodPut, address(batch), "detail", "a.xlsx", 130<<20), "Файл больше 64 МБ вместе с партией не сохраняется"},
	} {
		if response := serveGlovesUpload(owner, tc.request); response.Code != http.StatusBadRequest || errorMessage(response) != tc.want {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
	expectFiles("после отказов", owner, saved)

	download := func(server *Server, kind, name, contentType string, data []byte) string {
		t.Helper()
		response := markingGet(server, address(batch)+"/"+kind)
		if response.Code != http.StatusOK || response.Header().Get("Content-Type") != contentType || !bytes.Equal(response.Body.Bytes(), data) {
			t.Errorf("%s: %d %s, %d байт", kind, response.Code, response.Header().Get("Content-Type"), response.Body.Len())
		}
		disposition := response.Header().Get("Content-Disposition")
		if _, params, err := mime.ParseMediaType(disposition); err != nil || params["filename"] != name {
			t.Errorf("%s: имя %q, %v", kind, params["filename"], err)
		}
		return disposition
	}
	const xlsx, xls = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.ms-excel"
	if got := download(owner, "detail", "手套 明细.XLSX", xlsx, detailData); got != `attachment; filename="detail.xlsx"; filename*=UTF-8''%E6%89%8B%E5%A5%97%20%E6%98%8E%E7%BB%86.XLSX` {
		t.Errorf("Content-Disposition: %s", got)
	}
	download(admin, "wagon", "вагон.xls", xls, wagonData)
	if response := markingGet(owner, address(batch)+"/photo"); response.Code != http.StatusNotFound {
		t.Errorf("неизвестный вид: %d %s", response.Code, response.Body.String())
	}

	// Повторная загрузка заменяет только присланный файл; администратор пишет и в чужую партию.
	if response := put(admin, batch, map[string][2]string{"wagon": {"новый.xlsx", "detail_gl60.xlsx"}}); response.Code != http.StatusNoContent {
		t.Fatalf("замена: %d %s", response.Code, response.Body.String())
	}
	expectFiles("после замены", owner, fmt.Sprintf(`{"files":[{"kind":"detail","name":"手套 明细.XLSX","size":%d},{"kind":"wagon","name":"новый.xlsx","size":%[1]d}]}`, len(detailData)))
	download(owner, "wagon", "новый.xlsx", xlsx, detailData)

	// Смету удалили — файлов в базе нет.
	if err := estimates.DeleteEstimate(ctx, batch, ownerID); err != nil {
		t.Fatal(err)
	}
	if response := markingGet(owner, address(batch)); response.Code != http.StatusNotFound {
		t.Errorf("после удаления: %d %s", response.Code, response.Body.String())
	}
	if files, err := database.GloveBatchFiles(ctx, batch); err != nil || len(files) != 0 {
		t.Errorf("файлы удалённой партии: %+v, %v", files, err)
	}
}
