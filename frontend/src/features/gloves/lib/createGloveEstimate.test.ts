import { beforeEach, describe, expect, it, vi } from 'vitest'
import { goodsEstimatesApi } from '@/features/goods/goodsEstimatesApi'
import { lookupNomenclature } from '@/features/goods/lib/nomenclatureRates'
import { autoNetFor } from '@/features/goods/lib/netWeight'
import { GoodsCalculationResult } from '@/shared/types/goods'
import { buildGloveEstimate, createGloveEstimate, GloveEstimateRow, GloveForm } from './createGloveEstimate'

vi.mock('@/features/goods/goodsEstimatesApi', () => ({ goodsEstimatesApi: { usdRate: vi.fn(), create: vi.fn(), calculate: vi.fn(), patchDraft: vi.fn(), remove: vi.fn() } }))
vi.mock('@/features/goods/lib/nomenclatureRates', async (importOriginal) => ({ ...await importOriginal<object>(), lookupNomenclature: vi.fn() }))

const api = vi.mocked(goodsEstimatesApi)
const row = (extra: Partial<GloveEstimateRow> = {}): GloveEstimateRow => ({ model: '红玫瑰', name: 'Перчатки резиновые', code: '4015190000', brand: '', pairs: '112000', places: '280', pairsPerPlace: '400', grossKg: '10640', glovePhoto: '', packPhoto: '', ...extra })
const form: GloveForm = { number: ' GL-61 ', invoiceDate: '2026-12-29', cashUsd: '11000', deliveryUsd: '840', wagon: '' }
const rows = [row({ brand: ' HUALU ', glovePhoto: 'data:a', packPhoto: 'data:b' }), row({ packPhoto: 'data:c' }), row({ brand: '  ', model: ' ' })]

beforeEach(() => { vi.resetAllMocks() })

describe('buildGloveEstimate', () => {
  it('строки — как из Excel без колонки нетто: нетто пустое, упаковка места 0,3 кг; марки и модели в строке сметы нет', () => {
    const { items } = buildGloveEstimate(rows, form, null, '512.3')
    expect(items).toHaveLength(3)
    expect(items[0]).toMatchObject({
      name: 'Перчатки резиновые', supplierName: 'Перчатки резиновые', code: '4015190000', pairs: '112000', places: '280', pairsPerPlace: '400',
      grossKg: '10640', grossWeightUnit: 'kg', netKg: '', netWeightUnit: '', netSource: '', packageWeightKg: '0.3', pricePerPair: '',
    })
    expect(autoNetFor(items[0])).toBe(10556)
    for (const item of items) expect([item.brand, item.model]).toEqual([undefined, undefined])
    expect(new Set(items.map((item) => item.id)).size).toBe(3)
  })

  it('параметры: доставка, касса с 4 знаками и реквизиты партии с непустыми марками', () => {
    const { params, items } = buildGloveEstimate(rows, form, null, '512.3')
    expect(params).toMatchObject({ usdKzt: '512.3', deliveryMode: 'total', deliveryTotalUsd: '840', packageWeightKg: '0.3', mrp: '4325', feeMultiplier: '6' })
    expect(params.resultTools).toEqual({ budget: { amount: '11000', gapMin: '35', gapMax: '45', gapMode: 'under', priceDecimals: 4 } })
    expect(params.gloves).toEqual({ number: 'GL-61', invoiceDate: '2026-12-29', wagon: '', brands: { [items[0].id!]: 'HUALU' }, models: { [items[0].id!]: '红玫瑰', [items[1].id!]: '红玫瑰' } })
  })

  it('разобранный файл вагона сохраняется вместе с партией', () => {
    const wagon = { lines: [], total: { group: '', name: '', places: '1', pairs: '2', grossKg: '3' } }
    expect(buildGloveEstimate(rows, form, wagon, '512.3').params.gloves?.wagonTotals).toEqual(wagon)
  })

  it('фото: перчатка, затем упаковка, без пустых', () => {
    const { photos, items } = buildGloveEstimate(rows, form, null, '512.3')
    expect(photos).toEqual({ [items[0].id!]: ['data:a', 'data:b'], [items[1].id!]: ['data:c'] })
  })
})

describe('createGloveEstimate', () => {
  const result = { items: [], totals: {} } as unknown as GoodsCalculationResult
  const calls: string[] = []
  beforeEach(() => {
    calls.length = 0
    api.usdRate.mockImplementation(async () => { calls.push('курс'); return { currency: 'USD', rate: '512.3', date: '', source: '' } })
    vi.mocked(lookupNomenclature).mockResolvedValue({ byCode: new Map([['4015190000', { code: '4015190000', name: 'Прочие', tariffText: '', vatPercent: '16', duty: { type: 'percentage', percent: '5' } } as never]]), source: null })
    api.create.mockImplementation(async () => { calls.push('смета'); return { id: 7 } as never })
    api.calculate.mockImplementation(async () => { calls.push('расчёт'); return result })
    api.patchDraft.mockImplementation(async () => { calls.push('сохранение'); return {} as never })
  })

  it('курс → смета → расчёт → сохранение ввода, результата и фото', async () => {
    expect(await createGloveEstimate(rows, form, null)).toBe(7)
    expect(calls).toEqual(['курс', 'смета', 'расчёт', 'сохранение'])
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'GL-61', client: '' }))
    const [id, patch] = api.patchDraft.mock.calls[0]
    expect(id).toBe(7)
    expect(patch.input).toMatchObject({ usdKzt: '512.3', packageWeightKg: '0.3', gloves: { number: 'GL-61' } })
    // Код сверен с номенклатурой: у строки её название и ставки.
    expect((patch.input!.items as Record<string, unknown>[])[0]).toMatchObject({ standardName: 'Прочие', directorySnapshot: { rateSource: 'nomenclature' } })
    expect(patch.result).toBe(result)
    expect(Object.values(patch.photos!)).toEqual([['data:a', 'data:b'], ['data:c']])
    // Расчёт — с тем же курсом и без фото.
    const input = api.calculate.mock.calls[0][0]
    expect(input.usdKzt).toBe('512.3')
    expect(JSON.stringify(input)).not.toContain('data:')
  })

  it('большие фото уходят порциями', async () => {
    const big = 'data:' + 'A'.repeat(2_000_000)
    await createGloveEstimate([row({ glovePhoto: big }), row({ glovePhoto: big })], form, null)
    expect(api.patchDraft).toHaveBeenCalledTimes(2)
  })

  it('сохранение не удалось — созданная смета удаляется, наружу выходит исходная ошибка', async () => {
    api.patchDraft.mockRejectedValue(new Error('Нет связи'))
    api.remove.mockRejectedValue(new Error('Удаление не удалось'))
    await expect(createGloveEstimate(rows, form, null)).rejects.toThrow('Нет связи')
    expect(api.remove.mock.calls).toEqual([[7]])
  })

  it('курс не получен — смета не создаётся', async () => {
    api.usdRate.mockRejectedValue(new Error('Курс недоступен'))
    await expect(createGloveEstimate(rows, form, null)).rejects.toThrow('Курс недоступен')
    expect(api.create).not.toHaveBeenCalled()
  })
})
