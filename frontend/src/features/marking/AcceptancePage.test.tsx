// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Mock, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { navigate } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { AcceptancePage } from './AcceptancePage'
import { ClientShipment, clientShipmentsApi } from './clientShipmentsApi'
import { BillProgress, ImporterShipment, importerShipmentsApi } from './importerShipmentsApi'
import { ImporterOperation, importerStockApi } from './importerStockApi'
import { createdText } from './MarkingListPage'
import { BillRows, Shipment, ShipmentItem, shipmentsApi } from './shipmentsApi'

// «Приёмка»: импортёру — накладные от логистики, клиенту — от импортёра; таблица и подробности (?id=); логисту — только подробности. Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./importerShipmentsApi', () => ({ importerShipmentsApi: { shipments: vi.fn(), boxes: vi.fn(), rows: vi.fn(), photoUrl: vi.fn(), accept: vi.fn(), reject: vi.fn(), undo: vi.fn() } }))
vi.mock('./importerStockApi', () => ({ importerStockApi: { circulate: vi.fn(), circulateByKey: vi.fn(), handOver: vi.fn(), handOverByKey: vi.fn() } }))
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
const handOverByKey = vi.mocked(importerStockApi.handOverByKey)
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
const acceptButton = (id: number) => within(rowOf(id)).getByRole('button', { name: `Принять накладную № ${id}` }) as HTMLButtonElement
const badge = (id: number) => rowOf(id).querySelector('.mkl-state-col .badge')?.textContent
// Страница накладной: другая сторона над заголовком, путь (с датами), заголовки и ячейки таблицы, статус строки (по номеру) с подсказкой.
const details = () => screen.getByRole('region', { name: 'Передача' })
const kind = () => details().querySelector('.mk-head-kind')?.textContent
const path = () => [...within(details()).getByRole('navigation', { name: 'Путь накладной' }).querySelectorAll('.mk-path-stop')].map((one) => one.textContent)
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
// Кнопки страницы накладной — ровно эти и в этом порядке.
const expectButtons = (names: string[]) => expect(within(details()).queryAllByRole('button')).toEqual(names.map((name) => within(details()).getByRole('button', { name })))
const accepted = () => screen.findByText('Принята')
// «Принять» на странице накладной и в окне подтверждения.
async function acceptOpen(actor: ReturnType<typeof userEvent.setup>) {
  await actor.click(within(details()).getByRole('button', { name: 'Принять' }))
  await actor.click(within(screen.getByRole('dialog', { name: /^Принять накладную № \d+\?$/ })).getByRole('button', { name: 'Принять' }))
}
const tab = (name: RegExp) => screen.getByRole('radio', { name })

describe('Приёмка импортёра: таблица', () => {
  it('вкладки с числами, клик меняет список и адрес без новой записи истории; строка целиком открывает накладную, «Приёмка» — назад на ту же вкладку', async () => {
    const actor = await openAt('/marking/importer-shipments')

    expect(tab(/^Все6$/).getAttribute('aria-checked')).toBe('true')
    expect(tab(/^Принять2$/).getAttribute('aria-checked')).toBe('false')
    expect(tab(/^Отклонено2$/)).toBeTruthy()
    expect(numbers()).toEqual(['7', '6', '5', '4', '3', '2'])

    const length = window.history.length
    await actor.click(tab(/^Отклонено/))
    expect(tab(/^Отклонено/).getAttribute('aria-checked')).toBe('true')
    expect(numbers()).toEqual(['5', '2'])
    expect(address()).toBe('/marking/importer-shipments?status=rejected')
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

  it('столбцы: накладная — номером, один раз; имени файла нет ни в таблице, ни в подсказках', async () => {
    await openAt('/marking/importer-shipments')
    expect(within(table()).getAllByRole('columnheader').map((one) => one.getAttribute('aria-label') ?? one.textContent)).toEqual(['Логистика', 'Накладная', 'Кодов', 'Принято', 'Статус', 'Действие'])
    expect(bodyRows()).toHaveLength(6)
    expect(document.body.innerHTML).not.toContain('.xlsx')
  })

  it.each(['sent', 'circulate', 'handover', 'done', 'rejected'])('вкладка %s пуста — «Ничего не найдено…», все вкладки видны', async (status) => {
    shipments.mockResolvedValue(list().filter((one) => one.status !== status))
    await openAt(`/marking/importer-shipments?status=${status}`)
    expect(screen.getByText('Ничего не найдено. Измените поиск или фильтр.')).toBeTruthy()
    expect(screen.getAllByRole('radio')).toHaveLength(6)
  })

  it('причина отказа: слова импортёра — в кавычках, причина системы («Импортёр удалён») — без кавычек; подсказкой и диктору', async () => {
    shipments.mockResolvedValue(list().map((one) => one.id === 2 ? { ...one, rejectedBySystem: true, note: 'Импортёр удалён' } : one))
    await openAt('/marking/importer-shipments?status=rejected')

    expect(bodyRows().map((one) => one.querySelector('.mkl-state-col [data-tip]')?.getAttribute('data-tip'))).toEqual([`«${REASON}»`, 'Импортёр удалён'])
    expect(within(rowOf(2)).getByText('Причина: Импортёр удалён')).toBeTruthy()
  })
})

describe('Приёмка импортёра: подробности', () => {
  it('?id= — эта накладная: путь с датами, строки двух заказов, одинаковые товары — двумя строками; имён файлов нет', async () => {
    await openAt('/marking/importer-shipments?id=4')

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Накладная № 4')
    expect(kind()).toBe('Логистика · Урумчи Логистик')
    expect(path()).toEqual([`Отправлена${short('2026-12-05T08:00:00Z')} — пройдено`, `Принята${short('2026-12-05T20:00:00Z')} — пройдено`])
    // Принята целиком — бейдж вместо кнопок, пояснений нет.
    expect(details().querySelector('.mk-head-actions .badge')?.textContent).toBe('Принято')
    expect(within(details()).queryByText(/Причина|вернулись/)).toBeNull()

    // Строки — в порядке позиций накладной.
    expect(heads()).toEqual(['№', 'Артикул', 'Наименование', 'Размерный ряд', 'Коды', 'Статус'])
    expect(cells()).toEqual([
      ['1', 'H-2206-1', 'Ботинки', '36-1, 37-2', '60 кодов', 'Принято'],
      ['2', 'H-2206-1', 'Ботинки', '36-1, 37-2', '5 кодов', 'Принято'],
      ['3', '—', 'Товар 1', '—', '96 кодов', 'Принято'],
    ])
    expect(details().querySelector('.mk-bottombar')?.textContent).toBe('3 строки · 161 код')
    expect(document.body.innerHTML).not.toContain('.xlsx')
  })

  it('ждущая: «Приёмка» — текущий шаг, «Принять» — последней; пустые столбцы не показаны', async () => {
    await openAt('/marking/importer-shipments?id=7')

    expect(path()).toEqual([`Отправлена${short('2026-12-13T08:00:00Z')} — пройдено`, '2Приёмка — текущий шаг', '3В обороте — впереди', '4У клиента — впереди'])
    expectButtons(['Приехало не всё', 'Отклонить', 'Принять'])
    expect(details().querySelector('.mk-head .badge')).toBeNull()
    expect(heads()).toEqual(['№', 'Наименование', 'Коды', 'Статус'])
    expect(cells()).toEqual([['1', 'Товар 1', '180 кодов', 'Ждёт приёмки']])
    expect(stage(1)).toEqual(['Ждёт приёмки', 'warn', null])
    expect(details().querySelector('.mk-bottombar')?.textContent).toBe('1 строка · 180 кодов')
  })

  it('отклонённая — причина сверху и у строк, коды вернулись логистике; отклонила система — её причина без кавычек', async () => {
    await openAt('/marking/importer-shipments?id=5')
    expect(path()[1]).toBe(`Отклонена${short('2026-12-11T20:00:00Z')} — не пройдено`)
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
      expect(cells()).toEqual([['1', 'Товар 1', '180 кодов', 'Ждёт приёмки']])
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
      expect(cells()).toEqual([['1', 'Товар 1', '180 кодов', 'Ждёт приёмки']])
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

describe('Приёмка импортёра: решение', () => {
  beforeEach(() => { importerShipments.mockResolvedValue(importerList()) })

  it('столбец «Логистика»; удалённая логистика — «(удалён)»; у решённой кнопок нет', async () => {
    const actor = await openAt('/marking/importer-shipments')

    expect(within(table()).getByRole('columnheader', { name: 'Логистика' })).toBeTruthy()
    expect(within(rowOf(9)).getByText('Урумчи Логистик (удалён)')).toBeTruthy()
    expect(within(table()).getAllByRole('button').map((one) => one.getAttribute('aria-label'))).toEqual(['Принять накладную № 12'])

    await actor.click(within(rowOf(10)).getByRole('link'))
    expect(address()).toBe('/marking/importer-shipments?id=10')
    expect(within(details()).getByText('Принята')).toBeTruthy()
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
    expect(within(details()).queryByRole('button', { name: 'Принять' })).toBeNull()
    // Кнопки исчезли — фокус на странице накладной, а не на body; итог — диктору.
    await waitFor(() => expect(document.activeElement).toBe(details()))
    expect(within(details()).getByRole('status').textContent).toBe('Передача принята')
  })

  it('«Принять» спрашивает теми же словами, что таблица; «Отмена» — запроса нет', async () => {
    const actor = await openAt('/marking/importer-shipments?id=12')
    await actor.click(within(details()).getByRole('button', { name: 'Принять' }))
    const box = within(screen.getByRole('dialog', { name: 'Принять накладную № 12?' }))
    expect(box.getByText('1 строка, 180 кодов. Если приехало не всё — выберите в накладной «Приехало не всё».')).toBeTruthy()
    await actor.click(box.getByRole('button', { name: 'Отмена' }))
    expect(accept).not.toHaveBeenCalled()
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
    expect(await within(details()).findByRole('button', { name: 'Принять' })).toBeTruthy()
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

    const [acceptButton, rejectButton] = ['Принять', 'Отклонить'].map((name) => within(details()).getByRole('button', { name }) as HTMLButtonElement)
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
    expect(tab(/^Принять0$/)).toBeTruthy()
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
      await waitFor(() => expect(within(box()).getAllByRole('checkbox')).toHaveLength(3))
      return actor
    }

    it('строки и их коробки отмечены, строка без кодов коробок — одной отметкой; снята часть — accept с count, коробками и причиной; итог — «Принято частично»', async () => {
      const actor = await openMissing()
      expect(boxes).toHaveBeenCalledWith(12)
      expect(within(box()).getAllByRole('group').map((group) => [group.getAttribute('aria-label'), within(group).getAllByRole('checkbox').map((one) => one.closest('label')?.textContent)]))
        .toEqual([['Товар 1', ['15271-001 · 60 кодов', '15271-002 · 60 кодов']], ['Товар 2', ['Вся строка · 60 кодов']]])
      expect((within(box()).getAllByRole('checkbox') as HTMLInputElement[]).every((one) => one.checked)).toBe(true)
      expect(submit().disabled).toBe(true)

      await actor.click(check('15271-002 · 60 кодов'))
      await actor.click(check('Вся строка · 60 кодов'))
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
      for (const name of ['15271-001 · 60 кодов', '15271-002 · 60 кодов', 'Вся строка · 60 кодов']) await actor.click(check(name))
      expect(submit().disabled).toBe(true)

      await actor.click(check('Вся строка · 60 кодов'))
      await actor.click(submit())
      expect(accept.mock.calls).toEqual([[12, 180, [{ fileId: 5, sourceRow: 1, boxes: [] }], 'Не приехала']])
    })

    it('ошибка — в окне, отметки на месте; передачу тем временем решили — окна нет, ошибка на странице', async () => {
      accept.mockRejectedValue(Object.assign(new Error('Логист изменил передачу'), { status: 409 }))
      const actor = await openMissing()
      await actor.click(check('15271-002 · 60 кодов'))
      await actor.click(submit())
      expect((await within(box()).findByRole('alert')).textContent).toBe('Логист изменил передачу')
      await waitFor(() => expect(submit().disabled).toBe(false))
      expect([check('15271-001 · 60 кодов').checked, check('15271-002 · 60 кодов').checked]).toEqual([true, false])

      importerShipments.mockResolvedValue(withTwo(two({ status: 'accepted', decidedAt: '2026-12-15T10:00:00Z' })))
      await actor.click(submit())
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(screen.getByText('Логист изменил передачу')).toBeTruthy()
    })

    it('409: логист изменил передачу — в окне новые коробки, отметка и причина целы, повтор уходит с новым codeCount', async () => {
      const actor = await openMissing()
      await actor.click(check('15271-002 · 60 кодов'))
      const reason = () => within(box()).getByRole('textbox', { name: 'Причина' }) as HTMLTextAreaElement
      await actor.clear(reason())
      await actor.type(reason(), 'Потеряли')
      accept.mockRejectedValueOnce(Object.assign(new Error('Логист изменил передачу'), { status: 409 }))
      // Строку 2 логист забрал: осталось 120 кодов.
      importerShipments.mockResolvedValue(withTwo(two({ items: [item(5, 1, 120)], codeCount: 120 })))
      boxes.mockResolvedValue([{ fileId: 5, sourceRow: 1, boxes: [{ code: '15271-001', count: 60 }, { code: '15271-002', count: 60 }] }])
      await actor.click(submit())

      await waitFor(() => expect(within(box()).getAllByRole('checkbox')).toHaveLength(2))
      expect(within(box()).getByRole('alert').textContent).toBe('Логист изменил передачу')
      expect([check('15271-001 · 60 кодов').checked, check('15271-002 · 60 кодов').checked, reason().value]).toEqual([true, false, 'Потеряли'])
      await waitFor(() => expect(submit().disabled).toBe(false))
      await actor.click(submit())
      expect(accept.mock.calls.map(([, count]) => count)).toEqual([180, 120])
      expect(accept).toHaveBeenLastCalledWith(12, 120, [{ fileId: 5, sourceRow: 1, boxes: ['15271-002'] }], 'Потеряли')
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    })

    it.each([['в списке есть другие', () => importerList().slice(1)], ['передач не осталось', () => []]])('409: логист забрал передачу целиком (%s) — окна нет, ошибка видна', async (_, rest) => {
      const actor = await openMissing()
      await actor.click(check('15271-002 · 60 кодов'))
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
    expect(path()[0]).toBe(`Отправлена${short('2026-12-14T08:00:00Z')} · изменена ${short('2026-12-14T09:30:00Z')} — пройдено`)
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect(within(rowOf(12)).getByText(/ · изменена 14\.12, /)).toBeTruthy()
    await actor.click(within(rowOf(10)).getByRole('link'))
    expect(within(details()).queryByText(/изменена/)).toBeNull()
  })
})

describe('Приёмка импортёра: «Принять» из таблицы', () => {
  beforeEach(() => { importerShipments.mockResolvedValue(importerList()) })

  it('после подтверждения — accept с codeCount, список перечитан, накладная не открывается', async () => {
    accept.mockResolvedValue(toImporter(12, 'accepted', '2026-12-14T08:00:00Z'))
    const actor = await openAt('/marking/importer-shipments')
    await actor.click(acceptButton(12))
    const box = within(screen.getByRole('dialog', { name: 'Принять накладную № 12?' }))
    expect(box.getByText('1 строка, 180 кодов. Если приехало не всё — выберите в накладной «Приехало не всё».')).toBeTruthy()
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, status: 'accepted', decidedAt: '2026-12-15T10:00:00Z' } : one))
    await actor.click(box.getByRole('button', { name: 'Принять' }))

    expect(accept.mock.calls).toEqual([[12, 180]])
    await waitFor(() => expect(badge(12)).toBe('Принято'))
    expect(within(table()).queryByRole('button')).toBeNull()
    expect(importerShipments).toHaveBeenCalledTimes(2)
    expect(address()).toBe('/marking/importer-shipments')
  })

  it('пока идёт приёмка из таблицы, в подробностях той же накладной решить второй раз нельзя', async () => {
    let finish = () => {}
    accept.mockReturnValue(new Promise((resolve) => { finish = () => resolve(toImporter(12, 'accepted', '2026-12-14T08:00:00Z')) }))
    const actor = await openAt('/marking/importer-shipments')
    await actor.click(acceptButton(12))
    await actor.click(within(screen.getByRole('dialog', { name: 'Принять накладную № 12?' })).getByRole('button', { name: 'Принять' }))
    act(() => navigate('/marking/importer-shipments?id=12', { search: true }))
    const buttons = ['Принять', 'Отклонить', 'Приехало не всё'].map((name) => screen.getByRole('button', { name }) as HTMLButtonElement)
    expect(buttons.map((button) => button.disabled)).toEqual([true, true, true])
    await act(async () => finish())
    expect(accept).toHaveBeenCalledTimes(1)
  })
})

// Где коды строки накладной; строка — как у item (файл 5).
const part = (sourceRow: number, extra: Partial<BillProgress>): BillProgress =>
  ({ fileId: 5, sourceRow, accepted: 0, circulated: 0, clientWaiting: 0, handed: 0, clientName: 'ИП Сёмин', clientAccepts: true, returned: null, ...extra })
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
const stepButton = (label: string, id: number) => screen.getByRole('button', { name: `${label} накладную № ${id}` }) as HTMLButtonElement
const confirm = (title: string) => within(screen.getByRole('dialog', { name: title }))
const tabs = () => screen.getAllByRole('radio').map((one) => one.textContent)

describe('Приёмка импортёра: оборот и передача клиенту из таблицы', () => {
  beforeEach(() => { importerShipments.mockResolvedValue(steps()) })

  it('вкладки — по шагам, ход импортёра — первыми и со счётчиком warn; в строке одна кнопка — следующий шаг; статус — где коды', async () => {
    await openAt('/marking/importer-shipments')
    expect(tabs()).toEqual(['Все8', 'Принять1', 'Ввести в оборот1', 'Передать клиенту2', 'Передано2', 'Отклонено1'])
    expect(screen.getAllByRole('radio').map((one) => one.querySelector('.count')?.className)).toEqual(['count', 'count warn', 'count warn', 'count warn', 'count', 'count'])
    // Порядок сервера внутри обеих частей сохраняется.
    expect(bodyRows().map((one) => [numberOf(one), one.querySelector('.mkl-state-col .badge')?.textContent, within(one).queryAllByRole('button').map((button) => button.getAttribute('aria-label')).join()])).toEqual([
      ['27', 'Введено в оборот', 'Передать клиенту накладную № 27'],
      ['26', 'Ждёт приёмки', 'Принять накладную № 26'],
      ['25', 'Принято', 'Ввести в оборот накладную № 25'],
      ['24', 'Вернул клиент', 'Передать клиенту накладную № 24'],
      ['29', 'Отклонено', ''],
      ['28', 'У клиента', ''],
      ['23', 'Ждёт клиента', ''],
      ['21', 'Принято', ''],
    ])
    // Что вернул клиент — подсказкой и диктору.
    expect(rowOf(24).querySelector('.mkl-state-col [data-tip]')?.getAttribute('data-tip')).toBe('Клиент вернул 180 кодов. Причина: «Брак»')
    expect(within(rowOf(24)).getByText('Клиент вернул 180 кодов. Причина: «Брак»')).toBeTruthy()
  })

  it.each([
    ['sent', 'Принять', ['26']], ['circulate', 'Ввести в оборот', ['25']], ['handover', 'Передать клиенту', ['27', '24']], ['done', 'Передано', ['28', '23']], ['rejected', 'Отклонено', ['29']],
  ])('адрес ?status=%s — вкладка «%s»; щелчок по ней ведёт туда же', async (status, label, ids) => {
    const actor = await openAt('/marking/importer-shipments')
    await actor.click(tab(new RegExp(`^${label}\\d`)))
    expect(address()).toBe(`/marking/importer-shipments?status=${status}`)
    cleanup()
    await openAt(`/marking/importer-shipments?status=${status}`)
    expect(tab(new RegExp(`^${label}\\d`)).getAttribute('aria-checked')).toBe('true')
    expect(numbers()).toEqual(ids)
  })

  it.each(['accepted', 'abc', ''])('?status=%s (старая или неверная) — «Все»', async (status) => {
    await openAt(`/marking/importer-shipments?status=${status}`)
    expect(tab(/^Все8$/).getAttribute('aria-checked')).toBe('true')
    expect(numbers()).toHaveLength(8)
  })

  it('весь путь накладной из таблицы: принять, ввести в оборот, передать — каждый раз вопрос, запрос по этой накладной и перечитанный список', async () => {
    let own = toImporter(30, 'sent', '2026-12-10T08:00:00Z', { codeCount: 180, items: [item(5, 1, 120), item(5, 2, 60)] })
    const other = inWork(25, [part(7, { accepted: 9, circulated: 9 })])
    importerShipments.mockImplementation(async () => [other, own])
    const move = (one: number, two: number, key: 'accepted' | 'circulated' | 'clientWaiting') => { own = { ...own, status: 'accepted', progress: [part(1, { [key]: one }), part(2, { [key]: two })] } }
    accept.mockImplementation(async () => { move(120, 60, 'accepted'); return own })
    circulate.mockImplementation(async () => { move(120, 60, 'circulated'); return operation })
    handOver.mockImplementation(async () => { move(120, 60, 'clientWaiting'); return operation })
    const actor = await openAt('/marking/importer-shipments')

    await actor.click(stepButton('Принять', 30))
    await actor.click(confirm('Принять накладную № 30?').getByRole('button', { name: 'Принять' }))
    await actor.click(await screen.findByRole('button', { name: 'Ввести в оборот накладную № 30' }))
    expect(confirm('Ввести в оборот накладную № 30?').getByText('2 строки, 180 кодов. Отменить ввод в оборот нельзя, приёмку после него — тоже.')).toBeTruthy()
    await actor.click(confirm('Ввести в оборот накладную № 30?').getByRole('button', { name: 'Ввести в оборот' }))
    await actor.click(await screen.findByRole('button', { name: 'Передать клиенту накладную № 30' }))
    expect(confirm('Передать клиенту накладную № 30?').getByText('2 строки, 180 кодов. Клиент — «ИП Сёмин». Пока клиент не принял накладную, её можно отозвать в заказе. Если вход клиента отключён, коды сразу перейдут в «У клиента», отменить это нельзя.')).toBeTruthy()
    await actor.click(confirm('Передать клиенту накладную № 30?').getByRole('button', { name: 'Передать' }))
    await waitFor(() => expect(badge(30)).toBe('Ждёт клиента'))

    const all = [{ fileId: 5, sourceRow: 1, count: 120 }, { fileId: 5, sourceRow: 2, count: 60 }]
    expect(accept.mock.calls).toEqual([[30, 180]])
    expect(circulate.mock.calls).toEqual([[30, all, expect.stringMatching(/./)]])
    expect(handOver.mock.calls).toEqual([[30, all, expect.stringMatching(/./)]])
    expect(importerShipments).toHaveBeenCalledTimes(4)
    expect(within(rowOf(30)).queryByRole('button')).toBeNull()
    expect(address()).toBe('/marking/importer-shipments')
  })

  it.each([['Ввести в оборот', 25], ['Передать клиенту', 27]])('«%s»: «Отмена» — ни запроса, ни перечитывания', async (label, id) => {
    const actor = await openAt('/marking/importer-shipments')
    await actor.click(stepButton(label, id))
    await actor.click(confirm(`${label} накладную № ${id}?`).getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect([circulate, handOver].map((one) => one.mock.calls)).toEqual([[], []])
    expect(importerShipments).toHaveBeenCalledTimes(1)
    expect(stepButton(label, id).disabled).toBe(false)
  })

  async function handOver27() {
    const actor = await openAt('/marking/importer-shipments')
    await actor.click(stepButton('Передать клиенту', 27))
    const next = steps().map((one) => one.id === 27 ? inWork(27, [part(1, { clientWaiting: 180 })]) : one)
    importerShipments.mockResolvedValue(next)
    await actor.click(confirm('Передать клиенту накладную № 27?').getByRole('button', { name: 'Передать' }))
    await waitFor(() => expect(badge(27)).toBe('Ждёт клиента'))
  }

  it('409 — сообщение сервера тостом, список перечитан, по ключу не ищем', async () => {
    handOver.mockRejectedValue(Object.assign(new Error('Кодов меньше, чем выбрано'), { status: 409 }))
    await handOver27()
    expect(screen.getByRole('alert').textContent).toContain('Кодов меньше, чем выбрано')
    expect(importerShipments).toHaveBeenCalledTimes(2)
    expect(handOverByKey).not.toHaveBeenCalled()
  })

  it('ответ потерян: нашлось по ключу — успех без ошибки; не нашлось — ошибка; список перечитан в обоих случаях', async () => {
    handOver.mockRejectedValue(new Error('Нет связи'))
    handOverByKey.mockResolvedValue(operation)
    await handOver27()
    expect(handOverByKey.mock.calls).toEqual([[handOver.mock.calls[0][2]]])
    expect(screen.queryByRole('alert')).toBeNull()

    cleanup()
    importerShipments.mockReset().mockResolvedValue(steps())
    handOverByKey.mockResolvedValue(null)
    await handOver27()
    expect(screen.getByRole('alert').textContent).toContain('Нет связи')
    expect(importerShipments).toHaveBeenCalledTimes(2)
  })

  it('пока идёт — индикатор на своей кнопке, недоступны все, и на странице другой накладной тоже', async () => {
    let finish = () => {}
    circulate.mockReturnValue(new Promise((resolve) => { finish = () => resolve(operation) }))
    const actor = await openAt('/marking/importer-shipments')
    await actor.click(stepButton('Ввести в оборот', 25))
    await actor.click(confirm('Ввести в оборот накладную № 25?').getByRole('button', { name: 'Ввести в оборот' }))
    const buttons = () => within(table()).getAllByRole('button') as HTMLButtonElement[]
    expect(buttons().map((button) => button.disabled)).toEqual([true, true, true, true])
    expect(buttons().filter((button) => button.getAttribute('aria-busy') === 'true')).toEqual([stepButton('Ввести в оборот', 25)])

    act(() => navigate('/marking/importer-shipments?id=27', { search: true }))
    expect((within(details()).getByRole('button', { name: 'Передать клиенту' }) as HTMLButtonElement).disabled).toBe(true)
    act(() => navigate('/marking/importer-shipments', { search: true }))
    await act(async () => finish())
    expect(buttons().map((button) => button.disabled)).toEqual([false, false, false, false])
  })
})

describe('Приёмка импортёра: занятость — общая у таблицы и страницы накладной', () => {
  const taken = () => inWork(25, [part(1, { accepted: 180 })], { undoable: true })
  // Действие начато на странице накладной, импортёр ушёл в список: последнее — спиннер у кнопки той же накладной в таблице.
  it.each<[string, ImporterShipment, string, string, () => Mock, string]>([
    ['Принять', toImporter(25, 'sent', '2026-12-05T08:00:00Z'), 'Принять', 'Принять', () => accept, 'true'],
    ['Отклонить', toImporter(25, 'sent', '2026-12-05T08:00:00Z'), 'Отклонить', 'Принять', () => reject, ''],
    ['Отменить приёмку', taken(), 'Отменить приёмку', 'Ввести в оборот', () => undo, ''],
    ['Ввести в оборот', taken(), 'Ввести в оборот', 'Ввести в оборот', () => circulate, 'true'],
  ])('«%s» идёт, ушли в список — кнопки таблицы недоступны, второго запроса нет; кончилось — доступны', async (_, bill, label, inTable, api, spinner) => {
    importerShipments.mockResolvedValue([bill, inWork(27, [part(1, { circulated: 180 })])])
    let fail = (_: Error) => {}
    api().mockReturnValue(new Promise((_, rejectWith) => { fail = rejectWith }))
    const actor = await openAt('/marking/importer-shipments?id=25')
    await actor.click(within(details()).getByRole('button', { name: label }))
    const dialog = within(screen.getByRole('dialog'))
    if (label === 'Отклонить') await actor.type(dialog.getByRole('textbox', { name: 'Причина' }), 'Брак')
    await actor.click(dialog.getByRole('button', { name: label }))
    act(() => navigate('/marking/importer-shipments', { search: true }))

    const own = () => stepButton(inTable, 25), other = () => stepButton('Передать клиенту', 27)
    expect([own().disabled, other().disabled]).toEqual([true, true])
    expect([own().getAttribute('aria-busy') ?? '', other().getAttribute('aria-busy')]).toEqual([spinner, null])
    await actor.click(own())
    expect(screen.queryByRole('dialog')).toBeNull()
    // Вернулись на страницу накладной — она всё ещё занята, спиннер у нажатой кнопки.
    act(() => navigate('/marking/importer-shipments?id=25', { search: true }))
    const pressed = within(details()).getByRole('button', { name: label }) as HTMLButtonElement
    expect([pressed.disabled, pressed.getAttribute('aria-busy')]).toEqual([true, 'true'])
    act(() => navigate('/marking/importer-shipments', { search: true }))

    await act(async () => fail(new Error('Нет связи')))
    expect([own().disabled, other().disabled, own().getAttribute('aria-busy')]).toEqual([false, false, null])
    expect(api()).toHaveBeenCalledTimes(1)
  })
})

describe('Приёмка импортёра: итог действия в таблице', () => {
  beforeEach(() => { importerShipments.mockResolvedValue(steps()) })
  const status = () => screen.getByRole('status').textContent
  const list = () => screen.getByRole('region', { name: 'Накладные' })
  async function start() {
    let finish = () => {}
    let fail = (_: Error) => {}
    handOver.mockReturnValue(new Promise((resolve, rejectWith) => { finish = () => resolve(operation); fail = rejectWith }))
    const actor = await openAt('/marking/importer-shipments')
    expect(status()).toBe('')
    await actor.click(stepButton('Передать клиенту', 27))
    await actor.click(confirm('Передать клиенту накладную № 27?').getByRole('button', { name: 'Передать' }))
    importerShipments.mockResolvedValue(steps().map((one) => one.id === 27 ? inWork(27, [part(1, { clientWaiting: 180 })]) : one))
    return { actor, finish: () => act(async () => finish()), fail: () => act(async () => fail(Object.assign(new Error('Кодов меньше, чем выбрано'), { status: 409 }))) }
  }

  it('кнопка исчезла — итог диктору, фокус на списке; открыли накладную и вернулись — старого итога нет', async () => {
    const { actor, finish } = await start()
    expect(status()).toBe('')
    await finish()
    expect(status()).toBe('Коды переданы клиенту')
    expect(document.activeElement).toBe(list())
    await actor.click(within(rowOf(27)).getByRole('link'))
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect(status()).toBe('')
  })

  it('фокус уже в поиске — не отнимается', async () => {
    const { actor, finish } = await start()
    await actor.click(screen.getByRole('searchbox', { name: 'Поиск накладных' }))
    await finish()
    expect(status()).toBe('Коды переданы клиенту')
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Поиск накладных' }))
  })

  it('ошибка (409) — итога нет, только сообщение', async () => {
    const { fail } = await start()
    await fail()
    expect(screen.getByRole('alert').textContent).toContain('Кодов меньше, чем выбрано')
    expect(status()).toBe('')
  })
})

describe('Приёмка импортёра: оборот и передача на странице накладной', () => {
  // Остановки пути: подпись и состояние, без дат.
  const stops = () => [...details().querySelectorAll('.mk-path-stop')].map((one) => `${one.querySelector('.mk-path-label')?.textContent}${one.querySelector('.sr-only')?.textContent}`)
  const headBadge = () => details().querySelector('.mk-head-actions .badge')?.textContent
  const notes = () => [...details().querySelectorAll('.mk-bill-note')].map((one) => one.textContent)
  const at = (one: ImporterShipment) => { importerShipments.mockResolvedValue([one]); return openAt(`/marking/importer-shipments?id=${one.id}`) }
  const SENT = 'Отправлена — пройдено', TAKEN = 'Принята — пройдено'

  it.each<[string, ImporterShipment, string[], string[], string | undefined]>([
    ['ждёт приёмки', toImporter(26, 'sent', '2026-12-06T08:00:00Z'), [SENT, 'Приёмка — текущий шаг', 'В обороте — впереди', 'У клиента — впереди'], ['Приехало не всё', 'Отклонить', 'Принять'], undefined],
    ['принята', inWork(25, [part(1, { accepted: 180 })]), [SENT, TAKEN, 'В обороте — текущий шаг', 'У клиента — впереди'], ['Ввести в оборот'], 'Принято'],
    ['принята, приёмку можно отменить', inWork(25, [part(1, { accepted: 180 })], { undoable: true }), [SENT, TAKEN, 'В обороте — текущий шаг', 'У клиента — впереди'], ['Отменить приёмку', 'Ввести в оборот'], 'Принято'],
    ['введена в оборот', inWork(25, [part(1, { circulated: 180 })]), [SENT, TAKEN, 'В обороте — пройдено', 'У клиента — текущий шаг'], ['Передать клиенту'], 'Введено в оборот'],
    ['ждёт клиента', inWork(25, [part(1, { clientWaiting: 180 })]), [SENT, TAKEN, 'В обороте — пройдено', 'У клиента — текущий шаг'], [], 'Ждёт клиента'],
    ['у клиента', inWork(25, [part(1, { handed: 180 })]), [SENT, TAKEN, 'В обороте — пройдено', 'У клиента — пройдено'], [], 'У клиента'],
    ['вернул клиент', inWork(25, [part(1, { circulated: 180, returned: RETURNED })]), [SENT, TAKEN, 'В обороте — пройдено', 'У клиента — текущий шаг'], ['Передать клиенту'], 'Вернул клиент'],
    ['старый сервер, progress нет', inWork(25, null), [SENT, TAKEN], [], 'Принято'],
    ['отклонена', toImporter(29, 'rejected', '2026-12-09T08:00:00Z'), [SENT, 'Отклонена — не пройдено'], [], 'Отклонено'],
  ])('%s: путь, кнопки и статус в шапке', async (_, one, path, names, label) => {
    await at(one)
    expect(stops()).toEqual(path)
    expectButtons(names)
    expect(headBadge()).toBe(label)
  })

  it('статус строки — где её коды; что вернул клиент и что не приехало — видимым текстом', async () => {
    const none = { note: 'Не приехала' }
    await at(inWork(25, [part(1, { accepted: 10 }), part(2, { circulated: 10 }), part(3, { clientWaiting: 10 }), part(4, { handed: 10 }), part(5, { circulated: 10, returned: { ...RETURNED, count: 10 } }), part(6, { accepted: 60 })],
      { items: [...[1, 2, 3, 4, 5].map((n) => item(5, n, 10)), item(5, 6, 100, { status: 'accepted', missing: 40, ...none }), item(5, 7, 5, { status: 'rejected', ...none })], codeCount: 155 }))
    expect([1, 2, 3, 4, 5, 6, 7].map(stage)).toEqual([
      ['Принято', 'ok', null], ['Введено в оборот', 'ok', null], ['Ждёт клиента', 'warn', null], ['У клиента', 'ok', null], ['Вернул клиент', 'error', 'Клиент вернул 10 кодов. Причина: «Брак»'],
      ['Принято 60 из 100', 'warn', 'Приехало не всё: нет 40 кодов. Причина: «Не приехала»'], ['Не приехало', 'error', 'Причина: «Не приехала»'],
    ])
    expect(headBadge()).toBe('Вернул клиент')
    expect(notes()).toEqual(['Клиент вернул 10 кодов. Причина: «Брак»', 'Непринятые коды вернулись логистике.Не приехало: строка 6: 40 кодов; строка 7 целиком. Причина: «Не приехала».'])
  })

  it.each<[string, Partial<BillProgress>, string, string]>([
    ['принята', { accepted: 60 }, 'Принято частично', 'Принятые коды у вас, остальные'],
    ['введена в оборот', { circulated: 60 }, 'Введено в оборот', 'Принятые коды у вас, остальные'],
    ['ждёт клиента', { clientWaiting: 60 }, 'Ждёт клиента', 'Непринятые коды'],
    ['у клиента', { handed: 60 }, 'У клиента', 'Непринятые коды'],
  ])('недостача видна на каждом шаге: %s', async (_, extra, label, who) => {
    await at(inWork(25, [part(1, extra)], { items: [item(5, 1, 100, { status: 'accepted', missing: 40, missingBoxes: ['15271-002'], note: 'Не приехала' })], codeCount: 100 }))
    expect(headBadge()).toBe(label)
    expect(notes()).toEqual([`${who} вернулись логистике.Не приехало: 15271-002. Причина: «Не приехала».`])
    expect(cells()[0][2]).toBe('60 из 100')
  })

  it.each<[string, ImporterShipment, string, string, ImporterShipment, string]>([
    ['принять', toImporter(25, 'sent', '2026-12-05T08:00:00Z'), 'Принять', 'Принять', inWork(25, [part(1, { accepted: 180 })]), 'Передача принята'],
    ['ввести в оборот', inWork(25, [part(1, { accepted: 180 })], { undoable: true }), 'Ввести в оборот', 'Ввести в оборот', inWork(25, [part(1, { circulated: 180 })]), 'Коды введены в оборот'],
    ['передать', inWork(25, [part(1, { circulated: 180 })]), 'Передать клиенту', 'Передать', inWork(25, [part(1, { handed: 180 })]), 'Коды переданы клиенту'],
  ])('%s: накладная остаётся открытой, фокус — на ней (не на следующей кнопке), итог — диктору', async (_, before, label, answer, after, done) => {
    const actor = await at(before)
    expect(within(details()).getByRole('status').textContent).toBe('')
    await actor.click(within(details()).getByRole('button', { name: label }))
    importerShipments.mockResolvedValue([after])
    await actor.click(confirm(`${label} накладную № 25?`).getByRole('button', { name: answer }))
    await waitFor(() => expect(within(details()).getByRole('status').textContent).toBe(done))
    await waitFor(() => expect(document.activeElement).toBe(details()))
    expect(within(details()).queryByRole('button', { name: label })).toBeNull()
    expect([accept, circulate, handOver].flatMap((one) => one.mock.calls.map(([id]) => id))).toEqual([25])
    expect(address()).toBe('/marking/importer-shipments?id=25')
  })

  it('пока идёт ввод в оборот — недоступна и «Отменить приёмку»; ошибка — тостом, итога нет, кнопки снова доступны', async () => {
    let fail = (_: Error) => {}
    circulate.mockReturnValue(new Promise((_, rejectWith) => { fail = rejectWith }))
    const actor = await at(inWork(25, [part(1, { accepted: 180 })], { undoable: true }))
    await actor.click(within(details()).getByRole('button', { name: 'Ввести в оборот' }))
    await actor.click(confirm('Ввести в оборот накладную № 25?').getByRole('button', { name: 'Ввести в оборот' }))
    const state = () => ['Отменить приёмку', 'Ввести в оборот'].map((name) => within(details()).getByRole('button', { name }) as HTMLButtonElement).map((one) => [one.disabled, one.getAttribute('aria-busy')])
    expect(state()).toEqual([[true, null], [true, 'true']])

    await act(async () => fail(Object.assign(new Error('Коды уже введены'), { status: 409 })))
    expect(await screen.findByText('Коды уже введены')).toBeTruthy()
    await waitFor(() => expect(state()).toEqual([[false, null], [false, null]]))
    expect(importerShipments).toHaveBeenCalledTimes(2)
    expect(within(details()).getByRole('status').textContent).toBe('')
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

    await actor.click(within(rowOf(13)).getByRole('link'))
    expect(address()).toBe('/marking/acceptance?id=13')
    expect(kind()).toBe('Импортёр · Ли Импорт (удалён)')
    expect(within(details()).getByText(`Причина: «${REASON}». Коды вернулись импортёру.`)).toBeTruthy()
    expect(within(details()).queryByRole('button')).toBeNull()
    expect(screen.getByRole('link', { name: 'Приёмка' }).getAttribute('href')).toBe('/marking/acceptance')
  })

  it('вкладки — по статусу накладной, адрес ?status=accepted — «Принято»; шагов импортёра (?status=circulate) нет — «Все»', async () => {
    await openClient('/marking/acceptance?status=accepted')
    expect(tabs()).toEqual(['Все3', 'Ждёт приёмки1', 'Принято1', 'Отклонено1'])
    expect(tab(/^Принято1$/).getAttribute('aria-checked')).toBe('true')
    expect(numbers()).toEqual(['14'])
    expect(within(table()).queryByRole('button')).toBeNull()
    cleanup()
    await openClient('/marking/acceptance?status=circulate')
    expect(tab(/^Все3$/).getAttribute('aria-checked')).toBe('true')
    expect(within(table()).getAllByRole('button').map((one) => one.getAttribute('aria-label'))).toEqual(['Принять накладную № 12'])
  })

  it('путь накладной — две остановки, как раньше: оборот и передача клиента не касаются', async () => {
    await openClient('/marking/acceptance?id=12')
    expect(path()).toEqual(['Отправлена12.12, 08:05 — пройдено', '2Приёмка — текущий шаг'])
    expectButtons(['Приехало не всё', 'Отклонить', 'Принять'])
    act(() => navigate('/marking/acceptance?id=14', { search: true }))
    expect(path()).toEqual(['Отправлена14.12, 08:05 — пройдено', 'Принята14.12, 20:00 — пройдено'])
  })

  it('накладных нет — «Передач от импортёра пока нет»', async () => {
    api.shipments.mockResolvedValue([])
    await openClient()
    expect(screen.getByText('Передач от импортёра пока нет')).toBeTruthy()
  })

  it('«Принять» в строке — после подтверждения accept с codeCount, список перечитан', async () => {
    const actor = await openClient()
    await actor.click(acceptButton(12))
    api.shipments.mockResolvedValue(decided({ status: 'accepted' }))
    await actor.click(within(screen.getByRole('dialog', { name: 'Принять накладную № 12?' })).getByRole('button', { name: 'Принять' }))
    expect(api.accept.mock.calls).toEqual([[12, 180]])
    await waitFor(() => expect(badge(12)).toBe('Принято'))
    expect(accept).not.toHaveBeenCalled()
  })

  it('«Принять» идёт на странице накладной, ушли в список — кнопка таблицы недоступна; принято — итог диктору, фокус на списке', async () => {
    let finish = () => {}
    api.accept.mockReturnValue(new Promise((resolve) => { finish = () => resolve(bill(12, 'accepted', [])) }))
    const actor = await openClient('/marking/acceptance?id=12')
    await acceptOpen(actor)
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect(acceptButton(12).disabled).toBe(true)
    api.shipments.mockResolvedValue(decided({ status: 'accepted' }))
    await act(async () => finish())
    expect(api.accept).toHaveBeenCalledTimes(1)
    expect(within(table()).queryByRole('button')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('Передача принята')
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Накладные' }))
  })

  it('подробности: строки заказа — из накладных клиента; «Принять» — accept с codeCount', async () => {
    api.rows.mockResolvedValue({ fields: [{ key: 'brand', title: 'Торговая марка' }], rows: [{ fileId: 5, sourceRow: 1, cells: { brand: 'BONAVI' }, boxCode: '15271-002', photo: '' }] })
    const actor = await openClient('/marking/acceptance?id=12')
    await screen.findByText('BONAVI')
    expect(cells()).toEqual([['1', 'BONAVI', '15271-002', '120 кодов', 'Ждёт приёмки'], ['2', '—', '—', '60 кодов', 'Ждёт приёмки']])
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
    await actor.click(await box.findByRole('checkbox', { name: '15271-002 · 60 кодов' }))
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
    expect(path()).toEqual(['Отправлена12.12, 08:05 · изменена 13.12, 09:30 — пройдено', '2Приёмка — текущий шаг'])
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
    expect(path()).toHaveLength(2)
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
