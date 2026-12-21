// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { importerShipmentsApi } from '../importerShipmentsApi'
import { ImporterOperation, ImporterStockRow, importerStockApi } from '../importerStockApi'
import { shipmentsApi } from '../shipmentsApi'
import { StockFilePage } from './StockFilePage'
import { StockPage } from './StockPage'
import { stockSelection } from './stockSelection'
import { StockSide, circulateSide, handoverSide } from './stockSide'

// Сеть подменена; шапка с курсами валют не нужна — заглушка. Передачи клиента и карго импортёру не нужны — не вызываются.
vi.mock('../importerStockApi', () => ({ importerStockApi: { stock: vi.fn(), circulate: vi.fn(), circulateByKey: vi.fn(), handOver: vi.fn(), handOverByKey: vi.fn() } }))
vi.mock('../importerShipmentsApi', () => ({ importerShipmentsApi: { stock: vi.fn(), shipments: vi.fn(), importers: vi.fn(), send: vi.fn(), byKey: vi.fn() } }))
vi.mock('../shipmentsApi', () => ({ shipmentsApi: { stock: vi.fn(), shipments: vi.fn(), cargos: vi.fn(), send: vi.fn(), byKey: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const importer: User = { id: 21, name: 'Ли Импорт', email: 'importer@example.com', role: 'importer' }
const api = vi.mocked(importerStockApi)

const FILES: Record<number, [string, string, string]> = {
  1: ['Детская обувь, партия 1.xlsx', '2026-12-10T08:00:00Z', 'ИП Сёмин'],
  2: ['Обувь осень, партия 3.xlsx', '2026-12-09T08:00:00Z', 'ТОО Арман'],
  3: ['Зима женская.xlsx', '2026-12-01T08:00:00Z', 'ИП Сёмин'],
  4: ['Весна.xlsx', '2026-11-30T08:00:00Z', 'ТОО Арман'],
}
const row = (fileId: number, sourceRow: number, counts: Partial<Pick<ImporterStockRow, 'accepted' | 'circulated' | 'handed'>>): ImporterStockRow => ({
  fileId, sourceRow, fileName: FILES[fileId][0], fileCreatedAt: FILES[fileId][1], clientName: FILES[fileId][2], name: `Товар ${sourceRow}`, article: `A-${sourceRow}`,
  sizes: `36-${40 + sourceRow}`, accepted: 0, circulated: 0, handed: 0, ...counts,
})
// У импортёра 235, в обороте 70, передано 90; файл 4 и строка 1:2 — только у импортёра (на «Передаче клиенту» их нет).
const rows = (): ImporterStockRow[] => [
  row(1, 1, { accepted: 200, circulated: 40, handed: 10 }), row(1, 2, { accepted: 20 }),
  row(2, 1, { circulated: 30, handed: 30 }),
  row(3, 1, { handed: 50 }),
  row(4, 1, { accepted: 15 }),
]
const operation = (kind: ImporterOperation['kind'], items: [number, number, number][]): ImporterOperation => ({
  id: 5, kind, codeCount: items.reduce((sum, [, , count]) => sum + count, 0), createdAt: '2026-12-15T08:00:00Z',
  items: items.map(([fileId, sourceRow, count]) => ({ fileId, fileName: FILES[fileId][0], sourceRow, name: `Товар ${sourceRow}`, article: '', sizes: '', count })),
})

beforeEach(() => {
  vi.resetAllMocks()
  stockSelection.reset()
  api.stock.mockResolvedValue(rows())
  api.circulateByKey.mockResolvedValue(null)
  api.handOverByKey.mockResolvedValue(null)
})
afterEach(cleanup)

async function open(side: StockSide) {
  const actor = userEvent.setup()
  const view = render(<StockPage side={side} user={importer} onLogout={() => undefined} />)
  await screen.findByRole('region', { name: 'Файлы' })
  return { actor, view }
}

const names = (label: string) => within(screen.getByRole('table', { name: label })).getAllByRole('rowheader').map((cell) => cell.querySelector('.stk-file-name')?.textContent)
const fileRow = (fileId: number) => screen.getByRole('link', { name: FILES[fileId][0] }).closest('tr') as HTMLTableRowElement
const counts = (element: Element) => [...element.querySelectorAll('.stk-stop-count')].map((stop) => stop.textContent)
const totals = () => [...(document.querySelector('.stk-path.total') as HTMLElement).querySelectorAll('.stk-stop')].map((stop) => stop.textContent)
const fileBox = (fileId: number) => screen.getByRole('checkbox', { name: `Отметить файл ${FILES[fileId][0]}` })
const dialog = () => screen.getByRole('dialog')
// Ни передач клиента, ни передач карго, ни списка получателей.
function noOtherApi() {
  for (const fn of [...Object.values(vi.mocked(shipmentsApi)), ...Object.values(vi.mocked(importerShipmentsApi))]) expect(fn).not.toHaveBeenCalled()
}

describe('«Ввод в оборот»', () => {
  const bar = () => screen.getByRole('region', { name: 'Ввод в оборот' })

  it('склад импортёра: путь «У импортёра → Введено в оборот → У клиента», у файла — клиент; группы по кодам у импортёра; колонки «Передачи» нет', async () => {
    await open(circulateSide)

    expect(screen.getByRole('heading', { level: 1, name: 'Ввод в оборот' })).toBeTruthy()
    expect(totals()).toEqual(['У импортёра235можно ввести в оборот', 'Введено в оборот70введены', 'У клиента90переданы'])
    expect(counts(fileRow(1))).toEqual(['220 у импортёра', '40 введено', '10 у клиента'])
    expect(fileRow(1).querySelector('.stk-file-client')?.textContent).toBe('ИП Сёмин')
    expect(fileRow(2).querySelector('.stk-file-client')?.textContent).toBe('ТОО Арман')
    expect(screen.getByRole('heading', { name: 'Можно ввести в оборот' })).toBeTruthy()
    expect(names('Файлы, которые можно ввести в оборот')).toEqual([FILES[1][0], FILES[4][0]])
    expect(names('Файлы, введённые в оборот полностью')).toEqual([FILES[2][0], FILES[3][0]])
    expect(screen.getByRole('link', { name: FILES[1][0] }).getAttribute('href')).toBe('/marking/importer-stock/1')
    expect(screen.queryByRole('region', { name: 'Передачи' })).toBeNull()
    noOtherApi()
  })

  it('поиск — по файлу и по клиенту', async () => {
    const { actor } = await open(circulateSide)
    await actor.type(screen.getByRole('searchbox', { name: 'Найти по файлу или клиенту' }), 'арман')

    expect(names('Файлы, которые можно ввести в оборот')).toEqual([FILES[4][0]])
    expect(names('Файлы, введённые в оборот полностью')).toEqual([FILES[2][0]])
  })

  it('без шага получателя: отмеченный файл — «Ввести в оборот N кодов», окно без получателя, запрос — circulate с позициями и ключом; итог без ссылки на передачу', async () => {
    api.circulate.mockResolvedValue(operation('circulate', [[1, 1, 200], [1, 2, 20]]))
    const { actor } = await open(circulateSide)
    expect(within(bar()).getAllByRole('listitem').map((step) => step.textContent)).toEqual(['1Отметьте файлыили откройте файл и выберите отдельные строки', '2Введите в оборот'])

    await actor.click(fileBox(1))
    expect(within(bar()).getAllByRole('listitem')).toHaveLength(2)
    expect(within(bar()).queryByRole('button', { name: /^Импортёр:|^Логистика:/ })).toBeNull()
    await actor.click(within(bar()).getByRole('button', { name: 'Ввести в оборот 220 кодов' }))
    expect(within(dialog()).getByRole('heading', { name: 'Ввести в оборот 220 кодов из 1 файла?' })).toBeTruthy()
    expect(within(dialog()).getByText('Отменить ввод в оборот нельзя.')).toBeTruthy()
    expect(within(dialog()).queryByText(/Коды уйдут клиентам/)).toBeNull()

    await actor.click(within(dialog()).getByRole('button', { name: 'Ввести в оборот 220 кодов' }))
    expect(api.circulate).toHaveBeenCalledTimes(1)
    expect(api.circulate.mock.calls[0][0]).toEqual([{ fileId: 1, sourceRow: 1, count: 200 }, { fileId: 1, sourceRow: 2, count: 20 }])
    expect(api.circulate.mock.calls[0][1]).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
    expect(api.handOver).not.toHaveBeenCalled()
    const status = within(bar()).getByRole('status')
    expect(status.textContent).toBe('220 кодов введены в оборот')
    expect(within(status).queryByRole('link')).toBeNull()
    noOtherApi()
  })

  it('ответ потерян — перед новым запросом операция ищется circulateByKey; найдена — это итог, второго запроса нет', async () => {
    api.circulate.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    stockSelection.add([{ fileId: 4, sourceRow: 1, count: 15 }])
    const { actor } = await open(circulateSide)
    await actor.click(within(bar()).getByRole('button', { name: 'Ввести в оборот 15 кодов' }))
    await actor.click(within(dialog()).getByRole('button', { name: 'Ввести в оборот 15 кодов' }))
    expect(within(dialog()).getByRole('alert').textContent).toBe('Не удалось ввести в оборот. Проверьте связь и попробуйте снова.')
    const key = api.circulate.mock.calls[0][1]

    // Проверить прошлый ввод не удалось — второго запроса нет.
    api.circulateByKey.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await actor.click(within(dialog()).getByRole('button', { name: 'Ввести в оборот 15 кодов' }))
    expect(within(dialog()).getByRole('alert').textContent).toBe('Не удалось проверить, прошёл ли прошлый ввод в оборот. Проверьте связь и попробуйте снова.')
    expect(api.circulate).toHaveBeenCalledTimes(1)

    api.circulateByKey.mockResolvedValue(operation('circulate', [[4, 1, 15]]))
    await actor.click(within(dialog()).getByRole('button', { name: 'Ввести в оборот 15 кодов' }))
    expect(api.circulateByKey).toHaveBeenCalledWith(key)
    expect(api.handOverByKey).not.toHaveBeenCalled()
    expect(api.circulate).toHaveBeenCalledTimes(1)
    expect(within(bar()).getByRole('status').textContent).toBe('15 кодов введены в оборот')
  })

  it('склад пуст — «Кодов пока нет» и путь в «От карго»', async () => {
    api.stock.mockResolvedValue([])
    render(<StockPage side={circulateSide} user={importer} onLogout={() => undefined} />)

    expect(await screen.findByRole('heading', { name: 'Кодов пока нет' })).toBeTruthy()
    expect(screen.getByText('Примите передачи логистики в разделе «От логистики»')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Открыть «От логистики»' }).getAttribute('href')).toBe('/marking/importer-shipments')
    noOtherApi()
  })

  it('файл: строки со склада импортёра, «← Ввод в оборот», столбец «В оборот»; строка без кодов у импортёра — «всё в обороте»', async () => {
    api.stock.mockResolvedValue([...rows(), row(1, 3, { circulated: 5 })])
    render(<StockFilePage side={circulateSide} user={importer} fileId={1} onLogout={() => undefined} />)
    const table = await screen.findByRole('table', { name: 'Строки файла' })

    expect(screen.getByRole('link', { name: 'Ввод в оборот' }).getAttribute('href')).toBe('/marking/importer-stock')
    expect(document.querySelector('.stk-file-title-meta')?.textContent).toBe('ИП Сёмин, 10.12.2026, 3 строки')
    expect(within(table).getAllByRole('columnheader').map((head) => head.textContent))
      .toEqual(['Выбор', '№', 'Товар', 'Размерный ряд', 'У импортёраВведено в оборотУ клиента', 'В оборот'])
    expect(within(table).getByText('всё в обороте')).toBeTruthy()
    noOtherApi()
  })
})

describe('«Передача клиенту»', () => {
  const bar = () => screen.getByRole('region', { name: 'Передача клиенту' })

  it('только файлы с кодами в обороте или переданными, итоги и число строк — по всему складу, как на «Вводе в оборот»; тот же путь, у файла — клиент; группы по кодам в обороте; колонки «Передачи» нет', async () => {
    await open(handoverSide)

    expect(screen.getByRole('heading', { level: 1, name: 'Передача клиенту' })).toBeTruthy()
    expect(totals()).toEqual(['У импортёра235не в обороте', 'Введено в оборот70можно передать', 'У клиента90переданы'])
    // Строка 1:2 — только у импортёра: в счёт пути и строк файла входит.
    expect(counts(fileRow(1))).toEqual(['220 у импортёра', '40 введено', '10 у клиента'])
    expect(fileRow(1).querySelector('.stk-file-rows')?.textContent).toBe(', 2 строки')
    expect(fileRow(2).querySelector('.stk-file-client')?.textContent).toBe('ТОО Арман')
    expect(names('Файлы, которые можно передать')).toEqual([FILES[1][0], FILES[2][0]])
    expect(names('Файлы, переданные клиенту')).toEqual([FILES[3][0]])
    expect(screen.queryByRole('link', { name: FILES[4][0] })).toBeNull()
    expect(screen.getByRole('link', { name: FILES[2][0] }).getAttribute('href')).toBe('/marking/importer-handover/2')
    expect(screen.queryByRole('region', { name: 'Передачи' })).toBeNull()
    noOtherApi()
  })

  it('группы файлов: «Можно передать» и «У клиента»; старых названий этапов («Передано клиенту», «В обороте») на странице нет', async () => {
    await open(handoverSide)

    expect([...document.querySelectorAll('.stk-group-head h2')].map((head) => head.textContent)).toEqual(['Можно передать', 'У клиента'])
    for (const old of ['Передано клиенту', 'В обороте', 'Введены в оборот']) expect(document.body.textContent).not.toContain(old)
  })

  it('заказы двух клиентов: в окне — каким клиентам уйдут коды; запрос — handOver с позициями; итог «переданы клиентам»', async () => {
    api.handOver.mockResolvedValue(operation('handover', [[1, 1, 40], [2, 1, 30]]))
    const { actor } = await open(handoverSide)
    await actor.click(fileBox(1))
    await actor.click(fileBox(2))
    expect(within(bar()).getAllByRole('listitem')).toHaveLength(2)

    await actor.click(within(bar()).getByRole('button', { name: 'Передать клиенту 70 кодов' }))
    expect(within(dialog()).getByRole('heading', { name: 'Передать клиенту 70 кодов из 2 файлов?' })).toBeTruthy()
    expect(within(dialog()).getByText('Коды уйдут клиентам: ИП Сёмин, ТОО Арман')).toBeTruthy()
    expect(within(dialog()).getByText('Отменить передачу нельзя: коды сразу переходят клиенту.')).toBeTruthy()

    await actor.click(within(dialog()).getByRole('button', { name: 'Передать клиенту 70 кодов' }))
    expect(api.handOver).toHaveBeenCalledTimes(1)
    expect(api.handOver.mock.calls[0][0]).toEqual([{ fileId: 1, sourceRow: 1, count: 40 }, { fileId: 2, sourceRow: 1, count: 30 }])
    expect(api.circulate).not.toHaveBeenCalled()
    expect(within(bar()).getByRole('status').textContent).toBe('70 кодов переданы клиентам')
    noOtherApi()
  })

  it('один клиент: списка клиентов в окне нет, итог «передан клиенту»; часть кодов строки — со страницы файла', async () => {
    api.handOver.mockResolvedValue(operation('handover', [[1, 1, 1]]))
    const actor = userEvent.setup()
    render(<StockFilePage side={handoverSide} user={importer} fileId={1} onLogout={() => undefined} />)
    const table = await screen.findByRole('table', { name: 'Строки файла' })
    // В таблице — только строка с кодами в обороте, путь и число строк в заголовке — по всем строкам файла.
    expect(within(table).getAllByRole('row')).toHaveLength(2)
    expect(document.querySelector('.stk-file-title-meta')?.textContent).toBe('ИП Сёмин, 10.12.2026, 2 строки')
    expect(counts(document.querySelector('.stk-path.head') as HTMLElement)).toEqual(['220 у импортёра', '40 введено', '10 у клиента'])
    expect(within(table).getAllByRole('columnheader').at(-1)?.textContent).toBe('Передать')
    expect(screen.getByRole('link', { name: 'Передача клиенту' }).getAttribute('href')).toBe('/marking/importer-handover')

    await actor.click(within(table).getByRole('checkbox', { name: /^Отметить строку 1/ }))
    const count = within(table).getByRole('textbox', { name: 'Сколько кодов передать клиенту: Товар 1 A-1' })
    await actor.clear(count)
    await actor.type(count, '1')
    await actor.click(within(bar()).getByRole('button', { name: 'Передать клиенту 1 код' }))
    expect(within(dialog()).queryByText(/Коды уйдут клиентам/)).toBeNull()

    await actor.click(within(dialog()).getByRole('button', { name: 'Передать клиенту 1 код' }))
    expect(api.handOver.mock.calls[0][0]).toEqual([{ fileId: 1, sourceRow: 1, count: 1 }])
    expect(within(bar()).getByRole('status').textContent).toBe('1 код передан клиенту')
  })

  it('ответ потерян — проверка handOverByKey', async () => {
    api.handOver.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    stockSelection.add([{ fileId: 2, sourceRow: 1, count: 30 }])
    const { actor } = await open(handoverSide)
    await actor.click(within(bar()).getByRole('button', { name: 'Передать клиенту 30 кодов' }))
    await actor.click(within(dialog()).getByRole('button', { name: 'Передать клиенту 30 кодов' }))
    const key = api.handOver.mock.calls[0][1]

    api.handOverByKey.mockResolvedValue(operation('handover', [[2, 1, 30]]))
    await actor.click(within(dialog()).getByRole('button', { name: 'Передать клиенту 30 кодов' }))
    expect(api.handOverByKey).toHaveBeenCalledWith(key)
    expect(api.circulateByKey).not.toHaveBeenCalled()
    expect(api.handOver).toHaveBeenCalledTimes(1)
    expect(within(bar()).getByRole('status').textContent).toBe('30 кодов переданы клиенту')
  })

  it('кодов в обороте нет — «Нет кодов в обороте» и путь в «Ввод в оборот»', async () => {
    api.stock.mockResolvedValue([row(4, 1, { accepted: 15 })])
    render(<StockPage side={handoverSide} user={importer} onLogout={() => undefined} />)

    expect(await screen.findByRole('heading', { name: 'Нет кодов в обороте' })).toBeTruthy()
    expect(screen.getByText('Введите коды в оборот в разделе «Ввод в оборот»')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Открыть «Ввод в оборот»' }).getAttribute('href')).toBe('/marking/importer-stock')
  })
})

describe('выбор у каждой страницы импортёра свой', () => {
  it('отмеченное на «Вводе в оборот» не попадает на «Передачу клиенту» и возвращается, когда «Ввод в оборот» открыт снова', async () => {
    const first = await open(circulateSide)
    await first.actor.click(fileBox(1))
    first.view.unmount()

    const second = await open(handoverSide)
    expect((fileBox(1) as HTMLInputElement).checked).toBe(false)
    expect(within(screen.getByRole('region', { name: 'Передача клиенту' })).queryByRole('button', { name: /^Передать клиенту/ })).toBeNull()
    second.view.unmount()

    await open(circulateSide)
    expect((fileBox(1) as HTMLInputElement).checked).toBe(true)
    expect(within(screen.getByRole('region', { name: 'Ввод в оборот' })).getByRole('button', { name: 'Ввести в оборот 220 кодов' })).toBeTruthy()
  })
})

describe('подписи импортёра — без склада и передач', () => {
  it('страница файла: «Отметить все строки», больше доступного — «У вас только N не в обороте» и «В обороте только N»', async () => {
    const actor = userEvent.setup()
    const first = render(<StockFilePage side={circulateSide} user={importer} fileId={1} onLogout={() => undefined} />)
    let table = await screen.findByRole('table', { name: 'Строки файла' })
    expect(screen.getByText('Отметить все строки, 220 кодов')).toBeTruthy()
    await actor.click(within(table).getByRole('checkbox', { name: /^Отметить строку 1/ }))
    let count = within(table).getByRole('textbox', { name: 'Сколько кодов ввести в оборот: Товар 1 A-1' })
    await actor.clear(count)
    await actor.type(count, '999')
    expect(within(table).getByText('У вас только 200 не в обороте')).toBeTruthy()
    first.unmount()

    render(<StockFilePage side={handoverSide} user={importer} fileId={1} onLogout={() => undefined} />)
    table = await screen.findByRole('table', { name: 'Строки файла' })
    expect(screen.getByText('Отметить все строки, 40 кодов')).toBeTruthy()
    await actor.click(within(table).getByRole('checkbox', { name: /^Отметить строку 1/ }))
    count = within(table).getByRole('textbox', { name: 'Сколько кодов передать клиенту: Товар 1 A-1' })
    await actor.clear(count)
    await actor.type(count, '41')
    expect(within(table).getByText('В обороте только 40')).toBeTruthy()
  })

  it('файл без строк для страницы — «нет кодов для ввода в оборот» / «нет кодов в обороте» и «Вернуться к списку»', async () => {
    const first = render(<StockFilePage side={circulateSide} user={importer} fileId={9} onLogout={() => undefined} />)
    expect(await screen.findByText('В этом файле нет кодов для ввода в оборот.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Вернуться к списку' }).getAttribute('href')).toBe('/marking/importer-stock')
    first.unmount()

    // Файл 4 — только у импортёра: на «Передаче клиенту» его строк нет.
    render(<StockFilePage side={handoverSide} user={importer} fileId={4} onLogout={() => undefined} />)
    expect(await screen.findByText('В этом файле нет кодов в обороте.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Вернуться к списку' }).getAttribute('href')).toBe('/marking/importer-handover')
  })

  it('кодов меньше выбранного (409) — заголовок окна по стороне', async () => {
    api.handOver.mockRejectedValue(Object.assign(new Error('мало'), { status: 409, short: [{ fileId: 1, sourceRow: 1, stock: 25 }] }))
    stockSelection.add([{ fileId: 1, sourceRow: 1, count: 40 }])
    const { actor } = await open(handoverSide)
    const bar = screen.getByRole('region', { name: 'Передача клиенту' })
    await actor.click(within(bar).getByRole('button', { name: 'Передать клиенту 40 кодов' }))
    await actor.click(within(dialog()).getByRole('button', { name: 'Передать клиенту 40 кодов' }))
    expect(within(dialog()).getByRole('heading', { name: 'В обороте меньше кодов, чем вы выбрали' })).toBeTruthy()
  })
})

// Ответ на запрос, который придёт, когда скажет тест.
function later<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

describe('ответ приходит, когда открыта уже другая страница импортёра', () => {
  // «Ввести в оборот» файл 1 (220 кодов) — не дождавшись ответа, переход на «Передачу клиенту» и отметка там файла 2.
  async function leaveWhileSending() {
    const pending = later<ImporterOperation>()
    api.circulate.mockReturnValueOnce(pending.promise)
    const first = await open(circulateSide)
    await first.actor.click(fileBox(1))
    await first.actor.click(within(screen.getByRole('region', { name: 'Ввод в оборот' })).getByRole('button', { name: 'Ввести в оборот 220 кодов' }))
    await first.actor.click(within(dialog()).getByRole('button', { name: 'Ввести в оборот 220 кодов' }))
    expect(api.circulate).toHaveBeenCalledTimes(1)
    first.view.unmount()

    const second = await open(handoverSide)
    await second.actor.click(fileBox(2))
    return { pending, second }
  }
  const settle = (action: () => void) => act(async () => { action(); await new Promise((done) => setTimeout(done, 0)) })
  const handoverButton = () => within(screen.getByRole('region', { name: 'Передача клиенту' })).getByRole('button', { name: 'Передать клиенту 30 кодов' })

  it('успех: выбор «Передачи клиенту» цел, выбор «Ввода в оборот» очищен', async () => {
    const { pending, second } = await leaveWhileSending()
    await settle(() => pending.resolve(operation('circulate', [[1, 1, 200], [1, 2, 20]])))

    expect((fileBox(2) as HTMLInputElement).checked).toBe(true)
    expect(handoverButton()).toBeTruthy()
    second.view.unmount()

    await open(circulateSide)
    expect((fileBox(1) as HTMLInputElement).checked).toBe(false)
    expect(within(screen.getByRole('region', { name: 'Ввод в оборот' })).queryByRole('button', { name: /^Ввести в оборот \d/ })).toBeNull()
  })

  it('нехватка (409): выбор «Передачи клиенту» цел, уменьшен выбор «Ввода в оборот»', async () => {
    const { pending, second } = await leaveWhileSending()
    await settle(() => pending.reject(Object.assign(new Error('мало'), { status: 409, short: [{ fileId: 1, sourceRow: 1, stock: 5 }] })))

    expect((fileBox(2) as HTMLInputElement).checked).toBe(true)
    expect(handoverButton()).toBeTruthy()
    second.view.unmount()

    await open(circulateSide)
    expect(within(screen.getByRole('region', { name: 'Ввод в оборот' })).getByRole('button', { name: 'Ввести в оборот 25 кодов' })).toBeTruthy()
  })

  it('сбой сети: выбор «Передачи клиенту» цел и уходит без проверки; потерянный ответ помечен у «Ввода в оборот» — проверяется, когда он открыт снова', async () => {
    const { pending, second } = await leaveWhileSending()
    const key = api.circulate.mock.calls[0][1]
    await settle(() => pending.reject(new TypeError('Failed to fetch')))

    expect((fileBox(2) as HTMLInputElement).checked).toBe(true)
    api.handOver.mockResolvedValue(operation('handover', [[2, 1, 30]]))
    await second.actor.click(handoverButton())
    await second.actor.click(within(dialog()).getByRole('button', { name: 'Передать клиенту 30 кодов' }))
    expect(api.handOver).toHaveBeenCalledTimes(1)
    expect(api.handOverByKey).not.toHaveBeenCalled()
    expect(api.circulateByKey).not.toHaveBeenCalled()
    second.view.unmount()

    await open(circulateSide)
    expect(api.circulateByKey).toHaveBeenCalledWith(key)
    expect(within(screen.getByRole('region', { name: 'Ввод в оборот' })).getByRole('button', { name: 'Ввести в оборот 220 кодов' })).toBeTruthy()
  })
})
