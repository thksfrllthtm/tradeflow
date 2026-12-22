// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { navigate } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { AcceptancePage } from './AcceptancePage'
import { ClientShipment, clientShipmentsApi } from './clientShipmentsApi'
import { ImporterShipment, importerShipmentsApi } from './importerShipmentsApi'
import { createdText } from './MarkingListPage'
import { BillRows, Shipment, ShipmentItem, shipmentsApi } from './shipmentsApi'

// «Приёмка»: импортёру — накладные от логистики, логисту — от клиентов, клиенту — от импортёра; таблица и подробности (?id=). Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./importerShipmentsApi', () => ({ importerShipmentsApi: { shipments: vi.fn(), boxes: vi.fn(), rows: vi.fn(), photoUrl: vi.fn(), accept: vi.fn(), reject: vi.fn() } }))
vi.mock('./clientShipmentsApi', () => ({ clientShipmentsApi: { shipments: vi.fn(), boxes: vi.fn(), rows: vi.fn(), photoUrl: vi.fn(), accept: vi.fn(), reject: vi.fn() } }))
vi.mock('./shipmentsApi', async (importOriginal) => ({ ...await importOriginal<typeof import('./shipmentsApi')>(), shipmentsApi: { shipments: vi.fn(), accept: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const importerShipments = vi.mocked(importerShipmentsApi.shipments)
const shipments = importerShipments
const boxes = vi.mocked(importerShipmentsApi.boxes)
const billRows = vi.mocked(importerShipmentsApi.rows)
const accept = vi.mocked(importerShipmentsApi.accept)
const reject = vi.mocked(importerShipmentsApi.reject)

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
const numbers = () => bodyRows().map((one) => one.querySelector('td')?.textContent)
const rowOf = (id: number) => bodyRows().find((one) => one.querySelector('td')?.textContent === String(id)) as HTMLElement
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
const accepted = () => screen.findByText('Принята')
const tab = (name: RegExp) => screen.getByRole('radio', { name })

describe('Приёмка импортёра: таблица', () => {
  it('вкладки с числами, клик меняет список и адрес без новой записи истории; строка целиком открывает накладную, «Приёмка» — назад на ту же вкладку', async () => {
    const actor = await openAt('/marking/importer-shipments')

    expect(tab(/^Все6$/).getAttribute('aria-checked')).toBe('true')
    expect(tab(/^Ждёт приёмки2$/).getAttribute('aria-checked')).toBe('false')
    expect(tab(/^Отклонено2$/)).toBeTruthy()
    expect(tab(/^Принято2$/)).toBeTruthy()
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

    // Ссылка имени файла — то же самое.
    const link = within(rowOf(5)).getByRole('link')
    expect(link.getAttribute('href')).toBe('/marking/importer-shipments?id=5&status=rejected')
    await actor.click(link)
    expect(address()).toBe('/marking/importer-shipments?id=5&status=rejected')
  })

  it.each(['sent', 'rejected', 'accepted'] as const)('вкладка %s пуста — «Ничего не найдено…», все вкладки видны', async (status) => {
    shipments.mockResolvedValue(list().filter((one) => one.status !== status))
    await openAt(`/marking/importer-shipments?status=${status}`)
    expect(screen.getByText('Ничего не найдено. Измените поиск или фильтр.')).toBeTruthy()
    expect(screen.getAllByRole('radio')).toHaveLength(4)
  })

  it('причина отказа: слова импортёра — в кавычках, причина системы («Импортёр удалён») — без кавычек; подсказкой и диктору', async () => {
    shipments.mockResolvedValue(list().map((one) => one.id === 2 ? { ...one, rejectedBySystem: true, note: 'Импортёр удалён' } : one))
    await openAt('/marking/importer-shipments?status=rejected')

    expect(bodyRows().map((one) => one.querySelector('.mkl-state-col [data-tip]')?.getAttribute('data-tip'))).toEqual([`«${REASON}»`, 'Импортёр удалён'])
    expect(within(rowOf(2)).getByText('Причина: Импортёр удалён')).toBeTruthy()
  })
})

describe('Приёмка импортёра: подробности', () => {
  it('?id= — эта накладная: путь с датами, строки двух файлов — со столбцом «Файл», одинаковые товары — двумя строками; в списке у неё — «2 файла»', async () => {
    const actor = await openAt('/marking/importer-shipments?id=4')

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Накладная № 4')
    expect(kind()).toBe('Логистика · Урумчи Логистик')
    expect(path()).toEqual([`Отправлена${short('2026-12-05T08:00:00Z')} — пройдено`, `Принята${short('2026-12-05T20:00:00Z')} — пройдено`])
    // Принята целиком — бейдж вместо кнопок, пояснений нет.
    expect(details().querySelector('.mk-head-actions .badge')?.textContent).toBe('Принято')
    expect(within(details()).queryByText(/Причина|вернулись/)).toBeNull()

    // Строки — в порядке позиций накладной.
    expect(heads()).toEqual(['№', 'Файл', 'Артикул', 'Наименование', 'Размерный ряд', 'Коды', 'Статус'])
    expect(cells()).toEqual([
      ['1', NAMES[3], 'H-2206-1', 'Ботинки', '36-1, 37-2', '60 кодов', 'Принято'],
      ['2', NAMES[3], 'H-2206-1', 'Ботинки', '36-1, 37-2', '5 кодов', 'Принято'],
      ['3', LONG, '—', 'Товар 1', '—', '96 кодов', 'Принято'],
    ])
    expect(details().querySelector('.mk-bottombar')?.textContent).toBe('2 файла3 строки · 161 код')
    expect(within(details()).getByText('2 файла').getAttribute('data-tip')).toBe(`${NAMES[3]}; ${LONG}`)

    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect(within(rowOf(4)).getByRole('link', { name: '2 файла' }).getAttribute('data-tip')).toBe(`${NAMES[3]}; ${LONG}`)
  })

  it('ждущая: «Приёмка» — текущий шаг, «Принять» — последней; пустые столбцы и «Файл» не показаны', async () => {
    await openAt('/marking/importer-shipments?id=7')

    expect(path()).toEqual([`Отправлена${short('2026-12-13T08:00:00Z')} — пройдено`, '2Приёмка — текущий шаг'])
    expect(within(details()).getAllByRole('button')).toEqual(['Приехало не всё', 'Отклонить', 'Принять'].map((name) => within(details()).getByRole('button', { name })))
    expect(details().querySelector('.mk-head .badge')).toBeNull()
    expect(heads()).toEqual(['№', 'Наименование', 'Коды', 'Статус'])
    expect(cells()).toEqual([['1', 'Товар 1', '180 кодов', 'Ждёт приёмки']])
    expect(stage(1)).toEqual(['Ждёт приёмки', 'warn', null])
    expect(details().querySelector('.mk-bottombar')?.textContent).toBe(`${NAMES[5]}1 строка · 180 кодов`)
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
      expect(heads()).toEqual(['№', 'Фото', 'Файл', 'Наименование', 'Артикул', 'Торговая марка', 'Детская', 'Код коробки', 'Коды', 'Статус'])
      expect(cells()).toEqual([
        ['1', '', NAMES[3], 'Ботинки', 'H-2206-1', 'BONAVI', 'Да', '15274-001', '60 кодов', 'Принято'],
        ['2', '', NAMES[3], 'Ботинки', 'H-2206-1', 'BONAVI', '—', '—', '5 кодов', 'Принято'],
        ['3', '', LONG, 'Товар 1', '—', '—', '—', '—', '96 кодов', 'Принято'],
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
      await actor.click(within(details()).getByRole('button', { name: 'Принять' }))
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

    await actor.click(within(details()).getByRole('button', { name: 'Принять' }))

    expect(accept).toHaveBeenCalledWith(12, 180)
    expect(await accepted()).toBeTruthy()
    expect(address()).toBe('/marking/importer-shipments?id=12&status=sent')
    expect(within(details()).getByRole('heading', { name: 'Накладная № 12' })).toBeTruthy()
    expect(within(details()).queryByRole('button', { name: 'Принять' })).toBeNull()
    // Кнопки исчезли — фокус на странице накладной, а не на body; итог — диктору.
    await waitFor(() => expect(document.activeElement).toBe(details()))
    expect(within(details()).getByRole('status').textContent).toBe('Передача принята')
  })

  it('пока идёт «Принять»: индикатор только на ней, «Отклонить» недоступна', async () => {
    accept.mockReturnValue(new Promise(() => {}))
    const actor = await openAt('/marking/importer-shipments?id=12')

    await actor.click(within(details()).getByRole('button', { name: 'Принять' }))

    const [acceptButton, rejectButton] = ['Принять', 'Отклонить'].map((name) => within(details()).getByRole('button', { name }) as HTMLButtonElement)
    expect(acceptButton.getAttribute('aria-busy')).toBe('true')
    expect(rejectButton.getAttribute('aria-busy')).toBeNull()
    expect([acceptButton.disabled, rejectButton.disabled]).toEqual([true, true])
  })

  it('ответ пришёл после ухода со страницы — адрес не меняется, список не перечитывается', async () => {
    let answer = (_: ImporterShipment) => {}
    accept.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const actor = await openAt('/marking/importer-shipments?id=12&status=sent')
    await actor.click(within(details()).getByRole('button', { name: 'Принять' }))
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
    await actor.click(within(details()).getByRole('button', { name: 'Принять' }))
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    await actor.click(within(rowOf(10)).getByRole('link'))
    importerShipments.mockResolvedValue(importerList().map((one) => one.id === 12 ? { ...one, status: 'accepted', decidedAt: '2026-12-15T10:00:00Z' } : one))

    answer(toImporter(12, 'accepted', '2026-12-14T08:00:00Z'))

    await waitFor(() => expect(importerShipments).toHaveBeenCalledTimes(2))
    expect(address()).toBe('/marking/importer-shipments?id=10')
    expect(within(details()).getByRole('heading', { name: 'Накладная № 10' })).toBeTruthy()
    await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
    expect(tab(/^Принято2$/)).toBeTruthy()
  })

  it('ушёл в список, а приёмка не прошла — ошибка видна в списке', async () => {
    let fail = (_: Error) => {}
    accept.mockReturnValue(new Promise((_, rejectWith) => { fail = rejectWith }))
    const actor = await openAt('/marking/importer-shipments?id=12')
    await actor.click(within(details()).getByRole('button', { name: 'Принять' }))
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

    await actor.click(within(details()).getByRole('button', { name: 'Принять' }))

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
    expect(box.getByText('1 строка, 180 кодов. Если приехало не всё — откройте накладную.')).toBeTruthy()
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
    expect(search.placeholder).toBe('Импортёр, файл или номер накладной')
    await actor.type(search, 'ли импорт')
    expect(numbers()).toEqual(['13'])

    await actor.click(within(rowOf(13)).getByRole('link'))
    expect(address()).toBe('/marking/acceptance?id=13')
    expect(kind()).toBe('Импортёр · Ли Импорт (удалён)')
    expect(within(details()).getByText(`Причина: «${REASON}». Коды вернулись импортёру.`)).toBeTruthy()
    expect(within(details()).queryByRole('button')).toBeNull()
    expect(screen.getByRole('link', { name: 'Приёмка' }).getAttribute('href')).toBe('/marking/acceptance')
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

  it('подробности: строки заказа — из накладных клиента; «Принять» — accept с codeCount', async () => {
    api.rows.mockResolvedValue({ fields: [{ key: 'brand', title: 'Торговая марка' }], rows: [{ fileId: 5, sourceRow: 1, cells: { brand: 'BONAVI' }, boxCode: '15271-002', photo: '' }] })
    const actor = await openClient('/marking/acceptance?id=12')
    await screen.findByText('BONAVI')
    expect(cells()).toEqual([['1', 'BONAVI', '15271-002', '120 кодов', 'Ждёт приёмки'], ['2', '—', '—', '60 кодов', 'Ждёт приёмки']])
    expect(api.rows.mock.calls).toEqual([[12]])
    expect(billRows).not.toHaveBeenCalled()
    api.shipments.mockResolvedValue(decided({ status: 'accepted' }))
    await actor.click(within(details()).getByRole('button', { name: 'Принять' }))
    expect(api.accept.mock.calls).toEqual([[12, 180]])
    expect(await accepted()).toBeTruthy()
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
    await actor.click(within(details()).getByRole('button', { name: 'Принять' }))
    expect(await screen.findByText('Накладная не найдена')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('Импортёр отозвал накладную')
  })
})

describe('Приёмка логиста', () => {
  const cargo: User = { id: 7, name: 'Урумчи Логистик', email: 'cargo@example.com', role: 'cargo' }
  const cargoShipments = vi.mocked(shipmentsApi.shipments)
  const cargoAccept = vi.mocked(shipmentsApi.accept)
  // Время — местное (без Z), чтобы часы в ожиданиях не зависели от пояса.
  const bill = (id: number, status: Shipment['status'], clientName: string, items: ShipmentItem[], extra: Partial<Shipment> = {}): Shipment => ({
    id, status, note: '', clientId: 1, clientName, cargoId: 7, cargoName: 'Урумчи Логистик', cargoDeleted: false, rejectedBySystem: false,
    codeCount: items.reduce((sum, one) => sum + one.count, 0), createdAt: `2026-12-${id}T08:05:00`, decidedAt: status === 'sent' ? null : `2026-12-${id}T20:00:00`, items, ...extra,
  })
  // Как отдаёт сервер, новые сверху: №14 решена частично (ждут строки второго заказа), №15 приехала не вся, у №10 первая строка отклонена.
  const cargoList = (): Shipment[] => [
    bill(15, 'accepted', 'ИП Сёмин', [item(1, 1, 100, { status: 'accepted', missing: 40, note: 'Не приехала' })]),
    bill(14, 'sent', 'ИП Сёмин', [item(5, 1, 10, { status: 'accepted' }), item(3, 1, 30, { status: 'sent' }), item(3, 2, 20, { status: 'sent' })]),
    bill(13, 'rejected', 'ТОО Алтын', [item(4, 1, 64, { status: 'rejected', note: REASON })], { note: REASON }),
    bill(12, 'sent', 'ТОО Алтын', [item(1, 1, 180, { ...boot, status: 'sent' })], { changedAt: '2026-12-13T09:30:00' }),
    bill(11, 'accepted', 'ТОО Алтын', [item(6, 1, 620, { status: 'accepted' })]),
    bill(10, 'accepted', 'ИП Сёмин', [item(5, 1, 25, { status: 'rejected', note: 'Брак' }), item(4, 1, 75, { status: 'accepted' })]),
  ]
  const search = () => screen.getByRole('searchbox', { name: 'Поиск накладных' })
  const dialog = () => within(screen.getByRole('dialog'))
  const openCargo = (path = '/marking/acceptance') => openAt(path, cargo)

  beforeEach(() => { cargoShipments.mockResolvedValue(cargoList()) })

  describe('таблица', () => {
    it('столбцы; ждущие первыми, внутри — как отдал сервер; «Принять» — только у ждущих; накладные импортёра не запрашиваются', async () => {
      await openCargo()
      expect(within(table()).getAllByRole('columnheader').map((one) => one.getAttribute('aria-label') ?? one.textContent)).toEqual(['№', 'Клиент', 'Файл', 'Кодов', 'Принято', 'Статус', 'Приёмка'])
      expect(numbers()).toEqual(['14', '12', '15', '13', '11', '10'])
      expect(within(table()).getAllByRole('button').map((one) => one.getAttribute('aria-label'))).toEqual(['Принять накладную № 14', 'Принять накладную № 12'])
      expect(importerShipments).not.toHaveBeenCalled()
    })

    it('вкладки со счётчиками и ?status=; «Все» убирает его; неверный ?status= — «Все»', async () => {
      const actor = await openCargo('/marking/acceptance?status=accepted')
      expect(screen.getAllByRole('radio').map((one) => one.textContent)).toEqual(['Все6', 'Ждёт приёмки2', 'Принято3', 'Отклонено1'])
      expect(tab(/^Принято/).getAttribute('aria-checked')).toBe('true')
      expect(numbers()).toEqual(['15', '11', '10'])

      await actor.click(tab(/^Ждёт приёмки/))
      expect(address()).toBe('/marking/acceptance?status=sent')
      expect(numbers()).toEqual(['14', '12'])
      await actor.click(tab(/^Все/))
      expect(address()).toBe('/marking/acceptance')
      expect(numbers()).toHaveLength(6)
      cleanup()

      await openCargo('/marking/acceptance?status=nope')
      expect(tab(/^Все/).getAttribute('aria-checked')).toBe('true')
      expect(numbers()).toHaveLength(6)
    })

    it.each([
      ['клиент, «е» вместо «ё»', 'семин', ['14', '15', '10']], ['файл не первой строки', '202782', ['14']], ['номер', '12', ['12']], ['номер со знаком', '№ 12', ['12']],
      ['артикул', 'h-2206', ['12']],
    ])('поиск: %s — «%s»', async (_, query, found) => {
      const actor = await openCargo()
      await actor.type(search(), query)
      expect(numbers()).toEqual(found)
    })

    it('поиск действует вместе с вкладкой; ничего не нашлось — «Ничего не найдено…»', async () => {
      const actor = await openCargo('/marking/acceptance?status=accepted')
      await actor.type(search(), 'алтын')
      expect(numbers()).toEqual(['11'])
      await actor.type(search(), ' нет такого')
      expect(screen.getByText('Ничего не найдено. Измените поиск или фильтр.')).toBeTruthy()
    })

    it('накладных нет — «Передач от клиентов пока нет»', async () => {
      cargoShipments.mockResolvedValue([])
      await openCargo()
      expect(screen.getByText('Передач от клиентов пока нет')).toBeTruthy()
    })

    it('ошибка загрузки — её текст, «Повторить» загружает снова', async () => {
      cargoShipments.mockRejectedValueOnce(new Error('Сеть недоступна'))
      const actor = await openCargo()
      expect(screen.getByRole('alert').textContent).toContain('Сеть недоступна')
      expect(screen.queryByRole('table')).toBeNull()
      await actor.click(screen.getByRole('button', { name: 'Повторить' }))
      expect(await screen.findByRole('table', { name: 'Накладные' })).toBeTruthy()
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('больше 25 накладных — страницы: старая ждущая — на первой; смена поиска и вкладки возвращает на первую', async () => {
      // №41 … №67, новые сверху; ждёт только самая старая.
      const many = Array.from({ length: 27 }, (_, at) => bill(67 - at, at === 26 ? 'sent' : 'accepted', 'ИП Сёмин', [item(1, 1, 5)], { createdAt: '2026-12-01T08:00:00', decidedAt: null }))
      cargoShipments.mockResolvedValue(many)
      const actor = await openCargo()
      const pager = () => within(screen.getByRole('navigation', { name: 'Страницы' }))
      expect(numbers()).toHaveLength(25)
      expect(numbers()[0]).toBe('41')
      expect(screen.getByText(/^Показано/).textContent).toBe('Показано 25 из 27')

      await actor.click(pager().getByRole('button', { name: '2' }))
      expect(numbers()).toEqual(['43', '42'])
      await actor.type(search(), 'семин')
      expect(pager().getByRole('button', { name: '1' }).getAttribute('aria-current')).toBe('page')
      expect(numbers()).toHaveLength(25)

      await actor.click(pager().getByRole('button', { name: 'Следующая страница' }))
      expect(numbers()).toHaveLength(2)
      await actor.click(tab(/^Принято/))
      expect(numbers()).toHaveLength(25)
      expect(numbers()[0]).toBe('67')
    })
  })

  describe('строка накладной', () => {
    // [кодов, принято, процент, подпись полоски, статус]
    it.each([
      ['недостача не считается принятой', 15, ['100', '60', '60%', 'Принято: 60 из 100 кодов', 'Принято частично']],
      ['часть строк ждёт', 14, ['60', '10', '17%', 'Принято: 10 из 60 кодов', 'Ждёт приёмки: 2 из 3']],
      ['ждёт целиком', 12, ['180', '0', '0%', 'Принято: 0 из 180 кодов', 'Ждёт приёмки']],
      ['принята целиком', 11, ['620', '620', '100%', 'Принято: 620 из 620 кодов', 'Принято']],
      ['строка отклонена', 10, ['100', '75', '75%', 'Принято: 75 из 100 кодов', 'Принято частично']],
      ['отклонена', 13, ['64', '0', '0%', 'Принято: 0 из 64 кодов', 'Отклонено']],
    ])('%s (№ %i)', async (_, id, expected) => {
      await openCargo()
      const row = rowOf(id)
      const text = (selector: string) => row.querySelector(selector)?.textContent
      expect([text('.mkl-codes-col'), text('.mkl-stage-done'), text('.mkl-stage-pct'), within(row).getByRole('progressbar').getAttribute('aria-label'), badge(id)]).toEqual(expected)
    })

    it('причина отказа — подсказкой и текстом для диктора, у остальных её нет', async () => {
      await openCargo()
      expect(within(rowOf(13)).getByText(`Причина: «${REASON}»`).className).toBe('sr-only')
      expect(rowOf(13).querySelector('.mkl-state-col [data-tip]')?.getAttribute('data-tip')).toBe(`«${REASON}»`)
      expect(screen.getAllByText(/^Причина: /)).toHaveLength(1)
    })

    it('под файлом — строки, когда отправлена и, если меняли, когда изменена; несколько заказов — «2 файла» с именами в подсказке', async () => {
      await openCargo()
      const sub = (id: number) => rowOf(id).querySelector('.mkl-sub')?.textContent
      expect(sub(12)).toBe('1 строка · 12.12, 08:05 · изменена 13.12, 09:30')
      expect(sub(14)).toBe('3 строки · 14.12, 08:05')
      expect(within(rowOf(14)).getByRole('link', { name: '2 файла' }).getAttribute('data-tip')).toBe(`${NAMES[5]}; ${NAMES[3]}`)
      expect(within(rowOf(12)).getByRole('link', { name: NAMES[1] }).getAttribute('data-tip')).toBeNull()
    })
  })

  describe('«Принять» из таблицы', () => {
    it('в вопросе и в запросе — только ждущие строки с их count; накладная не открывается, список перечитан', async () => {
      cargoAccept.mockResolvedValue({} as Shipment)
      const actor = await openCargo()
      await actor.click(acceptButton(14))
      expect(screen.getByRole('dialog', { name: 'Принять накладную № 14?' })).toBeTruthy()
      expect(dialog().getByText('2 строки, 50 кодов. Если приехало не всё — откройте накладную.')).toBeTruthy()
      expect(cargoAccept).not.toHaveBeenCalled()

      cargoShipments.mockResolvedValue(cargoList().map((one) => one.id === 14 ? { ...one, status: 'accepted', items: one.items.map((row) => ({ ...row, status: 'accepted' as const })) } : one))
      await actor.click(dialog().getByRole('button', { name: 'Принять' }))
      expect(cargoAccept.mock.calls).toEqual([[14, [{ fileId: 3, sourceRow: 1, count: 30 }, { fileId: 3, sourceRow: 2, count: 20 }]]])
      await waitFor(() => expect(badge(14)).toBe('Принято'))
      expect(cargoShipments).toHaveBeenCalledTimes(2)
      expect(numbers()).toEqual(['12', '15', '14', '13', '11', '10'])
      expect(address()).toBe('/marking/acceptance')
      expect(accept).not.toHaveBeenCalled()
    })

    it('«Отмена» — запроса нет, кнопка снова доступна; щелчок рядом с кнопкой накладную не открывает', async () => {
      const actor = await openCargo()
      await actor.click(acceptButton(14))
      await actor.click(dialog().getByRole('button', { name: 'Отмена' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(cargoAccept).not.toHaveBeenCalled()
      expect(cargoShipments).toHaveBeenCalledTimes(1)
      expect(acceptButton(14).disabled).toBe(false)

      await actor.click(acceptButton(14).closest('td') as HTMLElement)
      expect(address()).toBe('/marking/acceptance')
    })

    it('пока идёт запрос — все «Принять» недоступны, индикатор только у своей; 409 — ошибка видна, список перечитан, кнопки доступны', async () => {
      let fail = (_: Error) => {}
      cargoAccept.mockReturnValue(new Promise((_, rejectWith) => { fail = rejectWith }))
      const actor = await openCargo()
      await actor.click(acceptButton(14))
      await actor.click(dialog().getByRole('button', { name: 'Принять' }))
      await waitFor(() => expect([14, 12].map((id) => [acceptButton(id).disabled, acceptButton(id).getAttribute('aria-busy')])).toEqual([[true, 'true'], [true, null]]))

      // Клиент тем временем убрал строку: ждёт одна.
      cargoShipments.mockResolvedValue(cargoList().map((one) => one.id === 14 ? { ...one, codeCount: 40, items: one.items.slice(0, 2) } : one))
      fail(Object.assign(new Error('Накладную изменили'), { status: 409 }))
      expect((await screen.findByRole('alert')).textContent).toContain('Накладную изменили')
      await waitFor(() => expect(badge(14)).toBe('Ждёт приёмки: 1 из 2'))
      await waitFor(() => expect([14, 12].map((id) => acceptButton(id).disabled)).toEqual([false, false]))
      expect(cargoShipments).toHaveBeenCalledTimes(2)
    })
  })

  describe('открыть накладную', () => {
    it.each([
      ['ждёт строка второго заказа — он', 14, '/marking/3?bill=14'], ['ждёт целиком', 12, '/marking/1?bill=12'],
      ['первая строка отклонена — заказ с принятой', 10, '/marking/4?bill=10'],
    ])('%s: ссылка и щелчок по строке — заказ с ?bill=', async (_, id, href) => {
      const actor = await openCargo()
      expect(within(rowOf(id)).getByRole('link').getAttribute('href')).toBe(href)
      await actor.click(rowOf(id).querySelector('.mkl-client-col') as HTMLElement)
      expect(address()).toBe(href)
    })

    it('отклонённая — подробности на этой странице: клиент, причина, без кнопок решения и запроса строк; «Приёмка» — назад на ту же вкладку', async () => {
      const actor = await openCargo('/marking/acceptance?status=rejected')
      expect(within(rowOf(13)).getByRole('link').getAttribute('href')).toBe('/marking/acceptance?id=13&status=rejected')
      await actor.click(within(rowOf(13)).getByText('ТОО Алтын'))

      expect(address()).toBe('/marking/acceptance?id=13&status=rejected')
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Накладная № 13')
      expect(kind()).toBe('Клиент · ТОО Алтын')
      expect(within(details()).getByText(`Причина: «${REASON}».`)).toBeTruthy()
      expect(cells()).toEqual([['1', 'Товар 1', '64 кода', 'Отклонено']])
      expect(stage(1)).toEqual(['Отклонено', 'error', `Причина: «${REASON}»`])
      expect(within(details()).queryByRole('button')).toBeNull()
      expect(billRows).not.toHaveBeenCalled()
      expect(clientShipmentsApi.rows).not.toHaveBeenCalled()

      await actor.click(screen.getByRole('link', { name: 'Приёмка' }))
      expect(address()).toBe('/marking/acceptance?status=rejected')
      expect(numbers()).toEqual(['13'])
    })

    it('чужой ?id= — «Накладная не найдена»', async () => {
      await openCargo('/marking/acceptance?id=999')
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Накладная не найдена')
      expect(screen.queryByRole('region', { name: 'Передача' })).toBeNull()
      expect(screen.getByRole('link', { name: 'Приёмка' }).getAttribute('href')).toBe('/marking/acceptance')
    })
  })
})
