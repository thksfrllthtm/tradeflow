package goods

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/calculation"
	"github.com/shopspring/decimal"
	"github.com/xuri/excelize/v2"
)

// wtoInput — одна строка кода 4015 19 000 0 (ЕТТ 10%, НДС 16%): 100 × 1 USD × 500 = 50 000 ₸ ТС.
func wtoInput(wto bool) GoodsCalculationInput {
	snapshot := calculation.ApplyNomenclatureRates(nil, "4015190000", testNomenclature(), "")
	return GoodsCalculationInput{
		AssessmentDate: "2026-09-29", UsdKzt: "500", DeliveryMode: "none", GenericItems: true, WTO: wto,
		Items: []GoodsItemInput{{Name: "Перчатки", SupplierName: "Перчатки", Code: "4015190000", StandardName: directoryDisplayName(snapshot), DirectorySnapshot: snapshot, Pairs: "100", Places: "1", GrossKg: "10", PricePerPair: "1"}},
	}
}

func kzFivePercent() repository.TNVEDKZRate {
	five := decimal.RequireFromString("5")
	return repository.TNVEDKZRate{Code: "4015190000", RateText: "5", DutyType: "percentage", DutyPercent: &five}
}

func wtoDate(value string) *time.Time {
	date, _ := time.Parse("2006-01-02", value)
	return &date
}

func TestCalculationWTOUsesKZRate(t *testing.T) {
	svc := &GoodsService{kzRates: []repository.TNVEDKZRate{kzFivePercent()}}
	result, err := svc.Calculate(context.Background(), wtoInput(true))
	if err != nil {
		t.Fatal(err)
	}
	item := result.Items[0]
	// Пошлина РК 5% = 2 500; НДС 16% от 52 500 = 8 400; растаможка 10 900.
	if !result.WTO || item.DutyKZT != "2500.00" || item.VATKZT != "8400.00" || result.Totals.CustomsPaymentsKZT != "10900.00" {
		t.Fatalf("WTO calculation: wto %v duty %s VAT %s payments %s (errors %v)", result.WTO, item.DutyKZT, item.VATKZT, result.Totals.CustomsPaymentsKZT, item.Errors)
	}
	if item.WTORate != "5" {
		t.Fatalf("wtoRate must carry the KZ rate text, got %q", item.WTORate)
	}
	duty, _ := item.DirectorySnapshot["duty"].(map[string]any)
	if service.StringValue(duty, "sourceKind") != "kz_wto" || service.StringValue(duty, "source") != "Перечень ставок РК (ВТО), Решение Совета ЕЭК № 59" {
		t.Fatalf("duty source must be the KZ list, got %v", duty)
	}
	if result.WithoutWTO == nil || len(result.WithoutWTO.Items) != 1 {
		t.Fatalf("withoutWto must hold the usual calculation, got %+v", result.WithoutWTO)
	}
	plain := result.WithoutWTO.Items[0]
	// ЕТТ 10% = 5 000; НДС 16% от 55 000 = 8 800; растаможка 13 800.
	if plain.DutyKZT != "5000.00" || plain.VATKZT != "8800.00" || plain.WTORate != "" || result.WithoutWTO.Totals.CustomsPaymentsKZT != "13800.00" || result.WithoutWTO.WTO || result.WithoutWTO.WithoutWTO != nil {
		t.Fatalf("withoutWto: duty %s VAT %s wtoRate %q payments %s", plain.DutyKZT, plain.VATKZT, plain.WTORate, result.WithoutWTO.Totals.CustomsPaymentsKZT)
	}
}

func TestCalculationWithoutWTOIgnoresKZRate(t *testing.T) {
	svc := &GoodsService{kzRates: []repository.TNVEDKZRate{kzFivePercent()}}
	result, err := svc.Calculate(context.Background(), wtoInput(false))
	if err != nil {
		t.Fatal(err)
	}
	if item := result.Items[0]; result.WTO || item.DutyKZT != "5000.00" || item.WTORate != "" || result.WithoutWTO != nil {
		t.Fatalf("without WTO: wto %v duty %s wtoRate %q withoutWto %v", result.WTO, item.DutyKZT, item.WTORate, result.WithoutWTO)
	}
}

func TestCalculationWTOFallsBackToETT(t *testing.T) {
	notYet, expired, other, otherCode := kzFivePercent(), kzFivePercent(), kzFivePercent(), kzFivePercent()
	notYet.ValidFrom = wtoDate("2026-09-30")
	expired.ValidTo = wtoDate("2026-09-28")
	other.RateText, other.DutyType, other.DutyPercent = "5 или 0,1 евро за 1 л", "other", nil
	otherCode.Code = "4015110000"
	for name, rates := range map[string][]repository.TNVEDKZRate{
		"ставка РК ещё не действует": {notYet}, "ставка РК уже не действует": {expired},
		"ставка не разобрана": {other}, "кода нет в перечне": {otherCode}, "перечень пуст": nil,
	} {
		t.Run(name, func(t *testing.T) {
			result, err := (&GoodsService{kzRates: rates}).Calculate(context.Background(), wtoInput(true))
			if err != nil {
				t.Fatal(err)
			}
			if item := result.Items[0]; item.DutyKZT != "5000.00" || item.WTORate != "" || result.WithoutWTO == nil || result.WithoutWTO.Items[0].DutyKZT != "5000.00" {
				t.Fatalf("ETT expected: duty %s wtoRate %q", item.DutyKZT, item.WTORate)
			}
		})
	}
	// Граничные даты включительно: «с» и «по» в день сметы — ставка РК.
	edge := kzFivePercent()
	edge.ValidFrom, edge.ValidTo = wtoDate("2026-09-29"), wtoDate("2026-09-29")
	result, err := (&GoodsService{kzRates: []repository.TNVEDKZRate{edge}}).Calculate(context.Background(), wtoInput(true))
	if err != nil {
		t.Fatal(err)
	}
	if result.Items[0].DutyKZT != "2500.00" {
		t.Fatalf("a KZ rate valid on the assessment date must apply, got %s", result.Items[0].DutyKZT)
	}
}

func TestExportWTOAddsWithoutWTOColumnAndTotal(t *testing.T) {
	open := func(wto bool) *excelize.File {
		buffer, err := (&GoodsService{kzRates: []repository.TNVEDKZRate{kzFivePercent()}}).Export(context.Background(), wtoInput(wto))
		if err != nil {
			t.Fatal(err)
		}
		book, err := excelize.OpenReader(buffer)
		if err != nil {
			t.Fatal(err)
		}
		return book
	}
	raw := func(book *excelize.File, sheet, cell string) string {
		value, _ := book.GetCellValue(sheet, cell, excelize.Options{RawCellValue: true})
		return value
	}
	book := open(true)
	if raw(book, "Расчёт", "Z1") != "Растаможка, KZT" || raw(book, "Расчёт", "AA1") != "Растаможка без ВТО, KZT" || raw(book, "Расчёт", "AB1") != "Доставка, USD" {
		t.Fatalf("columns: %q %q %q", raw(book, "Расчёт", "Z1"), raw(book, "Расчёт", "AA1"), raw(book, "Расчёт", "AB1"))
	}
	if raw(book, "Расчёт", "Z2") != "10900" || raw(book, "Расчёт", "AA2") != "13800" || raw(book, "Расчёт", "AA3") != "13800" {
		t.Fatalf("row/total: with WTO %q, without %q, total without %q", raw(book, "Расчёт", "Z2"), raw(book, "Расчёт", "AA2"), raw(book, "Расчёт", "AA3"))
	}
	if raw(book, "Итоги", "A18") != "Растаможка к оплате" || raw(book, "Итоги", "B18") != "10900" ||
		raw(book, "Итоги", "A19") != "Растаможка к оплате без ВТО" || raw(book, "Итоги", "B19") != "13800" || raw(book, "Итоги", "C19") != "27.6" {
		t.Fatalf("summary: %q %q / %q %q %q", raw(book, "Итоги", "A18"), raw(book, "Итоги", "B18"), raw(book, "Итоги", "A19"), raw(book, "Итоги", "B19"), raw(book, "Итоги", "C19"))
	}
	marked := false
	rows, _ := book.GetRows("Итоги")
	for _, row := range rows {
		if len(row) > 1 && row[0] == "Ставки пошлин" && row[1] == "с ВТО (перечень РК)" {
			marked = true
		}
	}
	if !marked {
		t.Fatalf("the summary must say the estimate uses WTO rates: %v", rows)
	}

	plain := open(false)
	if raw(plain, "Расчёт", "AA1") != "Доставка, USD" || raw(plain, "Итоги", "A19") == "Растаможка к оплате без ВТО" {
		t.Fatalf("without WTO the export must not change: %q %q", raw(plain, "Расчёт", "AA1"), raw(plain, "Итоги", "A19"))
	}
}

// «ВТО+ЕТТ» — только по инвойсу: сохранённый в смете wto по ИТП, ИТС и СУР не действует — ставок РК нет,
// расчёт тот же, что без ВТО. Пошлина — ЕТТ 10%: по ИТС стоимость 2 × 1000 кг = 2000 USD, ТС 1 000 000, пошлина 100 000
// (по ставке РК 5% было бы 50 000); по СУР без файлов индикаторов — по инвойсу: 100 USD, ТС 50 000, пошлина 5 000;
// по ИТП стоимость подбирается под кассу 1000 USD — пошлина больше нуля и та же, что без ВТО.
func TestCalculationWTOOnlyByInvoice(t *testing.T) {
	svc := &GoodsService{kzRates: []repository.TNVEDKZRate{kzFivePercent()}}
	for mode, wantDuty := range map[string]string{"itp": "", "its": "100000.00", "sir": "5000.00"} {
		inputs := [2]GoodsCalculationInput{}
		for index, wto := range []bool{true, false} {
			input := wtoInput(wto)
			input.CustomsValueMode, input.ItpUsdPerKg, input.CustomsFeeKzt, input.PackageWeightKg = mode, "1", "10000", "0"
			input.Items[0].NetKg, input.Items[0].NetWeightUnit, input.Items[0].ItsUsdPerKg = "1000", "kg", "2"
			input.Items[0].GrossKg, input.Items[0].GrossWeightUnit = "2000", "kg"
			inputs[index] = input
		}
		result, err := svc.Calculate(context.Background(), inputs[0])
		if err != nil {
			t.Fatal(err)
		}
		plain, err := svc.Calculate(context.Background(), inputs[1])
		if err != nil {
			t.Fatal(err)
		}
		item := result.Items[0]
		duty, dutyErr := decimal.NewFromString(item.DutyKZT)
		if dutyErr != nil || !duty.IsPositive() || (wantDuty != "" && item.DutyKZT != wantDuty) || len(result.Totals.BlockingErrors) != 0 {
			t.Fatalf("%s: duty %q, want %q (errors %v, blocking %v)", mode, item.DutyKZT, wantDuty, item.Errors, result.Totals.BlockingErrors)
		}
		if result.WTO || result.WithoutWTO != nil || item.WTORate != "" || item.DutyKZT != plain.Items[0].DutyKZT || result.Totals.CustomsPaymentsKZT != plain.Totals.CustomsPaymentsKZT {
			t.Fatalf("%s: wto %v withoutWto %v wtoRate %q duty %s (без ВТО %s) payments %s (без ВТО %s) errors %v", mode, result.WTO, result.WithoutWTO, item.WTORate, item.DutyKZT, plain.Items[0].DutyKZT, result.Totals.CustomsPaymentsKZT, plain.Totals.CustomsPaymentsKZT, item.Errors)
		}
	}
}

// Ставка РК за литры не считается: в сообщении строки — текст ставки РК, а не ЕТТ; без ВТО — по ЕТТ.
func TestCalculationWTOUnsupportedKZRateShowsKZText(t *testing.T) {
	litre := repository.TNVEDKZRate{Code: "4015190000", RateText: "0,6 евро за 1 л", DutyType: "specific", DutyAmount: new(decimal.RequireFromString("0.6")), DutyCurrency: "EUR", DutyUnit: "л"}
	input := wtoInput(true)
	input.EurKzt = "600"
	result, err := (&GoodsService{kzRates: []repository.TNVEDKZRate{litre}}).Calculate(context.Background(), input)
	if err != nil {
		t.Fatal(err)
	}
	item := result.Items[0]
	messages := append(append([]string{}, item.Errors...), item.Warnings...)
	found := false
	for _, message := range messages {
		if strings.Contains(message, "«0,6 евро за 1 л»") {
			found = true
		}
		if strings.Contains(message, "10%") {
			t.Fatalf("the message must not show the ETT rate: %q", message)
		}
	}
	if !found {
		t.Fatalf("the row message must carry the KZ rate text, got %v", messages)
	}
	if result.WithoutWTO == nil || result.WithoutWTO.Items[0].DutyKZT != "5000.00" {
		t.Fatalf("withoutWto must use ETT 10%%: %+v", result.WithoutWTO)
	}
}

// wtoFeeInput — смета «ВТО+ЕТТ» со сбором 25 950: строка на каждый код из codes, каждая 100 × 1 USD × 500 = 50 000 ₸ ТС.
// 4015190000 — ЕТТ 10%, ставка РК 5%; 4015110000 — ЕТТ 10%, ставки РК нет. НДС 16%.
func wtoFeeInput(codes ...string) GoodsCalculationInput {
	nomenclature := testNomenclature()
	ten := decimal.RequireFromString("10")
	nomenclature.ByCode["4015110000"] = repository.TNVEDNomenclatureCode{Code: "4015110000", Name: "хирургические перчатки", TariffText: "10%", DutyType: "percentage", DutyPercent: &ten, VATPercent: decimal.RequireFromString("16")}
	input := wtoInput(true)
	input.CustomsFeeKzt, input.Items = "25950", nil
	for _, code := range codes {
		snapshot := calculation.ApplyNomenclatureRates(nil, code, nomenclature, "")
		input.Items = append(input.Items, GoodsItemInput{Name: "Перчатки", SupplierName: "Перчатки", Code: code, StandardName: directoryDisplayName(snapshot), DirectorySnapshot: snapshot, Pairs: "100", Places: "1", GrossKg: "10", PricePerPair: "1"})
	}
	return input
}

func wtoFees(result GoodsCalculationResult) []string {
	fees := make([]string, 0, len(result.Items))
	for _, item := range result.Items {
		fees = append(fees, item.FeeKZT)
	}
	return fees
}

// Как в «Брокере»: товары со ставками ВТО и ЕТТ — две ДТ, у каждой свой полный сбор.
func TestCalculationWTOMixedRowsPayTwoFees(t *testing.T) {
	svc := &GoodsService{kzRates: []repository.TNVEDKZRate{kzFivePercent()}}
	result, err := svc.Calculate(context.Background(), wtoFeeInput("4015190000", "4015110000"))
	if err != nil {
		t.Fatal(err)
	}
	// ВТО: пошлина 2 500; НДС 16% от 50 000 + 2 500 + 25 950 = 12 552; растаможка 41 002.
	// ЕТТ: пошлина 5 000; НДС 16% от 50 000 + 5 000 + 25 950 = 12 952; растаможка 43 902. Итог 84 904.
	wto, ett := result.Items[0], result.Items[1]
	if wto.WTORate != "5" || ett.WTORate != "" || wto.FeeKZT != "25950.00" || ett.FeeKZT != "25950.00" || wto.VATKZT != "12552.00" || ett.VATKZT != "12952.00" {
		t.Fatalf("rows: wtoRate %q/%q fee %s/%s VAT %s/%s", wto.WTORate, ett.WTORate, wto.FeeKZT, ett.FeeKZT, wto.VATKZT, ett.VATKZT)
	}
	if result.Totals.FeeKZT != "51900.00" || result.Totals.CustomsPaymentsKZT != "84904.00" {
		t.Fatalf("totals: fee %s payments %s", result.Totals.FeeKZT, result.Totals.CustomsPaymentsKZT)
	}
	// Без ВТО — одна ДТ: сбор пополам; НДС 16% от 50 000 + 5 000 + 12 975 = 10 876; итог 2 × 28 851.
	plain := result.WithoutWTO
	if plain == nil || plain.Totals.FeeKZT != "25950.00" || plain.Items[0].FeeKZT != "12975.00" || plain.Items[1].FeeKZT != "12975.00" || plain.Totals.CustomsPaymentsKZT != "57702.00" {
		t.Fatalf("withoutWto: %+v", plain)
	}
	buffer, err := svc.Export(context.Background(), wtoFeeInput("4015190000", "4015110000"))
	if err != nil {
		t.Fatal(err)
	}
	book, err := excelize.OpenReader(buffer)
	if err != nil {
		t.Fatal(err)
	}
	rows, _ := book.GetRows("Итоги", excelize.Options{RawCellValue: true})
	var fee []string
	for _, row := range rows {
		if len(row) > 1 && row[0] == "Сбор" {
			fee = append(fee, row[1])
		}
	}
	if strings.Join(fee, " | ") != "Фиксированный × 2 ДТ (ВТО и ЕТТ) | 51900" {
		t.Fatalf("summary fee rows: %q", fee)
	}
}

func TestCalculationWTOFeeGroups(t *testing.T) {
	svc := &GoodsService{kzRates: []repository.TNVEDKZRate{kzFivePercent()}}
	excludedETT := wtoFeeInput("4015190000", "4015190000", "4015110000")
	excludedETT.Items[2].Excluded = true
	withoutWTO := wtoFeeInput("4015190000", "4015110000")
	withoutWTO.WTO = false
	for name, test := range map[string]struct {
		input GoodsCalculationInput
		fees  []string
		total string
	}{
		"все строки с ВТО — одна ДТ":         {wtoFeeInput("4015190000", "4015190000"), []string{"12975.00", "12975.00"}, "25950.00"},
		"все строки без ВТО — одна ДТ":       {wtoFeeInput("4015110000", "4015110000"), []string{"12975.00", "12975.00"}, "25950.00"},
		"две строки ВТО и одна ЕТТ — две ДТ": {wtoFeeInput("4015190000", "4015190000", "4015110000"), []string{"12975.00", "12975.00", "25950.00"}, "51900.00"},
		"строка ЕТТ выключена — одна ДТ":     {excludedETT, []string{"12975.00", "12975.00", ""}, "25950.00"},
		"смета без ВТО — одна ДТ":            {withoutWTO, []string{"12975.00", "12975.00"}, "25950.00"},
	} {
		t.Run(name, func(t *testing.T) {
			result, err := svc.Calculate(context.Background(), test.input)
			if err != nil {
				t.Fatal(err)
			}
			if fees := wtoFees(result); strings.Join(fees, " ") != strings.Join(test.fees, " ") || result.Totals.FeeKZT != test.total {
				t.Fatalf("fees %v total %s, want %v %s", fees, result.Totals.FeeKZT, test.fees, test.total)
			}
		})
	}
}
