// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { DeletedOrderPage } from './DeletedOrderPage'
import { DeletedOrder, FoundCode, Refusal, StuckRow, Summary, SummaryRow, Writeoff, warehouseApi } from './warehouseApi'
import { WarehousePage } from './WarehousePage'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./warehouseApi', () => ({ warehouseApi: { summary: vi.fn(), stuck: vi.fn(), writeoffs: vi.fn(), setOurs: vi.fn(), downloadCodes: vi.fn(), deleted: vi.fn(), deletedOrder: vi.fn(), refusals: vi.fn(), code: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const api = vi.mocked(warehouseApi)
const admin: User = { id: 1, name: 'Админ', email: 'admin@example.com', role: 'admin' }
const local = (month: number, day: number, hour = 12, minute = 0) => new Date(2026, month - 1, day, hour, minute).toISOString()

const total = (extra: Partial<SummaryRow>): SummaryRow => ({ id: 12, name: 'Клиент А', role: 'client', orders: 6, rows: 84, ordered: 12400, issued: 11200,
  applied: 9800, sent: 8600, cargo: 8500, importer: 7900, circulated: 7100, client: 6400, written: 340, ours: 220, ...extra })
const summary: Summary = {
  month: '2026-12',
  places: [
    { place: 'moderation', codes: 3550, rows: 32, orders: 3 }, { place: 'clients', codes: 4200, rows: 30, applied: 2100 },
    { place: 'cargo', codes: 1900, rows: 14, bills: 3 }, { place: 'importers', codes: 800, rows: 6, waiting: 800 },
    { place: 'transit', codes: 1901, rows: 13, bills: 2 }, { place: 'client', codes: 9300, rows: 60 },
  ],
  rows: [total({}), total({ id: 0, name: '', role: '', orders: 0, rows: 0, ordered: 0, issued: 10, applied: 0, sent: 0, cargo: 0, importer: 0, circulated: 0, client: 0, written: 50, ours: 50 })],
}
const stuckRow = (extra: Partial<StuckRow>): StuckRow => ({ kind: 'unapplied', client: 'Клиент В', fileId: 5, fileName: 'Сапоги зима.xlsx', billKind: '', billId: 0, rowNo: 0,
  since: local(12, 12), codes: 700, rows: 7, turn: 'Клиент В', turnNote: '', days: 18, limit: 14, ...extra })
const stuck = [
  stuckRow({}),
  stuckRow({ kind: 'bill', fileId: 0, fileName: '', billKind: 'cargo', billId: 79131, since: local(12, 14), turn: 'Логист 1', days: 16 }),
  stuckRow({ kind: 'disabled', fileId: 0, fileName: '', billKind: 'importer', billId: 20588, since: local(12, 21), turn: 'Администратор', turnNote: 'Импортёр 2 отключён', days: 9, limit: 0 }),
  stuckRow({ kind: 'free', fileName: 'Сапоги весна.xlsx', since: local(12, 25), turn: '', days: 5, limit: 2 }),
]
const writeoff = (extra: Partial<Writeoff>): Writeoff => ({ id: 5, at: local(12, 26, 11, 40), fileId: 1, fileName: 'Кроссовки осень.xlsx', deletedId: 0, client: 'Клиент А', sourceRow: 14, rowNo: 14,
  title: 'Кроссовки мужские, р. 42', rowsCount: 0, reason: 'edit', by: 'Импортёр 1', codes: 120, ours: false, issuedAt: local(12, 12),
  fields: [{ label: 'Цвет', before: 'чёрный', after: 'чёрный', changed: false }, { label: 'Размеры', before: '42', after: '43', changed: true }],
  instead: { state: 'issued', codes: 120, at: local(12, 27) }, ...extra })
const writeoffs = [
  writeoff({}),
  writeoff({ id: 9, fileName: 'Туфли пробный.xlsx', deletedId: 3, sourceRow: null, rowNo: null, title: '', rowsCount: 6, reason: 'deleted', codes: 100, ours: true, fields: [], instead: { state: 'gone', codes: 0, at: null } }),
  writeoff({ id: 0, fileId: 77, fileName: 'Старый.xlsx', reason: 'unknown', by: '', codes: 1, ours: true, fields: [], instead: { state: 'gone', codes: 0, at: null } }),
]
const deleted: DeletedOrder = { id: 3, fileId: 7, name: 'Туфли пробный.xlsx', sheet: 'Заказ', client: 'Клиент А', importer: 'Импортёр 1', author: 'Автор 1',
  createdAt: local(12, 15), deletedAt: local(12, 19, 15, 20), deletedBy: 'Импортёр 1', rows: 2, codes: 20, stage: 'received', writeoffId: 9 }
const refusal = (extra: Partial<Refusal>): Refusal => ({ at: local(12, 29, 10, 15), billKind: 'cargo', billId: 79122, from: 'Клиент А', to: 'Логист 1', what: 'shortage', codes: 20, total: 300,
  reason: 'Нет коробки 4', bySystem: false, outcome: 'resent', outcomeBillId: 79140, outcomeAt: local(12, 30), ...extra })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 30, 15, 0))
  window.history.replaceState(null, '', '/marking/warehouse')
  api.summary.mockResolvedValue(summary)
  api.stuck.mockResolvedValue(stuck)
  api.writeoffs.mockResolvedValue(writeoffs)
  api.deleted.mockResolvedValue([deleted])
  api.refusals.mockResolvedValue([refusal({}), refusal({ billId: 20609, billKind: 'importer', what: 'refusal', codes: 450, total: 450, reason: 'Не мой клиент', outcome: 'open', outcomeBillId: 0, outcomeAt: null })])
  api.setOurs.mockResolvedValue(undefined)
  api.downloadCodes.mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks() })

const user = userEvent.setup()
const open = (search = '') => {
  window.history.replaceState(null, '', `/marking/warehouse${search}`)
  render(<WarehousePage user={admin} onLogout={() => {}} />)
}
// Ячейки строки таблицы, где есть текст.
const cells = async (table: string, text: string) =>
  within(await rowOf(table, text)).getAllByRole('cell').map((cell) => cell.textContent)
const rowOf = async (table: string, text: string) => (within(await screen.findByRole('table', { name: table })).getAllByText(text)[0]).closest('tr') as HTMLElement

describe('WarehousePage', () => {
  it('плашки «где коды сейчас» — шесть мест со словами по числу, не кнопки; числа на вкладках — длины списков', async () => {
    open()
    const places = await screen.findByRole('region', { name: 'Где коды сейчас' })
    expect([...places.children].map((place) => [...place.querySelectorAll('.mkl-place-text > span')].map((line) => line.textContent))).toEqual([
      ['На модерации', '3 550 кодов', '32 строки · 3 заказа'],
      ['У клиентов', '4 200 кодов', '30 строк · нанесено 2 100'],
      ['У логистики', '1 900 кодов', '14 строк · 3 накладные'],
      ['У импортёров', '800 кодов', '6 строк · ждут ввода в оборот'],
      ['Едут клиенту', '1 901 код', '13 строк · 2 накладные'],
      ['У клиента', '9 300 кодов', '60 строк · приняты'],
    ])
    expect(within(places).queryByRole('button')).toBeNull()
    await waitFor(() => expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Итоги', 'Зависло4', 'Списанные3', 'Удалённые заказы1', 'Отказы и недостачи2']))
  })

  it('итоги: текущий месяц, этапы — от выданных, «К оплате» — выдано без списанного за наш счёт (меньше нуля — вернуть клиенту); итоговая строка', async () => {
    open()
    expect(await cells('Итоги', 'Клиент А')).toEqual(['1', 'Клиент Аклиент', '6', '84', '12 400', '11 200', '9 80088%', '8 60077%', '8 50076%', '7 90071%', '7 10063%', '6 40057%', '340220 за наш счёт', '10 980'])
    expect((await cells('Итоги', 'Без клиента')).at(-1)).toBe('-40')
    expect((await cells('Итоги', 'Итого за декабрь')).slice(2)).toEqual(['6', '84', '12 400', '11 210', '9 80087%', '8 60077%', '8 50076%', '7 90070%', '7 10063%', '6 40057%', '390270 за наш счёт', '10 940'])
    expect(api.summary).toHaveBeenCalledExactlyOnceWith('2026-12', 'client')
  })

  it('«По импортёрам» и месяц меняют запрос и адрес', async () => {
    open()
    await screen.findByRole('table', { name: 'Итоги' })
    await user.click(screen.getByRole('radio', { name: 'По импортёрам' }))
    expect(api.summary).toHaveBeenLastCalledWith('2026-12', 'importer')
    expect(await screen.findByRole('columnheader', { name: 'Импортёр' })).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Месяц'), { target: { value: '2026-11' } })
    expect(window.location.search).toBe('?by=importer&month=2026-11')
    expect(api.summary).toHaveBeenLastCalledWith('2026-11', 'importer')
    for (const list of [api.writeoffs, api.deleted, api.refusals]) expect(list).toHaveBeenLastCalledWith('2026-11')
    expect(api.stuck).toHaveBeenCalledOnce()
  })

  it('упал один запрос — ошибка только на его вкладке, «Повторить» перечитывает', async () => {
    api.stuck.mockRejectedValueOnce(new Error('Сбой базы'))
    open()
    expect(await screen.findByRole('table', { name: 'Итоги' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()

    await user.click(screen.getByRole('tab', { name: 'Зависло' }))
    expect(screen.getByRole('alert').textContent).toContain('Сбой базы')
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('table', { name: 'Зависло' })).toBeTruthy()
  })

  it('«Зависло»: заказ — ссылкой, накладная — текстом, чей ход и срок', async () => {
    open('?tab=stuck')
    expect(await cells('Зависло', 'Сапоги зима.xlsx')).toEqual(['1', 'Коды не нанесены', 'Клиент В', 'Сапоги зима.xlsxкоды выданы 12.12', '700', '7', 'Клиент В', '18 днейсрок 14'])
    expect(await cells('Зависло', 'Накладная № 79131')).toEqual(['2', 'Накладная не принята', 'Клиент В', 'Накладная № 79131отправлена логистике 14.12', '700', '7', 'Логист 1', '16 днейсрок 14'])
    expect((await cells('Зависло', 'Накладная № 20588')).slice(3)).toEqual(['Накладная № 20588у импортёра, отключён 21.12', '700', '7', 'АдминистраторИмпортёр 2 отключён', '9 днейсразу'])
    expect((await cells('Зависло', 'Сапоги весна.xlsx')).slice(6)).toEqual(['Никто не взялимпортёр не назначен', '5 днейсрок 2'])
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/marking', '/marking/5', '/marking/5'])
  })

  it('«Зависло»: просьба добавить строки — сколько строк просят и с какого дня', async () => {
    api.stuck.mockResolvedValue([stuckRow({ kind: 'rows', fileName: 'Ботинки.xlsx', since: local(12, 24), codes: 0, rows: 3, turn: 'Импортёр 1', days: 6, limit: 2 })])
    open('?tab=stuck')
    expect(await cells('Зависло', 'Ботинки.xlsx')).toEqual(['1', 'Просят добавить строки', 'Клиент В', 'Ботинки.xlsxпросьба от 24.12', '0', '3', 'Импортёр 1', '6 днейсрок 2'])
  })

  it('«Списанные»: сумма месяца; строка раскрывается — что изменилось, старые коды, скачивание', async () => {
    open('?tab=writeoffs')
    expect(await cells('Списанные', 'Кроссовки осень.xlsx')).toEqual(['', '26.12, 11:40', 'Клиент А', 'Кроссовки осень.xlsxстрока 14 · Кроссовки мужские, р. 42', 'Правка строкипросил клиент', '120', 'Импортёр 1', 'Выданы новые120 кодов, 27.12', 'Клиент'])
    expect((await cells('Списанные', 'Туфли пробный.xlsx')).slice(3)).toEqual(['Туфли пробный.xlsxвесь заказ · 6 строк', 'Заказ удалён', '100', 'Импортёр 1', 'Открыть заказ', 'За наш счёт'])
    expect(screen.getByRole('link', { name: 'Открыть заказ' }).getAttribute('href')).toBe('/marking/warehouse/deleted/3')
    expect(screen.getByText(/из них/).textContent).toBe('Списано 221 код, из них 101 за наш счёт')

    await user.click(screen.getByRole('button', { name: /Кроссовки осень/ }))
    const changes = screen.getByRole('table', { name: 'Что изменилось в строке' })
    expect([...changes.querySelectorAll('.mkw-changed')].map((row) => row.textContent)).toEqual(['Размеры4243'])
    expect(screen.getByText('120 кодов, выданы 12.12.2026')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Скачать списанные коды' }))
    expect(api.downloadCodes).toHaveBeenCalledExactlyOnceWith(5)
  })

  it('кто платит: новое значение сразу в строке и на сервере, итоги месяца перечитываются', async () => {
    open('?tab=writeoffs')
    await user.click(await rowOf('Списанные', 'Кроссовки осень.xlsx'))
    await user.click(screen.getByRole('radio', { name: 'За наш счёт' }))

    expect(api.setOurs).toHaveBeenCalledExactlyOnceWith(5, true)
    expect((await cells('Списанные', 'Кроссовки осень.xlsx')).at(-1)).toBe('За наш счёт')
    await waitFor(() => expect(api.summary).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('сервер не сменил плательщика — ошибка и прежнее значение, итоги не перечитываются', async () => {
    api.setOurs.mockRejectedValue(new Error('Списание не найдено'))
    open('?tab=writeoffs')
    await user.click(await rowOf('Списанные', 'Кроссовки осень.xlsx'))
    await user.click(screen.getByRole('radio', { name: 'За наш счёт' }))

    expect((await screen.findByRole('alert')).textContent).toContain('Списание не найдено')
    expect((await cells('Списанные', 'Кроссовки осень.xlsx')).at(-1)).toBe('Клиент')
    expect(api.summary).toHaveBeenCalledOnce()
  })

  it('ушли со вкладки раньше отказа сервера — ошибка всё равно видна', async () => {
    let refuse = (_: Error) => {}
    api.setOurs.mockReturnValue(new Promise((_, reject) => { refuse = reject }))
    open('?tab=writeoffs')
    await user.click(await rowOf('Списанные', 'Кроссовки осень.xlsx'))
    await user.click(screen.getByRole('radio', { name: 'За наш счёт' }))
    await user.click(screen.getByRole('tab', { name: /Зависло/ }))
    refuse(new Error('Списание не найдено'))

    expect((await screen.findByRole('alert')).textContent).toContain('Плательщик не сменён: Списание не найдено')
  })

  it('ушли в поиск кода раньше отказа сервера — ошибка всё равно видна', async () => {
    let refuse = (_: Error) => {}
    api.setOurs.mockReturnValue(new Promise((_, reject) => { refuse = reject }))
    api.code.mockRejectedValue(new Error('нет'))
    open('?tab=writeoffs')
    await user.click(await rowOf('Списанные', 'Кроссовки осень.xlsx'))
    await user.click(screen.getByRole('radio', { name: 'За наш счёт' }))
    await user.type(screen.getByRole('searchbox'), '0104{Enter}')
    refuse(new Error('Списание не найдено'))

    await waitFor(() => expect(screen.getAllByRole('alert').map((alert) => alert.textContent).join(' ')).toContain('Плательщик не сменён: Списание не найдено'))
  })

  it('событие не записано (id 0) — ни плательщика, ни скачивания; заказа нет — не ссылка', async () => {
    open('?tab=writeoffs')
    await user.click(await rowOf('Списанные', 'Старый.xlsx'))
    expect(screen.getByText('Старые коды')).toBeTruthy()
    expect(screen.queryByRole('radiogroup')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Скачать списанные коды' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Старый.xlsx' })).toBeNull()
  })

  it('«Удалённые заказы»: строка открывает снимок', async () => {
    open('?tab=deleted')
    expect(await cells('Удалённые заказы', 'Туфли пробный.xlsx')).toEqual(['1', '19.12.2026, 15:20', 'Импортёр 1', 'Клиент А', 'Туфли пробный.xlsxлист «Заказ» · создан 15.12', '2', '20', 'Маркировки получены'])
    await user.click(await rowOf('Удалённые заказы', 'Туфли пробный.xlsx'))
    expect(window.location.pathname).toBe('/marking/warehouse/deleted/3')
  })

  it('«Отказы и недостачи»: недостача — из скольких, чем закончилось', async () => {
    open('?tab=refusals')
    expect(await cells('Отказы и недостачи', '№ 79122')).toEqual(['1', '29.12, 10:15', '№ 79122', 'Клиент А → Логист 1', 'Недостача', '20 из 300', 'Нет коробки 4', 'Отправлена снованакладная № 79140, 30.12'])
    expect((await cells('Отказы и недостачи', '№ 20609')).slice(4)).toEqual(['Отказ', '450', 'Не мой клиент', 'Не закрыто'])
  })

  it('пустые списки — короткий текст', async () => {
    api.writeoffs.mockResolvedValue([])
    open('?tab=writeoffs')
    expect(await screen.findByText('За этот месяц списаний нет')).toBeTruthy()
  })
})

describe('WarehousePage: списанная строка, которой больше нет', () => {
  it('без «Стало»: только какой строка была', async () => {
    api.writeoffs.mockResolvedValue([writeoff({ instead: { state: 'gone', codes: 0, at: null }, fields: [{ label: 'Цвет', before: 'чёрный', after: '', changed: true }] })])
    open('?tab=writeoffs')
    await user.click(await rowOf('Списанные', 'Кроссовки осень.xlsx'))
    const before = await screen.findByRole('table', { name: 'Строка до списания' })
    expect(within(before).getAllByRole('row').map((row) => [...row.children].map((cell) => cell.textContent))).toEqual([['Поле', 'Было'], ['Цвет', 'чёрный']])
    expect(screen.queryByRole('table', { name: 'Что изменилось в строке' })).toBeNull()
  })
})

describe('WarehousePage: поиск кода', () => {
  const code: FoundCode = { found: true, code: '0104607', written: false, fileId: 1, fileName: 'Кроссовки осень.xlsx', deletedId: 0, client: 'Клиент А', sourceRow: 9, rowNo: 9, title: 'Кроссовки мужские, р. 41', where: 'client', steps: [
    { what: 'issued', at: local(12, 12, 10, 2), who: 'Импортёр 1', billKind: '', billId: 0, note: '' },
    { what: 'applied', at: null, who: 'Клиент А', billKind: '', billId: 0, note: '' },
    { what: 'client', at: local(12, 24, 9, 45), who: 'Клиент А', billKind: 'client', billId: 7183, note: '' },
  ] }

  it('Enter ищет код (в адресе ?code=): факты и путь вместо вкладок; «Склад» возвращает вкладки', async () => {
    api.code.mockResolvedValue(code)
    open('?tab=stuck')
    await user.type(screen.getByRole('searchbox'), ' 0104607 {Enter}')

    expect(api.code).toHaveBeenCalledExactlyOnceWith('0104607')
    expect(window.location.search).toBe('?tab=stuck&code=0104607')
    expect(await cells('Путь кода', 'Выдан')).toEqual(['1', '12.12.2026, 10:02', 'Выдан', 'Импортёр 1', 'заказ «Кроссовки осень.xlsx», строка 9'])
    expect(await cells('Путь кода', 'Нанесён')).toEqual(['2', '—', 'Нанесён', 'Клиент А', 'отметка «Коды нанесены»'])
    expect(await cells('Путь кода', 'Принят клиентом')).toEqual(['3', '24.12.2026, 09:45', 'Принят клиентом', 'Клиент А', 'накладная № 7183'])
    expect(screen.getByText('У клиента — принят 24.12')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Кроссовки осень.xlsx' }).getAttribute('href')).toBe('/marking/1')
    expect(screen.queryByRole('tablist')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Склад' }))
    expect(window.location.search).toBe('?tab=stuck')
    expect(await screen.findByRole('table', { name: 'Зависло' })).toBeTruthy()
  })

  it('списанный код удалённого заказа: причина и ссылка на снимок', async () => {
    api.code.mockResolvedValue({ ...code, written: true, where: 'written', deletedId: 3, steps: [code.steps[0], { what: 'written', at: local(12, 19), who: 'Импортёр 1', billKind: '', billId: 0, note: 'deleted' }] })
    open('?code=0104607')
    expect((await cells('Путь кода', 'Списан')).at(-1)).toBe('Заказ удалён')
    expect(screen.getByText('Списан 19.12')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Кроссовки осень.xlsx' }).getAttribute('href')).toBe('/marking/warehouse/deleted/3')
  })

  it('не найден', async () => {
    api.code.mockResolvedValue({ found: false })
    open('?code=123')
    expect(await screen.findByText('Код не найден')).toBeTruthy()
  })
})

describe('DeletedOrderPage', () => {
  it('красная плашка, факты и строки заказа; из действий — только скачать списанные коды; назад — в удалённые того же месяца', async () => {
    api.deletedOrder.mockResolvedValue({ ...deleted, sentAt: null, fields: [{ key: 'name', label: 'Наименование' }, { key: 'totalPairs', label: 'Количество, пар' }], lines: [
      { no: 1, values: { name: 'Туфли женские', totalPairs: '20' }, pairs: 20, stage: 'received', stageNote: '', marks: 20, applied: false },
      { no: 2, values: {}, pairs: 1000, stage: 'rejected', stageNote: 'Нет состава', marks: 0, applied: false },
    ] })
    render(<DeletedOrderPage user={admin} deletedId={3} onLogout={() => {}} />)

    expect((await screen.findByRole('alert')).textContent).toContain('Заказ удалён 19.12.2026, 15:20 — Импортёр 1Списано 20 кодов. Заказ виден только администратору, изменить его нельзя.')
    expect(api.deletedOrder).toHaveBeenCalledWith(3)
    expect(screen.getByText('Автор 1')).toBeTruthy()
    const rows = within(screen.getByRole('table', { name: 'Строки заказа' })).getAllByRole('row').map((row) => [...row.children].map((cell) => cell.textContent))
    expect(rows).toEqual([
      ['№', 'Наименование', 'Пар', 'Статус при удалении', 'Кодов списано'],
      ['1', 'Туфли женские', '20', 'Получена', '20'],
      ['2', '—', '1 000', 'ОтклоненаНет состава', '0'],
      ['Итого: 2 строки', '1 020', '', '20'],
    ])
    expect(screen.getAllByRole('button')).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Скачать списанные коды' }))
    expect(api.downloadCodes).toHaveBeenCalledExactlyOnceWith(9)
    expect(screen.getByRole('link', { name: 'Склад маркировок' }).getAttribute('href')).toBe('/marking/warehouse?tab=deleted&month=2026-12')
  })

  it('нет такого — «Заказ не найден»', async () => {
    api.deletedOrder.mockRejectedValue(Object.assign(new Error('Не найдено'), { status: 404 }))
    render(<DeletedOrderPage user={admin} deletedId={99} onLogout={() => {}} />)
    expect(await screen.findByRole('heading', { name: 'Заказ не найден' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
