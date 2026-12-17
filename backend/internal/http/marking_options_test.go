package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
)

// Списки маркировок — состояние пакета marking: тесты здесь меняют его и не идут параллельно.

// resetMarkingOptions — после теста списки встроенные (LoadOptions с пустой настройкой).
func resetMarkingOptions(t *testing.T) {
	t.Helper()
	t.Cleanup(func() {
		marking.NewService(&markingRepository{settings: map[string]string{}}, nil, nil, nil).LoadOptions(context.Background())
	})
}

// optionsResponse — ответ POST/PUT/DELETE /api/marking/options.
type optionsResponse struct {
	Field   string   `json:"field"`
	Options []string `json:"options"`
	Added   []string `json:"added"`
	Value   string   `json:"value"`
}

func decodeOptions(t *testing.T, response *httptest.ResponseRecorder, keys ...string) optionsResponse {
	t.Helper()
	if response.Code != http.StatusOK {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	if got := jsonKeys(t, response.Body.Bytes()); !slices.Equal(got, keys) {
		t.Errorf("ключи %v, ожидались %v", got, keys)
	}
	var body optionsResponse
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	return body
}

func optionsQuery(field, value string) string {
	return "/api/marking/options?" + url.Values{"field": {field}, "value": {value}}.Encode()
}

// errorMessage — error.message ответа.
func errorMessage(response *httptest.ResponseRecorder) string {
	var body struct {
		Error struct{ Message string } `json:"error"`
	}
	json.Unmarshal(response.Body.Bytes(), &body)
	return body.Error.Message
}

var optionRoutes = []struct{ method, path, body string }{
	{http.MethodPost, "/api/marking/options", `{"field":"color","value":"Лунный камень"}`},
	{http.MethodPut, "/api/marking/options", `{"field":"color","value":"Лунный камень","to":"Опал"}`},
	{http.MethodDelete, optionsQuery("color", "Лунный камень"), ""},
}

// Свои значения списков — импортеру и администратору: без входа 401, клиенту и модератору 403 (requireRoles),
// сотрудникам без «Маркировок» 403 (requireMarking); отказ ничего не пишет.
func TestMarkingOptionsAccess(t *testing.T) {
	resetMarkingOptions(t)
	for _, route := range optionRoutes {
		server, repo := markingServer(repository.RoleAdmin)
		if response := serveMarking(server, false, httptest.NewRequest(route.method, route.path, strings.NewReader(route.body))); response.Code != http.StatusUnauthorized {
			t.Errorf("без входа %s: %d", route.method, response.Code)
		}
		for _, tc := range []struct{ role, message string }{
			{repository.RoleClient, "Менять списки значений может импортер или администратор"},
			{repository.RoleModerator, "Менять списки значений может импортер или администратор"},
			{repository.RoleInvoicer, "Раздел «Маркировки» доступен импортерам, клиентам, поставщикам, модераторам и администратору"},
			{repository.RoleTranslator, "Раздел «Маркировки» доступен импортерам, клиентам, поставщикам, модераторам и администратору"},
			{repository.RoleBroker, "Раздел «Маркировки» доступен импортерам, клиентам, поставщикам, модераторам и администратору"},
			{repository.RoleAccountant, "Раздел «Маркировки» доступен импортерам, клиентам, поставщикам, модераторам и администратору"},
		} {
			server, repo = markingServer(tc.role)
			response := markingSend(server, route.method, route.path, route.body)
			if response.Code != http.StatusForbidden || errorMessage(response) != tc.message {
				t.Errorf("%s %s: %d %s", tc.role, route.method, response.Code, response.Body.String())
			}
			if len(repo.settings) != 0 || slices.Contains(marking.Options("color"), "Лунный камень") {
				t.Errorf("%s %s: изменены списки %v", tc.role, route.method, repo.settings)
			}
		}
	}
	// Импортер и администратор: добавить, переименовать, удалить.
	for _, role := range []string{repository.RoleImporter, repository.RoleAdmin} {
		server, repo := markingServer(role)
		for _, route := range optionRoutes[:2] { // POST, PUT
			if response := markingSend(server, route.method, route.path, route.body); response.Code != http.StatusOK {
				t.Errorf("%s %s: %d %s", role, route.method, response.Code, response.Body.String())
			}
		}
		// После PUT значение называется «Опал»: удаляем его.
		if response := markingSend(server, http.MethodDelete, optionsQuery("color", "Опал"), ""); response.Code != http.StatusOK ||
			repo.settings["marking.options"] != `{}` {
			t.Errorf("%s DELETE Опал: %d %s, настройка %s", role, response.Code, response.Body.String(), repo.settings["marking.options"])
		}
	}
}

// Ответы: POST — field, options, added, value (написание из списка); PUT — то же с новым именем; DELETE последнего
// добавленного — "added":[]; ошибки — 400/404/409 с error.message.
func TestMarkingOptionsContract(t *testing.T) {
	resetMarkingOptions(t)
	server, repo := markingServer(repository.RoleImporter)
	builtin := len(marking.Options("upper"))

	added := decodeOptions(t, markingSend(server, http.MethodPost, "/api/marking/options", `{"field":"upper","value":"  Кожа страуса "}`),
		"added", "field", "options", "value")
	if added.Field != "upper" || added.Value != "Кожа страуса" || !slices.Equal(added.Added, []string{"Кожа страуса"}) ||
		len(added.Options) != builtin+1 || added.Options[builtin] != "Кожа страуса" {
		t.Errorf("POST: %+v", added)
	}
	if repo.settings["marking.options"] != `{"upper":["Кожа страуса"]}` {
		t.Errorf("настройка %s", repo.settings["marking.options"])
	}
	// Дубль — то же значение в ответе, настройка не меняется.
	if again := decodeOptions(t, markingSend(server, http.MethodPost, "/api/marking/options", `{"field":"upper","value":"КОЖА  СТРАУСА"}`),
		"added", "field", "options", "value"); again.Value != "Кожа страуса" || len(again.Added) != 1 {
		t.Errorf("дубль: %+v", again)
	}
	if builtinDup := decodeOptions(t, markingSend(server, http.MethodPost, "/api/marking/options", `{"field":"upper","value":"кожа"}`),
		"added", "field", "options", "value"); builtinDup.Value != "Кожа" || len(builtinDup.Added) != 1 {
		t.Errorf("дубль встроенного: %+v", builtinDup)
	}

	renamed := decodeOptions(t, markingSend(server, http.MethodPut, "/api/marking/options",
		`{"field":"upper","value":"Кожа страуса","to":" Страусиная кожа "}`), "added", "field", "options", "value")
	if renamed.Value != "Страусиная кожа" || !slices.Equal(renamed.Added, []string{"Страусиная кожа"}) || slices.Contains(renamed.Options, "Кожа страуса") {
		t.Errorf("PUT: %+v", renamed)
	}

	// Значение в правиле не удаляется (правило сохраняет администратор).
	admin := as(repo, 2, repository.RoleAdmin)
	rulesResponse := markingGet(admin, "/api/marking/rules")
	var rules marking.Rules
	if err := json.Unmarshal(rulesResponse.Body.Bytes(), &rules); err != nil {
		t.Fatal(err)
	}
	rules.Groups[0].Upper = append(rules.Groups[0].Upper, "Страусиная кожа")
	body, _ := json.Marshal(rules)
	if response := markingSend(admin, http.MethodPut, "/api/marking/rules", string(body)); response.Code != http.StatusOK {
		t.Fatalf("правило: %d %s", response.Code, response.Body.String())
	}

	stored := repo.settings["marking.options"]
	for _, tc := range []struct {
		name, method, target, body string
		code                       int
		field, message             string // field — error.field у 400
	}{
		{"поле без списка", http.MethodPost, "/api/marking/options", `{"field":"article","value":"А1"}`, http.StatusBadRequest,
			"field", marking.ErrOptionField.Error()},
		{"знак соответствия", http.MethodPost, "/api/marking/options", `{"field":"conformityMark","value":"Да"}`, http.StatusBadRequest,
			"field", marking.ErrOptionField.Error()},
		{"нулевой символ", http.MethodPost, "/api/marking/options", `{"field":"upper","value":"Ко\u0000жа"}`, http.StatusBadRequest,
			"value", marking.ErrOptionValue.Error()},
		{"пустое значение", http.MethodPost, "/api/marking/options", `{"field":"upper","value":"  "}`, http.StatusBadRequest,
			"value", marking.ErrOptionValue.Error()},
		{"101 символ", http.MethodPost, "/api/marking/options", `{"field":"upper","value":"` + strings.Repeat("я", 101) + `"}`,
			http.StatusBadRequest, "value", marking.ErrOptionValue.Error()},
		{"не JSON", http.MethodPost, "/api/marking/options", `значение`, http.StatusBadRequest, "value", "Не удалось прочитать значение"},
		{"PUT не JSON", http.MethodPut, "/api/marking/options", `{`, http.StatusBadRequest, "value", "Не удалось прочитать значение"},
		{"DELETE без поля", http.MethodDelete, "/api/marking/options?" + url.Values{"value": {"Кожа"}}.Encode(), "", http.StatusBadRequest, "field", marking.ErrOptionField.Error()},
		{"PUT неизвестного", http.MethodPut, "/api/marking/options", `{"field":"upper","value":"Картон","to":"Бумага"}`,
			http.StatusNotFound, "", marking.ErrOptionNotFound.Error()},
		{"DELETE неизвестного", http.MethodDelete, optionsQuery("upper", "Картон"), "", http.StatusNotFound, "", marking.ErrOptionNotFound.Error()},
		{"PUT встроенного", http.MethodPut, "/api/marking/options", `{"field":"upper","value":"Кожа","to":"Шкура"}`,
			http.StatusConflict, "", marking.ErrOptionBuiltin.Error()},
		{"DELETE встроенного закрытого поля", http.MethodDelete, optionsQuery("gender", "Мужской"), "", http.StatusConflict, "",
			marking.ErrOptionBuiltin.Error()},
		{"PUT в существующее", http.MethodPut, "/api/marking/options", `{"field":"upper","value":"Страусиная кожа","to":"замша"}`,
			http.StatusConflict, "", marking.ErrOptionExists.Error()},
		{"DELETE из правила", http.MethodDelete, optionsQuery("upper", "Страусиная кожа"), "", http.StatusConflict, "",
			marking.ErrOptionInRule.Error()},
	} {
		response := markingSend(server, tc.method, tc.target, tc.body)
		if response.Code != tc.code || errorMessage(response) != tc.message || errorField(response) != tc.field {
			t.Errorf("%s: %d %s", tc.name, response.Code, response.Body.String())
		}
	}
	if repo.settings["marking.options"] != stored || !slices.Contains(marking.Options("upper"), "Страусиная кожа") ||
		repo.settings["marking.options.removed"] != "" {
		t.Errorf("ошибки изменили списки: %s / %s", repo.settings["marking.options"], repo.settings["marking.options.removed"])
	}

	// Убрали из правила — последнее добавленное удаляется, "added":[] (не null), value нет.
	if response := markingSend(admin, http.MethodPut, "/api/marking/rules", rulesResponse.Body.String()); response.Code != http.StatusOK {
		t.Fatalf("правило назад: %d %s", response.Code, response.Body.String())
	}
	response := markingSend(server, http.MethodDelete, optionsQuery("upper", "Страусиная кожа"), "")
	deleted := decodeOptions(t, response, "added", "field", "options")
	if !strings.Contains(response.Body.String(), `"added":[]`) || deleted.Field != "upper" || len(deleted.Options) != builtin ||
		slices.Contains(deleted.Options, "Страусиная кожа") {
		t.Errorf("DELETE: %s", response.Body.String())
	}
}

// Встроенное значение открытого поля импортер скрывает DELETE (клиенту и модератору 403), POST того же названия
// возвращает встроенное написание.
func TestMarkingOptionsHideBuiltin(t *testing.T) {
	resetMarkingOptions(t)
	target := optionsQuery("brand", "Uilliarry")
	for _, role := range []string{repository.RoleClient, repository.RoleModerator} {
		server, repo := markingServer(role)
		if response := markingSend(server, http.MethodDelete, target, ""); response.Code != http.StatusForbidden || len(repo.settings) != 0 {
			t.Errorf("%s: %d, настройки %v", role, response.Code, repo.settings)
		}
	}
	if !slices.Contains(marking.Options("brand"), "Uilliarry") {
		t.Fatal("марки Uilliarry нет в списке")
	}

	server, repo := markingServer(repository.RoleImporter)
	response := markingSend(server, http.MethodDelete, target, "")
	deleted := decodeOptions(t, response, "added", "field", "options")
	if deleted.Field != "brand" || slices.Contains(deleted.Options, "Uilliarry") || !strings.Contains(response.Body.String(), `"added":[]`) {
		t.Errorf("DELETE: %s", response.Body.String())
	}
	if repo.settings["marking.options.removed"] != `{"brand":["Uilliarry"]}` || slices.Contains(marking.Options("brand"), "Uilliarry") {
		t.Errorf("скрытые %s", repo.settings["marking.options.removed"])
	}

	restored := decodeOptions(t, markingSend(server, http.MethodPost, "/api/marking/options", `{"field":"brand","value":"uilliarry"}`),
		"added", "field", "options", "value")
	if restored.Value != "Uilliarry" || !slices.Contains(restored.Options, "Uilliarry") || len(restored.Added) != 0 {
		t.Errorf("POST: %+v", restored.Value)
	}
	if repo.settings["marking.options.removed"] != `{}` || repo.settings["marking.options"] != "" {
		t.Errorf("настройки после возврата %v", repo.settings)
	}
}

// Добавленное значение видно в fields[].options и fields[].added файла.
func TestMarkingOptionsInFile(t *testing.T) {
	resetMarkingOptions(t)
	server, repo := markingServer(repository.RoleImporter)
	id := addFile(t, repo, "заказ.xlsx", checkRowsJSON, "")
	if response := markingSend(server, http.MethodPost, "/api/marking/options", `{"field":"brand","value":"Лунный камень"}`); response.Code != http.StatusOK {
		t.Fatalf("POST: %d %s", response.Code, response.Body.String())
	}
	response := markingGet(server, "/api/marking/files/"+strconv.FormatInt(id, 10))
	if response.Code != http.StatusOK {
		t.Fatalf("GET: %d %s", response.Code, response.Body.String())
	}
	var file struct {
		Fields []struct {
			Key     string   `json:"key"`
			Options []string `json:"options"`
			Added   []string `json:"added"`
			Fixed   bool     `json:"fixed"`
		} `json:"fields"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &file); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, field := range file.Fields {
		if want := field.Key == "child" || field.Key == "gender" || field.Key == "circulationMark"; field.Fixed != want {
			t.Errorf("%s: fixed %v", field.Key, field.Fixed)
		}
		switch field.Key {
		case "brand":
			found = true
			if !slices.Contains(field.Options, "Лунный камень") || !slices.Equal(field.Added, []string{"Лунный камень"}) {
				t.Errorf("марка: added %v", field.Added)
			}
		default:
			if field.Added != nil {
				t.Errorf("%s: added %v", field.Key, field.Added)
			}
		}
	}
	if !found {
		t.Error("поля brand нет в файле")
	}
}
