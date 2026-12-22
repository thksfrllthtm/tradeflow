// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GoodsEstimateSummary } from '@/shared/types/goods'
import { User } from '@/shared/types/user'
import { goodsEstimatesApi } from './goodsEstimatesApi'
import { GoodsEstimatesPage } from './GoodsEstimatesPage'

// Обязательное название сметы перед загрузкой файла. Вместо расчёта — кнопка, которая спрашивает название, как загрузка.
const answered = vi.fn()
vi.mock('./goodsEstimatesApi', () => ({ goodsEstimatesApi: { list: vi.fn(), get: vi.fn(), update: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))
vi.mock('./calculator/GoodsCalculator', () => ({
  GoodsCalculator: ({ headerSlot, ensureName }: { headerSlot: React.ReactNode; ensureName: (fileName: string, action: string) => Promise<boolean> }) => <>
    {headerSlot}
    <button type="button" onClick={() => void ensureName('товары.xlsx', 'Сохранить и загрузить').then(answered)}>Файл</button>
  </>,
}))

const api = vi.mocked(goodsEstimatesApi)
const user: User = { id: 1, name: 'Ли', email: 'li@example.com', role: 'invoicer' }
const estimate = (id: number, name: string): GoodsEstimateSummary => ({ id, name, client: 'ИП Ахметов', assessmentDate: '2026-12-22', status: 'draft', createdAt: '2026-12-22T08:00:00Z', updatedAt: '2026-12-22T08:00:00Z' })
const page = (estimateId: number) => <GoodsEstimatesPage user={user} estimateId={estimateId} onLogout={() => undefined} />
const dialog = () => screen.queryByRole('dialog', { name: 'Название сметы' })
const save = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Сохранить и загрузить' })

beforeEach(() => {
  vi.resetAllMocks()
  api.list.mockResolvedValue([estimate(1, 'Смета товаров · 2026-12-22'), estimate(2, 'Смета товаров'), estimate(3, 'Инвойс 5')])
  api.update.mockImplementation(async (id, input) => ({ ...estimate(id, input.name), ...input }))
})
afterEach(cleanup)

async function openDialog() {
  const view = render(page(1))
  await userEvent.click(await screen.findByRole('button', { name: 'Файл' }))
  expect(dialog()?.textContent).toContain('товары.xlsx')
  return view
}

describe('название сметы перед загрузкой файла', () => {
  it('пустое и стандартное название не отправить', async () => {
    await openDialog()
    const field = screen.getByLabelText<HTMLInputElement>('Название')
    expect(document.activeElement).toBe(field)
    expect(field.value).toBe('')
    for (const text of ['   ', 'Смета товаров']) {
      await userEvent.clear(field)
      await userEvent.type(field, `${text}{Enter}`)
      expect(save().disabled).toBe(true)
    }
    expect(api.update).not.toHaveBeenCalled()
    expect(answered).not.toHaveBeenCalled()
  })

  it('Enter сохраняет название с клиентом и датой сметы, потом разрешает загрузку; второй раз не спрашивает', async () => {
    await openDialog()
    await userEvent.keyboard(' Инвойс 357-49 {Enter}')
    await waitFor(() => expect(answered).toHaveBeenCalledWith(true))
    expect(api.update.mock.calls).toEqual([[1, { name: 'Инвойс 357-49', client: 'ИП Ахметов', assessmentDate: '2026-12-22' }]])
    expect(dialog()).toBeNull()
    expect(screen.getByRole('heading', { name: 'Инвойс 357-49' })).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Файл' }))
    expect(dialog()).toBeNull()
    expect(answered.mock.calls).toEqual([[true], [true]])
  })

  it('«Отмена» и Esc — файл не загружается, смета не меняется', async () => {
    await openDialog()
    await userEvent.click(screen.getByRole('button', { name: 'Отмена' }))
    await userEvent.click(screen.getByRole('button', { name: 'Файл' }))
    await userEvent.keyboard('Инвойс{Escape}')
    await waitFor(() => expect(answered.mock.calls).toEqual([[false], [false]]))
    expect(dialog()).toBeNull()
    expect(api.update).not.toHaveBeenCalled()
  })

  it('ошибка сохранения остаётся в окне вместе с введённым названием', async () => {
    api.update.mockRejectedValueOnce(new Error('Нет связи'))
    await openDialog()
    await userEvent.keyboard('Инвойс 1{Enter}')
    expect((await screen.findByRole('alert')).textContent).toBe('Нет связи')
    expect(screen.getByLabelText<HTMLInputElement>('Название').value).toBe('Инвойс 1')
    expect(answered).not.toHaveBeenCalled()
    await userEvent.click(save())
    await waitFor(() => expect(answered).toHaveBeenCalledWith(true))
  })

  it('переход на другую смету закрывает окно с отказом, даже если название ещё сохраняется', async () => {
    let finish = (_: GoodsEstimateSummary) => undefined as void
    api.update.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    const view = await openDialog()
    await userEvent.keyboard('Инвойс 1{Enter}')
    expect(api.update).toHaveBeenCalledTimes(1)
    view.rerender(page(2))
    await waitFor(() => expect(answered).toHaveBeenCalledWith(false))
    expect(dialog()).toBeNull()

    // Окно новой сметы ответ на прежнее сохранение не закрывает.
    await userEvent.click(screen.getByRole('button', { name: 'Файл' }))
    await act(async () => finish(estimate(1, 'Инвойс 1')))
    expect(dialog()).not.toBeNull()
    expect(answered.mock.calls).toEqual([[false]])
    view.rerender(page(1))
    expect(screen.getByRole('heading', { name: 'Инвойс 1' })).toBeTruthy()
  })

  it('своё название нельзя стереть в окошке «Изменить»', async () => {
    render(page(3))
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить' }))
    await userEvent.clear(screen.getByLabelText('Название'))
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText('Введите название сметы')).toBeTruthy()
    expect(api.update).not.toHaveBeenCalled()
  })
})
