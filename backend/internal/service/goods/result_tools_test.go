package goods

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// Подбор под бюджет и сверка по ИТП сохраняются в черновике сметы как есть.
func TestDraftPatchKeepsResultTools(t *testing.T) {
	tools := `{"budget":{"amount":"6700","gapMin":"20","gapMax":"30","gapMode":"under","priceDecimals":4,"summary":{"status":"ok","budget":6700,"total":6674.06,"gap":25.94,"fixedRows":0,"evaluations":3},` +
		`"notes":{"0":"Штыковая лопата"},"explanations":[{"code":"8201100000","names":"Лопата","price":"0.3865","reason":"Штыковая лопата","rows":[1,3]}]},"itp":{"value":"0.6","netKg":"49495","rate":"454.98"}}`
	var change repository.GoodsDraftPatch
	if err := prepareInputPatch(map[string]json.RawMessage{"resultTools": json.RawMessage(tools)}, &change); err != nil {
		t.Fatal(err)
	}
	var saved struct {
		ResultTools GoodsResultTools `json:"resultTools"`
	}
	if err := json.Unmarshal(change.Input, &saved); err != nil {
		t.Fatal(err)
	}
	budget := saved.ResultTools.Budget
	if budget == nil || budget.Amount != "6700" || budget.PriceDecimals != 4 || budget.Summary.Total != 6674.06 || budget.Notes["0"] != "Штыковая лопата" || len(budget.Explanations[0].Rows) != 2 || saved.ResultTools.ITP.Value != "0.6" {
		t.Fatalf("saved = %s", change.Input)
	}
	if err := prepareInputPatch(map[string]json.RawMessage{"resultTools": json.RawMessage(`{"budget":{"summary":"много"}}`)}, &change); err == nil {
		t.Fatal("испорченное состояние должно отклоняться")
	}
}

// Цены по инвойсу, запомненные на время «По ИТП» и «По ИТС», сохраняются патчем и приходят обратно при открытии сметы.
func TestDraftPatchKeepsInvoicePrices(t *testing.T) {
	tools := `{"budget":{"amount":"1000","gapMin":"35","gapMax":"45","gapMode":"under"},"invoicePrices":{"row-1":{"price":"7.5","base":""},"row-2":{"price":"12","base":"10"}}}`
	var change repository.GoodsDraftPatch
	if err := prepareInputPatch(map[string]json.RawMessage{"resultTools": json.RawMessage(tools)}, &change); err != nil {
		t.Fatal(err)
	}
	record, err := decodeGoodsEstimate(repository.GoodsEstimate{InputSnapshot: repository.JSON(change.Input)})
	if err != nil {
		t.Fatal(err)
	}
	prices := record.Input.ResultTools.InvoicePrices
	if prices["row-1"] != (GoodsInvoicePrice{Price: "7.5", Base: ""}) || prices["row-2"] != (GoodsInvoicePrice{Price: "12", Base: "10"}) {
		t.Fatalf("invoicePrices = %+v (input %s)", prices, change.Input)
	}
	if err := prepareInputPatch(map[string]json.RawMessage{"resultTools": json.RawMessage(`{"invoicePrices":{"row-1":{"price":7.5}}}`)}, &change); err == nil {
		t.Fatal("цена не строкой должна отклоняться")
	}
}

// Ответ проверки цен ИИ хранится в бюджете сметы, чтобы при открытии не спрашивать ИИ повторно; пустой список — выбросов нет.
func TestDraftPatchKeepsPriceCheck(t *testing.T) {
	for name, testCase := range map[string]struct {
		tools string
		want  []GoodsBudgetCheckPrice
	}{
		"outliers": {`{"budget":{"amount":"1000","check":{"signature":"row-1:2.15|row-2:0.42","prices":[{"key":"row-2","price":"0.2","base":"0.42","reason":"дорого: трикотаж"}]}}}`,
			[]GoodsBudgetCheckPrice{{Key: "row-2", Price: "0.2", Base: "0.42", Reason: "дорого: трикотаж"}}},
		"no outliers": {`{"budget":{"amount":"1000","check":{"signature":"row-1:2.15","prices":[]}}}`, []GoodsBudgetCheckPrice{}},
	} {
		var change repository.GoodsDraftPatch
		if err := prepareInputPatch(map[string]json.RawMessage{"resultTools": json.RawMessage(testCase.tools)}, &change); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		record, err := decodeGoodsEstimate(repository.GoodsEstimate{InputSnapshot: repository.JSON(change.Input)})
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		budget := record.Input.ResultTools.Budget
		if budget == nil || budget.Check == nil || budget.Check.Signature == "" || len(budget.Check.Prices) != len(testCase.want) {
			t.Fatalf("%s: check = %+v (input %s)", name, budget, change.Input)
		}
		for index, price := range budget.Check.Prices {
			if price != testCase.want[index] {
				t.Fatalf("%s: prices = %+v", name, budget.Check.Prices)
			}
		}
	}
	// Без проверки поле не появляется в сохранённой смете.
	var change repository.GoodsDraftPatch
	if err := prepareInputPatch(map[string]json.RawMessage{"resultTools": json.RawMessage(`{"budget":{"amount":"1000"}}`)}, &change); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(change.Input), `"check"`) {
		t.Fatalf("empty check must be omitted: %s", change.Input)
	}
	// Отменённые человеком правки ИИ хранятся в проверке и читаются обратно; без отмен поле не пишется.
	tools := `{"budget":{"check":{"signature":"row-2:0.42","prices":[{"key":"row-2","price":"0.1","base":"0.42","reason":"дорого"}],"rejected":["row-2"]}}}`
	if err := prepareInputPatch(map[string]json.RawMessage{"resultTools": json.RawMessage(tools)}, &change); err != nil {
		t.Fatal(err)
	}
	record, err := decodeGoodsEstimate(repository.GoodsEstimate{InputSnapshot: repository.JSON(change.Input)})
	if err != nil {
		t.Fatal(err)
	}
	if check := record.Input.ResultTools.Budget.Check; len(check.Rejected) != 1 || check.Rejected[0] != "row-2" {
		t.Fatalf("rejected = %+v (input %s)", check.Rejected, change.Input)
	}
	encoded, err := json.Marshal(GoodsBudgetCheck{Signature: "s", Prices: []GoodsBudgetCheckPrice{}})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(encoded), `"rejected"`) {
		t.Fatalf("empty rejected must be omitted: %s", encoded)
	}
	for name, tools := range map[string]string{
		"check строкой":    `{"budget":{"check":"нет выбросов"}}`,
		"rejected строкой": `{"budget":{"check":{"signature":"s","prices":[],"rejected":"row-1"}}}`,
		"rejected числами": `{"budget":{"check":{"signature":"s","prices":[],"rejected":[1]}}}`,
		"цена не строкой":  `{"budget":{"check":{"signature":"s","prices":[{"key":"row-1","price":0.2}]}}}`,
		"base не строкой":  `{"budget":{"check":{"signature":"s","prices":[{"key":"row-1","price":"0.2","base":0.42}]}}}`,
		"prices объектом":  `{"budget":{"check":{"signature":"s","prices":{"row-1":"0.2"}}}}`,
	} {
		if err := prepareInputPatch(map[string]json.RawMessage{"resultTools": json.RawMessage(tools)}, &change); err == nil {
			t.Fatalf("%s: испорченное состояние должно отклоняться", name)
		}
	}
}
