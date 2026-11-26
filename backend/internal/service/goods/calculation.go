package goods

// Расчёт сметы товаров: растаможка по строкам и итоги.

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/antidumping"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/calculation"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/riskindicators"
	"github.com/shopspring/decimal"
)

type GoodsService struct {
	repository *repository.Repository
	// kzRates — перечень ставок РК для юнит-тестов без базы (repository == nil).
	kzRates []repository.TNVEDKZRate
	// photos — хранилище фото: выгрузка в XLSX загружает из него фото по ссылкам.
	photos *photostore.Store
}

// NewGoodsService accepts the repository optionally to keep the service easy
// to construct in isolated tests. In the running server it is always supplied
// so directory selections are re-read and verified on the server.
func NewGoodsService(repositories ...*repository.Repository) *GoodsService {
	var repo *repository.Repository
	if len(repositories) > 0 {
		repo = repositories[0]
	}
	return &GoodsService{repository: repo}
}

// SetPhotoStore — хранилище фото для выгрузки строк, у которых фото — ссылка /api/photos/….
func (s *GoodsService) SetPhotoStore(store *photostore.Store) { s.photos = store }

func (s *GoodsService) Calculate(ctx context.Context, input GoodsCalculationInput) (GoodsCalculationResult, error) {
	_ = ctx
	if len(input.Items) > MaxRowsPerSheet {
		return GoodsCalculationResult{}, &service.ValidationError{Field: "items", Message: fmt.Sprintf("В расчёте не может быть больше %d строк", MaxRowsPerSheet)}
	}
	if strings.TrimSpace(input.AssessmentDate) == "" {
		return GoodsCalculationResult{}, &service.ValidationError{Field: "assessmentDate", Message: "Укажите дату расчёта"}
	}
	assessmentDate, err := time.Parse("2006-01-02", strings.TrimSpace(input.AssessmentDate))
	if err != nil {
		return GoodsCalculationResult{}, &service.ValidationError{Field: "assessmentDate", Message: "Укажите дату в формате ГГГГ-ММ-ДД"}
	}

	var usd decimal.Decimal
	if strings.TrimSpace(input.UsdKzt) != "" {
		usd, err = service.ParsePositive(input.UsdKzt, "usdKzt", false)
		if err != nil {
			return GoodsCalculationResult{}, err
		}
	} else {
		return GoodsCalculationResult{}, &service.ValidationError{Field: "usdKzt", Message: "Курс USD обязателен"}
	}

	euro, err := service.ParseOptionalPositive(input.EurKzt, "eurKzt")
	if err != nil {
		return GoodsCalculationResult{}, err
	}

	deliveryMode := strings.ToLower(strings.TrimSpace(input.DeliveryMode))
	// "none" — смета без доставки; пустой режим (старые черновики) считается так же.
	if deliveryMode != "" && deliveryMode != "none" && deliveryMode != "wagons" && deliveryMode != "total" {
		return GoodsCalculationResult{}, &service.ValidationError{Field: "deliveryMode", Message: "Выберите режим доставки"}
	}

	var wagons *decimal.Decimal
	var deliveryTotalUSD *decimal.Decimal
	tariff := decimal.NewFromInt(420)

	switch deliveryMode {
	case "wagons":
		if strings.TrimSpace(input.Wagons) == "" {
			return GoodsCalculationResult{}, &service.ValidationError{Field: "wagons", Message: "Укажите количество вагонов"}
		}
		wagons, err = service.CalcOptionalNonNegative(input.Wagons, "wagons")
		if err != nil {
			return GoodsCalculationResult{}, err
		}
		tariff, err = service.ParseNonNegativeDefault(input.WagonTariffUsd, tariff, "wagonTariffUsd")
		if err != nil {
			return GoodsCalculationResult{}, err
		}
		total := wagons.Mul(tariff).Round(2)
		deliveryTotalUSD = &total
	case "total":
		if strings.TrimSpace(input.DeliveryTotalUsd) == "" {
			return GoodsCalculationResult{}, &service.ValidationError{Field: "deliveryTotalUsd", Message: "Укажите общую доставку"}
		}
		total, parseErr := service.CalcOptionalNonNegative(input.DeliveryTotalUsd, "deliveryTotalUsd")
		if parseErr != nil {
			return GoodsCalculationResult{}, parseErr
		}
		deliveryTotalUSD = total
	}

	pkg, err := service.ParseNonNegativeDefault(input.PackageWeightKg, decimal.NewFromFloat(0.3), "packageWeightKg")
	if err != nil {
		return GoodsCalculationResult{}, err
	}

	fee, err := service.ResolveCustomsFee(input.CustomsFeeKzt, input.Mrp, input.FeeMultiplier)
	if err != nil {
		return GoodsCalculationResult{}, err
	}

	cash, err := service.CalcOptionalNonNegative(input.CashUsd, "cashUsd")
	if err != nil {
		return GoodsCalculationResult{}, err
	}

	sir, err := parseSIRSettings(input)
	if err != nil {
		return GoodsCalculationResult{}, err
	}
	// «ВТО+ЕТТ» — только по инвойсу: выбор сохраняется в смете и в других режимах, но там не действует.
	input.WTO = input.WTO && sir.mode() == "invoice"

	// A browser may keep a stale snapshot in local storage.  In the running
	// server the directory entry id is the only trusted reference; names and
	// ИТС are reloaded from PostgreSQL for every calculation, and duty/VAT come
	// from the nomenclature by the row's code.  This keeps a user from changing
	// a coefficient or duty by editing the request body.
	snapshots := make([]map[string]any, len(input.Items))
	codes := []string{}
	for index, inItem := range input.Items {
		snapshot, snapshotErr := s.resolveDirectorySnapshot(ctx, inItem, input.GenericItems)
		if snapshotErr != nil {
			return GoodsCalculationResult{}, &service.ValidationError{Field: "items", Message: fmt.Sprintf("Строка %d: %s", index+1, snapshotErr.Error())}
		}
		snapshots[index] = snapshot
		if code := calculation.RowTNVEDCode(snapshot, inItem.Code); code != "" {
			codes = append(codes, code)
		}
	}
	if s.repository != nil {
		rates, err := s.loadNomenclatureRates(ctx, codes)
		if err != nil {
			return GoodsCalculationResult{}, err
		}
		if rates.AntiDumping, err = antidumping.NewService(s.repository).Measures(ctx); err != nil {
			return GoodsCalculationResult{}, err
		}
		rates.Origin = input.Origin
		for index, inItem := range input.Items {
			snapshots[index] = calculation.ApplyNomenclatureRates(snapshots[index], inItem.Code, rates, inItem.AntiDumpingChoice)
		}
	}
	// Смета «с ВТО»: пошлина по перечню РК там, где ставка есть и действует на дату сметы.
	// Исходные snapshots остаются для расчёта без ВТО.
	var wtoSnapshots []map[string]any
	if input.WTO {
		kzRates, err := s.loadKZRates(ctx, codes)
		if err != nil {
			return GoodsCalculationResult{}, err
		}
		wtoSnapshots = make([]map[string]any, len(snapshots))
		for index, snapshot := range snapshots {
			wtoSnapshots[index] = calculation.ApplyKZRate(snapshot, kzRates, assessmentDate)
		}
	}
	euro = resolveEUR(ctx, euro, assessmentDate.Format("2006-01-02"), input.Items, snapshots)
	if input.WTO {
		// Ставка РК может быть в евро, когда ставка ЕТТ — нет.
		euro = resolveEUR(ctx, euro, assessmentDate.Format("2006-01-02"), input.Items, wtoSnapshots)
	}
	indicators, indicatorsLoaded := map[string]riskindicators.Indicator{}, false
	if sir.enabled && s.repository != nil {
		if indicators, indicatorsLoaded, err = riskindicators.NewService(s.repository).Lookup(ctx, riskindicators.SortedCodes(codes), sir.country); err != nil {
			return GoodsCalculationResult{}, err
		}
	}

	prepared := preparedCalculation{
		input: input, assessmentDate: assessmentDate, usd: usd, euro: euro, deliveryMode: deliveryMode, wagons: wagons,
		deliveryTotalUSD: deliveryTotalUSD, tariff: tariff, pkg: pkg, fee: fee, cash: cash, sir: sir,
		snapshots: snapshots, indicators: indicators, indicatorsLoaded: indicatorsLoaded,
	}
	// calculate — один расчёт при стоимости perKg USD/кг (ИТП). С ВТО (только по инвойсу, perKg не действует) —
	// по ставкам РК и рядом тот же расчёт без ВТО.
	calculate := func(perKg *decimal.Decimal) GoodsCalculationResult {
		if !input.WTO {
			return calculatePrepared(prepared, perKg)
		}
		wto := prepared
		wto.snapshots = wtoSnapshots
		result := calculatePrepared(wto, perKg)
		withoutWTO := calculatePrepared(prepared, perKg)
		result.WTO, result.WithoutWTO = true, &withoutWTO
		return result
	}
	if sir.itp && sir.itpPerKg != nil {
		// По ИТП стоимость строк подбирается под кассу: расчёт в памяти повторяется, БД не читается.
		return fitITP(func(perKg decimal.Decimal) GoodsCalculationResult {
			return calculate(&perKg)
		}, *sir.itpPerKg, usd, sir), nil
	}
	return calculate(sir.itpPerKg), nil
}

// preparedCalculation — данные сметы, прочитанные и проверенные Calculate (в том числе из БД);
// calculatePrepared считает по ним в памяти.
type preparedCalculation struct {
	input                   GoodsCalculationInput
	assessmentDate          time.Time
	usd, tariff, pkg        decimal.Decimal
	euro, wagons, fee, cash *decimal.Decimal
	deliveryTotalUSD        *decimal.Decimal
	deliveryMode            string
	sir                     sirSettings
	snapshots               []map[string]any
	indicators              map[string]riskindicators.Indicator
	indicatorsLoaded        bool
}

// splitsWTODeclarations — среди невыключенных строк есть и посчитанные по ставке РК (ВТО), и по ЕТТ:
// такая смета оформляется двумя ДТ.
func splitsWTODeclarations(items []calculation.CalculationItem) bool {
	wto, ett := false, false
	for _, item := range items {
		if !item.Excluded {
			wto, ett = wto || item.WTORate != "", ett || item.WTORate == ""
		}
	}
	return wto && ett
}

// calculatePrepared — расчёт строк и итогов. itpPerKg — стоимость за 1 кг нетто в режиме «по ИТП»
// (nil — ИТП не указан); введённый ИТП в результате берётся из p.sir.
func calculatePrepared(p preparedCalculation, itpPerKg *decimal.Decimal) GoodsCalculationResult {
	input, assessmentDate, usd, euro, deliveryMode, wagons := p.input, p.assessmentDate, p.usd, p.euro, p.deliveryMode, p.wagons
	deliveryTotalUSD, tariff, pkg, fee, cash, sir := p.deliveryTotalUSD, p.tariff, p.pkg, p.fee, p.cash, p.sir
	snapshots, indicators, indicatorsLoaded := p.snapshots, p.indicators, p.indicatorsLoaded

	items := make([]calculation.CalculationItem, 0, len(input.Items))
	for index, inItem := range input.Items {
		snapshot := snapshots[index]
		coefficient := inItem.Coefficient
		if input.DirectoryCoefficientOnly {
			// The copied calculator has no manual ИТС field. Only a trusted
			// directory snapshot may provide the coefficient for that screen.
			coefficient = ""
		}
		itemIn := calculation.CalculationItemInput{
			SourceRow:             inItem.SourceRow,
			StandardName:          strings.TrimSpace(inItem.StandardName),
			SupplierName:          strings.TrimSpace(inItem.SupplierName),
			Code:                  inItem.Code,
			Pairs:                 inItem.Pairs,
			Places:                inItem.Places,
			PairsPerPlace:         inItem.PairsPerPlace,
			GrossKG:               inItem.GrossKg,
			NetKG:                 inItem.NetKg,
			NetSource:             inItem.NetSource,
			PackageWeightKG:       inItem.PackageWeightKg,
			Coefficient:           coefficient,
			PricePerPair:          inItem.PricePerPair,
			CostInput:             inItem.CostInput,
			CostCurrency:          inItem.CostCurrency,
			ExtraExpenses:         inItem.ExtraExpenses,
			CustomsValueDirectKZT: inItem.CustomsValueDirectKZT,
			DeliveryUSD:           inItem.DeliveryUsd,
			DeliveryManual:        inItem.DeliveryManual,
			DeliveryAlreadyInCost: inItem.DeliveryAlreadyInCost,
			DeliveryIncluded:      inItem.DeliveryIncluded,
			Excluded:              inItem.Excluded,
			DirectorySnapshot:     snapshot,
			GenericItems:          input.GenericItems,
		}
		if sir.enabled {
			itemIn.SIR = sir.basis(calculation.RowTNVEDCode(snapshot, inItem.Code), indicators, indicatorsLoaded)
		}
		if snapshot != nil {
			itemIn.StandardName = directoryDisplayName(snapshot)
			if value, ok := snapshot["code"].(string); ok {
				itemIn.Code = value
			}
			// The directory value is the default. An operator may intentionally
			// override the coefficient for this one shipment row; an empty value
			// still falls back to the trusted directory snapshot. Duty/VAT remain
			// immutable directory values.
			if strings.TrimSpace(itemIn.Coefficient) == "" {
				if value, ok := snapshot["companyCoefficient"].(string); ok {
					itemIn.Coefficient = value
				}
			}
		}
		// По ИТП стоимость за кг одна на смету (подобрана под кассу, см. fitITP), по ИТС — своя у строки;
		// ИТС карточки не подставляется.
		perKg, missing := itpPerKg, "Укажите ИТП, USD за 1 кг"
		if sir.its {
			perKg, missing = nil, "Укажите ИТС, USD за 1 кг"
			if text := strings.TrimSpace(inItem.ItsUsdPerKg); text != "" {
				// Опечатка в ИТС — ошибка этой строки, а не всего запроса: остальная смета считается.
				if value, err := service.ParseDecimal(text); err == nil && value.IsPositive() {
					perKg = &value
					itemIn.ItsUsdPerKg = value.String()
				} else {
					missing = "ИТС — число больше нуля, USD за 1 кг"
				}
			}
		}
		if (sir.itp || sir.its) && perKg == nil {
			// ИТП/ИТС ещё не введён: цена и стоимость из файла не участвуют, строка просит значение.
			itemIn.PricePerPair, itemIn.CostInput = "", ""
			itemIn.ValueMissing = missing
		}
		if (sir.itp || sir.its) && perKg != nil {
			// Стоимость строки = (стоимость за кг по ИТП или ИТС) × нетто в USD: цена и стоимость из файла не участвуют,
			// значение заменяет ИТС карточки, а доставка всегда идёт в ТС сверху. Прямая ТС в тенге
			// по-прежнему важнее.
			itemIn.PricePerPair, itemIn.CostInput, itemIn.CostCurrency = "", "", "USD"
			itemIn.Coefficient = perKg.String()
			itemIn.DeliveryAlreadyInCost = false
		}
		if itemIn.SupplierName == "" {
			itemIn.SupplierName = strings.TrimSpace(inItem.Name)
		}
		if itemIn.StandardName == "" {
			// Keep the supplier name separate. A directory card is still required
			// by calculateItem before a row can become calculated.
			itemIn.StandardName = ""
		}
		itemIn.GrossWeightUnit = strings.TrimSpace(inItem.GrossWeightUnit)
		if itemIn.GrossWeightUnit == "" && inItem.GrossKg != "" {
			// The dedicated screen labels its weight inputs in kilograms. Older
			// browser drafts predate the explicit unit field, so retain that
			// documented screen contract when upgrading such a draft.
			itemIn.GrossWeightUnit = "kg"
		}
		itemIn.NetWeightUnit = strings.TrimSpace(inItem.NetWeightUnit)
		if itemIn.NetWeightUnit == "" && inItem.NetKg != "" {
			itemIn.NetWeightUnit = "kg"
		}
		item := calculation.CalculateItem(itemIn, usd, service.DecimalValueOrZero(euro), pkg)
		if duty, _ := snapshot["duty"].(map[string]any); service.StringValue(duty, "sourceKind") == calculation.KZWTOSourceKind {
			item.WTORate = service.StringValue(duty, "rateText")
		}
		items = append(items, item)
	}

	calculation.AllocateDelivery(items, deliveryTotalUSD, usd)

	globalCalculationIssues := make([]string, 0)
	if deliveryTotalUSD != nil {
		expectedDelivery := deliveryTotalUSD.Round(2)
		var actualDelivery decimal.Decimal
		manualDelivery := false
		missingGross := false
		includedRows := 0
		for _, item := range items {
			if item.Excluded {
				continue
			}
			includedRows++
			if item.DeliveryManual {
				manualDelivery = true
			}
			if strings.TrimSpace(item.GrossKG) == "" || !service.MustDecimal(item.GrossKG).IsPositive() {
				missingGross = true
			}
			if item.DeliveryUSD != "" {
				actualDelivery = actualDelivery.Add(service.MustDecimal(item.DeliveryUSD))
			}
		}
		if !manualDelivery && missingGross && expectedDelivery.IsPositive() {
			for i := range items {
				if items[i].Excluded {
					continue
				}
				items[i].Warnings = append(items[i].Warnings, "Распределение доставки: не для всех включённых строк указан положительный брутто")
				items[i].Status = "needs_review"
			}
		}
		if manualDelivery && !actualDelivery.Equal(expectedDelivery) {
			for i := range items {
				if items[i].Excluded {
					continue
				}
				items[i].Warnings = append(items[i].Warnings, "Ручное распределение доставки не равно общей доставке")
				items[i].Status = "needs_review"
			}
		}
		if !manualDelivery && actualDelivery.IsZero() && expectedDelivery.IsPositive() {
			const noDistribution = "Распределение доставки: невозможно распределить"
			if includedRows == 0 {
				globalCalculationIssues = append(globalCalculationIssues, noDistribution)
			}
			for i := range items {
				if items[i].Excluded {
					continue
				}
				items[i].Warnings = append(items[i].Warnings, noDistribution)
				items[i].Status = "needs_review"
			}
		}
	}

	for i := range items {
		items[i].CustomsValueKZT, items[i].DutyKZT, items[i].AntiDumpingKZT, items[i].VATKZT = "", "", "", ""
		allIssues := append(append([]string{}, items[i].Errors...), items[i].Warnings...)
		items[i].Errors = nil
		items[i].Warnings = calculation.FilterRateWarnings(allIssues)
		calculation.CalculateTariff(&items[i], calculation.ParseItemStringDecimal(items[i].NetKG), calculation.ParseItemStringDecimal(items[i].Pairs), calculation.ParseItemStringDecimal(items[i].Places), usd, service.DecimalValueOrZero(euro), &items[i].Warnings)
		items[i].Errors, items[i].Warnings = calculation.SplitCalculationIssues(items[i].Warnings)
		if items[i].Excluded {
			items[i].Status = "excluded"
		} else if len(items[i].Errors) == 0 && len(items[i].Warnings) == 0 && (items[i].GoodsCost != "" || items[i].CustomsBasis == "sir") && items[i].CustomsValueKZT != "" && items[i].DutyKZT != "" && items[i].VATKZT != "" {
			items[i].Status = "calculated"
		} else {
			items[i].Status = "needs_review"
		}
	}

	calculation.AllocateFee(items, fee, true)
	if splitsWTODeclarations(items) {
		// Как в «Брокере»: товары со ставками ВТО и ЕТТ оформляются двумя ДТ — у каждой свой полный сбор.
		for _, wto := range []bool{true, false} {
			var group []calculation.CalculationItem
			var indexes []int
			for i := range items {
				if !items[i].Excluded && (items[i].WTORate != "") == wto {
					group, indexes = append(group, items[i]), append(indexes, i)
				}
			}
			calculation.AllocateFee(group, fee, true)
			for j, i := range indexes {
				items[i].FeeKZT = group[j].FeeKZT
			}
		}
	}

	for i := range items {
		calculation.UpdateVATWithFee(&items[i])
	}

	var totalCost, totalDelivery, totalDeliveryKZT, customsValue, duty, antiDumping, vat, feeTotal decimal.Decimal
	calculated, needsReview, errorCount, warningCount, totalCount := 0, len(globalCalculationIssues) > 0, len(globalCalculationIssues), 0, 0
	blockingErrors := append([]string(nil), globalCalculationIssues...)

	for i := range items {
		item := &items[i]
		if item.Excluded {
			continue
		}
		totalCount++
		if item.CostUSD != "" {
			totalCost = totalCost.Add(service.MustDecimal(item.CostUSD))
		}
		if item.DeliveryUSD != "" {
			totalDelivery = totalDelivery.Add(service.MustDecimal(item.DeliveryUSD))
		}
		if item.DeliveryKZT != "" {
			totalDeliveryKZT = totalDeliveryKZT.Add(service.MustDecimal(item.DeliveryKZT))
		}
		if item.CustomsValueKZT != "" {
			customsValue = customsValue.Add(service.MustDecimal(item.CustomsValueKZT))
		}
		if item.DutyKZT != "" {
			duty = duty.Add(service.MustDecimal(item.DutyKZT))
		}
		if item.AntiDumpingKZT != "" {
			antiDumping = antiDumping.Add(service.MustDecimal(item.AntiDumpingKZT))
		}
		if item.VATKZT != "" {
			vat = vat.Add(service.MustDecimal(item.VATKZT))
		}
		if item.FeeKZT != "" {
			feeTotal = feeTotal.Add(service.MustDecimal(item.FeeKZT))
		}
		errorCount += len(item.Errors)
		warningCount += len(item.Warnings)
		for _, issue := range item.Errors {
			if len(blockingErrors) < 20 {
				blockingErrors = append(blockingErrors, issue)
			}
		}
		if item.Status == "calculated" {
			calculated++
		} else {
			needsReview = true
		}
	}
	unsupportedCount := 0
	for i := range items {
		if items[i].Excluded {
			continue
		}
		for _, issue := range append(append([]string{}, items[i].Errors...), items[i].Warnings...) {
			if calculation.UnsupportedSchemeIssue(issue) {
				unsupportedCount++
				break
			}
		}
	}

	if deliveryTotalUSD != nil {
		totalDelivery = deliveryTotalUSD.Round(2)
		totalDeliveryKZT = totalDelivery.Mul(usd).Round(2)
	}

	customsPaymentsKZT := duty.Add(antiDumping).Add(vat).Add(feeTotal).Round(2)
	customsPaymentsText := customsPaymentsKZT.StringFixed(2)
	if unsupportedCount > 0 {
		customsPaymentsText = ""
		blockingErrors = append(blockingErrors, fmt.Sprintf("Итог растаможки не выводится: расчёт не поддерживается для %d позиций", unsupportedCount))
	}
	expensesKZT := customsPaymentsKZT.Add(totalDeliveryKZT).Round(2)
	expensesUSD := expensesKZT.Div(usd).Round(2)
	balance := decimal.Zero
	if cash != nil {
		balance = cash.Sub(expensesUSD).Round(2)
	}

	result := GoodsCalculationResult{
		AssessmentDate:     assessmentDate.Format("2006-01-02"),
		Origin:             strings.TrimSpace(input.Origin),
		UsdKzt:             usd.String(),
		EurKzt:             service.DecimalPtrString(euro),
		Wagons:             service.DecimalPtrString(wagons),
		WagonTariffUsd:     tariff.String(),
		DeliveryMode:       deliveryMode,
		DeliveryTotalUsd:   service.DecimalPtrString(deliveryTotalUSD),
		PackageWeightKg:    pkg.String(),
		CustomsFeeKzt:      service.DecimalPtrString(fee),
		Mrp:                strings.TrimSpace(input.Mrp),
		FeeMultiplier:      strings.TrimSpace(input.FeeMultiplier),
		CashUsd:            service.DecimalPtrString(cash),
		CustomsValueMode:   sir.mode(),
		ItpUsdPerKg:        service.DecimalPtrString(sir.itpPerKg),
		ItpGapMode:         sir.itpGapMode(),
		ItpGapMin:          sir.itpGapMin.String(),
		ItpGapMax:          sir.itpGapMax.String(),
		SirWeight:          sir.weight,
		SirDiscountPercent: sir.discount.String(),
		SirCountry:         sir.country,
		Items:              items,
	}

	result.Totals = calculation.CalculationTotals{
		TotalCostUSD:          totalCost.Round(2).StringFixed(2),
		TotalDeliveryUSD:      totalDelivery.Round(2).StringFixed(2),
		DeliveryKZT:           totalDeliveryKZT.Round(2).StringFixed(2),
		DeliveryInCustomsKZT:  "0.00",
		DeliveryInExpensesKZT: totalDeliveryKZT.Round(2).StringFixed(2),
		CustomsValueKZT:       customsValue.Round(2).StringFixed(2),
		DutyKZT:               duty.Round(2).StringFixed(2),
		AntiDumpingKZT:        antiDumping.Round(2).StringFixed(2),
		VATKZT:                vat.Round(2).StringFixed(2),
		FeeKZT:                feeTotal.Round(2).StringFixed(2),
		CustomsPaymentsKZT:    customsPaymentsText,
		ExpensesKZT:           expensesKZT.StringFixed(2),
		ExpensesUSD:           expensesUSD.StringFixed(2),
		CashBalanceUSD:        balance.StringFixed(2),
		CalculatedCount:       calculated,
		TotalCount:            totalCount,
		NeedsReview:           needsReview,
		ErrorCount:            errorCount,
		WarningCount:          warningCount,
		BlockingErrors:        blockingErrors,
	}

	return result
}
