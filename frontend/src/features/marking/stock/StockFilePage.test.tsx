// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { CargoStockRow, ImporterShipment, importerShipmentsApi } from '../importerShipmentsApi'
import { StockFilePage } from './StockFilePage'
import { StockPage } from './StockPage'
import { stockSelection } from './stockSelection'
import { cargoSide } from './stockSide'

// Общее у файла склада — на складе карго (у клиента склада нет). Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('../importerShipmentsApi', () => ({ importerShipmentsApi: { stock: vi.fn(), shipments: vi.fn(), importers: vi.fn(), send: vi.fn(), byKey: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const cargoUser: User = { id: 5, name: 'Урумчи Логистик', email: 'cargo@example.com', role: 'cargo' }
const importer = vi.mocked(importerShipmentsApi)
const stock = importer.stock
const shipments = importer.shipments

const FILE = '999-202782销售单(1).xlsx'
const GOODS: Record<number, [string, string]> = {
  2: ['Туфли, серый', '12F2-2-1105'], 3: ['Туфли, чёрный', '12F2-2-1106'], 4: ['Ботинки, чёрный', '88A-517'],
  5: ['Ботинки, коричневый', '88A-519'], 6: ['Сандалии', 'SD-1'], 7: ['Сапоги, бежевый', '610-5'],
}
// stock — коды у карго (atCargo).
const row = (fileId: number, sourceRow: number, { stock = 0, ...counts }: Partial<{ stock: number; sent: number; accepted: number }>): CargoStockRow => ({
  fileId, sourceRow, fileName: fileId === 3 ? FILE : 'другой.xlsx', fileCreatedAt: fileId === 3 ? '2026-12-02T08:00:00Z' : '2026-12-01T08:00:00Z',
  clientName: fileId === 3 ? 'ИП Сёмин' : 'ТОО Арман', name: GOODS[sourceRow]?.[0] ?? 'Другое', article: GOODS[sourceRow]?.[1] ?? '', sizes: '36-1, 37-2',
  atCargo: stock, sent: 0, accepted: 0, ...counts,
})
// Строки 6 заказа на складе нет (№ — по порядку строк на складе); у строки 5 всё у импортёра; в другом файле — своя строка.
const rows = (): CargoStockRow[] => [
  row(1, 1, { stock: 40 }),
  row(3, 2, { stock: 5 }), row(3, 3, { stock: 25, sent: 10, accepted: 15 }), row(3, 4, { stock: 24 }), row(3, 5, { accepted: 24 }), row(3, 7, { stock: 16 }),
]

beforeEach(() => {
  vi.resetAllMocks()
  stockSelection.reset()
  window.history.replaceState(null, '', '/marking/cargo-stock/3')
  stock.mockResolvedValue(rows())
  shipments.mockResolvedValue([])
  // Полоса отправки загружает список импортёров.
  importer.importers.mockResolvedValue([{ id: 21, name: 'Ли Импорт' }, { id: 22, name: 'Хан Импорт' }])
})
afterEach(cleanup)

async function openFile() {
  const actor = userEvent.setup()
  render(<StockFilePage side={cargoSide} user={cargoUser} fileId={3} onLogout={() => undefined} />)
  await screen.findByRole('table', { name: 'Строки файла' })
  return actor
}

const table = () => screen.getByRole('table', { name: 'Строки файла' })
const box = (no: number, sourceRow: number) => screen.getByRole('checkbox', { name: `Отметить строку ${no}: ${GOODS[sourceRow].join(' ')}` }) as HTMLInputElement
const field = (sourceRow: number) => screen.getByRole('textbox', { name: `Сколько кодов отправить: ${GOODS[sourceRow].join(' ')}` }) as HTMLInputElement
const queryField = (sourceRow: number) => screen.queryByRole('textbox', { name: `Сколько кодов отправить: ${GOODS[sourceRow].join(' ')}` })
const rowOf = (sourceRow: number) => within(table()).getByText(GOODS[sourceRow][0]).closest('tr') as HTMLTableRowElement
const checkAll = () => screen.getByRole('checkbox', { name: /^Отметить (все строки на складе|найденные)/ }) as HTMLInputElement
const search = () => screen.getByRole('searchbox', { name: 'Найти по наименованию или артикулу' })

describe('StockFilePage: таблица', () => {
  it('шапка: «← Склад», имя файла с подсказкой, клиент, дата и число строк, путь кодов файла', async () => {
    await openFile()

    expect(screen.getByRole('link', { name: 'Склад' }).getAttribute('href')).toBe('/marking/cargo-stock')
    expect(screen.getByRole('heading', { level: 1, name: FILE }).getAttribute('title')).toBe(FILE)
    expect(document.querySelector('.stk-file-title-meta')?.textContent).toBe('ИП Сёмин, 02.12.2026, 5 строк')
    expect([...document.querySelectorAll('.stk-path.head .stk-stop-count')].map((stop) => stop.textContent)).toEqual(['70 у логистики', '10 ждут', '39 у импортёра'])
  })

  it('нулевая остановка в шапке — полый кружок без числа', async () => {
    stock.mockResolvedValue([row(3, 2, { stock: 5 })])
    await openFile()

    const head = document.querySelector('.stk-path.head') as HTMLElement
    expect([...head.querySelectorAll('.stk-stop-count')].map((stop) => stop.textContent)).toEqual(['5 у логистики'])
    expect(head.querySelectorAll('.stk-dot.empty')).toHaveLength(2)
  })

  it('только строки со склада, в порядке склада; № — по порядку строк файла на складе; товар — наименование и артикул', async () => {
    await openFile()

    const body = [...table().querySelectorAll('tbody tr')]
    expect(body.map((tr) => tr.querySelector('.stk-pin-no')?.textContent)).toEqual(['1', '2', '3', '4', '5'])
    expect(within(table()).queryByText('Сандалии')).toBeNull()
    expect([...rowOf(3).querySelectorAll('.stk-pin-item span')].map((span) => span.textContent)).toEqual(['Туфли, чёрный', '12F2-2-1106'])
    expect([...rowOf(3).querySelectorAll('td:not(.stk-pin)')].map((td) => td.textContent)).toEqual(['36-1, 37-2'])
    expect([...rowOf(3).querySelectorAll('.stk-pin-path .stk-stop-count')].map((stop) => stop.textContent)).toEqual(['25 у логистики', '10 ждут', '15 у импортёра'])
    expect(within(table()).queryByText('Другое')).toBeNull()
  })

  it('строка без остатка: нет галочки, «нет на складе»; невыбранная с остатком — «Отправить» пустая', async () => {
    await openFile()

    expect(rowOf(5).querySelector('input')).toBeNull()
    expect(rowOf(5).querySelector('.stk-pin-send')?.textContent).toBe('нет на складе')
    expect(rowOf(2).querySelector('.stk-pin-send')?.textContent).toBe('')
  })
})

describe('StockFilePage: выбор и количество', () => {
  it('галочка — весь остаток в поле и «из N», строка подсвечена; снять — строка уходит из выбора', async () => {
    const actor = await openFile()

    await actor.click(box(2, 3))
    expect([field(3).value, rowOf(3).className]).toEqual(['25', 'stk-on'])
    expect(rowOf(3).querySelector('.stk-of')?.textContent).toBe('из 25')
    expect(stockSelection.get()).toEqual({ '3:3': '25' })

    await actor.click(box(2, 3))
    expect(queryField(3)).toBeNull()
    expect(stockSelection.get()).toEqual({})
  })

  it('Tab: после галочки строки — её поле', async () => {
    const actor = await openFile()
    await actor.click(box(1, 2))

    await actor.tab()
    expect(document.activeElement).toBe(field(2))
  })

  it('очищенное поле — «Укажите количество», строка остаётся отмеченной; 0 — «Минимум 1»; больше остатка — «На складе только N»', async () => {
    const actor = await openFile()
    await actor.click(box(2, 3))

    await actor.clear(field(3))
    expect(box(2, 3).checked).toBe(true)
    expect(field(3).getAttribute('aria-invalid')).toBe('true')
    const error = document.getElementById(field(3).getAttribute('aria-describedby') as string)
    expect(error?.textContent).toBe('Укажите количество')

    await actor.type(field(3), '0')
    expect(rowOf(3).querySelector('.stk-count-error')?.textContent).toBe('Минимум 1')

    await actor.clear(field(3))
    await actor.type(field(3), '30')
    expect(rowOf(3).querySelector('.stk-count-error')?.textContent).toBe('На складе только 25')

    await actor.clear(field(3))
    await actor.type(field(3), '12')
    expect([field(3).getAttribute('aria-invalid'), field(3).getAttribute('aria-describedby'), rowOf(3).querySelector('.stk-count-error')]).toEqual([null, null, null])
    expect(stockSelection.get()).toEqual({ '3:3': '12' })
  })

  it('не целое остаётся в поле как ввели, с ошибкой «Только целое число»: «32.5» при остатке 500 — не 325', async () => {
    stock.mockResolvedValue(rows().map((one) => one.fileId === 3 && one.sourceRow === 3 ? { ...one, atCargo: 500 } : one))
    const actor = await openFile()
    await actor.click(box(2, 3))
    const error = () => rowOf(3).querySelector('.stk-count-error')?.textContent

    await actor.clear(field(3))
    await actor.type(field(3), '32.5')
    expect([field(3).value, error(), field(3).getAttribute('aria-invalid')]).toEqual(['32.5', 'Только целое число', 'true'])
    expect(stockSelection.get()).toEqual({ '3:3': '32.5' })

    await actor.clear(field(3))
    await actor.paste('32.5')
    expect([field(3).value, error()]).toEqual(['32.5', 'Только целое число'])

    await actor.clear(field(3))
    await actor.paste('20 шт')
    expect([field(3).value, error(), field(3).getAttribute('aria-invalid')]).toEqual(['20шт', 'Только целое число', 'true'])

    await actor.clear(field(3))
    await actor.paste(' 12 ')
    expect([field(3).value, error(), field(3).getAttribute('aria-invalid')]).toEqual(['12', undefined, null])

    fireEvent.change(field(3), { target: { value: '007' } })
    expect([field(3).value, field(3).getAttribute('aria-invalid')]).toEqual(['007', null])
  })

  it('общая галочка: все строки с остатком, подпись с кодами; повторно — снять', async () => {
    const actor = await openFile()
    expect(checkAll().labels?.[0].textContent).toBe('Отметить все строки на складе, 70 кодов')

    await actor.click(checkAll())
    expect(stockSelection.get()).toEqual({ '3:2': '5', '3:3': '25', '3:4': '24', '3:7': '16' })
    expect([checkAll().checked, checkAll().indeterminate]).toEqual([true, false])

    await actor.click(checkAll())
    expect(stockSelection.get()).toEqual({})
  })

  it('при поиске — «Отметить найденные», только найденные; выбор скрытых и введённое руками сохраняются', async () => {
    stockSelection.add([{ fileId: 3, sourceRow: 7, count: 3 }, { fileId: 3, sourceRow: 3, count: 7 }, { fileId: 1, sourceRow: 1, count: 40 }])
    const actor = await openFile()
    expect([checkAll().checked, checkAll().indeterminate]).toEqual([false, true])

    await actor.type(search(), 'ТУФЛИ')
    expect(checkAll().labels?.[0].textContent).toBe('Отметить найденные, 30 кодов')
    expect(checkAll().indeterminate).toBe(true)

    await actor.click(checkAll())
    expect(stockSelection.get()).toEqual({ '3:7': '3', '3:3': '7', '1:1': '40', '3:2': '5' })

    await actor.click(checkAll())
    expect(stockSelection.get()).toEqual({ '3:7': '3', '1:1': '40' })
  })

  it('после загрузки выбор сверен со всем складом: больше остатка — остаток, остаток 0 — убрана, другой файл не тронут', async () => {
    stockSelection.add([{ fileId: 3, sourceRow: 3, count: 25 }, { fileId: 3, sourceRow: 4, count: 24 }, { fileId: 1, sourceRow: 1, count: 40 }])
    stock.mockResolvedValue(rows().map((one) => one.sourceRow === 3 ? { ...one, atCargo: 20 } : one.sourceRow === 4 ? { ...one, atCargo: 0 } : one))
    await openFile()

    expect(stockSelection.get()).toEqual({ '3:3': '20', '1:1': '40' })
    expect(field(3).value).toBe('20')
    expect(rowOf(4).querySelector('input')).toBeNull()
  })
})

describe('StockFilePage: поиск и состояния', () => {
  it('поиск по наименованию и артикулу без учёта регистра', async () => {
    const actor = await openFile()

    await actor.type(search(), '88a-5')
    expect([...table().querySelectorAll('tbody .stk-item-name')].map((name) => name.textContent)).toEqual(['Ботинки, чёрный', 'Ботинки, коричневый'])
  })

  it('найдена только строка без остатка — общей галочки нет', async () => {
    const actor = await openFile()
    await actor.type(search(), 'коричневый')

    expect([...table().querySelectorAll('tbody .stk-item-name')].map((name) => name.textContent)).toEqual(['Ботинки, коричневый'])
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('ничего не найдено — текст с примером артикула, без таблицы и общей галочки; «Очистить поиск» возвращает строки и фокус', async () => {
    const actor = await openFile()
    await actor.type(search(), 'сандалии')

    expect(screen.getByText('По запросу «сандалии» строк нет')).toBeTruthy()
    expect(screen.getByText('Ищите по наименованию или артикулу, например 12F2-2-1105.')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(document.querySelector('.stk-path.head')).toBeTruthy()

    await actor.click(within(document.querySelector('.stk-search-empty') as HTMLElement).getByRole('button', { name: 'Очистить поиск' }))
    expect(table().querySelectorAll('tbody tr')).toHaveLength(5)
    expect(document.activeElement).toBe(search())
  })

  it('у первой строки нет артикула — пример не показывается', async () => {
    stock.mockResolvedValue(rows().map((one) => one.sourceRow === 2 ? { ...one, article: '' } : one))
    const actor = await openFile()
    await actor.type(search(), 'нет такого')

    expect(screen.getByText('Ищите по наименованию или артикулу.')).toBeTruthy()
  })

  it('загрузка — «Загружаем файл…»', () => {
    stock.mockReturnValue(new Promise(() => {}))
    render(<StockFilePage side={cargoSide} user={cargoUser} fileId={3} onLogout={() => undefined} />)

    expect(screen.getByRole('status').textContent).toBe('Загружаем файл…')
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('ошибка загрузки — «Не удалось загрузить файл» и «Повторить»', async () => {
    stock.mockRejectedValueOnce(new Error('сеть недоступна'))
    const actor = userEvent.setup()
    render(<StockFilePage side={cargoSide} user={cargoUser} fileId={3} onLogout={() => undefined} />)

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Не удалось загрузить файл')
    await actor.click(within(alert).getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('table', { name: 'Строки файла' })).toBeTruthy()
    expect(stock).toHaveBeenCalledTimes(2)
  })

  it('у файла нет кодов на складе — сообщение и ссылка на склад', async () => {
    stock.mockResolvedValue([row(1, 1, { stock: 40 })])
    render(<StockFilePage side={cargoSide} user={cargoUser} fileId={3} onLogout={() => undefined} />)

    expect(await screen.findByText(/В этом файле нет маркировок на складе/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Вернуться на склад' })).toBeTruthy()
  })
})

describe('устаревший ответ склада', () => {
  it.each([
    ['файл', () => render(<StockFilePage side={cargoSide} user={cargoUser} fileId={3} onLogout={() => undefined} />)],
    ['«Склад»', () => render(<StockPage side={cargoSide} user={cargoUser} onLogout={() => undefined} />)],
  ])('%s: ответ пришёл после ухода со страницы — общий выбор не сверяется по старым остаткам', async (_, open) => {
    let answer: (rows: CargoStockRow[]) => void = () => undefined
    stock.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    open().unmount()
    // Строку отметили уже по свежим данным на другой странице; старый ответ говорит, что её остаток 0.
    stockSelection.add([{ fileId: 3, sourceRow: 3, count: 25 }])

    answer([row(3, 3, { stock: 0 })])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(stockSelection.get()).toEqual({ '3:3': '25' })
  })
})

describe('выбор общий для «Склада» и файла', () => {
  async function openStock() {
    const actor = userEvent.setup()
    render(<StockPage side={cargoSide} user={cargoUser} onLogout={() => undefined} />)
    await screen.findByRole('region', { name: 'Файлы' })
    return actor
  }
  const fileBox = () => screen.getByRole('checkbox', { name: `Отметить файл ${FILE}` }) as HTMLInputElement

  it('файл, отмеченный на «Складе», открывается с отмеченными строками и остатком в полях', async () => {
    const first = await openStock()
    await first.click(fileBox())
    cleanup()

    await openFile()
    expect([box(1, 2).checked, box(2, 3).checked, box(3, 4).checked, box(5, 7).checked]).toEqual([true, true, true, true])
    expect([field(2).value, field(3).value, field(4).value, field(7).value]).toEqual(['5', '25', '24', '16'])
  })

  it('две строки, отмеченные в файле с количеством, на «Складе» — черта и «Выбраны 2 строки, 25 кодов»', async () => {
    const actor = await openFile()
    await actor.click(box(1, 2))
    await actor.click(box(2, 3))
    await actor.clear(field(3))
    await actor.type(field(3), '20')
    cleanup()

    await openStock()
    expect([fileBox().checked, fileBox().indeterminate]).toEqual([false, true])
    expect(fileBox().closest('tr')?.querySelector('.stk-picked')?.textContent).toBe('Выбраны 2 строки, 25 кодов')
  })

  it('«Отправить снова» — строки отказа добавлены к выбору в том же количестве, но не больше остатка; в файле они отмечены', async () => {
    const rejected: ImporterShipment = {
      id: 5, status: 'rejected', note: 'Не тот рейс', rejectedBySystem: false, cargoId: 5, cargoName: 'Урумчи Логистик', cargoDeleted: false, importerId: 21, importerName: 'Ли Импорт',
      importerDeleted: false, codeCount: 40, createdAt: '2026-12-10T08:00:00Z', decidedAt: '2026-12-11T08:00:00Z',
      items: [{ fileId: 3, fileName: FILE, sourceRow: 3, name: '', article: '', sizes: '', count: 30 }, { fileId: 3, fileName: FILE, sourceRow: 4, name: '', article: '', sizes: '', count: 10 }],
    }
    shipments.mockResolvedValue([rejected])
    stockSelection.add([{ fileId: 1, sourceRow: 1, count: 40 }])
    const actor = await openStock()

    await actor.click(within(screen.getByRole('region', { name: 'Отклонённая передача' })).getByRole('button', { name: 'Отправить снова' }))
    expect(stockSelection.get()).toEqual({ '1:1': '40', '3:3': '25', '3:4': '10' })
    cleanup()

    await openFile()
    expect([box(1, 2).checked, box(2, 3).checked, box(3, 4).checked, box(5, 7).checked]).toEqual([false, true, true, false])
    expect([field(3).value, field(4).value]).toEqual(['25', '10'])
    expect(field(4).getAttribute('aria-invalid')).toBeNull()
  })
})

describe('StockFilePage: склад карго — клиент и размеры со склада', () => {
  const cargoRow = (fileId: number, sourceRow: number, counts: Partial<Pick<CargoStockRow, 'atCargo' | 'sent' | 'accepted'>>): CargoStockRow => ({
    fileId, sourceRow, fileName: fileId === 3 ? FILE : 'другой.xlsx', fileCreatedAt: '2026-12-02T08:00:00Z', clientName: fileId === 3 ? 'ИП Сёмин' : 'ТОО Арман',
    name: GOODS[sourceRow]?.[0] ?? 'Другое', article: GOODS[sourceRow]?.[1] ?? '', sizes: `36-${sourceRow}`, atCargo: 0, sent: 0, accepted: 0, ...counts,
  })

  beforeEach(() => {
    importer.stock.mockResolvedValue([cargoRow(1, 1, { atCargo: 40 }), cargoRow(3, 2, { atCargo: 5, accepted: 3 }), cargoRow(3, 4, { atCargo: 20, sent: 4 })])
    importer.shipments.mockResolvedValue([])
    importer.importers.mockResolvedValue([{ id: 21, name: 'Ли Импорт' }])
  })

  it('строки — со склада карго; в шапке — клиент; путь «У логистики → Ждут → У импортёра»; «← Склад» — на склад карго', async () => {
    render(<StockFilePage side={cargoSide} user={cargoUser} fileId={3} onLogout={() => undefined} />)
    await screen.findByRole('table', { name: 'Строки файла' })

    expect(screen.getByRole('link', { name: 'Склад' }).getAttribute('href')).toBe('/marking/cargo-stock')
    expect(screen.getByRole('heading', { level: 1, name: FILE })).toBeTruthy()
    expect(document.querySelector('.stk-file-title-meta')?.textContent).toBe('ИП Сёмин, 02.12.2026, 2 строки')
    expect([...document.querySelectorAll('.stk-path.head .stk-stop-count')].map((stop) => stop.textContent)).toEqual(['25 у логистики', '4 ждут', '3 у импортёра'])
    expect(within(table()).getAllByRole('columnheader').map((head) => head.textContent))
      .toEqual(['Выбор', '№', 'Товар', 'Размерный ряд', 'У логистикиЖдутУ импортёра', 'Отправить'])
    expect(within(rowOf(4)).getByText('36-4')).toBeTruthy()
    expect(box(2, 4)).toBeTruthy()
  })
})
