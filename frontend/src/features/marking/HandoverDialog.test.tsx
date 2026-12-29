// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CirculationLine } from './circulation'
import { HandoverDialog } from './HandoverDialog'
import type { BillProgress } from './importerShipmentsApi'
import { markingApi } from './markingApi'

vi.mock('./markingApi', () => ({ markingApi: { clients: vi.fn() } }))

const line = (extra: Partial<CirculationLine> = {}): CirculationLine => ({
  fileId: 1, sourceRow: 5, count: 24, no: 1, brand: 'NB', article: 'NB-574', name: 'Кроссовки', color: 'Белый', sizes: '36–37', rule: { tnved: '36–37: 6403911100', document: '' }, ...extra,
})
const row = (extra: Partial<BillProgress> = {}): BillProgress =>
  ({ fileId: 1, sourceRow: 5, accepted: 0, circulated: 24, clientWaiting: 0, handed: 0, clientName: 'ИП Сёмин', clientAccepts: true, returned: null, clientId: 5, ...extra })
// Второй клиент той же накладной; ИИН/БИН не запомнен.
const alfa = (extra: Partial<BillProgress> = {}) => row({ sourceRow: 6, clientId: 3, clientName: 'ТОО Альфа', ...extra })

const onClose = vi.fn()
const onSubmit = vi.fn()
// Список клиентов не пришёл — выбирать не из кого: в списке покупателя только клиент заказа.
beforeEach(() => { vi.resetAllMocks(); vi.mocked(markingApi.clients).mockReturnValue(new Promise(() => {})) })
afterEach(cleanup)

type State = { open?: boolean; lines?: CirculationLine[]; sellerBin?: string; busy?: boolean; error?: string; recall?: boolean }
const dialogOf = (rows: BillProgress[], { open = true, lines = [line()], sellerBin = '', busy = false, error = '', recall }: State = {}) =>
  <HandoverDialog open={open} id={7} lines={lines} rows={rows} seller="ТОО Импорт" sellerBin={sellerBin} recall={recall} busy={busy} error={error} onClose={onClose} onSubmit={onSubmit} />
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
    expect(dialog.getByText('Продавец').querySelector('span')?.textContent).toBe('ТОО Импорт')
    expect([...(dialog.getByLabelText('Покупатель') as HTMLSelectElement).options].map((option) => option.text)).toEqual(['ИП Сёмин'])
    expect([field(SELLER).value, field(BUYER).value]).toEqual(['111111111111', '987654321098'])
    expect([left(), submit().disabled, sample()]).toEqual([READY, false, null])
    fireEvent.click(screen.getByRole('button', { name: 'Передать клиенту · 24 кода' }))
    expect(onSubmit.mock.calls).toEqual([[{ sellerBin: '111111111111', operationType: 'Реализация', paperNumber: '', paperDate: '', buyers: [{ clientId: 5, bin: '987654321098' }] }]])
  })

  it('recall (администратор за отключённого импортёра) — внизу про отзыв накладной, а не про возврат кодов «к вам»', () => {
    render(dialogOf([row({ clientBin: '987654321098' })], { sellerBin: '111111111111', recall: true }))
    expect([left(), submit().disabled]).toEqual(['Клиент — «ИП Сёмин». Если ошиблись, накладную можно отозвать, пока клиент её не принял. Если вход клиента отключён, коды сразу перейдут в «У клиента», отменить это нельзя.', false])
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
    expect(inputs()).toEqual([false, false, false, false, false, false])
    expect(screen.queryByRole('alert')).toBeNull()

    rerender(dialogOf([row()], { sellerBin: '123456789012', busy: true }))
    expect(inputs()).toEqual([true, true, true, true, true, true])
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

describe('HandoverDialog: другой покупатель', () => {
  const TEST_BIN = '123456789012', OTHER_BIN = '987654321001'
  const own = row({ clientId: 1, clientName: 'Тест Клиент', clientBin: TEST_BIN })
  const second = row({ sourceRow: 6, clientId: 2, clientName: 'Второй Клиент', clientBin: '222222222222' })
  const CLIENTS = [
    { id: 9, name: 'Яркий Клиент' }, { id: 7, name: 'Другой Клиент', bin: OTHER_BIN }, { id: 8, name: 'Клиент Без Входа', noLogin: true },
    { id: 2, name: 'Второй Клиент', bin: '222222222222' }, { id: 1, name: 'Тест Клиент', bin: TEST_BIN },
  ]
  const picker = (name = 'Покупатель') => screen.getByRole('combobox', { name }) as HTMLSelectElement
  const names = () => [...picker().options].map((option) => option.text)
  // Выбранному вместо клиента заказа с отключённым входом сервер откажет — оговорки про «сразу у клиента» нет.
  const readyFor = (name: string) => READY.replace('ИП Сёмин', name).replace(/ Если вход клиента отключён.*$/, '')
  const sentBuyers = () => onSubmit.mock.calls.map(([details]) => details.buyers)
  // Окно со списком клиентов: он приходит после открытия.
  async function openWith(rows: BillProgress[]) {
    vi.mocked(markingApi.clients).mockResolvedValue(CLIENTS)
    render(dialogOf(rows, { sellerBin: '111111111111' }))
    await screen.findAllByRole('option', { name: 'Другой Клиент' })
    return userEvent.setup()
  }

  it('в списке первым клиент заказа, он и выбран; остальные — по имени, клиентов без входа нет', async () => {
    await openWith([own])
    expect([names(), screen.queryByRole('alert')]).toEqual([['Тест Клиент', 'Второй Клиент', 'Другой Клиент', 'Яркий Клиент'], null])
    expect(picker().selectedOptions[0].text).toBe('Тест Клиент')
  })

  it('выбран другой — его запомненный ИИН/БИН в поле, внизу его имя, уходит он и клиент заказа; вернули клиента заказа — его номер снова в поле, orderClientId нет', async () => {
    // Клиент заказа не входит в систему, выбранный — входит: внизу — про приёмку.
    const user = await openWith([{ ...own, clientAccepts: false }])
    expect(left()).toBe('Клиент — «Тест Клиент». Приёмки не будет: коды сразу перейдут в «У клиента», отменить это нельзя.')

    await user.selectOptions(picker(), 'Другой Клиент')
    expect([picker().selectedOptions[0].text, field(BUYER).value, left()]).toEqual(['Другой Клиент', OTHER_BIN, readyFor('Другой Клиент')])
    await user.click(submit())
    await user.selectOptions(picker(), 'Тест Клиент')
    expect([field(BUYER).value, left()]).toEqual([TEST_BIN, 'Клиент — «Тест Клиент». Приёмки не будет: коды сразу перейдут в «У клиента», отменить это нельзя.'])
    await user.click(submit())
    expect(sentBuyers()).toStrictEqual([[{ clientId: 7, orderClientId: 1, bin: OTHER_BIN }], [{ clientId: 1, bin: TEST_BIN }]])
  })

  it('правка ИИН/БИН остаётся у своего покупателя: к другому не переезжает, вернули — снова в поле', async () => {
    const user = await openWith([own])
    set(BUYER, '555555555555')
    await user.selectOptions(picker(), 'Яркий Клиент')
    // Его ИИН/БИН не запомнен — вписать.
    expect([field(BUYER).value, left(), submit().disabled]).toEqual(['', 'Осталось заполнить: ИИН/БИН покупателя', true])
    set(BUYER, '777777777777')
    await user.selectOptions(picker(), 'Другой Клиент')
    expect(field(BUYER).value).toBe(OTHER_BIN)
    await user.selectOptions(picker(), 'Тест Клиент')
    expect(field(BUYER).value).toBe('555555555555')
    await user.selectOptions(picker(), 'Яркий Клиент')
    expect(field(BUYER).value).toBe('777777777777')
  })

  it('список не загрузился — в нём только клиент заказа, передать ему можно; открыли снова — запрос повторён, пришёл — больше не запрашивается', async () => {
    vi.mocked(markingApi.clients).mockRejectedValueOnce(new Error('Нет связи')).mockResolvedValue(CLIENTS)
    const { rerender } = render(dialogOf([own], { open: false, sellerBin: '111111111111' }))
    expect(markingApi.clients).not.toHaveBeenCalled()
    const reopen = (open: boolean) => rerender(dialogOf([own], { open, sellerBin: '111111111111' }))
    await act(async () => reopen(true))
    expect([names(), screen.getByRole('alert').textContent]).toEqual([['Тест Клиент'], 'Список клиентов не загрузился. Чтобы выбрать другого покупателя, откройте окно заново'])
    fireEvent.click(submit())
    expect(sentBuyers()).toStrictEqual([[{ clientId: 1, bin: TEST_BIN }]])

    reopen(false)
    await act(async () => reopen(true))
    expect([names(), screen.queryByRole('alert')]).toEqual([['Тест Клиент', 'Второй Клиент', 'Другой Клиент', 'Яркий Клиент'], null])
    reopen(false)
    await act(async () => reopen(true))
    expect(markingApi.clients).toHaveBeenCalledTimes(2)
  })

  it('клиентов заказов двое, обоим выбран один покупатель — ИИН/БИН у него один, внизу он один раз, уходят две записи', async () => {
    const user = await openWith([own, second])
    await user.selectOptions(picker('Покупатель «Тест Клиент»'), 'Яркий Клиент')
    await user.selectOptions(picker('Покупатель «Второй Клиент»'), 'Яркий Клиент')
    const bins = () => screen.getAllByLabelText(`${BUYER} «Яркий Клиент»`) as HTMLInputElement[]
    expect([bins().map((one) => one.value), left()]).toEqual([['', ''], 'Осталось заполнить: ИИН/БИН покупателя «Яркий Клиент»'])
    fireEvent.change(bins()[0], { target: { value: '777777777777' } })
    expect([bins().map((one) => one.value), left()]).toEqual([['777777777777', '777777777777'], readyFor('Яркий Клиент')])
    await user.click(submit())
    expect(sentBuyers()).toStrictEqual([[{ clientId: 9, orderClientId: 1, bin: '777777777777' }, { clientId: 9, orderClientId: 2, bin: '777777777777' }]])
  })
})
