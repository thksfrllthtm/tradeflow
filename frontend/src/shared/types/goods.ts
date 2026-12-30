// Типы смет товаров: строки, параметры, результат
// расчёта и черновик. Совпадают с JSON-контрактом backend (/api/goods/*).
export type SheetInfo = { name: string; rows: number }

type CalculationItem = {
  directorySnapshot?: Record<string, unknown>; standardName: string; supplierName: string; photoUrl: string; imageAssetIds?: number[]; code: string
  pairs: string; places: string; pairsPerPlace: string; grossKg: string; grossWeightUnit?: string; netKg: string; netWeightUnit?: string; netSource: string; packageWeightKg: string; coefficient: string
  pricePerPair: string; costInput: string; costCurrency: string; extraExpenses: string; customsValueDirectKzt: string
  deliveryUsd: string; deliveryManual: boolean; deliveryAlreadyInCost: boolean; deliveryIncluded: boolean; excluded: boolean
  costUsd: string; pairPriceUsd: string; goodsCost: string; goodsCostCurrency: string; pairPrice: string; customsValueKzt: string; dutyKzt: string; antiDumpingKzt: string; vatKzt: string; vatBaseKzt: string; feeKzt: string; deliveryKzt: string; status: string; errors: string[]; warnings: string[]
  // ТС по СУР: customsBasis = 'sir' и sir — как посчитано; без них — по инвойсу.
  customsBasis?: 'sir'; sir?: SirResult
  // Индикатор СУР строки, даже если ТС по нему не посчитана (нет веса). Старый сервер поле не возвращает —
  // превью Vercel ходит в прод-backend, поэтому всё должно работать и без поля.
  sirIndicator?: SirIndicator
  // ИТС строки, USD за 1 кг (режим «по ИТС»), как его понял сервер («0.65»); старый сервер поле не возвращает.
  itsUsdPerKg?: string
  // Ставка РК по ВТО, если она применена к строке (смета «С ВТО»); старый сервер поле не возвращает.
  wtoRate?: string
}
// Как посчитана ТС строки по стоимостному индикатору риска (СУР).
export type SirIndicator = { profile: string; country: string; priceUsd: string; pricePerKgUsd: string }
export type SirResult = {profile: string; country: string; priceUsd: string; discountPercent: string; pricePerKgUsd: string; weight: SirWeight; weightKg: string; valueUsd: string }
export type CustomsValueMode = 'invoice' | 'itp' | 'its' | 'sir'
export type SirWeight = 'net' | 'gross'
// Параметры СУР сметы: ТС по инвойсу или по СУР, вес, снижение индикатора, страна (по умолчанию CN).
// ИТП (itpUsdPerKg, USD за 1 кг нетто) — для режима «по ИТП», один на смету: касса = Σ нетто × ИТП, стоимость
// строк сервер подбирает по весу нетто так, чтобы растаможка к оплате была меньше или больше кассы (itpGapMode)
// на itpGapMin–itpGapMax USD; не заданы (и в ответе старого сервера) — меньше на 35–45.
// По ИТС у каждой строки свой ИТС (GoodsItemInput.itsUsdPerKg): стоимость строки = ИТС × нетто.
export type ItpGapMode = 'under' | 'over'
// wto — пошлина по ставкам РК по ВТО (по инвойсу: «Пошлина [ЕТТ | ВТО]»), тоже параметр сметы.
export type SirParams = { wto?: boolean; customsValueMode?: CustomsValueMode; sirWeight?: SirWeight; sirDiscountPercent?: string; sirCountry?: string; itpUsdPerKg?: string; itpGapMode?: ItpGapMode; itpGapMin?: string; itpGapMax?: string }
type CalculationTotals = { totalCostUsd: string; totalDeliveryUsd: string; deliveryKzt: string; deliveryInCustomsKzt: string; deliveryInExpensesKzt: string; customsValueKzt: string; dutyKzt: string; antiDumpingKzt: string; vatKzt: string; feeKzt: string; customsPaymentsKzt: string; expensesKzt: string; expensesUsd: string; cashBalanceUsd: string; calculatedCount: number; totalCount: number; needsReview: boolean; errorCount: number; warningCount: number; blockingErrors: string[] }
export type GoodsCalculationResult = { assessmentDate: string; origin: string; usdKzt: string; eurKzt: string; wagons: string; wagonTariffUsd: string; deliveryMode: '' | 'none' | 'wagons' | 'total'; deliveryTotalUsd: string; packageWeightKg: string; customsFeeKzt: string; mrp: string; feeMultiplier: string; feeIncluded: boolean; cashUsd: string; deliveryIncludedDefault?: boolean; items: CalculationItem[]; totals: CalculationTotals; updatedAt: string; formulaVersion: string; roundingPolicy: string; calculatedAt?: string
  // При wto — тот же расчёт без ВТО (строки в том же порядке); старый сервер поле не возвращает.
  withoutWto?: GoodsCalculationResult } & SirParams

// merged — колонки, где ячейка строки входит в объединённую ячейку Excel, начатую в строке N (заголовок → N).
export type GoodsParseRow = { sourceRow: number; values: Record<string, string>; included: boolean; warnings?: string[]; merged?: Record<string, number> }
export type GoodsParseResult = { sheets: SheetInfo[]; headers: string[]; rows: GoodsParseRow[]; images: { sourceRow: number; mimeType: string; data: string }[]; warnings?: string[] }
export type GoodsSourceSnapshot = { filename: string; signature: string; sheet: string; headerRow: number; dataStartRow: number; headers: string[]; rows: GoodsParseRow[]; mapping: Record<string, string> }
export type GoodsItemInput = {
  id?: string; sourceRow?: number; productDirectoryId?: number; directorySnapshot?: Record<string, unknown>
  name: string; supplierName: string; standardName: string; photoUrl: string; photoUrls?: string[]; code: string
  // Другие колонки наименования из файла — у старых смет (раньше «Наименование 2/3»).
  otherNames?: string[]
  // «Данные» из файла: свойства товара с подписью колонки («Материал: сталь») — для подбора кода ИИ.
  details?: string[]
  // Марка и модель из файла: строки одного кода с разной маркой или моделью — разные товары с разной ценой.
  brand?: string; model?: string
  // Вариант антидемпинга, выбранный сотрудником на этапе результата ('none' — не начислять).
  antiDumpingChoice?: string
  // ИТС строки, USD за 1 кг, для режима «по ИТС» (пусто — не задан); вводится в таблице результата вместо цены.
  itsUsdPerKg?: string
  pairs: string; places: string; pairsPerPlace: string; grossKg: string; grossWeightUnit?: string; netKg: string; netWeightUnit?: string; netSource: string; packageWeightKg: string; coefficient: string
  pricePerPair: string; sourcePricePerPair?: string; costInput: string; costCurrency: string; extraExpenses: string; customsValueDirectKzt: string
  deliveryUsd: string; deliveryManual: boolean; deliveryAlreadyInCost: boolean; deliveryIncluded: boolean; excluded: boolean
}
export type GoodsCalculationInput = { assessmentDate: string; origin: string; usdKzt: string; eurKzt: string; deliveryMode: '' | 'none' | 'wagons' | 'total'; wagons: string; wagonTariffUsd: string; deliveryTotalUsd: string; packageWeightKg: string; customsFeeKzt: string; mrp: string; feeMultiplier: string; cashUsd: string; items: GoodsItemInput[]; source?: GoodsSourceSnapshot; directoryCoefficientOnly?: boolean; genericItems?: boolean; resultTools?: GoodsResultTools; gloves?: GlovesBatch } & SirParams
// Партия перчаток (раздел «Перчатки»): реквизиты документов — номер и дата инвойса (ГГГГ-ММ-ДД), номер вагона (пусто — ещё
// нет) — и марки по id строки. models — модель поставщика по id строки, wagonTotals — разобранный файл вагона (для сверки); у
// старых партий их нет. Расчёт этого не читает.
export type GlovesBatch = { number: string; invoiceDate: string; wagon: string; brands?: Record<string, string>; models?: Record<string, string>; wagonTotals?: GloveWagon }
type GloveWagonLine = { group: string; name: string; places: string; pairs: string; grossKg: string }
export type GloveWagon = { lines: GloveWagonLine[]; total: GloveWagonLine | null }
// Инструменты этапа «Результат», сохраняемые со сметой: подбор цен под бюджет (бюджет, разница,
// итог, сообщения, пояснения к ценам «По товарам» по номеру строки). Расчёт их не читает.
export type BudgetSummary = { status: 'ok' | 'closest'; budget: number; total: number; gap: number; fixedRows: number; evaluations: number }
export type BudgetExplanation = { code: string; names: string; price: string; reason: string; rows: number[] }
export type BudgetSaved = { amount: string; gapMin: string; gapMax: string; gapMode: 'under' | 'over'; priceDecimals?: 2 | 3 | 4; summary?: BudgetSummary; warning?: string; notice?: string; notes?: Record<string, string>; explanations?: BudgetExplanation[]; check?: BudgetPriceCheck }
// Ответ проверки цен ИИ для состава товаров (signature — подпись запроса): принятые правки по ключу
// товара, цена ИИ строкой без округления и подобранная цена на момент проверки (base): при другой кассе
// правка применяется в той же пропорции к новой подобранной цене. Пустой список — правок нет, повторно не спрашивать.
// rejected — ключи товаров, где человек вернул прежнюю цену: проверка их больше не исправляет.
export type BudgetPriceCheck = { signature: string; prices: { key: string; price: string; base: string; reason: string }[]; rejected?: string[] }
// Цены по инвойсу, запомненные на время «По ИТП» и «По ИТС» (там цена в результате очищается), по id строки:
// цена и цена строки сметы (base) в момент перехода.
export type InvoicePrices = Record<string, { price: string; base: string }>
export type GoodsResultTools = { budget?: BudgetSaved; invoicePrices?: InvoicePrices }
// Параметры расчёта без строк — то, что редактируется в панели «Параметры расчёта».
export type GoodsParams = Omit<GoodsCalculationInput, 'items'>

export type GoodsEstimateInput = { name: string; client: string; assessmentDate: string }
export type GoodsEstimateSummary = { id: number; name: string; client: string; assessmentDate: string; status: string; createdAt: string; updatedAt: string; ownerId?: number; ownerName?: string }
export type GoodsEstimate = GoodsEstimateSummary & { input: GoodsCalculationInput; result?: GoodsCalculationResult }
