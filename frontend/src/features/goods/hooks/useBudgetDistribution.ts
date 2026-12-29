import { useRef, useState } from 'react'
import { errorMessage } from '@/shared/lib/errorMessage'
import { decimalText, roundHalfUp } from '@/shared/lib/rounding'
import { BudgetExplanation, BudgetPriceCheck, BudgetSaved, BudgetSummary, GoodsCalculationResult, GoodsItemInput } from '@/shared/types/goods'
import { pricingApi, PriceGroupInput, SuggestedPrice } from '../pricingApi'
import { BUDGET_MAX_GAP, BUDGET_MIN_GAP, BudgetGroup, budgetGroups, BudgetRowAccess, distributeBudget } from '../lib/distributeBudget'
import { GroupFacts, limitProductSpread, resolveWeights } from '../lib/budgetWeights'
import { CheckedPrice, checkNote, checkSignature, checkSummary, lockedAccess, pickPriceCorrections, PRICE_CHECK_MIN_PRODUCTS } from '../lib/priceCheck'
import { useSavedSnapshot } from './useSavedSnapshot'

type BudgetMode = 'math' | 'ai'
// Пояснение подбора «По товарам» по одному товару: код, название, итоговая цена единицы и причина.
type AiExplanation = BudgetExplanation

type ResultItem = GoodsCalculationResult['items'][number]

// Разница с бюджетом «от … до …» USD и её направление: недостача (итог меньше бюджета, по умолчанию)
// или перерасход (итог больше). По умолчанию недостача 35–45; браузер запоминает выбор.
type GapMode = 'under' | 'over'
// v2: умолчание сменилось на 35–45 — старые сохранённые 20–30 сбрасываются.
const gapStorageKey = 'tradeflow.budgetGap.v2'
function storedGap(): { min: string; max: string; mode: GapMode } {
  try {
    const saved = JSON.parse(localStorage.getItem(gapStorageKey) ?? 'null') as { min?: unknown; max?: unknown; mode?: unknown } | null
    if (saved && typeof saved.min === 'string' && typeof saved.max === 'string') return { min: saved.min, max: saved.max, mode: saved.mode === 'over' ? 'over' : 'under' }
  } catch { /* нет хранилища — значения по умолчанию */ }
  return { min: String(BUDGET_MIN_GAP), max: String(BUDGET_MAX_GAP), mode: 'under' }
}

// Знаков после запятой в подобранных ценах: 2 (по умолчанию) или 4. Выбор хранится в своей смете,
// на другие сметы не переходит.
type PriceDecimals = 2 | 3 | 4
const savedDecimals = (value?: number): PriceDecimals => value === 3 || value === 4 ? value : 2

// Проверка недостачи: числа не меньше нуля, «от» не больше «до». null — ввод неверный.
export function parseGap(min: string, max: string): { min: number; max: number } | null {
  const valid = (value: string) => /^\d+([.,]\d+)?$/.test(value.trim())
  if (!valid(min) || !valid(max)) return null
  const low = Number(min.replace(',', '.'))
  const high = Number(max.replace(',', '.'))
  return low <= high ? { min: low, max: high } : null
}
// lock — ключ товара, цену которого исправила проверка ИИ (строка зафиксирована отдельно от кода).
type Row = { result: ResultItem; item: GoodsItemInput; lock?: string }

const numberOf = (value: unknown) => {
  const text = String(value ?? '').replace(/\s/g, '').replace(',', '.')
  const parsed = Number(text)
  return text !== '' && Number.isFinite(parsed) ? parsed : null
}

// Строки результата. Цена строки — цена единицы в текущем результате: из Excel, введённая вручную
// или посчитанная по ИТП карточки товара. Такие строки распределение не меняет. Количество и вес
// берутся из результата (там они уже досчитаны сервером).
const access: BudgetRowAccess<Row> = {
  getCode: (row) => String(row.result.code || row.item.code || ''),
  getQuantity: (row) => numberOf(row.result.pairs),
  getPrice: (row) => numberOf(row.result.pricePerPair) || numberOf(row.result.pairPriceUsd) || numberOf(row.result.pairPrice),
  isIncluded: (row) => !row.result.excluded && !row.item.excluded,
  setPrice: (row, price) => ({ ...row, item: { ...row.item, pricePerPair: price } }),
}

// «Растаможка к оплате» в USD. null — итог неполный: часть строк не рассчитана.
function customsPaymentUsd(calculated: GoodsCalculationResult) {
  const { totals } = calculated
  const kzt = numberOf(totals.customsPaymentsKzt)
  const rate = numberOf(calculated.usdKzt)
  if (kzt === null || rate === null || !(rate > 0) || totals.calculatedCount < totals.totalCount) return null
  return kzt / rate
}

// Почему пробный расчёт не дал итог: какие строки не посчитаны и с какой ошибкой (первые три).
function calculationProblem(calculated: GoodsCalculationResult) {
  const rate = numberOf(calculated.usdKzt)
  if (rate === null || !(rate > 0)) return 'не указан курс USD → KZT'
  const rows = calculated.items
    .map((item, index) => ({ item, row: index + 1 }))
    .filter(({ item }) => !item.excluded && item.status !== 'calculated')
  const shown = rows.slice(0, 3).map(({ item, row }) => `№ ${row} — ${[...(item.errors ?? []), ...(item.warnings ?? [])][0] ?? 'не рассчитана'}`)
  if (rows.length > shown.length) shown.push(`и ещё ${rows.length - shown.length}`)
  return shown.join('; ') || calculated.totals.blockingErrors?.[0] || ''
}

// Проверка до запроса к ИИ (он платный): пробный расчёт, где у строк без цены временная цена 1 USD.
// Итог всё равно не считается — мешают ошибки строк (антидемпинг, код, курс): вернуть, что исправить.
// Пусто — ошибок нет, можно спрашивать ИИ.
export async function precheckProblem(rows: Row[], preview: (nextItems: GoodsItemInput[]) => Promise<GoodsCalculationResult>) {
  const calculated = await preview(rows.map((row) => access.getPrice(row) ? row.item : { ...row.item, pricePerPair: '1' }))
  return customsPaymentUsd(calculated) === null ? calculationProblem(calculated) || 'итог не посчитан' : ''
}

function sumOver(rows: Row[], indexes: number[], value: (row: Row) => number | null) {
  return indexes.reduce((sum, index) => sum + (value(rows[index]) ?? 0), 0)
}

const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim()

// Название товара строки: выбранная карточка справочника товаров («русское / китайское»),
// иначе название строки.
function productName(row: Row) {
  const snapshot = row.item.directorySnapshot
  if (row.item.productDirectoryId && snapshot) {
    const both = [clean(snapshot.name), clean(snapshot.nameZh)].filter(Boolean).join(' / ')
    if (both) return both
  }
  return [row.item.name, row.item.supplierName, row.result.standardName].map(clean).find(Boolean) ?? ''
}

// Марка и модель строки («марка CNP, модель CDL4»); пусто — их нет.
function brandModel(row: Row) {
  const brand = clean(row.item.brand)
  const model = clean(row.item.model)
  return [brand && `марка ${brand}`, model && `модель (артикул) ${model}`].filter(Boolean).join(', ')
}

// Название для ИИ: с маркой и моделью — чтобы он видел, чем различаются товары одного названия.
function aiProductName(row: Row) {
  const extra = brandModel(row)
  return extra ? `${productName(row)} (${extra})` : productName(row)
}

// Один и тот же товар — тот же код, та же карточка справочника товаров (без карточки — то же название,
// без учёта регистра и пробелов) и те же марка и модель, если они указаны: другая марка или модель —
// другой товар. У одного товара одна цена, где бы ни стояли его строки.
function productKey(row: Row, index: number) {
  const code = access.getCode(row).trim()
  if (!code) return `row:${index}`
  const extra = brandModel(row).toLowerCase().replace(/ё/g, 'е')
  const name = productName(row).toLowerCase().replace(/ё/g, 'е')
  const base = row.item.productDirectoryId ? `product:${row.item.productDirectoryId}` : name
  if (!base && !extra) return `row:${index}`
  return `${code}|${base}${extra ? `|bm:${extra}` : ''}`
}

// Ключ товара каждой строки. Вес единицы товары не делит: вес в Excel поставщика неточный, и один
// товар с разным весом в строках получал бы разные цены. Разные товары различаются карточкой,
// названием, маркой или моделью.
export function productKeys(rows: Row[]) {
  return rows.map((row, index) => productKey(row, index))
}

// Пропорция цен товаров без ИИ: в коде, где у строк есть марка или модель, цена товара — вес нетто
// единицы (тяжелее — дороже). Коды без марок и моделей не попадают: у всех их строк одна цена.
export function weightPrices(rows: Row[], keys: string[]) {
  const totals = new Map<string, { quantity: number; net: number }>()
  const branded = new Set<string>()
  rows.forEach((row, index) => {
    const code = access.getCode(row).trim()
    if (!code || !access.isIncluded?.(row)) return
    if (brandModel(row)) branded.add(code)
    const total = totals.get(keys[index]) ?? { quantity: 0, net: 0 }
    total.quantity += access.getQuantity(row) ?? 0
    total.net += numberOf(row.result.netKg) ?? 0
    totals.set(keys[index], total)
  })
  const prices: Record<string, number> = {}
  totals.forEach(({ quantity, net }, key) => {
    if (branded.has(key.slice(0, key.indexOf('|'))) && quantity > 0 && net > 0) prices[key] = net / quantity
  })
  return prices
}

type AiProduct = { id: string; key: string; code: string; name: string; indexes: number[] }

// Товары для ИИ: коды без цены и коды с ценой, где у другого товара цены нет (ему нужна
// пропорция к товару с ценой). Строки одного товара склеиваются.
function aiProducts(rows: Row[], keys: string[], groups: BudgetGroup[], unit: string) {
  const products: AiProduct[] = []
  const request: PriceGroupInput[] = []
  groups.forEach((group) => {
    const pricedKeys = new Set(group.pricedIndexes.map((index) => keys[index]))
    const needsAi = group.fixedPrice === null || group.indexes.some((index) => !pricedKeys.has(keys[index]))
    if (!needsAi) return
    const byKey = new Map<string, AiProduct>()
    group.indexes.forEach((index) => {
      const key = keys[index]
      const product = byKey.get(key) ?? { id: `p${products.length + byKey.size + 1}`, key, code: group.code || group.key, name: aiProductName(rows[index]), indexes: [] }
      product.indexes.push(index)
      byKey.set(key, product)
    })
    const groupProducts = [...byKey.values()]
    products.push(...groupProducts)
    request.push({
      code: group.code || group.key,
      unit,
      products: groupProducts.map((product) => ({
        id: product.id,
        name: product.name,
        quantity: sumOver(rows, product.indexes, (row) => access.getQuantity(row)),
        places: sumOver(rows, product.indexes, (row) => numberOf(row.result.places)) || undefined,
        grossKg: sumOver(rows, product.indexes, (row) => numberOf(row.result.grossKg)) || undefined,
        netKg: sumOver(rows, product.indexes, (row) => numberOf(row.result.netKg)) || undefined,
      })),
    })
  })
  return { products, request }
}

// Распределение бюджета на этапе результата. apply получает строки с новыми ценами:
// калькулятор запоминает прежний результат для отката и пересчитывает без сохранения черновика.
// Бюджет, разница и итог последнего подбора с пояснениями хранятся в смете (saved / onSave):
// после выхода и входа видно то же, что было.
export function useBudgetDistribution({ estimateId, unit, result, items, preview, apply, saved, onSave }: {
  estimateId: number
  unit: string
  result: GoodsCalculationResult | null
  items: GoodsItemInput[]
  // Пробный расчёт строк без показа и сохранения — по нему подбираются цены.
  preview: (nextItems: GoodsItemInput[]) => Promise<GoodsCalculationResult>
  apply: (nextItems: GoodsItemInput[]) => void
  saved?: BudgetSaved
  onSave: (value: BudgetSaved | undefined) => void
}) {
  const [budget, setBudget] = useState(() => saved?.amount ?? '')
  const [gapMin, setGapMinState] = useState(() => saved?.gapMin ?? storedGap().min)
  const [gapMax, setGapMaxState] = useState(() => saved?.gapMax ?? storedGap().max)
  const [gapMode, setGapModeState] = useState<GapMode>(() => saved?.gapMode ?? storedGap().mode)
  const saveGap = (min: string, max: string, mode: GapMode) => {
    try { localStorage.setItem(gapStorageKey, JSON.stringify({ min, max, mode })) } catch { /* не запомнится — не страшно */ }
  }
  const setGapMin = (value: string) => { setGapMinState(value); saveGap(value, gapMax, gapMode) }
  const setGapMax = (value: string) => { setGapMaxState(value); saveGap(gapMin, value, gapMode) }
  const setGapMode = (value: GapMode) => { setGapModeState(value); saveGap(gapMin, gapMax, value) }
  const [priceDecimals, setPriceDecimals] = useState<PriceDecimals>(() => savedDecimals(saved?.priceDecimals))
  const resetGap = () => { setGapMinState(String(BUDGET_MIN_GAP)); setGapMaxState(String(BUDGET_MAX_GAP)); setGapModeState('under'); saveGap(String(BUDGET_MIN_GAP), String(BUDGET_MAX_GAP), 'under'); setPriceDecimals(2) }
  const gap = parseGap(gapMin, gapMax)
  const [running, setRunning] = useState<BudgetMode | null>(null)
  const [summary, setSummary] = useState<BudgetSummary | null>(() => saved?.summary ?? null)
  const [warning, setWarning] = useState(() => saved?.warning ?? '')
  const [notice, setNotice] = useState(() => saved?.notice ?? '')
  const [notes, setNotes] = useState<Record<number, string>>(() => saved?.notes ?? {})
  const [explanations, setExplanations] = useState<AiExplanation[]>(() => saved?.explanations ?? [])
  const [evaluations, setEvaluations] = useState(0)
  // Ответ проверки цен ИИ для состава товаров: reset не очищает, при том же составе запроса нет.
  const [check, setCheck] = useState<BudgetPriceCheck | undefined>(() => saved?.check)
  // Ответы ИИ по набору товаров: бюджет в ИИ не отправляется, поэтому при другом бюджете
  // и тех же товарах ответ берётся из памяти мгновенно.
  const aiAnswers = useRef(new Map<string, SuggestedPrice[]>())

  function reset() {
    setSummary(null); setWarning(''); setNotice(''); setNotes({}); setExplanations([])
  }

  // В смете — только когда есть что показать: пустой бюджет без подбора не сохраняется.
  const hasNotes = Object.keys(notes).length > 0
  const current: BudgetSaved | undefined = budget.trim() || summary || warning || notice || hasNotes || explanations.length > 0 || priceDecimals !== 2 || check
    ? { amount: budget, gapMin, gapMax, gapMode, priceDecimals: priceDecimals !== 2 ? priceDecimals : undefined, summary: summary ?? undefined, warning: warning || undefined, notice: notice || undefined, notes: hasNotes ? notes : undefined, explanations: explanations.length > 0 ? explanations : undefined, check }
    : undefined
  useSavedSnapshot(saved, current, onSave, (value) => {
    const gapDefaults = storedGap()
    setBudget(value?.amount ?? '')
    setGapMinState(value?.gapMin ?? gapDefaults.min); setGapMaxState(value?.gapMax ?? gapDefaults.max); setGapModeState(value?.gapMode ?? gapDefaults.mode)
    setPriceDecimals(savedDecimals(value?.priceDecimals))
    setSummary(value?.summary ?? null); setWarning(value?.warning ?? ''); setNotice(value?.notice ?? '')
    setNotes(value?.notes ?? {}); setExplanations(value?.explanations ?? []); setCheck(value?.check)
  })

  // Строки, которых не коснётся распределение, сохраняют цену из текущего результата.
  const rowsOf = (calculated: GoodsCalculationResult): Row[] => calculated.items.map((resultItem, index) => {
    const item = items[index] ?? ({} as GoodsItemInput)
    return { result: resultItem, item: { ...item, pricePerPair: resultItem.pricePerPair || item.pricePerPair || '' } }
  })

  // «Вернуть прежнюю цену»: товар строки больше не исправляется проверкой ИИ. Подбор заново запускает вызывающий.
  function rejectCheck(index: number) {
    if (!result || !check) return
    // ponytail: у строки без названия ключ — номер строки (row:N); после вставки или удаления строк выше отмена
    // съедет на соседнюю строку. Нужен устойчивый ключ — если такие строки начнут исправляться проверкой.
    const key = productKeys(rowsOf(result))[index]
    if (!key || check.rejected?.includes(key)) return
    setCheck({ ...check, rejected: [...(check.rejected ?? []), key] })
  }

  // Режим последнего подбора: для повтора с 4 знаками из предупреждения (после входа — ИИ).
  const lastMode = useRef<BudgetMode>('ai')
  // Результат сметы на последнем рендере: по нему видно, что смету изменили, пока шёл подбор.
  const latestResult = useRef(result)
  latestResult.current = result
  async function run(mode: BudgetMode, decimals: PriceDecimals = priceDecimals) {
    if (!result || running || !gap) return
    const amount = Number(budget.replace(',', '.'))
    reset()
    setEvaluations(0)
    setRunning(mode)
    lastMode.current = mode
    try {
      const rows = rowsOf(result)
      const groups = budgetGroups(rows, access)
      const free = groups.filter((group) => group.fixedPrice === null)

      const keys = productKeys(rows)
      // История цен из прошлых смет (для групп с кодом) и ответ ИИ запрашиваются одновременно.
      const historyCodes = free.filter((group) => group.code).map((group) => group.code)
      const { products, request } = mode === 'ai' ? aiProducts(rows, keys, groups, unit) : { products: [], request: [] }
      const signature = JSON.stringify(request)
      const cached = aiAnswers.current.get(signature)
      // Сначала полная проверка сметы, потом ИИ: с ошибками в строках ответ ИИ не пригодится.
      if (request.length > 0 && !cached) {
        const problem = await precheckProblem(rows, preview)
        if (problem) {
          setWarning(`Итог «Растаможка к оплате» не посчитан — исправьте строки и повторите: ${problem}`)
          return
        }
      }
      const aiAnswer = request.length === 0 ? null
        : (cached ? Promise.resolve(cached) : pricingApi.suggestPrices(request)).then((prices) => ({ prices }), (error: unknown) => ({ error }))
      let history = new Map<string, number>()
      if (historyCodes.length > 0) {
        try {
          history = new Map((await pricingApi.priceHistory(estimateId, historyCodes)).map((price) => [price.code, price.unitPrice]))
        } catch { /* без истории — вес нетто или поровну */ }
      }

      // Режим ИИ: цена каждого товара. Цена кода для подбора — средняя цена его товаров
      // (по количеству), внутри кода цена делится между товарами в пропорции ИИ.
      const productPrices: Record<string, number> = {}
      const answered: { product: AiProduct; reason: string }[] = []
      let noticeText = ''
      if (aiAnswer) {
        try {
          const answer = await aiAnswer
          if ('error' in answer) throw answer.error
          const prices = answer.prices
          aiAnswers.current.set(signature, prices)
          const suggested = new Map(prices.map((price) => [price.id, price]))
          products.forEach((product) => {
            const price = suggested.get(product.id)
            if (!price) return
            productPrices[product.key] = price.unitPrice
            answered.push({ product, reason: price.reason })
          })
          // Выбросы внутри кода: цены товаров зажимаются вокруг медианы (за кг, если вес есть у всех).
          free.forEach((group) => {
            const productKeysOfGroup = [...new Set(group.indexes.map((index) => keys[index]))].filter((key) => productPrices[key])
            const netPerUnit = (key: string) => {
              const indexes = group.indexes.filter((index) => keys[index] === key)
              const net = sumOver(rows, indexes, (row) => numberOf(row.result.netKg))
              const quantity = sumOver(rows, indexes, (row) => access.getQuantity(row))
              return net > 0 && quantity > 0 ? net / quantity : null
            }
            const limited = limitProductSpread(productKeysOfGroup.map((key) => ({ price: productPrices[key], netPerUnit: netPerUnit(key) })))
            productKeysOfGroup.forEach((key, index) => { productPrices[key] = limited[index] })
          })
        } catch (reason) {
          setNotice(noticeText = `Подбор по товарам недоступен (${errorMessage(reason)}), цены подобраны обычным способом`)
        }
      }
      // Без ответа ИИ товары с разной маркой или моделью делят цену кода по весу единицы.
      const shares = answered.length > 0 ? productPrices : weightPrices(rows, keys)
      const byProduct = Object.keys(shares).length > 0

      // Подбор строк с доступом: веса — по свободным группам этого доступа (цена из истории, затем
      // средняя цена товаров ИИ по количеству). Пробные расчёты обоих подборов считаются вместе.
      let spent = 0
      const pick = async (pickRows: Row[], pickAccess: BudgetRowAccess<Row>) => {
        const facts: GroupFacts[] = budgetGroups(pickRows, pickAccess).filter((group) => group.fixedPrice === null).map((group) => {
          const net = sumOver(pickRows, group.indexes, (row) => numberOf(row.result.netKg))
          const fact: GroupFacts = { key: group.key, netPerUnit: net > 0 && group.quantity > 0 ? net / group.quantity : null }
          const known = history.get(group.code)
          if (known) fact.price = known
          let quantity = 0
          let value = 0
          group.indexes.forEach((index) => {
            const price = productPrices[keys[index]]
            const rowQuantity = pickAccess.getQuantity(pickRows[index]) ?? 0
            if (!price) return
            quantity += rowQuantity
            value += price * rowQuantity
          })
          if (quantity > 0) fact.price = value / quantity
          return fact
        })
        let problem = ''
        const outcome = await distributeBudget(pickRows, amount, pickAccess, {
          weights: resolveWeights(facts),
          productOf: byProduct ? (_row: Row, index: number) => keys[index] : undefined,
          productPrices: byProduct ? shares : undefined,
          evaluate: async (candidate) => {
            const calculated = await preview(candidate.map((row) => row.item))
            const total = customsPaymentUsd(calculated)
            if (total === null) problem = calculationProblem(calculated)
            return total
          },
          minGap: gap.min,
          maxGap: gap.max,
          over: gapMode === 'over',
          decimals,
          onProgress: (count) => setEvaluations(spent + count),
        })
        spent += outcome.evaluations
        return { outcome, problem }
      }

      // Строки, цену которых ставит подбор: товары со своей ценой хоть в одной строке проверка не трогает.
      const priced = new Set(groups.flatMap((group) => group.pricedIndexes))
      const pickedIndexes = (product: AiProduct) => product.indexes.some((index) => priced.has(index)) ? [] : product.indexes
      // Цена с шагом подбора, не меньше одного шага.
      const stepPrice = (price: number) => Math.max(roundHalfUp(price, decimals), 10 ** -decimals)
      // Исправленные товары фиксируются ценой ИИ (с шагом подбора), как введённые вручную,
      // и становятся своей группой: остальные товары их кода подбираются заново.
      const productByKey = new Map(products.map((product) => [product.key, product]))
      const lockedRows = (fixes: { key: string; price: number }[]) => {
        const next = [...rows]
        fixes.forEach(({ key, price }) => {
          const product = productByKey.get(key)
          if (!product || !(price > 0)) return
          const text = decimalText(stepPrice(price), decimals)
          pickedIndexes(product).forEach((index) => {
            next[index] = { result: { ...rows[index].result, pricePerPair: text }, item: { ...rows[index].item, pricePerPair: text }, lock: key }
          })
        })
        return next
      }
      const locked = lockedAccess(access, (row) => row.lock)
      // Ответ проверки хранится в смете по подписи состава товаров (первый запрос ИИ).
      const composition = mode === 'ai' && request.length > 0 ? checkSignature(signature) : ''
      const savedCheck = composition && check?.signature === composition ? check : null
      // Принятые правки проверки по ключу товара: прежняя и зафиксированная цена, причина — для пояснений.
      let corrections = new Map<string, { was: number; now: number; reason: string }>()
      // Проверка выполнена (новый или сохранённый ответ) — после подбора пишется строка итога.
      let checked = false
      // Сколько предложений ИИ отброшено, потому что человек вернул товару прежнюю цену.
      let declined = 0

      let { outcome, problem } = await pick(rows, access)
      // Без ответа ИИ по оценке цен проверки нет: подбор шёл не по ценам ИИ, сохранённая пропорция к нему не относится.
      if (composition && answered.length > 0 && outcome.status !== 'nothing') {
        // Проверка цен: подобранная цена товара по id.
        const current: Record<string, number> = {}
        products.forEach((product) => {
          const indexes = pickedIndexes(product)
          const price = indexes.length > 0 ? numberOf(outcome.items[indexes[0]]?.item.pricePerPair) : null
          if (price !== null && price > 0) current[product.id] = price
        })
        const idOf = new Map(products.map((product) => [product.key, product.id]))
        const keyOf = new Map(products.map((product) => [product.id, product.key]))
        // Цены-кандидаты ИИ. Сохранённый ответ — без запроса: правка относительная (цена ИИ к подобранной
        // на момент проверки) и применяется в той же пропорции к новой подобранной цене.
        // Старые сохранённые подъёмы (price > base) дают кандидата выше новой цены — их отсеивает отбор (только снижение).
        let suggested: CheckedPrice[] | null = null
        if (savedCheck) {
          suggested = savedCheck.prices.flatMap((item) => {
            const id = idOf.get(item.key)
            const base = Number(item.base)
            const price = Number(item.price)
            return id && current[id] && base > 0 && price > 0 ? [{ id, unitPrice: current[id] * price / base, reason: item.reason }] : []
          })
        } else if (Object.keys(current).length >= PRICE_CHECK_MIN_PRODUCTS) {
          const checkRequest = request
            .map((group) => ({ ...group, products: group.products.filter((product) => current[product.id]).map((product) => ({ ...product, unitPrice: current[product.id] })) }))
            .filter((group) => group.products.length > 0)
          try {
            suggested = await pricingApi.checkPrices(checkRequest)
          } catch (reason) {
            setNotice(noticeText = `Проверка цен ИИ не выполнена (${errorMessage(reason)}), цены оставлены как подобраны`)
          }
        }
        if (suggested) {
          checked = true
          // Товары, где человек вернул прежнюю цену, не исправляются и не идут в подсчёт «больше половины».
          const rejected = new Set(check?.rejected)
          const open = suggested.filter((item) => !rejected.has(keyOf.get(item.id) ?? ''))
          declined = suggested.length - open.length
          // Порог ×3, только снижение — по цене, округлённой до знаков подбора: такой она встанет в смету.
          const { accepted, tooMany } = pickPriceCorrections(current, open.map((item) => ({ ...item, unitPrice: item.unitPrice > 0 ? stepPrice(item.unitPrice) : item.unitPrice })))
          if (tooMany) setNotice(noticeText = 'Проверка ИИ: спорных цен больше половины — похоже, дело в размере кассы; цены оставлены как подобраны')
          if (!savedCheck) {
            // Новый ответ сохраняется сразу (и когда с правками в кассу не попасть): цена ИИ без округления
            // и подобранная цена на момент проверки. Повтор id в ответе — первая запись, как в отборе.
            const raw = new Map<string, number>()
            suggested.forEach((item) => { if (!raw.has(item.id)) raw.set(item.id, item.unitPrice) })
            // Список отменённых человеком переживает смену состава товаров.
            setCheck({ signature: composition, prices: accepted.map((item) => ({ key: keyOf.get(item.id) ?? '', price: String(raw.get(item.id)), base: String(current[item.id]), reason: item.reason })), ...(check?.rejected?.length ? { rejected: check.rejected } : {}) })
          }
          const fixes = accepted.map((item) => ({ key: keyOf.get(item.id) ?? '', price: item.unitPrice, reason: item.reason }))
          if (fixes.length > 0) {
            const second = await pick(lockedRows(fixes), locked)
            if (second.outcome.status === 'nothing') setNotice(noticeText = 'Проверка ИИ: правки не применены — с ними в кассу не попасть')
            else {
              ({ outcome, problem } = second)
              corrections = new Map(fixes.map((item) => [item.key, { was: current[idOf.get(item.key) ?? ''] ?? 0, now: stepPrice(item.price), reason: item.reason }]))
            }
          }
        }
      }
      // Смету изменили, пока подбирались цены (строки, цена вручную, режим ТС): они посчитаны под прежнюю — не применяем.
      if (latestResult.current !== result) {
        setNotice('')
        setWarning('Смета изменилась, пока подбирались цены, — они не применены. Подберите цены заново.')
        return
      }
      if (outcome.status === 'nothing') {
        setWarning(outcome.notCalculated && problem
          ? `Итог «Растаможка к оплате» не посчитан — исправьте строки и повторите: ${problem}`
          : outcome.message ?? 'Распределять нечего')
        return
      }
      // Пояснения — только к строкам, цену которых поставил подбор (строки со своей ценой не менялись).
      // У исправленных товаров — причина проверки и зафиксированная цена.
      const reasons = new Map(answered.map(({ product, reason }) => [product.key, reason]))
      corrections.forEach(({ was, now, reason }, key) => reasons.set(key, checkNote(was, now, reason)))
      const nextNotes: Record<number, string> = {}
      const nextExplanations: AiExplanation[] = []
      products.forEach((product) => {
        const reason = reasons.get(product.key)
        const changed = product.indexes.filter((index) => !priced.has(index))
        if (changed.length === 0 || !reason) return
        changed.forEach((index) => { nextNotes[index] = reason })
        nextExplanations.push({
          code: product.code.startsWith('row:') ? '—' : product.code,
          names: product.name,
          price: outcome.items[changed[0]]?.item.pricePerPair ?? '',
          reason,
          rows: changed.map((index) => index + 1),
        })
      })
      if (checked && !noticeText) setNotice(checkSummary([...corrections].map(([key, { was, now }]) => {
        // Товар без названия — по коду, как в пояснениях.
        const product = productByKey.get(key)
        return { name: product?.name || (product && !product.code.startsWith('row:') ? product.code : '—'), was, now }
      }), declined))
      setNotes(nextNotes)
      setExplanations(nextExplanations)
      setSummary({ status: outcome.status, budget: amount, total: outcome.total, gap: outcome.gap, fixedRows: outcome.fixedRows, evaluations: spent })
      if (outcome.status === 'closest') setWarning(outcome.message ?? '')
      apply(outcome.items.map((row) => row.item))
    } catch (reason) {
      setWarning(`Не удалось подобрать цены: ${errorMessage(reason)}`)
    } finally {
      setRunning(null)
    }
  }

  return { budget, setBudget, gapMin, gapMax, gapMode, setGapMin, setGapMax, setGapMode, priceDecimals, setPriceDecimals, resetGap, gap, running, evaluations, summary, warning, notice, notes, explanations, run, reset, rejectCheck, lastMode: lastMode.current }
}

export type BudgetDistributionState = ReturnType<typeof useBudgetDistribution>
