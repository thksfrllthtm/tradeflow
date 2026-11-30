// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { MarkingDecisions, markingApi } from '@/features/marking/markingApi'
import { MarkingDecisionsPage } from './MarkingDecisionsPage'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('@/features/marking/markingApi', () => ({ markingApi: { decisions: vi.fn(), saveDecision: vi.fn(), updateDecision: vi.fn(), deleteDecision: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const admin: User = { id: 1, name: 'Админ', email: 'admin@example.com', role: 'admin' }

const data = (): MarkingDecisions => ({
  fields: [
    { key: 'upper', title: 'Материал верха', options: ['Натуральная кожа', 'Искусственная кожа', 'Текстиль'] },
    { key: 'gender', title: 'Пол', options: ['Мужской', 'Женский'] },
  ],
  decisions: [
    { field: 'upper', source: 'кожа', value: 'Натуральная кожа', createdBy: 'Алина', createdAt: '2026-11-20T10:00:00Z', updatedAt: '2026-11-28T10:00:00Z' },
    { field: 'gender', source: 'муж', value: 'Мужской', createdBy: null, createdAt: '2026-11-20T10:00:00Z', updatedAt: '2026-11-27T10:00:00Z' },
    { field: 'oldField', source: 'что-то', value: 'Старое', createdBy: 'Борис', createdAt: '2026-11-20T10:00:00Z', updatedAt: '2026-11-26T10:00:00Z' },
  ],
})

const rows = () => screen.getAllByRole('row').slice(1)
const rowOf = (text: string) => screen.getByRole('cell', { name: text }).closest('tr') as HTMLElement

beforeEach(() => {
  vi.mocked(markingApi.decisions).mockResolvedValue(data())
  vi.mocked(markingApi.saveDecision).mockResolvedValue(undefined)
  vi.mocked(markingApi.updateDecision).mockResolvedValue(undefined)
  vi.mocked(markingApi.deleteDecision).mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks() })

async function renderPage() {
  render(<MarkingDecisionsPage user={admin} onLogout={() => {}} />)
  await screen.findByText('кожа')
}

describe('MarkingDecisionsPage', () => {
  it('список: название поля, неизвестное поле — ключом и без «Изменить», счётчик', async () => {
    await renderPage()

    expect(rows()).toHaveLength(3)
    expect(within(rowOf('кожа')).getByText('Материал верха')).toBeTruthy()
    expect(within(rowOf('кожа')).getByText('Алина')).toBeTruthy()
    const unknown = rowOf('что-то')
    expect(within(unknown).getByText('oldField')).toBeTruthy()
    expect(within(unknown).queryByRole('button', { name: 'Изменить' })).toBeNull()
    expect(within(unknown).getByRole('button', { name: 'Удалить' })).toBeTruthy()
    expect(screen.getByText('3 решения')).toBeTruthy()
  })

  it('фильтр по полю и поиск по тексту и значению (регистр и ё не важны)', async () => {
    await renderPage()

    fireEvent.change(screen.getByLabelText('Поле'), { target: { value: 'gender' } })
    expect(rows()).toHaveLength(1)
    expect(screen.getByText('муж')).toBeTruthy()
    expect(screen.getByText('1 решение')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Поле'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Поиск решений'), { target: { value: '  НАТУРАЛЬНАЯ ' } })
    expect(rows()).toHaveLength(1)
    expect(screen.getByText('кожа')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Поиск решений'), { target: { value: 'нет такого' } })
    expect(screen.getByText(/Ничего не найдено/)).toBeTruthy()
    expect(screen.getByText('0 решений')).toBeTruthy()
  })

  it('пустой список — пояснение', async () => {
    vi.mocked(markingApi.decisions).mockResolvedValue({ fields: data().fields, decisions: [] })
    render(<MarkingDecisionsPage user={admin} onLogout={() => {}} />)

    expect(await screen.findByText(/Решений пока нет/)).toBeTruthy()
  })

  it('создание: POST с полем, текстом и значением; кнопка неактивна, пока не заполнено', async () => {
    await renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'Добавить решение' }))
    const submit = screen.getByRole('button', { name: 'Добавить' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)

    fireEvent.change(screen.getByLabelText('Поле', { selector: '.drawer-field select' }), { target: { value: 'upper' } })
    fireEvent.change(screen.getByLabelText('Текст из файла'), { target: { value: ' замша ' } })
    expect(submit.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Значение'), { target: { value: 'Натуральная кожа' } })
    expect(submit.disabled).toBe(false)
    fireEvent.click(submit)

    await waitFor(() => expect(markingApi.saveDecision).toHaveBeenCalledWith('upper', 'замша', 'Натуральная кожа'))
    await waitFor(() => expect(markingApi.decisions).toHaveBeenCalledTimes(2))
  })

  it('создание дубля: предупреждение; отказ — без POST, согласие — POST', async () => {
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'Добавить решение' }))
    fireEvent.change(screen.getByLabelText('Поле', { selector: '.drawer-field select' }), { target: { value: 'upper' } })
    fireEvent.change(screen.getByLabelText('Текст из файла'), { target: { value: 'КОЖА  ' } })
    fireEvent.change(screen.getByLabelText('Значение'), { target: { value: 'Текстиль' } })

    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }))
    await waitFor(() => expect(ask).toHaveBeenCalledWith('Решение для этого текста уже есть: Натуральная кожа. Заменить?'))
    expect(markingApi.saveDecision).not.toHaveBeenCalled()

    ask.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }))
    await waitFor(() => expect(markingApi.saveDecision).toHaveBeenCalledWith('upper', 'КОЖА', 'Текстиль'))
  })

  it('изменение: PUT с oldSource, новым текстом и значением', async () => {
    await renderPage()
    fireEvent.click(within(rowOf('кожа')).getByRole('button', { name: 'Изменить' }))

    fireEvent.change(screen.getByLabelText('Текст из файла'), { target: { value: 'нат. кожа' } })
    fireEvent.change(screen.getByLabelText('Значение'), { target: { value: 'Искусственная кожа' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    await waitFor(() => expect(markingApi.updateDecision).toHaveBeenCalledWith('upper', 'кожа', 'нат. кожа', 'Искусственная кожа'))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Сохранить' })).toBeNull())
    expect(markingApi.decisions).toHaveBeenCalledTimes(2)
  })

  it('изменение: 409 — сообщение сервера, правка остаётся открытой', async () => {
    vi.mocked(markingApi.updateDecision).mockRejectedValue(Object.assign(new Error('Для текста «муж» решение уже есть'), { status: 409 }))
    await renderPage()
    fireEvent.click(within(rowOf('кожа')).getByRole('button', { name: 'Изменить' }))
    fireEvent.change(screen.getByLabelText('Текст из файла'), { target: { value: 'муж' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByText('Для текста «муж» решение уже есть')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeTruthy()
  })

  it('изменение: два быстрых сабмита — один PUT, кнопка занята до ответа', async () => {
    let finish = () => {}
    vi.mocked(markingApi.updateDecision).mockReturnValue(new Promise<undefined>((resolve) => { finish = () => resolve(undefined) }))
    await renderPage()
    fireEvent.click(within(rowOf('кожа')).getByRole('button', { name: 'Изменить' }))
    fireEvent.change(screen.getByLabelText('Текст из файла'), { target: { value: 'нат. кожа' } })

    const form = screen.getByLabelText('Текст из файла').closest('form') as HTMLFormElement
    fireEvent.submit(form)
    fireEvent.submit(form)
    expect(markingApi.updateDecision).toHaveBeenCalledTimes(1)
    expect((screen.getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement).disabled).toBe(true)

    finish()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Сохранить' })).toBeNull())
    expect(markingApi.updateDecision).toHaveBeenCalledTimes(1)
  })

  it('удаление решения по неизвестному полю: DELETE с ключом поля', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await renderPage()

    fireEvent.click(within(rowOf('что-то')).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(markingApi.deleteDecision).toHaveBeenCalledWith('oldField', 'что-то'))
    await waitFor(() => expect(markingApi.decisions).toHaveBeenCalledTimes(2))
  })

  it('удаление: DELETE только после подтверждения', async () => {
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await renderPage()

    fireEvent.click(within(rowOf('муж')).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1))
    expect(markingApi.deleteDecision).not.toHaveBeenCalled()

    ask.mockReturnValue(true)
    fireEvent.click(within(rowOf('муж')).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(markingApi.deleteDecision).toHaveBeenCalledWith('gender', 'муж'))
    await waitFor(() => expect(markingApi.decisions).toHaveBeenCalledTimes(2))
  })
})
