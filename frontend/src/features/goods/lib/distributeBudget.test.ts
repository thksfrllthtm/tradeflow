import { describe, expect, it } from 'vitest'
import { budgetGroupKey, BudgetRowAccess, distributeBudget, pickAdjustUnits } from './distributeBudget'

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
    return { rows, productPrices, evaluate }
  }

  it('запасной добор группой не уходит дальше ±10%: не хватает — «closest» и предупреждение', async () => {
    // Реальная смета без весов: товаров с нормальной ценой для добора нет, остаётся запасной добор группой.
    // Раньше он без ограничения поднимал цену группы 7323910000 (чайник 0,15 → 0,83, в 5 раз) и попадал в кассу.
    // Теперь правка не больше 10% от цены группы на последнем замере, а касса не достигнута — честное «closest».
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
    const changedCodes = (prices: string[]) => new Set(rows.filter((_, index) => prices[index] !== final[index]).map((row) => row.code))
    // Последний замер, от которого итог отличается ценами не больше чем одного кода.
    const before = [...tried].reverse().find((prices) => changedCodes(prices).size <= 1)
    expect(before).toBeDefined()
    rows.forEach((_, index) => {
      if (before![index] === final[index]) return
      const [oldPrice, newPrice] = [Number(before![index]), Number(final[index])]
      // Правка ≤ 10% плюс округление до цента.
      expect(Math.abs(newPrice / oldPrice - 1)).toBeLessThanOrEqual(0.1 + 0.01 / oldPrice)
    })
    const teapot = rows.findIndex((row) => row.name === 'teapot')
    expect(Number(final[teapot])).toBeLessThan(0.3)
  })

  it('добор идёт ценой товара с нормальной ценой, копеечные не меняются', async () => {
    const { rows, productPrices, evaluate } = kitchenware()
    // Вес кода — средняя цена ИИ по коду, взвешенная по количеству.
    const totals: Record<string, { value: number; quantity: number }> = {}
    rows.forEach((row) => {
      const total = totals[row.code] ??= { value: 0, quantity: 0 }
      total.value += productPrices[row.name as keyof typeof productPrices] * row.quantity
      total.quantity += row.quantity
    })
    const weights = Object.fromEntries(Object.entries(totals).map(([code, total]) => [budgetGroupKey(code, 0), total.value / total.quantity]))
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
})

describe('pickAdjustUnits: какими товарами делать добор', () => {
  // ratio 0.3: 1 USD стоимости даёт 0.3 USD к оплате; ширина окна 45 − 35 = 10.
  it('копеечный товар не берётся: шаг 0,01 больше 3% его цены', () => {
    expect(pickAdjustUnits([
      { key: 'cheap', quantity: 1000, price: 0.02 },
      { key: 'pot', quantity: 1000, price: 1 },
    ], 20, 0.3, 2, 10)).toEqual(['pot'])
    // Копеечный дороже по стоимости (1200 > 1000) и окно не проверяется — всё равно не годится.
    expect(pickAdjustUnits([
      { key: 'cheap', quantity: 60000, price: 0.02 },
      { key: 'pot', quantity: 1000, price: 1 },
    ], 20, 0.3, 2, 0)).toEqual(['pot'])
  })

  it('граница 3% при 2 знаках: 0,33 не годится, 0,34 годится', () => {
    // 0,33: 10% правки дают 0.3 × 330 × 0.1 = 9.9 ≥ 5, шаг меняет оплату на 3 ≤ 10 — мешает только правило 3%.
    expect(pickAdjustUnits([{ key: 'x', quantity: 1000, price: 0.33 }], 5, 0.3, 2, 10)).toEqual([])
    expect(pickAdjustUnits([{ key: 'x', quantity: 1000, price: 0.34 }], 5, 0.3, 2, 10)).toEqual(['x'])
  })

  it('при 4 знаках цена 0,02 годится', () => {
    // Шаг 0.0001 = 0.5% цены; 10% правки: 0.3 × 20 × 0.1 = 0.6 ≥ 0.5.
    expect(pickAdjustUnits([{ key: 'tiny', quantity: 1000, price: 0.02 }], 0.5, 0.3, 4, 10)).toEqual(['tiny'])
  })

  it('товар с нулевой ценой или количеством не берётся', () => {
    expect(pickAdjustUnits([
      { key: 'noQuantity', quantity: 0, price: 5 },
      { key: 'noPrice', quantity: 1000, price: 0 },
    ], 1, 0.3, 2, 10)).toEqual([])
  })

  it('шаг цены сдвигает оплату больше ширины окна — товар не годится', () => {
    // 0.3 × 5000 × 0.01 = 15 > 10.
    expect(pickAdjustUnits([{ key: 'big', quantity: 5000, price: 1 }], 20, 0.3, 2, 10)).toEqual([])
    // Ширина окна 0 — условие не проверяется.
    expect(pickAdjustUnits([{ key: 'big', quantity: 5000, price: 1 }], 20, 0.3, 2, 0)).toEqual(['big'])
  })

  it('когда хватает одного, берётся самый дорогой по стоимости', () => {
    // B: 500 × 3 = 1500 > A: 1000; 0.3 × 1500 × 0.1 = 45 ≥ 20.
    expect(pickAdjustUnits([
      { key: 'A', quantity: 1000, price: 1 },
      { key: 'B', quantity: 500, price: 3 },
    ], 20, 0.3, 2, 10)).toEqual(['B'])
  })

  it('при равной стоимости берётся меньший key', () => {
    expect(pickAdjustUnits([
      { key: 'b', quantity: 1000, price: 1 },
      { key: 'a', quantity: 500, price: 2 },
    ], 20, 0.3, 2, 10)).toEqual(['a'])
  })

  it('одному не хватает 10% — берутся двое', () => {
    // A: 0.3 × 1000 × 0.1 = 30 < 50; A + B: 0.3 × 1800 × 0.1 = 54 ≥ 50.
    expect(pickAdjustUnits([
      { key: 'B', quantity: 800, price: 1 },
      { key: 'A', quantity: 1000, price: 1 },
    ], 50, 0.3, 2, 10)).toEqual(['A', 'B'])
  })

  it('не хватает и трёх — пусто, даже если хватило бы четырёх', () => {
    // Трое: 0.3 × 2300 × 0.1 = 69 < 80; четверо дали бы 81, но больше трёх не берём.
    expect(pickAdjustUnits([
      { key: 'A', quantity: 1000, price: 1 },
      { key: 'B', quantity: 800, price: 1 },
      { key: 'C', quantity: 500, price: 1 },
      { key: 'D', quantity: 400, price: 1 },
    ], 80, 0.3, 2, 10)).toEqual([])
  })

  it('отрицательный сдвиг считается по модулю', () => {
    const units = [
      { key: 'A', quantity: 1000, price: 1 },
      { key: 'B', quantity: 800, price: 1 },
    ]
    expect(pickAdjustUnits(units, -20, 0.3, 2, 10)).toEqual(['A'])
    expect(pickAdjustUnits(units, -50, 0.3, 2, 10)).toEqual(['A', 'B'])
    expect(pickAdjustUnits(units, -60, 0.3, 2, 10)).toEqual([])
  })
})
