package calculation

// Строки расчёта растаможки: ввод строки, посчитанная строка и итоги сметы товаров.

import (
	"github.com/shopspring/decimal"
)

type CalculationItemInput struct {
	SourceRow             int            `json:"sourceRow,omitempty"`
	DirectorySnapshot     map[string]any `json:"directorySnapshot,omitempty"`
	StandardName          string         `json:"standardName"`
	SupplierName          string         `json:"supplierName"`
	PhotoURL              string         `json:"photoUrl"`
	ImageAssetIDs         []int64        `json:"imageAssetIds,omitempty"`
	Code                  string         `json:"code"`
	Pairs                 string         `json:"pairs"`
	Places                string         `json:"places"`
	PairsPerPlace         string         `json:"pairsPerPlace"`
	GrossKG               string         `json:"grossKg"`
	GrossWeightUnit       string         `json:"grossWeightUnit,omitempty"`
	NetKG                 string         `json:"netKg"`
	NetWeightUnit         string         `json:"netWeightUnit,omitempty"`
	NetSource             string         `json:"netSource"`
	PackageWeightKG       string         `json:"packageWeightKg"`
	Coefficient           string         `json:"coefficient"`
	PricePerPair          string         `json:"pricePerPair"`
	CostInput             string         `json:"costInput"`
	CostCurrency          string         `json:"costCurrency"`
	ExtraExpenses         string         `json:"extraExpenses"`
	CustomsValueDirectKZT string         `json:"customsValueDirectKzt"`
	DeliveryUSD           string         `json:"deliveryUsd"`
	DeliveryManual        bool           `json:"deliveryManual"`
	DeliveryAlreadyInCost bool           `json:"deliveryAlreadyInCost"`
	DeliveryIncluded      bool           `json:"deliveryIncluded"`
	Excluded              bool           `json:"excluded"`
	GenericItems          bool           `json:"-"`
	// SIR — смета в режиме «ТС по СУР»; nil — ТС по инвойсу. Задаёт только сервер.
	SIR *SIRBasis `json:"-"`
	// ItsUsdPerKg — ИТС строки в смете «по ИТС» (нормализованный), только для показа: расчёт идёт через Coefficient.
	ItsUsdPerKg string `json:"itsUsdPerKg,omitempty"`
	// ValueMissing — смета «по ИТП»/«по ИТС» без значения: стоимости у строки нет, вместо сообщения о цене
	// строка выдаёт этот текст. Задаёт только сервер.
	ValueMissing string `json:"-"`
}

// SIRBasis — условия расчёта ТС строки по стоимостному индикатору риска:
// ТС = вес × индикатор × (1 − снижение %) × курс USD; доставка и доп. расходы — сверху.
type SIRBasis struct {
	// PriceUSD — индикатор кода для страны, USD за 1 кг; nil — индикатора нет (Missing объясняет),
	// тогда ТС строки считается по инвойсу.
	PriceUSD        *decimal.Decimal
	Missing         string
	Profile         string
	Country         string
	Weight          string // "net" или "gross"
	DiscountPercent decimal.Decimal
}

// SIRResult — как посчитана ТС строки по СУР (для показа в смете и выгрузке).
type SIRResult struct {
	Profile         string `json:"profile"`
	Country         string `json:"country"`
	PriceUSD        string `json:"priceUsd"`
	DiscountPercent string `json:"discountPercent"`
	PricePerKgUSD   string `json:"pricePerKgUsd"`
	Weight          string `json:"weight"`
	WeightKg        string `json:"weightKg"`
	ValueUSD        string `json:"valueUsd"`
}

// SIRIndicator — индикатор СУР строки (есть у кода для страны), даже если ТС по нему не посчитана (нет веса).
type SIRIndicator struct {
	Profile       string `json:"profile"`
	Country       string `json:"country"`
	PriceUSD      string `json:"priceUsd"`
	PricePerKgUSD string `json:"pricePerKgUsd"`
}

type CalculationItem struct {
	CalculationItemInput
	CostUSD           string   `json:"costUsd"`
	PairPriceUSD      string   `json:"pairPriceUsd"`
	GoodsCost         string   `json:"goodsCost"`
	GoodsCostCurrency string   `json:"goodsCostCurrency"`
	PairPrice         string   `json:"pairPrice"`
	CustomsValueKZT   string   `json:"customsValueKzt"`
	DutyKZT           string   `json:"dutyKzt"`
	AntiDumpingKZT    string   `json:"antiDumpingKzt"`
	VATKZT            string   `json:"vatKzt"`
	VATBaseKZT        string   `json:"vatBaseKzt"`
	FeeKZT            string   `json:"feeKzt"`
	DeliveryKZT       string   `json:"deliveryKzt"`
	Status            string   `json:"status"`
	Errors            []string `json:"errors"`
	Warnings          []string `json:"warnings"`
	// CustomsBasis — "sir", когда ТС строки посчитана по СУР (SIRResult — как); иначе пусто (по инвойсу).
	CustomsBasis string        `json:"customsBasis,omitempty"`
	SIRResult    *SIRResult    `json:"sir,omitempty"`
	SIRIndicator *SIRIndicator `json:"sirIndicator,omitempty"`
	// WTORate — текст ставки перечня РК, когда пошлина строки посчитана по ней (смета «с ВТО»).
	WTORate string `json:"wtoRate,omitempty"`

	// Derived working values for the current recalculation. They are never
	// persisted and keep the exact decimal inputs until the customs value is
	// rounded at the two-decimal display boundary.
	costDecimal        *decimal.Decimal `json:"-"`
	costCurrencyValue  string           `json:"-"`
	extraDecimal       *decimal.Decimal `json:"-"`
	deliveryShareExact *decimal.Decimal `json:"-"`
}

type CalculationTotals struct {
	TotalCostUSD          string   `json:"totalCostUsd"`
	TotalDeliveryUSD      string   `json:"totalDeliveryUsd"`
	DeliveryKZT           string   `json:"deliveryKzt"`
	DeliveryInCustomsKZT  string   `json:"deliveryInCustomsKzt"`
	DeliveryInExpensesKZT string   `json:"deliveryInExpensesKzt"`
	CustomsValueKZT       string   `json:"customsValueKzt"`
	DutyKZT               string   `json:"dutyKzt"`
	AntiDumpingKZT        string   `json:"antiDumpingKzt"`
	VATKZT                string   `json:"vatKzt"`
	FeeKZT                string   `json:"feeKzt"`
	CustomsPaymentsKZT    string   `json:"customsPaymentsKzt"`
	ExpensesKZT           string   `json:"expensesKzt"`
	ExpensesUSD           string   `json:"expensesUsd"`
	CashBalanceUSD        string   `json:"cashBalanceUsd"`
	CalculatedCount       int      `json:"calculatedCount"`
	TotalCount            int      `json:"totalCount"`
	NeedsReview           bool     `json:"needsReview"`
	ErrorCount            int      `json:"errorCount"`
	WarningCount          int      `json:"warningCount"`
	BlockingErrors        []string `json:"blockingErrors"`
}
