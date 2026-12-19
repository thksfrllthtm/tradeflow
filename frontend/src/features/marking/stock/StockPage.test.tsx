// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { ImporterStockRow, importerStockApi } from '../importerStockApi'
import { StockPage } from './StockPage'
import { stockSelection } from './stockSelection'
import { circulateSide } from './stockSide'

// Общее у «Складов» — на «Вводе в оборот» импортёра. Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('../importerStockApi', () => ({ importerStockApi: { stock: vi.fn(), circulate: vi.fn(), circulateByKey: vi.fn(), handOver: vi.fn(), handOverByKey: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const importer: User = { id: 21, name: 'Ли Импорт', email: 'importer@example.com', role: 'importer' }
const stock = vi.mocked(importerStockApi).stock

const LONG = '广州鞋业-2026冬季女鞋订单-最终版-客户确认(3).xlsx'
const NAMES: Record<number, [string, string]> = {
  1: ['Детская обувь, партия 1.xlsx', '2026-12-10T08:00:00Z'],
  2: ['Обувь осень, партия 3.xlsx', '2026-12-09T08:00:00Z'],
  3: ['999-202782销售单(1).xlsx', '2026-12-02T08:00:00Z'],
  4: [LONG, '2026-12-01T08:00:00Z'],
  5: ['Зима женская, дозаказ.xlsx', '2026-11-28T08:00:00Z'],
  6: ['999-202641销售单.xlsx', '2026-11-14T08:00:00Z'],
}
// stock — коды у импортёра (accepted), sent — в обороте (circulated), accepted — переданы клиенту (handed).
const row = (fileId: number, sourceRow: number, { stock = 0, sent = 0, accepted = 0 }: Partial<{ stock: number; sent: number; accepted: number }>): ImporterStockRow =>
  ({ fileId, sourceRow, fileName: NAMES[fileId][0], fileCreatedAt: NAMES[fileId][1], clientName: '', name: `Товар ${sourceRow}`, article: '', sizes: '', accepted: stock, circulated: sent, handed: accepted })
// У импортёра 469, в обороте 190, передано 781; сервер отдаёт файлы не по дате.
const rows = (): ImporterStockRow[] => [
  row(3, 1, { stock: 100, sent: 10, accepted: 65 }), row(3, 2, { stock: 25 }),
  row(1, 1, { stock: 200 }), row(1, 2, { stock: 40 }),
  row(2, 1, { stock: 40 }),
  row(4, 1, { stock: 64, accepted: 96 }),
  row(6, 1, { accepted: 620 }),
  row(5, 1, { sent: 180 }),
]

beforeEach(() => {
  vi.resetAllMocks()
  stockSelection.reset()
  window.history.replaceState(null, '', '/marking/importer-stock')
  stock.mockResolvedValue(rows())
})
afterEach(cleanup)

async function openStock() {
  const actor = userEvent.setup()
  render(<StockPage side={circulateSide} user={importer} onLogout={() => undefined} />)
  await screen.findByRole('region', { name: 'Файлы' })
  return actor
}

const readyTable = () => screen.getByRole('table', { name: 'Файлы, которые можно ввести в оборот' })
const doneTable = () => screen.getByRole('table', { name: 'Файлы, введённые в оборот полностью' })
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

describe('StockPage: состояния', () => {
  it('загрузка — заготовка и «Загружаем склад…», файлов ещё нет', async () => {
    stock.mockReturnValue(new Promise(() => {}))
    render(<StockPage side={circulateSide} user={importer} onLogout={() => undefined} />)

    expect(screen.getByRole('status').textContent).toBe('Загружаем склад…')
    expect(screen.getByRole('heading', { name: 'Ввод в оборот' })).toBeTruthy()
    expect(screen.getByText('Коды маркировки, принятые от логистики, которые можно ввести в оборот')).toBeTruthy()
    expect(screen.queryByRole('table', { name: /Файлы/ })).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('ошибка загрузки — «Не удалось загрузить склад» и «Повторить», а не пустой склад; повтор загружает снова', async () => {
    stock.mockRejectedValueOnce(new Error('сеть недоступна'))
    const actor = userEvent.setup()
    render(<StockPage side={circulateSide} user={importer} onLogout={() => undefined} />)

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Не удалось загрузить склад')
    expect(screen.queryByText(/Кодов пока нет/)).toBeNull()

    await actor.click(within(alert).getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('table', { name: 'Файлы, которые можно ввести в оборот' })).toBeTruthy()
    expect(stock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('StockPage: файлы', () => {
  it('две группы с числом файлов, внутри новые сверху', async () => {
    await openStock()

    expect(screen.getAllByRole('heading', { level: 2 }).map((head) => head.textContent)).toEqual(['Можно ввести в оборот', 'Введено в оборот полностью'])
    expect([...document.querySelectorAll('.stk-group-head span')].map((span) => span.textContent)).toEqual(['4 файла', '2 файла'])
    expect(names(readyTable())).toEqual([NAMES[1][0], NAMES[2][0], NAMES[3][0], LONG])
    expect(names(doneTable())).toEqual([NAMES[5][0], NAMES[6][0]])
  })

  it('пустая группа не показывается', async () => {
    stock.mockResolvedValue(rows().filter((one) => one.accepted > 0))
    await openStock()

    expect(screen.queryByRole('heading', { name: 'Введено в оборот полностью' })).toBeNull()
    expect(screen.queryByRole('table', { name: 'Файлы, введённые в оборот полностью' })).toBeNull()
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
      .toEqual(['У импортёра469можно ввести в оборот', 'В обороте190введены', 'Передано клиенту781у клиента'])
    const path = (name: string) => fileRow(name).querySelector('.stk-path') as HTMLElement
    expect([...path(NAMES[3][0]).querySelectorAll('.stk-stop-count')].map((stop) => stop.textContent)).toEqual(['125 у импортёра', '10 в обороте', '65 передано'])
    expect([...path(NAMES[1][0]).querySelectorAll('.stk-stop-count')].map((stop) => stop.textContent)).toEqual(['240 у импортёра'])
    expect(path(NAMES[1][0]).querySelectorAll('.stk-dot.empty')).toHaveLength(2)
    expect([...path(NAMES[1][0]).querySelectorAll('.sr-only')].map((text) => text.textContent)).toEqual(['0 в обороте', '0 передано'])
    expect([...path(NAMES[5][0]).querySelectorAll('.stk-stop-count')].map((stop) => stop.textContent)).toEqual(['180 в обороте'])
    // Записи «40 / 0 / 0» нигде нет.
    expect(document.body.textContent).not.toMatch(/\d+\s*\/\s*\d+/)
  })

  it('нулевой итог — полый кружок и серый 0', async () => {
    stock.mockResolvedValue([row(1, 1, { stock: 240 }), row(2, 1, { stock: 40 })])
    await openStock()

    const totals = document.querySelector('.stk-path.total') as HTMLElement
    expect([...totals.querySelectorAll('.stk-total-num')].map((num) => [num.textContent, num.className])).toEqual([
      ['280', 'stk-total-num'], ['0', 'stk-total-num zero'], ['0', 'stk-total-num zero']])
    expect(totals.querySelectorAll('.stk-dot.empty')).toHaveLength(2)
  })

  it('имя и «Выбрать строки» открывают файл склада; во второй группе — «Открыть»', async () => {
    const actor = await openStock()

    expect(within(fileRow(NAMES[2][0])).getByRole('link', { name: 'Выбрать строки' }).getAttribute('href')).toBe('/marking/importer-stock/2')
    expect(within(fileRow(NAMES[5][0])).getByRole('link', { name: 'Открыть' }).getAttribute('href')).toBe('/marking/importer-stock/5')
    expect(within(doneTable()).queryByRole('link', { name: 'Выбрать строки' })).toBeNull()

    await actor.click(screen.getByRole('link', { name: NAMES[2][0] }))
    expect(window.location.pathname).toBe('/marking/importer-stock/2')
  })
})

describe('StockPage: поиск', () => {
  it('по имени файла без учёта регистра; итоги не меняются, «Отметить все» — по найденным, пустая группа скрыта', async () => {
    const actor = await openStock()
    await actor.type(screen.getByRole('searchbox', { name: 'Найти по файлу или клиенту' }), 'ОСЕНЬ')

    expect(names(readyTable())).toEqual([NAMES[2][0]])
    expect(screen.queryByRole('table', { name: 'Файлы, введённые в оборот полностью' })).toBeNull()
    expect(document.querySelector('.stk-group-head span')?.textContent).toBe('1 файл')
    expect(checkAll().labels?.[0].textContent).toBe('Отметить все, 40 кодов')
    expect(document.querySelector('.stk-total-num')?.textContent).toBe('469')
  })

  it('ничего не нашлось — «Файл «…» не найден» и «Очистить поиск» (возвращает список и фокус в поле)', async () => {
    const actor = await openStock()
    const search = screen.getByRole('searchbox', { name: 'Найти по файлу или клиенту' })
    await actor.type(search, 'весна')

    expect(screen.getByText('По запросу «весна» файлов нет')).toBeTruthy()
    expect(screen.getByText('Ищите по имени Excel-файла или клиента.')).toBeTruthy()
    expect(screen.queryByRole('table', { name: /Файлы/ })).toBeNull()
    expect(document.querySelector('.stk-total-num')?.textContent).toBe('469')

    await actor.click(within(document.querySelector('.stk-search-empty') as HTMLElement).getByRole('button', { name: 'Очистить поиск' }))
    expect(names(readyTable())).toHaveLength(4)
    expect(document.activeElement).toBe(search)
  })

  it('«Отметить все» при поиске — только найденные файлы', async () => {
    const actor = await openStock()
    const search = screen.getByRole('searchbox', { name: 'Найти по файлу или клиенту' })
    await actor.type(search, 'обувь')
    await actor.click(checkAll())
    await actor.clear(search)

    expect([fileBox(NAMES[1][0]).checked, fileBox(NAMES[2][0]).checked, fileBox(NAMES[3][0]).checked, fileBox(LONG).checked]).toEqual([true, true, false, false])
  })
})

describe('StockPage: выбор', () => {
  it('галочки только у файлов «Можно ввести в оборот» и общая «Отметить все, N кодов»', async () => {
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

    // Пока импортёр был в другом месте, коды строки 3:1 частично ушли, а 3:2 — целиком.
    stock.mockResolvedValue(rows().map((one) => one.fileId === 3 ? { ...one, accepted: one.sourceRow === 1 ? 30 : 0 } : one))
    await openStock()

    expect(stockSelection.get()).toEqual({ '3:1': '30' })
    expect(sub(NAMES[3][0])).toContain('Выбран целиком, 30 кодов')
  })
})

describe('StockPage: подпись файла', () => {
  it('подпись файла: дата, число строк отдельным элементом рядом с подписью выбора (прячется целиком)', async () => {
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
    // Подпись выбора — в той же строке, что и число строк.
    expect(line.querySelector('.stk-file-line > .stk-picked')?.textContent).toBe('Выбран целиком, 64 кода')
    expect([...line.children].map((one) => one.className)).toEqual(['stk-file-meta', 'stk-file-line'])
  })
})
