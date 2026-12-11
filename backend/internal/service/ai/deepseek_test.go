package ai

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// deepSeekServer answers every request with the given assistant content.
func deepSeekServer(t *testing.T, status int, content string, inspect func(body map[string]any, r *http.Request)) *DeepSeekClient {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("request body is not JSON: %v", err)
		}
		if inspect != nil {
			inspect(body, r)
		}
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]any{"role": "assistant", "content": content}}}})
	}))
	t.Cleanup(server.Close)
	client := NewDeepSeekClient("test-key", "deepseek-flash")
	client.endpoint = server.URL
	return client
}

var testPriceRequest = PriceWeightsRequest{Currency: "USD", Groups: []PriceGroup{
	{Code: "8201100000", Unit: "шт", Products: []PriceProduct{
		{ID: "p1", Name: "Лопата штыковая", Quantity: 2400, Places: 200, GrossKg: 1680, NetKg: 1580},
		{ID: "p2", Name: "Лопата совковая", Quantity: 6000, Places: 500, GrossKg: 4200, NetKg: 3950},
	}},
	{Code: "6116109500", Unit: "пар", Products: []PriceProduct{{ID: "p3", Name: "Перчатки", Quantity: 1200, NetKg: 60}}},
}}

func TestDeepSeekSendsProductsWithoutBudget(t *testing.T) {
	client := deepSeekServer(t, http.StatusOK, `{"prices":[{"id":"p1","unitPrice":2.1,"reason":"штыковая"},{"id":"p2","unitPrice":1.9,"reason":"совковая"},{"id":"p3","unitPrice":0.4,"reason":"трикотаж"}]}`, func(body map[string]any, r *http.Request) {
		if r.URL.Path != "/chat/completions" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer test-key" {
			t.Errorf("missing bearer key")
		}
		if body["model"] != "deepseek-flash" {
			t.Errorf("unexpected model %v", body["model"])
		}
		if format, _ := body["response_format"].(map[string]any); format["type"] != "json_object" {
			t.Errorf("JSON output mode must be requested, got %v", body["response_format"])
		}
		// The slow thinking mode is off; a low temperature keeps prices stable.
		if thinking, _ := body["thinking"].(map[string]any); thinking["type"] != "disabled" || body["temperature"] != 0.2 {
			t.Errorf("thinking must be disabled with temperature 0.2, got %v and %v", body["thinking"], body["temperature"])
		}
		encoded, _ := json.Marshal(body["messages"])
		prompt := string(encoded)
		if !strings.Contains(prompt, "json") || strings.Contains(strings.ToLower(prompt), "budget") || strings.Contains(prompt, "бюджет") {
			t.Errorf("prompt must mention json and never the budget: %s", prompt)
		}
		// Products are grouped by code with weights per unit: 1580 kg / 2400 pcs.
		if !strings.Contains(prompt, `\"netKgPerUnit\":0.6583`) || !strings.Contains(prompt, `\"unitsPerPlace\":12`) || !strings.Contains(prompt, "Лопата совковая") {
			t.Errorf("prompt must list products with per-unit weights: %s", prompt)
		}
	})
	prices, err := client.SuggestUnitPrices(context.Background(), 1, testPriceRequest)
	if err != nil {
		t.Fatal(err)
	}
	if len(prices) != 3 || prices[0].ID != "p1" || prices[0].Code != "8201100000" || prices[1].UnitPrice != 1.9 || prices[2].Code != "6116109500" || prices[2].Reason != "трикотаж" {
		t.Fatalf("unexpected prices %+v", prices)
	}
}

func TestDeepSeekDropsUnknownProductsAndInvalidPrices(t *testing.T) {
	content := "```json\n" + `{"prices":[
		{"id":"p9","unitPrice":3},
		{"id":"p1","unitPrice":-2},
		{"id":"p1","unitPrice":"2,5","reason":"строкой"},
		{"id":"p1","unitPrice":4},
		{"id":"p2","unitPrice":0},
		{"id":"p3","unitPrice":"abc"}
	]}` + "\n```"
	prices, err := deepSeekServer(t, http.StatusOK, content, nil).SuggestUnitPrices(context.Background(), 1, testPriceRequest)
	if err != nil {
		t.Fatal(err)
	}
	if len(prices) != 1 || prices[0].ID != "p1" || prices[0].UnitPrice != 2.5 {
		t.Fatalf("only the first valid price of a requested product must remain, got %+v", prices)
	}
}

func TestDeepSeekRejectsGarbageAndErrors(t *testing.T) {
	for name, testCase := range map[string]struct {
		status  int
		content string
		want    error
	}{
		"not json":            {http.StatusOK, "Цены: лопаты 2 доллара", ErrAIBadResponse},
		"empty content":       {http.StatusOK, "", ErrAIBadResponse},
		"no valid price":      {http.StatusOK, `{"prices":[{"id":"x","unitPrice":5},{"id":"p1","unitPrice":-1}]}`, ErrAIBadResponse},
		"wrong key":           {http.StatusUnauthorized, "", ErrAIUnauthorized},
		"insufficient credit": {http.StatusPaymentRequired, "", ErrAIUnauthorized},
		"rate limit":          {http.StatusTooManyRequests, "", ErrAIRateLimited},
		"server down":         {http.StatusServiceUnavailable, "", ErrAIUnavailable},
	} {
		_, err := deepSeekServer(t, testCase.status, testCase.content, nil).SuggestUnitPrices(context.Background(), 1, testPriceRequest)
		if !errors.Is(err, testCase.want) {
			t.Fatalf("%s: expected %v, got %v", name, testCase.want, err)
		}
	}
}

func TestDeepSeekValidatesRequestBeforeCalling(t *testing.T) {
	called := false
	client := deepSeekServer(t, http.StatusOK, `{"prices":[]}`, func(map[string]any, *http.Request) { called = true })
	product := func(id string, quantity float64) []PriceProduct {
		return []PriceProduct{{ID: id, Name: "Товар", Quantity: quantity}}
	}
	for name, request := range map[string]PriceWeightsRequest{
		"no groups":      {},
		"euro":           {Currency: "EUR", Groups: testPriceRequest.Groups},
		"no products":    {Groups: []PriceGroup{{Code: "1"}}},
		"zero quantity":  {Groups: []PriceGroup{{Code: "1", Products: product("p1", 0)}}},
		"duplicate code": {Groups: []PriceGroup{{Code: "1", Products: product("p1", 1)}, {Code: "1", Products: product("p2", 2)}}},
		"duplicate id":   {Groups: []PriceGroup{{Code: "1", Products: product("p1", 1)}, {Code: "2", Products: product("p1", 2)}}},
		"empty id":       {Groups: []PriceGroup{{Code: "1", Products: product(" ", 1)}}},
	} {
		var validation *service.ValidationError
		if _, err := client.SuggestUnitPrices(context.Background(), 1, request); !errors.As(err, &validation) {
			t.Fatalf("%s: expected a validation error, got %v", name, err)
		}
	}
	if called {
		t.Fatal("an invalid request must not reach DeepSeek")
	}
	if _, err := NewDeepSeekClient("", "deepseek-flash").SuggestUnitPrices(context.Background(), 1, testPriceRequest); !errors.Is(err, ErrAINotConfigured) {
		t.Fatalf("missing key must report not configured, got %v", err)
	}
}

func TestDeepSeekSuggestUnitPricesModelSendsChosenModel(t *testing.T) {
	answer := `{"prices":[{"id":"p1","unitPrice":2}]}`
	for model, want := range map[string]string{"deepseek-v4-pro": "deepseek-v4-pro", "": "deepseek-flash"} {
		var sent any
		client := deepSeekServer(t, http.StatusOK, answer, func(body map[string]any, _ *http.Request) { sent = body["model"] })
		if _, err := client.SuggestUnitPricesModel(context.Background(), 1, model, testPriceRequest); err != nil {
			t.Fatal(err)
		}
		if sent != want {
			t.Fatalf("model %q: expected %q in the request, got %v", model, want, sent)
		}
	}
}

// testCheckRequest — те же товары с ценами программы для проверки цен ИИ.
func testCheckRequest() PriceWeightsRequest {
	return PriceWeightsRequest{Currency: "USD", Groups: []PriceGroup{
		{Code: "8201100000", Unit: "шт", Products: []PriceProduct{
			{ID: "p1", Name: "Лопата штыковая", Quantity: 2400, Places: 200, GrossKg: 1680, NetKg: 1580, UnitPrice: 2.15},
			{ID: "p2", Name: "Лопата совковая", Quantity: 6000, Places: 500, GrossKg: 4200, NetKg: 3950, UnitPrice: 1.95},
		}},
		{Code: "6116109500", Unit: "пар", Products: []PriceProduct{{ID: "p3", Name: "Перчатки", Quantity: 1200, NetKg: 60, UnitPrice: 0.42}}},
	}}
}

func TestDeepSeekCheckSendsProgramPricesWithCheckPrompt(t *testing.T) {
	client := deepSeekServer(t, http.StatusOK, `{"prices":[{"id":"p3","unitPrice":0.2,"reason":"дорого"}]}`, func(body map[string]any, _ *http.Request) {
		if body["model"] != "deepseek-v4-pro" {
			t.Errorf("unexpected model %v", body["model"])
		}
		messages, _ := body["messages"].([]any)
		if len(messages) != 2 {
			t.Fatalf("expected system and user messages, got %v", body["messages"])
		}
		system, _ := messages[0].(map[string]any)["content"].(string)
		if !strings.Contains(system, "только слишком дорогие товары") || !strings.Contains(system, "цены не повышай") || strings.Contains(system, "Одна марка, разные модели") {
			t.Errorf("system prompt must be the price check prompt, got %s", system)
		}
		user, _ := json.Marshal(messages[1])
		prompt := string(user)
		if !strings.Contains(prompt, `\"unitPrice\":2.15`) || !strings.Contains(prompt, `\"unitPrice\":0.42`) || !strings.Contains(prompt, `\"netKgPerUnit\":0.6583`) {
			t.Errorf("prompt must list program prices and per-unit weights: %s", prompt)
		}
		if !strings.Contains(prompt, `{\"prices\":[]}`) || strings.Contains(strings.ToLower(prompt), "budget") {
			t.Errorf("prompt must show the empty answer and never the budget: %s", prompt)
		}
	})
	prices, err := client.CheckUnitPricesModel(context.Background(), 1, "deepseek-v4-pro", testCheckRequest())
	if err != nil {
		t.Fatal(err)
	}
	if len(prices) != 1 || prices[0].ID != "p3" || prices[0].Code != "6116109500" || prices[0].UnitPrice != 0.2 || prices[0].Reason != "дорого" {
		t.Fatalf("unexpected prices %+v", prices)
	}
}

// Оценка цен не видит цену программы, даже если браузер её прислал: ИИ оценивает с нуля.
func TestDeepSeekSuggestNeverSendsProgramPrice(t *testing.T) {
	client := deepSeekServer(t, http.StatusOK, `{"prices":[{"id":"p1","unitPrice":2}]}`, func(body map[string]any, _ *http.Request) {
		encoded, _ := json.Marshal(body["messages"])
		if strings.Contains(string(encoded), "unitPrice\\\":2.15") || strings.Contains(string(encoded), "очевидные выбросы") {
			t.Errorf("suggest prompt must not contain program prices or the check prompt: %s", encoded)
		}
		if !strings.Contains(string(encoded), "Одна марка, разные модели") {
			t.Errorf("suggest must use the price weights prompt: %s", encoded)
		}
	})
	if _, err := client.SuggestUnitPricesModel(context.Background(), 1, "", testCheckRequest()); err != nil {
		t.Fatal(err)
	}
	// Подсказка: товары без поля unitPrice вовсе.
	codes, _ := json.Marshal(promptCodes(testCheckRequest().Groups, false))
	if strings.Contains(string(codes), "unitPrice") {
		t.Fatalf("suggest codes must not carry unitPrice: %s", codes)
	}
}

func TestDeepSeekCheckParsesOutliers(t *testing.T) {
	long := strings.Repeat("я", maxPriceReasonLength+50)
	for name, testCase := range map[string]struct {
		content string
		want    []SuggestedPrice
	}{
		"no outliers": {`{"prices":[]}`, []SuggestedPrice{}},
		"unknown, duplicate and invalid dropped": {`{"prices":[
			{"id":"p9","unitPrice":3},
			{"id":"p1","unitPrice":0},
			{"id":"p1","unitPrice":-2},
			{"id":"p1","unitPrice":"2,5","reason":"  строкой  "},
			{"id":"p1","unitPrice":4}
		]}`, []SuggestedPrice{{ID: "p1", Code: "8201100000", UnitPrice: 2.5, Reason: "строкой"}}},
		"long reason cut": {`{"prices":[{"id":"p2","unitPrice":1,"reason":"` + long + `"}]}`, []SuggestedPrice{{ID: "p2", Code: "8201100000", UnitPrice: 1, Reason: strings.Repeat("я", maxPriceReasonLength)}}},
		"nothing left":    {`{"prices":[{"id":"x","unitPrice":5},{"id":"p1","unitPrice":-1}]}`, []SuggestedPrice{}},
	} {
		prices, err := deepSeekServer(t, http.StatusOK, testCase.content, nil).CheckUnitPricesModel(context.Background(), 1, "", testCheckRequest())
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if prices == nil {
			t.Fatalf("%s: empty result must be an empty slice, not nil", name)
		}
		if len(prices) != len(testCase.want) {
			t.Fatalf("%s: expected %+v, got %+v", name, testCase.want, prices)
		}
		for index := range prices {
			if prices[index] != testCase.want[index] {
				t.Fatalf("%s: expected %+v, got %+v", name, testCase.want, prices)
			}
		}
	}
}

func TestDeepSeekCheckRejectsAnswerWithoutPrices(t *testing.T) {
	for name, content := range map[string]string{
		"empty object": `{}`,
		"null prices":  `{"prices":null}`,
		"not json":     "Выбросов нет",
		"empty":        "",
	} {
		if _, err := deepSeekServer(t, http.StatusOK, content, nil).CheckUnitPricesModel(context.Background(), 1, "", testCheckRequest()); !errors.Is(err, ErrAIBadResponse) {
			t.Fatalf("%s: expected %v, got %v", name, ErrAIBadResponse, err)
		}
	}
}

func TestDeepSeekCheckRequiresProgramPrice(t *testing.T) {
	called := false
	client := deepSeekServer(t, http.StatusOK, `{"prices":[]}`, func(map[string]any, *http.Request) { called = true })
	withPrice := func(price float64) PriceWeightsRequest {
		request := testCheckRequest()
		request.Groups[1].Products[0].UnitPrice = price
		return request
	}
	for name, request := range map[string]PriceWeightsRequest{
		"zero price":     withPrice(0),
		"negative price": withPrice(-1),
		"infinite price": withPrice(math.Inf(1)),
		"no price":       testPriceRequest,
	} {
		var validation *service.ValidationError
		if _, err := client.CheckUnitPricesModel(context.Background(), 1, "", request); !errors.As(err, &validation) || validation.Field != "groups" {
			t.Fatalf("%s: expected a validation error on groups, got %v", name, err)
		}
	}
	if called {
		t.Fatal("an invalid check must not reach DeepSeek")
	}
	// Оценке цена программы не нужна.
	answer := deepSeekServer(t, http.StatusOK, `{"prices":[{"id":"p1","unitPrice":2}]}`, nil)
	if _, err := answer.SuggestUnitPricesModel(context.Background(), 1, "", testPriceRequest); err != nil {
		t.Fatalf("suggest without unitPrice must pass, got %v", err)
	}
}

// Оценка и проверка ограничиваются отдельно: проверка идёт сразу после оценки, но два одинаковых запроса подряд — нет.
func TestDeepSeekCheckHasOwnRateLimit(t *testing.T) {
	client := deepSeekServer(t, http.StatusOK, `{"prices":[{"id":"p1","unitPrice":2}]}`, nil)
	ctx := context.Background()
	if _, err := client.SuggestUnitPricesModel(ctx, 1, "", testPriceRequest); err != nil {
		t.Fatalf("suggest: %v", err)
	}
	if _, err := client.CheckUnitPricesModel(ctx, 1, "", testCheckRequest()); err != nil {
		t.Fatalf("check right after suggest: %v", err)
	}
	if _, err := client.CheckUnitPricesModel(ctx, 1, "", testCheckRequest()); !errors.Is(err, ErrAIRateLimited) {
		t.Fatalf("second check in a row: expected %v, got %v", ErrAIRateLimited, err)
	}
	if _, err := client.CheckUnitPricesModel(ctx, 2, "", testCheckRequest()); err != nil {
		t.Fatalf("check by another user: %v", err)
	}

	client = deepSeekServer(t, http.StatusOK, `{"prices":[{"id":"p1","unitPrice":2}]}`, nil)
	if _, err := client.CheckUnitPricesModel(ctx, 1, "", testCheckRequest()); err != nil {
		t.Fatalf("check: %v", err)
	}
	if _, err := client.SuggestUnitPricesModel(ctx, 1, "", testPriceRequest); err != nil {
		t.Fatalf("suggest right after check: %v", err)
	}
}
