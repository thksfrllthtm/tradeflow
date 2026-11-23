package goods

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service/riskindicators"
	"github.com/shopspring/decimal"
)

func TestSIRSettingsDefaultsAndValidation(t *testing.T) {
	settings, err := parseSIRSettings(GoodsCalculationInput{CustomsValueMode: "sir", SirDiscountPercent: "-60%", SirCountry: " cn"})
	if err != nil || !settings.enabled || settings.weight != "net" || settings.discount.String() != "60" || settings.country != "CN" {
		t.Fatalf("settings %+v, %v", settings, err)
	}
	if settings, _ := parseSIRSettings(GoodsCalculationInput{}); settings.enabled || settings.country != riskindicators.DefaultCountry || settings.mode() != "invoice" {
		t.Fatalf("по умолчанию — по инвойсу, страна CN: %+v", settings)
	}
	for _, input := range []GoodsCalculationInput{
		{CustomsValueMode: "auto"}, {SirWeight: "tare"}, {SirDiscountPercent: "100"}, {SirDiscountPercent: "abc"}, {SirCountry: "China"},
	} {
		if _, err := parseSIRSettings(input); err == nil {
			t.Errorf("ожидалась ошибка для %+v", input)
		}
	}
}

func TestSIRBasisForRow(t *testing.T) {
	settings := sirSettings{enabled: true, weight: "gross", discount: decimal.RequireFromString("70"), country: "CN"}
	indicators := map[string]riskindicators.Indicator{"6107290000": {Code: "6107290000", Profile: "50100/190318/00024", PriceUSD: decimal.RequireFromString("22")}}
	if basis := settings.basis("6107290000", indicators, true); !basis.HasIndicator() || basis.PriceUSD.String() != "22" || basis.Profile != "50100/190318/00024" || basis.Weight != "gross" {
		t.Fatalf("basis %+v", basis)
	}
	if basis := settings.basis("6117100000", indicators, true); basis.HasIndicator() || !strings.Contains(basis.Missing, "6117100000") {
		t.Fatalf("нет кода: %+v", basis)
	}
	if basis := settings.basis("6107290000", nil, false); basis.HasIndicator() || !strings.Contains(basis.Missing, "не загружены") {
		t.Fatalf("не загружены: %+v", basis)
	}
}

// Смета по СУР без загруженных индикаторов считается по инвойсу и возвращает параметры СУР.
func TestGoodsCalculationSIRModeEchoesSettings(t *testing.T) {
	result, err := NewGoodsService().Calculate(context.Background(), GoodsCalculationInput{
		AssessmentDate: "2026-09-17", UsdKzt: "500", PackageWeightKg: "0.3", CustomsValueMode: "sir", SirWeight: "gross", SirDiscountPercent: "60",
		Items: []GoodsItemInput{{Name: "supplier", StandardName: "Резиновые перчатки", DirectorySnapshot: testGoodsSnapshot(), Places: "100", PairsPerPlace: "10", GrossKg: "100", Coefficient: "0.65"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.CustomsValueMode != "sir" || result.SirWeight != "gross" || result.SirDiscountPercent != "60" || result.SirCountry != "CN" {
		t.Fatalf("параметры %+v", result)
	}
	if item := result.Items[0]; item.CustomsBasis != "" || item.CustomsValueKZT == "" {
		t.Fatalf("строка: основа %q, ТС %q, %v", item.CustomsBasis, item.CustomsValueKZT, item.Warnings)
	}
}

// Смета по ИТП: касса = Σ нетто × ИТП (USD) — сколько клиент платит за растаможку. Стоимость строк
// = k × нетто (k USD/кг один на смету, цена из файла и ИТС карточки не участвуют), k подбирается так,
// чтобы растаможка к оплате в USD отличалась от кассы на заданную разницу (по умолчанию меньше на 35–45 USD);
// доставка — сверху. Режим и введённый ИТП возвращаются, ИТП не больше нуля — ошибка.
func TestGoodsCalculationITPMode(t *testing.T) {
	// Пошлина 10 %, НДС 12 % от (ТС + пошлина + сбор), сбор 10 000 KZT = 20 USD при курсе 500:
	// растаможка, USD = 0,1 × С + 0,12 × (1,1 × С + 20) + 20 = 0,232 × С + 22,4, где С — ТС в USD.
	snapshot := func() map[string]any {
		s := testGoodsSnapshot()
		s["duty"] = map[string]any{"type": "percentage", "percent": "10"}
		s["vat"] = map[string]any{"type": "percentage", "percent": "12"}
		return s
	}
	row := func(net string) GoodsItemInput {
		return GoodsItemInput{Name: "supplier", StandardName: "Резиновые перчатки", DirectorySnapshot: snapshot(), Pairs: net, PricePerPair: "9.99", GrossKg: "2000", GrossWeightUnit: "kg", NetKg: net, NetWeightUnit: "kg"}
	}
	input := GoodsCalculationInput{
		AssessmentDate: "2026-09-17", UsdKzt: "500", PackageWeightKg: "0", CustomsFeeKzt: "10000", CustomsValueMode: "itp", ItpUsdPerKg: "1,0",
		Items: []GoodsItemInput{row("1000")},
	}
	gapUSD := func(result GoodsCalculationResult, cash string) decimal.Decimal {
		payments := decimal.RequireFromString(result.Totals.CustomsPaymentsKZT).Div(decimal.RequireFromString(result.UsdKzt)).Round(2)
		return decimal.RequireFromString(cash).Sub(payments)
	}
	inGap := func(gap decimal.Decimal) bool {
		return gap.GreaterThanOrEqual(decimal.NewFromInt(35)) && gap.LessThanOrEqual(decimal.NewFromInt(45))
	}

	// 1) Одна строка: касса = 1000 кг × 1 = 1000 USD. Поиск: k = 1, 2, 4 (недостача 49,6) — мало, 8 — много;
	// бисекция 6, 5, 4,5, 4,25, 4,125, 4,0625 → недостача 35,10. Стоимость 4,0625 × 1000 = 4062,50 USD,
	// ТС = 4062,50 × 500 = 2 031 250,00; пошлина 203 125,00; НДС = (2 031 250 + 203 125 + 10 000) × 12 % = 269 325,00;
	// растаможка 482 450,00 KZT = 964,90 USD, недостача 1000 − 964,90 = 35,10.
	result, err := NewGoodsService().Calculate(context.Background(), input)
	if err != nil {
		t.Fatal(err)
	}
	if result.CustomsValueMode != "itp" || result.ItpUsdPerKg != "1" {
		t.Fatalf("параметры: режим %q, ИТП %q", result.CustomsValueMode, result.ItpUsdPerKg)
	}
	item := result.Items[0]
	if item.GoodsCost != "4062.50" || item.GoodsCostCurrency != "USD" || item.CustomsValueKZT != "2031250.00" || item.DutyKZT != "203125.00" || item.VATKZT != "269325.00" || item.Status != "calculated" {
		t.Fatalf("строка: стоимость %q %q, ТС %q, пошлина %q, НДС %q, %s, %v %v", item.GoodsCost, item.GoodsCostCurrency, item.CustomsValueKZT, item.DutyKZT, item.VATKZT, item.Status, item.Errors, item.Warnings)
	}
	if result.Totals.CustomsPaymentsKZT != "482450.00" || !gapUSD(result, "1000").Equal(decimal.RequireFromString("35.10")) || len(result.Totals.BlockingErrors) != 0 {
		t.Fatalf("итог: растаможка %q, недостача %s, %v", result.Totals.CustomsPaymentsKZT, gapUSD(result, "1000"), result.Totals.BlockingErrors)
	}

	// 2) Две строки 300 и 700 кг: касса та же 1000 USD, сбор 5 000 + 5 000, формула та же — k = 4,0625,
	// стоимость делится по нетто: 1218,75 и 2843,75 USD.
	two := input
	two.Items = []GoodsItemInput{row("300"), row("700")}
	result, err = NewGoodsService().Calculate(context.Background(), two)
	if err != nil {
		t.Fatal(err)
	}
	if a, b := result.Items[0], result.Items[1]; a.GoodsCost != "1218.75" || b.GoodsCost != "2843.75" || a.Status != "calculated" || b.Status != "calculated" {
		t.Fatalf("две строки: стоимость %q и %q, %s %s, %v %v", a.GoodsCost, b.GoodsCost, a.Status, b.Status, a.Errors, b.Errors)
	}
	perKg := func(index int) decimal.Decimal {
		return decimal.RequireFromString(result.Items[index].GoodsCost).Div(decimal.RequireFromString(result.Items[index].NetKG))
	}
	if !perKg(0).Equal(perKg(1)) || !inGap(gapUSD(result, "1000")) {
		t.Fatalf("две строки: USD/кг %s и %s, недостача %s", perKg(0), perKg(1), gapUSD(result, "1000"))
	}

	// 3) Доставка 100 USD, даже отмеченная «уже в цене», идёт в ТС сверху; касса от неё не зависит.
	// Растаможка = 0,232 × (С + 100) + 22,4. Поиск: k = 1, 2, 4 (недостача 26,4) → бисекция 3, 3,5, 3,75,
	// 3,875, 3,9375 → стоимость 3937,50; ТС = (3937,50 + 100) × 500 = 2 018 750,00; пошлина 201 875,00;
	// НДС = (2 018 750 + 201 875 + 10 000) × 12 % = 267 675,00; растаможка 479 550,00 KZT = 959,10 USD,
	// недостача 40,90.
	withDelivery := input
	withDelivery.DeliveryMode, withDelivery.DeliveryTotalUsd = "total", "100"
	withDelivery.Items = []GoodsItemInput{row("1000")}
	withDelivery.Items[0].DeliveryAlreadyInCost = true
	result, err = NewGoodsService().Calculate(context.Background(), withDelivery)
	if err != nil {
		t.Fatal(err)
	}
	if item := result.Items[0]; item.GoodsCost != "3937.50" || item.DeliveryUSD != "100.00" || item.CustomsValueKZT != "2018750.00" || item.DutyKZT != "201875.00" || item.VATKZT != "267675.00" {
		t.Fatalf("с доставкой: стоимость %q, доставка %q, ТС %q, пошлина %q, НДС %q", item.GoodsCost, item.DeliveryUSD, item.CustomsValueKZT, item.DutyKZT, item.VATKZT)
	}
	if result.Totals.CustomsPaymentsKZT != "479550.00" || !gapUSD(result, "1000").Equal(decimal.RequireFromString("40.90")) {
		t.Fatalf("с доставкой: растаможка %q, недостача %s", result.Totals.CustomsPaymentsKZT, gapUSD(result, "1000"))
	}

	// 4) Касса 10 кг × 1 = 10 USD меньше одного сбора 20 USD: подобрать нельзя — блокирующая ошибка.
	small := input
	small.Items = []GoodsItemInput{row("10")}
	result, err = NewGoodsService().Calculate(context.Background(), small)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(result.Totals.BlockingErrors, func(message string) bool {
		return strings.Contains(message, "По ИТП") && strings.Contains(message, "10.00")
	}) {
		t.Fatalf("касса меньше сбора: %v", result.Totals.BlockingErrors)
	}

	// 5) Разница по умолчанию возвращается: меньше кассы на 35–45.
	result, err = NewGoodsService().Calculate(context.Background(), input)
	if err != nil {
		t.Fatal(err)
	}
	if result.ItpGapMode != "under" || result.ItpGapMin != "35" || result.ItpGapMax != "45" {
		t.Fatalf("разница по умолчанию: %q %q–%q", result.ItpGapMode, result.ItpGapMin, result.ItpGapMax)
	}

	// 6) Больше кассы на 10–20: платежи − касса ∈ [10; 20], цель 15. Поиск: k = 1, 2, 4 (−49,6) — мало, 8 — много;
	// бисекция 6, 5, 4,5, 4,25 (8,4), 4,375, 4,3125, 4,28125 (цена за кг до 4 знаков: 4,2813) → +15,66. Стоимость 4281,30 USD,
	// ТС = 2 140 650,00; пошлина 214 065,00; НДС = (2 140 650 + 214 065 + 10 000) × 12 % = 283 765,80; растаможка 507 830,80 KZT
	// = 1015,66 USD — на 15,66 больше кассы 1000.
	over := input
	over.ItpGapMode, over.ItpGapMin, over.ItpGapMax = "over", "10", "20"
	result, err = NewGoodsService().Calculate(context.Background(), over)
	if err != nil {
		t.Fatal(err)
	}
	if item := result.Items[0]; item.GoodsCost != "4281.30" || item.CustomsValueKZT != "2140650.00" || item.DutyKZT != "214065.00" || item.VATKZT != "283765.80" {
		t.Fatalf("больше кассы: стоимость %q, ТС %q, пошлина %q, НДС %q", item.GoodsCost, item.CustomsValueKZT, item.DutyKZT, item.VATKZT)
	}
	if result.Totals.CustomsPaymentsKZT != "507830.80" || !gapUSD(result, "1000").Equal(decimal.RequireFromString("-15.66")) || len(result.Totals.BlockingErrors) != 0 {
		t.Fatalf("больше кассы: растаможка %q, недостача %s, %v", result.Totals.CustomsPaymentsKZT, gapUSD(result, "1000"), result.Totals.BlockingErrors)
	}
	if result.ItpGapMode != "over" || result.ItpGapMin != "10" || result.ItpGapMax != "20" {
		t.Fatalf("больше кассы, эхо: %q %q–%q", result.ItpGapMode, result.ItpGapMin, result.ItpGapMax)
	}

	// 7) Меньше кассы на 20–25: цель −22,5. Бисекция 6, 5, 4,5, 4,25 (+8,4), 4,125 → −20,60. Стоимость 4125,00 USD,
	// ТС = 2 062 500,00; пошлина 206 250,00; НДС = (2 062 500 + 206 250 + 10 000) × 12 % = 273 450,00;
	// растаможка 489 700,00 KZT = 979,40 USD, недостача 20,60.
	under := input
	under.ItpGapMode, under.ItpGapMin, under.ItpGapMax = "under", "20", "25"
	result, err = NewGoodsService().Calculate(context.Background(), under)
	if err != nil {
		t.Fatal(err)
	}
	if item := result.Items[0]; item.GoodsCost != "4125.00" || item.CustomsValueKZT != "2062500.00" || item.DutyKZT != "206250.00" || item.VATKZT != "273450.00" {
		t.Fatalf("меньше кассы на 20–25: стоимость %q, ТС %q, пошлина %q, НДС %q", item.GoodsCost, item.CustomsValueKZT, item.DutyKZT, item.VATKZT)
	}
	if result.Totals.CustomsPaymentsKZT != "489700.00" || !gapUSD(result, "1000").Equal(decimal.RequireFromString("20.60")) || len(result.Totals.BlockingErrors) != 0 {
		t.Fatalf("меньше кассы на 20–25: растаможка %q, недостача %s, %v", result.Totals.CustomsPaymentsKZT, gapUSD(result, "1000"), result.Totals.BlockingErrors)
	}

	// 8) Не подобрать — в ошибке направление и диапазон.
	smallOver := small
	smallOver.ItpGapMode, smallOver.ItpGapMin, smallOver.ItpGapMax = "over", "1", "2"
	result, err = NewGoodsService().Calculate(context.Background(), smallOver)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(result.Totals.BlockingErrors, func(message string) bool {
		return strings.Contains(message, "на 1–2 USD больше кассы")
	}) {
		t.Fatalf("больше кассы, не подобрать: %v", result.Totals.BlockingErrors)
	}

	// 9) Неверная разница — ошибка проверки.
	for _, gap := range [][3]string{{"under", "50", "40"}, {"under", "-1", "5"}, {"over", "1", "abc"}, {"sideways", "", ""}} {
		bad := input
		bad.ItpGapMode, bad.ItpGapMin, bad.ItpGapMax = gap[0], gap[1], gap[2]
		if _, err := NewGoodsService().Calculate(context.Background(), bad); err == nil {
			t.Errorf("разница %v: ожидалась ошибка", gap)
		}
	}

	for _, value := range []string{"0", "-1", "abc"} {
		bad := input
		bad.ItpUsdPerKg = value
		if _, err := NewGoodsService().Calculate(context.Background(), bad); err == nil {
			t.Errorf("ИТП %q: ожидалась ошибка", value)
		}
	}
	// Режим ИТП без ИТП: цена из файла и ИТС карточки стоимость не дают, строка просит ИТП.
	for _, generic := range []bool{false, true} {
		missing := input
		missing.ItpUsdPerKg, missing.GenericItems = "", generic
		result, err := NewGoodsService().Calculate(context.Background(), missing)
		if err != nil {
			t.Fatal(err)
		}
		item := result.Items[0]
		if item.GoodsCost != "" || item.CustomsValueKZT != "" || item.Status == "calculated" || !slices.Contains(item.Errors, "Укажите ИТП, USD за 1 кг") {
			t.Fatalf("без ИТП (generic=%v): стоимость %q, ТС %q, %s, %v %v", generic, item.GoodsCost, item.CustomsValueKZT, item.Status, item.Errors, item.Warnings)
		}
		for _, message := range append(slices.Clone(item.Errors), item.Warnings...) {
			if strings.Contains(message, "цен") || strings.Contains(message, "стоимост") {
				t.Fatalf("без ИТП (generic=%v): лишнее сообщение %q", generic, message)
			}
		}
	}
	// ИТП сохраняется и в режиме «по инвойсу», чтобы переключение не сбрасывало его: 9,99 × 1000 = 9990,00.
	invoice := input
	invoice.CustomsValueMode = "invoice"
	if result, err := NewGoodsService().Calculate(context.Background(), invoice); err != nil || result.ItpUsdPerKg != "1" || result.Items[0].GoodsCost != "9990.00" {
		t.Fatalf("по инвойсу: ИТП %q, стоимость %q, %v", result.ItpUsdPerKg, result.Items[0].GoodsCost, err)
	}
}

// Смета по ИТС: стоимость строки = ИТС этой строки × нетто в USD; цена из файла и ИТС карточки
// не участвуют. Нет ИТС или он не число больше нуля — у строки нет стоимости и блокирующая ошибка,
// остальная смета считается. По инвойсу ИТС строки не участвует.
func TestGoodsCalculationITSMode(t *testing.T) {
	row := func(its string) GoodsItemInput {
		return GoodsItemInput{Name: "supplier", StandardName: "Резиновые перчатки", DirectorySnapshot: testGoodsSnapshot(), Pairs: "30", PricePerPair: "9.99", GrossKg: "110", GrossWeightUnit: "kg", NetKg: "100", NetWeightUnit: "kg", ItsUsdPerKg: its}
	}
	input := GoodsCalculationInput{
		AssessmentDate: "2026-09-17", UsdKzt: "450", PackageWeightKg: "0", CustomsValueMode: "its",
		Items: []GoodsItemInput{row("0,8"), row(""), row("abc"), row("0")},
	}
	result, err := NewGoodsService().Calculate(context.Background(), input)
	if err != nil {
		t.Fatal(err)
	}
	if result.CustomsValueMode != "its" {
		t.Fatalf("режим %q", result.CustomsValueMode)
	}
	// 0,8 × 100 = 80 USD; цена за пару 80 / 30 = 2,6667 (4 знака) × 30 = 80,001 → 80,00; ТС = 80,00 × 450 = 36 000,00.
	if item := result.Items[0]; item.GoodsCost != "80.00" || item.GoodsCostCurrency != "USD" || item.CustomsValueKZT != "36000.00" || item.Status != "calculated" || item.ItsUsdPerKg != "0.8" {
		t.Fatalf("строка A: стоимость %q %q, ТС %q, ИТС %q, %s, %v %v", item.GoodsCost, item.GoodsCostCurrency, item.CustomsValueKZT, item.ItsUsdPerKg, item.Status, item.Errors, item.Warnings)
	}
	for index, want := range map[int]string{1: "Укажите ИТС, USD за 1 кг", 2: "ИТС — число больше нуля, USD за 1 кг", 3: "ИТС — число больше нуля, USD за 1 кг"} {
		item := result.Items[index]
		if item.GoodsCost != "" || item.CustomsValueKZT != "" || item.Status == "calculated" || !slices.Contains(item.Errors, want) {
			t.Fatalf("строка %d: стоимость %q, ТС %q, %s, %v %v", index, item.GoodsCost, item.CustomsValueKZT, item.Status, item.Errors, item.Warnings)
		}
		for _, message := range append(slices.Clone(item.Errors), item.Warnings...) {
			if strings.Contains(message, "цен") || strings.Contains(message, "стоимост") {
				t.Fatalf("строка %d: лишнее сообщение %q", index, message)
			}
		}
	}
	// По инвойсу ИТС строки не участвует: 9,99 × 30 = 299,70.
	invoice := input
	invoice.CustomsValueMode = "invoice"
	invoice.Items = []GoodsItemInput{row("0,8")}
	if result, err := NewGoodsService().Calculate(context.Background(), invoice); err != nil || result.Items[0].GoodsCost != "299.70" {
		t.Fatalf("по инвойсу: стоимость %q, %v", result.Items[0].GoodsCost, err)
	}
}
