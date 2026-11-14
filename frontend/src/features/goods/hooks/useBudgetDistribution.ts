import { useRef, useState } from 'react'
import { errorMessage } from '@/shared/lib/errorMessage'
import { BudgetExplanation, BudgetSaved, BudgetSummary, GoodsCalculationResult, GoodsItemInput } from '@/shared/types/goods'
import { pricingApi, PriceGroupInput, SuggestedPrice } from '../pricingApi'
import { BUDGET_MAX_GAP, BUDGET_MIN_GAP, BudgetGroup, budgetGroups, BudgetRowAccess, distributeBudget } from '../lib/distributeBudget'
import { GroupFacts, resolveWeights } from '../lib/budgetWeights'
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
type PriceDecimals = 2 | 4

// Проверка недостачи: числа не меньше нуля, «от» не больше «до». null — ввод неверный.
export function parseGap(min: string, max: string): { min: number; max: number } | null {
  const valid = (value: string) => /^\d+([.,]\d+)?$/.test(value.trim())
  if (!valid(min) || !valid(max)) return null
  const low = Number(min.replace(',', '.'))
  const high = Number(max.replace(',', '.'))
  return low <= high ? { min: low, max: high } : null
}
type Row = { result: ResultItem; item: GoodsItemInput }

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

// Вес нетто единицы больше, чем на столько, — другой товар (небольшие расхождения веса в Excel не в счёт).
const SAME_PRODUCT_WEIGHT_RATIO = 1.04

// Ключ товара каждой строки. Строки с одинаковыми кодом и названием (без карточки справочника)
// делятся по весу нетто единицы: вес отличается больше чем на 4 % от самого лёгкого в подгруппе —
// другой товар. Строки без веса относятся к первой (самой лёгкой) подгруппе. Строки с маркой или
// моделью по весу не делятся.
export function productKeys(rows: Row[]) {
  const keys = rows.map((row, index) => productKey(row, index))
  const byKey = new Map<string, { index: number; weight: number }[]>()
  rows.forEach((row, index) => {
    if (keys[index].startsWith('row:') || row.item.productDirectoryId || brandModel(row)) return
    const quantity = numberOf(row.result.pairs)
    const net = numberOf(row.result.netKg)
    if (!(quantity && quantity > 0 && net && net > 0)) return
    byKey.set(keys[index], [...(byKey.get(keys[index]) ?? []), { index, weight: net / quantity }])
  })
  byKey.forEach((weighed, key) => {
    let start = 0
    let part = 0
    weighed.sort((a, b) => a.weight - b.weight).forEach(({ index, weight }) => {
      if (start === 0) start = weight
      else if (weight > start * SAME_PRODUCT_WEIGHT_RATIO) { start = weight; part += 1 }
      if (part > 0) keys[index] = `${key}|weight:${part}`
    })
  })
  return keys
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
  const [priceDecimals, setPriceDecimals] = useState<PriceDecimals>(() => saved?.priceDecimals === 4 ? 4 : 2)
  const resetGap = () => { setGapMinState(String(BUDGET_MIN_GAP)); setGapMaxState(String(BUDGET_MAX_GAP)); setGapModeState('under'); saveGap(String(BUDGET_MIN_GAP), String(BUDGET_MAX_GAP), 'under'); setPriceDecimals(2) }
  const gap = parseGap(gapMin, gapMax)
  const [running, setRunning] = useState<BudgetMode | null>(null)
  const [summary, setSummary] = useState<BudgetSummary | null>(() => saved?.summary ?? null)
  const [warning, setWarning] = useState(() => saved?.warning ?? '')
  const [notice, setNotice] = useState(() => saved?.notice ?? '')
  const [notes, setNotes] = useState<Record<number, string>>(() => saved?.notes ?? {})
  const [explanations, setExplanations] = useState<AiExplanation[]>(() => saved?.explanations ?? [])
  const [evaluations, setEvaluations] = useState(0)
  // Ответы ИИ по набору товаров: бюджет в ИИ не отправляется, поэтому при другом бюджете
  // и тех же товарах ответ берётся из памяти мгновенно.
  const aiAnswers = useRef(new Map<string, SuggestedPrice[]>())

  function reset() {
    setSummary(null); setWarning(''); setNotice(''); setNotes({}); setExplanations([])
  }

  // В смете — только когда есть что показать: пустой бюджет без подбора не сохраняется.
  const hasNotes = Object.keys(notes).length > 0
  const current: BudgetSaved | undefined = budget.trim() || summary || warning || notice || hasNotes || explanations.length > 0 || priceDecimals === 4
    ? { amount: budget, gapMin, gapMax, gapMode, priceDecimals: priceDecimals === 4 ? 4 : undefined, summary: summary ?? undefined, warning: warning || undefined, notice: notice || undefined, notes: hasNotes ? notes : undefined, explanations: explanations.length > 0 ? explanations : undefined }
    : undefined
  useSavedSnapshot(saved, current, onSave, (value) => {
    const gapDefaults = storedGap()
    setBudget(value?.amount ?? '')
    setGapMinState(value?.gapMin ?? gapDefaults.min); setGapMaxState(value?.gapMax ?? gapDefaults.max); setGapModeState(value?.gapMode ?? gapDefaults.mode)
    setPriceDecimals(value?.priceDecimals === 4 ? 4 : 2)
    setSummary(value?.summary ?? null); setWarning(value?.warning ?? ''); setNotice(value?.notice ?? '')
    setNotes(value?.notes ?? {}); setExplanations(value?.explanations ?? [])
  })

  // Режим последнего подбора: для повтора с 4 знаками из предупреждения (после входа — ИИ).
  const lastMode = useRef<BudgetMode>('ai')
  async function run(mode: BudgetMode, decimals: PriceDecimals = priceDecimals) {
    if (!result || running || !gap) return
    const amount = Number(budget.replace(',', '.'))
    reset()
    setEvaluations(0)
    setRunning(mode)
    lastMode.current = mode
    try {
      // Строки, которых не коснётся распределение, сохраняют цену из текущего результата.
      const rows: Row[] = result.items.map((resultItem, index) => {
        const item = items[index] ?? ({} as GoodsItemInput)
        return { result: resultItem, item: { ...item, pricePerPair: resultItem.pricePerPair || item.pricePerPair || '' } }
      })
      const groups = budgetGroups(rows, access)
      const free = groups.filter((group) => group.fixedPrice === null)
      const facts = new Map<string, GroupFacts>(free.map((group) => {
        const quantity = group.quantity
        const net = sumOver(rows, group.indexes, (row) => numberOf(row.result.netKg))
        return [group.key, { key: group.key, netPerUnit: net > 0 && quantity > 0 ? net / quantity : null }]
      }))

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
      if (historyCodes.length > 0) {
        try {
          const history = new Map((await pricingApi.priceHistory(estimateId, historyCodes)).map((price) => [price.code, price.unitPrice]))
          free.forEach((group) => {
            const known = history.get(group.code)
            const fact = facts.get(group.key)
            if (fact && !fact.price && known) fact.price = known
          })
        } catch { /* без истории — вес нетто или поровну */ }
      }

      // Режим ИИ: цена каждого товара. Цена кода для подбора — средняя цена его товаров
      // (по количеству), внутри кода цена делится между товарами в пропорции ИИ.
      const productPrices: Record<string, number> = {}
      const answered: { product: AiProduct; reason: string }[] = []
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
          free.forEach((group) => {
            const fact = facts.get(group.key)
            let quantity = 0
            let value = 0
            group.indexes.forEach((index) => {
              const price = productPrices[keys[index]]
              const rowQuantity = access.getQuantity(rows[index]) ?? 0
              if (!price) return
              quantity += rowQuantity
              value += price * rowQuantity
            })
            if (fact && quantity > 0) fact.price = value / quantity
          })
        } catch (reason) {
          setNotice(`Подбор по товарам недоступен (${errorMessage(reason)}), цены подобраны обычным способом`)
        }
      }
      // Без ответа ИИ товары с разной маркой или моделью делят цену кода по весу единицы.
      const shares = answered.length > 0 ? productPrices : weightPrices(rows, keys)
      const byProduct = Object.keys(shares).length > 0

      let problem = ''
      const outcome = await distributeBudget(rows, amount, access, {
        weights: resolveWeights([...facts.values()]),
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
        onProgress: setEvaluations,
      })
      if (outcome.status === 'nothing') {
        setWarning(outcome.notCalculated && problem
          ? `Итог «Растаможка к оплате» не посчитан — исправьте строки и повторите: ${problem}`
          : outcome.message ?? 'Распределять нечего')
        return
      }
      // Пояснения — только к строкам, цену которых поставил подбор (строки со своей ценой не менялись).
      const priced = new Set(groups.flatMap((group) => group.pricedIndexes))
      const nextNotes: Record<number, string> = {}
      const nextExplanations: AiExplanation[] = []
      answered.forEach(({ product, reason }) => {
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
      setNotes(nextNotes)
      setExplanations(nextExplanations)
      setSummary({ status: outcome.status, budget: amount, total: outcome.total, gap: outcome.gap, fixedRows: outcome.fixedRows, evaluations: outcome.evaluations })
      if (outcome.status === 'closest') setWarning(outcome.message ?? '')
      apply(outcome.items.map((row) => row.item))
    } catch (reason) {
      setWarning(`Не удалось подобрать цены: ${errorMessage(reason)}`)
    } finally {
      setRunning(null)
    }
  }

  return { budget, setBudget, gapMin, gapMax, gapMode, setGapMin, setGapMax, setGapMode, priceDecimals, setPriceDecimals, resetGap, gap, running, evaluations, summary, warning, notice, notes, explanations, run, reset, lastMode: lastMode.current }
}

export type BudgetDistributionState = ReturnType<typeof useBudgetDistribution>
