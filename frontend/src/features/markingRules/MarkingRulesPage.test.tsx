// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { navigate } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { Rules, markingRulesApi } from './markingRulesApi'
import { MarkingRulesPage } from './MarkingRulesPage'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./markingRulesApi', () => ({ markingRulesApi: { rules: vi.fn(), save: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const admin: User = { id: 1, name: 'Админ', email: 'admin@example.com', role: 'admin' }

const data = (): Rules => ({
  groups: [
    { upper: ['Кожа', 'Натуральная кожа'], kinds: ['Ботинки', 'Полуботинки'], kpved: '15.20.13', gpc: '10001076', small: '6403919800', women: '6403919600', men: '6403919300' },
    { upper: ['Текстиль'], kinds: ['Кроссовки'], kpved: '15.20.12', gpc: '10001077', small: '6404199000', women: '6404190000', men: '' },
  ],
  adult: { document: { kind: 'Декларация', number: 'ЕАЭС N RU Д-CN.01', from: '2026-01-10', to: '2029-01-09' }, producer: { name: 'Фабрика', address: 'Китай, Вэньчжоу', taxId: '123' } },
  child: { document: { kind: '', number: '', from: '', to: '' }, producer: { name: '', address: '', taxId: '' } },
  adultMore: [], childMore: [],
})

const rows = () => within(screen.getByRole('region', { name: 'Коды по материалу и виду обуви' })).getAllByRole('row').slice(1)
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const saveButton = () => screen.getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement

beforeEach(() => {
  vi.mocked(markingRulesApi.rules).mockResolvedValue(data())
  vi.mocked(markingRulesApi.save).mockImplementation(async (body) => body)
})
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks() })

async function renderPage() {
  render(<MarkingRulesPage user={admin} onLogout={() => {}} />)
  await screen.findByDisplayValue('15.20.13')
}

describe('MarkingRulesPage', () => {
  it('строки правила через «; », оба блока; «Сохранить» недоступна без изменений', async () => {
    await renderPage()

    expect(rows()).toHaveLength(2)
    expect(field('Материал верха, строка 1').value).toBe('Кожа; Натуральная кожа')
    expect(field('Вид обуви, строка 1').value).toBe('Ботинки; Полуботинки')
    expect(field('38 и выше, мужская, строка 2').value).toBe('')
    const adult = within(screen.getByRole('region', { name: 'Взрослая обувь' }))
    // Список: у первого — «Ставится сам», у пустого — предупреждение; поля открываются по карандашу.
    expect(adult.getByText('ЕАЭС N RU Д-CN.01')).toBeTruthy()
    expect(adult.getByText('10.01.2026 – 09.01.2029')).toBeTruthy()
    expect(adult.getByText('Ставится сам')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'Детская обувь' })).getByText('Документ не указан')).toBeTruthy()
    expect(adult.queryByLabelText('Документ')).toBeNull()
    fireEvent.click(adult.getByRole('button', { name: 'Изменить документ 1' }))
    expect((adult.getByLabelText('Документ') as HTMLSelectElement).value).toBe('Декларация')
    expect((adult.getByLabelText('Дата выдачи') as HTMLInputElement).value).toBe('2026-01-10')
    expect((adult.getByLabelText('Производитель') as HTMLInputElement).value).toBe('Фабрика')
    expect(screen.getByRole('region', { name: 'Детская обувь' })).toBeTruthy()
    expect(saveButton().disabled).toBe(true)
  })

  it('ошибка загрузки — текст ошибки, таблицы нет', async () => {
    vi.mocked(markingRulesApi.rules).mockRejectedValue(new Error('нет доступа'))
    render(<MarkingRulesPage user={admin} onLogout={() => {}} />)

    expect((await screen.findByRole('alert')).textContent).toContain('нет доступа')
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('правка + «Сохранить» → PUT: «; » разобраны в списки, пустые куски выброшены; «Сохранено»', async () => {
    await renderPage()

    fireEvent.change(field('Вид обуви, строка 2'), { target: { value: ' Кроссовки ;Кеды;; ' } })
    const child = within(screen.getByRole('region', { name: 'Детская обувь' }))
    fireEvent.click(child.getByRole('button', { name: 'Изменить документ 1' }))
    fireEvent.change(child.getByLabelText('Документ'), { target: { value: 'Сертификат' } })
    fireEvent.change(child.getByLabelText('Дата окончания'), { target: { value: '2027-05-01' } })
    expect(saveButton().disabled).toBe(false)
    fireEvent.click(saveButton())

    await screen.findByText('Правило сохранено')
    const expected = data()
    expected.groups[1].kinds = ['Кроссовки', 'Кеды']
    expected.child.document = { ...expected.child.document, kind: 'Сертификат', to: '2027-05-01' }
    expect(markingRulesApi.save).toHaveBeenCalledWith(expected)
    // Подставлен ответ сервера, изменений больше нет.
    expect(field('Вид обуви, строка 2').value).toBe('Кроссовки; Кеды')
    expect(saveButton().disabled).toBe(true)
  })

  it('добавление и удаление строки', async () => {
    await renderPage()

    fireEvent.click(screen.getByRole('button', { name: 'Удалить строку 1' }))
    expect(rows()).toHaveLength(1)
    expect(field('КП ВЭД, строка 1').value).toBe('15.20.12')

    fireEvent.click(screen.getByRole('button', { name: 'Добавить строку' }))
    expect(rows()).toHaveLength(2)
    fireEvent.change(field('Материал верха, строка 2'), { target: { value: 'Замша' } })
    fireEvent.change(field('КП ВЭД, строка 2'), { target: { value: '15.20.13' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(markingRulesApi.save).toHaveBeenCalled())
    expect(vi.mocked(markingRulesApi.save).mock.calls[0][0].groups).toEqual([
      data().groups[1],
      { upper: ['Замша'], kinds: [], kpved: '15.20.13', gpc: '', small: '', women: '', men: '' },
    ])
  })

  it('«Добавить документ» — ещё один такой же набор полей; удалён первый — его место занимает следующий', async () => {
    await renderPage()
    // Не const: после сохранения список документов рисуется заново.
    let adult = within(screen.getByRole('region', { name: 'Взрослая обувь' }))
    expect(adult.queryByRole('button', { name: /Удалить документ/ })).toBeNull()

    fireEvent.click(adult.getByRole('button', { name: 'Добавить документ' }))
    const second = within(adult.getByRole('group', { name: 'Документ 2' }))
    fireEvent.change(second.getByLabelText('Документ'), { target: { value: 'Сертификат' } })
    fireEvent.change(second.getByLabelText('Номер документа'), { target: { value: '№ 2' } })
    fireEvent.change(second.getByLabelText('Производитель'), { target: { value: 'Завод 2' } })
    fireEvent.click(saveButton())
    await screen.findByText('Правило сохранено')
    // После сохранения поля закрыты, документ — строкой списка.
    adult = within(screen.getByRole('region', { name: 'Взрослая обувь' }))
    expect(adult.queryByRole('group')).toBeNull()
    expect(adult.getByText('Завод 2')).toBeTruthy()
    const added = { document: { kind: 'Сертификат', number: '№ 2', from: '', to: '' }, producer: { name: 'Завод 2', address: '', taxId: '' } }
    expect(markingRulesApi.save).toHaveBeenLastCalledWith({ ...data(), adultMore: [added] })

    fireEvent.click(adult.getByRole('button', { name: 'Удалить документ 1' }))
    fireEvent.click(saveButton())
    await waitFor(() => expect(markingRulesApi.save).toHaveBeenLastCalledWith({ ...data(), adult: added }))
  })

  it('пока PUT не ответил — поля и кнопки недоступны, после ответа снова доступны', async () => {
    let finish: (rules: Rules) => void = () => {}
    vi.mocked(markingRulesApi.save).mockReturnValue(new Promise((resolve) => { finish = resolve }))
    await renderPage()
    // Поле внутри недоступного fieldset: свойство disabled у самого поля не меняется, а :disabled — да.
    const locked = (element: HTMLElement) => element.matches(':disabled')

    fireEvent.change(field('GPC, строка 1'), { target: { value: '10001078' } })
    fireEvent.click(saveButton())

    expect(locked(field('GPC, строка 1'))).toBe(true)
    expect(locked(screen.getByRole('button', { name: 'Добавить строку' }))).toBe(true)
    expect(locked(screen.getByRole('button', { name: 'Удалить строку 1' }))).toBe(true)
    expect(locked(within(screen.getByRole('region', { name: 'Детская обувь' })).getByRole('button', { name: 'Изменить документ 1' }))).toBe(true)
    expect((screen.getByRole('button', { name: 'Сохраняем…' }) as HTMLButtonElement).disabled).toBe(true)

    finish(data())
    await screen.findByText('Правило сохранено')
    expect(locked(field('GPC, строка 1'))).toBe(false)
    expect(locked(screen.getByRole('button', { name: 'Добавить строку' }))).toBe(false)
  })

  it('ошибка сервера при сохранении — текст ошибки, введённое на месте', async () => {
    vi.mocked(markingRulesApi.save).mockRejectedValue(new Error('Строка 2: GPC — 8 цифр'))
    await renderPage()

    fireEvent.change(field('GPC, строка 2'), { target: { value: '123' } })
    fireEvent.click(saveButton())

    expect((await screen.findByRole('alert')).textContent).toContain('Строка 2: GPC — 8 цифр')
    expect(field('GPC, строка 2').value).toBe('123')
    expect(saveButton().disabled).toBe(false)
  })

  it('уход с несохранёнными правками — вопрос: «Отмена» оставляет, «Уйти» уводит; без правок — сразу', async () => {
    window.history.replaceState(null, '', '/marking-rules')
    render(<ConfirmProvider><MarkingRulesPage user={admin} onLogout={() => {}} /></ConfirmProvider>)
    await screen.findByDisplayValue('15.20.13')
    const closing = () => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented }
    expect(closing()).toBe(false)

    fireEvent.change(field('GPC, строка 1'), { target: { value: '10001078' } })
    expect(closing()).toBe(true)
    act(() => navigate('/marking'))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Уйти без сохранения?' })).getByRole('button', { name: 'Отмена' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(window.location.pathname).toBe('/marking-rules')
    expect(field('GPC, строка 1').value).toBe('10001078')

    act(() => navigate('/marking'))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Уйти' }))
    await waitFor(() => expect(window.location.pathname).toBe('/marking'))
  })

  it('после сохранения уходит без вопроса', async () => {
    window.history.replaceState(null, '', '/marking-rules')
    await renderPage()
    fireEvent.change(field('GPC, строка 1'), { target: { value: '10001078' } })
    fireEvent.click(saveButton())
    await screen.findByText('Правило сохранено')
    act(() => navigate('/marking'))
    expect(window.location.pathname).toBe('/marking')
  })
})
