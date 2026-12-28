// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Mock, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { navigate } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { AcceptancePage } from './AcceptancePage'
import { ClientShipment, clientShipmentsApi } from './clientShipmentsApi'
import { BillProgress, ImporterShipment, importerShipmentsApi } from './importerShipmentsApi'
import { CirculationDetails, HandoverDetails, ImporterOperation, importerStockApi } from './importerStockApi'
import { markingApi } from './markingApi'
import { createdText } from './MarkingListPage'
import { BillRows, Shipment, ShipmentItem, shipmentsApi } from './shipmentsApi'

// «Приёмка»: импортёру — накладные от логистики, клиенту — от импортёра; таблица и подробности (?id=); логисту — только подробности. Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./importerShipmentsApi', () => ({ importerShipmentsApi: { shipments: vi.fn(), boxes: vi.fn(), rows: vi.fn(), photoUrl: vi.fn(), accept: vi.fn(), reject: vi.fn(), undo: vi.fn() } }))
vi.mock('./importerStockApi', () => ({ importerStockApi: { circulate: vi.fn(), circulateByKey: vi.fn(), handOver: vi.fn(), handOverByKey: vi.fn() } }))
vi.mock('./markingApi', () => ({ markingApi: { clients: vi.fn() } }))
vi.mock('./clientShipmentsApi', () => ({ clientShipmentsApi: { shipments: vi.fn(), boxes: vi.fn(), rows: vi.fn(), photoUrl: vi.fn(), accept: vi.fn(), reject: vi.fn() } }))
vi.mock('./shipmentsApi', async (importOriginal) => ({ ...await importOriginal<typeof import('./shipmentsApi')>(), shipmentsApi: { shipments: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const importerShipments = vi.mocked(importerShipmentsApi.shipments)
const shipments = importerShipments
const boxes = vi.mocked(importerShipmentsApi.boxes)
const billRows = vi.mocked(importerShipmentsApi.rows)
const accept = vi.mocked(importerShipmentsApi.accept)
const reject = vi.mocked(importerShipmentsApi.reject)
const undo = vi.mocked(importerShipmentsApi.undo)
const circulate = vi.mocked(importerStockApi.circulate)
const handOver = vi.mocked(importerStockApi.handOver)
const operation: ImporterOperation = { id: 1, kind: 'handover', codeCount: 180, createdAt: '', items: [] }

const LONG = '广州鞋业-2026冬季女鞋订单-最终版-客户确认(3).xlsx'
const NAMES: Record<number, string> = { 1: 'Детская обувь, партия 1.xlsx', 3: '999-202782销售单(1).xlsx', 4: LONG, 5: 'Зима женская, дозаказ.xlsx', 6: '999-202641销售单.xlsx' }
const REASON = 'Не тот рейс, отправьте после 20 декабря'

const item = (fileId: number, sourceRow: number, count: number, extra: Partial<ShipmentItem> = {}): ShipmentItem =>
  ({ fileId, fileName: NAMES[fileId], sourceRow, name: `Товар ${sourceRow}`, article: '', sizes: '', count, ...extra })
const shipment = (id: number, status: ImporterShipment['status'], cargoName: string, createdAt: string, items: ShipmentItem[], extra: Partial<ImporterShipment> = {}): ImporterShipment => ({
  id, status, note: '', rejectedBySystem: false, cargoId: 7, cargoName, cargoDeleted: false, importerId: 9, importerName: 'ТОО Импорт', importerDeleted: false,
  codeCount: items.reduce((sum, one) => sum + one.count, 0), createdAt, decidedAt: status === 'sent' ? null : createdAt.replace('T08', 'T20'), items, ...extra,
})
const boot = { name: 'Ботинки', article: 'H-2206-1', sizes: '36-1, 37-2' }
// Новые сверху: две ждут, две отклонены, две приняты.
const list = (): ImporterShipment[] => [
  shipment(7, 'sent', 'Урумчи Логистик', '2026-12-13T08:00:00Z', [item(5, 1, 180)]),
  shipment(6, 'sent', 'Хоргос Карго', '2026-12-12T08:00:00Z', [item(3, 1, 10)]),
  shipment(5, 'rejected', 'Урумчи Логистик', '2026-12-11T08:00:00Z', [item(4, 1, 64)], { note: REASON }),
  shipment(4, 'accepted', 'Урумчи Логистик', '2026-12-05T08:00:00Z', [item(3, 1, 60, boot), item(3, 2, 5, boot), item(4, 1, 96)]),
  shipment(3, 'accepted', 'Урумчи Логистик', '2026-11-20T08:00:00Z', [item(6, 1, 620)]),
  shipment(2, 'rejected', 'Хоргос Карго', '2026-11-18T08:00:00Z', [item(6, 1, 620)], { note: 'Не успеваем, отправьте другому импортёру' }),
]

beforeEach(() => {
  vi.resetAllMocks()
  // Даты этого года — без года: «сегодня» закреплено.
  vi.setSystemTime(new Date(2026, 11, 21, 12))
  shipments.mockResolvedValue(list())
  billRows.mockResolvedValue({ fields: [], rows: [] })
  vi.mocked(clientShipmentsApi.rows).mockResolvedValue({ fields: [], rows: [] })
  vi.mocked(markingApi.clients).mockResolvedValue([])
})
afterEach(() => { cleanup(); vi.useRealTimers() })

const importer: User = { id: 9, name: 'ТОО Импорт', email: 'importer@example.com', role: 'importer' }
const address = () => window.location.pathname + window.location.search

async function openAt(path: string, user = importer) {
  window.history.replaceState(null, '', path)
  const actor = userEvent.setup()
  render(<ConfirmProvider><AcceptancePage user={user} onLogout={() => {}} /></ConfirmProvider>)
  await waitFor(() => expect(screen.queryByText('Загружаем…')).toBeNull())
  return actor
}

const table = () => screen.getByRole('table', { name: 'Накладные' })
const bodyRows = () => within(table()).getAllByRole('row').slice(1)
// Номер накладной — из ссылки «№ 7».
const numberOf = (row: HTMLElement) => row.querySelector('.mkl-name')?.textContent?.replace(/^№ /, '')
const numbers = () => bodyRows().map(numberOf)
const rowOf = (id: number) => bodyRows().find((one) => numberOf(one) === String(id)) as HTMLElement
const badge = (id: number) => rowOf(id).querySelector('.mkl-state-col .badge')?.textContent
// Пояснение под статусом и ячейки этапов строки: «число процент», жёлтая (шаг получателя) — с « — ваш ход».
const note = (id: number) => rowOf(id).querySelector('.mkl-state-note')?.textContent ?? ''
const stageCells = (box: HTMLElement) => [...box.querySelectorAll('td.mkl-stage-col')].map((one) =>
  `${one.querySelector('.mkl-stage-done')?.textContent} ${one.querySelector('.mkl-stage-pct')?.textContent}${one.classList.contains('mkl-stage-mine') ? ' — ваш ход' : ''}`)
const stagesOf = (id: number) => stageCells(rowOf(id))
// Страница накладной: другая сторона над заголовком, под ним — сколько строк и кодов (summary) и даты (dates); ход накладной —
// те же ячейки этапов, что в списке (strip); заголовки и ячейки таблицы, статус строки (по номеру) с подсказкой.
const details = () => screen.getByRole('region', { name: 'Передача' })
const kind = () => details().querySelector('.mk-head-kind')?.textContent
const subs = () => [...details().querySelectorAll('.mk-bill-sub')].map((one) => one.textContent)
const summary = () => subs()[0]
const dates = () => subs()[1]
const strip = () => stageCells(within(details()).getByRole('table', { name: 'Ход накладной' }))
const short = (iso: string) => createdText(iso, new Date())
const lines = () => within(details()).getByRole('table', { name: 'Строки накладной' })
const heads = () => within(lines()).getAllByRole('columnheader').map((one) => one.textContent)
const cells = () => within(lines()).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell').map((one) => one.textContent))
const stage = (n: number) => {
  const cell = within(lines()).getAllByRole('row')[n].querySelector('td.mk-stage')
  const badge = cell?.querySelector('.badge')
  expect(cell?.getAttribute('aria-description')).toBe(badge?.getAttribute('data-tip'))
  return [badge?.textContent, badge?.className.replace('badge ', ''), badge?.getAttribute('data-tip')]
}
// Пояснение под статусом строки: текст и красное ли оно (что вернул клиент).
const rowNote = (n: number) => {
  const text = within(lines()).getAllByRole('row')[n].querySelector('.mk-stage-note')
  return [text?.textContent ?? '', text?.classList.contains('error') ?? false]
}
// Кнопки страницы накладной — ровно эти и в этом порядке; на кнопке шага — сколько кодов она затронет.
const expectButtons = (names: string[]) => expect(within(details()).queryAllByRole('button')).toEqual(names.map((name) => within(details()).getByRole('button', { name })))
// Кнопка страницы накладной по названию, число кодов на ней — любое: шаги делают только там.
const stepName = (name: string) => new RegExp(`^${name}( · |$)`)
const pageButton = (name: string) => within(details()).getByRole('button', { name: stepName(name) }) as HTMLButtonElement
const accepted = () => screen.findByText(/ · принята /)
// «Принять» на странице накладной и в окне подтверждения.
async function acceptOpen(actor: ReturnType<typeof userEvent.setup>) {
  await actor.click(pageButton('Принять'))
  await actor.click(within(screen.getByRole('dialog', { name: /^Принять накладную № \d+\?$/ })).getByRole('button', { name: 'Принять' }))
}
// Плашки над таблицей: «Все», шаги получателя («Ваш ход») и итоги; число — только когда накладные есть.
const chipBar = () => screen.getByRole('group', { name: 'Накладные' })
const chipButtons = () => within(chipBar()).getAllByRole('button')
const chips = () => chipButtons().map((one) => one.textContent)
const chip = (name: string) => within(chipBar()).getByRole('button', { name })
const pressed = () => chipButtons().filter((one) => one.getAttribute('aria-pressed') === 'true').map((one) => one.textContent)

describe('Приёмка импортёра: таблица', () => {
  it('плашки с числами, нажатие меняет список и адрес без новой записи истории, повторное — снова все; строка целиком открывает накладную, «Приёмка» — назад к той же плашке', async () => {
    const actor = await openAt('/marking/importer-shipments')

    expect(chips()).toEqual(['Все: 6', 'Примите коды: 2', 'Передано', 'Отклонено: 2'])
    expect(pressed()).toEqual(['Все: 6'])
    expect(numbers()).toEqual(['7', '6', '5', '4', '3', '2'])

    const length = window.history.length
    await actor.click(chip('Отклонено: 2'))
    expect(pressed()).toEqual(['Отклонено: 2'])
    expect(numbers()).toEqual(['5', '2'])
    expect(address()).toBe('/marking/importer-shipments?status=rejected')
    await actor.click(chip('Отклонено: 2'))
    expect([pressed(), address()]).toEqual([['Все: 6'], '/marking/importer-shipments'])
    await actor.click(chip('Отклонено: 2'))
    expect(window.history.length).toBe(length)

    await actor.click(within(rowOf(2)).getByText('Хоргос Карго'))
    expect(address()).toBe('/marking/importer-shipments?id=2&status=rejected')
    expect(within(details()).getByRole('heading', { level: 1, name: 'Накладная № 2' })).toBeTruthy()
    expect(kind()).toBe('Логистика · Хоргос Карго')
    expect(screen.queryByRole('table', { name: 'Накладные' })).toBeNull()

    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect(address()).toBe('/marking/importer-shipments?status=rejected')
    expect(numbers()).toEqual(['5', '2'])

    // Ссылка с номером — то же самое.
    const link = within(rowOf(5)).getByRole('link', { name: '№ 5' })
    expect(link.getAttribute('href')).toBe('/marking/importer-shipments?id=5&status=rejected')
    await actor.click(link)
    expect(address()).toBe('/marking/importer-shipments?id=5&status=rejected')
  })

  it('столбцы — как в «Маркировках»: номер по порядку и этапы накладной; накладная — номером, один раз; кнопок в строках нет; имени файла нет ни в таблице, ни в подсказках', async () => {
    await openAt('/marking/importer-shipments')
    expect(within(table()).getAllByRole('columnheader').map((one) => one.textContent)).toEqual(['№', 'Логистика', 'Накладная', 'Кодов', 'Принято', 'Введено в оборот', 'У клиента', 'Статус', ''])
    expect(bodyRows().map((one) => within(one).getAllByRole('cell')[0].textContent)).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(within(table()).queryByRole('button')).toBeNull()
    expect(document.body.innerHTML).not.toContain('.xlsx')
  })

  it.each(['done', 'rejected'])('плашка итога %s пуста — «Ничего не найдено…», плашка и адрес на месте', async (status) => {
    shipments.mockResolvedValue(list().filter((one) => one.status !== status))
    await openAt(`/marking/importer-shipments?status=${status}`)
    expect(screen.getByText('Ничего не найдено. Измените поиск или фильтр.')).toBeTruthy()
    expect(pressed()).toEqual([status === 'done' ? 'Передано' : 'Отклонено'])
    expect(address()).toBe(`/marking/importer-shipments?status=${status}`)
  })

  it.each(['sent', 'circulate', 'handover'])('шаг %s в адресе, а накладных с ним нет — фильтр снят и из адреса убран, вместо плашек шагов — «Здесь от вас ничего не нужно»', async (status) => {
    shipments.mockResolvedValue(list().filter((one) => one.status !== 'sent'))
    await openAt(`/marking/importer-shipments?status=${status}`)
    await waitFor(() => expect(address()).toBe('/marking/importer-shipments'))
    expect(chips()).toEqual(['Все: 4', 'Передано', 'Отклонено: 2'])
    expect(pressed()).toEqual(['Все: 4'])
    expect(within(chipBar()).getByText('Здесь от вас ничего не нужно')).toBeTruthy()
    expect(numbers()).toEqual(['5', '4', '3', '2'])
  })

  it('причина отказа — под статусом: слова импортёра — в кавычках, причина системы («Импортёр удалён») — без кавычек; целиком — в подсказке', async () => {
    shipments.mockResolvedValue(list().map((one) => one.id === 2 ? { ...one, rejectedBySystem: true, note: 'Импортёр удалён' } : one))
    await openAt('/marking/importer-shipments?status=rejected')

    expect([5, 2].map(note)).toEqual([`Причина: «${REASON}»`, 'Причина: Импортёр удалён'])
    expect(bodyRows().map((one) => one.querySelector('.mkl-state-note')?.getAttribute('data-tip'))).toEqual([`Причина: «${REASON}»`, 'Причина: Импортёр удалён'])
  })
})

describe('Приёмка импортёра: подробности', () => {
  it('?id= — эта накладная: под номером — сколько строк и кодов и даты, ход — этапами; строки двух заказов, одинаковые товары — двумя строками; имён файлов нет', async () => {
    await openAt('/marking/importer-shipments?id=4')

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Накладная № 4')
    expect(kind()).toBe('Логистика · Урумчи Логистик')
    expect([summary(), dates()]).toEqual(['3 строки · 161 код', `отправлена ${short('2026-12-05T08:00:00Z')} · принята ${short('2026-12-05T20:00:00Z')}`])
    expect(within(within(details()).getByRole('table', { name: 'Ход накладной' })).getAllByRole('columnheader').map((one) => one.textContent)).toEqual(['Принято', 'Введено в оборот', 'У клиента'])
    expect(strip()).toEqual(['161 100%', '0 0%', '0 0%'])
    // Пути остановками и нижней строки больше нет.
    expect(within(details()).queryByRole('navigation')).toBeNull()
    expect(details().querySelector('.mk-bottombar')).toBeNull()
    // Принята целиком, шага нет — бейдж вместо кнопок, пояснений нет.
    expect(details().querySelector('.mk-head-actions .badge')?.textContent).toBe('Принято')
    expect(within(details()).queryByText(/Причина|вернулись/)).toBeNull()

    // Строки — в порядке позиций накладной.
    expect(heads()).toEqual(['№', 'Артикул', 'Наименование', 'Размерный ряд', 'Коды', 'Статус'])
    expect(cells()).toEqual([
      ['1', 'H-2206-1', 'Ботинки', '36-1, 37-2', '60 кодов', 'Принято'],
      ['2', 'H-2206-1', 'Ботинки', '36-1, 37-2', '5 кодов', 'Принято'],
      ['3', '—', 'Товар 1', '—', '96 кодов', 'Принято'],
    ])
    expect(document.body.innerHTML).not.toContain('.xlsx')
  })

  it('ждущая: шаг получателя — жёлтый этап «Принято» и «Примите коды» у строк, «Принять» с числом кодов — последней; пустые столбцы не показаны', async () => {
    await openAt('/marking/importer-shipments?id=7')

    expect([summary(), dates()]).toEqual(['1 строка · 180 кодов', `отправлена ${short('2026-12-13T08:00:00Z')}`])
    expect(strip()).toEqual(['0 0% — ваш ход', '0 0%', '0 0%'])
    expectButtons(['Приехало не всё', 'Отклонить', 'Принять · 180 кодов'])
    expect(details().querySelector('.mk-head .badge')).toBeNull()
    expect(heads()).toEqual(['№', 'Наименование', 'Коды', 'Статус'])
    expect(cells()).toEqual([['1', 'Товар 1', '180 кодов', 'Примите коды']])
    expect(stage(1)).toEqual(['Примите коды', 'warn', null])
    expect(within(lines()).queryByRole('checkbox')).toBeNull()
  })

  it('отклонённая — причина сверху и у строк, коды вернулись логистике; отклонила система — её причина без кавычек', async () => {
    await openAt('/marking/importer-shipments?id=5')
    expect(dates()).toBe(`отправлена ${short('2026-12-11T08:00:00Z')} · отклонена ${short('2026-12-11T20:00:00Z')}`)
    expect(strip()).toEqual(['0 0%', '0 0%', '0 0%'])
    expect(details().querySelector('.mk-head-actions .badge')?.textContent).toBe('Отклонено')
    expect(within(details()).getByText(`Причина: «${REASON}». Коды вернулись логистике.`)).toBeTruthy()
    expect(stage(1)).toEqual(['Отклонено', 'error', `Причина: «${REASON}»`])

    cleanup()
    shipments.mockResolvedValue(list().map((one) => one.id === 2 ? { ...one, rejectedBySystem: true, note: 'Импортёр удалён' } : one))
    await openAt('/marking/importer-shipments?id=2')
    expect(within(details()).getByText('Отклонила система: Импортёр удалён. Коды вернулись логистике.')).toBeTruthy()
    expect(stage(1)[2]).toBe('Отклонила система: Импортёр удалён')
  })

  describe('строки заказа (rows)', () => {
    const FIELDS = [{ key: 'name', title: 'Наименование' }, { key: 'article', title: 'Артикул' }, { key: 'brand', title: 'Торговая марка' }, { key: 'child', title: 'Детская обувь' }, { key: 'color', title: 'Цвет' }]
    // Накладная 4: строка 2 — без фото и кода коробки; третьей (другой заказ) в ответе нет; «Цвет» пуст у всех.
    const rows = (): BillRows => ({ fields: FIELDS, rows: [
      { fileId: 3, sourceRow: 1, cells: { name: 'Ботинки зимние', article: 'H-2206-1', brand: 'BONAVI', child: 'Да' }, boxCode: '15274-001', photo: 'data:image/png;base64,AAAA' },
      { fileId: 3, sourceRow: 2, cells: { brand: 'BONAVI' }, boxCode: '', photo: '' },
    ] })

    it('поля, фото и код коробки; пустой столбец скрыт; строки нет в ответе — из накладной; фото открывается крупно', async () => {
      billRows.mockResolvedValue(rows())
      vi.mocked(importerShipmentsApi.photoUrl).mockImplementation((id, fileId, row) => `/photo/${id}/${fileId}/${row}`)
      const actor = await openAt('/marking/importer-shipments?id=4')
      await screen.findByText('15274-001')

      expect(billRows.mock.calls).toEqual([[4]])
      expect(heads()).toEqual(['№', 'Фото', 'Наименование', 'Артикул', 'Торговая марка', 'Детская', 'Код коробки', 'Коды', 'Статус'])
      expect(cells()).toEqual([
        ['1', '', 'Ботинки', 'H-2206-1', 'BONAVI', 'Да', '15274-001', '60 кодов', 'Принято'],
        ['2', '', 'Ботинки', 'H-2206-1', 'BONAVI', '—', '—', '5 кодов', 'Принято'],
        ['3', '', 'Товар 1', '—', '—', '—', '—', '96 кодов', 'Принято'],
      ])
      expect(lines().className).toBe('sheet mk-table mk-has-marks mk-pin-article mk-has-photo')

      expect(within(lines()).getAllByRole('button').map((one) => one.getAttribute('aria-label'))).toEqual(['Фото строки 1'])
      await actor.click(within(lines()).getByRole('button', { name: 'Фото строки 1' }))
      expect(within(screen.getByRole('dialog', { name: 'Фотографии товара' })).getByRole('img').getAttribute('src')).toBe('/photo/4/3/1')
    })

    it('запрос упал — таблица из накладной, «Принять» работает, строки заказа после решения не перезапрашиваются', async () => {
      billRows.mockRejectedValue(new Error('Сеть недоступна'))
      accept.mockResolvedValue({} as ImporterShipment)
      const actor = await openAt('/marking/importer-shipments?id=7')
      expect(cells()).toEqual([['1', 'Товар 1', '180 кодов', 'Примите коды']])
      expect(screen.queryByText('Сеть недоступна')).toBeNull()

      shipments.mockResolvedValue(list().map((one) => one.id === 7 ? { ...one, status: 'accepted', decidedAt: '2026-12-15T10:00:00Z' } : one))
      await acceptOpen(actor)
      expect(accept.mock.calls).toEqual([[7, 180]])
      expect(await accepted()).toBeTruthy()
      expect(stage(1)).toEqual(['Принято', 'ok', null])
      expect(billRows).toHaveBeenCalledTimes(1)
    })

    it('открыли другую накладную — её строки, опоздавший ответ прошлой не применяется', async () => {
      let answer = (_: BillRows) => {}
      billRows.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
      await openAt('/marking/importer-shipments?id=4')
      act(() => navigate('/marking/importer-shipments?id=7', { search: true }))
      expect(billRows.mock.calls).toEqual([[4], [7]])
      await act(async () => answer({ fields: FIELDS, rows: [{ fileId: 5, sourceRow: 1, cells: { brand: 'BONAVI' }, boxCode: '15274-001', photo: '' }] }))
      expect(cells()).toEqual([['1', 'Товар 1', '180 кодов', 'Примите коды']])
    })
  })

  it.each([
    ['/marking/importer-shipments?id=999', '/marking/importer-shipments', list],
    ['/marking/importer-shipments?id=999&status=rejected', '/marking/importer-shipments?status=rejected', list],
    ['/marking/importer-shipments?id=5', '/marking/importer-shipments', () => []],
  ])('чужая или несуществующая накладная (%s) — «Накладная не найдена», без её данных, со ссылкой назад', async (path, back, all) => {
    // Накладной нет в списке импортёра: другого импортёра или её нет вовсе — запроса по номеру нет.
    shipments.mockResolvedValue(all())
    await openAt(path)

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Накладная не найдена')
    expect(screen.getByText('Её нет среди ваших накладных')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Передача' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Приёмка' }).getAttribute('href')).toBe(back)
  })
})

describe('Приёмка импортёра: состояния', () => {
  it('загрузка — «Загружаем…»', () => {
    shipments.mockReturnValue(new Promise(() => {}))
    window.history.replaceState(null, '', '/marking/importer-shipments')
    render(<AcceptancePage user={importer} onLogout={() => {}} />)
    expect(screen.getByText('Загружаем…')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Приёмка')
  })

  it('ошибка — её текст, «Повторить» загружает снова', async () => {
    shipments.mockRejectedValueOnce(new Error('Сеть недоступна'))
    const actor = await openAt('/marking/importer-shipments')

    expect(screen.getByRole('alert').textContent).toContain('Сеть недоступна')
    expect(screen.queryByRole('table')).toBeNull()
    await actor.click(screen.getByRole('button', { name: 'Повторить' }))

    expect(await screen.findByRole('table', { name: 'Накладные' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(shipments).toHaveBeenCalledTimes(2)
  })

  it('накладных нет — «Передач от логистики пока нет»', async () => {
    shipments.mockResolvedValue([])
    await openAt('/marking/importer-shipments')
    expect(screen.getByText('Передач от логистики пока нет')).toBeTruthy()
  })
})

// Передачи логистики импортёру: №12 ждёт, №11 отклонена, №10 принята, №9 отклонила система — логистика удалена.
const toImporter = (id: number, status: ImporterShipment['status'], createdAt: string, extra: Partial<ImporterShipment> = {}): ImporterShipment => ({
  id, status, note: '', rejectedBySystem: false, cargoId: 7, cargoName: 'Урумчи Логистик', cargoDeleted: false, importerId: 9, importerName: 'ТОО Импорт', importerBin: '123456789012',
  importerDeleted: false, codeCount: 180, createdAt, decidedAt: status === 'sent' ? null : createdAt.replace('T08', 'T20'), items: [item(5, 1, 180)], ...extra,
})
const importerList = (): ImporterShipment[] => [
  toImporter(12, 'sent', '2026-12-14T08:00:00Z'),
  toImporter(11, 'rejected', '2026-12-13T08:00:00Z', { note: 'Не тот товар' }),
  toImporter(10, 'accepted', '2026-12-12T08:00:00Z'),
  toImporter(9, 'rejected', '2026-12-11T08:00:00Z', { note: 'Импортёр удалён', rejectedBySystem: true, importerDeleted: true, importerName: 'ТОО Старый', cargoDeleted: true,
    codeCount: 64, items: [item(4, 1, 64)] }),
]

describe('Приёмка импортёра: решение', () => {
  beforeEach(() => { importerShipments.mockResolvedValue(importerList()) })

  it('столбец «Логистика»; удалённая логистика — «(удалён)»; ждущая — шаг плашкой «Примите коды» с подсказкой, кнопки — только в накладной; у решённой кнопок нет и там', async () => {
    const actor = await openAt('/marking/importer-shipments')

    expect(within(table()).getByRole('columnheader', { name: 'Логистика' })).toBeTruthy()
    expect(within(rowOf(9)).getByText('Урумчи Логистик (удалён)')).toBeTruthy()
    expect(within(table()).queryByRole('button')).toBeNull()
    expect([badge(12), rowOf(12).querySelector('.mkl-state-col .badge')?.getAttribute('data-tip')]).toEqual(['Примите коды', 'Откройте накладную — шаг делается в ней'])

    await actor.click(within(rowOf(10)).getByRole('link'))
    expect(address()).toBe('/marking/importer-shipments?id=10')
    expect(within(details()).getByText(/ · принята /)).toBeTruthy()
    expect(within(details()).queryByRole('button')).toBeNull()
  })

  it('«Принять» — accept, накладные перечитаны, открытая остаётся и уже «Принято»', async () => {
    accept.mockResolvedValue(toImporter(12, 'accepted', '2026-12-14T08:00:00Z'))
    const actor = await openAt('/marking/importer-shipments?id=12&status=sent')
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, status: 'accepted', decidedAt: '2026-12-15T10:00:00Z' } : one))

    await acceptOpen(actor)

    expect(accept).toHaveBeenCalledWith(12, 180)
    expect(await accepted()).toBeTruthy()
    expect(address()).toBe('/marking/importer-shipments?id=12&status=sent')
    expect(within(details()).getByRole('heading', { name: 'Накладная № 12' })).toBeTruthy()
    expect(within(details()).queryByRole('button', { name: stepName('Принять') })).toBeNull()
    // Кнопки исчезли — фокус на странице накладной, а не на body; итог — диктору.
    await waitFor(() => expect(document.activeElement).toBe(details()))
    expect(within(details()).getByRole('status').textContent).toBe('Передача принята')
  })

  it('принята последняя накладная шага — «Приёмка» из неё ведёт ко всем накладным: фильтр шага снят и из адреса убран', async () => {
    accept.mockResolvedValue(toImporter(12, 'accepted', '2026-12-14T08:00:00Z'))
    const actor = await openAt('/marking/importer-shipments?id=12&status=sent')
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, status: 'accepted', decidedAt: '2026-12-15T10:00:00Z' } : one))
    await acceptOpen(actor)
    expect(await accepted()).toBeTruthy()

    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    await waitFor(() => expect(address()).toBe('/marking/importer-shipments'))
    expect(pressed()).toEqual(['Все: 4'])
    expect(numbers()).toEqual(['12', '11', '10', '9'])
  })

  it('«Принять» спрашивает, сколько строк и кодов; «Отмена» — запроса нет', async () => {
    const actor = await openAt('/marking/importer-shipments?id=12')
    await actor.click(pageButton('Принять'))
    const box = within(screen.getByRole('dialog', { name: 'Принять накладную № 12?' }))
    expect(box.getByText('1 строка, 180 кодов. Если приехало не всё — выберите в накладной «Приехало не всё».')).toBeTruthy()
    await actor.click(box.getByRole('button', { name: 'Отмена' }))
    expect(accept).not.toHaveBeenCalled()
  })

  it('накладная без логистики: «Вернуть в заказ» — после подтверждения undo и список без неё', async () => {
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 10 ? { ...one, undoable: true, direct: true, cargoName: 'Без логистики' } : one))
    undo.mockResolvedValue(null)
    const actor = await openAt('/marking/importer-shipments?id=10')
    expect(within(details()).getByText('Без логистики')).toBeTruthy()
    expect(within(details()).queryByRole('button', { name: 'Отменить приёмку' })).toBeNull()
    importerShipments.mockResolvedValue(importerList().filter((one) => one.id !== 10))
    await actor.click(within(details()).getByRole('button', { name: 'Вернуть в заказ' }))
    await actor.click(within(screen.getByRole('dialog', { name: 'Вернуть накладную № 10 в заказ?' })).getByRole('button', { name: 'Вернуть в заказ' }))
    expect(undo.mock.calls).toEqual([[10]])
    expect(await screen.findByText('Коды вернулись в заказ')).toBeTruthy()
    expect(window.location.search).toBe('')
    expect(screen.queryByRole('link', { name: '№ 10' })).toBeNull()
  })

  it('«Отменить приёмку» — у принятой с undoable: после подтверждения undo, накладная снова ждёт решения, фокус на странице', async () => {
    const withUndo = importerList().map((one) => one.id === 10 ? { ...one, undoable: true } : one)
    importerShipments.mockResolvedValue(withUndo)
    undo.mockResolvedValue({} as ImporterShipment)
    const actor = await openAt('/marking/importer-shipments?id=10')
    const button = () => within(details()).queryByRole('button', { name: 'Отменить приёмку' })

    await actor.click(button() as HTMLElement)
    const box = () => within(screen.getByRole('dialog', { name: 'Отменить приёмку накладной № 10?' }))
    await actor.click(box().getByRole('button', { name: 'Не отменять' }))
    expect(undo).not.toHaveBeenCalled()

    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 10 ? { ...one, status: 'sent', decidedAt: null } : one))
    await actor.click(button() as HTMLElement)
    await actor.click(box().getByRole('button', { name: 'Отменить приёмку' }))
    expect(undo.mock.calls).toEqual([[10]])
    expect(await within(details()).findByRole('button', { name: 'Принять · 180 кодов' })).toBeTruthy()
    expect(button()).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(details()))
  })

  it.each<[string, Partial<ImporterShipment>]>([
    ['принята, undoable нет (старый сервер)', { status: 'accepted' }],
    ['принята, undoable: false', { status: 'accepted', undoable: false }],
    ['ждёт решения', { status: 'sent', decidedAt: null, undoable: true }],
    ['отклонена', { status: 'rejected', note: 'Брак', undoable: true }],
  ])('«Отменить приёмку» нет: %s', async (_, extra) => {
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 10 ? { ...one, ...extra } : one))
    await openAt('/marking/importer-shipments?id=10')
    expect(within(details()).getByRole('heading', { name: 'Накладная № 10' })).toBeTruthy()
    expect(within(details()).queryByRole('button', { name: 'Отменить приёмку' })).toBeNull()
  })

  it('отменить приёмку нельзя (409) — сообщение сервера, накладные перечитаны', async () => {
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 10 ? { ...one, undoable: true } : one))
    undo.mockRejectedValue(Object.assign(new Error('Коды уже введены в оборот'), { status: 409 }))
    const actor = await openAt('/marking/importer-shipments?id=10')
    importerShipments.mockResolvedValue(importerList())
    await actor.click(within(details()).getByRole('button', { name: 'Отменить приёмку' }))
    await actor.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Отменить приёмку' }))
    expect(await screen.findByText('Коды уже введены в оборот')).toBeTruthy()
    await waitFor(() => expect(within(details()).queryByRole('button', { name: 'Отменить приёмку' })).toBeNull())
  })

  it('пока идёт «Принять»: индикатор только на ней, «Отклонить» недоступна', async () => {
    accept.mockReturnValue(new Promise(() => {}))
    const actor = await openAt('/marking/importer-shipments?id=12')

    await acceptOpen(actor)

    const [acceptButton, rejectButton] = ['Принять', 'Отклонить'].map(pageButton)
    expect(acceptButton.getAttribute('aria-busy')).toBe('true')
    expect(rejectButton.getAttribute('aria-busy')).toBeNull()
    expect([acceptButton.disabled, rejectButton.disabled]).toEqual([true, true])
  })

  it('ответ пришёл после ухода со страницы — адрес не меняется, список не перечитывается', async () => {
    let answer = (_: ImporterShipment) => {}
    accept.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const actor = await openAt('/marking/importer-shipments?id=12&status=sent')
    await acceptOpen(actor)
    cleanup()

    answer(toImporter(12, 'accepted', '2026-12-14T08:00:00Z'))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(address()).toBe('/marking/importer-shipments?id=12&status=sent')
    expect(importerShipments).toHaveBeenCalledTimes(1)
  })

  it('импортёр открыл другую накладную, пока шёл ответ, — она и остаётся, список тихо перечитан', async () => {
    let answer = (_: ImporterShipment) => {}
    accept.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const actor = await openAt('/marking/importer-shipments?id=12')
    await acceptOpen(actor)
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    await actor.click(within(rowOf(10)).getByRole('link'))
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, status: 'accepted', decidedAt: '2026-12-15T10:00:00Z' } : one))

    answer(toImporter(12, 'accepted', '2026-12-14T08:00:00Z'))

    await waitFor(() => expect(importerShipments).toHaveBeenCalledTimes(2))
    expect(address()).toBe('/marking/importer-shipments?id=10')
    expect(within(details()).getByRole('heading', { name: 'Накладная № 10' })).toBeTruthy()
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect(badge(12)).toBe('Принято')
    expect(within(chipBar()).getByText('Здесь от вас ничего не нужно')).toBeTruthy()
  })

  it('ушёл в список, а приёмка не прошла — ошибка видна в списке', async () => {
    let fail = (_: Error) => {}
    accept.mockReturnValue(new Promise((_, rejectWith) => { fail = rejectWith }))
    const actor = await openAt('/marking/importer-shipments?id=12')
    await acceptOpen(actor)
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))

    fail(new Error('Сеть недоступна'))

    expect((await screen.findByRole('alert')).textContent).toContain('Сеть недоступна')
    expect(importerShipments).toHaveBeenCalledTimes(2)
    // Итога диктору нет — только ошибка.
    expect(screen.getByRole('status').textContent).toBe('')
  })

  it('ошибка отклонения — окно открыто, причина в нём, кнопки снова доступны', async () => {
    let fail = (_: Error) => {}
    reject.mockReturnValue(new Promise((_, rejectWith) => { fail = rejectWith }))
    const actor = await openAt('/marking/importer-shipments?id=12')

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
    const actor = await openAt('/marking/importer-shipments?id=12')
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, status: 'rejected', note: 'Не тот рейс', decidedAt: '2026-12-15T10:00:00Z' } : one))

    await actor.click(within(details()).getByRole('button', { name: 'Отклонить' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Отклонить передачу' }))
    const submit = dialog.getByRole('button', { name: 'Отклонить' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    await actor.type(dialog.getByRole('textbox', { name: 'Причина' }), 'Не тот рейс ')
    await actor.click(submit)

    expect(reject).toHaveBeenCalledWith(12, 'Не тот рейс', 180)
    expect(await within(details()).findByText('Причина: «Не тот рейс». Коды вернулись логистике.')).toBeTruthy()
    expect(within(details()).getByRole('status').textContent).toBe('Передача отклонена')
    await waitFor(() => expect(document.activeElement).toBe(details()))
    expect(importerShipments).toHaveBeenCalledTimes(2)
  })

  it('уже решена (409) — сообщение сервера и список перечитан', async () => {
    accept.mockRejectedValue(Object.assign(new Error('Передача уже решена'), { status: 409 }))
    const actor = await openAt('/marking/importer-shipments?id=12')
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, status: 'rejected', rejectedBySystem: true, note: 'Импортёр отключён' } : one))

    await acceptOpen(actor)

    expect(await screen.findByText('Передача уже решена')).toBeTruthy()
    await waitFor(() => expect(within(details()).getByText('Отклонила система: Импортёр отключён. Коды вернулись логистике.')).toBeTruthy())
    expect(importerShipments).toHaveBeenCalledTimes(2)
  })

  describe('«Приехало не всё»', () => {
    // Передача 12: строка 1 — две коробки по 60 кодов, строка 2 — 60 кодов, коды коробок не известны.
    const two = (extra: Partial<ImporterShipment> = {}, first: Partial<ShipmentItem> = {}, second: Partial<ShipmentItem> = {}) =>
      toImporter(12, 'sent', '2026-12-14T08:00:00Z', { items: [item(5, 1, 120, first), item(5, 2, 60, second)], ...extra })
    const withTwo = (one: ImporterShipment) => importerList().map((other) => other.id === 12 ? one : other)
    const box = () => screen.getByRole('dialog', { name: 'Приехало не всё' })
    const check = (name: string) => within(box()).getByRole('checkbox', { name }) as HTMLInputElement
    const submit = () => within(box()).getByRole('button', { name: /^Принять/ }) as HTMLButtonElement

    async function openMissing() {
      importerShipments.mockResolvedValue(withTwo(two()))
      boxes.mockResolvedValue([{ fileId: 5, sourceRow: 1, boxes: [{ code: '15271-001', count: 60 }, { code: '15271-002', count: 60 }] }, { fileId: 5, sourceRow: 2, boxes: [] }])
      const actor = await openAt('/marking/importer-shipments?id=12')
      await actor.click(within(details()).getByRole('button', { name: 'Приехало не всё' }))
      // Отметка в шапке таблицы и три коробки.
      await waitFor(() => expect(within(box()).getAllByRole('checkbox')).toHaveLength(4))
      return actor
    }

    it('строки и их коробки отмечены, строка без кодов коробок — одной отметкой; снята часть — accept с count, коробками и причиной; итог — «Принято частично»', async () => {
      const actor = await openMissing()
      expect(boxes).toHaveBeenCalledWith(12)
      // Строка таблицы — коробка: код, артикул, товар, размеры, кодов.
      expect(within(within(box()).getByRole('table', { name: 'Коробки' })).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell').slice(1).map((cell) => cell.textContent)))
        .toEqual([['15271-001', '', 'Товар 1', '', '60'], ['15271-002', '', 'Товар 1', '', '60'], ['Вся строка', '', 'Товар 2', '', '60']])
      expect((within(box()).getAllByRole('checkbox') as HTMLInputElement[]).every((one) => one.checked)).toBe(true)
      expect(submit().disabled).toBe(true)

      await actor.click(check('15271-002'))
      await actor.click(check('Вся строка: Товар 2'))
      accept.mockResolvedValue({} as ImporterShipment)
      importerShipments.mockResolvedValue(withTwo(two({ status: 'accepted', decidedAt: '2026-12-15T10:00:00Z' },
        { status: 'accepted', missing: 60, missingBoxes: ['15271-002'], note: 'Не приехала' }, { status: 'rejected', note: 'Не приехала' })))
      await actor.click(submit())

      expect(accept.mock.calls).toEqual([[12, 180, [{ fileId: 5, sourceRow: 1, boxes: ['15271-002'] }, { fileId: 5, sourceRow: 2, boxes: [] }], 'Не приехала']])
      expect(await within(details()).findByText('Принятые коды у вас, остальные вернулись логистике.')).toBeTruthy()
      // Что не приехало — видимым текстом, а не только подсказкой на статусе.
      expect(within(details()).getByText('Не приехало: 15271-002; строка 2 целиком. Причина: «Не приехала».')).toBeTruthy()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(within(details()).getByText('Принято частично')).toBeTruthy()
      expect(cells()).toEqual([['1', 'Товар 1', '60 из 120', 'Принято 60 из 120'], ['2', 'Товар 2', '60 кодов', 'Не приехало']])
      expect([stage(1), stage(2)]).toEqual([
        ['Принято 60 из 120', 'warn', 'Приехало не всё: нет 15271-002. Причина: «Не приехала»'], ['Не приехало', 'error', 'Причина: «Не приехала»'],
      ])
    })

    it('сняты все коробки строки — вся строка (boxes: []); снято всё — принять нельзя', async () => {
      const actor = await openMissing()
      for (const name of ['15271-001', '15271-002', 'Вся строка: Товар 2']) await actor.click(check(name))
      expect(submit().disabled).toBe(true)

      await actor.click(check('Вся строка: Товар 2'))
      await actor.click(submit())
      expect(accept.mock.calls).toEqual([[12, 180, [{ fileId: 5, sourceRow: 1, boxes: [] }], 'Не приехала']])
    })

    it('ошибка — в окне, отметки на месте; передачу тем временем решили — окна нет, ошибка на странице', async () => {
      accept.mockRejectedValue(Object.assign(new Error('Логист изменил передачу'), { status: 409 }))
      const actor = await openMissing()
      await actor.click(check('15271-002'))
      await actor.click(submit())
      expect((await within(box()).findByRole('alert')).textContent).toBe('Логист изменил передачу')
      await waitFor(() => expect(submit().disabled).toBe(false))
      expect([check('15271-001').checked, check('15271-002').checked]).toEqual([true, false])

      importerShipments.mockResolvedValue(withTwo(two({ status: 'accepted', decidedAt: '2026-12-15T10:00:00Z' })))
      await actor.click(submit())
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(screen.getByText('Логист изменил передачу')).toBeTruthy()
    })

    it('409: логист изменил передачу — в окне новые коробки, отметка и причина целы, повтор уходит с новым codeCount', async () => {
      const actor = await openMissing()
      await actor.click(check('15271-002'))
      const reason = () => within(box()).getByRole('textbox', { name: 'Причина' }) as HTMLInputElement
      await actor.clear(reason())
      await actor.type(reason(), 'Потеряли')
      accept.mockRejectedValueOnce(Object.assign(new Error('Логист изменил передачу'), { status: 409 }))
      // Строку 2 логист забрал: осталось 120 кодов.
      importerShipments.mockResolvedValue(withTwo(two({ items: [item(5, 1, 120)], codeCount: 120 })))
      boxes.mockResolvedValue([{ fileId: 5, sourceRow: 1, boxes: [{ code: '15271-001', count: 60 }, { code: '15271-002', count: 60 }] }])
      await actor.click(submit())

      await waitFor(() => expect(within(box()).getAllByRole('checkbox')).toHaveLength(3))
      expect(within(box()).getByRole('alert').textContent).toBe('Логист изменил передачу')
      expect([check('15271-001').checked, check('15271-002').checked, reason().value]).toEqual([true, false, 'Потеряли'])
      await waitFor(() => expect(submit().disabled).toBe(false))
      await actor.click(submit())
      expect(accept.mock.calls.map(([, count]) => count)).toEqual([180, 120])
      expect(accept).toHaveBeenLastCalledWith(12, 120, [{ fileId: 5, sourceRow: 1, boxes: ['15271-002'] }], 'Потеряли')
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    })

    it.each([['в списке есть другие', () => importerList().slice(1)], ['передач не осталось', () => []]])('409: логист забрал передачу целиком (%s) — окна нет, ошибка видна', async (_, rest) => {
      const actor = await openMissing()
      await actor.click(check('15271-002'))
      accept.mockRejectedValue(Object.assign(new Error('Логист забрал передачу'), { status: 409 }))
      importerShipments.mockResolvedValue(rest())
      await actor.click(submit())

      expect(await screen.findByText('Накладная не найдена')).toBeTruthy()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.getByText('Логист забрал передачу')).toBeTruthy()
    })
  })

  it('«изменена» — у передачи, которую логист менял; не менял — нет', async () => {
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, changedAt: '2026-12-14T09:30:00Z' } : one))
    const actor = await openAt('/marking/importer-shipments?id=12')
    expect(dates()).toBe(`отправлена ${short('2026-12-14T08:00:00Z')} · изменена ${short('2026-12-14T09:30:00Z')}`)
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect(within(rowOf(12)).getByText(/ · изменена 14\.12, /)).toBeTruthy()
    await actor.click(within(rowOf(10)).getByRole('link'))
    expect(within(details()).queryByText(/изменена/)).toBeNull()
  })
})

// Где коды строки накладной; строка — как у item (файл 5).
const part = (sourceRow: number, extra: Partial<BillProgress>): BillProgress =>
  ({ fileId: 5, sourceRow, accepted: 0, circulated: 0, clientWaiting: 0, handed: 0, clientName: 'ИП Сёмин', clientAccepts: true, returned: null, clientId: 5, clientBin: '', ...extra })
const inWork = (id: number, progress: BillProgress[] | null, extra: Partial<ImporterShipment> = {}) => toImporter(id, 'accepted', `2026-12-${String(id - 20).padStart(2, '0')}T08:00:00Z`, { progress, ...extra })
const RETURNED = { boxes: null, count: 180, note: 'Брак', bySystem: false, at: '' }
// Новые сверху: у каждого шага — накладная; 24 вернул клиент, 21 — старый сервер (progress нет).
const steps = (): ImporterShipment[] => [
  toImporter(29, 'rejected', '2026-12-09T08:00:00Z', { note: 'Брак' }),
  inWork(28, [part(1, { handed: 180 })]),
  inWork(27, [part(1, { circulated: 180 })]),
  toImporter(26, 'sent', '2026-12-06T08:00:00Z'),
  inWork(25, [part(1, { accepted: 180 })]),
  inWork(24, [part(1, { circulated: 180, returned: RETURNED })]),
  inWork(23, [part(1, { clientWaiting: 180 })]),
  toImporter(21, 'accepted', '2026-12-01T08:00:00Z'),
]
const confirm = (title: string) => within(screen.getByRole('dialog', { name: title }))

// Ответ сервера о строках 1–3 файла 5 с правилом: один код ТН ВЭД на строку, сертификат на всех один.
const CERTIFICATE = { kind: 'Сертификат', number: 'ЕАЭС KG 417/043.CN.02.12345' }
const RULED: BillRows = { fields: [], rows: [1, 2, 3].map((sourceRow) => ({ fileId: 5, sourceRow, cells: {}, boxCode: '', photo: '',
  rule: { tnved: '36–41: 6403911100', document: 'Сертификат ЕАЭС KG 417/043.CN.02.12345', parts: { ...CERTIFICATE, from: '2025-07-10', to: '2027-07-09' } } })) }
// Окно «Ввести в оборот»: заполнить всё, чего нет в правиле (№ товаров в ДТ — 1, 2, …), и нажать кнопку с числом кодов. circulated —
// details, которые при этом уходят на сервер про строки sourceRows.
const circulation = () => confirm('Ввести в оборот')
async function circulateOpen(actor: ReturnType<typeof userEvent.setup>, codes: string) {
  const set = (field: HTMLElement, value: string) => { fireEvent.change(field, { target: { value } }) }
  // ТН ВЭД приходит со строками заказа — позже самой накладной.
  await waitFor(() => expect(circulation().getAllByLabelText(/^ТН ВЭД/).map((one) => (one as HTMLInputElement).value)).not.toContain(''))
  set(circulation().getByLabelText('Регистрационный номер ДТ'), '55403/241226/0012345')
  set(circulation().getByLabelText(/^Дата и время решения/), '2026-12-24T16:20')
  circulation().getAllByLabelText(/^№ товара в ДТ/).forEach((field, index) => set(field, String(index + 1)))
  await actor.click(circulation().getByRole('button', { name: `Ввести в оборот · ${codes}` }))
}
const circulated = (sourceRows: number[]): CirculationDetails => ({
  declaration: { number: '55403/241226/0012345', registeredAt: '2026-12-24', customsCode: '55403', decisionCode: '10', decidedAt: '2026-12-24T16:20', exportCountry: 'CN', packageCode: '' },
  document: { ...CERTIFICATE, issuedAt: '2025-07-10' },
  goods: sourceRows.map((sourceRow, index) => ({ fileId: 5, sourceRow, sizes: '36–41', tnved: '6403911100', declarationItem: index + 1, originCountry: 'CN' })),
})
// Окно «Передать клиенту»: ИИН/БИН продавца запомнен, вписать ИИН/БИН покупателя и нажать кнопку с числом кодов. ACT — details,
// которые при этом уходят на сервер.
const handover = () => confirm('Передать клиенту')
const buyerBin = () => handover().getByLabelText('ИИН/БИН покупателя') as HTMLInputElement
async function handOverOpen(actor: ReturnType<typeof userEvent.setup>, codes: string) {
  fireEvent.change(buyerBin(), { target: { value: '987654321098' } })
  await actor.click(handover().getByRole('button', { name: `Передать клиенту · ${codes}` }))
}
const ACT: HandoverDetails = { sellerBin: '123456789012', operationType: 'Реализация', paperNumber: '', paperDate: '', buyers: [{ clientId: 5, bin: '987654321098' }] }
// Итог диктору и кнопки шапки накладной, когда поверх открыто окно: у него свои status и «Ввести в оборот».
const pageStatus = () => details().querySelector('p.sr-only[role="status"]')?.textContent
const headButton = (name: string) => within(details()).getAllByRole('button', { name: stepName(name) }).find((one) => !one.closest('[role="dialog"]')) as HTMLButtonElement

describe('Приёмка импортёра: шаги в таблице', () => {
  beforeEach(() => { importerShipments.mockResolvedValue(steps()) })

  it('плашки — по шагам, «Ваш ход» — жёлтые и по порядку работы; в строке шаг — жёлтой плашкой и жёлтым этапом, иначе — где коды; под статусом — пояснение; кнопок нет', async () => {
    await openAt('/marking/importer-shipments')
    expect(chips()).toEqual(['Все: 8', 'Примите коды: 1', 'Введите в оборот: 1', 'Передайте клиенту: 2', 'Передано: 2', 'Отклонено: 1'])
    expect(chipButtons().map((one) => one.className)).toEqual(['chip-button active', 'chip-button warn', 'chip-button warn', 'chip-button warn', 'chip-button', 'chip-button'])
    expect(within(chipBar()).getByText('Ваш ход')).toBeTruthy()
    // Ход импортёра — первыми; порядок сервера внутри обеих частей сохраняется. Этапы — в кодах: принято, введено в оборот, у клиента.
    expect(bodyRows().map((one) => Number(numberOf(one))).map((id) => [id, badge(id), rowOf(id).querySelector('.mkl-state-col .badge')?.className, stagesOf(id), note(id)])).toEqual([
      [27, 'Передайте клиенту', 'badge warn', ['180 100%', '180 100%', '0 0% — ваш ход'], 'ИП Сёмин'],
      [26, 'Примите коды', 'badge warn', ['0 0% — ваш ход', '0 0%', '0 0%'], ''],
      [25, 'Введите в оборот', 'badge warn', ['180 100%', '0 0% — ваш ход', '0 0%'], ''],
      [24, 'Передайте клиенту', 'badge warn', ['180 100%', '180 100%', '0 0% — ваш ход'], 'Клиент вернул 180 кодов. Причина: «Брак»'],
      [29, 'Отклонено', 'badge error', ['0 0%', '0 0%', '0 0%'], 'Причина: «Брак»'],
      [28, 'У клиента', 'badge ok', ['180 100%', '180 100%', '180 100%'], 'ИП Сёмин'],
      // Ход клиента, а не импортёра — серым.
      [23, 'Ждёт клиента', 'badge ', ['180 100%', '180 100%', '0 0%'], 'ИП Сёмин'],
      [21, 'Принято', 'badge ok', ['180 100%', '0 0%', '0 0%'], ''],
    ])
    expect(rowOf(27).querySelector('td.mkl-stage-mine')?.getAttribute('data-tip')).toBe('У клиента: 0 из 180 кодов · ваш ход')
    expect(within(table()).queryByRole('button')).toBeNull()
  })

  it.each([
    ['sent', 'Примите коды: 1', ['26']], ['circulate', 'Введите в оборот: 1', ['25']], ['handover', 'Передайте клиенту: 2', ['27', '24']], ['done', 'Передано: 2', ['28', '23']], ['rejected', 'Отклонено: 1', ['29']],
  ])('адрес ?status=%s — нажата плашка «%s»; щелчок по ней ведёт туда же', async (status, label, ids) => {
    const actor = await openAt('/marking/importer-shipments')
    await actor.click(chip(label))
    expect(address()).toBe(`/marking/importer-shipments?status=${status}`)
    cleanup()
    await openAt(`/marking/importer-shipments?status=${status}`)
    expect(pressed()).toEqual([label])
    expect(numbers()).toEqual(ids)
  })

  it.each(['accepted', 'abc', ''])('?status=%s (старая или неверная) — «Все»', async (status) => {
    await openAt(`/marking/importer-shipments?status=${status}`)
    expect(pressed()).toEqual(['Все: 8'])
    expect(numbers()).toHaveLength(8)
  })

  it('под статусом переданной — кому коды ушли (recipient), каждое имя один раз; получатель не известен или коды ещё пора передать — клиент заказа', async () => {
    const own = { clientName: 'Тест Клиент', recipient: 'Другой Клиент' }
    importerShipments.mockResolvedValue([
      inWork(28, [part(1, { ...own, handed: 180 })]),
      inWork(27, [part(1, { ...own, clientWaiting: 100 }), part(2, { ...own, clientWaiting: 40 }), part(3, { ...own, handed: 40, recipient: 'Третий Клиент' })]),
      inWork(26, [part(1, { ...own, handed: 180, recipient: '' })]),
      inWork(25, [part(1, { ...own, circulated: 100, handed: 80 })]),
    ])
    await openAt('/marking/importer-shipments')
    expect([28, 27, 26, 25].map((id) => [badge(id), note(id)])).toEqual([
      ['У клиента', 'Другой Клиент'], ['Ждёт клиента', 'Другой Клиент, Третий Клиент'], ['У клиента', 'Тест Клиент'], ['Передайте клиенту', 'Тест Клиент'],
    ])
  })
})

describe('Приёмка импортёра: занятость — общая у всех накладных', () => {
  const taken = () => inWork(25, [part(1, { accepted: 180 })], { undoable: true })
  // Действие начато на странице накладной, импортёр открыл другую и вернулся.
  it.each<[string, ImporterShipment, () => Mock]>([
    ['Принять', toImporter(25, 'sent', '2026-12-05T08:00:00Z'), () => accept],
    ['Отклонить', toImporter(25, 'sent', '2026-12-05T08:00:00Z'), () => reject],
    ['Отменить приёмку', taken(), () => undo],
    ['Ввести в оборот', taken(), () => circulate],
  ])('«%s» идёт — кнопки другой накладной недоступны, у нажатой индикатор цел и после возвращения; кончилось — доступны, запрос один', async (label, bill, api) => {
    importerShipments.mockResolvedValue([bill, inWork(27, [part(1, { circulated: 180 })])])
    billRows.mockResolvedValue(RULED)
    let fail = (_: Error) => {}
    api().mockReturnValue(new Promise((_, rejectWith) => { fail = rejectWith }))
    const actor = await openAt('/marking/importer-shipments?id=25')
    await actor.click(pageButton(label))
    const dialog = within(screen.getByRole('dialog'))
    if (label === 'Отклонить') await actor.type(dialog.getByRole('textbox', { name: 'Причина' }), 'Брак')
    if (label === 'Ввести в оборот') await circulateOpen(actor, '180 кодов')
    else await actor.click(dialog.getByRole('button', { name: label }))
    const state = (name: string) => [pageButton(name).disabled, pageButton(name).getAttribute('aria-busy')]

    act(() => navigate('/marking/importer-shipments?id=27', { search: true }))
    expect(state('Передать клиенту')).toEqual([true, null])
    act(() => navigate('/marking/importer-shipments?id=25', { search: true }))
    expect(state(label)).toEqual([true, 'true'])

    await act(async () => fail(new Error('Нет связи')))
    await waitFor(() => expect(state(label)).toEqual([false, null]))
    expect(api()).toHaveBeenCalledTimes(1)
  })
})

describe('Приёмка импортёра: итог действия — в списке, если из накладной ушли', () => {
  beforeEach(() => { importerShipments.mockResolvedValue(steps()) })
  const status = () => screen.getByRole('status').textContent

  it('передача начата в накладной, ушли в список — итог диктору, строка уже «Ждёт клиента»; открыли накладную и вернулись — старого итога нет', async () => {
    let finish = () => {}
    handOver.mockReturnValue(new Promise((resolve) => { finish = () => resolve(operation) }))
    const actor = await openAt('/marking/importer-shipments?id=27')
    await actor.click(pageButton('Передать клиенту'))
    await handOverOpen(actor, '180 кодов')
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect([status(), badge(27)]).toEqual(['', 'Передайте клиенту'])

    importerShipments.mockResolvedValue(steps().map((one) => one.id === 27 ? inWork(27, [part(1, { clientWaiting: 180 })]) : one))
    await act(async () => finish())
    await waitFor(() => expect([status(), badge(27)]).toEqual(['Коды переданы клиенту', 'Ждёт клиента']))
    await actor.click(within(rowOf(27)).getByRole('link'))
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect(status()).toBe('')
  })
})

describe('Приёмка импортёра: оборот и передача на странице накладной', () => {
  beforeEach(() => { billRows.mockResolvedValue(RULED) })
  const headBadge = () => details().querySelector('.mk-head-actions .badge')?.textContent
  const notes = () => [...details().querySelectorAll('.mk-bill-note')].map((one) => one.textContent)
  const at = (one: ImporterShipment) => { importerShipments.mockResolvedValue([one]); return openAt(`/marking/importer-shipments?id=${one.id}`) }
  const DONE = '180 100%', NONE = '0 0%', MINE = '0 0% — ваш ход'

  // Жёлтый этап — тот, для которого в шапке есть кнопка; шага нет — вместо кнопок итог плашкой.
  it.each<[string, ImporterShipment, string[], string[], string | undefined]>([
    ['ждёт приёмки', toImporter(26, 'sent', '2026-12-06T08:00:00Z'), [MINE, NONE, NONE], ['Приехало не всё', 'Отклонить', 'Принять · 180 кодов'], undefined],
    ['принята', inWork(25, [part(1, { accepted: 180 })]), [DONE, MINE, NONE], ['Ввести в оборот · 180 кодов'], undefined],
    ['принята, приёмку можно отменить', inWork(25, [part(1, { accepted: 180 })], { undoable: true }), [DONE, MINE, NONE], ['Отменить приёмку', 'Ввести в оборот · 180 кодов'], undefined],
    ['введена в оборот', inWork(25, [part(1, { circulated: 180 })]), [DONE, DONE, MINE], ['Передать клиенту · 180 кодов'], undefined],
    ['ждёт клиента', inWork(25, [part(1, { clientWaiting: 180 })]), [DONE, DONE, NONE], [], 'Ждёт клиента'],
    ['у клиента', inWork(25, [part(1, { handed: 180 })]), [DONE, DONE, DONE], [], 'У клиента'],
    ['вернул клиент', inWork(25, [part(1, { circulated: 180, returned: RETURNED })]), [DONE, DONE, MINE], ['Передать клиенту · 180 кодов'], undefined],
    ['старый сервер, progress нет', inWork(25, null), [DONE, NONE, NONE], [], 'Принято'],
    ['отклонена', toImporter(29, 'rejected', '2026-12-09T08:00:00Z'), [NONE, NONE, NONE], [], 'Отклонено'],
  ])('%s: ход, кнопки и статус в шапке; строка одна — галочек нет', async (_, one, stages, names, label) => {
    await at(one)
    expect(strip()).toEqual(stages)
    expectButtons(names)
    expect(headBadge()).toBe(label)
    expect(within(lines()).queryByRole('checkbox')).toBeNull()
  })

  it('статус строки — её шаг жёлтой плашкой или где её коды; под ним — чей клиент, что вернул клиент — красным; галочки — у строк с шагом', async () => {
    const none = { note: 'Не приехала' }
    await at(inWork(25, [part(1, { accepted: 10 }), part(2, { circulated: 10 }), part(3, { clientWaiting: 10 }), part(4, { handed: 10 }), part(5, { circulated: 10, returned: { ...RETURNED, count: 10 } }), part(6, { accepted: 60 })],
      { items: [...[1, 2, 3, 4, 5].map((n) => item(5, n, 10)), item(5, 6, 100, { status: 'accepted', missing: 40, ...none }), item(5, 7, 5, { status: 'rejected', ...none })], codeCount: 155 }))
    expect([1, 2, 3, 4, 5, 6, 7].map(stage)).toEqual([
      ['Введите в оборот', 'warn', null], ['Передайте клиенту', 'warn', null], ['Ждёт клиента', '', null], ['У клиента', 'ok', null], ['Передайте клиенту', 'warn', null],
      // Подсказка о недостаче остаётся и у строки с шагом.
      ['Введите в оборот', 'warn', 'Приехало не всё: нет 40 кодов. Причина: «Не приехала»'], ['Не приехало', 'error', 'Причина: «Не приехала»'],
    ])
    expect([1, 2, 3, 4, 5, 6, 7].map(rowNote)).toEqual([
      ['', false], ['ИП Сёмин', false], ['ИП Сёмин', false], ['ИП Сёмин', false], ['Клиент вернул 10 кодов. Причина: «Брак»', true], ['', false], ['', false],
    ])
    expect(within(lines()).getAllByRole('checkbox').map((one) => one.getAttribute('aria-label'))).toEqual(['Выбрать все строки с шагом', 'Выбрать строку 1', 'Выбрать строку 2', 'Выбрать строку 5', 'Выбрать строку 6'])
    expect(lines().className).toBe('sheet mk-table mk-has-marks mk-pick')
    // Шаги — оба: кнопка на каждый, зелёная — самый ранний; жёлтые — оба этапа.
    expect(strip()).toEqual(['110 71%', '40 26% — ваш ход', '10 6% — ваш ход'])
    expectButtons(['Передать клиенту · 20 кодов', 'Ввести в оборот · 70 кодов'])
    expect(['Передать клиенту', 'Ввести в оборот'].map((name) => pageButton(name).classList.contains('secondary'))).toEqual([true, false])
    expect(headBadge()).toBeUndefined()
    // Что вернул клиент — у строки, сверху не повторяется.
    expect(notes()).toEqual(['Непринятые коды вернулись логистике.Не приехало: строка 6: 40 кодов; строка 7 целиком. Причина: «Не приехала».'])
  })

  it('под статусом переданной строки — кому коды ушли (recipient); часть ещё пора передать или получатель не известен — клиент заказа', async () => {
    const own = { clientName: 'Тест Клиент', recipient: 'Другой Клиент' }
    await at(inWork(25, [part(1, { ...own, clientWaiting: 10 }), part(2, { ...own, handed: 10 }), part(3, { ...own, circulated: 4, handed: 6 }), part(4, { ...own, handed: 10, recipient: '' }), part(5, { ...own, circulated: 10, recipient: '' })],
      { items: [1, 2, 3, 4, 5].map((n) => item(5, n, 10)), codeCount: 50 }))
    expect([1, 2, 3, 4, 5].map((n) => [stage(n)[0], ...rowNote(n)])).toEqual([
      ['Ждёт клиента', 'Другой Клиент', false], ['У клиента', 'Другой Клиент', false], ['Передайте клиенту', 'Тест Клиент', false], ['У клиента', 'Тест Клиент', false], ['Передайте клиенту', 'Тест Клиент', false],
    ])
  })

  describe('шаг с отмеченными строками', () => {
    // Три строки: две не введены в оборот, третья уже введена.
    const three = (progress: BillProgress[]) => inWork(30, progress, { codeCount: 200, items: [item(5, 1, 120), item(5, 2, 60), item(5, 3, 20)] })
    const start = () => three([part(1, { accepted: 120 }), part(2, { accepted: 60 }), part(3, { circulated: 20 })])
    const box = (name: string) => within(lines()).getByRole('checkbox', { name }) as HTMLInputElement
    const chip = () => details().querySelector('.mk-head-actions .chip')?.textContent ?? null
    const picked = () => within(lines()).getAllByRole('row').slice(1).map((row) => row.classList.contains('mk-picked'))

    it('ничего не отмечено — кнопки на все строки шага; отмечена строка — кнопка, окно и запрос только про неё; после шага отметки сняты, итог — диктору', async () => {
      circulate.mockResolvedValue(operation)
      const actor = await at(start())
      expect(strip()).toEqual(['200 100%', '20 10% — ваш ход', '0 0% — ваш ход'])
      expectButtons(['Передать клиенту · 20 кодов', 'Ввести в оборот · 180 кодов'])
      expect(chip()).toBeNull()

      await actor.click(box('Выбрать строку 1'))
      expect(chip()).toBe('Выбрано: 1 строка')
      expect(picked()).toEqual([true, false, false])
      expectButtons(['Снять выбор', 'Ввести в оборот · 120 кодов'])

      await actor.click(pageButton('Ввести в оборот'))
      expect(circulation().getByText('Накладная № 30 · 1 строка · 120 кодов')).toBeTruthy()
      importerShipments.mockResolvedValue([three([part(1, { circulated: 120 }), part(2, { accepted: 60 }), part(3, { circulated: 20 })])])
      await circulateOpen(actor, '120 кодов')

      // Накладная на том же шаге (вторая строка не введена) — итог всё равно объявлен.
      await waitFor(() => expect(within(details()).getByRole('status').textContent).toBe('Коды введены в оборот'))
      expect(circulate.mock.calls).toEqual([[30, [{ fileId: 5, sourceRow: 1, count: 120 }], expect.stringMatching(/./), circulated([1])]])
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(handOver).not.toHaveBeenCalled()
      expect([chip(), picked()]).toEqual([null, [false, false, false]])
      expectButtons(['Передать клиенту · 140 кодов', 'Ввести в оборот · 60 кодов'])
      expect([1, 2, 3].map((n) => stage(n)[0])).toEqual(['Передайте клиенту', 'Введите в оборот', 'Передайте клиенту'])
    })

    it('отмечены строки на разных шагах — кнопка на каждый шаг, каждая — про свои строки; передача отмеченной — handOver с её кодами, накладная остаётся на шаге «Ввести в оборот»', async () => {
      handOver.mockResolvedValue(operation)
      const actor = await at(start())
      await actor.click(box('Выбрать строку 2'))
      await actor.click(box('Выбрать строку 3'))
      expect(chip()).toBe('Выбрано: 2 строки')
      expectButtons(['Снять выбор', 'Передать клиенту · 20 кодов', 'Ввести в оборот · 60 кодов'])

      await actor.click(pageButton('Передать клиенту'))
      expect(handover().getByText('Накладная № 30 · 1 строка · 20 кодов')).toBeTruthy()
      importerShipments.mockResolvedValue([three([part(1, { accepted: 120 }), part(2, { accepted: 60 }), part(3, { clientWaiting: 20 })])])
      await handOverOpen(actor, '20 кодов')

      await waitFor(() => expect(within(details()).getByRole('status').textContent).toBe('Коды переданы клиенту'))
      expect(handOver.mock.calls).toEqual([[30, [{ fileId: 5, sourceRow: 3, count: 20 }], expect.stringMatching(/./), ACT]])
      expect(circulate).not.toHaveBeenCalled()
      // Нажатой кнопки больше нет — фокус на странице накладной.
      await waitFor(() => expect(document.activeElement).toBe(details()))
      expectButtons(['Ввести в оборот · 180 кодов'])
      expect([stage(3)[0], rowNote(3)[0], chip()]).toEqual(['Ждёт клиента', 'ИП Сёмин', null])
    })

    it('галочка шапки отмечает все строки с шагом и снимает их, крестик плашки — тоже; «Отмена» в окне отметок не снимает', async () => {
      const actor = await at(start())
      const all = () => box('Выбрать все строки с шагом')
      await actor.click(box('Выбрать строку 2'))
      expect([all().checked, all().indeterminate]).toEqual([false, true])
      await actor.click(all())
      expect([all().checked, all().indeterminate, chip(), picked()]).toEqual([true, false, 'Выбрано: 3 строки', [true, true, true]])
      await actor.click(all())
      expect([chip(), picked()]).toEqual([null, [false, false, false]])

      await actor.click(box('Выбрать строку 1'))
      await actor.click(pageButton('Ввести в оборот'))
      await actor.click(circulation().getByRole('button', { name: 'Отмена' }))
      expect([chip(), circulate.mock.calls]).toEqual(['Выбрано: 1 строка', []])
      await actor.click(within(details()).getByRole('button', { name: 'Снять выбор' }))
      expect(chip()).toBeNull()
      expectButtons(['Передать клиенту · 20 кодов', 'Ввести в оборот · 180 кодов'])
      // Плашки с крестиком больше нет — фокус не потерян: на галочке шапки таблицы.
      expect(document.activeElement).toBe(all())
    })

    it('пока идёт шаг — галочки недоступны; шаг не прошёл (409: строку уже ввели в оборот в другой вкладке) — окна нет, ошибка — тостом, отметка на месте, кнопка — про неё же, итога нет', async () => {
      let fail = (_: Error) => {}
      circulate.mockReturnValue(new Promise((_, rejectWith) => { fail = rejectWith }))
      const actor = await at(start())
      await actor.click(box('Выбрать строку 1'))
      await actor.click(pageButton('Ввести в оборот'))
      await circulateOpen(actor, '120 кодов')
      expect((within(lines()).getAllByRole('checkbox') as HTMLInputElement[]).map((one) => one.disabled)).toEqual([true, true, true, true])

      // Кодов «не в обороте» в перечитанном списке стало меньше, но шаг не прошёл — «Коды введены в оборот» не объявляется.
      importerShipments.mockResolvedValue([three([part(1, { circulated: 120 }), part(2, { accepted: 60 }), part(3, { circulated: 20 })])])
      await act(async () => fail(Object.assign(new Error('Кодов, не введённых в оборот, меньше, чем вы выбрали'), { status: 409 })))
      expect(await screen.findByText('Кодов, не введённых в оборот, меньше, чем вы выбрали')).toBeTruthy()
      await waitFor(() => expect(box('Выбрать строку 1').disabled).toBe(false))
      // Вводить отмеченной строке больше нечего: окно закрылось само.
      expect(screen.queryByRole('dialog')).toBeNull()
      expect([chip(), picked(), within(details()).getByRole('status').textContent]).toEqual(['Выбрано: 1 строка', [true, false, false], ''])
      // Отмеченная строка теперь на следующем шаге: кнопка — про неё, а не про все строки накладной.
      expectButtons(['Снять выбор', 'Передать клиенту · 120 кодов'])
    })

    it('отмечена одна строка — в окне только она, под своим номером; отказ сервера (400) остаётся в окне, данные на месте; повтор прошёл — окно закрыто, в запросе только эта строка', async () => {
      circulate.mockRejectedValueOnce(Object.assign(new Error('Укажите дату регистрации ДТ'), { status: 400 })).mockResolvedValue(operation)
      const actor = await at(start())
      await actor.click(box('Выбрать строку 2'))
      await actor.click(pageButton('Ввести в оборот'))
      expect(circulation().getAllByLabelText(/^ТН ВЭД/).map((one) => one.getAttribute('aria-label'))).toEqual(['ТН ВЭД, строка 2'])
      await circulateOpen(actor, '60 кодов')

      await waitFor(() => expect(circulation().getByRole('alert').textContent).toBe('Укажите дату регистрации ДТ'))
      // Тоста нет: сообщение одно — в окне.
      expect(screen.getAllByRole('alert')).toHaveLength(1)
      const again = () => circulation().getByRole('button', { name: 'Ввести в оборот · 60 кодов' }) as HTMLButtonElement
      await waitFor(() => expect(again().disabled).toBe(false))
      expect(['Регистрационный номер ДТ', /^Дата и время решения/, '№ товара в ДТ, строка 2'].map((label) => (circulation().getByLabelText(label) as HTMLInputElement).value))
        .toEqual(['55403/241226/0012345', '2026-12-24T16:20', '1'])

      await actor.click(again())
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      const request = [30, [{ fileId: 5, sourceRow: 2, count: 60 }], expect.stringMatching(/./), circulated([2])]
      expect(circulate.mock.calls).toEqual([request, request])
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('ответ потерян, а шаг прошёл: отмеченная строка ушла дальше — отметка остаётся, кнопки шага нет (а не «все строки»); сняли выбор — кнопки на все строки', async () => {
      handOver.mockRejectedValue(Object.assign(new Error('Сбой'), { status: 502 }))
      vi.mocked(importerStockApi.handOverByKey).mockRejectedValue(new Error('Нет связи'))
      const actor = await at(start())
      await actor.click(box('Выбрать строку 3'))
      await actor.click(pageButton('Передать клиенту'))
      importerShipments.mockResolvedValue([three([part(1, { accepted: 120 }), part(2, { clientWaiting: 60 }), part(3, { clientWaiting: 20 })])])
      await handOverOpen(actor, '20 кодов')

      expect(await screen.findByText('Сбой')).toBeTruthy()
      await waitFor(() => expect(stage(3)[0]).toBe('Ждёт клиента'))
      // Передавать отмеченной строке больше нечего: окно закрылось само, ошибка — тостом.
      expect(screen.queryByRole('dialog')).toBeNull()
      expect([chip(), picked(), box('Выбрать строку 3').checked]).toEqual(['Выбрано: 1 строка', [false, false, true], true])
      expectButtons(['Снять выбор'])
      expect(within(details()).getByRole('status').textContent).toBe('')

      // Шаг остался у одной строки: галочек больше нет — фокус на странице накладной, а не потерян.
      await actor.click(within(details()).getByRole('button', { name: 'Снять выбор' }))
      expectButtons(['Ввести в оборот · 120 кодов'])
      expect([within(lines()).queryByRole('checkbox'), document.activeElement]).toEqual([null, details()])
    })

    it('строка с кодами сразу на двух шагах — кнопка на каждый шаг со своими кодами, статус строки — ранний шаг; строка одна — галочек нет', async () => {
      handOver.mockResolvedValue(operation)
      const actor = await at(inWork(25, [part(1, { accepted: 20, circulated: 40, clientWaiting: 120 })]))
      expectButtons(['Передать клиенту · 40 кодов', 'Ввести в оборот · 20 кодов'])
      expect([stage(1)[0], rowNote(1)[0], within(lines()).queryByRole('checkbox')]).toEqual(['Введите в оборот', 'ИП Сёмин', null])
      await actor.click(pageButton('Передать клиенту'))
      await handOverOpen(actor, '40 кодов')
      expect(handOver.mock.calls).toEqual([[25, [{ fileId: 5, sourceRow: 1, count: 40 }], expect.stringMatching(/./), ACT]])
    })
  })

  // Есть шаг — в шапке его кнопка (плашки нет), этап «Принято» — по приехавшим кодам.
  it.each<[string, Partial<BillProgress>, string | undefined, string[], string]>([
    ['принята', { accepted: 60 }, undefined, ['Ввести в оборот · 60 кодов'], 'Принятые коды у вас, остальные'],
    ['введена в оборот', { circulated: 60 }, undefined, ['Передать клиенту · 60 кодов'], 'Принятые коды у вас, остальные'],
    ['ждёт клиента', { clientWaiting: 60 }, 'Ждёт клиента', [], 'Непринятые коды'],
    ['у клиента', { handed: 60 }, 'У клиента', [], 'Непринятые коды'],
  ])('недостача видна на каждом шаге: %s', async (_, extra, label, names, who) => {
    await at(inWork(25, [part(1, extra)], { items: [item(5, 1, 100, { status: 'accepted', missing: 40, missingBoxes: ['15271-002'], note: 'Не приехала' })], codeCount: 100 }))
    expect(headBadge()).toBe(label)
    expectButtons(names)
    expect(strip()[0]).toBe('60 60%')
    expect(notes()).toEqual([`${who} вернулись логистике.Не приехало: 15271-002. Причина: «Не приехала».`])
    expect(cells()[0][2]).toBe('60 из 100')
  })

  // answer — как ответить на вопрос или заполнить окно шага.
  it.each<[string, ImporterShipment, string, (actor: ReturnType<typeof userEvent.setup>) => Promise<void>, ImporterShipment, string]>([
    ['принять', toImporter(25, 'sent', '2026-12-05T08:00:00Z'), 'Принять', (actor) => actor.click(confirm('Принять накладную № 25?').getByRole('button', { name: 'Принять' })), inWork(25, [part(1, { accepted: 180 })]), 'Передача принята'],
    ['ввести в оборот', inWork(25, [part(1, { accepted: 180 })], { undoable: true }), 'Ввести в оборот', (actor) => circulateOpen(actor, '180 кодов'), inWork(25, [part(1, { circulated: 180 })]), 'Коды введены в оборот'],
    ['передать', inWork(25, [part(1, { circulated: 180 })]), 'Передать клиенту', (actor) => handOverOpen(actor, '180 кодов'), inWork(25, [part(1, { handed: 180 })]), 'Коды переданы клиенту'],
  ])('%s: накладная остаётся открытой, фокус — на ней (не на следующей кнопке), итог — диктору', async (_, before, label, answer, after, done) => {
    const actor = await at(before)
    expect(within(details()).getByRole('status').textContent).toBe('')
    await actor.click(pageButton(label))
    importerShipments.mockResolvedValue([after])
    await answer(actor)
    await waitFor(() => expect(within(details()).getByRole('status').textContent).toBe(done))
    await waitFor(() => expect(document.activeElement).toBe(details()))
    expect(within(details()).queryByRole('button', { name: stepName(label) })).toBeNull()
    expect([accept, circulate, handOver].flatMap((one) => one.mock.calls.map(([id]) => id))).toEqual([25])
    expect(address()).toBe('/marking/importer-shipments?id=25')
  })

  it('весь путь накладной — на её странице: принять, ввести в оборот, передать — каждый раз вопрос или окно, запрос по этой накладной и перечитанный список; в таблице она уже «Ждёт клиента»', async () => {
    let own = toImporter(30, 'sent', '2026-12-10T08:00:00Z', { codeCount: 180, items: [item(5, 1, 120), item(5, 2, 60)] })
    const other = inWork(25, [part(7, { accepted: 9, circulated: 9 })])
    importerShipments.mockImplementation(async () => [other, own])
    const move = (one: number, two: number, key: 'accepted' | 'circulated' | 'clientWaiting') => { own = { ...own, status: 'accepted', progress: [part(1, { [key]: one }), part(2, { [key]: two })] } }
    accept.mockImplementation(async () => { move(120, 60, 'accepted'); return own })
    circulate.mockImplementation(async () => { move(120, 60, 'circulated'); return operation })
    handOver.mockImplementation(async () => { move(120, 60, 'clientWaiting'); return operation })
    const actor = await openAt('/marking/importer-shipments?id=30')
    // Кнопка следующего шага — когда прошлый закончился и список перечитан.
    const next = async (name: string) => { await waitFor(() => expect(pageButton(name).disabled).toBe(false)); await actor.click(pageButton(name)) }

    await acceptOpen(actor)
    await next('Ввести в оборот')
    expect(circulation().getByText('Накладная № 30 · 2 строки · 180 кодов')).toBeTruthy()
    await circulateOpen(actor, '180 кодов')
    await next('Передать клиенту')
    expect(handover().getByText('Накладная № 30 · 2 строки · 180 кодов')).toBeTruthy()
    expect([handover().getByText('ТОО Импорт'), handover().getByText('ИП Сёмин')]).toHaveLength(2)
    // Не заполнено — что осталось; заполнено — кому уйдут коды и что будет дальше.
    expect(handover().getByRole('status').textContent).toBe('Осталось заполнить: ИИН/БИН покупателя')
    fireEvent.change(buyerBin(), { target: { value: '987654321098' } })
    expect(handover().getByRole('status').textContent).toBe('Клиент — «ИП Сёмин». Если ошиблись, клиент может отклонить накладную — коды вернутся к вам. Если вход клиента отключён, коды сразу перейдут в «У клиента», отменить это нельзя.')
    await handOverOpen(actor, '180 кодов')
    await waitFor(() => expect(headBadge()).toBe('Ждёт клиента'))

    const all = [{ fileId: 5, sourceRow: 1, count: 120 }, { fileId: 5, sourceRow: 2, count: 60 }]
    expect(accept.mock.calls).toEqual([[30, 180]])
    expect(circulate.mock.calls).toEqual([[30, all, expect.stringMatching(/./), circulated([1, 2])]])
    expect(handOver.mock.calls).toEqual([[30, all, expect.stringMatching(/./), ACT]])
    expect(importerShipments).toHaveBeenCalledTimes(4)
    expectButtons([])

    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect(chips()).toEqual(['Все: 2', 'Введите в оборот: 1', 'Передано: 1', 'Отклонено'])
    expect([badge(30), note(30), stagesOf(30)]).toEqual(['Ждёт клиента', 'ИП Сёмин', ['180 100%', '180 100%', '0 0%']])
  })

  it.each<[string, Partial<BillProgress>]>([['Ввести в оборот', { accepted: 180 }], ['Передать клиенту', { circulated: 180 }]])('«%s»: «Отмена» — ни запроса, ни перечитывания', async (label, where) => {
    const actor = await at(inWork(25, [part(1, where)]))
    await actor.click(pageButton(label))
    await actor.click(confirm(label).getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect([circulate, handOver].map((one) => one.mock.calls)).toEqual([[], []])
    expect(importerShipments).toHaveBeenCalledTimes(1)
    expect(pageButton(label).disabled).toBe(false)
  })

  it('окно «Ввести в оборот» закрыли (Esc) и открыли снова — введённое на месте', async () => {
    const actor = await at(inWork(25, [part(1, { accepted: 180 })]))
    await actor.click(pageButton('Ввести в оборот'))
    fireEvent.change(circulation().getByLabelText('Регистрационный номер ДТ'), { target: { value: '55403/241226/0012345' } })
    await actor.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    await actor.click(pageButton('Ввести в оборот'))
    expect(['Регистрационный номер ДТ', 'Код таможенного органа'].map((label) => (circulation().getByLabelText(label) as HTMLInputElement).value)).toEqual(['55403/241226/0012345', '55403'])
  })

  it('пока идёт ввод в оборот — недоступна и «Отменить приёмку»; ошибка (409) — в окне, а не тостом, итога нет, кнопки снова доступны', async () => {
    let fail = (_: Error) => {}
    circulate.mockReturnValue(new Promise((_, rejectWith) => { fail = rejectWith }))
    const actor = await at(inWork(25, [part(1, { accepted: 180 })], { undoable: true }))
    await actor.click(pageButton('Ввести в оборот'))
    await circulateOpen(actor, '180 кодов')
    const state = () => ['Отменить приёмку', 'Ввести в оборот'].map(headButton).map((one) => [one.disabled, one.getAttribute('aria-busy')])
    expect(state()).toEqual([[true, null], [true, 'true']])

    await act(async () => fail(Object.assign(new Error('Коды уже введены'), { status: 409 })))
    await waitFor(() => expect(state()).toEqual([[false, null], [false, null]]))
    expect(screen.getAllByRole('alert').map((one) => [one.textContent, one.closest('[role="dialog"]') !== null])).toEqual([['Коды уже введены', true]])
    expect(importerShipments).toHaveBeenCalledTimes(2)
    expect(pageStatus()).toBe('')
  })
})

describe('Приёмка клиента', () => {
  const client: User = { id: 5, name: 'ИП Сёмин', email: 'client@example.com', role: 'client' }
  const api = vi.mocked(clientShipmentsApi)
  const bill = (id: number, status: ClientShipment['status'], items: ShipmentItem[], extra: Partial<ClientShipment> = {}): ClientShipment => ({
    id, status, note: '', rejectedBySystem: false, importerId: 9, importerName: 'ТОО Импорт', importerDeleted: false, clientId: 5, clientName: 'ИП Сёмин', clientDeleted: false,
    codeCount: items.reduce((sum, one) => sum + one.count, 0), createdAt: `2026-12-${id}T08:05:00`, decidedAt: status === 'sent' ? null : `2026-12-${id}T20:00:00`, items, ...extra,
  })
  const billList = () => [
    bill(14, 'accepted', [item(3, 1, 60)]), bill(13, 'rejected', [item(4, 1, 64)], { note: REASON, importerName: 'Ли Импорт', importerDeleted: true }), bill(12, 'sent', [item(5, 1, 120), item(5, 2, 60)]),
  ]
  const decided = (extra: Partial<ClientShipment>) => billList().map((one) => one.id === 12 ? { ...one, decidedAt: '2026-12-15T10:00:00', ...extra } : one)
  const openClient = (path = '/marking/acceptance') => openAt(path, client)
  beforeEach(() => { api.shipments.mockResolvedValue(billList()) })

  it('столбец «Импортёр» (удалённый — «(удалён)»), ждущие первыми, поиск по импортёру; чужие накладные не запрашиваются; строка открывает подробности здесь же', async () => {
    const actor = await openClient()
    expect(within(table()).getByRole('columnheader', { name: 'Импортёр' })).toBeTruthy()
    expect(numbers()).toEqual(['12', '14', '13'])
    expect(within(rowOf(13)).getByText('Ли Импорт (удалён)')).toBeTruthy()
    expect(importerShipments).not.toHaveBeenCalled()
    expect(shipmentsApi.shipments).not.toHaveBeenCalled()

    const search = screen.getByRole('searchbox', { name: 'Поиск накладных' }) as HTMLInputElement
    expect(search.placeholder).toBe('Импортёр или номер накладной')
    await actor.type(search, 'ли импорт')
    expect(numbers()).toEqual(['13'])

    // Поиск — в адресе: накладная открывается вместе с ним, «Приёмка» вернёт к найденному.
    const found = new URLSearchParams({ q: 'ли импорт' })
    expect(address()).toBe(`/marking/acceptance?${found}`)
    await actor.click(within(rowOf(13)).getByRole('link'))
    expect(address()).toBe(`/marking/acceptance?id=13&${found}`)
    expect(kind()).toBe('Импортёр · Ли Импорт (удалён)')
    expect(within(details()).getByText(`Причина: «${REASON}». Коды вернулись импортёру.`)).toBeTruthy()
    expect(within(details()).queryByRole('button')).toBeNull()
    expect(screen.getByRole('link', { name: 'Приёмка' }).getAttribute('href')).toBe(`/marking/acceptance?${found}`)
  })

  it('поиск и плашка — в адресе: после обновления страницы те же', async () => {
    const actor = await openClient()
    await actor.click(within(table().closest('section') as HTMLElement).getByRole('button', { name: /^Отклонено/ }))
    await actor.type(screen.getByRole('searchbox', { name: 'Поиск накладных' }), 'ли')
    expect(address()).toBe('/marking/acceptance?status=rejected&q=%D0%BB%D0%B8')
    cleanup()

    await openClient(address())
    expect((screen.getByRole('searchbox', { name: 'Поиск накладных' }) as HTMLInputElement).value).toBe('ли')
    expect(screen.getByRole('button', { name: /^Отклонено/ }).getAttribute('aria-pressed')).toBe('true')
    expect(numbers()).toEqual(['13'])
  })

  it('плашки: «Ваш ход» — принять, итоги — по статусу накладной; ?status=accepted — «Принято»; шагов импортёра (?status=circulate) нет — «Все»; этап один — «Принято», кнопок в строках нет', async () => {
    await openClient('/marking/acceptance?status=accepted')
    expect(chips()).toEqual(['Все: 3', 'Примите коды: 1', 'Принято: 1', 'Отклонено: 1'])
    expect(pressed()).toEqual(['Принято: 1'])
    expect(numbers()).toEqual(['14'])
    cleanup()
    await openClient('/marking/acceptance?status=circulate')
    expect(pressed()).toEqual(['Все: 3'])
    expect(within(table()).getAllByRole('columnheader').map((one) => one.textContent)).toEqual(['№', 'Импортёр', 'Накладная', 'Кодов', 'Принято', 'Статус', ''])
    expect([12, 14, 13].map((id) => [badge(id), stagesOf(id), note(id)])).toEqual([
      ['Примите коды', ['0 0% — ваш ход'], ''], ['Принято', ['60 100%'], ''], ['Отклонено', ['0 0%'], `Причина: «${REASON}»`],
    ])
    expect(within(table()).queryByRole('button')).toBeNull()
  })

  it('ход накладной клиента — один этап «Принято»: оборот и передача его не касаются; принята — итог плашкой', async () => {
    await openClient('/marking/acceptance?id=12')
    expect([summary(), dates(), strip()]).toEqual(['2 строки · 180 кодов', 'отправлена 12.12, 08:05', ['0 0% — ваш ход']])
    expectButtons(['Приехало не всё', 'Отклонить', 'Принять · 180 кодов'])
    expect(within(lines()).queryByRole('checkbox')).toBeNull()
    act(() => navigate('/marking/acceptance?id=14', { search: true }))
    expect([dates(), strip()]).toEqual(['отправлена 14.12, 08:05 · принята 14.12, 20:00', ['60 100%']])
    expect(details().querySelector('.mk-head-actions .badge')?.textContent).toBe('Принято')
  })

  it('накладных нет — «Передач от импортёра пока нет»', async () => {
    api.shipments.mockResolvedValue([])
    await openClient()
    expect(screen.getByText('Передач от импортёра пока нет')).toBeTruthy()
  })

  it('«Принять» идёт на странице накладной, ушли в список — принято: итог диктору, строка уже «Принято», шагов клиента не осталось', async () => {
    let finish = () => {}
    api.accept.mockReturnValue(new Promise((resolve) => { finish = () => resolve(bill(12, 'accepted', [])) }))
    const actor = await openClient('/marking/acceptance?id=12')
    await acceptOpen(actor)
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect(badge(12)).toBe('Примите коды')
    api.shipments.mockResolvedValue(decided({ status: 'accepted' }))
    await act(async () => finish())
    await waitFor(() => expect(badge(12)).toBe('Принято'))
    expect(api.accept.mock.calls).toEqual([[12, 180]])
    expect(accept).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe('Передача принята')
    expect(within(chipBar()).getByText('Здесь от вас ничего не нужно')).toBeTruthy()
  })

  it('подробности: строки заказа — из накладных клиента; «Принять» — accept с codeCount', async () => {
    api.rows.mockResolvedValue({ fields: [{ key: 'brand', title: 'Торговая марка' }], rows: [{ fileId: 5, sourceRow: 1, cells: { brand: 'BONAVI' }, boxCode: '15271-002', photo: '' }] })
    const actor = await openClient('/marking/acceptance?id=12')
    await screen.findByText('BONAVI')
    expect(cells()).toEqual([['1', 'BONAVI', '15271-002', '120 кодов', 'Примите коды'], ['2', '—', '—', '60 кодов', 'Примите коды']])
    expect(api.rows.mock.calls).toEqual([[12]])
    expect(billRows).not.toHaveBeenCalled()
    api.shipments.mockResolvedValue(decided({ status: 'accepted' }))
    await acceptOpen(actor)
    expect(api.accept.mock.calls).toEqual([[12, 180]])
    expect(await accepted()).toBeTruthy()
  })

  it('у принятой кнопок нет: приёмку отменяет только импортёр', async () => {
    api.shipments.mockResolvedValue(billList().map((one) => ({ ...one, undoable: true })))
    await openClient('/marking/acceptance?id=14')
    expect(within(details()).queryByRole('button')).toBeNull()
  })

  it('«Отклонить» с причиной — reject, коды вернулись импортёру', async () => {
    const actor = await openClient('/marking/acceptance?id=12')
    api.shipments.mockResolvedValue(decided({ status: 'rejected', note: 'Брак' }))
    await actor.click(within(details()).getByRole('button', { name: 'Отклонить' }))
    const box = within(screen.getByRole('dialog', { name: 'Отклонить передачу' }))
    await actor.type(box.getByRole('textbox', { name: 'Причина' }), 'Брак')
    await actor.click(box.getByRole('button', { name: 'Отклонить' }))
    expect(api.reject.mock.calls).toEqual([[12, 'Брак', 180]])
    expect(await within(details()).findByText('Причина: «Брак». Коды вернулись импортёру.')).toBeTruthy()
    expect(reject).not.toHaveBeenCalled()
  })

  it('«Приехало не всё» — коробки этой накладной, accept с недостачей и причиной; остальное вернулось импортёру', async () => {
    api.boxes.mockResolvedValue([{ fileId: 5, sourceRow: 1, boxes: [{ code: '15271-001', count: 60 }, { code: '15271-002', count: 60 }] }, { fileId: 5, sourceRow: 2, boxes: [] }])
    const actor = await openClient('/marking/acceptance?id=12')
    await actor.click(within(details()).getByRole('button', { name: 'Приехало не всё' }))
    const box = within(screen.getByRole('dialog', { name: 'Приехало не всё' }))
    await actor.click(await box.findByRole('checkbox', { name: '15271-002' }))
    api.shipments.mockResolvedValue(decided({ status: 'accepted', items: [item(5, 1, 120, { status: 'accepted', missing: 60, missingBoxes: ['15271-002'], note: 'Не приехала' }), item(5, 2, 60, { status: 'accepted' })] }))
    await actor.click(box.getByRole('button', { name: /^Принять/ }))
    expect(api.boxes).toHaveBeenCalledWith(12)
    expect(boxes).not.toHaveBeenCalled()
    expect(api.accept.mock.calls).toEqual([[12, 180, [{ fileId: 5, sourceRow: 1, boxes: ['15271-002'] }], 'Не приехала']])
    expect(await within(details()).findByText('Принятые коды у вас, остальные вернулись импортёру.')).toBeTruthy()
  })

  it('импортёр отозвал накладную (409) — сообщение сервера и «Накладная не найдена»', async () => {
    api.accept.mockRejectedValue(Object.assign(new Error('Импортёр отозвал накладную'), { status: 409 }))
    const actor = await openClient('/marking/acceptance?id=12')
    api.shipments.mockResolvedValue(billList().slice(0, 2))
    await acceptOpen(actor)
    expect(await screen.findByText('Накладная не найдена')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('Импортёр отозвал накладную')
  })
})

describe('Накладная логиста', () => {
  const cargo: User = { id: 7, name: 'Урумчи Логистик', email: 'cargo@example.com', role: 'cargo' }
  const cargoShipments = vi.mocked(shipmentsApi.shipments)
  // Время — местное (без Z), чтобы часы в ожиданиях не зависели от пояса.
  const bill = (id: number, status: Shipment['status'], clientName: string, items: ShipmentItem[], extra: Partial<Shipment> = {}): Shipment => ({
    id, status, note: '', clientId: 1, clientName, cargoId: 7, cargoName: 'Урумчи Логистик', cargoDeleted: false, rejectedBySystem: false,
    codeCount: items.reduce((sum, one) => sum + one.count, 0), createdAt: `2026-12-${id}T08:05:00`, decidedAt: status === 'sent' ? null : `2026-12-${id}T20:00:00`, items, ...extra,
  })
  const cargoList = (): Shipment[] => [
    bill(15, 'accepted', 'ИП Сёмин', [item(1, 1, 100, { status: 'accepted', missing: 40, note: 'Не приехала' }), item(1, 2, 25, { status: 'rejected', note: 'Брак' })]),
    bill(13, 'rejected', 'ТОО Алтын', [item(4, 1, 64, { status: 'rejected', note: REASON })], { note: REASON }),
    bill(12, 'sent', 'ТОО Алтын', [item(1, 1, 180, { ...boot, status: 'sent' })], { changedAt: '2026-12-13T09:30:00' }),
  ]
  const openCargo = (path: string) => openAt(path, cargo)
  const back = () => screen.getByRole('link', { name: 'Все заказы' }).getAttribute('href')

  beforeEach(() => { cargoShipments.mockResolvedValue(cargoList()) })

  it.each(['', '?status=sent', '?id=abc'])('/marking/acceptance%s без накладной — сразу «Маркировки», без записи в истории и запроса', async (search) => {
    window.history.replaceState(null, '', '/marking/acceptance' + search)
    const length = window.history.length
    await openCargo('/marking/acceptance' + search)
    expect(address()).toBe('/marking')
    expect(window.history.length).toBe(length)
    expect(screen.queryByRole('main')).toBeNull()
    expect(cargoShipments).not.toHaveBeenCalled()
  })

  it('отклонённая: клиент, причина видимым текстом и у строки, без кнопок решения и запроса строк; назад — «Все заказы»', async () => {
    await openCargo('/marking/acceptance?id=13&status=rejected')
    expect(address()).toBe('/marking/acceptance?id=13&status=rejected')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Накладная № 13')
    expect(kind()).toBe('Клиент · ТОО Алтын')
    expect(within(details()).getByText(`Причина: «${REASON}».`)).toBeTruthy()
    expect(cells()).toEqual([['1', 'Товар 1', '64 кода', 'Отклонено']])
    expect(stage(1)).toEqual(['Отклонено', 'error', `Причина: «${REASON}»`])
    expect(within(details()).queryByRole('button')).toBeNull()
    expect(back()).toBe('/marking')
    for (const api of [billRows, clientShipmentsApi.rows, importerShipments, clientShipmentsApi.shipments]) expect(api).not.toHaveBeenCalled()
  })

  it('ждущая — тоже только просмотр: решают в «Маркировках»', async () => {
    await openCargo('/marking/acceptance?id=12')
    // Принять её — шаг логиста, поэтому этап жёлтый («ваш ход»), хотя кнопка — в «Маркировках».
    expect([dates(), strip()]).toEqual(['отправлена 12.12, 08:05 · изменена 13.12, 09:30', ['0 0% — ваш ход']])
    // Кнопок нет — в шапке итог плашкой; у строк — «Ждёт приёмки», а не шаг «Примите коды»: делают его не здесь.
    expect(details().querySelector('.mk-head-actions .badge')?.textContent).toBe('Ждёт приёмки')
    expect(cells()).toEqual([['1', 'H-2206-1', 'Ботинки', '36-1, 37-2', '180 кодов', 'Ждёт приёмки']])
    expect(within(details()).queryByRole('button')).toBeNull()
  })

  it('принята не вся: недостача и причина отказа — у строк; пояснения получателя («коды у вас») нет', async () => {
    await openCargo('/marking/acceptance?id=15')
    expect(cells()).toEqual([['1', 'Товар 1', '60 из 100', 'Принято 60 из 100'], ['2', 'Товар 2', '25 кодов', 'Отклонено']])
    expect([stage(1), stage(2)]).toEqual([
      ['Принято 60 из 100', 'warn', 'Приехало не всё: нет 40 кодов. Причина: «Не приехала»'], ['Отклонено', 'error', 'Причина: «Брак»'],
    ])
    expect(within(details()).queryByText(/коды у вас/)).toBeNull()
    expect(strip()).toEqual(['60 48%'])
    expect(within(details()).queryByRole('button')).toBeNull()
  })

  it('чужой ?id= — «Накладная не найдена», назад — «Все заказы»', async () => {
    await openCargo('/marking/acceptance?id=999')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Накладная не найдена')
    expect(screen.queryByRole('region', { name: 'Передача' })).toBeNull()
    expect(back()).toBe('/marking')
  })

  it('ошибка загрузки — её текст, «Повторить» открывает накладную', async () => {
    cargoShipments.mockRejectedValueOnce(new Error('Сеть недоступна'))
    const actor = await openCargo('/marking/acceptance?id=13')
    expect(screen.getByRole('alert').textContent).toContain('Сеть недоступна')
    await actor.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Накладная № 13' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
