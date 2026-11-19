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

// Смета по ИТП: стоимость каждой строки = ИТП × нетто в USD (цена из файла и ИТС карточки не участвуют),
// дальше ТС, пошлина и НДС — как по инвойсу; доставка всегда сверху. Режим и ИТП возвращаются,
// ИТП не больше нуля — ошибка.
func TestGoodsCalculationITPMode(t *testing.T) {
	input := GoodsCalculationInput{
		AssessmentDate: "2026-09-17", UsdKzt: "450", PackageWeightKg: "0", CustomsValueMode: "itp", ItpUsdPerKg: "1,1",
		Items: []GoodsItemInput{{Name: "supplier", StandardName: "Резиновые перчатки", DirectorySnapshot: testGoodsSnapshot(), Pairs: "30", PricePerPair: "9.99", GrossKg: "110", GrossWeightUnit: "kg", NetKg: "100.5", NetWeightUnit: "kg"}},
	}
	result, err := NewGoodsService().Calculate(context.Background(), input)
	if err != nil {
		t.Fatal(err)
	}
	if result.CustomsValueMode != "itp" || result.ItpUsdPerKg != "1.1" {
		t.Fatalf("параметры: режим %q, ИТП %q", result.CustomsValueMode, result.ItpUsdPerKg)
	}
	// 1,1 × 100,5 = 110,55 USD; ТС = 110,55 × 450 = 49 747,50.
	if item := result.Items[0]; item.GoodsCost != "110.55" || item.GoodsCostCurrency != "USD" || item.CustomsValueKZT != "49747.50" || item.Status != "calculated" {
		t.Fatalf("строка: стоимость %q %q, ТС %q, %s, %v %v", item.GoodsCost, item.GoodsCostCurrency, item.CustomsValueKZT, item.Status, item.Errors, item.Warnings)
	}
	// Доставка, даже отмеченная «уже в цене», добавляется сверху: цена инвойса в ИТП не участвует.
	// Одна строка получает всю доставку 10 USD: ТС = (110,55 + 10) × 450 = 54 247,50.
	withDelivery := input
	withDelivery.DeliveryMode, withDelivery.DeliveryTotalUsd = "total", "10"
	withDelivery.Items = []GoodsItemInput{input.Items[0]}
	withDelivery.Items[0].DeliveryAlreadyInCost = true
	if result, err := NewGoodsService().Calculate(context.Background(), withDelivery); err != nil || result.Items[0].GoodsCost != "110.55" || result.Items[0].DeliveryUSD != "10.00" || result.Items[0].CustomsValueKZT != "54247.50" {
		t.Fatalf("с доставкой: стоимость %q, доставка %q, ТС %q, %v", result.Items[0].GoodsCost, result.Items[0].DeliveryUSD, result.Items[0].CustomsValueKZT, err)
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
	// ИТП сохраняется и в режиме «по инвойсу», чтобы переключение не сбрасывало его.
	invoice := input
	invoice.CustomsValueMode = "invoice"
	if result, err := NewGoodsService().Calculate(context.Background(), invoice); err != nil || result.ItpUsdPerKg != "1.1" || result.Items[0].GoodsCost != "299.70" {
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
