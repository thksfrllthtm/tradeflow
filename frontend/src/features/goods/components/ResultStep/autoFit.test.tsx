// @vitest-environment jsdom
import { StrictMode } from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GoodsCalculationInput, GoodsCalculationResult, GoodsEstimate } from '@/shared/types/goods'
import { GoodsCalculator } from '../../calculator/GoodsCalculator'
import { goodsEstimatesApi } from '../../goodsEstimatesApi'
import { requestAutoFit, takeAutoFit } from '../../lib/autoFit'
import { emptyItem } from '../../lib/rowActions'
import { pricingApi } from '../../pricingApi'

// Автоподбор цен в только что созданной смете партии — вместе с калькулятором и настоящим подбором. Сеть подменена.
vi.mock('../../goodsEstimatesApi', () => ({ goodsEstimatesApi: { get: vi.fn(), patchDraft: vi.fn(), usdRate: vi.fn(), calculate: vi.fn() } }))
vi.mock('../../pricingApi', () => ({ pricingApi: { suggestPrices: vi.fn(), checkPrices: vi.fn(), priceHistory: vi.fn() } }))
vi.mock('../../agent/useAgentRows', () => ({ useAgentRows: () => ({ statuses: {}, refresh: () => undefined }) }))
vi.mock('../../agent/useAgentBatch', () => ({ useAgentBatch: () => ({ progress: null, start: () => undefined }) }))
vi.mock('../../hooks/useRowDecisions', () => ({ useRowDecisions: () => ({ refresh: () => undefined }) }))

const api = vi.mocked(goodsEstimatesApi)
const pricing = vi.mocked(pricingApi)
const summary = { id: 5, name: 'GL-61', client: '', assessmentDate: '2026-12-29', status: 'Черновик', createdAt: '2026-12-29T08:00:00Z', updatedAt: '2026-12-29T08:00:00Z' }
// Растаможка — 2,6 USD с каждого доллара цены (10 пар); без цены строка не рассчитана.
const calculated = (price: string) => ({
  usdKzt: '500',
  items: [{ code: '4015190000', pairs: '10', pricePerPair: price, dutyKzt: '', vatKzt: '', feeKzt: '', antiDumpingKzt: '', errors: price ? [] : ['Не указана цена'], warnings: [], excluded: false, status: price ? 'calculated' : 'error' }],
  totals: { totalCount: 1, calculatedCount: price ? 1 : 0, customsPaymentsKzt: price ? String(Number(price) * 1300) : '', dutyKzt: '', antiDumpingKzt: '', vatKzt: '', feeKzt: '', customsValueKzt: '', totalCostUsd: '', totalDeliveryUsd: '' },
}) as unknown as GoodsCalculationResult

async function open(price = '') {
  const items = [{ ...emptyItem('a', '0.3'), name: 'Перчатки', code: '4015190000', pricePerPair: price, sourcePricePerPair: price }]
  // Недостача 10–12 — не умолчание (35–45): видно, что подбор взял настройки этой сметы.
  const budget = { amount: '100', gapMin: '10', gapMax: '12', gapMode: 'under', priceDecimals: 4 }
  api.get.mockResolvedValue({ ...summary, input: { usdKzt: '500', items, resultTools: { budget } }, result: calculated(price) } as unknown as GoodsEstimate)
  // StrictMode — как на сайте: эффекты при монтировании выполняются дважды.
  render(<StrictMode><GoodsCalculator estimateId={5} ensureName={async () => true} headerSlot={null} /></StrictMode>)
  await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>('Касса растаможки, USD').value).toBe('100'))
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 200))

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  takeAutoFit(5)
  api.patchDraft.mockResolvedValue(summary)
  api.calculate.mockImplementation(async (input: GoodsCalculationInput) => calculated(String(input.items[0].pricePerPair ?? '')))
  pricing.suggestPrices.mockResolvedValue([{ id: 'p1', code: '4015190000', unitPrice: 5, reason: 'обычная цена' }])
  pricing.priceHistory.mockResolvedValue([])
  // В jsdom его нет, а ширину таблицы результата калькулятор меряет им.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('смета с признаком: подбор ИИ запускается сам и один раз, цены попадают в кассу', async () => {
  requestAutoFit(5)
  await open()
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Экспорт в Excel' }).disabled).toBe(false))
  await settle()
  expect(pricing.suggestPrices).toHaveBeenCalledTimes(1)
  // Касса 100, недостача 10–12.
  const paid = Number(api.calculate.mock.lastCall?.[0].items[0].pricePerPair) * 2.6
  expect(paid).toBeGreaterThanOrEqual(88)
  expect(paid).toBeLessThanOrEqual(90)
  expect(takeAutoFit(5)).toBe(false)
})

it('признак другой сметы — подбор не запускается', async () => {
  requestAutoFit(6)
  await open()
  await settle()
  expect(pricing.suggestPrices).not.toHaveBeenCalled()
  expect(api.calculate).not.toHaveBeenCalled()
  expect(takeAutoFit(6)).toBe(true)
})

it('цены уже есть — подбор не запускается, замену не спрашивает', async () => {
  requestAutoFit(5)
  await open('7.5')
  await settle()
  expect(pricing.suggestPrices).not.toHaveBeenCalled()
  expect(screen.queryByText(/Заменить текущие цены/)).toBeNull()
})
