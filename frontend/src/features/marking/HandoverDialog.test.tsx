// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CirculationLine } from './circulation'
import { HandoverDialog } from './HandoverDialog'
import type { BillProgress } from './importerShipmentsApi'

const line = (extra: Partial<CirculationLine> = {}): CirculationLine => ({
  fileId: 1, sourceRow: 5, count: 24, no: 1, brand: 'NB', article: 'NB-574', name: 'Кроссовки', color: 'Белый', sizes: '36–37', rule: { tnved: '36–37: 6403911100', document: '' }, ...extra,
})
const row = (extra: Partial<BillProgress> = {}): BillProgress =>
  ({ fileId: 1, sourceRow: 5, accepted: 0, circulated: 24, clientWaiting: 0, handed: 0, clientName: 'ИП Сёмин', clientAccepts: true, returned: null, clientId: 5, ...extra })
// Второй клиент той же накладной; ИИН/БИН не запомнен.
const alfa = (extra: Partial<BillProgress> = {}) => row({ sourceRow: 6, clientId: 3, clientName: 'ТОО Альфа', ...extra })

const onClose = vi.fn()
const onSubmit = vi.fn()
beforeEach(() => { vi.resetAllMocks() })
afterEach(cleanup)

type State = { open?: boolean; lines?: CirculationLine[]; sellerBin?: string; busy?: boolean; error?: string }
const dialogOf = (rows: BillProgress[], { open = true, lines = [line()], sellerBin = '', busy = false, error = '' }: State = {}) =>
  <HandoverDialog open={open} id={7} lines={lines} rows={rows} seller="ТОО Импорт" sellerBin={sellerBin} busy={busy} error={error} onClose={onClose} onSubmit={onSubmit} />
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const set = (label: string, value: string) => { fireEvent.change(field(label), { target: { value } }) }
const left = () => screen.getByRole('status').textContent
const submit = () => screen.getByRole('button', { name: /^Передать клиенту · / }) as HTMLButtonElement
const sample = () => screen.queryByRole('button', { name: 'Заполнить для пробы' })
const SELLER = 'ИИН/БИН продавца', BUYER = 'ИИН/БИН покупателя'
const READY = 'Клиент — «ИП Сёмин». Если ошиблись, клиент может отклонить накладную — коды вернутся к вам. Если вход клиента отключён, коды сразу перейдут в «У клиента», отменить это нельзя.'

describe('HandoverDialog', () => {
  it('закрыто — окна нет; закрыли и открыли снова — введённое на месте', () => {
    const { rerender } = render(dialogOf([row()], { open: false }))
    expect(screen.queryByRole('dialog')).toBeNull()
    rerender(dialogOf([row()]))
    set(BUYER, '987654321098')
    rerender(dialogOf([row()], { open: false }))
    expect(screen.queryByRole('dialog')).toBeNull()
    rerender(dialogOf([row()]))
    expect(field(BUYER).value).toBe('987654321098')
  })

  it('запомненные ИИН/БИН подставлены — передать можно сразу, внизу — кому уйдут коды, кнопки пробы нет', () => {
    render(dialogOf([row({ clientBin: '987654321098' })], { sellerBin: '111111111111' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Передать клиенту' }))
    expect(dialog.getByText('Накладная № 7 · 1 строка · 24 кода')).toBeTruthy()
    expect(['Продавец', 'Покупатель'].map((title) => dialog.getByText(title).querySelector('span')?.textContent)).toEqual(['ТОО Импорт', 'ИП Сёмин'])
    expect([field(SELLER).value, field(BUYER).value]).toEqual(['111111111111', '987654321098'])
    expect([left(), submit().disabled, sample()]).toEqual([READY, false, null])
    fireEvent.click(screen.getByRole('button', { name: 'Передать клиенту · 24 кода' }))
    expect(onSubmit.mock.calls).toEqual([[{ sellerBin: '111111111111', operationType: 'Реализация', paperNumber: '', paperDate: '', buyers: [{ clientId: 5, bin: '987654321098' }] }]])
  })

  it('пусто — «Осталось заполнить», кнопка недоступна; в поле остаются только цифры; заполнили — уходят точные details с номером и датой документа', async () => {
    const user = userEvent.setup()
    render(dialogOf([row()]))
    expect([left(), submit().disabled]).toEqual(['Осталось заполнить: ИИН/БИН продавца, ИИН/БИН покупателя', true])
    await user.type(field(SELLER), '1234 5678-90a')
    expect([field(SELLER).value, submit().disabled]).toEqual(['1234567890', true])
    await user.type(field(SELLER), '1299')
    expect([field(SELLER).value, left()]).toEqual(['123456789012', 'Осталось заполнить: ИИН/БИН покупателя'])
    set(BUYER, '9876 5432 1098')
    expect([field(BUYER).value, left(), submit().disabled]).toEqual(['987654321098', READY, false])

    const operation = screen.getByLabelText('Тип операции') as HTMLSelectElement
    expect([operation.value, [...operation.options].map((option) => option.value)]).toEqual(['Реализация', ['Реализация']])
    set('Номер бумажного документа', ' АПП 15 ')
    set('Дата документа', '2026-12-25')
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.click(submit())
    expect(onSubmit.mock.calls).toEqual([[{ sellerBin: '123456789012', operationType: 'Реализация', paperNumber: 'АПП 15', paperDate: '2026-12-25', buyers: [{ clientId: 5, bin: '987654321098' }] }]])
  })

  it('несколько покупателей — поле на каждого с именем в подписи; введённое уходит своему клиенту', () => {
    render(dialogOf([row(), alfa(), row({ sourceRow: 7 })], { sellerBin: '123456789012' }))
    expect(screen.getAllByLabelText(/^ИИН\/БИН покупателя/).map((one) => one.getAttribute('aria-label'))).toEqual([`${BUYER} «ИП Сёмин»`, `${BUYER} «ТОО Альфа»`])
    set(`${BUYER} «ТОО Альфа»`, '333333333333')
    expect([left(), submit().disabled]).toEqual(['Осталось заполнить: ИИН/БИН покупателя «ИП Сёмин»', true])
    set(`${BUYER} «ИП Сёмин»`, '555555555555')
    fireEvent.click(submit())
    expect(onSubmit.mock.calls[0][0].buyers).toEqual([{ clientId: 5, bin: '555555555555' }, { clientId: 3, bin: '333333333333' }])
  })

  it('«Заполнить для пробы» вписывает ложные номера только в пустое: запомненное и введённое на месте; после неё кнопки нет, передать можно', () => {
    const { unmount } = render(dialogOf([row(), alfa()]))
    fireEvent.click(sample()!)
    expect([field(SELLER).value, field(`${BUYER} «ИП Сёмин»`).value, field(`${BUYER} «ТОО Альфа»`).value]).toEqual(['123456789012', '987654321001', '987654321002'])
    expect([sample(), submit().disabled]).toEqual([null, false])
    unmount()

    // Продавец запомнен, первый покупатель введён вручную — пуст только второй.
    render(dialogOf([row(), alfa()], { sellerBin: '111111111111' }))
    set(`${BUYER} «ИП Сёмин»`, '555555555555')
    fireEvent.click(sample()!)
    fireEvent.click(submit())
    expect(onSubmit.mock.calls).toEqual([[{ sellerBin: '111111111111', operationType: 'Реализация', paperNumber: '', paperDate: '', buyers: [{ clientId: 5, bin: '555555555555' }, { clientId: 3, bin: '987654321002' }] }]])
  })

  it('дата документа: введена не до конца — акт не уходит, пока браузер считает поле неверным; год «26» — «Осталось заполнить», а пробной кнопки нет: ИИН/БИН заполнены', () => {
    render(dialogOf([row({ clientBin: '987654321098' })], { sellerBin: '111111111111' }))
    const date = field('Дата документа')
    // jsdom недописанную дату не различает — ответ браузера подменён.
    date.reportValidity = () => false
    fireEvent.click(submit())
    expect(onSubmit).not.toHaveBeenCalled()
    date.reportValidity = () => true
    set('Дата документа', '0026-12-25')
    expect([left(), submit().disabled, sample()]).toEqual(['Осталось заполнить: дата документа', true, null])
    set('Дата документа', '2026-12-25')
    fireEvent.click(submit())
    expect(onSubmit.mock.calls).toEqual([[{ sellerBin: '111111111111', operationType: 'Реализация', paperNumber: '', paperDate: '2026-12-25', buyers: [{ clientId: 5, bin: '987654321098' }] }]])
  })

  it('клиент в заказе не указан — покупателей нет, передать можно с одним ИИН/БИН продавца', () => {
    render(dialogOf([row({ clientId: 0, clientName: '', clientAccepts: false })]))
    expect([screen.queryByText('Покупатель'), screen.queryByLabelText(/покупателя/)]).toEqual([null, null])
    expect(left()).toBe('Осталось заполнить: ИИН/БИН продавца')
    set(SELLER, '123456789012')
    expect(left()).toBe('Клиент в заказе не указан, приёмки не будет: коды сразу перейдут в «У клиента», отменить это нельзя.')
    fireEvent.click(submit())
    expect(onSubmit.mock.calls).toEqual([[{ sellerBin: '123456789012', operationType: 'Реализация', paperNumber: '', paperDate: '', buyers: [] }]])
  })

  it('товары: ТН ВЭД из правила — по строке на код, правила нет — прочерк и размеры накладной; в итогах — все строки и коды', () => {
    render(dialogOf([row()], { lines: [
      line({ count: 60, sizes: '36–41', rule: { tnved: '36–37: 6403911100; 38–41: 6403911800', document: '' } }),
      line({ sourceRow: 6, no: 2, article: 'NB-990', color: '', sizes: '40–45', rule: undefined }),
    ] }))
    const table = screen.getByRole('table', { name: 'Товары' }) as HTMLTableElement
    expect([...table.rows].map((one) => [...one.cells].map((cell) => cell.textContent))).toEqual([
      ['№', 'Товар', 'Размеры', 'Кодов', 'ТН ВЭД'],
      ['1', 'NB-574NB · Кроссовки, белый', '36–37', '60', '6403911100'],
      ['38–41', '6403911800'],
      ['2', 'NB-990NB · Кроссовки', '40–45', '24', '—'],
    ])
    expect(screen.getByText('Накладная № 7 · 2 строки · 84 кода')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Передать клиенту · 84 кода' })).toBeTruthy()
  })

  it('запрос идёт — поля и кнопки недоступны, окно не закрыть ни «Отменой», ни крестиком, ни Esc; ошибка — в окне, введённое на месте, закрыть можно', async () => {
    const user = userEvent.setup()
    const { rerender } = render(dialogOf([row()], { sellerBin: '123456789012' }))
    set(BUYER, '987654321098')
    const cancel = () => screen.getByRole('button', { name: 'Отмена' }) as HTMLButtonElement
    const inputs = () => [...screen.getByRole('dialog').querySelectorAll('input, select')].map((one) => one.matches(':disabled'))
    expect(inputs()).toEqual([false, false, false, false, false])
    expect(screen.queryByRole('alert')).toBeNull()

    rerender(dialogOf([row()], { sellerBin: '123456789012', busy: true }))
    expect(inputs()).toEqual([true, true, true, true, true])
    expect([cancel().disabled, submit().disabled, submit().getAttribute('aria-busy')]).toEqual([true, true, 'true'])
    await user.click(cancel())
    await user.click(screen.getByRole('button', { name: 'Закрыть' }))
    await user.keyboard('{Escape}')
    await user.click(submit())
    expect([onClose.mock.calls, onSubmit.mock.calls]).toEqual([[], []])

    rerender(dialogOf([row()], { sellerBin: '123456789012', error: 'Коды уже переданы' }))
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toBe('Коды уже переданы')
    expect([field(BUYER).value, submit().disabled]).toEqual(['987654321098', false])
    await user.click(cancel())
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
