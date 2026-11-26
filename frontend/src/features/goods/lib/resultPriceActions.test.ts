import { describe, expect, it, vi } from 'vitest'
import { GoodsCalculationResult, GoodsItemInput, GoodsParams } from '@/shared/types/goods'
import { ensureItemIds, normalizeParams } from './draftStorage'
import { rememberPrices, resultPriceActions, withoutInvoicePrices, withRememberedPrices } from './resultPriceActions'

const row = (pricePerPair: string, itsUsdPerKg?: string) => ({ pricePerPair, itsUsdPerKg }) as GoodsItemInput
const result = (...prices: string[]) => ({ items: prices.map((pricePerPair) => ({ pricePerPair, pairPrice: '' })) }) as unknown as GoodsCalculationResult

describe('resultPriceActions', () => {
  it('writes the edited ITS into the estimate row and recalculates with it', () => {
    let items = [row('10', '0.5'), row('20')]
    const setItems = vi.fn((update: (current: GoodsItemInput[]) => GoodsItemInput[]) => { items = update(items) })
    const calculate = vi.fn(() => Promise.resolve())
    const actions = resultPriceActions({ items, result: result('8', '9'), previousBulkResult: null, setItems: setItems as never, setResult: vi.fn(), setPreviousBulkResult: vi.fn(), calculate })

    actions.recalculateResultPrice(1, '0.65', 'itsUsdPerKg')

    expect(items.map((item) => item.itsUsdPerKg)).toEqual(['0.5', '0.65'])
    // В пересчёт — ИТС строки и цены текущего результата.
    expect(calculate).toHaveBeenCalledWith([{ pricePerPair: '8', itsUsdPerKg: '0.5' }, { pricePerPair: '9', itsUsdPerKg: '0.65' }], false)
  })

  it('«ИТС на все» ставит ИТС всем строкам и пересчитывает с ценами результата', () => {
    let items = [row('10', '0.5'), row('20')]
    const setItems = vi.fn((update: (current: GoodsItemInput[]) => GoodsItemInput[]) => { items = update(items) })
    const calculate = vi.fn(() => Promise.resolve())
    const actions = resultPriceActions({ items, result: result('8', '9'), previousBulkResult: null, setItems: setItems as never, setResult: vi.fn(), setPreviousBulkResult: vi.fn(), calculate })

    actions.applyItsToAll('1.2')

    expect(items.map((item) => item.itsUsdPerKg)).toEqual(['1.2', '1.2'])
    expect(calculate).toHaveBeenCalledWith([{ pricePerPair: '8', itsUsdPerKg: '1.2' }, { pricePerPair: '9', itsUsdPerKg: '1.2' }], false)
  })

  it('price edit keeps the ITS of the row', () => {
    const calculate = vi.fn(() => Promise.resolve())
    const actions = resultPriceActions({ items: [row('10', '0.5')], result: result('8'), previousBulkResult: null, setItems: vi.fn(), setResult: vi.fn(), setPreviousBulkResult: vi.fn(), calculate })

    actions.recalculateResultPrice(0, '12')

    expect(calculate).toHaveBeenCalledWith([{ pricePerPair: '12', itsUsdPerKg: '0.5' }], false)
  })
})

describe('цены по инвойсу на время ИТП и ИТС', () => {
  const withId = (id: string, pricePerPair: string) => ({ id, pricePerPair, sourcePricePerPair: '10' }) as GoodsItemInput

  it('подобранные под кассу цены возвращаются после ИТП, хотя в результате ИТП цен нет', () => {
    const items = [withId('a', '10'), withId('b', '')]
    // Цены текущего результата по инвойсу: строка a — из Excel, строка b — подбор под кассу.
    const invoice = resultPriceActions({ items, result: result('10', '7.5'), previousBulkResult: null, setItems: vi.fn(), setResult: vi.fn(), setPreviousBulkResult: vi.fn(), calculate: vi.fn() })
    const saved = rememberPrices(items, invoice.withResultPrices(items))
    // По ИТП сервер очищает цены в результате: без запомненных цен вернулись бы цены строк сметы.
    const itp = resultPriceActions({ items, result: result('', ''), previousBulkResult: null, setItems: vi.fn(), setResult: vi.fn(), setPreviousBulkResult: vi.fn(), calculate: vi.fn() })
    expect(itp.withResultPrices(items).map((item) => item.pricePerPair)).toEqual(['10', ''])
    expect(itp.withResultPrices(withRememberedPrices(items, saved)).map((item) => item.pricePerPair)).toEqual(['10', '7.5'])
  })

  it('цена строки, изменённая после перехода, не заменяется запомненной; без запомненных строки как есть', () => {
    const items = [withId('a', '10'), withId('b', '')]
    const saved = rememberPrices(items, [withId('a', '12'), withId('b', '7.5')])
    const edited = [withId('a', '11'), withId('b', '')]
    expect(withRememberedPrices(edited, saved).map((item) => item.pricePerPair)).toEqual(['11', '7.5'])
    expect(withRememberedPrices(edited, undefined)).toBe(edited)
  })
})

describe('цены по инвойсу в смете: открыли смету по ИТП и вернулись «По инвойсу»', () => {
  it('после загрузки с сервера возвращаются и подбор, и ручная правка', () => {
    // До перехода: строка a — правка 12 (в Excel 10), строка b — подбор 7.5 (в Excel цены нет).
    const items = [{ id: 'a', pricePerPair: '12', sourcePricePerPair: '10' }, { id: 'b', pricePerPair: '', sourcePricePerPair: '' }] as GoodsItemInput[]
    const params = normalizeParams({ customsValueMode: 'itp', resultTools: { invoicePrices: rememberPrices(items, [{ ...items[0] }, { ...items[1], pricePerPair: '7.5' }]) } })
    // Смета сохранена и открыта заново: строки — с ценами из Excel (ensureItemIds), результат ИТП — без цен.
    const stored = JSON.parse(JSON.stringify({ params, items })) as { params: GoodsParams; items: GoodsItemInput[] }
    const loadedItems = ensureItemIds(stored.items)
    const loadedParams = normalizeParams(stored.params)
    expect(loadedItems.map((item) => item.pricePerPair)).toEqual(['10', ''])
    const itp = resultPriceActions({ items: loadedItems, result: result('', ''), previousBulkResult: null, setItems: vi.fn(), setResult: vi.fn(), setPreviousBulkResult: vi.fn(), calculate: vi.fn() })
    expect(itp.withResultPrices(withRememberedPrices(loadedItems, loadedParams.resultTools?.invoicePrices)).map((item) => item.pricePerPair)).toEqual(['12', '7.5'])
  })
})

describe('запомненные цены в общем пути пересчёта', () => {
  const items = [{ id: 'a', pricePerPair: '10', sourcePricePerPair: '10' }, { id: 'b', pricePerPair: '', sourcePricePerPair: '' }] as GoodsItemInput[]
  // Подбор под кассу поставил строке b цену 7.5, потом смету перевели «По ИТП».
  const invoicePrices = rememberPrices(items, [items[0], { ...items[1], pricePerPair: '7.5' }])
  const withMode = (value: GoodsCalculationResult, customsValueMode: 'itp' | 'invoice') => ({ ...value, customsValueMode }) as GoodsCalculationResult
  const actions = (value: GoodsCalculationResult) => {
    const calculate = vi.fn(() => Promise.resolve())
    return { calculate, ...resultPriceActions({ items, result: value, invoicePrices, previousBulkResult: null, setItems: vi.fn(), setResult: vi.fn(), setPreviousBulkResult: vi.fn(), calculate }) }
  }

  it('возвратный расчёт «По инвойсу» прерван или упал (результат ещё по ИТП) — правка, галочка и подбор берут подобранные цены', () => {
    const stale = actions(withMode(result('', ''), 'itp'))
    stale.recalculateResultPrice(0, '15')
    expect(stale.calculate).toHaveBeenLastCalledWith([expect.objectContaining({ pricePerPair: '15' }), expect.objectContaining({ pricePerPair: '7.5' })], false)
    stale.setResultIncluded(0, false)
    expect(stale.calculate).toHaveBeenLastCalledWith([expect.objectContaining({ pricePerPair: '10', excluded: true }), expect.objectContaining({ pricePerPair: '7.5' })], false)
    stale.chooseAntiDumping(1, 'none')
    expect(stale.calculate).toHaveBeenLastCalledWith([expect.objectContaining({ pricePerPair: '10' }), expect.objectContaining({ pricePerPair: '7.5', antiDumpingChoice: 'none' })], false)
  })

  it('результат по инвойсу — устаревшие запомненные цены не подставляются (цену строки стёрли)', () => {
    expect(actions(withMode(result('10', ''), 'invoice')).withResultPrices(items).map((item) => item.pricePerPair)).toEqual(['10', ''])
  })

  it('после успешного расчёта в режиме с ценами запомненные цены убираются из сметы', () => {
    const params = { customsValueMode: 'invoice', resultTools: { budget: { amount: '1000', gapMin: '35', gapMax: '45', gapMode: 'under' }, invoicePrices } } as GoodsParams
    const cleared = withoutInvoicePrices(params)
    expect(cleared.resultTools?.invoicePrices).toBeUndefined()
    expect(cleared.resultTools?.budget?.amount).toBe('1000')
    expect(withoutInvoicePrices(cleared)).toBe(cleared)
  })
})
