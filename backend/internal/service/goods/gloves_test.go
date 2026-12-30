package goods

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// Данные партии перчаток сохраняются патчем черновика и приходят обратно при открытии сметы; null («Очистить») их убирает.
func TestDraftPatchKeepsGloves(t *testing.T) {
	patched := func(body string) *GlovesBatch {
		t.Helper()
		var patch GoodsDraftPatch
		if err := json.Unmarshal([]byte(body), &patch); err != nil {
			t.Fatal(err)
		}
		var change repository.GoodsDraftPatch
		if err := prepareInputPatch(patch.Input, &change); err != nil {
			t.Fatal(err)
		}
		// Репозиторий накладывает патч поверх сохранённого (jsonb ||): поле заменяется целиком, null остаётся null.
		if !strings.Contains(string(change.Input), `"gloves":`) {
			t.Fatalf("gloves не дошли до записи: %s", change.Input)
		}
		record, err := decodeGoodsEstimate(repository.GoodsEstimate{InputSnapshot: change.Input})
		if err != nil {
			t.Fatal(err)
		}
		return record.Input.Gloves
	}
	want := &GlovesBatch{Number: "GL-61", InvoiceDate: "2026-12-29", Wagon: "", Brands: map[string]string{"row-1": "Капкан"}}
	if got := patched(`{"input":{"gloves":{"number":"GL-61","invoiceDate":"2026-12-29","wagon":"","brands":{"row-1":"Капкан"}}}}`); !reflect.DeepEqual(got, want) {
		t.Fatalf("gloves = %+v", got)
	}
	want.Models, want.WagonTotals = map[string]string{"row-1": "K点"}, json.RawMessage(`{"lines":[{"places":"10"}],"total":null}`)
	if got := patched(`{"input":{"gloves":{"number":"GL-61","invoiceDate":"2026-12-29","wagon":"","brands":{"row-1":"Капкан"},
		"models":{"row-1":"K点"},"wagonTotals":{"lines":[{"places":"10"}],"total":null}}}}`); !reflect.DeepEqual(got, want) {
		t.Fatalf("модели и файл вагона: %+v", got)
	}
	if got := patched(`{"input":{"gloves":null}}`); got != nil {
		t.Fatalf("после null остались %+v", got)
	}
	var change repository.GoodsDraftPatch
	if err := prepareInputPatch(map[string]json.RawMessage{"gloves": json.RawMessage(`{"number":61}`)}, &change); err == nil {
		t.Fatal("номер не строкой должен отклоняться")
	}
}

// Расчёт поле gloves не читает.
func TestGoodsCalculationIgnoresGloves(t *testing.T) {
	input := GoodsCalculationInput{AssessmentDate: "2026-12-29", UsdKzt: "500", DeliveryMode: "total", DeliveryTotalUsd: "840",
		Items: []GoodsItemInput{{ID: "row-1", Name: "Перчатки", DirectorySnapshot: testGoodsSnapshot(), Places: "10", PairsPerPlace: "10", GrossKg: "50", PricePerPair: "0.5"}}}
	plain, err := NewGoodsService().Calculate(context.Background(), input)
	if err != nil {
		t.Fatal(err)
	}
	input.Gloves = &GlovesBatch{Number: "GL-61", InvoiceDate: "не дата"}
	withGloves, err := NewGoodsService().Calculate(context.Background(), input)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(plain, withGloves) {
		t.Fatalf("расчёт изменился: %+v", withGloves)
	}
}
