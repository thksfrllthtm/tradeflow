import { describe, expect, it, vi } from 'vitest'
import { GoodsCalculationResult, GoodsItemInput } from '@/shared/types/goods'
import { resultPriceActions } from './resultPriceActions'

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

  it('price edit keeps the ITS of the row', () => {
    const calculate = vi.fn(() => Promise.resolve())
    const actions = resultPriceActions({ items: [row('10', '0.5')], result: result('8'), previousBulkResult: null, setItems: vi.fn(), setResult: vi.fn(), setPreviousBulkResult: vi.fn(), calculate })

    actions.recalculateResultPrice(0, '12')

    expect(calculate).toHaveBeenCalledWith([{ pricePerPair: '12', itsUsdPerKg: '0.5' }], false)
  })
})
