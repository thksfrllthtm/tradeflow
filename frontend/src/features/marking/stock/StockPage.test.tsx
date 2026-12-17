// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { CargoStockRow, ImporterShipment, importerShipmentsApi } from '../importerShipmentsApi'
import { MarkingFileSummary, markingApi } from '../markingApi'
import { Shipment, ShipmentItem, StockRow, shipmentsApi } from '../shipmentsApi'
import { StockPage } from './StockPage'
import { stockSelection } from './stockSelection'
import { cargoSide } from './stockSide'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('../shipmentsApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shipmentsApi')>()
  return { shipmentsApi: { ...actual.shipmentsApi, stock: vi.fn(), shipments: vi.fn(), cargos: vi.fn(), send: vi.fn() } }
})
vi.mock('../markingApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../markingApi')>()
  return { markingApi: { ...actual.markingApi, files: vi.fn() } }
})
vi.mock('../importerShipmentsApi', () => ({ importerShipmentsApi: { stock: vi.fn(), shipments: vi.fn(), importers: vi.fn(), send: vi.fn(), byKey: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const client: User = { id: 3, name: 'ИП Сёмин', email: 'client@example.com', role: 'client' }
const stock = vi.mocked(shipmentsApi.stock)
const shipments = vi.mocked(shipmentsApi.shipments)
const orders = vi.mocked(markingApi.files)

const LONG = '广州鞋业-2026冬季女鞋订单-最终版-客户确认(3).xlsx'
const NAMES: Record<number, [string, string]> = {
  1: ['Детская обувь, партия 1.xlsx', '2026-12-10T08:00:00Z'],
  2: ['Обувь осень, партия 3.xlsx', '2026-12-09T08:00:00Z'],
  3: ['999-202782销售单(1).xlsx', '2026-12-02T08:00:00Z'],
  4: [LONG, '2026-12-01T08:00:00Z'],
  5: ['Зима женская, дозаказ.xlsx', '2026-11-28T08:00:00Z'],
  6: ['999-202641销售单.xlsx', '2026-11-14T08:00:00Z'],
}
const row = (fileId: number, sourceRow: number, counts: Partial<Pick<StockRow, 'stock' | 'sent' | 'accepted'>>): StockRow =>
  ({ fileId, sourceRow, fileName: NAMES[fileId][0], fileCreatedAt: NAMES[fileId][1], name: `Товар ${sourceRow}`, article: '', sizes: '', stock: 0, sent: 0, accepted: 0, ...counts })
// Как на макете: на складе 469, ждут приёмки 190, у карго 781; сервер отдаёт файлы не по дате.
const rows = (): StockRow[] => [
  row(3, 1, { stock: 100, sent: 10, accepted: 65 }), row(3, 2, { stock: 25 }),
  row(1, 1, { stock: 200 }), row(1, 2, { stock: 40 }),
  row(2, 1, { stock: 40 }),
  row(4, 1, { stock: 64, accepted: 96 }),
  row(6, 1, { accepted: 620 }),
  row(5, 1, { sent: 180 }),
]
const item = (fileId: number, sourceRow: number, count: number): ShipmentItem =>
  ({ fileId, fileName: NAMES[fileId][0], sourceRow, name: `Товар ${sourceRow}`, article: '', sizes: '', count })
const shipment = (id: number, status: Shipment['status'], cargoName: string, createdAt: string, items: ShipmentItem[], extra: Partial<Shipment> = {}): Shipment => ({
  id, status, note: '', clientId: 3, clientName: 'ИП Сёмин', cargoId: 7, cargoName, codeCount: items.reduce((sum, one) => sum + one.count, 0), createdAt,
  decidedAt: status === 'sent' ? null : createdAt.replace('T08', 'T20'), items, rejectedBySystem: false, cargoDeleted: false, ...extra,
})
const REASON = 'Не тот рейс, отправьте после 20 декабря'
// Новые сверху; отклонённая №5 — коды строки 4:1 снова на складе.
const list = (): Shipment[] => [
  shipment(7, 'sent', 'Урумчи Логистик', '2026-12-13T08:00:00Z', [item(5, 1, 180)]),
  shipment(6, 'sent', 'Хоргос Карго', '2026-12-12T08:00:00Z', [item(3, 1, 10)]),
  shipment(5, 'rejected', 'Урумчи Логистик', '2026-12-11T08:00:00Z', [item(4, 1, 64)], { note: REASON }),
  shipment(4, 'accepted', 'Урумчи Логистик', '2026-12-05T08:00:00Z', [item(3, 1, 65), item(4, 1, 96)]),
  shipment(3, 'accepted', 'Урумчи Логистик', '2026-11-20T08:00:00Z', [item(6, 1, 620)]),
  shipment(2, 'accepted', 'Старое Карго', '2026-11-01T08:00:00Z', [item(6, 1, 1)]),
]

beforeEach(() => {
  vi.resetAllMocks()
  stockSelection.reset()
  window.history.replaceState(null, '', '/marking/stock')
  stock.mockResolvedValue(rows())
  shipments.mockResolvedValue(list())
  orders.mockResolvedValue([])
  // Полоса отправки загружает список карго.
  vi.mocked(shipmentsApi.cargos).mockResolvedValue([{ id: 7, name: 'Урумчи Логистик' }, { id: 8, name: 'Хоргос Карго' }])
})
afterEach(cleanup)

async function openStock() {
  const actor = userEvent.setup()
  render(<StockPage user={client} onLogout={() => undefined} />)
  await screen.findByRole('region', { name: 'Файлы' })
  return actor
}

const readyTable = () => screen.getByRole('table', { name: 'Файлы, которые можно отправить' })
const doneTable = () => screen.getByRole('table', { name: 'Файлы, отправленные полностью' })
const names = (table: HTMLElement) => within(table).getAllByRole('rowheader').map((cell) => cell.querySelector('.stk-file-name')?.textContent)
const fileRow = (name: string) => screen.getByRole('link', { name }).closest('tr') as HTMLTableRowElement
const fileBox = (name: string) => screen.getByRole('checkbox', { name: `Отметить файл ${name}` }) as HTMLInputElement
const checkAll = () => screen.getByRole('checkbox', { name: /^Отметить все/ }) as HTMLInputElement
// Подпись файла, как её читает диктор: видимое «, N строк» (aria-hidden) — повтор текста sr-only за датой.
function sub(name: string) {
  const copy = fileRow(name).querySelector('.stk-file-sub')?.cloneNode(true) as HTMLElement | undefined
  copy?.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove())
  return copy?.textContent
}
const transfers = () => screen.getByRole('region', { name: 'Передачи' })
const banner = () => screen.queryByRole('region', { name: 'Отклонённая передача' })

describe('StockPage: состояния', () => {
  it('загрузка — заготовка и «Загружаем склад…», файлов и баннера ещё нет', async () => {
    stock.mockReturnValue(new Promise(() => {}))
    render(<StockPage user={client} onLogout={() => undefined} />)

    expect(screen.getByRole('status').textContent).toBe('Загружаем склад…')
    expect(screen.getByRole('heading', { name: 'Склад' })).toBeTruthy()
    expect(screen.getByText('Коды маркировки, которые готовы к передаче логистике')).toBeTruthy()
    expect(screen.queryByRole('table', { name: /Файлы/ })).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('ошибка загрузки — «Не удалось загрузить склад» и «Повторить», а не пустой склад; повтор загружает снова', async () => {
    stock.mockRejectedValueOnce(new Error('сеть недоступна'))
    const actor = userEvent.setup()
    render(<StockPage user={client} onLogout={() => undefined} />)

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Не удалось загрузить склад')
    expect(screen.queryByText(/Кодов пока нет/)).toBeNull()

    await actor.click(within(alert).getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('table', { name: 'Файлы, которые можно отправить' })).toBeTruthy()
    expect(stock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('не пришли передачи — тоже ошибка, а не склад без передач', async () => {
    shipments.mockRejectedValue(new Error('сеть недоступна'))
    render(<StockPage user={client} onLogout={() => undefined} />)

    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось загрузить склад')
  })

  it('склад пуст, но заказ есть — «Кодов пока нет, заказ в работе», три остановки и «Открыть «Маркировки»»', async () => {
    stock.mockResolvedValue([])
    shipments.mockResolvedValue([])
    orders.mockResolvedValue([{ id: 1 } as MarkingFileSummary])
    render(<StockPage user={client} onLogout={() => undefined} />)

    expect(await screen.findByRole('heading', { name: 'Кодов пока нет, заказ в работе' })).toBeTruthy()
    expect(screen.getByText(/Сотрудник TradeFlow проверяет данные/)).toBeTruthy()
    expect([...document.querySelectorAll('.stk-legend-text')].map((text) => text.textContent))
      .toEqual(['На складе: коды готовы, можно отправить', 'Ждут приёмки: логистика ещё не ответила', 'У логистики: коды приняты'])
    expect(document.querySelectorAll('.stk-legend .stk-dot.empty')).toHaveLength(3)
    expect(screen.getByRole('link', { name: 'Открыть «Маркировки»' }).getAttribute('href')).toBe('/marking')
    expect(screen.queryByRole('region', { name: 'Передачи' })).toBeNull()
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('склад пуст и заказов нет — «Кодов пока нет», «Загрузите заказ в разделе «Маркировки»» и та же кнопка', async () => {
    stock.mockResolvedValue([])
    render(<StockPage user={client} onLogout={() => undefined} />)

    expect(await screen.findByRole('heading', { name: 'Кодов пока нет' })).toBeTruthy()
    expect(screen.getByText('Загрузите заказ в разделе «Маркировки»')).toBeTruthy()
    expect(screen.queryByText(/заказ в работе/)).toBeNull()
    expect(screen.getByRole('link', { name: 'Открыть «Маркировки»' }).getAttribute('href')).toBe('/marking')
    expect(orders).toHaveBeenCalledTimes(1)
  })

  it('склад не пуст — заказы не запрашиваются', async () => {
    await openStock()
    expect(orders).not.toHaveBeenCalled()
  })
})

describe('StockPage: файлы', () => {
  it('две группы с числом файлов, внутри новые сверху', async () => {
    await openStock()

    expect(screen.getAllByRole('heading', { level: 2 }).map((head) => head.textContent)).toEqual(['Можно отправить', 'Отправлено полностью', 'Передачи'])
    expect([...document.querySelectorAll('.stk-group-head span')].map((span) => span.textContent)).toEqual(['4 файла', '2 файла'])
    expect(names(readyTable())).toEqual([NAMES[1][0], NAMES[2][0], NAMES[3][0], LONG])
    expect(names(doneTable())).toEqual([NAMES[5][0], NAMES[6][0]])
  })

  it('пустая группа не показывается', async () => {
    stock.mockResolvedValue(rows().filter((one) => one.stock > 0))
    await openStock()

    expect(screen.queryByRole('heading', { name: 'Отправлено полностью' })).toBeNull()
    expect(screen.queryByRole('table', { name: 'Файлы, отправленные полностью' })).toBeNull()
  })

  it('строка файла: имя ссылкой (длинное — целиком в подсказке), дата и число строк', async () => {
    await openStock()

    expect(sub(NAMES[1][0])).toBe('10.12.2026, 2 строки')
    expect(sub(NAMES[2][0])).toBe('09.12.2026, 1 строка')
    expect(screen.getByRole('link', { name: LONG }).getAttribute('title')).toBe(LONG)
  })

  it('итоги — три остановки с числами и подписями; в строках те же остановки, пустая — полый кружок без числа', async () => {
    await openStock()

    const totals = document.querySelector('.stk-path.total') as HTMLElement
    expect([...totals.querySelectorAll('.stk-stop')].map((stop) => stop.textContent))
      .toEqual(['На складе469можно отправить', 'Ждут приёмки190логистика ещё не ответила', 'У логистики781приняты'])
    const path = (name: string) => fileRow(name).querySelector('.stk-path') as HTMLElement
    expect([...path(NAMES[3][0]).querySelectorAll('.stk-stop-count')].map((stop) => stop.textContent)).toEqual(['125 на складе', '10 ждут', '65 у логистики'])
    expect([...path(NAMES[1][0]).querySelectorAll('.stk-stop-count')].map((stop) => stop.textContent)).toEqual(['240 на складе'])
    expect(path(NAMES[1][0]).querySelectorAll('.stk-dot.empty')).toHaveLength(2)
    expect([...path(NAMES[1][0]).querySelectorAll('.sr-only')].map((text) => text.textContent)).toEqual(['0 ждут', '0 у логистики'])
    expect([...path(NAMES[5][0]).querySelectorAll('.stk-stop-count')].map((stop) => stop.textContent)).toEqual(['180 ждут'])
    // Записи «40 / 0 / 0» нигде нет.
    expect(document.body.textContent).not.toMatch(/\d+\s*\/\s*\d+/)
  })

  it('нулевой итог — полый кружок и серый 0', async () => {
    stock.mockResolvedValue([row(1, 1, { stock: 240 }), row(2, 1, { stock: 40 })])
    shipments.mockResolvedValue([])
    await openStock()

    const totals = document.querySelector('.stk-path.total') as HTMLElement
    expect([...totals.querySelectorAll('.stk-total-num')].map((num) => [num.textContent, num.className])).toEqual([
      ['280', 'stk-total-num'], ['0', 'stk-total-num zero'], ['0', 'stk-total-num zero']])
    expect(totals.querySelectorAll('.stk-dot.empty')).toHaveLength(2)
  })

  it('имя и «Выбрать строки» открывают файл склада; во второй группе — «Открыть»', async () => {
    const actor = await openStock()

    expect(within(fileRow(NAMES[2][0])).getByRole('link', { name: 'Выбрать строки' }).getAttribute('href')).toBe('/marking/stock/2')
    expect(within(fileRow(NAMES[5][0])).getByRole('link', { name: 'Открыть' }).getAttribute('href')).toBe('/marking/stock/5')
    expect(within(doneTable()).queryByRole('link', { name: 'Выбрать строки' })).toBeNull()

    await actor.click(screen.getByRole('link', { name: NAMES[2][0] }))
    expect(window.location.pathname).toBe('/marking/stock/2')
  })
})

describe('StockPage: поиск', () => {
  it('по имени файла без учёта регистра; итоги не меняются, «Отметить все» — по найденным, пустая группа скрыта', async () => {
    const actor = await openStock()
    await actor.type(screen.getByRole('searchbox', { name: 'Найти файл по названию' }), 'ОСЕНЬ')

    expect(names(readyTable())).toEqual([NAMES[2][0]])
    expect(screen.queryByRole('table', { name: 'Файлы, отправленные полностью' })).toBeNull()
    expect(document.querySelector('.stk-group-head span')?.textContent).toBe('1 файл')
    expect(checkAll().labels?.[0].textContent).toBe('Отметить все, 40 кодов')
    expect(document.querySelector('.stk-total-num')?.textContent).toBe('469')
  })

  it('ничего не нашлось — «Файл «…» не найден» и «Очистить поиск» (возвращает список и фокус в поле)', async () => {
    const actor = await openStock()
    const search = screen.getByRole('searchbox', { name: 'Найти файл по названию' })
    await actor.type(search, 'весна')

    expect(screen.getByText('Файл «весна» не найден')).toBeTruthy()
    expect(screen.getByText('Проверьте название: оно совпадает с именем Excel-файла, который вы загрузили.')).toBeTruthy()
    expect(screen.queryByRole('table', { name: /Файлы/ })).toBeNull()
    expect(document.querySelector('.stk-total-num')?.textContent).toBe('469')

    await actor.click(within(document.querySelector('.stk-search-empty') as HTMLElement).getByRole('button', { name: 'Очистить поиск' }))
    expect(names(readyTable())).toHaveLength(4)
    expect(document.activeElement).toBe(search)
  })

  it('«Отметить все» при поиске — только найденные файлы', async () => {
    const actor = await openStock()
    const search = screen.getByRole('searchbox', { name: 'Найти файл по названию' })
    await actor.type(search, 'обувь')
    await actor.click(checkAll())
    await actor.clear(search)

    expect([fileBox(NAMES[1][0]).checked, fileBox(NAMES[2][0]).checked, fileBox(NAMES[3][0]).checked, fileBox(LONG).checked]).toEqual([true, true, false, false])
  })
})

describe('StockPage: выбор', () => {
  it('галочки только у файлов «Можно отправить» и общая «Отметить все, N кодов»', async () => {
    await openStock()

    expect(within(readyTable()).getAllByRole('checkbox')).toHaveLength(4)
    expect(within(doneTable()).queryAllByRole('checkbox')).toEqual([])
    expect(checkAll().labels?.[0].textContent).toBe('Отметить все, 469 кодов')
  })

  it('галочка файла — весь файл: «Выбран целиком, N кодов», строка подсвечена; повторно — снять', async () => {
    const actor = await openStock()

    await actor.click(fileBox(NAMES[2][0]))
    expect(fileBox(NAMES[2][0]).checked).toBe(true)
    expect(sub(NAMES[2][0])).toBe('09.12.2026, 1 строкаВыбран целиком, 40 кодов')
    expect(fileRow(NAMES[2][0]).className).toBe('stk-on')
    expect(stockSelection.get()).toEqual({ '2:1': '40' })
    expect([checkAll().checked, checkAll().indeterminate]).toEqual([false, true])

    await actor.click(fileBox(NAMES[2][0]))
    expect(stockSelection.get()).toEqual({})
    expect(fileRow(NAMES[2][0]).className).toBe('')
    expect(checkAll().indeterminate).toBe(false)
  })

  it('частично выбранный файл — чекбокс с чертой и «Выбраны 2 строки, 25 кодов»; щелчок — весь файл', async () => {
    stockSelection.add([{ fileId: 3, sourceRow: 1, count: 10 }, { fileId: 3, sourceRow: 2, count: 15 }, { fileId: 1, sourceRow: 2, count: 5 }])
    const actor = await openStock()

    expect([fileBox(NAMES[3][0]).checked, fileBox(NAMES[3][0]).indeterminate]).toEqual([false, true])
    expect(sub(NAMES[3][0])).toBe('02.12.2026, 2 строкиВыбраны 2 строки, 25 кодов')
    expect(sub(NAMES[1][0])).toBe('10.12.2026, 2 строкиВыбрана 1 строка, 5 кодов')
    expect(fileRow(NAMES[3][0]).className).toBe('stk-on')

    await actor.click(fileBox(NAMES[3][0]))
    expect([fileBox(NAMES[3][0]).checked, fileBox(NAMES[3][0]).indeterminate]).toEqual([true, false])
    expect(sub(NAMES[3][0])).toContain('Выбран целиком, 125 кодов')
  })

  it('«Отметить все» — все показанные файлы группы, повторно — снимает', async () => {
    const actor = await openStock()

    await actor.click(checkAll())
    expect([NAMES[1][0], NAMES[2][0], NAMES[3][0], LONG].map((name) => fileBox(name).checked)).toEqual([true, true, true, true])
    expect([checkAll().checked, checkAll().indeterminate]).toEqual([true, false])

    await actor.click(checkAll())
    expect(stockSelection.get()).toEqual({})
  })

  it('выбор переживает уход со страницы и сверяется с остатками после загрузки', async () => {
    const first = await openStock()
    await first.click(fileBox(NAMES[3][0]))
    cleanup()

    // Пока клиент был в другом месте, коды строки 3:1 частично ушли, а 3:2 — целиком.
    stock.mockResolvedValue(rows().map((one) => one.fileId === 3 ? { ...one, stock: one.sourceRow === 1 ? 30 : 0 } : one))
    await openStock()

    expect(stockSelection.get()).toEqual({ '3:1': '30' })
    expect(sub(NAMES[3][0])).toContain('Выбран целиком, 30 кодов')
  })
})

describe('StockPage: передачи', () => {
  it('пять последних: статус, дата, карго, коды, файл или «2 файла», у отклонённой — причина; ссылки на историю', async () => {
    await openStock()

    const items = within(transfers()).getAllByRole('listitem')
    expect(items).toHaveLength(5)
    expect(items.map((one) => [one.querySelector('.badge')?.textContent, one.querySelector('.stk-transfer-date')?.textContent,
      one.querySelector('.stk-transfer-cargo')?.textContent, one.querySelector('.stk-transfer-codes')?.textContent,
      one.querySelector('.stk-transfer-sub, .stk-transfer-note')?.textContent])).toEqual([
      ['Ждёт приёмки', '13.12.2026', 'Урумчи Логистик', '180 кодов', NAMES[5][0]],
      ['Ждёт приёмки', '12.12.2026', 'Хоргос Карго', '10 кодов', NAMES[3][0]],
      ['Отклонено', '11.12.2026', 'Урумчи Логистик', '64 кода', `«${REASON}»`],
      ['Принято', '05.12.2026', 'Урумчи Логистик', '161 код', '2 файла'],
      ['Принято', '20.11.2026', 'Урумчи Логистик', '620 кодов', NAMES[6][0]],
    ])
    expect([...items[0].querySelectorAll('.badge')].map((badge) => badge.className)).toEqual(['badge warn'])
    expect(within(items[2]).getByRole('link').getAttribute('href')).toBe('/marking/stock/transfers?id=5')
    expect(within(transfers()).getByRole('link', { name: 'Все передачи' }).getAttribute('href')).toBe('/marking/stock/transfers')
    expect(screen.queryByText('Старое Карго')).toBeNull()
  })

  it('удалённый карго — «Имя (удалён)»', async () => {
    shipments.mockResolvedValue([shipment(9, 'sent', 'Хоргос Карго', '2026-12-13T08:00:00Z', [item(1, 1, 5)], { cargoDeleted: true, cargoId: 0 })])
    await openStock()

    expect(transfers().querySelector('.stk-transfer-cargo')?.textContent).toBe('Хоргос Карго (удалён)')
  })

  it('передач ещё не было — пояснение, без «Все передачи»', async () => {
    shipments.mockResolvedValue([])
    await openStock()

    expect(within(transfers()).getByText('Передач ещё не было')).toBeTruthy()
    expect(within(transfers()).getByText('Отправьте коды логистике, и здесь появится ответ: принято или отклонено.')).toBeTruthy()
    expect(within(transfers()).queryByRole('link')).toBeNull()
    expect(banner()).toBeNull()
  })
})

describe('StockPage: баннер отказа', () => {
  it('карго отклонил — имя карго, сколько кодов вернулось, причина; «Открыть передачу»; у файла — «N кодов вернулись после отказа»', async () => {
    await openStock()

    const box = banner() as HTMLElement
    expect(box.querySelector('.stk-banner-title')?.textContent).toBe('Урумчи Логистик отклонил передачу, 64 кода вернулись на склад')
    expect(within(box).getByText(`Причина: «${REASON}»`)).toBeTruthy()
    expect(within(box).getByRole('link', { name: 'Открыть передачу' }).getAttribute('href')).toBe('/marking/stock/transfers?id=5')
    expect(within(box).queryByRole('link', { name: /^Ещё/ })).toBeNull()
    expect(sub(LONG)).toBe('01.12.2026, 1 строка64 кода вернулись после отказа')
    expect(sub(NAMES[1][0])).not.toContain('после отказа')
  })

  it('подпись файла: дата, число строк отдельным элементом рядом с первой подписью (прячется целиком), вторая подпись — отдельно', async () => {
    const actor = await openStock()
    await actor.click(fileBox(LONG))

    const line = fileRow(LONG).querySelector('.stk-file-sub') as HTMLElement
    // Дата и (для диктора) число строк — первым; видимое «, 1 строка» скрыто от диктора, чтобы не читалось дважды.
    expect(line.querySelector('.stk-file-meta')?.textContent).toBe('01.12.2026, 1 строка')
    expect(line.querySelector('.stk-file-meta .sr-only')?.textContent).toBe(', 1 строка')
    const rowsPart = line.querySelector('.stk-file-line > .stk-file-rows') as HTMLElement
    expect(rowsPart.textContent).toBe(', 1 строка')
    expect(rowsPart.getAttribute('aria-hidden')).toBe('true')
    expect(rowsPart.getAttribute('title')).toBe('01.12.2026, 1 строка')
    // Первая подпись — в той же строке, что и число строк, вторая — отдельным элементом (переносится сама).
    expect(line.querySelector('.stk-file-line > .stk-picked')?.textContent).toBe('Выбран целиком, 64 кода')
    expect([...line.children].map((one) => one.className)).toEqual(['stk-file-meta', 'stk-file-line', 'stk-returned'])
  })

  it('отклонила система — причина в заголовке с маленькой буквы, без имени карго, без кавычек и строки «Причина»; в «Передачах» — без кавычек', async () => {
    shipments.mockResolvedValue(list().map((one) => one.id === 5 ? { ...one, rejectedBySystem: true, cargoDeleted: true, cargoId: 0, note: 'Логистика удалена' } : one))
    await openStock()

    const box = banner() as HTMLElement
    expect(box.querySelector('.stk-banner-title')?.textContent).toBe('Передача отклонена: логистика удалена, 64 кода вернулись на склад')
    expect(box.textContent).not.toContain('Урумчи')
    expect(box.textContent).not.toContain('Причина')
    expect(box.textContent).not.toContain('«')
    expect(within(transfers()).getAllByRole('listitem')[2].querySelector('.stk-transfer-note')?.textContent).toBe('Логистика удалена')
  })

  it('отклонила система без причины — «Передача отклонена, N кодов вернулись на склад»', async () => {
    shipments.mockResolvedValue(list().map((one) => one.id === 5 ? { ...one, rejectedBySystem: true, note: '' } : one))
    await openStock()

    const box = banner() as HTMLElement
    expect(box.querySelector('.stk-banner-title')?.textContent).toBe('Передача отклонена, 64 кода вернулись на склад')
    expect(box.textContent).not.toContain('Причина')
  })

  it('коды отправили снова после отказа — баннера и пометки нет', async () => {
    shipments.mockResolvedValue([shipment(8, 'sent', 'Хоргос Карго', '2026-12-12T08:00:00Z', [item(4, 1, 1)]), ...list()])
    await openStock()

    expect(banner()).toBeNull()
    expect(sub(LONG)).not.toContain('после отказа')
  })

  it('несколько ждущих отказов — самый свежий и «Ещё N отклонённых» на историю с фильтром', async () => {
    shipments.mockResolvedValue([
      shipment(11, 'rejected', 'Хоргос Карго', '2026-12-13T08:00:00Z', [item(1, 1, 50)], { note: 'Позже' }),
      shipment(10, 'rejected', 'Хоргос Карго', '2026-12-12T08:00:00Z', [item(2, 1, 40)]),
      ...list(),
    ])
    await openStock()

    const box = banner() as HTMLElement
    expect(box.querySelector('.stk-banner-title')?.textContent).toBe('Хоргос Карго отклонил передачу, 50 кодов вернулись на склад')
    expect(within(box).getByRole('link', { name: 'Ещё 2 отклонённые' }).getAttribute('href')).toBe('/marking/stock/transfers?status=rejected')
  })

  it('«Отправить снова» добавляет к выбору позиции передачи (не больше остатка); прежний выбор остаётся; карго не подставляется', async () => {
    shipments.mockResolvedValue(list().map((one) => one.id === 5 ? { ...one, items: [item(4, 1, 100), item(2, 1, 5)] } : one))
    const actor = await openStock()
    await actor.click(fileBox(NAMES[1][0]))

    await actor.click(within(banner() as HTMLElement).getByRole('button', { name: 'Отправить снова' }))

    expect(stockSelection.get()).toEqual({ '1:1': '200', '1:2': '40', '4:1': '64', '2:1': '5' })
    expect(fileBox(NAMES[1][0]).checked).toBe(true)
    expect(sub(LONG)).toContain('Выбран целиком, 64 кода')
    expect(sub(NAMES[2][0])).toContain('Выбрана 1 строка, 5 кодов')
  })

  it('«Отправить снова» и строки, уже выбранные клиентом: остаётся большее — выбранное или из передачи', async () => {
    shipments.mockResolvedValue(list().map((one) => one.id === 5 ? { ...one, items: [item(4, 1, 64), item(2, 1, 5)] } : one))
    stockSelection.add([{ fileId: 2, sourceRow: 1, count: 26 }, { fileId: 4, sourceRow: 1, count: 10 }])
    const actor = await openStock()

    await actor.click(within(banner() as HTMLElement).getByRole('button', { name: 'Отправить снова' }))

    expect(stockSelection.get()).toEqual({ '2:1': '26', '4:1': '64' })
    expect(sub(NAMES[2][0])).toContain('Выбрана 1 строка, 26 кодов')
  })
})

describe('StockPage: склад карго', () => {
  const cargoUser: User = { id: 5, name: 'Урумчи Логистик', email: 'cargo@example.com', role: 'cargo' }
  const importer = vi.mocked(importerShipmentsApi)
  const cargoRow = (fileId: number, sourceRow: number, clientName: string, counts: Partial<Pick<CargoStockRow, 'atCargo' | 'sent' | 'accepted'>>): CargoStockRow =>
    ({ fileId, sourceRow, fileName: NAMES[fileId][0], fileCreatedAt: NAMES[fileId][1], clientName, name: `Товар ${sourceRow}`, article: '', sizes: '', atCargo: 0, sent: 0, accepted: 0, ...counts })
  const toImporter = (id: number, status: ImporterShipment['status'], items: ShipmentItem[]): ImporterShipment => ({
    id, status, note: '', rejectedBySystem: false, cargoId: 5, cargoName: 'Урумчи Логистик', cargoDeleted: false, importerId: 21, importerName: 'Ли Импорт',
    importerDeleted: false, codeCount: items.reduce((sum, one) => sum + one.count, 0), createdAt: '2026-12-14T08:00:00Z', decidedAt: null, items,
  })

  beforeEach(() => {
    importer.stock.mockResolvedValue([
      cargoRow(1, 1, 'ИП Сёмин', { atCargo: 200, sent: 40 }), cargoRow(1, 2, 'ИП Сёмин', { atCargo: 20 }),
      cargoRow(2, 1, 'ТОО Арман', { sent: 10, accepted: 30 }),
    ])
    importer.shipments.mockResolvedValue([toImporter(4, 'sent', [item(1, 1, 40)])])
    importer.importers.mockResolvedValue([{ id: 21, name: 'Ли Импорт' }])
  })

  async function openCargo() {
    const actor = userEvent.setup()
    render(<StockPage side={cargoSide} user={cargoUser} onLogout={() => undefined} />)
    await screen.findByRole('region', { name: 'Файлы' })
    return actor
  }

  it('склад — со склада карго; путь «У логистики → Ждут приёмки → У импортёра»; у файла — клиент; ссылки — на файл и передачи карго', async () => {
    await openCargo()

    expect([stock, shipments, orders].map((call) => call.mock.calls.length)).toEqual([0, 0, 0])
    expect(screen.getByText('Коды маркировки, которые готовы к передаче импортёру')).toBeTruthy()
    const totals = document.querySelector('.stk-path.total') as HTMLElement
    expect([...totals.querySelectorAll('.stk-stop')].map((stop) => stop.textContent))
      .toEqual(['У логистики220можно отправить', 'Ждут приёмки50импортёр ещё не ответил', 'У импортёра30приняты'])
    expect([...fileRow(NAMES[1][0]).querySelectorAll('.stk-stop-count')].map((stop) => stop.textContent)).toEqual(['220 у логистики', '40 ждут'])
    expect(fileRow(NAMES[1][0]).querySelector('.stk-file-client')?.textContent).toBe('ИП Сёмин')
    expect(fileRow(NAMES[2][0]).querySelector('.stk-file-client')?.textContent).toBe('ТОО Арман')
    expect(names(readyTable())).toEqual([NAMES[1][0]])
    expect(names(doneTable())).toEqual([NAMES[2][0]])
    expect(screen.getByRole('link', { name: NAMES[1][0] }).getAttribute('href')).toBe('/marking/cargo-stock/1')
    expect(within(transfers()).getByRole('link', { name: 'Все передачи' }).getAttribute('href')).toBe('/marking/cargo-stock/transfers')
    expect(within(transfers()).getByRole('link', { name: /Ли Импорт/ }).getAttribute('href')).toBe('/marking/cargo-stock/transfers?id=4')
  })

  it('поиск — по имени файла и по клиенту', async () => {
    const actor = await openCargo()
    const search = screen.getByRole('searchbox', { name: 'Найти по файлу или клиенту' })

    await actor.type(search, 'арман')
    expect(screen.queryByRole('table', { name: 'Файлы, которые можно отправить' })).toBeNull()
    expect(names(doneTable())).toEqual([NAMES[2][0]])

    await actor.clear(search)
    await actor.type(search, 'партия 1')
    expect(names(readyTable())).toEqual([NAMES[1][0]])
    expect(screen.queryByRole('table', { name: 'Файлы, отправленные полностью' })).toBeNull()

    await actor.clear(search)
    await actor.type(search, 'нет такого')
    expect(screen.getByText('По запросу «нет такого» файлов нет')).toBeTruthy()
  })

  it('склад пуст — «Кодов пока нет» и путь к передачам от клиентов', async () => {
    importer.stock.mockResolvedValue([])
    importer.shipments.mockResolvedValue([])
    render(<StockPage side={cargoSide} user={cargoUser} onLogout={() => undefined} />)

    expect(await screen.findByRole('heading', { name: 'Кодов пока нет' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Открыть «От клиентов»' }).getAttribute('href')).toBe('/marking/shipments')
    expect(orders).not.toHaveBeenCalled()
  })
})
