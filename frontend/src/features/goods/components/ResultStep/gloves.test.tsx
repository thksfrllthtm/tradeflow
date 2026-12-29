// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { glovesApi } from '@/features/gloves/glovesApi'
import { GlovesBatch, GoodsEstimate } from '@/shared/types/goods'
import { GoodsCalculator } from '../../calculator/GoodsCalculator'
import { goodsEstimatesApi } from '../../goodsEstimatesApi'
import { emptyItem } from '../../lib/rowActions'

// «Документы партии» на шаге расчёта — вместе с калькулятором: реквизиты меняются без сброса результата. Сеть подменена.
vi.mock('../../goodsEstimatesApi', () => ({ goodsEstimatesApi: { get: vi.fn(), patchDraft: vi.fn(), usdRate: vi.fn() } }))
vi.mock('@/features/gloves/glovesApi', () => ({ glovesApi: { documents: vi.fn() } }))
vi.mock('../../agent/useAgentRows', () => ({ useAgentRows: () => ({ statuses: {}, refresh: () => undefined }) }))
vi.mock('../../agent/useAgentBatch', () => ({ useAgentBatch: () => ({ progress: null, start: () => undefined }) }))
vi.mock('../../hooks/useRowDecisions', () => ({ useRowDecisions: () => ({ refresh: () => undefined }) }))

const api = vi.mocked(goodsEstimatesApi)
const gloves: GlovesBatch = { number: 'GL-61', invoiceDate: '2026-12-29', wagon: '', brands: { a: 'HUALU' } }
const summary = { id: 5, name: 'GL-61', client: '', assessmentDate: '2026-12-29', status: 'Черновик', createdAt: '2026-12-29T08:00:00Z', updatedAt: '2026-12-29T08:00:00Z' }
const result = {
  usdKzt: '500',
  items: [{ code: '4015190000', pairs: '10', pricePerPair: '7.5', dutyKzt: '100.00', vatKzt: '160.00', feeKzt: '', antiDumpingKzt: '', errors: [], warnings: [], excluded: false, status: 'calculated' }],
  totals: { totalCount: 1, calculatedCount: 1, customsPaymentsKzt: '260.00', dutyKzt: '', antiDumpingKzt: '', vatKzt: '', feeKzt: '', customsValueKzt: '', totalCostUsd: '', totalDeliveryUsd: '' },
}

async function open(batch?: GlovesBatch) {
  const items = [{ ...emptyItem('a', '0.3'), name: 'Перчатки', code: '4015190000' }]
  api.get.mockResolvedValue({ ...summary, input: { usdKzt: '500', items, gloves: batch }, result } as unknown as GoodsEstimate)
  api.patchDraft.mockResolvedValue(summary)
  render(<GoodsCalculator estimateId={5} ensureName={async () => true} headerSlot={null} />)
  await screen.findByRole('button', { name: 'Экспорт в Excel' })
}

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  // В jsdom его нет, а ширину таблицы результата калькулятор меряет им.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('у обычной сметы кнопки «Документы партии» нет', async () => {
  await open()
  expect(screen.queryByRole('button', { name: 'Документы партии' })).toBeNull()
})

it('номер вагона из окна уходит в документы и сохраняется один, результат расчёта остаётся', async () => {
  vi.mocked(glovesApi.documents).mockResolvedValue({ pdf: 'missing' })
  await open(gloves)
  await userEvent.click(screen.getByRole('button', { name: 'Документы партии' }))
  expect(screen.getByLabelText<HTMLInputElement>('Номер инвойса').value).toBe('GL-61')
  expect(screen.getByLabelText<HTMLInputElement>('Дата инвойса').value).toBe('2026-12-29')
  await userEvent.type(screen.getByLabelText('Номер вагона'), '52011223')
  await userEvent.click(screen.getByRole('button', { name: 'Скачать' }))

  expect(await screen.findByText('PDF не создан: на этом сервере нет конвертера. Остальные файлы в архиве.')).toBeTruthy()
  const next = { ...gloves, wagon: '52011223' }
  const [body, fileName] = vi.mocked(glovesApi.documents).mock.calls[0]
  expect(fileName).toBe('GL-61.zip')
  expect(body).toMatchObject({ usdKzt: '500', gloves: next, items: [{ id: 'a', pricePerPair: '7.5' }] })
  expect(screen.getByRole('button', { name: 'Экспорт в Excel' })).toBeTruthy()
  // Автосохранение: только реквизиты, результат не трогается.
  await waitFor(() => expect(api.patchDraft).toHaveBeenCalled(), { timeout: 3000 })
  expect(api.patchDraft.mock.calls).toEqual([[5, { input: { gloves: next } }]])
})

it('конвертер не справился — другое уведомление', async () => {
  vi.mocked(glovesApi.documents).mockResolvedValue({ pdf: 'failed' })
  await open({ ...gloves, wagon: '52011223' })
  await userEvent.click(screen.getByRole('button', { name: 'Документы партии' }))
  await userEvent.click(screen.getByRole('button', { name: 'Скачать' }))
  expect(await screen.findByText('PDF не получился, попробуйте скачать ещё раз. Остальные файлы в архиве.')).toBeTruthy()
})
