package goods

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

func TestGloveBatchSummary(t *testing.T) {
	updated := time.Date(2026, 12, 30, 15, 4, 5, 0, time.FixedZone("Алматы", 5*3600))
	for name, tc := range map[string]struct {
		input, result string
		want          GloveBatchSummary
	}{
		"полная партия, выключенная строка не в сумме": {
			`{"gloves":{"number":"GL-61","invoiceDate":"2026-12-29","wagon":"7701346"},
				"items":[{"id":"a","places":"100","pairs":"24000"},{"id":"b","places":"7","pairs":"700","excluded":true},{"id":"c","places":"10,5","pairs":"1 200"}],
				"resultTools":{"budget":{"amount":"11000.5","gapMin":"-50","gapMax":"100"}}}`,
			`{"usdKzt":"463.02","totals":{"totalCostUsd":"3561.60","customsPaymentsKzt":"526458.31"}}`,
			GloveBatchSummary{Number: "GL-61", InvoiceDate: "2026-12-29", Wagon: "7701346", Places: "110.5", Pairs: "25200",
				TotalCostUSD: "3561.60", CustomsPaymentsKZT: "526458.31", UsdKzt: "463.02", CashUSD: "11000.5", GapMin: "-50", GapMax: "100"},
		},
		"номер пуст — имя сметы, результата и кассы нет": {
			`{"gloves":{"number":""},"resultTools":{}}`, `{}`, GloveBatchSummary{Number: "Имя сметы", Places: "0", Pairs: "0"},
		},
		"рассчитаны не все строки — итог неполный": {
			`{"gloves":{"number":"GL-2"}}`, `{"usdKzt":"500","totals":{"totalCostUsd":"10","customsPaymentsKzt":"1500","calculatedCount":1,"totalCount":2}}`,
			GloveBatchSummary{Number: "GL-2", Places: "0", Pairs: "0", TotalCostUSD: "10", CustomsPaymentsKZT: "1500", UsdKzt: "500", Incomplete: true},
		},
		"результат null": {`{"gloves":{"number":"GL-1"}}`, `null`, GloveBatchSummary{Number: "GL-1", Places: "0", Pairs: "0"}},
		"пустые, нечисловые и огромные степени — ноль": {
			`{"gloves":{"number":"GL-1"},"items":[{"id":"a","places":"1e999999999","pairs":"1e-999999999"},{"id":"b","places":"","pairs":"много"},
				{"id":"c","places":"1e16","pairs":"5"},{"id":"d","places":"3","pairs":"1e15"}]}`, `{}`,
			GloveBatchSummary{Number: "GL-1", Places: "3", Pairs: "1000000000000005"},
		},
	} {
		tc.want.ID, tc.want.UpdatedAt = 7, "2026-12-30T10:04:05Z"
		got, err := gloveBatchSummary(repository.GoodsEstimate{ID: 7, UserID: 1, Name: "Имя сметы", UpdatedAt: updated,
			InputSnapshot: repository.JSON(tc.input), ResultSnapshot: repository.JSON(tc.result)})
		if err != nil || got != tc.want {
			t.Errorf("%s: %+v, %v, ждали %+v", name, got, err, tc.want)
		}
	}
	if _, err := gloveBatchSummary(repository.GoodsEstimate{InputSnapshot: repository.JSON(`{"items":1}`)}); err == nil {
		t.Error("повреждённая смета должна давать ошибку")
	}
}

// Без базы партий нет. Права на настоящей базе — httpapi.TestGloveBatchesDatabase.
func TestGloveBatchesWithoutDatabase(t *testing.T) {
	svc := NewGoodsEstimateService(nil)
	if batches, err := svc.GloveBatches(context.Background(), 1); err != nil || batches == nil || len(batches) != 0 {
		t.Errorf("список: %v, %v", batches, err)
	}
	if err := svc.CheckGloveBatch(context.Background(), 1, repository.AllUsers); !errors.Is(err, repository.ErrNotFound) {
		t.Errorf("проверка партии: %v", err)
	}
}

func TestValidateGloves(t *testing.T) {
	totals := func(size int) string { return `{"a":"` + strings.Repeat("x", size-len(`{"a":""}`)) + `"}` }
	const badModel, badWagon = "Модель перчаток длиннее 200 символов", "Проверьте данные файла вагона"
	for name, tc := range map[string]struct {
		model, totals, want string // want "" — подходит
	}{
		"пусто":                {"", "", ""},
		"модель 200 символов":  {strings.Repeat("点", 200), "", ""},
		"модель 201 символ":    {strings.Repeat("点", 201), "", badModel},
		"вагон — объект":       {"888", `{"lines":[],"total":null}`, ""},
		"вагон null":           {"888", `null`, ""},
		"пробелы вокруг":       {"888", " {} \n", ""},
		"вагон — массив":       {"888", `[]`, badWagon},
		"вагон — строка":       {"888", `"{}"`, badWagon},
		"вагон — число":        {"888", `1`, badWagon},
		"вагон ровно 64 КБ":    {"888", totals(65536), ""},
		"вагон на байт больше": {"888", totals(65537), badWagon},
	} {
		gloves := &GlovesBatch{Models: map[string]string{"row-1": "888", "row-2": tc.model}, WagonTotals: json.RawMessage(tc.totals)}
		body, err := json.Marshal(map[string]any{"models": gloves.Models, "wagonTotals": gloves.WagonTotals})
		if tc.totals == "" {
			body, err = json.Marshal(map[string]any{"models": gloves.Models})
		}
		if err != nil {
			t.Fatal(err)
		}
		// Напрямую и через автосохранение: проверка должна в нём вызываться.
		for way, err := range map[string]error{
			"напрямую":       validateGloves(gloves),
			"автосохранение": prepareInputPatch(map[string]json.RawMessage{"gloves": body}, &repository.GoodsDraftPatch{}),
		} {
			var validation *service.ValidationError
			if tc.want == "" && err != nil || tc.want != "" && (!errors.As(err, &validation) || validation.Message != tc.want || validation.Field != "gloves") {
				t.Errorf("%s, %s: %v, ждали %q", name, way, err, tc.want)
			}
		}
	}
	if err := validateGloves(nil); err != nil {
		t.Errorf("без партии: %v", err)
	}
}
