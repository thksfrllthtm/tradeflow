// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { goodsEstimatesApi } from '@/features/goods/goodsEstimatesApi'
import { requestAutoFit } from '@/features/goods/lib/autoFit'
import { emptyItem } from '@/features/goods/lib/rowActions'
import { pricingApi, SuggestedPrice } from '@/features/goods/pricingApi'
import { BudgetSaved, GoodsCalculationInput, GoodsCalculationResult, GoodsEstimate } from '@/shared/types/goods'
import { User } from '@/shared/types/user'
import { GloveBatchPage } from './GloveBatchPage'
import { glovesApi } from './glovesApi'

// Сеть подменена: расчёт — простая формула, чтобы подбор цен шёл настоящий.
vi.mock('./glovesApi', async (original) => ({ ...await original<object>(), glovesApi: { files: vi.fn(), check: vi.fn(), documents: vi.fn() } }))
vi.mock('@/features/goods/goodsEstimatesApi', () => ({ goodsEstimatesApi: { get: vi.fn(), calculate: vi.fn(), patchDraft: vi.fn(), update: vi.fn() } }))
vi.mock('@/features/goods/pricingApi', () => ({ pricingApi: { suggestPrices: vi.fn(), priceHistory: vi.fn(), checkPrices: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const api = vi.mocked(goodsEstimatesApi)
const user: User = { id: 1, name: '', email: 'user@example.com', role: 'invoicer' }
const summary = { id: 7, name: 'GL-61', client: '', assessmentDate: '2026-12-30', status: '', createdAt: '2026-12-30T08:00:00Z', updatedAt: '2026-12-30T08:00:00Z' }

// К оплате = 20 % стоимости и доставки; курс 500.
function calculated(input: GoodsCalculationInput): GoodsCalculationResult {
  const delivery = Number(input.deliveryTotalUsd) || 0
  const rows = input.items.map((item) => {
    const price = Number(item.pricePerPair) || 0
    const cost = price * Number(item.pairs)
    const duty = price > 0 ? (cost + delivery / input.items.length) * 0.2 * 500 : 0
    return { ...item, costUsd: cost.toFixed(2), dutyKzt: duty.toFixed(2), vatKzt: '', feeKzt: '', antiDumpingKzt: '', status: price > 0 ? 'calculated' : 'review', errors: [], warnings: price > 0 ? [] : ['Укажите цену за единицу товара'] }
  })
  const sum = (field: 'costUsd' | 'dutyKzt') => rows.reduce((total, row) => total + Number(row[field]), 0).toFixed(2)
  return { usdKzt: '500', deliveryTotalUsd: input.deliveryTotalUsd, items: rows, totals: {
    totalCount: rows.length, calculatedCount: rows.filter((row) => row.status === 'calculated').length, totalCostUsd: sum('costUsd'), dutyKzt: sum('dutyKzt'), customsPaymentsKzt: sum('dutyKzt'), vatKzt: '0.00', feeKzt: '0.00', antiDumpingKzt: '',
  } } as unknown as GoodsCalculationResult
}

function estimate(price = ''): GoodsEstimate {
  const items = [{ ...emptyItem('a', '0.3'), name: 'Перчатки резиновые', code: '4015190000', pairs: '10000', places: '20', grossKg: '900' },
    { ...emptyItem('b', '0.3'), name: 'Перчатки кожаные', code: '4203291000', pairs: '5000', places: '10', grossKg: '700' }]
  const input = { usdKzt: '500', deliveryMode: 'total', deliveryTotalUsd: '840', items, gloves: { number: 'GL-61', invoiceDate: '2026-12-30', wagon: '', brands: { a: 'HUALU' }, models: { a: '红玫瑰', b: '电焊短款' } },
    resultTools: { budget: { amount: '2000', gapMin: '35', gapMax: '45', gapMode: 'under', priceDecimals: 4 } } } as unknown as GoodsCalculationInput
  return { ...summary, input, result: calculated({ ...input, items: items.map((item) => ({ ...item, pricePerPair: price })) }) }
}

async function open(loaded: GoodsEstimate) {
  api.get.mockResolvedValue(loaded)
  render(<StrictMode><GloveBatchPage user={user} batchId={7} onLogout={() => undefined} /></StrictMode>)
  await screen.findByRole('table')
}
const saved = () => api.patchDraft.mock.calls.map(([, patch]) => patch)
const prices = () => ['红玫瑰', '电焊短款'].map((model) => screen.getByLabelText<HTMLInputElement>(`Цена, USD, ${model}`).value)
const cash = () => screen.getByRole('region', { name: 'Остаток кассы' })
function withBudget(loaded: GoodsEstimate, patch: Partial<BudgetSaved>): GoodsEstimate {
  const tools = loaded.input.resultTools!
  return { ...loaded, input: { ...loaded.input, resultTools: { ...tools, budget: { ...tools.budget!, ...patch } } } }
}
// Ответ, который тест отдаёт сам: пока не отдан, запрос идёт.
function pending<T>() {
  let resolve!: (value: T) => void, reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  window.history.replaceState(null, '', '/gloves/7')
  api.calculate.mockImplementation(async (input) => calculated(input))
  api.patchDraft.mockResolvedValue(summary)
  api.update.mockResolvedValue(summary)
  vi.mocked(glovesApi.files).mockResolvedValue([{ kind: 'detail', name: '手套明细.xlsx', size: 1 }])
  vi.mocked(pricingApi.priceHistory).mockResolvedValue([])
  vi.mocked(pricingApi.suggestPrices).mockImplementation(async (groups) => groups.flatMap((group) => group.products.map((product, index) => ({ id: product.id, code: group.code, unitPrice: index + 1, reason: 'похожий товар' }))))
  vi.mocked(pricingApi.checkPrices).mockResolvedValue([])
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('новая партия: цены подбираются сами, остаток в норме, результат уходит на сервер', async () => {
  requestAutoFit(7)
  await open(estimate())
  expect(await screen.findByText('в норме · 35–45')).toBeTruthy()
  expect(pricingApi.suggestPrices).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('button', { name: 'Документы партии' })).toBeTruthy()
  expect(screen.getAllByRole('img', { name: 'Цена оценена ИИ' })).toHaveLength(2)
  await waitFor(() => expect(saved().some((patch) => patch.result && Number(patch.result.items[0].pricePerPair) > 0)).toBe(true), { timeout: 4000 })
})

it('без признака подбор не начинается; открытие ничего не сохраняет и не пересчитывает', async () => {
  await open(estimate())
  expect(screen.getByText('появится после подбора цен; норма — 35–45 USD')).toBeTruthy()
  expect((await screen.findByRole('link', { name: /手套明细/ })).getAttribute('href')).toBe('/api/gloves/batches/7/files/detail')
  expect(screen.getByText('не сохранён')).toBeTruthy()
  await new Promise((resolve) => setTimeout(resolve, 1700))
  expect(api.calculate).not.toHaveBeenCalled()
  expect(api.patchDraft).not.toHaveBeenCalled()
})

it('цена и доставка пересчитывают партию с ценами остальных строк; уход ждёт сохранения', async () => {
  await open(estimate('0.5'))
  const price = screen.getByLabelText('Цена, USD, 红玫瑰')
  await userEvent.clear(price)
  await userEvent.type(price, '0,7')
  await userEvent.tab()
  await waitFor(() => expect(api.calculate).toHaveBeenCalledTimes(1))
  expect(api.calculate.mock.calls[0][0].items.map((item) => item.pricePerPair)).toEqual(['0.7', '0.5'])
  const delivery = screen.getByLabelText('Доставка, USD')
  await userEvent.clear(delivery)
  await userEvent.type(delivery, '900')
  await userEvent.click(screen.getByRole('link', { name: 'Все партии' }))
  await waitFor(() => expect(window.location.pathname).toBe('/gloves'))
  const last = api.calculate.mock.calls[1][0]
  expect([last.deliveryTotalUsd, ...last.items.map((item) => item.pricePerPair)]).toEqual(['900', '0.7', '0.5'])
  const patch = saved().at(-1)!
  expect(patch.input?.deliveryTotalUsd).toBe('900')
  expect(patch.result?.deliveryTotalUsd).toBe('900')
})

it('реквизиты и марка — без пересчёта; номер переименовывает смету; документы — с ценами результата', async () => {
  vi.mocked(glovesApi.documents).mockResolvedValue({ pdf: 'missing' })
  await open(estimate('0.5'))
  await userEvent.clear(screen.getByLabelText('Номер инвойса'))
  await userEvent.click(screen.getByRole('button', { name: 'Документы партии' }))
  expect(screen.getByRole('alert').textContent).toBe('Укажите номер инвойса')
  await userEvent.type(screen.getByLabelText('Номер инвойса'), 'GL-62')
  await userEvent.clear(screen.getByLabelText('Марка, 红玫瑰'))
  await userEvent.type(screen.getByLabelText('Марка, 电焊短款'), 'XINDA')
  expect(api.update).toHaveBeenCalledWith(7, { name: 'GL-62', client: '', assessmentDate: '2026-12-30' })
  await userEvent.click(screen.getByRole('button', { name: 'Документы партии' }))
  expect(await screen.findByText('PDF не создан: на этом сервере нет конвертера. Остальные файлы в архиве.')).toBeTruthy()
  const [input, name] = vi.mocked(glovesApi.documents).mock.calls[0]
  expect(name).toBe('GL-62.zip')
  expect(input.gloves).toMatchObject({ number: 'GL-62', brands: { b: 'XINDA' } })
  expect(input.items.map((item) => item.pricePerPair)).toEqual(['0.5', '0.5'])
  expect(api.calculate).not.toHaveBeenCalled()
})

it('подобрать заново: подтверждение, прежние цены заменяются', async () => {
  const ask = vi.fn(() => true)
  vi.stubGlobal('confirm', ask)
  await open(estimate('0.5'))
  await userEvent.click(screen.getByRole('button', { name: 'Подобрать цены заново' }))
  expect(await screen.findByText('в норме · 35–45')).toBeTruthy()
  expect(ask).toHaveBeenCalledWith('Заменить текущие цены у 2 строк?')
  expect(api.calculate.mock.calls[0][0].items.map((item) => item.pricePerPair)).toEqual(['', ''])
})

it('повторный подбор не удался: прежние цены и остаток возвращаются и уходят на сервер вместо пустых', async () => {
  vi.stubGlobal('confirm', () => true)
  await open(estimate('0.5'))
  // Касса 2000 − (7500 + 840) × 20 % = 332.
  expect(cash().textContent).toContain('332,00')
  const trial = pending<GoodsCalculationResult>()
  api.calculate.mockImplementationOnce(async (input) => calculated(input)).mockImplementationOnce(() => trial.promise)
  await userEvent.click(screen.getByRole('button', { name: 'Подобрать цены заново' }))
  // Подбор идёт долго: автосохранение успевает отправить партию со сброшенными ценами.
  await waitFor(() => expect(saved().at(-1)?.result?.items.map((item) => item.pricePerPair)).toEqual(['', '']), { timeout: 4000 })
  expect(prices()).toEqual(['', ''])

  trial.reject(new Error('Нет связи'))
  expect(await screen.findByText(/Не удалось подобрать цены/)).toBeTruthy()
  await waitFor(() => expect(prices()).toEqual(['0,5', '0,5']))
  expect(cash().textContent).toContain('332,00')
  await waitFor(() => expect(saved().filter((patch) => patch.result).at(-1)?.result?.items.map((item) => item.pricePerPair)).toEqual(['0.5', '0.5']), { timeout: 4000 })
  expect(pricingApi.suggestPrices).not.toHaveBeenCalled()
}, 10000)

it('повторный подбор: в кассу не попасть — прежние цены остаются', async () => {
  vi.stubGlobal('confirm', () => true)
  // Одна доставка даёт 168 USD растаможки — больше кассы.
  await open(withBudget(estimate('0.5'), { amount: '100' }))
  await userEvent.click(screen.getByRole('button', { name: 'Подобрать цены заново' }))
  await waitFor(() => expect(pricingApi.suggestPrices).toHaveBeenCalledTimes(1))
  expect(await screen.findByRole('button', { name: 'Подобрать цены заново' })).toBeTruthy()
  await waitFor(() => expect(prices()).toEqual(['0,5', '0,5']))
  expect(cash().textContent).toContain('перерасход')
  expect(screen.getByText(/^Даже при минимальных ценах/)).toBeTruthy()
})

it('норма остатка в смете неверна: подбор недоступен, цены не сбрасываются', async () => {
  const ask = vi.fn(() => true)
  vi.stubGlobal('confirm', ask)
  await open(withBudget(estimate('0.5'), { gapMin: '50', gapMax: '45' }))
  const again = screen.getByRole<HTMLButtonElement>('button', { name: 'Подобрать цены заново' })
  expect(again.disabled).toBe(true)
  expect(screen.getByText('В смете неверно задана норма остатка кассы — исправьте её на странице сметы')).toBeTruthy()
  await userEvent.click(again)
  expect(ask).not.toHaveBeenCalled()
  expect(api.calculate).not.toHaveBeenCalled()
  expect(prices()).toEqual(['0,5', '0,5'])
})

it('уход во время подбора: «Отмена» — остаёмся, подбор заканчивается', async () => {
  const ask = vi.fn(() => false)
  vi.stubGlobal('confirm', ask)
  const answer = pending<SuggestedPrice[]>()
  vi.mocked(pricingApi.suggestPrices).mockReturnValue(answer.promise)
  await open(estimate())
  await userEvent.click(screen.getByRole('button', { name: 'Подобрать цены' }))
  await waitFor(() => expect(pricingApi.suggestPrices).toHaveBeenCalledTimes(1))
  await userEvent.click(screen.getByRole('link', { name: 'Все партии' }))
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1))
  expect(ask).toHaveBeenCalledWith('Идёт подбор цен. Уйти?')
  answer.resolve([{ id: 'p1', code: '4015190000', unitPrice: 1, reason: '' }, { id: 'p2', code: '4203291000', unitPrice: 1, reason: '' }])
  expect(await screen.findByText('в норме · 35–45')).toBeTruthy()
  expect(window.location.pathname).toBe('/gloves/7')
})

it('уход во время подбора: «Уйти» — переход выполняется, не дожидаясь подбора', async () => {
  const ask = vi.fn(() => true)
  vi.stubGlobal('confirm', ask)
  vi.mocked(pricingApi.suggestPrices).mockReturnValue(pending<SuggestedPrice[]>().promise)
  await open(estimate())
  await userEvent.click(screen.getByRole('button', { name: 'Подобрать цены' }))
  await waitFor(() => expect(pricingApi.suggestPrices).toHaveBeenCalledTimes(1))
  await userEvent.click(screen.getByRole('link', { name: 'Все партии' }))
  await waitFor(() => expect(window.location.pathname).toBe('/gloves'))
  expect(ask.mock.calls).toEqual([['Идёт подбор цен. Уйти?']])
})

it('рассчитаны не все строки: вместо остатка кассы — «итог неполный»', async () => {
  const loaded = estimate()
  const result = calculated({ ...loaded.input, items: loaded.input.items.map((item, index) => ({ ...item, pricePerPair: index === 0 ? '0.5' : '' })) })
  expect([result.totals.calculatedCount, result.totals.totalCount]).toEqual([1, 2])
  await open({ ...loaded, result })
  expect(within(cash()).getByText('—')).toBeTruthy()
  expect(within(cash()).getByText('итог неполный: рассчитаны не все строки')).toBeTruthy()
  expect(within(cash()).queryByText('USD')).toBeNull()
})

it('сохранённая доставка не та, с которой посчитан результат: партия один раз пересчитывается при открытии', async () => {
  const loaded = estimate('0.5')
  api.get.mockResolvedValue({ ...loaded, input: { ...loaded.input, deliveryTotalUsd: '900' } })
  // Без StrictMode: он выполняет эффект открытия дважды, а здесь считаются запросы.
  render(<GloveBatchPage user={user} batchId={7} onLogout={() => undefined} />)
  await waitFor(() => expect(saved().at(-1)?.result?.deliveryTotalUsd).toBe('900'), { timeout: 4000 })
  expect(api.calculate).toHaveBeenCalledTimes(1)
  const [input] = api.calculate.mock.calls[0]
  expect([input.deliveryTotalUsd, ...input.items.map((item) => item.pricePerPair)]).toEqual(['900', '0.5', '0.5'])
  // 2000 − (7500 + 900) × 20 % = 320.
  expect(cash().textContent).toContain('320,00')
})

it('пересчёт с новой доставкой упал: документы не выгружаются, повторный выход из поля пересчитывает снова', async () => {
  vi.mocked(glovesApi.documents).mockResolvedValue({ pdf: 'ok' })
  await open(estimate('0.5'))
  api.calculate.mockRejectedValueOnce(new Error('Нет связи'))
  const delivery = screen.getByLabelText('Доставка, USD')
  await userEvent.clear(delivery)
  await userEvent.type(delivery, '900')
  await userEvent.tab()
  const download = screen.getByRole<HTMLButtonElement>('button', { name: 'Документы партии' })
  await waitFor(() => { expect(api.calculate).toHaveBeenCalledTimes(1); expect(download.disabled).toBe(false) })
  await userEvent.click(download)
  expect(await screen.findByText('Доставка изменена, а суммы не пересчитаны — выйдите из поля доставки')).toBeTruthy()
  expect(glovesApi.documents).not.toHaveBeenCalled()

  await userEvent.click(delivery)
  await userEvent.tab()
  await waitFor(() => expect(cash().textContent).toContain('320,00'))
  expect(api.calculate.mock.calls.map(([input]) => input.deliveryTotalUsd)).toEqual(['900', '900'])
  await userEvent.click(download)
  await waitFor(() => expect(glovesApi.documents).toHaveBeenCalledTimes(1))
  expect(vi.mocked(glovesApi.documents).mock.calls[0][0].deliveryTotalUsd).toBe('900')
})

it('обычная смета и несуществующая партия', async () => {
  const { gloves: _gloves, ...input } = estimate().input
  api.get.mockResolvedValueOnce({ ...summary, input })
  render(<GloveBatchPage user={user} batchId={7} onLogout={() => undefined} />)
  expect((await screen.findByRole('link', { name: 'Открыть смету' })).getAttribute('href')).toBe('/estimates/goods/7')
  cleanup()
  api.get.mockRejectedValueOnce(Object.assign(new Error('нет'), { status: 404 }))
  render(<GloveBatchPage user={user} batchId={7} onLogout={() => undefined} />)
  expect(await screen.findByText('Партия не найдена')).toBeTruthy()
})
