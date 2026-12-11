import { describe, expect, it } from 'vitest'
import { budgetGroupKey, BudgetRowAccess, distributeBudget } from './distributeBudget'

type Row = { code: string; quantity: number; price?: string; excluded?: boolean; name?: string }

const access: BudgetRowAccess<Row> = {
  getCode: (row) => row.code,
  getQuantity: (row) => row.quantity,
  getPrice: (row) => row.price ? Number(row.price) : null,
  setPrice: (row, price) => ({ ...row, price }),
  isIncluded: (row) => !row.excluded,
}

const included = (rows: Row[]) => rows.filter((row) => !row.excluded)
// Бюджет на стоимость товаров: итог = Σ цена × количество.
const cost = async (rows: Row[]) => included(rows).reduce((sum, row) => sum + Number(row.price ?? 0) * row.quantity, 0)
// Похоже на растаможку: пошлина 10% (но не меньше 0.5 USD за единицу), НДС 12% на стоимость и пошлину, сбор 60 USD.
const customs = async (rows: Row[]) => 60 + included(rows).reduce((sum, row) => {
  const value = Number(row.price ?? 0) * row.quantity
  const duty = Math.max(value * 0.1, row.quantity * 0.5)
  return sum + duty + (value + duty) * 0.12
}, 0)

describe('distributeBudget', () => {
  it('matches the worked example when the budget is the goods cost', async () => {
    const result = await distributeBudget([
      { code: '6116', quantity: 500, price: '4' },
      { code: '6216', quantity: 1200 },
      { code: '6116', quantity: 300 },
    ], 11000, access, { evaluate: cost })
    expect(result.status).toBe('ok')
    // Цель 11000 − 40: цена второй группы (10960 − 3200) / 1200 ≈ 6.4667, недостача ≈ 40.
    expect([result.items[0].price, result.items[2].price]).toEqual(['4', '4'])
    expect(Number(result.items[1].price)).toBeCloseTo(6.467, 3)
    expect(result.gap).toBeGreaterThanOrEqual(35)
    expect(result.gap).toBeLessThanOrEqual(45)
    expect(result.total).toBe(Math.round((3200 + Number(result.items[1].price) * 1200) * 100) / 100)
  })

  it('brings the customs payment 35–45 below the budget in a few calculations', async () => {
    const rows: Row[] = [{ code: 'A', quantity: 800 }, { code: 'B', quantity: 1200 }, { code: 'C', quantity: 75, price: '12' }]
    const result = await distributeBudget(rows, 11000, access, { evaluate: customs, weights: { [budgetGroupKey('A', 0)]: 7.5, [budgetGroupKey('B', 1)]: 0.4 } })
    expect(result.status).toBe('ok')
    expect(result.gap).toBeGreaterThanOrEqual(35)
    expect(result.gap).toBeLessThanOrEqual(45)
    expect(await customs(result.items)).toBeCloseTo(result.total, 2)
    expect(result.items[2].price).toBe('12')
    expect(result.evaluations).toBeLessThanOrEqual(8)
  })

  it('gives the same price to every row with the same code', async () => {
    const result = await distributeBudget([
      { code: '6116', quantity: 10 },
      { code: '6216', quantity: 20 },
      { code: ' 6116 ', quantity: 30 },
    ], 1000, access, { evaluate: customs })
    expect(result.items[0].price).toBe(result.items[2].price)
    expect(result.status).toBe('ok')
  })

  it('does not change fixed prices and gives a partly priced group its price', async () => {
    const result = await distributeBudget([
      { code: 'A', quantity: 100, price: '2.5' },
      { code: 'A', quantity: 50 },
      { code: 'B', quantity: 10, price: '7' },
      { code: 'C', quantity: 40 },
    ], 1000, access, { evaluate: cost })
    expect(result.items.map((row) => row.price).slice(0, 3)).toEqual(['2.5', '2.5', '7'])
    expect(result.fixedRows).toBe(3)
    expect(result.status).toBe('ok')
  })

  it('reports the closest variant when the window cannot be reached', async () => {
    // One step of 0.0001 on a million units moves the total by 100 USD — more than the 10 USD wide window.
    const result = await distributeBudget([{ code: 'A', quantity: 1_000_000 }], 12_375, access, { evaluate: cost })
    expect(result.status).toBe('closest')
    expect(result.message).toMatch(/Не удалось точно попасть в кассу/)
  })

  it('does nothing when every price is set, the payment cannot be counted or is over budget without prices', async () => {
    const allFixed = await distributeBudget([{ code: 'A', quantity: 10, price: '1' }], 1000, access, { evaluate: cost })
    expect(allFixed.status).toBe('nothing')
    expect(allFixed.items[0].price).toBe('1')
    expect((await distributeBudget([{ code: 'A', quantity: 0 }], 1000, access, { evaluate: cost })).status).toBe('nothing')
    const broken = await distributeBudget([{ code: 'A', quantity: 10 }], 1000, access, { evaluate: async () => null })
    expect(broken.status).toBe('nothing')
    expect(broken.message).toMatch(/исправьте ошибки/)
    // The minimum duty alone (0.5 × 5000 + VAT + fee) is above a 1000 USD budget.
    const tooSmall = await distributeBudget([{ code: 'A', quantity: 5000 }], 1000, access, { evaluate: customs })
    expect(tooSmall.status).toBe('nothing')
    expect(tooSmall.message).toMatch(/минимальных ценах/)
    expect(tooSmall.items[0].price).toBeUndefined()
  })

  it('с 2 знаками все цены упёрлись в 0,01 — честное сообщение и совет перейти на 4 знака', async () => {
    // По 0,01: 1000 + 2000 = 3000 USD — больше кассы 2000.
    const rows: Row[] = [{ code: 'A', quantity: 100000 }, { code: 'B', quantity: 200000 }]
    const two = await distributeBudget(rows, 2000, access, { evaluate: cost, decimals: 2 })
    expect(two.status).toBe('nothing')
    expect(two.atMinimum).toBe(true)
    expect(two.message).toMatch(/минимальных ценах \(0,01 USD\).*3 000,00 USD.*4 знаками/)
    // С 4 знаками цены опускаются ниже 0,01 и в кассу попадают.
    const four = await distributeBudget(rows, 2000, access, { evaluate: cost, decimals: 4 })
    expect(four.status).toBe('ok')
  })

  it('never tries a zero price: the server does not calculate such a row', async () => {
    // Как сервер: строка без цены или с ценой 0 не рассчитана — итога нет.
    const serverLike = async (rows: Row[]) => included(rows).some((row) => !(Number(row.price) > 0)) ? null : customs(rows)
    const tried: string[] = []
    const result = await distributeBudget([
      { code: 'A', quantity: 100, price: '400' },
      { code: 'B', quantity: 1000 },
    ], 5000, access, { evaluate: async (rows) => { tried.push(rows[1].price ?? ''); return serverLike(rows) } })
    // Строка A с заданной ценой сама даёт растаможку больше бюджета — честное сообщение,
    // а не «исправьте ошибки в строках».
    expect(result.status).toBe('nothing')
    expect(result.notCalculated).toBeUndefined()
    expect(result.message).toMatch(/минимальных ценах/)
    expect(tried.every((price) => Number(price) > 0)).toBe(true)
  })

  it('splits by weights', async () => {
    const result = await distributeBudget([{ code: 'A', quantity: 100 }, { code: 'B', quantity: 100 }], 3015, access, {
      evaluate: cost, weights: { [budgetGroupKey('A', 0)]: 1, [budgetGroupKey('B', 1)]: 2 },
    })
    expect(Number(result.items[1].price) / Number(result.items[0].price)).toBeCloseTo(2, 2)
    expect(result.status).toBe('ok')
  })

  it('skips excluded rows and rows without a code get their own price', async () => {
    const result = await distributeBudget([
      { code: '', quantity: 10 },
      { code: '', quantity: 10 },
      { code: 'A', quantity: 10, excluded: true },
    ], 500, access, { evaluate: cost, weights: { [budgetGroupKey('', 0)]: 1, [budgetGroupKey('', 1)]: 3 } })
    expect(result.items[2].price).toBeUndefined()
    expect(Number(result.items[1].price)).toBeGreaterThan(Number(result.items[0].price))
  })
})

describe('rows that already have a price', () => {
  it('keep their own price even when the same code has other prices', async () => {
    const result = await distributeBudget([
      { code: '6116', quantity: 100, price: '2.5' },
      { code: '6116', quantity: 100, price: '3' },
      { code: '6116', quantity: 50 },
      { code: '6216', quantity: 200 },
    ], 2000, access, { evaluate: cost })
    expect(result.items.map((row) => row.price).slice(0, 3)).toEqual(['2.5', '3', '2.5'])
    expect(result.fixedRows).toBe(3)
    expect(result.status).toBe('ok')
  })
})

describe('products inside a code (AI prices)', () => {
  const productOf = (row: Row, index: number) => `${row.code.trim()}|${row.name ?? index}`

  it('splits the code price in the AI proportion and keeps one price per product', async () => {
    const rows: Row[] = [
      { code: '8201', name: 'штыковая', quantity: 200 },
      { code: '8201', name: 'совковая', quantity: 500 },
      { code: '7310', name: 'бочка', quantity: 50 },
      { code: '8201', name: 'совковая', quantity: 200 },
      { code: '8201', name: 'штыковая', quantity: 300 },
    ]
    const result = await distributeBudget(rows, 3000, access, {
      evaluate: customs,
      productOf,
      productPrices: { '8201|штыковая': 1.15, '8201|совковая': 1.1, '7310|бочка': 12 },
    })
    const price = (index: number) => Number(result.items[index].price)
    expect(result.status).toBe('ok')
    // Строки 1 и 5, 2 и 4 — один товар: одна цена.
    expect(result.items[0].price).toBe(result.items[4].price)
    expect(result.items[1].price).toBe(result.items[3].price)
    // Внутри кода — пропорция ИИ, а не одна цена.
    expect(price(0) / price(1)).toBeCloseTo(1.15 / 1.1, 3)
    expect(await customs(result.items)).toBeCloseTo(result.total, 2)
  })

  it('prices another product of a priced code from the row with a price', async () => {
    const result = await distributeBudget([
      { code: '8201', name: 'штыковая', quantity: 100, price: '2.3' },
      { code: '8201', name: 'совковая', quantity: 100 },
      { code: '8201', name: 'штыковая', quantity: 40 },
      { code: '7310', name: 'бочка', quantity: 50 },
    ], 2000, access, {
      evaluate: cost,
      productOf,
      productPrices: { '8201|штыковая': 1.15, '8201|совковая': 1.1, '7310|бочка': 12 },
    })
    // Тот же товар — цена строки с ценой; другой товар — в пропорции ИИ к ней: 2.3 × 1.1 / 1.15.
    expect(result.items.map((row) => row.price).slice(0, 3)).toEqual(['2.3', '2.2', '2.3'])
    expect(result.status).toBe('ok')
  })

  // Реальная смета посуды: строки, цены ИИ по товарам и платёж — 57 USD сбора плюс доля стоимости по ставке кода.
  const kitchenware = () => {
    const rows: Row[] = []
    const add = (code: string, name: string, quantities: number[]) => quantities.forEach((quantity) => rows.push({ code, name, quantity }))
    add('7323930000', 'tray', [2000, 2250, 2400, 3000, 2100, 2800, 3000, 2000, 1900, 1800, 4000, 3440, 500, 400, 300, 250, 200, 1000, 800, 600, 500, 400, 2000, 1600, 1200, 1250, 1200, 900, 1000])
    add('7323990000', 'irontray', [1728, 1240])
    add('3926909709', 'handle', [3456])
    add('3924900009', 'napkin', [12000, 6000, 7200, 4800])
    add('3924900009', 'ptray', [1250, 500, 1250])
    add('3924900009', 'boards', [1440])
    add('7323910000', 'teapot', [1200])
    add('7323910000', 'cbowl', [1440])
    add('7323930000', 'bowl', [1080, 1120, 1120, 1800, 1500])
    add('7323930000', 'potset', [1000])
    add('7323930000', 'wok', [1050, 1050, 900])
    add('8215201000', 'set3', [6000, 600, 2500])
    add('8215201000', 'set4', [2500])
    add('8215991000', 'spoon', [18000, 24000, 22200, 18000, 18000])
    add('8215991000', 'fork', [18000, 24000, 22200, 24000, 18000, 18000])
    add('8215991000', 'tspoon', [18000, 24000, 22200, 24000, 24000, 18000, 18000])
    add('8215991000', 'ladle', [800, 100, 100, 300, 480])
    add('8215991000', 'spatula', [400])
    add('8215991000', 'skimmer', [100, 100, 180, 480, 300, 300, 180, 300, 300, 300])
    const productPrices = {
      tray: 0.39, irontray: 0.45, handle: 0.04, napkin: 0.09, ptray: 0.22, boards: 0.38, teapot: 1.73, cbowl: 0.46, bowl: 0.15, potset: 5.46,
      wok: 0.68, set3: 0.19, set4: 0.24, spoon: 0.03, fork: 0.03, tspoon: 0.02, ladle: 0.23, spatula: 0.15, skimmer: 0.19,
    }
    const rate: Record<string, number> = {
      '7323930000': 0.265, '7323990000': 0.277, '3926909709': 0.24, '3924900009': 0.236, '7323910000': 0.334, '8215201000': 0.3, '8215991000': 0.336,
    }
    const evaluate = async (items: Row[]) => items.reduce((sum, row) => sum + Number(row.price) * row.quantity * rate[row.code], 57)
    // Вес кода — средняя цена ИИ по коду, взвешенная по количеству.
    const totals: Record<string, { value: number; quantity: number }> = {}
    rows.forEach((row) => {
      const total = totals[row.code] ??= { value: 0, quantity: 0 }
      total.value += productPrices[row.name as keyof typeof productPrices] * row.quantity
      total.quantity += row.quantity
    })
    const weights = Object.fromEntries(Object.entries(totals).map(([code, total]) => [budgetGroupKey(code, 0), total.value / total.quantity]))
    return { rows, productPrices, evaluate, weights }
  }

  it('добор не уходит дальше ±10%, копеечные цены не трогает: не хватает — «closest» и предупреждение', async () => {
    // Реальная смета без весов. Раньше запасной добор группой без ограничения поднимал цену группы
    // 7323910000 (чайник 0,15 → 0,83, в 5 раз) и попадал в кассу. Теперь правка цены товара не больше 10%
    // от цены на опорном замере, цены дешевле 0,10 добором не меняются, касса не достигнута — честное
    // «closest» (на прототипе: недостача 268,87).
    const { rows, productPrices, evaluate } = kitchenware()
    const tried: string[][] = []
    const result = await distributeBudget(rows, 13500, access, {
      evaluate: async (items) => { tried.push(items.map((row) => row.price ?? '')); return evaluate(items) },
      productOf: (row) => row.name ?? '',
      productPrices,
      decimals: 2,
    })
    expect(result.status).toBe('closest')
    expect(result.message).toMatch(/Не удалось точно попасть в кассу/)
    expect(result.evaluations).toBeLessThanOrEqual(14)

    const final = result.items.map((row) => row.price ?? '')
    // Опорный замер добора: каждая цена итога отличается от него не больше чем на 10% (плюс округление
    // до цента), а цены дешевле 0,10 в нём совпадают с итоговыми.
    const isBase = (prices: string[]) => prices.some((price, index) => price !== final[index]) && rows.every((_, index) => {
      const [oldPrice, newPrice] = [Number(prices[index]), Number(final[index])]
      if (oldPrice < 0.1) return prices[index] === final[index]
      return Math.abs(newPrice / oldPrice - 1) <= 0.1 + 0.01 / oldPrice
    })
    expect(tried.some(isBase)).toBe(true)
    const teapot = rows.findIndex((row) => row.name === 'teapot')
    expect(Number(final[teapot])).toBeLessThan(0.3)
  })

  it('добор идёт ценой товара с нормальной ценой, копеечные не меняются', async () => {
    const { rows, productPrices, evaluate, weights } = kitchenware()
    const tried: string[][] = []
    const result = await distributeBudget(rows, 14100, access, {
      evaluate: async (items) => { tried.push(items.map((row) => row.price ?? '')); return evaluate(items) },
      productOf: (row) => row.name ?? '',
      productPrices,
      weights,
      decimals: 2,
    })
    expect(result.status).toBe('ok')
    expect(result.gap).toBeGreaterThanOrEqual(35)
    expect(result.gap).toBeLessThanOrEqual(45)
    expect(result.evaluations).toBeLessThanOrEqual(14)

    const final = result.items.map((row) => row.price ?? '')
    const changedProducts = (prices: string[]) => [...new Set(rows.filter((_, index) => prices[index] !== final[index]).map((row) => row.name ?? ''))]
    // Замер перед добором: итог отличается от него ценой 1–3 товаров.
    const before = [...tried].reverse().find((prices) => { const count = changedProducts(prices).length; return count >= 1 && count <= 3 })
    expect(before).toBeDefined()
    const changed = changedProducts(before!)
    rows.forEach((row, index) => {
      if (!changed.includes(row.name ?? '')) return
      const [oldPrice, newPrice] = [Number(before![index]), Number(final[index])]
      expect(oldPrice).toBeGreaterThanOrEqual(0.34)
      // Правка ≤ 10% плюс округление до цента.
      expect(Math.abs(newPrice / oldPrice - 1)).toBeLessThanOrEqual(0.1 + 0.01 / oldPrice)
    })
    const cheap = ['tspoon', 'spoon', 'fork', 'handle', 'napkin']
    expect(changed.filter((name) => cheap.includes(name))).toEqual([])
    rows.forEach((row, index) => { if (cheap.includes(row.name ?? '')) expect(final[index]).toBe(before![index]) })
    // Доборает набор кастрюль (сейчас 5,71 → 5,94).
    expect(changed).toEqual(['potset'])
  })

  // Кассы, где старый добор (1–3 товара, от «лучшего по штрафу» замера) промахивался:
  // недостача 12 382,39; 2 248,48; 2 306,10 и 914,34 USD.
  it.each([
    [17350, 38.07],
    [12650, 39.11],
    [8000, 38.63],
    [11900, 43.72],
  ])('смета посуды с 2 знаками: касса %d — недостача %s', async (budget, gap) => {
    const { rows, productPrices, evaluate, weights } = kitchenware()
    const result = await distributeBudget(rows, budget, access, { evaluate, productOf: (row) => row.name ?? '', productPrices, weights, decimals: 2 })
    expect(result.status).toBe('ok')
    expect(result.gap).toBeCloseTo(gap, 2)
    expect(result.evaluations).toBeLessThanOrEqual(14)
  })

  it('смета посуды с 2 знаками: кассы 8 000…22 000 с шагом 50 почти все попадают в окно', async () => {
    // На прототипе: 280 из 281 в окне, худший промах — недостача 60,15; старый код — 189 из 281.
    const { rows, productPrices, evaluate, weights } = kitchenware()
    let ok = 0
    for (let budget = 8000; budget <= 22000; budget += 50) {
      const result = await distributeBudget(rows, budget, access, { evaluate, productOf: (row) => row.name ?? '', productPrices, weights, decimals: 2 })
      expect(result.evaluations, `касса ${budget}`).toBeLessThanOrEqual(14)
      if (result.status === 'ok') { ok += 1; continue }
      // Промах только в бóльшую недостачу и не дальше 100 USD.
      expect(result.gap, `касса ${budget}`).toBeGreaterThan(45)
      expect(result.gap, `касса ${budget}`).toBeLessThanOrEqual(100)
    }
    expect(ok).toBeGreaterThanOrEqual(275)
  })
})

describe('добор округления', () => {
  // К оплате: сбор 57 USD плюс 30% стоимости.
  const payment = async (rows: Row[]) => rows.reduce((sum, row) => sum + Number(row.price) * row.quantity * 0.3, 57)

  it('перерасход с 2 знаками: итог больше кассы на 35–45, цена из файла не меняется', async () => {
    const rows: Row[] = [{ code: 'A', quantity: 800 }, { code: 'B', quantity: 1200 }, { code: 'C', quantity: 3000 }, { code: 'D', quantity: 75, price: '12' }]
    const weights = { [budgetGroupKey('A', 0)]: 7.5, [budgetGroupKey('B', 1)]: 0.4, [budgetGroupKey('C', 2)]: 1.3 }
    for (let budget = 1000; budget <= 20000; budget += 190) {
      const result = await distributeBudget(rows, budget, access, { evaluate: payment, weights, decimals: 2, over: true })
      expect([budget, result.status]).toEqual([budget, 'ok'])
      expect(result.gap).toBeGreaterThanOrEqual(-45)
      expect(result.gap).toBeLessThanOrEqual(-35)
      expect(result.items[3].price).toBe('12')
    }
  })

  it('нормальных цен нет — добирает товар за 0,10–0,33 на один шаг, копеечные не трогает', async () => {
    // Масштаб даёт 0,06 / 0,09 / 0,17: к оплате 687, недостача 34 — мало. Цены C и A дешевле 0,10
    // не меняются, B (шаг 0,01 — 6% цены) — на один шаг: 0,17 → 0,16, к оплате 682,5, недостача 38,5.
    // Старый код: «closest», недостача 136.
    const rows: Row[] = [{ code: 'C', quantity: 30000 }, { code: 'A', quantity: 500 }, { code: 'B', quantity: 1500 }]
    const tried: string[][] = []
    const result = await distributeBudget(rows, 721, access, {
      evaluate: async (items) => { tried.push(items.map((row) => row.price ?? '')); return payment(items) },
      weights: { [budgetGroupKey('C', 0)]: 0.04, [budgetGroupKey('A', 1)]: 0.06, [budgetGroupKey('B', 2)]: 0.12 },
      decimals: 2,
    })
    expect(result.status).toBe('ok')
    expect(result.gap).toBeCloseTo(38.5, 2)
    expect(result.items.map((row) => row.price)).toEqual(['0.06', '0.09', '0.16'])
    expect(tried).toContainEqual(['0.06', '0.09', '0.17'])
  })

  it('все цены дешевле 0,10 — добора нет, «closest» с ближайшей бóльшей недостачей', async () => {
    // Шаг цены A сдвигает оплату на 300 USD, B — на 150: в окно 35–45 не попасть. Лучший вариант с
    // недостачей больше 45 — 0,04 / 0,08: к оплате 2 457, недостача 153 (0,04 / 0,09 дали бы недостачу 3).
    // Старый код возвращался к первому пробному расчёту: 0,01 / 0,03, недостача 1 803.
    const result = await distributeBudget([{ code: 'A', quantity: 100000 }, { code: 'B', quantity: 50000 }], 2610, access, {
      evaluate: payment,
      weights: { [budgetGroupKey('A', 0)]: 0.03, [budgetGroupKey('B', 1)]: 0.07 },
      decimals: 2,
    })
    expect(result.status).toBe('closest')
    expect(result.message).toMatch(/Не удалось точно попасть в кассу/)
    expect(result.gap).toBeCloseTo(153, 2)
    expect(result.items.map((row) => row.price)).toEqual(['0.04', '0.08'])
    expect(result.evaluations).toBeLessThanOrEqual(14)
  })
})
