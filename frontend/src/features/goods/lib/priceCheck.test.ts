import { describe, expect, it } from 'vitest'
import { BudgetRowAccess, distributeBudget } from './distributeBudget'
import { checkNote, checkSummary, lockedAccess, pickPriceCorrections, PRICE_CHECK_MAX_SHARE, PRICE_CHECK_MIN_PRODUCTS, PRICE_CHECK_MIN_RATIO, PRICE_CHECK_NOTE } from './priceCheck'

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

  it('константы: порог ×3, не больше половины товаров, от трёх товаров', () => {
    expect(PRICE_CHECK_MIN_RATIO).toBe(3)
    expect(PRICE_CHECK_MAX_SHARE).toBe(0.5)
    expect(PRICE_CHECK_MIN_PRODUCTS).toBe(3)
  })

  it('принимает снижение ровно в 3 раза и больше, меньшие снижения — отбрасывает', () => {
    const current = { a: 3, b: 0.36, c: 0.3, d: 5, e: 2.9, f: 2, g: 1, h: 1, i: 1, j: 1 }
    const result = pickPriceCorrections(current, [
      { id: 'a', unitPrice: 1, reason: 'дешевле ровно в 3 раза' },
      { id: 'b', unitPrice: 0.12, reason: 'дешевле ровно в 3 раза, дробные' },
      // 0.3 / 0.1 в плавающей точке = 2.9999999999999996 — всё равно ×3.
      { id: 'c', unitPrice: 0.1, reason: 'дешевле в 3 раза, погрешность float' },
      { id: 'd', unitPrice: 1, reason: 'дешевле в 5 раз' },
      { id: 'e', unitPrice: 1, reason: 'дешевле в 2,9 раза' },
      { id: 'f', unitPrice: 1, reason: 'дешевле в 2 раза' },
    ])
    expect(result).toEqual({
      accepted: [
        { id: 'a', unitPrice: 1, reason: 'дешевле ровно в 3 раза' },
        { id: 'b', unitPrice: 0.12, reason: 'дешевле ровно в 3 раза, дробные' },
        { id: 'c', unitPrice: 0.1, reason: 'дешевле в 3 раза, погрешность float' },
        { id: 'd', unitPrice: 1, reason: 'дешевле в 5 раз' },
      ],
      tooMany: false,
    })
  })

  it('снижение в 2 раза больше не принимается (раньше порог был ×2)', () => {
    expect(pickPriceCorrections({ a: 2, b: 1, c: 1 }, [{ id: 'a', unitPrice: 1, reason: '' }])).toEqual({ accepted: [], tooMany: false })
  })

  it('подъём цены не принимается никогда: случай пользователя 0,3628 → 0,9604 (×2,65)', () => {
    expect(pickPriceCorrections({ a: 0.3628, b: 1, c: 1 }, [{ id: 'a', unitPrice: 0.9604, reason: 'слишком дёшево' }]))
      .toEqual({ accepted: [], tooMany: false })
  })

  it('подъём цены не принимается при любой разнице: ×3, ×10, ×1000', () => {
    const current = { a: 1, b: 0.1, c: 0.001, d: 1, e: 1, f: 1, g: 1 }
    const result = pickPriceCorrections(current, [
      { id: 'a', unitPrice: 3, reason: 'дороже в 3 раза' },
      { id: 'b', unitPrice: 1, reason: 'дороже в 10 раз' },
      { id: 'c', unitPrice: 1, reason: 'дороже в 1000 раз' },
    ])
    expect(result).toEqual({ accepted: [], tooMany: false })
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
      { id: 'b', unitPrice: 0.5, reason: 'первая' },
      { id: 'b', unitPrice: 0.1, reason: 'вторая' },
    ])
    expect(result).toEqual({ accepted: [{ id: 'b', unitPrice: 0.5, reason: 'первая' }], tooMany: false })
  })

  it('повтор id — первая запись решает, даже если она подъём и отброшена', () => {
    const result = pickPriceCorrections(four, [
      { id: 'b', unitPrice: 10, reason: 'подъём' },
      { id: 'b', unitPrice: 0.5, reason: 'снижение' },
    ])
    expect(result).toEqual({ accepted: [], tooMany: false })
  })

  it('возвращает цену и причину без изменений, в порядке ответа ИИ', () => {
    const result = pickPriceCorrections(four, [
      { id: 'd', unitPrice: 0.37, reason: 'Совок пластиковый, не стальной' },
      { id: 'a', unitPrice: 0.2345, reason: 'Цена за штуку, не за набор' },
    ])
    expect(result).toEqual({
      accepted: [
        { id: 'd', unitPrice: 0.37, reason: 'Совок пластиковый, не стальной' },
        { id: 'a', unitPrice: 0.2345, reason: 'Цена за штуку, не за набор' },
      ],
      tooMany: false,
    })
  })

  it('ровно половина товаров — правки применяются', () => {
    const result = pickPriceCorrections(four, [
      { id: 'a', unitPrice: 0.2, reason: '' },
      { id: 'b', unitPrice: 0.5, reason: '' },
    ])
    expect(result.tooMany).toBe(false)
    expect(result.accepted.map((item) => item.id)).toEqual(['a', 'b'])
  })

  it('больше половины товаров — дело в кассе: ни одной правки', () => {
    // Из 4 товаров 3 снижения от ×3: 1 → 0.2, 2 → 0.5, 3 → 1.
    const result = pickPriceCorrections(four, [
      { id: 'a', unitPrice: 0.2, reason: '' },
      { id: 'b', unitPrice: 0.5, reason: '' },
      { id: 'c', unitPrice: 1, reason: '' },
    ])
    expect(result).toEqual({ accepted: [], tooMany: true })
  })

  it('предел считается по принятым правкам: мелкая правка не в счёт', () => {
    // 3 предложены, c: 3 → 2 (меньше чем ×3) отброшена — принято 2 из 4.
    const result = pickPriceCorrections(four, [
      { id: 'a', unitPrice: 0.2, reason: '' },
      { id: 'b', unitPrice: 0.5, reason: '' },
      { id: 'c', unitPrice: 2, reason: '' },
    ])
    expect(result.tooMany).toBe(false)
    expect(result.accepted.map((item) => item.id)).toEqual(['a', 'b'])
  })

  it('предел считается по принятым правкам: подъёмы не в счёт', () => {
    // Из 4 товаров: c 3 → 1 (снижение ×3) и два подъёма ×5 — принято одно снижение.
    const result = pickPriceCorrections(four, [
      { id: 'a', unitPrice: 5, reason: 'подъём' },
      { id: 'c', unitPrice: 1, reason: 'снижение' },
      { id: 'b', unitPrice: 10, reason: 'подъём' },
    ])
    expect(result).toEqual({ accepted: [{ id: 'c', unitPrice: 1, reason: 'снижение' }], tooMany: false })
  })

  it('пустой ответ ИИ — правок нет', () => {
    expect(pickPriceCorrections(four, [])).toEqual({ accepted: [], tooMany: false })
  })
})

describe('checkSummary', () => {
  it('правок нет — «выбросов нет»', () => {
    expect(checkSummary([])).toBe('Проверка ИИ: выбросов нет')
  })

  it('одна правка: название, было → стало', () => {
    expect(checkSummary([{ name: 'Товар 3', was: 70, now: 20 }])).toBe('Проверка ИИ исправила цены (1): Товар 3 70 → 20')
  })

  it('дробные цены — с запятой, до 4 знаков, без хвостовых нулей', () => {
    expect(checkSummary([
      { name: 'Ложка', was: 0.33, now: 0.12 },
      { name: 'Вилка', was: 85.39, now: 24.4 },
      { name: 'Нож', was: 1.2345, now: 0.5 },
    ])).toBe('Проверка ИИ исправила цены (3): Ложка 0,33 → 0,12; Вилка 85,39 → 24,4; Нож 1,2345 → 0,5')
  })

  it('больше 5 правок — первые 5 и «и ещё K», в скобках — все', () => {
    const fixes = Array.from({ length: 7 }, (_, index) => ({ name: `Т${index + 1}`, was: index + 1, now: (index + 1) * 2 }))
    expect(checkSummary(fixes)).toBe('Проверка ИИ исправила цены (7): Т1 1 → 2; Т2 2 → 4; Т3 3 → 6; Т4 4 → 8; Т5 5 → 10; и ещё 2')
  })

  it('ровно 5 правок — без «и ещё»', () => {
    const fixes = Array.from({ length: 5 }, (_, index) => ({ name: `Т${index + 1}`, was: 1, now: 3 }))
    expect(checkSummary(fixes)).not.toContain('и ещё')
  })

  it('название длиннее 40 символов обрезается до 40 и «…», ровно 40 — нет', () => {
    const forty = 'А'.repeat(40)
    expect(checkSummary([{ name: forty, was: 1, now: 3 }])).toBe(`Проверка ИИ исправила цены (1): ${forty} 1 → 3`)
    expect(checkSummary([{ name: `${forty}Б`, was: 1, now: 3 }])).toBe(`Проверка ИИ исправила цены (1): ${forty}… 1 → 3`)
  })
})

describe('checkNote', () => {
  it('«Проверка ИИ: было X, ИИ поставил Y — причина»', () => {
    const note = checkNote(0.33, 0.12, 'пластиковый, не стальной')
    expect(note).toBe('Проверка ИИ: было 0,33, ИИ поставил 0,12 — пластиковый, не стальной')
    expect(PRICE_CHECK_NOTE).toBe('Проверка ИИ: ')
    expect(note.startsWith(PRICE_CHECK_NOTE)).toBe(true)
    expect(checkNote(70, 20, 'дешевле')).toBe('Проверка ИИ: было 70, ИИ поставил 20 — дешевле')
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
