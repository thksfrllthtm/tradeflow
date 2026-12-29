package gloves

import (
	"errors"
	"testing"

	"github.com/shopspring/decimal"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/calculation"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/goods"
)

// calculated — смета из трёх строк (вторая выключена) и её результат.
func calculated() (goods.GoodsCalculationInput, goods.GoodsCalculationResult) {
	input := goods.GoodsCalculationInput{
		Gloves: &goods.GlovesBatch{Number: " GL-61 ", InvoiceDate: "2026-12-29", Wagon: " 52117763 ", Brands: map[string]string{"c": "Капкан", "b": "Чужая"}},
		Items: []goods.GoodsItemInput{{ID: "a", Name: "Перчатки резиновые", StandardName: "Не то"}, {ID: "b", Name: "Выключена", Excluded: true},
			{ID: "c", Name: "Перчатки с покрытием"}},
		ResultTools: &goods.GoodsResultTools{Budget: &goods.GoodsBudgetState{Amount: "11 000,50"}},
	}
	row := func(code, pairs, places, gross, net, price, cost string) calculation.CalculationItem {
		return calculation.CalculationItem{PairPriceUSD: price, CostUSD: cost, PairPrice: "999", GoodsCost: "999",
			CalculationItemInput: calculation.CalculationItemInput{StandardName: "Карточка", Code: code, Pairs: pairs, Places: places, GrossKG: gross, NetKG: net}}
	}
	result := goods.GoodsCalculationResult{UsdKzt: "512.34",
		Items: []calculation.CalculationItem{row("4015190000", "24000", "100", "1500.5", "1470.5", "0.1234", "2961.60"),
			row("", "", "", "", "", "", ""), row("6116102000", "1200", "10", "80", "77", "0.5000", "600.00")},
		Totals: calculation.CalculationTotals{TotalDeliveryUSD: "840.00", CustomsPaymentsKZT: "5600000.25"},
	}
	result.Items[1].Excluded = true
	return input, result
}

func TestDocInputFromCalculation(t *testing.T) {
	input, result := calculated()
	got, err := DocInputFromCalculation(input, result)
	if err != nil {
		t.Fatal(err)
	}
	if got.Number != "GL-61" || got.Wagon != "52117763" || got.Date.Format(documentDates) != "29.12.2026" || len(got.Items) != 2 {
		t.Fatalf("партия = %+v", got)
	}
	for i, want := range [][9]string{
		{"Перчатки резиновые", "4015190000", "", "24000", "100", "1500.5", "1470.5", "0.1234", "2961.6"},
		{"Перчатки с покрытием", "6116102000", "Капкан", "1200", "10", "80", "77", "0.5", "600"},
	} {
		item := got.Items[i]
		if have := [9]string{item.Name, item.Code, item.Brand, item.Pairs.String(), item.Places.String(), item.GrossKg.String(), item.NetKg.String(),
			item.Price.String(), item.Sum.String()}; have != want {
			t.Errorf("строка %d: %v, ожидалось %v", i, have, want)
		}
	}
	null := func(value string) decimal.NullDecimal {
		return decimal.NewNullDecimal(decimal.RequireFromString(value))
	}
	for name, pair := range map[string][2]decimal.NullDecimal{
		"доставка": {decimal.NewNullDecimal(got.DeliveryUSD), null("840")}, "касса": {got.CashUSD, null("11000.5")},
		"курс": {got.UsdKzt, null("512.34")}, "растаможка": {got.CustomsPaymentsKZT, null("5600000.25")},
	} {
		if pair[0].Valid != pair[1].Valid || !pair[0].Decimal.Equal(pair[1].Decimal) {
			t.Errorf("%s: %v, ожидалось %v", name, pair[0], pair[1])
		}
	}
}

// Касса не задана или не больше нуля, доставки и итога растаможки нет — в документах пусто.
func TestDocInputWithoutOptionalValues(t *testing.T) {
	for name, tools := range map[string]*goods.GoodsResultTools{
		"нет инструментов": nil, "нет бюджета": {}, "пусто": {Budget: &goods.GoodsBudgetState{}},
		"ноль": {Budget: &goods.GoodsBudgetState{Amount: "0"}}, "не число": {Budget: &goods.GoodsBudgetState{Amount: "много"}},
	} {
		input, result := calculated()
		input.ResultTools, input.Gloves.Brands = tools, nil
		result.Totals = calculation.CalculationTotals{}
		got, err := DocInputFromCalculation(input, result)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if got.CashUSD.Valid || got.CustomsPaymentsKZT.Valid || !got.DeliveryUSD.IsZero() || got.Items[1].Brand != "" {
			t.Errorf("%s: %+v", name, got)
		}
	}
}

func TestDocInputErrors(t *testing.T) {
	const noPrice = "Строка 3: нет цены. Сначала подберите цены под кассу"
	for name, tc := range map[string]struct {
		edit func(*goods.GoodsCalculationInput, *goods.GoodsCalculationResult)
		want string
	}{
		"нет партии": {func(in *goods.GoodsCalculationInput, _ *goods.GoodsCalculationResult) { in.Gloves = nil }, "У сметы нет данных партии перчаток"},
		"плохая дата": {func(in *goods.GoodsCalculationInput, _ *goods.GoodsCalculationResult) {
			in.Gloves.InvoiceDate = "29.12.2026"
		},
			"Укажите дату инвойса в формате ГГГГ-ММ-ДД"},
		"нет цены": {func(_ *goods.GoodsCalculationInput, r *goods.GoodsCalculationResult) { r.Items[2].PairPriceUSD = "" }, noPrice},
		"цена ноль": {func(_ *goods.GoodsCalculationInput, r *goods.GoodsCalculationResult) {
			r.Items[2].PairPriceUSD = "0.0000"
		}, noPrice},
		"нет стоимости":    {func(_ *goods.GoodsCalculationInput, r *goods.GoodsCalculationResult) { r.Items[2].CostUSD = "" }, noPrice},
		"стоимость ноль":   {func(_ *goods.GoodsCalculationInput, r *goods.GoodsCalculationResult) { r.Items[2].CostUSD = "0.00" }, noPrice},
		"нетто не считано": {func(_ *goods.GoodsCalculationInput, r *goods.GoodsCalculationResult) { r.Items[0].NetKG = "" }, "Строка 1: нет веса нетто"},
	} {
		input, result := calculated()
		tc.edit(&input, &result)
		_, err := DocInputFromCalculation(input, result)
		var validation *service.ValidationError
		if !errors.As(err, &validation) || validation.Message != tc.want {
			t.Errorf("%s: %v", name, err)
		}
	}
}
