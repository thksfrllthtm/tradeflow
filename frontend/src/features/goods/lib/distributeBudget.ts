import { decimalText, moneyText, roundHalfUp } from '@/shared/lib/rounding'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
// Распределение бюджета по ценам единицы товаров: цены подбираются так, чтобы итог
// «Растаможка к оплате» (пошлина + антидемпинг + НДС + сбор) не доходил до бюджета на
// minGap…maxGap USD (по умолчанию 35–45, сотрудник меняет), а в режиме over — превышал бюджет
// на столько же (перерасход). Итог считает сервер (ставки бывают за кг, пару, комбинированные),
// поэтому функция получает evaluate — пробный расчёт строк с ценами, — и подбирает общий
// масштаб цен, не зная формул. Строки — через аксессоры.
//
// Правила:
// 1. Строка с ценой > 0 (из Excel, по ИТП, вручную) — фиксированная, её цена не меняется. Если в группе
//    (один код ТН ВЭД) цена есть хотя бы у одной строки, строки группы без цены получают эту цену
//    (первую найденную), и группа тоже фиксированная.
// 2. Свободные строки группируются по коду: одинаковый код → одинаковая цена.
// 3. Цена группы = round(вес × масштаб). Масштаб ищется методом секущих с удержанием интервала
//    (итог растёт вместе с ценами) до попадания в окно minGap…maxGap под бюджетом.
// 4. Остаток от округления добирается ценой 1–3 товаров с нормальной ценой: шаг 10^−decimals не больше
//    3% цены, шаг меняет итог не больше ширины окна, правка цены ≤ 10% (секущие по общей правке).
//    Такие не нашлись — ценой группы с наименьшим количеством (секущие по её шагам, тоже не дальше ±10%).
//    Перерасход штрафуется сильно. Не попали в окно — 'closest' и предупреждение.
// 5. Товары внутри кода (productOf + productPrices, режим ИИ): цена кода делится между товарами
//    в пропорции их цен, сумма кода (цена × количество) не меняется. Одинаковый товар — одна цена.
//    Без этих опций у всех строк кода одна цена.

export const BUDGET_MIN_GAP = 35
export const BUDGET_MAX_GAP = 45
const BUDGET_PRICE_DECIMALS = 4
const BUDGET_MAX_EVALUATIONS = 14
// Замеры, оставляемые на добор округления (минимум): пробный шаг и уточнения секущими.
const ADJUST_EVALUATIONS = 3
// Добор товарами: шаг цены не больше 3% цены, правка цены не больше 10%, не больше 3 товаров.
const ADJUST_MAX_STEP_SHARE = 0.03
const ADJUST_MAX_CHANGE = 0.1
const ADJUST_MAX_UNITS = 3

export type BudgetRowAccess<T> = {
  getCode: (row: T) => string
  getQuantity: (row: T) => number | null
  getPrice: (row: T) => number | null
  setPrice: (row: T, price: string) => T
  // Исключённые из расчёта строки не участвуют (по умолчанию участвуют все).
  isIncluded?: (row: T) => boolean
}

// pricedIndexes — строки со своей ценой: их цена никогда не меняется.
export type BudgetGroup = { key: string; code: string; indexes: number[]; pricedIndexes: number[]; quantity: number; fixedPrice: number | null }

// Итог к оплате в USD для строк с заданными ценами; null — итог не посчитан (ошибки в строках).
type BudgetEvaluator<T> = (rows: T[]) => Promise<number | null>

type BudgetOptions<T> = {
  evaluate: BudgetEvaluator<T>
  // Вес группы по ключу группы (budgetGroupKey); если веса нет — 1.
  weights?: Record<string, number>
  // Товар строки внутри кода и его цена (важна только пропорция внутри кода). Товар без цены
  // получает среднюю цену кода.
  productOf?: (row: T, index: number) => string
  productPrices?: Record<string, number>
  minGap?: number
  maxGap?: number
  // true — итог больше бюджета на minGap…maxGap (перерасход), иначе меньше (недостача).
  over?: boolean
  decimals?: number
  maxEvaluations?: number
  onProgress?: (evaluations: number) => void
}

type BudgetDistribution<T> = {
  items: T[]
  status: 'ok' | 'closest' | 'nothing'
  // Итог к оплате при выбранных ценах и недостача до бюджета (отрицательная — перерасход).
  total: number
  gap: number
  fixedRows: number
  evaluations: number
  message?: string
  // Пробный расчёт вернул не все строки: в строках ошибки.
  notCalculated?: boolean
  // Все подбираемые цены — минимальный шаг, а итог всё равно больше кассы.
  atMinimum?: boolean
}

// Строки без кода не объединяются: у каждой своя группа.
export function budgetGroupKey(code: string, index: number) {
  const trimmed = code.trim()
  return trimmed ? `code:${trimmed}` : `row:${index}`
}

// Группы строк с количеством > 0: общий код, суммарное количество и цена группы, если она задана.
export function budgetGroups<T>(rows: T[], access: BudgetRowAccess<T>): BudgetGroup[] {
  const groups = new Map<string, BudgetGroup>()
  rows.forEach((row, index) => {
    if (access.isIncluded && !access.isIncluded(row)) return
    const quantity = access.getQuantity(row)
    if (quantity === null || !(quantity > 0)) return
    const code = access.getCode(row).trim()
    const key = budgetGroupKey(code, index)
    const group = groups.get(key) ?? { key, code, indexes: [], pricedIndexes: [], quantity: 0, fixedPrice: null }
    group.indexes.push(index)
    group.quantity += quantity
    const price = access.getPrice(row)
    if (price !== null && price > 0) {
      group.pricedIndexes.push(index)
      if (group.fixedPrice === null) group.fixedPrice = price
    }
    groups.set(key, group)
  })
  return [...groups.values()]
}

// Доля цены строки относительно средней цены её кода (взвешенной по количеству): Σ доля × количество
// по коду равна количеству кода, поэтому сумма кода при делении не меняется. Товар без цены — 1.
function productShares<T>(rows: T[], groups: BudgetGroup[], access: BudgetRowAccess<T>, productOf?: (row: T, index: number) => string, prices?: Record<string, number>) {
  const shares = new Map<number, number>()
  if (!productOf || !prices) return shares
  const priceOf = (index: number) => {
    const price = prices[productOf(rows[index], index)]
    return price !== undefined && Number.isFinite(price) && price > 0 ? price : null
  }
  for (const group of groups) {
    let quantity = 0
    let value = 0
    group.indexes.forEach((index) => {
      const price = priceOf(index)
      if (price === null) return
      const rowQuantity = access.getQuantity(rows[index]) ?? 0
      quantity += rowQuantity
      value += price * rowQuantity
    })
    if (!(quantity > 0 && value > 0)) continue
    const average = value / quantity
    group.indexes.forEach((index) => shares.set(index, (priceOf(index) ?? average) / average))
  }
  return shares
}

// Единица добора — товар (или вся группа без товаров): одна цена на все её строки.
export type AdjustUnit = { key: string; quantity: number; price: number }

// Какими товарами добрать остаток shift (USD к оплате): годны товары, у которых шаг цены ≤ 3% цены
// (0,02 уменьшать некуда) и шаг сдвигает оплату не больше ширины окна (ratio — оплата на 1 USD
// стоимости). Берутся самые дорогие по стоимости, 1–3 штуки, чтобы хватило правки ≤ 10%. Нет — [].
export function pickAdjustUnits(units: AdjustUnit[], shift: number, ratio: number, decimals: number, windowWidth: number): string[] {
  const step = 10 ** -decimals
  const fit = units
    .filter((unit) => unit.price > 0 && unit.quantity > 0 && step / unit.price <= ADJUST_MAX_STEP_SHARE + 1e-9 && (windowWidth <= 0 || ratio * unit.quantity * step <= windowWidth))
    .sort((a, b) => b.price * b.quantity - a.price * a.quantity || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  let value = 0
  for (let n = 0; n < Math.min(ADJUST_MAX_UNITS, fit.length); n += 1) {
    value += fit[n].price * fit[n].quantity
    if (Math.abs(shift) <= ratio * value * ADJUST_MAX_CHANGE) return fit.slice(0, n + 1).map((unit) => unit.key)
  }
  return []
}

const money = (value: number) => roundHalfUp(value, 2)
// Суммы в сообщениях — как в таблице: «1 750,00».
const format = (value: number) => formatRuNumber(moneyText(value))

export async function distributeBudget<T>(rows: T[], budget: number, access: BudgetRowAccess<T>, options: BudgetOptions<T>): Promise<BudgetDistribution<T>> {
  const minGap = options.minGap ?? BUDGET_MIN_GAP
  const maxGap = options.maxGap ?? BUDGET_MAX_GAP
  const decimals = options.decimals ?? BUDGET_PRICE_DECIMALS
  const maxEvaluations = options.maxEvaluations ?? BUDGET_MAX_EVALUATIONS
  const scale = 10 ** decimals
  const groups = budgetGroups(rows, access)
  const fixed = groups.filter((group) => group.fixedPrice !== null)
  const free = groups.filter((group) => group.fixedPrice === null)
  const fixedRows = fixed.reduce((count, group) => count + group.indexes.length, 0)
  let evaluations = 0
  const nothing = (message: string, total = 0): BudgetDistribution<T> => ({ items: rows, status: 'nothing', total, gap: money(budget - total), fixedRows, evaluations, message })

  if (!(budget > 0)) return nothing('Укажите кассу больше нуля')
  const over = options.over === true
  if (!(minGap >= 0) || !(maxGap >= minGap)) return nothing(`${over ? 'Перерасход' : 'Недостача'}: «от» не меньше нуля и не больше «до»`)
  if (!over && !(budget > minGap)) return nothing(`Касса должна быть больше недостачи (${format(minGap)} USD)`)
  if (groups.length === 0) return nothing('Нет строк с количеством больше нуля — распределять нечего')
  if (free.length === 0) return nothing('У всех строк цена уже задана. Чтобы распределить заново, нажмите «Сбросить цены»')

  // Окно для «бюджет − итог»: недостача — от minGap до maxGap, перерасход — от −maxGap до −minGap.
  const windowLow = over ? -maxGap : minGap
  const windowHigh = over ? -minGap : maxGap
  const target = budget - (windowLow + windowHigh) / 2
  const weightOf = (group: BudgetGroup) => {
    const weight = options.weights?.[group.key]
    return weight !== undefined && Number.isFinite(weight) && weight > 0 ? weight : 1
  }
  const priceText = (value: number) => decimalText(value, decimals)
  const relative = productShares(rows, groups, access, options.productOf, options.productPrices)
  const productOf = options.productOf
  // Строка без своей цены в группе с ценой: тот же товар — его цена; другой товар — цена первой
  // строки с ценой в пропорции цен товаров; без товаров — цена группы.
  const fixedPriceFor = (group: BudgetGroup, index: number) => {
    const price = group.fixedPrice ?? 0
    if (!productOf) return price
    const product = productOf(rows[index], index)
    const same = group.pricedIndexes.find((priced) => productOf(rows[priced], priced) === product)
    if (same !== undefined) return access.getPrice(rows[same]) ?? price
    const share = relative.get(index)
    const anchorShare = relative.get(group.pricedIndexes[0])
    return share && anchorShare ? price * share / anchorShare : price
  }
  // Цены свободных групп — в целых «шагах» 10^−decimals, не меньше одного шага: строку с ценой 0
  // сервер не считает («Укажите цену»), и подбор принял бы это за ошибку в строках.
  // Ниже этого масштаба цены всех свободных групп — один шаг (0.0001), дальше опускать некуда.
  const minFactor = Math.min(...free.map((group) => 1 / (weightOf(group) * scale)))
  const stepsFor = (factor: number) => new Map(free.map((group) => [group.key, Math.max(1, Math.round(weightOf(group) * factor * scale))]))
  // Единица добора строки свободной группы: товар внутри кода или вся группа.
  const unitOf = (group: BudgetGroup, index: number) => productOf ? `${group.key}|${productOf(rows[index], index)}` : group.key
  // Цены строк, которые подбор меняет. overrides — цена единицы добора в шагах вместо доли от цены группы.
  const pricesFor = (steps: Map<string, number>, overrides?: Map<string, number>) => {
    const priceByIndex = new Map<number, string>()
    // В группе с ценой строки без цены получают цену группы; строки со своей ценой не трогаем.
    fixed.forEach((group) => group.indexes.filter((index) => !group.pricedIndexes.includes(index)).forEach((index) => priceByIndex.set(index, priceText(fixedPriceFor(group, index)))))
    free.forEach((group) => group.indexes.forEach((index) => {
      const override = overrides?.get(unitOf(group, index))
      priceByIndex.set(index, priceText((override ?? Math.max(1, Math.round((steps.get(group.key) ?? 1) * (relative.get(index) ?? 1)))) / scale))
    }))
    return priceByIndex
  }
  const rowsFor = (steps: Map<string, number>, overrides?: Map<string, number>) => {
    const priceByIndex = pricesFor(steps, overrides)
    return rows.map((row, index) => priceByIndex.has(index) ? access.setPrice(row, priceByIndex.get(index) ?? '') : row)
  }
  const measure = async (steps: Map<string, number>, overrides?: Map<string, number>) => {
    evaluations += 1
    options.onProgress?.(evaluations)
    const total = await options.evaluate(rowsFor(steps, overrides))
    return total === null || !Number.isFinite(total) ? null : money(total)
  }
  // Не попали в окно — промах только в бóльшую разницу: разница меньше «от» штрафуется сильнее
  // любой большей. В режиме недостачи перерасход (итог выше бюджета) — ещё сильнее.
  const penalty = (gap: number) => {
    const difference = over ? -gap : gap
    if (difference < minGap) return 1e6 + (minGap - difference) + (!over && gap < 0 ? 1e9 + -gap * 1e3 : 0)
    if (difference > maxGap) return difference - maxGap
    return 0
  }

  type Trial = { factor: number; steps: Map<string, number>; overrides?: Map<string, number>; total: number }
  let best: Trial | null = null
  const consider = (trial: Trial) => {
    if (!best || penalty(budget - trial.total) < penalty(budget - best.total)) best = trial
  }
  const tryFactor = async (factor: number): Promise<Trial | null> => {
    const steps = stepsFor(factor)
    const total = await measure(steps)
    if (total === null) return null
    const trial = { factor, steps, total }
    consider(trial)
    return trial
  }
  // Даже при минимальных ценах итог выше кассы. С 2 знаками — совет перейти на 4: шаг цены 0,0001.
  const atMinimum = (total: number): BudgetDistribution<T> => ({
    ...nothing(`Даже при минимальных ценах (${formatRuNumber(priceText(1 / scale))} USD) к оплате ${format(total)} USD — больше ${over ? `кассы с перерасходом (${format(budget - windowLow)} USD)` : `кассы ${format(budget)} USD`}. ${decimals < 4 ? 'С 4 знаками после запятой цены опустятся до 0,0001 USD' : 'Увеличьте кассу или проверьте сбор, ставки за кг или штуку и строки с заданной ценой'}`, total),
    atMinimum: true,
  })
  const failed = () => ({ ...nothing('Итог «Растаможка к оплате» не посчитан: сначала исправьте ошибки в строках (код ТН ВЭД, количество, вес) и повторите'), notCalculated: true })

  // Начальная догадка: масштаб, при котором стоимость свободных товаров равна цели.
  const weightedQuantity = free.reduce((sum, group) => sum + weightOf(group) * group.quantity, 0)
  let upper: Trial | null = null
  let lower: Trial | null = null
  const first = await tryFactor(target / weightedQuantity)
  if (!first) return failed()
  if (first.total > target) upper = first; else lower = first
  let previous: Trial = first

  // Второй замер — пропорционально (итог ≈ масштаб × коэффициент), дальше секущие. Последние
  // ADJUST_EVALUATIONS замеров — на добор округления. Цены повторились (крупный шаг цены,
  // например 2 знака) — искать масштабом дальше нечего.
  const stepsKey = (steps: Map<string, number>) => [...steps.values()].join(',')
  const seen = new Set([stepsKey(first.steps)])
  let next = first.total > 0 ? first.factor * target / first.total : first.factor * 2
  while (evaluations < maxEvaluations - ADJUST_EVALUATIONS && penalty(budget - (best as Trial | null ?? first).total) > 0) {
    if (lower && upper && !(next > lower.factor && next < upper.factor)) next = (lower.factor + upper.factor) / 2
    if (!Number.isFinite(next) || next < minFactor) next = minFactor
    const key = stepsKey(stepsFor(next))
    if (seen.has(key)) break
    seen.add(key)
    const trial = await tryFactor(next)
    if (!trial) return failed()
    if (trial.total > target) upper = trial; else lower = trial
    if (trial.factor <= minFactor && trial.total > budget - windowLow) return atMinimum(trial.total)
    const slope = (trial.total - previous.total) / (trial.factor - previous.factor)
    const secant = Number.isFinite(slope) && slope > 0 ? trial.factor + (target - trial.total) / slope : NaN
    // Итог не растёт с ценами (или не удалось посчитать наклон) — сужаем интервал пополам.
    next = Number.isFinite(secant) ? secant : lower && upper ? (lower.factor + upper.factor) / 2 : trial.factor * 2
    previous = trial
    if (upper && upper.factor <= minFactor) break
  }

  // Добор округления: ценой 1–3 товаров с нормальной ценой, иначе ценой группы с наименьшим количеством.
  let chosen = best as Trial | null ?? first
  // Цикл мог остановиться на повторе цен, не дойдя до проверки выше: все цены уже минимальные.
  if ([...chosen.steps.values()].every((steps) => steps === 1) && chosen.total > budget - windowLow) return atMinimum(chosen.total)
  if (penalty(budget - chosen.total) > 0 && evaluations + 2 <= maxEvaluations) {
    const middle = budget - target
    // Единицы добора — товары свободных групп с ценой при выбранном масштабе.
    const prices = pricesFor(chosen.steps)
    const units = new Map<string, AdjustUnit>()
    free.forEach((group) => group.indexes.forEach((index) => {
      const key = unitOf(group, index)
      const quantity = access.getQuantity(rows[index]) ?? 0
      const unit = units.get(key)
      if (unit) unit.quantity += quantity
      else units.set(key, { key, quantity, price: Number(prices.get(index)) })
    }))
    // Оплата на 1 USD стоимости — грубо, для выбора товаров.
    const value = groups.reduce((sum, group) => sum + group.indexes.reduce((groupSum, index) => {
      const price = prices.has(index) ? Number(prices.get(index)) : access.getPrice(rows[index]) ?? 0
      return groupSum + price * (access.getQuantity(rows[index]) ?? 0)
    }, 0), 0)
    const ratio = chosen.total / value
    const picked = ratio > 0 && Number.isFinite(ratio) ? pickAdjustUnits([...units.values()], budget - chosen.total - middle, ratio, decimals, maxGap - minGap) : []
    if (picked.length > 0) {
      // Одна правка k для выбранных товаров: цена × (1 + k) в шагах, не дальше ±10% от исходной.
      const pickedSteps = picked.map((key) => [key, Math.round((units.get(key)?.price ?? 0) * scale)] as const)
      const overridesAt = (k: number) => new Map(pickedSteps.map(([key, steps]) => [key, Math.max(1, Math.min(Math.floor(steps * (1 + ADJUST_MAX_CHANGE)), Math.max(Math.ceil(steps * (1 - ADJUST_MAX_CHANGE)), Math.round(steps * (1 + k)))))]))
      const overridesKey = (overrides: Map<string, number>) => [...overrides.values()].join(',')
      const clampK = (k: number) => Math.min(ADJUST_MAX_CHANGE, Math.max(-ADJUST_MAX_CHANGE, k))
      const pickedValue = picked.reduce((sum, key) => sum + (units.get(key)?.price ?? 0) * (units.get(key)?.quantity ?? 0), 0)
      const maxSteps = Math.max(...pickedSteps.map(([, steps]) => steps))
      const tried = new Set([overridesKey(overridesAt(0))])
      let point = { k: 0, total: chosen.total }
      let k = clampK((budget - chosen.total - middle) / (ratio * pickedValue))
      let nudged = false
      // Секущие по k; набор цен уже мерили или наклон не посчитан — один раз шаг у самого дорогого товара.
      while (evaluations < maxEvaluations) {
        let overrides = overridesAt(k)
        if (tried.has(overridesKey(overrides))) {
          if (nudged) break
          nudged = true
          k = clampK(point.k + Math.sign(budget - point.total - middle) / maxSteps)
          overrides = overridesAt(k)
          if (tried.has(overridesKey(overrides))) break
        }
        tried.add(overridesKey(overrides))
        const total = await measure(chosen.steps, overrides)
        if (total === null) break
        consider({ factor: chosen.factor, steps: chosen.steps, overrides, total })
        if (penalty(budget - (best as Trial | null ?? chosen).total) === 0) break
        const slope = (total - point.total) / (k - point.k)
        point = { k, total }
        k = Number.isFinite(slope) && slope > 0 ? clampK(k + (budget - total - middle) / slope) : k
      }
    } else {
      const adjust = free.reduce((smallest, group) => group.quantity < smallest.quantity ? group : smallest)
      const base = chosen.steps.get(adjust.key) ?? 0
      const probeSize = Math.max(1, Math.round(base * 0.01))
      // Шаги группы не дальше ±10% от исходных, как и при доборе товарами.
      const low = Math.max(1, Math.ceil(base * (1 - ADJUST_MAX_CHANGE)))
      const high = Math.floor(base * (1 + ADJUST_MAX_CHANGE))
      const clampSteps = (steps: number) => Math.min(high, Math.max(low, steps))
      // Секущие по шагу группы: округление цен внутри группы искажает «итог за шаг», и один прыжок
      // может перелететь окно — уточняем по двум последним замерам, пока есть замеры.
      let previousPoint = { steps: base, total: chosen.total }
      let candidate = clampSteps(base + probeSize)
      const tried = new Set([base])
      while (evaluations < maxEvaluations && !tried.has(candidate)) {
        tried.add(candidate)
        const shifted = new Map(chosen.steps)
        shifted.set(adjust.key, candidate)
        const total = await measure(shifted)
        if (total === null) break
        consider({ factor: chosen.factor, steps: shifted, total })
        if (penalty(budget - (best as Trial | null ?? chosen).total) === 0) break
        const perStep = (total - previousPoint.total) / (candidate - previousPoint.steps)
        if (!Number.isFinite(perStep) || !(perStep > 0)) break
        previousPoint = { steps: candidate, total }
        candidate = clampSteps(Math.round(candidate + (budget - total - middle) / perStep))
        // Шаг уже мерили — пробуем соседний в сторону окна.
        if (tried.has(candidate)) candidate = clampSteps(previousPoint.steps + Math.sign(budget - total - middle))
      }
    }
    chosen = best as Trial | null ?? chosen
  }

  const gap = money(budget - chosen.total)
  const inWindow = penalty(gap) === 0
  return {
    items: rowsFor(chosen.steps, chosen.overrides),
    status: inWindow ? 'ok' : 'closest',
    total: chosen.total,
    gap,
    fixedRows,
    evaluations,
    message: inWindow ? undefined : `Не удалось точно попасть в кассу: ${gap >= 0 ? 'недостача' : 'перерасход'} ${format(Math.abs(gap))} USD. Проверьте цены вручную`,
  }
}
