// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { ImporterShipment, importerShipmentsApi } from '../importerShipmentsApi'
import { Shipment, ShipmentItem, StockRow, shipmentsApi } from '../shipmentsApi'
import { dateTimeText } from './stockModel'
import { stockSelection } from './stockSelection'
import { CargoTransfersPage, ImporterShipmentsPage, TransfersPage } from './TransfersPage'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('../shipmentsApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shipmentsApi')>()
  return { shipmentsApi: { ...actual.shipmentsApi, stock: vi.fn(), shipments: vi.fn() } }
})
vi.mock('../importerShipmentsApi', () => ({ importerShipmentsApi: { shipments: vi.fn(), stock: vi.fn(), accept: vi.fn(), reject: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const client: User = { id: 3, name: 'ИП Сёмин', email: 'client@example.com', role: 'client' }
const stock = vi.mocked(shipmentsApi.stock)
const shipments = vi.mocked(shipmentsApi.shipments)
const importerShipments = vi.mocked(importerShipmentsApi.shipments)
const cargoStock = vi.mocked(importerShipmentsApi.stock)
const accept = vi.mocked(importerShipmentsApi.accept)
const reject = vi.mocked(importerShipmentsApi.reject)

const LONG = '广州鞋业-2026冬季女鞋订单-最终版-客户确认(3).xlsx'
const NAMES: Record<number, string> = { 1: 'Детская обувь, партия 1.xlsx', 3: '999-202782销售单(1).xlsx', 4: LONG, 5: 'Зима женская, дозаказ.xlsx', 6: '999-202641销售单.xlsx' }
const REASON = 'Не тот рейс, отправьте после 20 декабря'

const row = (fileId: number, sourceRow: number, left: number): StockRow =>
  ({ fileId, sourceRow, fileName: NAMES[fileId], fileCreatedAt: '2026-12-01T08:00:00Z', name: `Товар ${sourceRow}`, article: '', sizes: '', stock: left, sent: 0, accepted: 0 })
const item = (fileId: number, sourceRow: number, count: number, extra: Partial<ShipmentItem> = {}): ShipmentItem =>
  ({ fileId, fileName: NAMES[fileId], sourceRow, name: `Товар ${sourceRow}`, article: '', sizes: '', count, ...extra })
const shipment = (id: number, status: Shipment['status'], cargoName: string, createdAt: string, items: ShipmentItem[], extra: Partial<Shipment> = {}): Shipment => ({
  id, status, note: '', clientId: 3, clientName: 'ИП Сёмин', cargoId: 7, cargoName, codeCount: items.reduce((sum, one) => sum + one.count, 0), createdAt,
  decidedAt: status === 'sent' ? null : createdAt.replace('T08', 'T20'), items, rejectedBySystem: false, cargoDeleted: false, ...extra,
})
const boot = { name: 'Ботинки', article: 'H-2206-1', sizes: '36-1, 37-2' }
// Новые сверху: две ждут, две отклонены (№5 — коды строки 4:1 на складе, №2 — кодов строки 6:1 больше нет), две приняты.
const list = (): Shipment[] => [
  shipment(7, 'sent', 'Урумчи Логистик', '2026-12-13T08:00:00Z', [item(5, 1, 180)]),
  shipment(6, 'sent', 'Хоргос Карго', '2026-12-12T08:00:00Z', [item(3, 1, 10)]),
  shipment(5, 'rejected', 'Урумчи Логистик', '2026-12-11T08:00:00Z', [item(4, 1, 64)], { note: REASON }),
  shipment(4, 'accepted', 'Урумчи Логистик', '2026-12-05T08:00:00Z', [item(3, 1, 60, boot), item(3, 2, 5, boot), item(4, 1, 96)]),
  shipment(3, 'accepted', 'Урумчи Логистик', '2026-11-20T08:00:00Z', [item(6, 1, 620)]),
  shipment(2, 'rejected', 'Хоргос Карго', '2026-11-18T08:00:00Z', [item(6, 1, 620)], { note: 'Рейс заполнен, отправьте другому карго' }),
]
const rows = (): StockRow[] => [row(4, 1, 64), row(3, 1, 100), row(1, 1, 200), row(6, 1, 0)]

const scrolled = vi.fn()

beforeEach(() => {
  vi.resetAllMocks()
  stockSelection.reset()
  Element.prototype.scrollIntoView = scrolled
  stock.mockResolvedValue(rows())
  shipments.mockResolvedValue(list())
})
afterEach(cleanup)

const address = () => window.location.pathname + window.location.search

async function openAt(path: string) {
  window.history.replaceState(null, '', path)
  const actor = userEvent.setup()
  render(<TransfersPage user={client} onLogout={() => {}} />)
  await screen.findByRole('group', { name: 'Статус передачи' })
  return actor
}

const table = () => screen.getByRole('table', { name: 'Передачи' })
const bodyRows = () => within(table()).getAllByRole('row').slice(1)
const rowOf = (date: string) => within(table()).getByRole('link', { name: date }).closest('tr') as HTMLElement
const current = () => bodyRows().filter((one) => one.getAttribute('aria-current') === 'true')
const details = () => screen.getByRole('region', { name: 'Передача' })
const filterButton = (name: RegExp) => screen.getByRole('button', { name })

describe('TransfersPage: фильтр', () => {
  it('сегменты с числами, клик меняет список и адрес без новой записи истории; строка целиком выбирает передачу', async () => {
    const actor = await openAt('/marking/stock/transfers')

    expect(filterButton(/^Все 6$/).getAttribute('aria-pressed')).toBe('true')
    expect(filterButton(/^Ждёт приёмки 2$/).getAttribute('aria-pressed')).toBe('false')
    expect(filterButton(/^Отклонено 2$/)).toBeTruthy()
    expect(filterButton(/^Принято 2$/)).toBeTruthy()
    expect(bodyRows()).toHaveLength(6)

    const length = window.history.length
    await actor.click(filterButton(/^Отклонено/))
    expect(filterButton(/^Отклонено/).getAttribute('aria-pressed')).toBe('true')
    expect(bodyRows()).toHaveLength(2)
    expect(address()).toBe('/marking/stock/transfers?status=rejected')
    expect(window.history.length).toBe(length)
    // Выбрана первая отклонённая, причины отказа — красной строкой в «Откуда».
    expect(current()).toEqual([rowOf(dateTimeText('2026-12-11T08:00:00Z'))])
    expect(within(bodyRows()[0]).getByText(`«${REASON}»`)).toBeTruthy()

    // Клик по ячейке «Карго» другой строки — выбрана она, адрес с её номером и прежним фильтром.
    await actor.click(within(bodyRows()[1]).getByText('Хоргос Карго'))
    expect(address()).toBe('/marking/stock/transfers?id=2&status=rejected')
    expect(current()).toEqual([bodyRows()[1]])
    expect(window.history.length).toBe(length)

    // Ссылка даты — тот же выбор, тоже без новой записи истории.
    const link = within(bodyRows()[0]).getByRole('link')
    expect(link.getAttribute('href')).toBe('/marking/stock/transfers?id=5&status=rejected')
    await actor.click(link)
    expect(address()).toBe('/marking/stock/transfers?id=5&status=rejected')
    expect(window.history.length).toBe(length)

    // Выбранная подходит под «Все» — остаётся выбранной; под «Ждёт приёмки» — нет: выбрана первая ждущая, номера в адресе нет.
    await actor.click(filterButton(/^Все/))
    expect(address()).toBe('/marking/stock/transfers?id=5')
    expect(current()).toEqual([rowOf(dateTimeText('2026-12-11T08:00:00Z'))])
    await actor.click(filterButton(/^Ждёт приёмки/))
    expect(address()).toBe('/marking/stock/transfers?status=sent')
    expect(current()).toEqual([rowOf(dateTimeText('2026-12-13T08:00:00Z'))])
  })

  it('пустой фильтр: сообщение и «Показать все», справа пусто; все четыре сегмента видны и с нулём', async () => {
    shipments.mockResolvedValue(list().filter((one) => one.status !== 'accepted'))
    const actor = await openAt('/marking/stock/transfers?status=accepted')

    expect(filterButton(/^Принято 0$/).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('Принятых передач нет')).toBeTruthy()
    expect(screen.queryByRole('table', { name: 'Передачи' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Передача' })).toBeNull()

    await actor.click(screen.getByRole('button', { name: 'Показать все' }))
    expect(address()).toBe('/marking/stock/transfers')
    expect(bodyRows()).toHaveLength(4)
    // Кнопка исчезла — фокус на сегменте «Все», а не на body.
    expect(document.activeElement).toBe(filterButton(/^Все/))
  })

  it('?id= не найден, а фильтр пуст — и «Принятых передач нет», и «Передача не найдена»', async () => {
    shipments.mockResolvedValue(list().filter((one) => one.status !== 'accepted'))
    await openAt('/marking/stock/transfers?id=999&status=accepted')

    expect(screen.getByText('Принятых передач нет')).toBeTruthy()
    expect(within(details()).getByRole('heading', { name: 'Передача не найдена' })).toBeTruthy()
  })

  it.each([
    ['sent', 'Передач, которые ждут приёмки, нет'],
    ['rejected', 'Отклонённых передач нет'],
  ] as const)('пустой фильтр %s — «%s»', async (status, text) => {
    shipments.mockResolvedValue(list().filter((one) => one.status !== status))
    await openAt(`/marking/stock/transfers?status=${status}`)
    expect(screen.getByText(text)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Показать все' })).toBeTruthy()
  })
})

describe('TransfersPage: выбор передачи', () => {
  it('?id= — выбрана эта передача, строка прокручена в список; подробности и состав по файлам, одинаковые товары — двумя строками', async () => {
    await openAt('/marking/stock/transfers?id=4')

    const selected = rowOf(dateTimeText('2026-12-05T08:00:00Z'))
    expect(current()).toEqual([selected])
    // Прокрутка и правка адреса — в эффектах: под нагрузкой страница находится раньше, чем React их выполнит.
    await waitFor(() => expect(scrolled).toHaveBeenCalledWith({ block: 'nearest' }))
    expect(scrolled.mock.contexts).toContain(selected)
    // «Откуда» нескольких файлов: «2 файла», имена через «; ».
    expect(within(selected).getByText('2 файла')).toBeTruthy()
    expect(within(selected).getByText(`${NAMES[3]}; ${LONG}`)).toBeTruthy()
    expect(within(selected).getByText(dateTimeText('2026-12-05T20:00:00Z'))).toBeTruthy()

    const card = details()
    expect(within(card).getByRole('heading', { name: '161 код, Урумчи Логистик' })).toBeTruthy()
    expect(within(card).getByText('Отправлена').parentElement?.textContent).toBe(`Отправлена ${dateTimeText('2026-12-05T08:00:00Z')}`)
    expect(within(card).getByText('Принята').parentElement?.textContent).toBe(`Принята ${dateTimeText('2026-12-05T20:00:00Z')}`)
    expect(within(card).getByText('Коды у логистики.')).toBeTruthy()
    expect(within(card).queryByText('Причина отказа')).toBeNull()
    expect(within(card).queryByRole('button', { name: 'Отправить снова' })).toBeNull()

    const first = within(card).getByRole('table', { name: `Состав: ${NAMES[3]}` })
    const firstRows = within(first).getAllByRole('row').slice(1)
    expect(firstRows.map((one) => one.textContent)).toEqual(['БотинкиH-2206-136-1, 37-260', 'БотинкиH-2206-136-1, 37-25'])
    // Размеры — прямо в ячейке, которая переносит текст (не обрезка с многоточием в одну строку).
    const sizes = firstRows[0].querySelectorAll('td')[0]
    expect([sizes.className, sizes.textContent, sizes.querySelector('.stk-tr-cut')]).toEqual(['stk-tr-sizes', '36-1, 37-2', null])
    const second = within(card).getByRole('table', { name: `Состав: ${LONG}` })
    expect(within(second).getAllByRole('row').slice(1).map((one) => one.textContent)).toEqual(['Товар 196'])
    // Файлы — в порядке позиций передачи.
    expect(within(card).getAllByRole('table').map((one) => one.getAttribute('aria-label'))).toEqual([`Состав: ${NAMES[3]}`, `Состав: ${LONG}`])
  })

  it('без ?id= — выбрана первая передача; ждущая: только «Отправлена» и «Отменить её нельзя»', async () => {
    await openAt('/marking/stock/transfers')

    expect(current()).toEqual([bodyRows()[0]])
    expect(address()).toBe('/marking/stock/transfers')
    const card = details()
    expect(within(card).getByRole('heading', { name: '180 кодов, Урумчи Логистик' })).toBeTruthy()
    expect(within(card).getByText('Ждёт приёмки')).toBeTruthy()
    expect(within(card).getByText('Отправлена')).toBeTruthy()
    expect(within(card).queryByText('Отклонена')).toBeNull()
    expect(within(card).queryByText('Принята')).toBeNull()
    expect(within(card).getByText('Логистика примет или отклонит передачу. Отменить её нельзя.')).toBeTruthy()
    expect(within(card).queryByRole('button', { name: 'Отправить снова' })).toBeNull()
  })

  it.each(['/marking/stock/transfers?id=999', '/marking/stock/transfers?id=999&status=rejected'])('чужая или несуществующая передача (%s) — «Передача не найдена», без её данных и без выделения', async (path) => {
    // Передачи 999 нет в списке клиента: другой клиент или её нет вовсе — запроса по номеру нет.
    await openAt(path)

    expect(current()).toEqual([])
    const card = details()
    expect(within(card).getByRole('heading', { name: 'Передача не найдена' })).toBeTruthy()
    expect(within(card).getByText('Её нет среди ваших передач. Выберите передачу из списка.')).toBeTruthy()
    expect(within(card).queryByText('Состав')).toBeNull()
    expect(within(card).queryByText('Отправлена')).toBeNull()
  })

  it('?id= и неподходящий ?status= — передача важнее: фильтр «Все», статус убран из адреса', async () => {
    await openAt('/marking/stock/transfers?id=5&status=accepted')

    expect(filterButton(/^Все/).getAttribute('aria-pressed')).toBe('true')
    expect(bodyRows()).toHaveLength(6)
    expect(current()).toEqual([rowOf(dateTimeText('2026-12-11T08:00:00Z'))])
    await waitFor(() => expect(address()).toBe('/marking/stock/transfers?id=5'))
  })
})

describe('TransfersPage: «Отправить снова»', () => {
  it('отклонённая, коды на складе: причина, текст, кнопка; добавляет к выбору не больше остатка и уводит на «Склад»', async () => {
    stock.mockResolvedValue([row(4, 1, 40), row(1, 1, 200)])
    stockSelection.add([{ fileId: 1, sourceRow: 1, count: 5 }])
    const actor = await openAt('/marking/stock/transfers?id=5')

    const card = details()
    expect(within(card).getByRole('heading', { name: '64 кода, Урумчи Логистик' })).toBeTruthy()
    expect(within(card).getByText('Отклонена').parentElement?.textContent).toBe(`Отклонена ${dateTimeText('2026-12-11T20:00:00Z')}`)
    expect(within(card).getByText('Причина отказа').nextElementSibling?.textContent).toBe(REASON)
    expect(within(card).getByText('Коды вернулись на склад, их можно отправить снова этой или другой логистике. Сейчас на складе 40 из 64 кодов этой передачи — снова уйдут только они.')).toBeTruthy()

    await actor.click(within(card).getByRole('button', { name: 'Отправить снова' }))

    expect(stockSelection.get()).toEqual({ '1:1': '5', '4:1': '40' })
    expect(stockSelection.cargo()).toBeNull()
    expect(address()).toBe('/marking/stock')
  })

  it('строка передачи уже выбрана клиентом — остаётся большее: его 26 при вернувшихся 4 не пропадают', async () => {
    shipments.mockResolvedValue(list().map((one) => one.id === 5 ? { ...one, items: [item(4, 1, 4), item(1, 1, 10)], codeCount: 14 } : one))
    stockSelection.add([{ fileId: 4, sourceRow: 1, count: 26 }, { fileId: 1, sourceRow: 1, count: 2 }])
    const actor = await openAt('/marking/stock/transfers?id=5')

    await actor.click(within(details()).getByRole('button', { name: 'Отправить снова' }))

    expect(stockSelection.get()).toEqual({ '4:1': '26', '1:1': '10' })
  })

  it('все коды на складе — без строки «Сейчас на складе»; один код из многих — «уйдёт только он»', async () => {
    await openAt('/marking/stock/transfers?id=5')
    expect(within(details()).getByText('Коды вернулись на склад, их можно отправить снова этой или другой логистике.')).toBeTruthy()
    cleanup()

    stock.mockResolvedValue([row(4, 1, 1)])
    await openAt('/marking/stock/transfers?id=5')
    expect(within(details()).getByText(/Сейчас на складе 1 из 64 кодов этой передачи — снова уйдёт только он\.$/)).toBeTruthy()
  })

  it.each([
    ['принятая', '/marking/stock/transfers?id=4', 'Коды у логистики.'],
    ['ждущая', '/marking/stock/transfers?id=7', 'Логистика примет или отклонит передачу. Отменить её нельзя.'],
    ['отклонённая, кодов на складе нет', '/marking/stock/transfers?id=2', 'Коды этой передачи уже отправлены снова или их больше нет на складе.'],
  ])('%s — кнопки нет', async (_, path, text) => {
    await openAt(path)
    expect(within(details()).getByText(text)).toBeTruthy()
    expect(within(details()).queryByRole('button', { name: 'Отправить снова' })).toBeNull()
  })

  it('отклонённая, коды которой уже отправлены снова, — кнопки нет', async () => {
    shipments.mockResolvedValue([shipment(9, 'sent', 'Хоргос Карго', '2026-12-14T08:00:00Z', [item(4, 1, 64)]), ...list()])
    await openAt('/marking/stock/transfers?id=5')
    expect(within(details()).getByText('Коды этой передачи уже отправлены снова или их больше нет на складе.')).toBeTruthy()
    expect(within(details()).queryByRole('button', { name: 'Отправить снова' })).toBeNull()
  })

  it.each([
    ['карго удалён', { cargoDeleted: true }, '64 кода, Урумчи Логистик (удалён)'],
    ['отклонена системой', { rejectedBySystem: true }, '64 кода, Урумчи Логистик'],
  ] as const)('%s — «их можно отправить другой логистике»', async (_, extra, title) => {
    shipments.mockResolvedValue(list().map((one) => one.id === 5 ? { ...one, ...extra } : one))
    await openAt('/marking/stock/transfers?id=5')

    const card = details()
    expect(within(card).getByRole('heading', { name: title })).toBeTruthy()
    expect(within(card).getByText('Коды вернулись на склад, их можно отправить другой логистике.')).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Отправить снова' })).toBeTruthy()
    expect(within(rowOf(dateTimeText('2026-12-11T08:00:00Z'))).getByText(title.slice('64 кода, '.length))).toBeTruthy()
  })

  it('причина в списке: слова карго — в кавычках, причина системы («Карго удалён») — без кавычек', async () => {
    shipments.mockResolvedValue(list().map((one) => one.id === 2 ? { ...one, rejectedBySystem: true, note: 'Карго удалён' } : one))
    await openAt('/marking/stock/transfers?status=rejected')

    expect(bodyRows().map((one) => one.querySelector('.stk-tr-note')?.textContent)).toEqual([`«${REASON}»`, 'Карго удалён'])
    expect(bodyRows()[1].querySelector('.stk-tr-note')?.getAttribute('title')).toBe('Карго удалён')
  })
})

describe('TransfersPage: состояния', () => {
  it('загрузка — заготовка и «Загружаем передачи…»', async () => {
    shipments.mockReturnValue(new Promise(() => {}))
    window.history.replaceState(null, '', '/marking/stock/transfers')
    render(<TransfersPage user={client} onLogout={() => {}} />)
    expect(screen.getByRole('status').textContent).toBe('Загружаем передачи…')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Передачи')
    expect(screen.getByRole('link', { name: 'Склад' }).getAttribute('href')).toBe('/marking/stock')
  })

  it('ошибка — «Не удалось загрузить передачи», «Повторить» загружает снова', async () => {
    shipments.mockRejectedValueOnce(new Error('сеть'))
    window.history.replaceState(null, '', '/marking/stock/transfers')
    const actor = userEvent.setup()
    render(<TransfersPage user={client} onLogout={() => {}} />)

    expect(await screen.findByText('Не удалось загрузить передачи')).toBeTruthy()
    await actor.click(screen.getByRole('button', { name: 'Повторить' }))

    expect(await screen.findByRole('group', { name: 'Статус передачи' })).toBeTruthy()
    expect(shipments).toHaveBeenCalledTimes(2)
    expect(stock).toHaveBeenCalledTimes(2)
  })

  it('передач нет — «Передач ещё не было» и ссылка на «Склад», без фильтра и подробностей', async () => {
    shipments.mockResolvedValue([])
    window.history.replaceState(null, '', '/marking/stock/transfers?id=5')
    render(<TransfersPage user={client} onLogout={() => {}} />)

    expect(await screen.findByText('Передач ещё не было')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Открыть «Склад»' }).getAttribute('href')).toBe('/marking/stock')
    expect(screen.queryByRole('group', { name: 'Статус передачи' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Передача' })).toBeNull()
  })
})

// Передачи карго импортёру: №12 ждёт, №11 отклонил импортёр (его коды уже ушли снова в №12), №10 принята, №9 отклонила
// система — импортёр удалён, 40 из 64 кодов у карго.
const toImporter = (id: number, status: ImporterShipment['status'], createdAt: string, extra: Partial<ImporterShipment> = {}): ImporterShipment => ({
  id, status, note: '', rejectedBySystem: false, cargoId: 7, cargoName: 'Урумчи Логистик', cargoDeleted: false, importerId: 9, importerName: 'ТОО Импорт',
  importerDeleted: false, codeCount: 180, createdAt, decidedAt: status === 'sent' ? null : createdAt.replace('T08', 'T20'), items: [item(5, 1, 180)], ...extra,
})
const importerList = (): ImporterShipment[] => [
  toImporter(12, 'sent', '2026-12-14T08:00:00Z'),
  toImporter(11, 'rejected', '2026-12-13T08:00:00Z', { note: 'Не тот товар' }),
  toImporter(10, 'accepted', '2026-12-12T08:00:00Z'),
  toImporter(9, 'rejected', '2026-12-11T08:00:00Z', { note: 'Импортёр удалён', rejectedBySystem: true, importerDeleted: true, importerName: 'ТОО Старый', cargoDeleted: true,
    codeCount: 64, items: [item(4, 1, 64)] }),
]
const cargoRow = (fileId: number, sourceRow: number, atCargo: number) => ({ ...row(fileId, sourceRow, 0), clientName: 'ИП Сёмин', atCargo })
const cargo: User = { id: 7, name: 'Урумчи Логистик', email: 'cargo@example.com', role: 'cargo' }
const importer: User = { id: 9, name: 'ТОО Импорт', email: 'importer@example.com', role: 'importer' }

async function openPage(page: 'cargo' | 'importer', path: string) {
  window.history.replaceState(null, '', path)
  const actor = userEvent.setup()
  render(page === 'cargo' ? <CargoTransfersPage user={cargo} onLogout={() => {}} /> : <ImporterShipmentsPage user={importer} onLogout={() => {}} />)
  await screen.findByRole('group', { name: 'Статус передачи' })
  return actor
}

describe('CargoTransfersPage', () => {
  beforeEach(() => {
    importerShipments.mockResolvedValue(importerList())
    cargoStock.mockResolvedValue([cargoRow(5, 1, 0), cargoRow(4, 1, 40)])
  })

  it('передачи импортёрам: столбец «Импортёр», получатель в списке и подробностях, адрес — свой; данные клиента не читает', async () => {
    const actor = await openPage('cargo', '/marking/cargo-stock/transfers')

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Передачи импортёрам')
    expect(within(table()).getByRole('columnheader', { name: 'Импортёр' })).toBeTruthy()
    expect(filterButton(/^Все 4$/)).toBeTruthy()
    expect(within(details()).getByRole('heading', { name: '180 кодов, ТОО Импорт' })).toBeTruthy()
    expect(within(details()).getByText('Импортёр примет или отклонит передачу. Отменить её нельзя.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Склад' }).getAttribute('href')).toBe('/marking/cargo-stock')
    expect(stock).not.toHaveBeenCalled()
    expect(shipments).not.toHaveBeenCalled()

    await actor.click(filterButton(/^Отклонено/))
    expect(address()).toBe('/marking/cargo-stock/transfers?status=rejected')
    // Слова импортёра — в кавычках, причина системы — как есть; удалённый импортёр — «(удалён)».
    expect(bodyRows().map((one) => one.querySelector('.stk-tr-note')?.textContent)).toEqual(['«Не тот товар»', 'Импортёр удалён'])
    expect(within(bodyRows()[1]).getByText('ТОО Старый (удалён)')).toBeTruthy()
    // Коды №11 уже ушли снова — кнопки нет.
    expect(within(details()).getByText('Коды этой передачи уже отправлены снова или их больше нет на складе.')).toBeTruthy()
    expect(within(details()).queryByRole('button', { name: 'Отправить снова' })).toBeNull()

    await actor.click(within(bodyRows()[1]).getByText('ТОО Старый (удалён)'))
    expect(address()).toBe('/marking/cargo-stock/transfers?id=9&status=rejected')
    const card = details()
    expect(within(card).getByRole('heading', { name: '64 кода, ТОО Старый (удалён)' })).toBeTruthy()
    expect(within(card).getByText('Причина отказа').nextElementSibling?.textContent).toBe('Импортёр удалён')
    expect(within(card).getByText('Коды вернулись на склад, их можно отправить другому импортёру. Сейчас на складе 40 из 64 кодов этой передачи — снова уйдут только они.')).toBeTruthy()
  })

  it('принятая — «Коды у импортёра.»; «Отправить снова» — к выбору «Склада» не больше остатка и на склад карго', async () => {
    const actor = await openPage('cargo', '/marking/cargo-stock/transfers?id=10')
    expect(within(details()).getByText('Коды у импортёра.')).toBeTruthy()
    expect(within(details()).queryByRole('button')).toBeNull()

    await actor.click(within(table()).getByRole('link', { name: dateTimeText('2026-12-11T08:00:00Z') }))
    await actor.click(within(details()).getByRole('button', { name: 'Отправить снова' }))

    expect(stockSelection.get()).toEqual({ '4:1': '40' })
    expect(address()).toBe('/marking/cargo-stock')
  })

  it('передач нет — «Передач ещё не было» и ссылка на склад карго', async () => {
    importerShipments.mockResolvedValue([])
    window.history.replaceState(null, '', '/marking/cargo-stock/transfers')
    render(<CargoTransfersPage user={cargo} onLogout={() => {}} />)

    expect(await screen.findByText('Передач ещё не было')).toBeTruthy()
    expect(screen.getByText('Отправьте коды импортёру, и здесь появится ответ: принято или отклонено.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Открыть «Склад»' }).getAttribute('href')).toBe('/marking/cargo-stock')
  })
})

describe('ImporterShipmentsPage', () => {
  beforeEach(() => { importerShipments.mockResolvedValue(importerList()) })

  it('входящие от карго: столбец «Карго», отправитель; удалённый карго — «(удалён)»; у решённой кнопок нет', async () => {
    const actor = await openPage('importer', '/marking/importer-shipments')

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Передачи от логистики')
    expect(within(table()).getByRole('columnheader', { name: 'Логистика' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Склад' })).toBeNull()
    const card = details()
    expect(within(card).getByRole('heading', { name: '180 кодов, Урумчи Логистик' })).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Принять' })).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Отклонить' })).toBeTruthy()
    expect(within(bodyRows()[3]).getByText('Урумчи Логистик (удалён)')).toBeTruthy()

    await actor.click(within(bodyRows()[2]).getByRole('link'))
    expect(address()).toBe('/marking/importer-shipments?id=10')
    expect(within(details()).getByText('Коды у вас.')).toBeTruthy()
    expect(within(details()).queryByRole('button')).toBeNull()
  })

  it('«Принять» — accept, передачи перечитаны, выбранная остаётся и уже «Принято»', async () => {
    accept.mockResolvedValue(toImporter(12, 'accepted', '2026-12-14T08:00:00Z'))
    const actor = await openPage('importer', '/marking/importer-shipments?status=sent')
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, status: 'accepted', decidedAt: '2026-12-15T10:00:00Z' } : one))

    await actor.click(within(details()).getByRole('button', { name: 'Принять' }))

    expect(accept).toHaveBeenCalledWith(12)
    expect(await within(details()).findByText('Коды у вас.')).toBeTruthy()
    expect(address()).toBe('/marking/importer-shipments?id=12')
    expect(within(details()).getByRole('heading', { name: '180 кодов, Урумчи Логистик' })).toBeTruthy()
    expect(within(details()).queryByRole('button', { name: 'Принять' })).toBeNull()
    expect(filterButton(/^Принято 2$/)).toBeTruthy()
    // Кнопки исчезли — фокус на карточке, а не на body; итог — диктору.
    await waitFor(() => expect(document.activeElement).toBe(details()))
    expect(within(details()).getByRole('status').textContent).toBe('Передача принята')
  })

  it('пока идёт «Принять»: индикатор только на ней, «Отклонить» недоступна', async () => {
    accept.mockReturnValue(new Promise(() => {}))
    const actor = await openPage('importer', '/marking/importer-shipments')

    await actor.click(within(details()).getByRole('button', { name: 'Принять' }))

    const [acceptButton, rejectButton] = ['Принять', 'Отклонить'].map((name) => within(details()).getByRole('button', { name }) as HTMLButtonElement)
    expect(acceptButton.getAttribute('aria-busy')).toBe('true')
    expect(rejectButton.getAttribute('aria-busy')).toBeNull()
    expect([acceptButton.disabled, rejectButton.disabled]).toEqual([true, true])
  })

  it('ответ пришёл после ухода со страницы — адрес не меняется, список не перечитывается', async () => {
    let answer = (_: ImporterShipment) => {}
    accept.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const actor = await openPage('importer', '/marking/importer-shipments?status=sent')
    await actor.click(within(details()).getByRole('button', { name: 'Принять' }))
    cleanup()

    answer(toImporter(12, 'accepted', '2026-12-14T08:00:00Z'))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(address()).toBe('/marking/importer-shipments?status=sent')
    expect(importerShipments).toHaveBeenCalledTimes(1)
  })

  it('импортёр выбрал другую передачу, пока шёл ответ, — адрес остаётся, список тихо перечитан', async () => {
    let answer = (_: ImporterShipment) => {}
    accept.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const actor = await openPage('importer', '/marking/importer-shipments')
    await actor.click(within(details()).getByRole('button', { name: 'Принять' }))
    await actor.click(within(bodyRows()[2]).getByRole('link'))
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, status: 'accepted', decidedAt: '2026-12-15T10:00:00Z' } : one))

    answer(toImporter(12, 'accepted', '2026-12-14T08:00:00Z'))

    await waitFor(() => expect(filterButton(/^Принято 2$/)).toBeTruthy())
    expect(address()).toBe('/marking/importer-shipments?id=10')
    expect(within(details()).getByText('Коды у вас.')).toBeTruthy()
  })

  it('ошибка отклонения — окно открыто, причина в нём, кнопки снова доступны', async () => {
    let fail = (_: Error) => {}
    reject.mockReturnValue(new Promise((_, rejectWith) => { fail = rejectWith }))
    const actor = await openPage('importer', '/marking/importer-shipments')

    await actor.click(within(details()).getByRole('button', { name: 'Отклонить' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Отклонить передачу' }))
    await actor.type(dialog.getByRole('textbox', { name: 'Причина' }), 'Не тот рейс')
    await actor.click(dialog.getByRole('button', { name: 'Отклонить' }))
    // Пока идёт запрос: индикатор на «Отклонить» в окне, «Отмена» и Esc окно не закрывают.
    expect(dialog.getByRole('button', { name: 'Отклонить' }).getAttribute('aria-busy')).toBe('true')
    expect((dialog.getByRole('button', { name: 'Отмена' }) as HTMLButtonElement).disabled).toBe(true)
    await actor.keyboard('{Escape}')
    expect(screen.getByRole('dialog', { name: 'Отклонить передачу' })).toBeTruthy()

    fail(new Error('Сеть недоступна'))

    expect(await screen.findByText('Сеть недоступна')).toBeTruthy()
    await waitFor(() => expect(importerShipments).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Отклонить' }).getAttribute('aria-busy')).toBeNull())
    expect((dialog.getByRole('textbox', { name: 'Причина' }) as HTMLTextAreaElement).value).toBe('Не тот рейс')
    expect((dialog.getByRole('button', { name: 'Отклонить' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('«Отклонить» — без причины нельзя; с причиной — reject и список перечитан', async () => {
    reject.mockResolvedValue(toImporter(12, 'rejected', '2026-12-14T08:00:00Z', { note: 'Не тот рейс' }))
    const actor = await openPage('importer', '/marking/importer-shipments')
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, status: 'rejected', note: 'Не тот рейс', decidedAt: '2026-12-15T10:00:00Z' } : one))

    await actor.click(within(details()).getByRole('button', { name: 'Отклонить' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Отклонить передачу' }))
    const submit = dialog.getByRole('button', { name: 'Отклонить' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    await actor.type(dialog.getByRole('textbox', { name: 'Причина' }), 'Не тот рейс ')
    await actor.click(submit)

    expect(reject).toHaveBeenCalledWith(12, 'Не тот рейс')
    expect(await within(details()).findByText('Коды вернулись логистике.')).toBeTruthy()
    expect(within(details()).getByText('Причина отказа').nextElementSibling?.textContent).toBe('Не тот рейс')
    expect(importerShipments).toHaveBeenCalledTimes(2)
  })

  it('уже решена (409) — сообщение сервера и список перечитан', async () => {
    accept.mockRejectedValue(Object.assign(new Error('Передача уже решена'), { status: 409 }))
    const actor = await openPage('importer', '/marking/importer-shipments')
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, status: 'rejected', rejectedBySystem: true, note: 'Импортёр отключён' } : one))

    await actor.click(within(details()).getByRole('button', { name: 'Принять' }))

    expect(await screen.findByText('Передача уже решена')).toBeTruthy()
    await waitFor(() => expect(within(details()).getByText('Коды вернулись логистике.')).toBeTruthy())
    expect(importerShipments).toHaveBeenCalledTimes(2)
  })
})
