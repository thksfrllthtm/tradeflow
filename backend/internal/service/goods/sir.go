package goods

// Режим сметы «ТС по СУР»: параметры из запроса и индикатор каждой строки.

import (
	"fmt"
	"strings"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/calculation"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/riskindicators"
	"github.com/shopspring/decimal"
)

type sirSettings struct {
	enabled  bool
	weight   string
	discount decimal.Decimal
	country  string
	// itp — режим «по ИТП»: касса = Σ нетто × itpPerKg в USD, стоимость строк = k × нетто, k подбирается
	// под кассу (fitITP), дальше ТС как по инвойсу. itpPerKg nil — ИТП не указан: стоимости у строк нет,
	// каждая просит ИТП.
	itp      bool
	itpPerKg *decimal.Decimal
	// Разница растаможки с кассой по ИТП: больше кассы (itpGapOver) или меньше, на itpGapMin–itpGapMax USD.
	itpGapOver           bool
	itpGapMin, itpGapMax decimal.Decimal
	// its — режим «по ИТС»: как ИТП, но значение своё у каждой строки (GoodsItemInput.ItsUsdPerKg).
	its bool
}

// parseSIRSettings проверяет параметры СУР и ИТП; они сохраняются и в других режимах, чтобы
// переключение режима не сбрасывало вес, снижение, страну и ИТП.
func parseSIRSettings(input GoodsCalculationInput) (sirSettings, error) {
	settings := sirSettings{weight: "net", country: riskindicators.NormalizeCountry(input.SirCountry), itpGapMin: itpDefaultGapMin, itpGapMax: itpDefaultGapMax}
	switch mode := strings.ToLower(strings.TrimSpace(input.CustomsValueMode)); mode {
	case "", "invoice":
	case "sir":
		settings.enabled = true
	case "itp":
		settings.itp = true
	case "its":
		settings.its = true
	default:
		return settings, &service.ValidationError{Field: "customsValueMode", Message: "Выберите, как считать таможенную стоимость: по инвойсу, по ИТП, по ИТС или по СУР"}
	}
	if text := strings.TrimSpace(input.ItpUsdPerKg); text != "" {
		value, err := service.ParseDecimal(text)
		if err != nil || !value.IsPositive() {
			return settings, &service.ValidationError{Field: "itpUsdPerKg", Message: "ИТП — число больше нуля, USD за 1 кг"}
		}
		settings.itpPerKg = &value
	}
	switch mode := strings.ToLower(strings.TrimSpace(input.ItpGapMode)); mode {
	case "", "under":
	case "over":
		settings.itpGapOver = true
	default:
		return settings, &service.ValidationError{Field: "itpGapMode", Message: "Итог по ИТП — меньше или больше кассы"}
	}
	for _, gap := range []struct {
		field, text string
		value       *decimal.Decimal
	}{{"itpGapMin", input.ItpGapMin, &settings.itpGapMin}, {"itpGapMax", input.ItpGapMax, &settings.itpGapMax}} {
		if text := strings.TrimSpace(gap.text); text != "" {
			value, err := service.ParseDecimal(text)
			if err != nil || value.IsNegative() {
				return settings, &service.ValidationError{Field: gap.field, Message: "Разница с кассой по ИТП — числа не меньше нуля, USD"}
			}
			*gap.value = value
		}
	}
	if settings.itpGapMin.GreaterThan(settings.itpGapMax) {
		return settings, &service.ValidationError{Field: "itpGapMin", Message: "Разница с кассой по ИТП: «от» не больше «до»"}
	}
	switch weight := strings.ToLower(strings.TrimSpace(input.SirWeight)); weight {
	case "", "net":
	case "gross":
		settings.weight = "gross"
	default:
		return settings, &service.ValidationError{Field: "sirWeight", Message: "Вес для СУР — нетто или брутто"}
	}
	if text := strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(input.SirDiscountPercent), "%")); text != "" {
		value, err := service.ParseDecimal(strings.TrimPrefix(text, "-"))
		if err != nil || value.IsNegative() || value.GreaterThanOrEqual(decimal.NewFromInt(100)) {
			return settings, &service.ValidationError{Field: "sirDiscountPercent", Message: "Снижение СУР — число от 0 до 99,99 %"}
		}
		settings.discount = value
	}
	if !riskindicators.ValidCountry(settings.country) {
		return settings, &service.ValidationError{Field: "sirCountry", Message: "Страна для СУР — двухбуквенный код, например CN"}
	}
	return settings, nil
}

func (s sirSettings) mode() string {
	if s.enabled {
		return "sir"
	}
	if s.itp {
		return "itp"
	}
	if s.its {
		return "its"
	}
	return "invoice"
}

// Разница растаможки к оплате с кассой по ИТП по умолчанию — меньше кассы на 35–45 USD, как в подборе цен
// под кассу на фронте (BUDGET_MIN_GAP и BUDGET_MAX_GAP в distributeBudget.ts).
var (
	itpDefaultGapMin = decimal.NewFromInt(35)
	itpDefaultGapMax = decimal.NewFromInt(45)
)

// itpMaxSteps — предел шагов удвоения и, отдельно, бисекции при подборе стоимости по ИТП.
const itpMaxSteps = 50

func (s sirSettings) itpGapMode() string {
	if s.itpGapOver {
		return "over"
	}
	return "under"
}

// fitITP — режим «по ИТП». ИТП — индикатор таможенных платежей: касса = Σ нетто × ИТП в USD по
// невыключенным строкам — сколько клиент платит за растаможку. Стоимость каждой строки = k × нетто
// (k USD/кг один на смету, стоимость делится по весу нетто), k подбирается так, чтобы растаможка к
// оплате в USD (пошлина + антидемпинг + НДС + сбор, без доставки; до центов, как на экране) была
// меньше или больше кассы (sir.itpGapOver) на sir.itpGapMin–itpGapMax USD. Работаем с d = платежи − касса:
// меньше кассы — d ∈ [−max; −min], больше — d ∈ [min; max]. d не убывает с ростом k, поэтому верхняя
// граница ищется удвоением от ИТП, а k — бисекцией к середине диапазона (k до 6 знаков); принимается
// первое d из диапазона. Не подобрать — блокирующая ошибка и ближайший снизу результат.
func fitITP(calculate func(perKg decimal.Decimal) GoodsCalculationResult, itp, usd decimal.Decimal, sir sirSettings) GoodsCalculationResult {
	first := calculate(itp)
	cash := decimal.Zero
	for _, item := range first.Items {
		if !item.Excluded && item.NetKG != "" {
			cash = cash.Add(service.MustDecimal(item.NetKG).Mul(itp))
		}
	}
	cash = service.RoundMoney(cash)
	low, high := sir.itpGapMin, sir.itpGapMax
	if !sir.itpGapOver {
		low, high = sir.itpGapMax.Neg(), sir.itpGapMin.Neg()
	}
	two := decimal.NewFromInt(2)
	target := low.Add(high).Div(two)
	notFitted := func(result GoodsCalculationResult) GoodsCalculationResult {
		return itpNotFitted(result, cash, usd, sir)
	}
	// diff — растаможка к оплате минус касса, USD; false — итог растаможки не выводится.
	diff := func(result GoodsCalculationResult) (decimal.Decimal, bool) {
		text := strings.TrimSpace(result.Totals.CustomsPaymentsKZT)
		if text == "" {
			return decimal.Zero, false
		}
		return service.RoundMoney(service.MustDecimal(text).Div(usd)).Sub(cash), true
	}
	fits := func(value decimal.Decimal) bool {
		return value.GreaterThanOrEqual(low) && value.LessThanOrEqual(high)
	}

	// Самая маленькая стоимость: растаможка уже выше диапазона — подобрать нельзя.
	lo := decimal.New(1, -6)
	best := calculate(lo)
	value, ok := diff(best)
	if !ok || value.GreaterThan(high) {
		return notFitted(best)
	}
	if fits(value) {
		return best
	}
	// Верхняя граница: удваиваем k от ИТП, пока d ниже цели.
	hi, result := itp, first
	for step := 0; ; step++ {
		if value, ok = diff(result); !ok {
			return notFitted(result)
		}
		if fits(value) {
			return result
		}
		if value.GreaterThan(target) {
			break
		}
		lo, best = hi, result
		if step == itpMaxSteps {
			return notFitted(best)
		}
		hi = hi.Mul(two)
		result = calculate(hi)
	}
	// Бисекция: у lo d ниже диапазона, у hi выше.
	for step := 0; step < itpMaxSteps; step++ {
		mid := lo.Add(hi).Div(two).Round(6)
		if !mid.GreaterThan(lo) || !mid.LessThan(hi) {
			break
		}
		result = calculate(mid)
		if value, ok = diff(result); !ok {
			return notFitted(result)
		}
		if fits(value) {
			return result
		}
		if value.LessThan(target) {
			lo, best = mid, result
		} else {
			hi = mid
		}
	}
	// Платежи прыгают из-за округлений и узкий диапазон не пойман: ближайшее снизу значение.
	return notFitted(best)
}

// itpNotFitted — стоимость по ИТП под кассу не подобрана: блокирующая ошибка сметы.
func itpNotFitted(result GoodsCalculationResult, cash, usd decimal.Decimal, sir sirSettings) GoodsCalculationResult {
	message := fmt.Sprintf("По ИТП: итог растаможки не посчитан — стоимость под кассу Σ нетто × ИТП = %s USD не подобрана", cash.StringFixed(2))
	if text := strings.TrimSpace(result.Totals.CustomsPaymentsKZT); text != "" {
		payments := service.RoundMoney(service.MustDecimal(text).Div(usd))
		direction := "меньше"
		if sir.itpGapOver {
			direction = "больше"
		}
		message = fmt.Sprintf("По ИТП: растаможка %s USD, касса Σ нетто × ИТП = %s USD — подобрать стоимость так, чтобы растаможка была на %s–%s USD %s кассы, нельзя",
			payments.StringFixed(2), cash.StringFixed(2), sir.itpGapMin.String(), sir.itpGapMax.String(), direction)
	}
	result.Totals.BlockingErrors = append(result.Totals.BlockingErrors, message)
	result.Totals.NeedsReview = true
	result.Totals.ErrorCount++
	return result
}

// basis — индикатор строки с кодом code; без индикатора строка считается по инвойсу с пояснением.
func (s sirSettings) basis(code string, indicators map[string]riskindicators.Indicator, loaded bool) *calculation.SIRBasis {
	basis := &calculation.SIRBasis{Country: s.country, Weight: s.weight, DiscountPercent: s.discount}
	switch indicator, found := indicators[code]; {
	case code == "":
		// Строка без кода уже помечена ошибкой «укажите код».
	case !loaded:
		basis.Missing = "СУР: индикаторы не загружены (администратор загружает файлы профилей риска на странице «Номенклатура») — ТС по инвойсу"
	case !found:
		basis.Missing = fmt.Sprintf("СУР: для кода %s и страны %s индикатора нет — ТС по инвойсу", code, s.country)
	default:
		price := indicator.PriceUSD
		basis.PriceUSD, basis.Profile = &price, indicator.Profile
	}
	return basis
}
