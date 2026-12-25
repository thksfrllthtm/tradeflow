// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CirculateDialog } from './CirculateDialog'
import type { CirculationLine } from './circulation'

const line = (extra: Partial<CirculationLine> = {}): CirculationLine => ({
  fileId: 1, sourceRow: 5, count: 24, no: 1, brand: 'NB', article: 'NB-574', name: 'Кроссовки', color: 'Белый', sizes: '36–37',
  rule: { tnved: '36–37: 6403911100', document: 'Сертификат ЕАЭС KG 417/043.CN.02.12345', parts: { kind: 'Сертификат', number: 'ЕАЭС KG 417/043.CN.02.12345', from: '2025-07-10', to: '2027-07-09' } }, ...extra,
})
// Строка с двумя кодами ТН ВЭД, документ тот же.
const twoCodes = () => line({ sourceRow: 6, no: 2, count: 60, sizes: '36–41', rule: { ...line().rule!, tnved: '36–37: 6403911100; 38–41: 6403911800' } })

const onClose = vi.fn()
const onSubmit = vi.fn()
beforeEach(() => { vi.resetAllMocks() })
afterEach(() => { cleanup(); vi.useRealTimers() })

const dialogOf = (lines: CirculationLine[], state: { busy?: boolean; error?: string } = {}) =>
  <CirculateDialog open id={7} lines={lines} busy={state.busy ?? false} error={state.error ?? ''} onClose={onClose} onSubmit={onSubmit} />
const field = (label: string | RegExp) => screen.getByLabelText(label) as HTMLInputElement
const set = (label: string | RegExp, value: string) => { fireEvent.change(field(label), { target: { value } }) }
const left = () => screen.getByRole('status').textContent
const submit = () => screen.getByRole('button', { name: /^Ввести в оборот · / }) as HTMLButtonElement
const HINT = 'Дата регистрации и код таможни взяты из номера'
const READY = 'Отменить ввод в оборот нельзя, приёмку после него — тоже.'
// Всё, чего нет в правиле, у строки 1.
function fill() {
  set('Регистрационный номер ДТ', '55403/241226/0012345')
  set(/^Дата и время решения/, '2026-12-24T16:20')
  set('№ товара в ДТ, строка 1', '1')
}
const DECLARATION = { number: '55403/241226/0012345', registeredAt: '2026-12-24', customsCode: '55403', decisionCode: '10', decidedAt: '2026-12-24T16:20', exportCountry: 'CN', packageCode: '' }
const DOCUMENT = { kind: 'Сертификат', number: 'ЕАЭС KG 417/043.CN.02.12345', issuedAt: '2025-07-10' }

describe('CirculateDialog', () => {
  it('ТН ВЭД и документ — из правила, страны — Китай с названием рядом; в подзаголовке и на кнопке — строки и коды', () => {
    render(dialogOf([line()]))
    const dialog = screen.getByRole('dialog', { name: 'Ввести в оборот' })
    expect(within(dialog).getByText('Накладная № 7 · 1 строка · 24 кода')).toBeTruthy()
    expect(submit().textContent).toContain('24 кода')
    expect(['ТН ВЭД, строка 1', '№ товара в ДТ, строка 1', 'Страна происхождения, строка 1', 'Вид документа', 'Номер', 'Дата выдачи', 'Страна экспорта'].map((label) => field(label).value))
      .toEqual(['6403911100', '', 'CN', 'Сертификат', 'ЕАЭС KG 417/043.CN.02.12345', '2025-07-10', 'CN'])
    expect(screen.getByText('из правила маркировок')).toBeTruthy()
    expect(within(dialog).getAllByText('Китай')).toHaveLength(2)

    set('Страна происхождения, строка 1', 'kg')
    expect(field('Страна происхождения, строка 1').value).toBe('KG')
    expect(screen.getByText('Киргизия')).toBeTruthy()
    set('Страна происхождения, строка 1', 'xx')
    expect(within(dialog).getAllByText('Китай')).toHaveLength(1)
  })

  it('правила у строки нет — ТН ВЭД и документ пусты, пометки «из правила маркировок» нет; вписанное вручную уходит в запросе', () => {
    render(dialogOf([line({ rule: undefined })]))
    expect(['ТН ВЭД, строка 1', 'Номер', 'Дата выдачи'].map((label) => field(label).value)).toEqual(['', '', ''])
    expect(screen.queryByText('из правила маркировок')).toBeNull()
    fill()
    expect(left()).toBe('Осталось заполнить: номер документа соответствия, дата выдачи документа, ТН ВЭД')
    set('Вид документа', 'Декларация')
    set('Номер', ' Д-CN.123 ')
    set('Дата выдачи', '2026-01-15')
    set('ТН ВЭД, строка 1', '6403 91 180 0')
    fireEvent.click(submit())
    expect(onSubmit.mock.calls).toEqual([[{
      declaration: DECLARATION, document: { kind: 'Декларация', number: 'Д-CN.123', issuedAt: '2026-01-15' },
      goods: [{ fileId: 1, sourceRow: 5, sizes: '', tnved: '6403911800', declarationItem: 1, originCountry: 'CN' }],
    }]])
  })

  it('строка с двумя кодами — две строки таблицы со своими полями; в запросе — товар на каждый код', () => {
    render(dialogOf([line(), twoCodes()]))
    const table = screen.getByRole('table', { name: 'Товары' })
    expect([...table.querySelectorAll('tbody')].map((body) => body.rows.length)).toEqual([1, 2])
    expect(within(table).getAllByLabelText(/^ТН ВЭД/).map((one) => [one.getAttribute('aria-label'), (one as HTMLInputElement).value])).toEqual([
      ['ТН ВЭД, строка 1', '6403911100'], ['ТН ВЭД, строка 2, размеры 36–37', '6403911100'], ['ТН ВЭД, строка 2, размеры 38–41', '6403911800'],
    ])
    fill()
    set('№ товара в ДТ, строка 2, размеры 36–37', '2')
    expect(submit().disabled).toBe(true)
    set('№ товара в ДТ, строка 2, размеры 38–41', '3')
    set('Страна происхождения, строка 2, размеры 38–41', 'VN')
    fireEvent.click(submit())
    expect(onSubmit.mock.calls).toEqual([[{
      declaration: DECLARATION, document: DOCUMENT,
      goods: [
        { fileId: 1, sourceRow: 5, sizes: '36–37', tnved: '6403911100', declarationItem: 1, originCountry: 'CN' },
        { fileId: 1, sourceRow: 6, sizes: '36–37', tnved: '6403911100', declarationItem: 2, originCountry: 'CN' },
        { fileId: 1, sourceRow: 6, sizes: '38–41', tnved: '6403911800', declarationItem: 3, originCountry: 'VN' },
      ],
    }]])
  })

  it('номер ДТ подставляет дату регистрации и код таможни, под ним подсказка; дату поправили — подсказки нет, номер прежний', async () => {
    render(dialogOf([line()]))
    const user = userEvent.setup()
    await user.type(field('Регистрационный номер ДТ'), '55403/241226/001234')
    expect([field('Дата регистрации').value, field('Код таможенного органа').value, screen.queryByText(HINT)]).toEqual(['', '', null])
    await user.type(field('Регистрационный номер ДТ'), '5')
    expect([field('Дата регистрации').value, field('Код таможенного органа').value]).toEqual(['2026-12-24', '55403'])
    expect(screen.getByText(HINT)).toBeTruthy()

    set('Дата регистрации', '2026-12-25')
    expect(screen.queryByText(HINT)).toBeNull()
    expect(field('Регистрационный номер ДТ').value).toBe('55403/241226/0012345')
  })

  it('«Осталось заполнить» уменьшается; кнопка доступна, только когда заполнено всё, и отправляет details; поле очистили — снова недоступна', () => {
    render(dialogOf([line()]))
    expect(left()).toBe('Осталось заполнить: номер ДТ, дата регистрации, код таможенного органа, дата и время решения, № товара в ДТ')
    set('Регистрационный номер ДТ', '55403/241226/0012345')
    expect([left(), submit().disabled]).toEqual(['Осталось заполнить: дата и время решения, № товара в ДТ', true])
    set(/^Дата и время решения/, '2026-12-24T16:20')
    expect([left(), submit().disabled]).toEqual(['Осталось заполнить: № товара в ДТ', true])
    set('№ товара в ДТ, строка 1', '0')
    expect([left(), submit().disabled]).toEqual(['Осталось заполнить: № товара в ДТ', true])
    set('№ товара в ДТ, строка 1', '1')
    expect([left(), submit().disabled]).toEqual([READY, false])
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.click(submit())
    expect(onSubmit.mock.calls).toEqual([[{
      declaration: DECLARATION, document: DOCUMENT, goods: [{ fileId: 1, sourceRow: 5, sizes: '36–37', tnved: '6403911100', declarationItem: 1, originCountry: 'CN' }],
    }]])

    set('Страна экспорта', 'C')
    expect([left(), submit().disabled]).toEqual(['Осталось заполнить: страна экспорта', true])
  })

  it('решение таможни — коды 10–14, выбран 10; выбранный код уходит в запросе', () => {
    render(dialogOf([line()]))
    const decision = screen.getByLabelText('Решение таможни') as HTMLSelectElement
    expect([decision.value, [...decision.options].map((option) => option.value)]).toEqual(['10', ['10', '11', '12', '13', '14']])
    fill()
    set('Решение таможни', '12')
    fireEvent.click(submit())
    expect(onSubmit.mock.calls).toEqual([[{
      declaration: { ...DECLARATION, decisionCode: '12' }, document: DOCUMENT, goods: [{ fileId: 1, sourceRow: 5, sizes: '36–37', tnved: '6403911100', declarationItem: 1, originCountry: 'CN' }],
    }]])
  })

  it('«Заполнить для пробы» вписывает ложные данные в пустое, введённое и подставленное из правила на месте; после неё кнопки нет, ввести в оборот можно', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-25T10:00:00Z'))
    render(dialogOf([line(), twoCodes()]))
    set('№ товара в ДТ, строка 1', '7')
    fireEvent.click(screen.getByRole('button', { name: 'Заполнить для пробы' }))
    expect([left(), submit().disabled, screen.queryByRole('button', { name: 'Заполнить для пробы' })]).toEqual([READY, false, null])
    fireEvent.click(submit())
    expect(onSubmit.mock.calls).toEqual([[{
      declaration: { number: '55302/251226/0000001', registeredAt: '2026-12-25', customsCode: '55302', decisionCode: '10', decidedAt: '2026-12-25T12:00', exportCountry: 'CN', packageCode: '' },
      document: DOCUMENT,
      goods: [
        { fileId: 1, sourceRow: 5, sizes: '36–37', tnved: '6403911100', declarationItem: 7, originCountry: 'CN' },
        { fileId: 1, sourceRow: 6, sizes: '36–37', tnved: '6403911100', declarationItem: 2, originCountry: 'CN' },
        { fileId: 1, sourceRow: 6, sizes: '38–41', tnved: '6403911800', declarationItem: 3, originCountry: 'CN' },
      ],
    }]])
  })

  it('«Заполнить для пробы» без правила — ложные и ТН ВЭД, и документ соответствия; у строк с разными документами кнопки нет', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-25T10:00:00Z'))
    const { unmount } = render(dialogOf([line({ rule: undefined })]))
    fireEvent.click(screen.getByRole('button', { name: 'Заполнить для пробы' }))
    expect([left(), submit().disabled]).toEqual([READY, false])
    expect(['ТН ВЭД, строка 1', 'Номер', 'Дата выдачи'].map((label) => field(label).value)).toEqual(['6403911600', 'ЕАЭС N RU Д-CN.РА01.В.00001/26', '2026-12-25'])
    unmount()

    render(dialogOf([line(), line({ sourceRow: 6, no: 2, rule: { tnved: '36–37: 6403911100', document: 'Сертификат № 5' } })]))
    expect(screen.queryByRole('button', { name: 'Заполнить для пробы' })).toBeNull()
  })

  it('строки заказа с правилом пришли, когда окно уже открыто и № товара введён, — он на месте, ТН ВЭД подставился', () => {
    const { rerender } = render(dialogOf([line({ rule: undefined })]))
    set('№ товара в ДТ, строка 1', '4')
    rerender(dialogOf([line()]))
    expect(['№ товара в ДТ, строка 1', 'ТН ВЭД, строка 1'].map((label) => field(label).value)).toEqual(['4', '6403911100'])
  })

  it('у строк разные документы — сообщение вместо полей документа, кнопка недоступна, даже когда остальное заполнено', () => {
    render(dialogOf([line(), line({ sourceRow: 6, no: 2, rule: { tnved: '36–37: 6403911100', document: 'Сертификат № 5' } })]))
    expect(screen.getByRole('alert').textContent).toBe('В накладной строки с разными документами соответствия. Закройте окно, отметьте строки с одним документом и вводите в оборот по частям.')
    expect(['Вид документа', 'Номер', 'Дата выдачи'].map((label) => screen.queryByLabelText(label))).toEqual([null, null, null])
    expect(screen.queryByText('из правила маркировок')).toBeNull()
    fill()
    set('№ товара в ДТ, строка 2', '2')
    expect(left()).toBe('Строки с разными документами вместе ввести нельзя.')
    expect(submit().disabled).toBe(true)
  })

  it('запрос идёт — поля и кнопки недоступны, окно не закрыть ни «Отменой», ни крестиком, ни Esc; ошибка — в окне, введённое на месте, закрыть можно', async () => {
    const user = userEvent.setup()
    const { rerender } = render(dialogOf([line()]))
    fill()
    const cancel = () => screen.getByRole('button', { name: 'Отмена' }) as HTMLButtonElement
    const inputs = () => [...screen.getByRole('dialog').querySelectorAll('input, select')].map((one) => one.matches(':disabled'))
    expect(new Set(inputs())).toEqual(new Set([false]))

    rerender(dialogOf([line()], { busy: true }))
    expect(new Set(inputs())).toEqual(new Set([true]))
    expect([cancel().disabled, submit().disabled, submit().getAttribute('aria-busy')]).toEqual([true, true, 'true'])
    await user.click(screen.getByRole('button', { name: 'Закрыть' }))
    await user.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()

    rerender(dialogOf([line()], { error: 'Укажите дату регистрации ДТ' }))
    expect(screen.getByRole('alert').textContent).toBe('Укажите дату регистрации ДТ')
    expect(['Регистрационный номер ДТ', /^Дата и время решения/, '№ товара в ДТ, строка 1'].map((label) => field(label).value)).toEqual(['55403/241226/0012345', '2026-12-24T16:20', '1'])
    expect(submit().disabled).toBe(false)
    await user.click(cancel())
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
