// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { goodsEstimatesApi } from '@/features/goods/goodsEstimatesApi'
import { User } from '@/shared/types/user'
import { GloveBatchSummary, glovesApi } from './glovesApi'
import { GlovesPage } from './GlovesPage'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./glovesApi', () => ({ glovesApi: { batches: vi.fn() } }))
vi.mock('@/features/goods/goodsEstimatesApi', () => ({ goodsEstimatesApi: { remove: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const user: User = { id: 1, name: '', email: 'user@example.com', role: 'invoicer' }
const batch = (extra: Partial<GloveBatchSummary>): GloveBatchSummary => ({
  id: 12, number: 'GL-61', invoiceDate: '2026-12-30', wagon: '', places: '1452', pairs: '712800', totalCostUsd: '34745.92',
  customsPaymentsKzt: '480000.00', usdKzt: '500', cashUsd: '1000', gapMin: '35', gapMax: '45', updatedAt: '', ...extra,
})
const open = async (list: GloveBatchSummary[]) => {
  vi.mocked(glovesApi.batches).mockResolvedValue(list)
  render(<GlovesPage user={user} onLogout={() => undefined} />)
  await waitFor(() => expect(screen.queryByText('Загружаем…')).toBeNull())
}
const row = (number: string) => within(screen.getByRole('link', { name: number }).closest('tr')!)

beforeEach(() => { vi.resetAllMocks(); window.history.replaceState(null, '', '/gloves') })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('список: числа, остаток кассы со статусом, партия без цен; сотрудник — только у администратора', async () => {
  await open([batch({}), batch({ id: 11, number: 'GL-60', customsPaymentsKzt: '470000' }), batch({ id: 10, number: 'GL-59', totalCostUsd: '', customsPaymentsKzt: '' })])
  expect(screen.getByText('3 партии')).toBeTruthy()
  expect(row('GL-61').getAllByRole('cell').slice(0, 9).map((cell) => cell.textContent)).toEqual(['GL-61', '30.12.2026', '—', '1 452', '712 800', '34 745,92', '480 000,00', '1 000', '40,00'])
  expect(row('GL-60').getByText('выше нормы')).toBeTruthy()
  expect(row('GL-59').getByText('цены не подобраны')).toBeTruthy()
  expect(screen.queryByRole('columnheader', { name: 'Сотрудник' })).toBeNull()
})

it('партия с неполным итогом: вместо остатка кассы — метка', async () => {
  await open([batch({ incomplete: true }), batch({ id: 11, number: 'GL-60' })])
  expect(row('GL-61').getAllByRole('cell')[8].textContent).toBe('итог неполный')
  expect(row('GL-60').getAllByRole('cell')[8].textContent).toBe('40,00')
})

it('щелчок по строке открывает партию', async () => {
  await open([batch({ ownerName: 'Айгерим' })])
  await userEvent.click(row('GL-61').getByText('Айгерим'))
  expect(window.location.pathname).toBe('/gloves/12')
})

it('удаление: после подтверждения строка исчезает; пустой список ведёт на новую партию', async () => {
  vi.stubGlobal('confirm', () => true)
  vi.mocked(goodsEstimatesApi.remove).mockResolvedValue()
  await open([batch({})])
  await userEvent.click(screen.getByRole('button', { name: 'Действия с партией' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Удалить' }))
  expect(await screen.findByText('Партий пока нет')).toBeTruthy()
  expect(goodsEstimatesApi.remove).toHaveBeenCalledWith(12)
  await userEvent.click(screen.getByRole('button', { name: 'Новая партия' }))
  expect(window.location.pathname).toBe('/gloves/new')
})
