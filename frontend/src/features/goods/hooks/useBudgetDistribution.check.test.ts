// @vitest-environment jsdom
import { useState } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BudgetSaved, GoodsCalculationResult, GoodsItemInput } from '@/shared/types/goods'
import { pricingApi, PriceGroupInput, SuggestedPrice } from '../pricingApi'
import { useBudgetDistribution } from './useBudgetDistribution'

// Проверка цен ИИ после подбора «По товарам» через хук: ИИ подставной, пробный расчёт — линейный.
vi.mock('../pricingApi', () => ({ pricingApi: { suggestPrices: vi.fn(), checkPrices: vi.fn(), priceHistory: vi.fn() } }))

const suggestPrices = vi.mocked(pricingApi.suggestPrices)
const checkPrices = vi.mocked(pricingApi.checkPrices)
const priceHistory = vi.mocked(pricingApi.priceHistory)

const PLASTIC = '3926909709'
const TOYS = '9503007000'
const RATE = 500
const FEE_USD = 50
const SHARE = 0.2

// Товары без цены: код, название, количество.
const goods: Array<[string, string, string]> = [[PLASTIC, 'Товар 1', '100'], [PLASTIC, 'Товар 2', '50'], [TOYS, 'Товар 3', '20'], [TOYS, 'Товар 4', '30']]
const itemsOf = (rows: typeof goods) => rows.map(([code, name, pairs], index) => ({ id: `r${index}`, code, name, pairs, pricePerPair: '' }) as unknown as GoodsItemInput)
const resultOf = (rows: typeof goods) => ({
  usdKzt: String(RATE),
  totals: { customsPaymentsKzt: '0', calculatedCount: rows.length, totalCount: rows.length },
  items: rows.map(([code, , pairs]) => ({ code, pairs, pricePerPair: '', status: 'calculated', excluded: false })),
}) as unknown as GoodsCalculationResult

// К оплате = сбор + доля × Σ цена × количество (USD), в тенге по курсу.
async function preview(items: GoodsItemInput[]) {
  const value = items.reduce((sum, item) => sum + (Number(item.pricePerPair) || 0) * Number((item as unknown as { pairs: string }).pairs), 0)
  return {
    usdKzt: String(RATE),
    totals: { customsPaymentsKzt: String((FEE_USD + SHARE * value) * RATE), calculatedCount: items.length, totalCount: items.length },
    items: items.map((item) => ({ pricePerPair: item.pricePerPair, status: 'calculated' })),
  } as unknown as GoodsCalculationResult
}

// Оценка ИИ: пластик 2 USD, игрушки 20 USD.
const weights = async (groups: PriceGroupInput[]): Promise<SuggestedPrice[]> =>
  groups.flatMap((group) => group.products.map((product) => ({ id: product.id, code: group.code, unitPrice: group.code === TOYS ? 20 : 2, reason: 'оценка ИИ' })))

const REASON = 'игрушки такого веса стоят дешевле'
// Проверка: цена «Товар 3» в 3,5 раза ниже подобранной, третий знак «…4» (на экране — вниз до центов).
function oneOutlier() {
  const fix = { raw: 0, shown: '' }
  checkPrices.mockImplementation(async (groups) => groups.flatMap((group) => group.products.filter((product) => product.name === 'Товар 3').map((product) => {
    const cents = Math.floor((product.unitPrice ?? 0) / 3.5 * 100)
    fix.raw = cents / 100 + 0.004
    fix.shown = String(cents / 100)
    return { id: product.id, code: group.code, unitPrice: fix.raw, reason: REASON }
  })))
  return fix
}

// Ответ проверки: цена ИИ по названию товара, причина — «причина <название>».
function checkAnswer(prices: Record<string, number>) {
  checkPrices.mockImplementation(async (groups) => groups.flatMap((group) => group.products.filter((product) => prices[product.name] !== undefined)
    .map((product) => ({ id: product.id, code: group.code, unitPrice: prices[product.name], reason: `причина ${product.name}` }))))
}

// Цена товара name, отправленная в call-й запрос проверки (подобранная цена на момент проверки).
const sentPrice = (call: number, name: string) =>
  checkPrices.mock.calls[call][0].flatMap((group) => group.products).find((product) => product.name === name)?.unitPrice ?? NaN

// Цена в подсказке: русский формат с запятой (цены подбора — до 2 знаков, у числа нет хвостовых нулей).
const ru = (value: number | string) => String(Number(value)).replace('.', ',')
const NO_OUTLIERS = 'Проверка ИИ: выбросов нет'

// Как калькулятор: то, что хук отдал в onSave, возвращается ему в saved (смета).
// ownPrices — своя цена строки в результате (по номеру строки), как введённая вручную.
function setup(rows = goods, initial?: BudgetSaved, ownPrices: Record<number, string> = {}, calculate = preview) {
  const apply = vi.fn<(items: GoodsItemInput[]) => void>()
  const onSave = vi.fn<(value: BudgetSaved | undefined) => void>()
  const result = resultOf(rows)
  Object.entries(ownPrices).forEach(([index, price]) => { result.items[Number(index)].pricePerPair = price })
  const hook = renderHook(() => {
    const [saved, setSaved] = useState(initial)
    return useBudgetDistribution({ estimateId: 1, unit: 'шт', result, items: itemsOf(rows), preview: calculate, apply, saved, onSave: (value) => { onSave(value); setSaved(value) } })
  })
  if (!initial) act(() => hook.result.current.setBudget('1000'))
  const run = (mode: 'ai' | 'math' = 'ai') => act(() => hook.result.current.run(mode))
  const savedChecks = () => onSave.mock.calls.map(([value]) => value?.check).filter(Boolean)
  return { hook, apply, onSave, run, savedChecks }
}

// Итог последнего apply в USD по той же формуле.
const totalUsd = (items: GoodsItemInput[]) => FEE_USD + SHARE * items.reduce((sum, item, index) => sum + Number(item.pricePerPair) * Number(goods[index][2]), 0)

beforeEach(() => {
  localStorage.clear()
  suggestPrices.mockReset().mockImplementation(weights)
  checkPrices.mockReset()
  priceHistory.mockReset().mockResolvedValue([])
})
afterEach(cleanup)

describe('useBudgetDistribution: проверка цен ИИ', () => {
  it('выброс исправлен: цена ИИ в строке, пояснение «Проверка ИИ: …», ответ сохранён в смете', async () => {
    const fix = oneOutlier()
    const { hook, apply, run, savedChecks } = setup()
    await run()

    expect(checkPrices).toHaveBeenCalledTimes(1)
    const asked = checkPrices.mock.calls[0][0].flatMap((group) => group.products)
    expect(asked.map((product) => product.name).sort()).toEqual(['Товар 1', 'Товар 2', 'Товар 3', 'Товар 4'])
    asked.forEach((product) => expect(product.unitPrice).toBeGreaterThan(0))

    expect(apply).toHaveBeenCalledTimes(1)
    const items = apply.mock.calls[0][0]
    expect(items[2].pricePerPair).toBe(fix.shown)
    expect(items[3].pricePerPair).not.toBe(fix.shown)
    const gap = 1000 - totalUsd(items)
    expect(gap).toBeGreaterThanOrEqual(35)
    expect(gap).toBeLessThanOrEqual(45)

    // «Было» — подобранная цена «Товар 3», отправленная на проверку; «стало» — цена в строке.
    const was = ru(sentPrice(0, 'Товар 3'))
    expect(was).toBe('70')
    expect(hook.result.current.notice).toBe(`Проверка ИИ исправила цены (1): Товар 3 ${was} → ${ru(fix.shown)}`)
    expect(hook.result.current.notice).toBe('Проверка ИИ исправила цены (1): Товар 3 70 → 20')
    const note = `Проверка ИИ: было ${was}, ИИ поставил ${ru(fix.shown)} — ${REASON}`
    expect(hook.result.current.notes[2]).toBe(note)
    expect(hook.result.current.notes[0]).toBe('оценка ИИ')
    expect(hook.result.current.explanations.find((item) => item.rows.includes(3))).toMatchObject({ price: fix.shown, reason: note })

    const check = savedChecks().at(-1)
    expect(check?.signature).toMatch(/^[0-9a-z]+-[0-9a-z]+$/)
    // base — подобранная цена «Товар 3», отправленная на проверку (цена ИИ без округления — price).
    expect(check?.prices).toEqual([{ key: expect.any(String), price: String(fix.raw), base: String(sentPrice(0, 'Товар 3')), reason: REASON }])
  })

  it('тот же состав товаров при той же кассе — проверка не повторяется, цены те же', async () => {
    const fix = oneOutlier()
    const { hook, apply, run } = setup()
    await run()
    await run()

    expect(checkPrices).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledTimes(2)
    expect(apply.mock.calls[1][0][2].pricePerPair).toBe(fix.shown)
    expect(apply.mock.calls[1][0].map((item) => item.pricePerPair)).toEqual(apply.mock.calls[0][0].map((item) => item.pricePerPair))
    expect(hook.result.current.notice).toBe(`Проверка ИИ исправила цены (1): Товар 3 ${ru(sentPrice(0, 'Товар 3'))} → ${ru(fix.shown)}`)
    expect(hook.result.current.notice).toBe('Проверка ИИ исправила цены (1): Товар 3 70 → 20')
  })

  it('тот же состав товаров при другой кассе — проверка не повторяется, правка в той же пропорции к новому уровню цен', async () => {
    const fix = oneOutlier()
    const { hook, apply, run } = setup()
    await run()
    const base = sentPrice(0, 'Товар 3')
    act(() => hook.result.current.setBudget('1200'))
    await run()

    expect(checkPrices).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledTimes(2)
    const items = apply.mock.calls[1][0]
    const gap = 1200 - totalUsd(items)
    expect(gap).toBeGreaterThanOrEqual(35)
    expect(gap).toBeLessThanOrEqual(45)
    const { notice, notes } = hook.result.current
    cleanup()

    // Подобранная цена «Товар 3» первого подбора при кассе 1200 — из отдельного запуска с той же кассой,
    // где проверка правок не вернула: подбор детерминирован, его первый подбор тот же, что во втором
    // запуске выше. Так не нужно угадывать, какой из пробных расчётов стал итогом подбора.
    checkPrices.mockResolvedValueOnce([])
    const reference = setup()
    act(() => reference.hook.result.current.setBudget('1200'))
    await reference.run()
    const level = sentPrice(1, 'Товар 3')
    expect(level).toBeGreaterThan(base)

    // Цена ИИ / подобранная на момент проверки — та же доля от новой подобранной цены, с шагом 0,01.
    const expected = Math.round(level * fix.raw / base * 100) / 100
    expect(Number(items[2].pricePerPair)).toBeCloseTo(expected, 9)
    expect(items[2].pricePerPair).not.toBe(fix.shown)

    // В подсказке и заметке — подобранная цена первого подбора при кассе 1200 и цена в строке.
    expect(notice).toBe(`Проверка ИИ исправила цены (1): Товар 3 ${ru(level)} → ${ru(items[2].pricePerPair)}`)
    expect(notes[2]).toBe(`Проверка ИИ: было ${ru(level)}, ИИ поставил ${ru(items[2].pricePerPair)} — ${REASON}`)
  })

  it.each([
    ['подобранная 0,05, ИИ 0,0165 → 0,02 (×2,5)', 0.05, 0.0165],
    ['подобранная 0,01, ИИ 0,003 → 0,01 (не меньше шага)', 0.01, 0.003],
  ])('порог ×3 — после округления до знаков подбора: %s — правка не применена', async (_title, picked, aiPrice) => {
    // «Товар 3» — один в своём коде, вес ИИ подобран так, чтобы при кассе 1000 его цена была picked
    // (уровень цен ≈ 5,05 на единицу веса: пластик 2 → ~10,1, игрушки 20 → ~101).
    const CHEAP = '3924100000'
    const rows: typeof goods = [[PLASTIC, 'Товар 1', '100'], [PLASTIC, 'Товар 2', '50'], [CHEAP, 'Товар 3', '20'], [TOYS, 'Товар 4', '30']]
    suggestPrices.mockImplementation(async (groups) => groups.flatMap((group) => group.products.map((product) => ({
      id: product.id, code: group.code, unitPrice: product.name === 'Товар 3' ? picked / 5.05 : group.code === TOYS ? 20 : 2, reason: 'оценка ИИ',
    }))))
    checkPrices.mockImplementation(async (groups) => groups.flatMap((group) => group.products.filter((product) => product.name === 'Товар 3')
      .map((product) => ({ id: product.id, code: group.code, unitPrice: aiPrice, reason: REASON }))))
    const { hook, apply, run, savedChecks } = setup(rows)
    await run()

    // До округления снижение не меньше ×3 — без округления правка прошла бы.
    expect(sentPrice(0, 'Товар 3')).toBe(picked)
    expect(picked / aiPrice).toBeGreaterThanOrEqual(3)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(Number(apply.mock.calls[0][0][2].pricePerPair)).toBe(picked)
    expect(hook.result.current.notice).toBe(NO_OUTLIERS)
    expect(Object.values(hook.result.current.notes).some((note) => note.startsWith('Проверка ИИ'))).toBe(false)
    expect(savedChecks().at(-1)?.prices).toEqual([])
  })

  it('с правкой в кассу не попасть (второй подбор — «нечего»): цены первого подбора, подсказка, ответ сохранён с правкой', async () => {
    // Снижение цены итог только уменьшает, поэтому «нечего» по минимальным ценам при линейном расчёте
    // не получить. Второй подбор «нечего» — когда с правкой итог не считается: строка «Товар 3»
    // с ценой ИИ 20 не рассчитана (как ошибка сервера в строке), первый подбор (70) считается.
    const failing = async (items: GoodsItemInput[]) => {
      const calculated = await preview(items)
      const broken = items.findIndex((item) => item.name === 'Товар 3' && item.pricePerPair === '20')
      if (broken < 0) return calculated
      calculated.items[broken] = { ...calculated.items[broken], status: 'error', errors: ['ставка не найдена'] }
      return { ...calculated, totals: { ...calculated.totals, calculatedCount: items.length - 1 } } as GoodsCalculationResult
    }
    // «Товар 3»: подобрано 70, ИИ 20 (снижение ×3,5).
    checkPrices.mockImplementation(async (groups) => groups.flatMap((group) => group.products.filter((product) => product.name === 'Товар 3')
      .map((product) => ({ id: product.id, code: group.code, unitPrice: 20, reason: 'дешевле' }))))
    const { hook, apply, run, savedChecks } = setup(goods, undefined, {}, failing)
    await run()

    const sent = Object.fromEntries(checkPrices.mock.calls[0][0].flatMap((group) => group.products).map((product) => [product.name, product.unitPrice]))
    expect(sent['Товар 3']).toBe(70)
    expect(hook.result.current.notice).toBe('Проверка ИИ: правки не применены — с ними в кассу не попасть')
    expect(hook.result.current.warning).toBe('')
    expect(apply).toHaveBeenCalledTimes(1)
    apply.mock.calls[0][0].forEach((item) => expect(Number(item.pricePerPair)).toBe(sent[String(item.name)]))
    expect(apply.mock.calls[0][0][2].pricePerPair).toBe('70')
    expect(Object.values(hook.result.current.notes).some((note) => note.startsWith('Проверка ИИ'))).toBe(false)
    expect(savedChecks().at(-1)?.prices).toEqual([{ key: `${TOYS}|товар 3`, price: '20', base: '70', reason: 'дешевле' }])
  })

  it.each([
    ['без base', undefined],
    ['base = 0', '0'],
  ])('сохранённая правка %s — пропущена, проверка не запрашивается', async (_title, base) => {
    const fix = oneOutlier()
    const first = setup()
    await first.run()
    const check = first.savedChecks().at(-1)
    if (!check) throw new Error('ответ проверки не сохранён')
    const firstPick = sentPrice(0, 'Товар 3')
    cleanup()

    const broken = { ...check, prices: check.prices.map(({ base: _base, ...rest }) => (base === undefined ? rest : { ...rest, base })) } as typeof check
    const { hook, apply, run } = setup(goods, { amount: '1000', gapMin: '35', gapMax: '45', gapMode: 'under', check: broken })
    await run()

    expect(checkPrices).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply.mock.calls[0][0][2].pricePerPair).not.toBe(fix.shown)
    expect(Number(apply.mock.calls[0][0][2].pricePerPair)).toBe(firstPick)
    expect(hook.result.current.notice).toBe(NO_OUTLIERS)
    expect(Object.values(hook.result.current.notes).some((note) => note.startsWith('Проверка ИИ'))).toBe(false)
  })

  it('товару с сохранённой правкой задана своя цена — правка не применяется и не считается', async () => {
    oneOutlier()
    const first = setup()
    await first.run()
    const check = first.savedChecks().at(-1)
    cleanup()

    // Своя цена у «Товар 3» не меняет состав запроса к ИИ: товары кода те же (у «Товар 4» цены нет),
    // поэтому подпись прежняя и сохранённый ответ находится.
    const { hook, apply, run } = setup(goods, { amount: '1000', gapMin: '35', gapMax: '45', gapMode: 'under', check }, { 2: '15' })
    await run()

    expect(suggestPrices).toHaveBeenCalledTimes(2)
    expect(checkPrices).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply.mock.calls[0][0][2].pricePerPair).toBe('15')
    expect(hook.result.current.notice).toBe(NO_OUTLIERS)
    expect(Object.values(hook.result.current.notes).some((note) => note.startsWith('Проверка ИИ'))).toBe(false)
    expect(hook.result.current.explanations.some((item) => item.reason.startsWith('Проверка ИИ'))).toBe(false)
  })

  it('оценка цен ИИ не удалась — сохранённые правки не применяются, проверки нет', async () => {
    const fix = oneOutlier()
    const first = setup()
    await first.run()
    const check = first.savedChecks().at(-1)
    cleanup()

    suggestPrices.mockRejectedValue(new Error('ИИ недоступен'))
    const { hook, apply, run } = setup(goods, { amount: '1000', gapMin: '35', gapMax: '45', gapMode: 'under', check })
    await run()

    expect(checkPrices).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply.mock.calls[0][0][2].pricePerPair).not.toBe(fix.shown)
    expect(hook.result.current.notice).toBe('Подбор по товарам недоступен (ИИ недоступен), цены подобраны обычным способом')
    expect(Object.values(hook.result.current.notes).some((note) => note.startsWith('Проверка ИИ'))).toBe(false)
  })

  it('ответ из сметы (saved.check) применяется без запроса проверки', async () => {
    const fix = oneOutlier()
    const first = setup()
    await first.run()
    const check = first.savedChecks().at(-1)
    cleanup()

    // Новый экран (после перезагрузки): память ответов ИИ пуста, проверка — только в смете.
    const { hook, apply, run } = setup(goods, { amount: '1000', gapMin: '35', gapMax: '45', gapMode: 'under', check })
    await run()

    expect(suggestPrices).toHaveBeenCalledTimes(2)
    expect(checkPrices).toHaveBeenCalledTimes(1)
    expect(apply.mock.calls[0][0][2].pricePerPair).toBe(fix.shown)
    expect(hook.result.current.notice).toBe('Проверка ИИ исправила цены (1): Товар 3 70 → 20')
    expect(hook.result.current.notes[2]).toBe(`Проверка ИИ: было 70, ИИ поставил 20 — ${REASON}`)
  })

  it('ошибка проверки: подсказка, цены первого подбора, ответ не сохранён — следующий подбор спрашивает снова', async () => {
    checkPrices.mockRejectedValue(new Error('ИИ недоступен'))
    const { hook, apply, run, savedChecks } = setup()
    await run()

    expect(hook.result.current.notice).toBe('Проверка цен ИИ не выполнена (ИИ недоступен), цены оставлены как подобраны')
    expect(apply).toHaveBeenCalledTimes(1)
    const items = apply.mock.calls[0][0]
    items.forEach((item) => expect(Number(item.pricePerPair)).toBeGreaterThan(0))
    const gap = 1000 - totalUsd(items)
    expect(gap).toBeGreaterThanOrEqual(35)
    expect(gap).toBeLessThanOrEqual(45)
    expect(Object.values(hook.result.current.notes).some((note) => note.startsWith('Проверка ИИ'))).toBe(false)
    expect(savedChecks()).toEqual([])

    await run()
    expect(checkPrices).toHaveBeenCalledTimes(2)
  })

  it('спорных цен больше половины — ни одна не применена, сохранён пустой список', async () => {
    // ИИ снижает в 4 раза 3 товара из 4.
    checkPrices.mockImplementation(async (groups) => groups.flatMap((group) => group.products.map((product) => ({ id: product.id, code: group.code, unitPrice: (product.unitPrice ?? 0) / 4, reason: 'дешевле' }))).slice(0, 3))
    const { hook, apply, run, savedChecks } = setup()
    await run()

    expect(hook.result.current.notice).toBe('Проверка ИИ: спорных цен больше половины — похоже, дело в размере кассы; цены оставлены как подобраны')
    const sent = Object.fromEntries(checkPrices.mock.calls[0][0].flatMap((group) => group.products).map((product) => [product.name, product.unitPrice]))
    // В строках — подобранные цены, отправленные на проверку.
    apply.mock.calls[0][0].forEach((item) => expect(Number(item.pricePerPair)).toBe(sent[String(item.name)]))
    expect(savedChecks().at(-1)?.prices).toEqual([])

    await run()
    expect(checkPrices).toHaveBeenCalledTimes(1)
  })

  it('новый ответ ИИ без правок — «выбросов нет», цены первого подбора, пометок проверки нет', async () => {
    checkPrices.mockResolvedValue([])
    const { hook, apply, run, savedChecks } = setup()
    await run()

    expect(checkPrices).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(hook.result.current.notice).toBe(NO_OUTLIERS)
    expect(hook.result.current.notes).toEqual({ 0: 'оценка ИИ', 1: 'оценка ИИ', 2: 'оценка ИИ', 3: 'оценка ИИ' })
    expect(savedChecks().at(-1)?.prices).toEqual([])

    // Повтор по сохранённому пустому ответу — без запроса, тоже «выбросов нет».
    await run()
    expect(checkPrices).toHaveBeenCalledTimes(1)
    expect(hook.result.current.notice).toBe(NO_OUTLIERS)
  })

  it('ИИ поднимает цену (70 → 185,5, ×2,65, как 0,3628 → 0,9604 у пользователя) — правка не применена, «выбросов нет», запрос проверки один', async () => {
    checkAnswer({ 'Товар 3': 185.5 })
    const { hook, apply, run, savedChecks } = setup()
    await run()

    expect(checkPrices).toHaveBeenCalledTimes(1)
    expect(sentPrice(0, 'Товар 3')).toBe(70)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply.mock.calls[0][0].map((item) => item.pricePerPair)).toEqual(['7', '7', '70', '70'])
    expect(hook.result.current.notice).toBe(NO_OUTLIERS)
    expect(Object.values(hook.result.current.notes).some((note) => note.startsWith('Проверка ИИ'))).toBe(false)
    expect(savedChecks().at(-1)?.prices).toEqual([])

    // Повтор — по сохранённому пустому ответу, без запроса и без подъёма.
    await run()
    expect(checkPrices).toHaveBeenCalledTimes(1)
    expect(apply.mock.calls[1][0].map((item) => item.pricePerPair)).toEqual(['7', '7', '70', '70'])
    expect(hook.result.current.notice).toBe(NO_OUTLIERS)
  })

  it.each([
    ['70 → 28 (×2,5)', 28],
    ['70 → 23,34 (×2,999)', 23.34],
  ])('снижение меньше ×3: %s — правка не применена', async (_title, aiPrice) => {
    checkAnswer({ 'Товар 3': aiPrice })
    const { hook, apply, run, savedChecks } = setup()
    await run()

    expect(sentPrice(0, 'Товар 3')).toBe(70)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply.mock.calls[0][0].map((item) => item.pricePerPair)).toEqual(['7', '7', '70', '70'])
    expect(hook.result.current.notice).toBe(NO_OUTLIERS)
    expect(hook.result.current.notes[2]).toBe('оценка ИИ')
    expect(savedChecks().at(-1)?.prices).toEqual([])
  })

  it.each([
    ['70 → 23,333 (×3, в строке 23,33)', 23.333, '23.33', '23,33'],
    ['70 → 17,5 (×4)', 17.5, '17.5', '17,5'],
  ])('снижение от ×3: %s — правка применена, строка зафиксирована ценой ИИ', async (_title, aiPrice, shown, shownRu) => {
    checkAnswer({ 'Товар 3': aiPrice })
    const { hook, apply, run, savedChecks } = setup()
    await run()

    expect(apply).toHaveBeenCalledTimes(1)
    const items = apply.mock.calls[0][0]
    expect(items[2].pricePerPair).toBe(shown)
    // Остальные товары подобраны заново: освободившаяся касса ушла в их цены.
    expect(Number(items[3].pricePerPair)).toBeGreaterThan(70)
    const gap = 1000 - totalUsd(items)
    expect(gap).toBeGreaterThanOrEqual(35)
    expect(gap).toBeLessThanOrEqual(45)
    expect(hook.result.current.notes[2]).toBe(`Проверка ИИ: было 70, ИИ поставил ${shownRu} — причина Товар 3`)
    expect(hook.result.current.notice).toBe(`Проверка ИИ исправила цены (1): Товар 3 70 → ${shownRu}`)
    expect(savedChecks().at(-1)?.prices).toEqual([{ key: `${TOYS}|товар 3`, price: String(aiPrice), base: '70', reason: 'причина Товар 3' }])
  })

  it('«Вернуть прежнюю цену» (rejectCheck): ключ товара в сохранённом ответе без повторов; повторный подбор — без правки и без запроса', async () => {
    const fix = oneOutlier()
    const { hook, apply, run, savedChecks } = setup()
    // До подбора ответа проверки нет — отменять нечего, в смете ничего не появляется.
    act(() => hook.result.current.rejectCheck(2))
    expect(savedChecks()).toEqual([])

    await run()
    expect(apply.mock.calls[0][0][2].pricePerPair).toBe(fix.shown)
    const answered = savedChecks().at(-1)
    expect(answered?.rejected).toBeUndefined()

    act(() => hook.result.current.rejectCheck(2))
    expect(savedChecks().at(-1)).toEqual({ ...answered, rejected: [`${TOYS}|товар 3`] })
    act(() => hook.result.current.rejectCheck(2))
    expect(savedChecks().at(-1)?.rejected).toEqual([`${TOYS}|товар 3`])
    // Сам подбор rejectCheck не запускает.
    expect(apply).toHaveBeenCalledTimes(1)

    await run()
    expect(checkPrices).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledTimes(2)
    expect(apply.mock.calls[1][0].map((item) => item.pricePerPair)).toEqual(['7', '7', '70', '70'])
    expect(hook.result.current.notice).toBe('Проверка ИИ: правок нет, отменено вами: 1')
    expect(hook.result.current.notes[2]).toBe('оценка ИИ')
    expect(savedChecks().at(-1)).toEqual({ ...answered, rejected: [`${TOYS}|товар 3`] })
  })

  it('две правки, одна отменена — вторая применяется по сохранённому ответу без запроса', async () => {
    checkAnswer({ 'Товар 1': 2, 'Товар 3': 20 })
    const { hook, apply, run } = setup()
    await run()
    expect(hook.result.current.notice).toBe('Проверка ИИ исправила цены (2): Товар 1 7 → 2; Товар 3 70 → 20')

    act(() => hook.result.current.rejectCheck(2))
    await run()

    expect(checkPrices).toHaveBeenCalledTimes(1)
    const items = apply.mock.calls[1][0]
    expect(items[0].pricePerPair).toBe('2')
    expect(items[2].pricePerPair).not.toBe('20')
    expect(Number(items[2].pricePerPair)).toBeGreaterThan(70)
    expect(hook.result.current.notice).toBe('Проверка ИИ исправила цены (1): Товар 1 7 → 2')
    expect(hook.result.current.notes[0]).toBe('Проверка ИИ: было 7, ИИ поставил 2 — причина Товар 1')
    expect(hook.result.current.notes[2]).toBe('оценка ИИ')
  })

  it('отменённый товар переживает смену состава: новый запрос проверки, товар не исправлен, rejected в новом ответе', async () => {
    oneOutlier()
    const first = setup()
    await first.run()
    act(() => first.hook.result.current.rejectCheck(2))
    const check = first.savedChecks().at(-1)
    cleanup()

    // Другое название «Товар 4» — другой состав товаров, другая подпись.
    const renamed: typeof goods = goods.map(([code, name, pairs]) => [code, name === 'Товар 4' ? 'Товар 4 синий' : name, pairs])
    const { hook, apply, run, savedChecks } = setup(renamed, { amount: '1000', gapMin: '35', gapMax: '45', gapMode: 'under', check })
    await run()

    expect(checkPrices).toHaveBeenCalledTimes(2)
    expect(sentPrice(1, 'Товар 3')).toBe(70)
    expect(apply.mock.calls[0][0].map((item) => item.pricePerPair)).toEqual(['7', '7', '70', '70'])
    expect(hook.result.current.notice).toBe('Проверка ИИ: правок нет, отменено вами: 1')
    const next = savedChecks().at(-1)
    expect(next?.signature).not.toBe(check?.signature)
    expect(next?.prices).toEqual([])
    expect(next?.rejected).toEqual([`${TOYS}|товар 3`])
  })

  it('отменённый товар не идёт в подсчёт «больше половины»: 3 правки из 4, одна отменена — 2 из 4 применены', async () => {
    checkAnswer({ 'Товар 1': 2, 'Товар 2': 2, 'Товар 3': 20 })
    // Без отмены — 3 из 4, больше половины: ни одна не применена.
    const plain = setup()
    await plain.run()
    expect(plain.hook.result.current.notice).toBe('Проверка ИИ: спорных цен больше половины — похоже, дело в размере кассы; цены оставлены как подобраны')
    cleanup()

    // Подпись другого состава: ответ запрашивается заново, отмена «Товар 3» осталась от прежнего состава.
    const rejected = [`${TOYS}|товар 3`]
    const { hook, apply, run, savedChecks } = setup(goods, { amount: '1000', gapMin: '35', gapMax: '45', gapMode: 'under', check: { signature: 'другой-состав', prices: [], rejected } })
    await run()

    expect(checkPrices).toHaveBeenCalledTimes(2)
    const items = apply.mock.calls[0][0]
    expect(items[0].pricePerPair).toBe('2')
    expect(items[1].pricePerPair).toBe('2')
    expect(items[2].pricePerPair).not.toBe('20')
    expect(hook.result.current.notice).toBe('Проверка ИИ исправила цены (2): Товар 1 7 → 2; Товар 2 7 → 2')
    expect(hook.result.current.notes[2]).toBe('оценка ИИ')
    const saved = savedChecks().at(-1)
    expect(saved?.prices.map((item) => item.key)).toEqual([`${PLASTIC}|товар 1`, `${PLASTIC}|товар 2`])
    expect(saved?.rejected).toEqual(rejected)
  })

  it('два товара — проверки нет', async () => {
    const { hook, apply, run } = setup(goods.slice(1, 3))
    await run()
    expect(apply).toHaveBeenCalledTimes(1)
    expect(checkPrices).not.toHaveBeenCalled()
    expect(hook.result.current.notice).toBe('')
  })

  it('математический подбор — ни оценки, ни проверки ИИ', async () => {
    const { hook, apply, run } = setup()
    await run('math')
    expect(apply).toHaveBeenCalledTimes(1)
    expect(suggestPrices).not.toHaveBeenCalled()
    expect(checkPrices).not.toHaveBeenCalled()
    expect(hook.result.current.notice).toBe('')
  })
})

describe('useBudgetDistribution: смета изменилась, пока шёл подбор', () => {
  it('результат сметы заменён во время подбора — цены не применяются, предупреждение', async () => {
    const apply = vi.fn<(items: GoodsItemInput[]) => void>()
    let answer = () => undefined as void
    const asked = new Promise<void>((resolve) => { answer = resolve })
    suggestPrices.mockImplementation(async (groups) => { await asked; return weights(groups) })
    checkPrices.mockResolvedValue([])
    const hook = renderHook(({ result }) => {
      const [saved, setSaved] = useState<BudgetSaved | undefined>()
      return useBudgetDistribution({ estimateId: 1, unit: 'шт', result, items: itemsOf(goods), preview, apply, saved, onSave: setSaved })
    }, { initialProps: { result: resultOf(goods) } })
    act(() => hook.result.current.setBudget('1000'))
    let running = Promise.resolve()
    act(() => { running = hook.result.current.run('ai') })
    // Сотрудник поправил смету — калькулятор пересчитал её: результат уже другой.
    hook.rerender({ result: resultOf(goods) })
    await act(async () => { answer(); await running })

    expect(suggestPrices).toHaveBeenCalledTimes(1)
    expect(apply).not.toHaveBeenCalled()
    expect(hook.result.current.warning).toContain('Смета изменилась')
    expect(hook.result.current.summary).toBeFalsy()
    expect(hook.result.current.running).toBeNull()
  })
})
