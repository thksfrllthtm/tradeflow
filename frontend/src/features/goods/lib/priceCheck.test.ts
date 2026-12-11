import { describe, expect, it } from 'vitest'
import { BudgetRowAccess, distributeBudget } from './distributeBudget'
import { lockedAccess, pickPriceCorrections, PRICE_CHECK_MAX_SHARE, PRICE_CHECK_MIN_PRODUCTS, PRICE_CHECK_MIN_RATIO } from './priceCheck'

type Row = { code: string; quantity: number; price?: string; excluded?: boolean; name?: string; lock?: string }

const access: BudgetRowAccess<Row> = {
  getCode: (row) => row.code,
  getQuantity: (row) => row.quantity,
  getPrice: (row) => row.price ? Number(row.price) : null,
  setPrice: (row, price) => ({ ...row, price }),
  isIncluded: (row) => !row.excluded,
}

const included = (rows: Row[]) => rows.filter((row) => !row.excluded)
// Похоже на растаможку: пошлина 10% (но не меньше 0.5 USD за единицу), НДС 12% на стоимость и пошлину, сбор 60 USD.
const customs = async (rows: Row[]) => 60 + included(rows).reduce((sum, row) => {
  const value = Number(row.price ?? 0) * row.quantity
  const duty = Math.max(value * 0.1, row.quantity * 0.5)
  return sum + duty + (value + duty) * 0.12
}, 0)

describe('pickPriceCorrections', () => {
  const four = { a: 1, b: 2, c: 3, d: 4 }

  it('константы: порог ×2, не больше половины товаров, от трёх товаров', () => {
    expect(PRICE_CHECK_MIN_RATIO).toBe(2)
    expect(PRICE_CHECK_MAX_SHARE).toBe(0.5)
    expect(PRICE_CHECK_MIN_PRODUCTS).toBe(3)
  })

  it('принимает правку ровно в 2 раза дешевле или дороже, меньшие — отбрасывает', () => {
    const current = { a: 1, b: 1, c: 1, d: 1, e: 1 }
    const result = pickPriceCorrections(current, [
      { id: 'a', unitPrice: 0.5, reason: 'дешевле в 2 раза' },
      { id: 'b', unitPrice: 0.51, reason: 'чуть меньше чем в 2 раза' },
      { id: 'c', unitPrice: 2, reason: 'дороже в 2 раза' },
      { id: 'd', unitPrice: 1.99, reason: 'чуть меньше чем в 2 раза' },
    ])
    expect(result).toEqual({
      accepted: [
        { id: 'a', unitPrice: 0.5, reason: 'дешевле в 2 раза' },
        { id: 'c', unitPrice: 2, reason: 'дороже в 2 раза' },
      ],
      tooMany: false,
    })
  })

  it('отбрасывает незнакомый id, цену ≤ 0, NaN, Infinity и товар без цены подбора', () => {
    const current = { a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, zero: 0, minus: -1 }
    const result = pickPriceCorrections(current, [
      { id: 'чужой', unitPrice: 10, reason: '' },
      { id: 'a', unitPrice: 0, reason: '' },
      { id: 'b', unitPrice: -5, reason: '' },
      { id: 'c', unitPrice: NaN, reason: '' },
      { id: 'd', unitPrice: Infinity, reason: '' },
      { id: 'zero', unitPrice: 5, reason: '' },
      { id: 'minus', unitPrice: 5, reason: '' },
    ])
    expect(result).toEqual({ accepted: [], tooMany: false })
  })

  it('повтор id — берётся первая правка', () => {
    const result = pickPriceCorrections(four, [
      { id: 'b', unitPrice: 10, reason: 'первая' },
      { id: 'b', unitPrice: 0.5, reason: 'вторая' },
    ])
    expect(result).toEqual({ accepted: [{ id: 'b', unitPrice: 10, reason: 'первая' }], tooMany: false })
  })

  it('возвращает цену и причину без изменений, в порядке ответа ИИ', () => {
    const result = pickPriceCorrections(four, [
      { id: 'd', unitPrice: 0.37, reason: 'Совок пластиковый, не стальной' },
      { id: 'a', unitPrice: 12.345, reason: 'Набор из 6 штук' },
    ])
    expect(result).toEqual({
      accepted: [
        { id: 'd', unitPrice: 0.37, reason: 'Совок пластиковый, не стальной' },
        { id: 'a', unitPrice: 12.345, reason: 'Набор из 6 штук' },
      ],
      tooMany: false,
    })
  })

  it('ровно половина товаров — правки применяются', () => {
    const result = pickPriceCorrections(four, [
      { id: 'a', unitPrice: 5, reason: '' },
      { id: 'b', unitPrice: 0.5, reason: '' },
    ])
    expect(result.tooMany).toBe(false)
    expect(result.accepted.map((item) => item.id)).toEqual(['a', 'b'])
  })

  it('больше половины товаров — дело в кассе: ни одной правки', () => {
    const result = pickPriceCorrections(four, [
      { id: 'a', unitPrice: 5, reason: '' },
      { id: 'b', unitPrice: 0.5, reason: '' },
      { id: 'c', unitPrice: 30, reason: '' },
    ])
    expect(result).toEqual({ accepted: [], tooMany: true })
  })

  it('предел считается по принятым правкам: мелкая правка не в счёт', () => {
    // 3 предложены, c: 3 → 4 (меньше чем ×2) отброшена — принято 2 из 4.
    const result = pickPriceCorrections(four, [
      { id: 'a', unitPrice: 5, reason: '' },
      { id: 'b', unitPrice: 0.5, reason: '' },
      { id: 'c', unitPrice: 4, reason: '' },
    ])
    expect(result.tooMany).toBe(false)
    expect(result.accepted.map((item) => item.id)).toEqual(['a', 'b'])
  })

  it('пустой ответ ИИ — правок нет', () => {
    expect(pickPriceCorrections(four, [])).toEqual({ accepted: [], tooMany: false })
  })
})

describe('lockedAccess', () => {
  const productOf = (row: Row) => `${row.code}|${row.name}`
  const productPrices = { '8201|штыковая': 1.15, '8201|совковая': 1.1, '7310|бочка': 12 }
  // «Совковая» исправлена проверкой: цена 0.50 и пометка.
  const rows = (): Row[] => [
    { code: '8201', name: 'штыковая', quantity: 200 },
    { code: '8201', name: 'совковая', quantity: 500, price: '0.50', lock: 'совковая' },
    { code: '7310', name: 'бочка', quantity: 50 },
  ]
  const distribute = (budget: number, rowAccess: BudgetRowAccess<Row>) => distributeBudget(rows(), budget, rowAccess, { evaluate: customs, productOf, productPrices })

  it('исправленный товар фиксируется один, остальные товары его кода подбираются под кассу', async () => {
    const locked = lockedAccess(access, (row) => row.lock)
    const small = await distribute(3000, locked)
    const large = await distribute(5000, locked)
    for (const result of [small, large]) {
      expect(result.status).toBe('ok')
      expect(result.gap).toBeGreaterThanOrEqual(35)
      expect(result.gap).toBeLessThanOrEqual(45)
      expect(result.fixedRows).toBe(1)
      expect(result.items[1].price).toBe('0.50')
      // Не цена по пропорции от совковой: 0.50 × 1.15 / 1.1 ≈ 0.5227.
      expect(result.items[0].price).not.toBe('0.5227')
      expect(await customs(result.items)).toBeCloseTo(result.total, 2)
    }
    // Цена «штыковой» идёт за кассой.
    expect(Number(large.items[0].price)).toBeGreaterThan(Number(small.items[0].price))
  })

  it('без lockedAccess вся группа кода фиксируется от исправленной цены', async () => {
    // Так было бы без отдельной группы: штыковая = 0.50 × 1.15 / 1.1 = 0.5227 при любой кассе.
    for (const budget of [3000, 5000]) {
      const result = await distribute(budget, access)
      expect(result.status).toBe('ok')
      expect(result.fixedRows).toBe(2)
      expect(result.items.map((row) => row.price).slice(0, 2)).toEqual(['0.5227', '0.50'])
    }
  })

  it('меняет только код строк с пометкой, остальное — как у исходного доступа', () => {
    const locked = lockedAccess(access, (row) => row.lock)
    const plain: Row = { code: '8201', name: 'штыковая', quantity: 200, price: '1.5' }
    const marked: Row = { code: '8201', name: 'совковая', quantity: 500, price: '0.50', lock: 'совковая' }
    const emptyLock: Row = { code: '8201', quantity: 1, lock: '' }
    expect(locked.getCode(plain)).toBe('8201')
    expect(locked.getCode(emptyLock)).toBe('8201')
    expect(locked.getCode(marked)).toBe('8201#совковая')
    expect(locked.getQuantity(marked)).toBe(500)
    expect(locked.getPrice(marked)).toBe(0.5)
    expect(locked.getPrice({ code: 'A', quantity: 1 })).toBeNull()
    expect(locked.setPrice(marked, '0.7')).toEqual({ ...marked, price: '0.7' })
    expect(locked.isIncluded?.(plain)).toBe(true)
    expect(locked.isIncluded?.({ ...plain, excluded: true })).toBe(false)
  })

  it('без isIncluded в исходном доступе участвуют все строки', () => {
    const withoutIncluded: BudgetRowAccess<Row> = { getCode: access.getCode, getQuantity: access.getQuantity, getPrice: access.getPrice, setPrice: access.setPrice }
    const locked = lockedAccess(withoutIncluded, (row) => row.lock)
    const excluded: Row = { code: 'A', quantity: 1, excluded: true }
    expect(locked.isIncluded ? locked.isIncluded(excluded) : true).toBe(true)
  })
})
