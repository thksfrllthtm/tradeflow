// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { CargoStockRow, ImporterShipment, importerShipmentsApi } from '../importerShipmentsApi'
import { MarkingFile, MarkingRow, markingApi } from '../markingApi'
import { Cargo, Shipment, StockRow, shipmentsApi } from '../shipmentsApi'
import { StockFilePage } from './StockFilePage'
import { StockPage } from './StockPage'
import { stockSelection } from './stockSelection'
import { cargoSide } from './stockSide'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('../shipmentsApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shipmentsApi')>()
  return { shipmentsApi: { ...actual.shipmentsApi, stock: vi.fn(), shipments: vi.fn(), cargos: vi.fn(), send: vi.fn(), byKey: vi.fn() } }
})
vi.mock('../markingApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../markingApi')>()
  return { markingApi: { ...actual.markingApi, file: vi.fn(), files: vi.fn() } }
})
vi.mock('../importerShipmentsApi', () => ({ importerShipmentsApi: { stock: vi.fn(), shipments: vi.fn(), importers: vi.fn(), send: vi.fn(), byKey: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

// Настоящая отправка: ответы сервера идут через request() с подменённым fetch — тест увидит неверный формат тела.
const realApi = (await vi.importActual<typeof import('../shipmentsApi')>('../shipmentsApi')).shipmentsApi
const fetchMock = vi.fn()
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
function server(...responses: Response[]) {
  vi.stubGlobal('fetch', fetchMock)
  for (const response of responses) fetchMock.mockResolvedValueOnce(response)
  send.mockImplementation(realApi.send)
}

const client: User = { id: 3, name: 'ИП Сёмин', email: 'client@example.com', role: 'client' }
const stock = vi.mocked(shipmentsApi.stock)
const shipments = vi.mocked(shipmentsApi.shipments)
const cargos = vi.mocked(shipmentsApi.cargos)
const send = vi.mocked(shipmentsApi.send)
const byKey = vi.mocked(shipmentsApi.byKey)

const URUMQI: Cargo = { id: 7, name: 'Урумчи Логистик' }
const KHORGOS: Cargo = { id: 8, name: 'Хоргос Карго' }
const FILES: Record<number, [string, string]> = {
  1: ['Детская обувь, партия 1.xlsx', '2026-12-10T08:00:00Z'],
  2: ['Обувь осень, партия 3.xlsx', '2026-12-09T08:00:00Z'],
  3: ['999-202782销售单(1).xlsx', '2026-12-02T08:00:00Z'],
}
const GOODS: Record<string, [string, string]> = {
  '1:1': ['Сапоги', 'S-1'], '1:2': ['Кеды', 'K-2'], '2:1': ['Ботинки', 'B-1'],
  '3:2': ['Туфли, серый', '12F2-2-1105'], '3:3': ['Туфли', '12F2-2-1106'], '3:4': ['Ботинки, чёрный', '88A-517'],
}
const row = (fileId: number, sourceRow: number, stockCount: number): StockRow => ({
  fileId, sourceRow, fileName: FILES[fileId][0], fileCreatedAt: FILES[fileId][1], name: GOODS[`${fileId}:${sourceRow}`][0], article: GOODS[`${fileId}:${sourceRow}`][1],
  sizes: '', stock: stockCount, sent: 0, accepted: 0,
})
// Сервер отдаёт строки не по дате файлов: «Показать ошибку» идёт по этому порядку.
const rows = (): StockRow[] => [row(3, 2, 5), row(3, 3, 25), row(3, 4, 24), row(1, 1, 30), row(1, 2, 10), row(2, 1, 40)]
const orderRow = (key: string): MarkingRow => {
  const [name, article] = GOODS[key]
  return { sourceRow: Number(key.split(':')[1]), cells: { name: { source: name, value: name, status: 'ok' }, article: { source: article, value: article, status: 'ok' } } }
}
const order = (id: number): MarkingFile => ({
  id, fileName: FILES[id][0], sheets: ['Лист1'], sheet: 'Лист1', fields: [{ key: 'name', title: 'Наименование' }, { key: 'article', title: 'Артикул' }], ai: { used: [], error: '' },
  rows: Object.keys(GOODS).filter((key) => key.startsWith(`${id}:`)).map(orderRow), check: null, hasSource: true, photoKinds: false, rulesApplied: true, sent: true,
  createdBy: 3, returnedAt: null, clientOrder: true, marksOpenedAt: '2026-12-13T10:00:00Z', createdByName: 'ИП Сёмин', clientId: 3, clientName: 'ИП Сёмин', createdAt: FILES[id][1], importerId: null, importerName: '', free: false, codePath: {},
})
const created = (extra: Partial<Shipment> = {}): Shipment => ({
  id: 9, status: 'sent', note: '', clientId: 3, clientName: 'ИП Сёмин', cargoId: 7, cargoName: 'Урумчи Логистик', codeCount: 65, createdAt: '2026-12-14T08:00:00Z',
  decidedAt: null, items: [{ fileId: 2, fileName: FILES[2][0], sourceRow: 1, name: '', article: '', sizes: '', count: 40 }], rejectedBySystem: false, cargoDeleted: false, ...extra,
})
// Как на макете: файл 2 целиком (40) и две строки файла 3 (5 + 20) — 2 файла, 65 кодов.
const pick65 = () => stockSelection.add([{ fileId: 2, sourceRow: 1, count: 40 }, { fileId: 3, sourceRow: 2, count: 5 }, { fileId: 3, sourceRow: 3, count: 20 }])

beforeEach(() => {
  vi.resetAllMocks()
  stockSelection.reset()
  window.history.replaceState(null, '', '/marking/stock')
  stock.mockResolvedValue(rows())
  shipments.mockResolvedValue([])
  cargos.mockResolvedValue([URUMQI, KHORGOS])
  byKey.mockResolvedValue(null)
  vi.mocked(markingApi.files).mockResolvedValue([])
  vi.mocked(markingApi.file).mockImplementation(async (id) => order(id))
})
afterEach(() => {
  cleanup()
  fetchMock.mockReset()
  vi.unstubAllGlobals()
})

async function openStock() {
  const actor = userEvent.setup()
  render(<StockPage user={client} onLogout={() => undefined} />)
  await screen.findByRole('region', { name: 'Файлы' })
  return actor
}
async function openFile(fileId: number) {
  const actor = userEvent.setup()
  render(<StockFilePage user={client} fileId={fileId} onLogout={() => undefined} />)
  await screen.findByRole('table', { name: 'Строки файла' })
  return actor
}
const bar = () => screen.getByRole('region', { name: 'Отправка логистике' })
const steps = () => within(bar()).getAllByRole('listitem')
const picker = () => within(bar()).getByRole('button', { name: /^Логистика:/ })
const dialog = () => screen.getByRole('dialog')
const sendKey = (call: number) => send.mock.calls[call][2]
// Неверное количество, которое сверка с остатками не исправит (больше остатка — сверка уменьшает до остатка).
const wrong = (key: string, text: string) => stockSelection.setCount(key, text)
// Список карго загрузился, единственный карго выбрался.
const settle = () => act(async () => { await Promise.resolve() })

describe('полоса отправки: шаги', () => {
  it('до выбора — три подсказки без кнопок; текущий шаг — первый', async () => {
    await openStock()

    expect(steps().map((step) => step.textContent)).toEqual(['1Отметьте файлыили откройте файл и выберите отдельные строки', '2Выберите логистику', '3Отправьте'])
    expect(within(bar()).queryAllByRole('button')).toEqual([])
    expect(steps().map((step) => step.getAttribute('aria-current'))).toEqual(['step', null, null])
  })

  it('на странице файла: «Отметьте строки»; выбор в другом файле — общий итог и «В этом файле ничего не выбрано»', async () => {
    await openFile(3)
    expect(steps()[0].textContent).toBe('1Отметьте строкии укажите, сколько кодов отправить')
    cleanup()

    stockSelection.add([{ fileId: 2, sourceRow: 1, count: 40 }])
    await openFile(3)
    expect(within(steps()[0]).getByText('1 файл, 40 кодов')).toBeTruthy()
    expect(within(steps()[0]).getByText('В этом файле ничего не выбрано')).toBeTruthy()
  })

  it('выбор из двух файлов: «2 файла, 65 кодов», «Сбросить» снимает выбор и не трогает карго; в файле — ещё «В этом файле 2 строки, 25 кодов»', async () => {
    pick65()
    stockSelection.setCargo(URUMQI)
    const actor = await openStock()
    expect(within(steps()[0]).getByText('2 файла, 65 кодов')).toBeTruthy()
    expect(within(steps()[0]).getByText('Готово')).toBeTruthy()
    cleanup()

    await openFile(3)
    expect(within(steps()[0]).getByText('2 файла, 65 кодов')).toBeTruthy()
    expect(within(steps()[0]).getByText('В этом файле 2 строки, 25 кодов')).toBeTruthy()

    await actor.click(within(bar()).getByRole('button', { name: 'Сбросить' }))
    expect([stockSelection.get(), stockSelection.cargo()]).toEqual([{}, URUMQI])
  })

  it('карго нет в системе — «Логистики пока нет, обратитесь в TradeFlow», отправить нельзя', async () => {
    cargos.mockResolvedValue([])
    pick65()
    await openStock()
    await settle()

    expect(within(steps()[1]).getByText('Логистики пока нет, обратитесь в TradeFlow')).toBeTruthy()
    expect(within(bar()).queryByRole('button', { name: /Отправить/ })).toBeNull()
    expect(within(steps()[2]).getByText('Отправьте')).toBeTruthy()
  })
})

describe('полоса отправки: карго', () => {
  it('карго не выбран — «Отправить» открывает список с подсказкой, окно не открывается; выбор — фокус на кнопке; затем «Отправить» — окно', async () => {
    pick65()
    const actor = await openStock()
    expect(steps().map((step) => step.getAttribute('aria-current'))).toEqual([null, 'step', null])
    expect(picker().getAttribute('aria-label')).toBe('Логистика: не выбрано')

    await actor.click(within(bar()).getByRole('button', { name: 'Отправить 65 кодов' }))
    expect(within(bar()).getByText('Сначала выберите логистику. Одна передача идёт одной логистике.')).toBeTruthy()
    expect([picker().getAttribute('aria-expanded'), picker().classList.contains('warn')]).toEqual(['true', true])
    expect(document.activeElement).toBe(within(bar()).getByRole('radio', { name: 'Урумчи Логистик' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    await actor.click(within(bar()).getByRole('radio', { name: 'Хоргос Карго' }))
    expect(within(bar()).queryByRole('radiogroup')).toBeNull()
    expect(document.activeElement).toBe(picker())
    expect([picker().getAttribute('aria-label'), picker().getAttribute('aria-expanded'), picker().classList.contains('warn')]).toEqual(['Логистика: Хоргос Карго', 'false', false])
    expect(steps().map((step) => step.getAttribute('aria-current'))).toEqual([null, null, 'step'])

    await actor.click(within(bar()).getByRole('button', { name: 'Отправить 65 кодов' }))
    expect(dialog().textContent).toContain('Отправить 65 кодов из 2 файлов логистике Хоргос Карго?')
  })

  it('обычное открытие списка — без подсказки; Esc закрывает и возвращает фокус на кнопку; выбор общий со страницей файла', async () => {
    pick65()
    const actor = await openStock()

    await actor.click(picker())
    expect(within(bar()).getByRole('radiogroup', { name: 'Логистика' })).toBeTruthy()
    expect(within(bar()).queryByText(/Сначала выберите логистику/)).toBeNull()
    expect(picker().classList.contains('warn')).toBe(false)
    await actor.keyboard('{Escape}')
    expect(within(bar()).queryByRole('radiogroup')).toBeNull()
    expect(document.activeElement).toBe(picker())

    await actor.click(picker())
    await actor.click(within(bar()).getByRole('radio', { name: 'Урумчи Логистик' }))
    cleanup()
    await openFile(3)
    expect(picker().getAttribute('aria-label')).toBe('Логистика: Урумчи Логистик')
  })

  it('стрелки и «щелчок» с клавиатуры меняют карго, список открыт; Enter — выбор и закрытие, фокус на кнопке', async () => {
    pick65()
    const actor = await openStock()
    await actor.click(picker())
    const [first, second] = within(bar()).getAllByRole('radio')

    // Стрелка в браузере выбирает соседнюю радиокнопку щелчком без мыши (detail 0); стрелки user-event в jsdom не работают (нет CSS.escape).
    fireEvent.click(second, { detail: 0 })
    expect(stockSelection.cargo()).toEqual(KHORGOS)
    expect(within(bar()).getByRole('radiogroup')).toBeTruthy()

    first.focus()
    await actor.keyboard('{Enter}')
    expect(within(bar()).queryByRole('radiogroup')).toBeNull()
    expect(stockSelection.cargo()).toEqual(URUMQI)
    expect(document.activeElement).toBe(picker())
  })

  it('карго в системе один — выбран сразу', async () => {
    cargos.mockResolvedValue([URUMQI])
    pick65()
    await openStock()
    await settle()

    expect(picker().getAttribute('aria-label')).toBe('Логистика: Урумчи Логистик')
    expect(steps()[2].getAttribute('aria-current')).toBe('step')
  })

  it('список карго не загрузился — «Не удалось загрузить логистики» и «Повторить»', async () => {
    cargos.mockRejectedValueOnce(new Error('сеть'))
    pick65()
    const actor = await openStock()
    await settle()

    await actor.click(picker())
    expect(within(bar()).getByText('Не удалось загрузить логистики')).toBeTruthy()
    await actor.click(within(bar()).getByRole('button', { name: 'Повторить' }))
    expect(await within(bar()).findByRole('radio', { name: 'Хоргос Карго' })).toBeTruthy()
    expect(cargos).toHaveBeenCalledTimes(2)
  })
})

describe('полоса отправки: ошибка количества', () => {
  it('вместо «Отправить» — «Показать ошибку»; в шаге 1 — строки, файлы и сколько строк неверно', async () => {
    stockSelection.add([{ fileId: 3, sourceRow: 2, count: 5 }, { fileId: 3, sourceRow: 3, count: 1 }, { fileId: 1, sourceRow: 1, count: 1 }])
    wrong('3:3', '2.5')
    wrong('1:1', '')
    stockSelection.setCargo(URUMQI)
    await openStock()

    expect(within(steps()[0]).getByText('3 строки в 2 файлах')).toBeTruthy()
    expect(within(steps()[0]).getByText('Количество неверно в 2 строках')).toBeTruthy()
    expect(within(steps()[0]).getByText('Ошибка')).toBeTruthy()
    expect(within(bar()).queryByRole('button', { name: /Отправить/ })).toBeNull()
    expect(within(bar()).queryByRole('button', { name: 'Сбросить' })).toBeNull()
    expect(steps().map((step) => step.getAttribute('aria-current'))).toEqual([null, null, null])
  })

  it('«Показать ошибку» в том же файле: строка скрыта поиском — поиск очищен, курсор в её поле', async () => {
    stockSelection.add([{ fileId: 3, sourceRow: 2, count: 5 }, { fileId: 3, sourceRow: 3, count: 1 }])
    wrong('3:3', '20шт')
    const actor = await openFile(3)
    await actor.type(screen.getByRole('searchbox', { name: 'Найти по наименованию или артикулу' }), 'серый')
    expect(screen.queryByRole('textbox', { name: /Туфли 12F2-2-1106/ })).toBeNull()

    await actor.click(within(bar()).getByRole('button', { name: 'Показать ошибку' }))
    expect((screen.getByRole('searchbox', { name: 'Найти по наименованию или артикулу' }) as HTMLInputElement).value).toBe('')
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Сколько кодов отправить: Туфли 12F2-2-1106' }))
  })

  it('«Показать ошибку» с ошибкой в другом файле — переход на его страницу и курсор в поле первой ошибочной строки (по порядку склада)', async () => {
    // Ошибки в файлах 3 и 1; на складе строки файла 3 идут первыми.
    stockSelection.add([{ fileId: 1, sourceRow: 1, count: 1 }, { fileId: 3, sourceRow: 4, count: 1 }, { fileId: 2, sourceRow: 1, count: 40 }])
    wrong('1:1', '')
    wrong('3:4', '0')
    const actor = await openFile(2)

    await actor.click(within(bar()).getByRole('button', { name: 'Показать ошибку' }))
    expect(window.location.pathname).toBe('/marking/stock/3')
    cleanup()

    await openFile(3)
    // Курсор ставит эффект: под нагрузкой таблица находится раньше, чем React его выполнит.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Сколько кодов отправить: Ботинки, чёрный 88A-517' })))
    expect(stockSelection.revealed()).toBeNull()
  })

  it('флаг «Показать ошибку» не залипает: файл не загрузился или со страницы ушли до загрузки', async () => {
    stockSelection.reveal('3:3')
    vi.mocked(markingApi.file).mockRejectedValueOnce(Object.assign(new Error('сбой'), { status: 500 }))
    render(<StockFilePage user={client} fileId={3} onLogout={() => undefined} />)
    await screen.findByText('Не удалось загрузить файл')
    expect(stockSelection.revealed()).toBeNull()
    cleanup()

    stockSelection.reveal('3:3')
    vi.mocked(markingApi.file).mockReturnValueOnce(new Promise(() => {}))
    render(<StockFilePage user={client} fileId={3} onLogout={() => undefined} />)
    cleanup()
    await settle()
    expect(stockSelection.revealed()).toBeNull()
  })

  it('«Показать ошибку» на «Складе» — страница файла с ошибкой', async () => {
    stockSelection.add([{ fileId: 1, sourceRow: 2, count: 1 }])
    wrong('1:2', '-1')
    const actor = await openStock()

    await actor.click(within(bar()).getByRole('button', { name: 'Показать ошибку' }))
    expect([window.location.pathname, stockSelection.revealed()]).toEqual(['/marking/stock/1', '1:2'])
  })
})

describe('отправка', () => {
  async function openDialog() {
    pick65()
    stockSelection.setCargo(URUMQI)
    const actor = await openStock()
    await actor.click(within(bar()).getByRole('button', { name: 'Отправить 65 кодов' }))
    return actor
  }
  const main = () => within(dialog()).getByRole('button', { name: /^Отправить|Отправляем/ })

  it('окно: заголовок, по строке на файл в порядке «Склада», «Всего», предупреждение', async () => {
    await openDialog()

    expect(within(dialog()).getByRole('heading', { name: 'Отправить 65 кодов из 2 файлов логистике Урумчи Логистик?' })).toBeTruthy()
    expect(dialog().getAttribute('aria-modal')).toBe('true')
    const table = within(dialog()).getByRole('table', { name: 'Что уйдёт логистике' })
    expect([...table.querySelectorAll('tbody tr, tfoot tr')].map((tr) => [...tr.children].map((cell) => cell.textContent))).toEqual([
      ['Обувь осень, партия 3.xlsx', 'целиком, 1 строка', '40'],
      ['999-202782销售单(1).xlsx', '2 строки из 3', '25'],
      ['Всего', '', '65'],
    ])
    expect(within(dialog()).getByText('Отменить передачу после отправки нельзя. Если логистика отклонит её, коды вернутся на склад.')).toBeTruthy()
  })

  it('фокус в окне: Tab с последней кнопки — на первую, Shift+Tab — обратно; Esc закрывает, фокус на кнопке полосы', async () => {
    const actor = await openDialog()
    expect(dialog().contains(document.activeElement)).toBe(true)
    const back = within(dialog()).getByRole('button', { name: 'Вернуться' })

    main().focus()
    await actor.tab()
    expect(document.activeElement).toBe(back)
    await actor.tab({ shift: true })
    expect(document.activeElement).toBe(main())

    await actor.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(within(bar()).getByRole('button', { name: 'Отправить 65 кодов' }))
  })

  it('во время отправки: обе кнопки недоступны, «Отправляем…», Esc и щелчок по затемнению не закрывают', async () => {
    send.mockReturnValue(new Promise(() => {}))
    const actor = await openDialog()

    await actor.click(main())
    expect([within(dialog()).getByRole('button', { name: 'Вернуться' }), main()].map((button) => (button as HTMLButtonElement).disabled)).toEqual([true, true])
    expect(main().textContent).toContain('Отправляем…')
    await actor.keyboard('{Escape}')
    // Щелчок по затемнению не уводит фокус; фокус, оказавшийся вне окна, Tab возвращает в окно.
    expect(fireEvent.mouseDown(dialog().parentElement as HTMLElement)).toBe(false)
    expect(screen.getByRole('dialog')).toBeTruthy()
    ;(document.activeElement as HTMLElement).blur()
    await actor.tab()
    expect(dialog().contains(document.activeElement)).toBe(true)
    await actor.tab({ shift: true })
    expect(dialog().contains(document.activeElement)).toBe(true)
  })

  it('одной передачей — выбор из нескольких файлов с ключом запроса; двойной щелчок — один запрос', async () => {
    send.mockResolvedValue(created())
    const actor = await openDialog()

    await actor.dblClick(main())
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0].slice(0, 2)).toEqual([7, [{ fileId: 3, sourceRow: 2, count: 5 }, { fileId: 3, sourceRow: 3, count: 20 }, { fileId: 2, sourceRow: 1, count: 40 }]])
    expect(sendKey(0)).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
  })

  it('успех: окно закрыто, выбор и карго сброшены, склад перечитан, в полосе итог и «Открыть передачу», передача подсвечена; новый выбор убирает итог', async () => {
    send.mockResolvedValue(created())
    const actor = await openDialog()
    shipments.mockResolvedValue([created()])

    await actor.click(main())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect([stockSelection.get(), stockSelection.cargo()]).toEqual([{}, null])
    const status = within(bar()).getByRole('status')
    expect(status.textContent).toContain('65 кодов отправлены логистике Урумчи Логистик')
    expect(status.textContent).toContain('Логистика примет или отклонит передачу. Ответ появится в списке передач.')
    expect(within(status).getByRole('link', { name: 'Открыть передачу' }).getAttribute('href')).toBe('/marking/stock/transfers?id=9')
    expect(document.activeElement).toBe(within(status).getByRole('link', { name: 'Открыть передачу' }))
    expect([stock.mock.calls.length, shipments.mock.calls.length]).toEqual([2, 2])
    expect(within(screen.getByRole('region', { name: 'Передачи' })).getByRole('link', { name: /Урумчи Логистик/ }).closest('li')?.className).toBe('stk-fresh')
    // Перечитано тихо: заготовки загрузки не было, страница на месте.
    expect(screen.queryByText('Загружаем склад…')).toBeNull()

    await actor.click(screen.getByRole('checkbox', { name: `Отметить файл ${FILES[1][0]}` }))
    expect(within(bar()).getByRole('status').textContent).toBe('')
    expect(within(steps()[0]).getByText('1 файл, 40 кодов')).toBeTruthy()
  })

  it('карго в системе один — после успеха снова выбран сразу', async () => {
    cargos.mockResolvedValue([URUMQI])
    send.mockResolvedValue(created())
    const actor = await openDialog()
    await actor.click(main())

    expect(stockSelection.cargo()).toEqual(URUMQI)
  })

  it.each([
    [created({ status: 'accepted' }), 'Логистика Урумчи Логистик уже приняла эту передачу, 65 кодов', 'Коды у логистики.'],
    [created({ status: 'rejected', note: 'Не тот рейс' }), 'Логистика Урумчи Логистик отклонила эту передачу, 65 кодов вернулись на склад', 'Причина: «Не тот рейс»'],
  ])('повтор вернул решённую передачу — её настоящий статус, а не «отправлены»', async (shipment, title, note) => {
    send.mockResolvedValue(shipment)
    const actor = await openDialog()
    await actor.click(main())

    const status = within(bar()).getByRole('status')
    expect(within(status).getByText(title)).toBeTruthy()
    expect(within(status).getByText(note)).toBeTruthy()
    expect(status.textContent).not.toContain('отправлены')
  })

  it('сбой сети: выбор и карго на месте, ошибка в окне; повтор — с тем же ключом, в том числе после закрытия окна; изменили количество, состав или карго — ключ новый', async () => {
    send.mockRejectedValue(new TypeError('Failed to fetch'))
    const actor = await openDialog()

    await actor.click(main())
    expect(within(dialog()).getByRole('alert').textContent).toBe('Не удалось отправить. Проверьте список передач и попробуйте снова.')
    expect(Object.keys(stockSelection.get())).toHaveLength(3)
    expect(stockSelection.cargo()).toEqual(URUMQI)
    expect(main().hasAttribute('disabled')).toBe(false)

    // Повтор: сначала — создана ли прошлая (нет), затем отправка с тем же ключом.
    await actor.click(main())
    expect(byKey).toHaveBeenLastCalledWith(sendKey(0))
    expect(byKey.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[1])
    await actor.click(within(dialog()).getByRole('button', { name: 'Вернуться' }))
    await actor.click(within(bar()).getByRole('button', { name: 'Отправить 65 кодов' }))
    expect(within(dialog()).queryByRole('alert')).toBeNull()
    await actor.click(main())
    expect([sendKey(1), sendKey(2)]).toEqual([sendKey(0), sendKey(0)])
    expect(byKey).toHaveBeenCalledTimes(2)

    // Количество.
    await actor.click(within(dialog()).getByRole('button', { name: 'Вернуться' }))
    act(() => stockSelection.setCount('3:3', '19'))
    await actor.click(within(bar()).getByRole('button', { name: 'Отправить 64 кода' }))
    await actor.click(main())
    // Состав.
    await actor.click(within(dialog()).getByRole('button', { name: 'Вернуться' }))
    act(() => stockSelection.pickRows([row(1, 2, 10)], true))
    await actor.click(within(bar()).getByRole('button', { name: 'Отправить 74 кода' }))
    await actor.click(main())
    // Карго.
    await actor.click(within(dialog()).getByRole('button', { name: 'Вернуться' }))
    act(() => stockSelection.setCargo(KHORGOS))
    await actor.click(within(bar()).getByRole('button', { name: 'Отправить 74 кода' }))
    await actor.click(main())

    expect(new Set([0, 3, 4, 5].map(sendKey)).size).toBe(4)
  })

  it('без сбоя сети передачу по ключу не ищут', async () => {
    send.mockResolvedValueOnce(created())
    const actor = await openDialog()
    await actor.click(main())

    pick65()
    stockSelection.setCargo(URUMQI)
    send.mockRejectedValueOnce(Object.assign(new Error('Выберите логистику'), { status: 400 }))
    await act(async () => { await Promise.resolve() })
    await actor.click(within(bar()).getByRole('button', { name: 'Отправить 65 кодов' }))
    await actor.click(main())
    expect(send).toHaveBeenCalledTimes(2)
    expect(byKey).not.toHaveBeenCalled()
  })

  describe('ответ на отправку потерян', () => {
    async function lose() {
      send.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      const actor = await openDialog()
      await actor.click(main())
      expect(within(dialog()).getByRole('alert').textContent).toBe('Не удалось отправить. Проверьте список передач и попробуйте снова.')
      return actor
    }

    it('клиент изменил выбор — «Отправить» сначала ищет передачу по прежнему ключу; найдена — это итог, второй передачи нет', async () => {
      const actor = await lose()
      const first = sendKey(0)
      await actor.click(within(dialog()).getByRole('button', { name: 'Вернуться' }))
      act(() => stockSelection.setCount('3:3', '19'))
      act(() => stockSelection.pickRows([row(1, 2, 10)], true))
      byKey.mockResolvedValue(created())

      await actor.click(within(bar()).getByRole('button', { name: 'Отправить 74 кода' }))
      await actor.click(main())
      expect(byKey).toHaveBeenCalledWith(first)
      expect(send).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(within(bar()).getByRole('status').textContent).toContain('65 кодов отправлены логистике Урумчи Логистик')
      expect([stockSelection.get(), stockSelection.unconfirmedKey()]).toEqual([{}, null])
    })

    it('склад перечитан сам (остаток меньше, сверка уменьшила выбор) — тихая проверка нашла передачу: итог, выбор сброшен, второй передачи нет', async () => {
      const actor = await lose()
      const first = sendKey(0)
      await actor.click(within(dialog()).getByRole('button', { name: 'Вернуться' }))
      cleanup()
      // Первая передача дошла: на складе меньше, сверка при загрузке уменьшит выбор.
      stock.mockResolvedValue(rows().map((one) => one.fileId === 2 ? { ...one, stock: 0 } : one))
      byKey.mockResolvedValue(created())

      await openStock()
      await screen.findByText('65 кодов отправлены логистике Урумчи Логистик')
      expect(byKey).toHaveBeenCalledTimes(1)
      expect(byKey).toHaveBeenCalledWith(first)
      expect(send).toHaveBeenCalledTimes(1)
      expect(stockSelection.get()).toEqual({})
    })

    it('передачи нет — повтор: подпись та же — тот же ключ, изменилась — новый', async () => {
      const actor = await lose()
      // Повтор снова без ответа: ключ остаётся неподтверждённым.
      send.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await actor.click(main())
      expect(byKey).toHaveBeenCalledTimes(1)
      expect(sendKey(1)).toBe(sendKey(0))
      expect(stockSelection.unconfirmedKey()).toBe(sendKey(0))

      await actor.click(within(dialog()).getByRole('button', { name: 'Вернуться' }))
      act(() => stockSelection.setCount('3:3', '19'))
      send.mockRejectedValueOnce(Object.assign(new Error('Выберите логистику'), { status: 400 }))
      await actor.click(within(bar()).getByRole('button', { name: 'Отправить 64 кода' }))
      await actor.click(main())
      expect(byKey).toHaveBeenCalledTimes(2)
      expect(sendKey(2)).not.toBe(sendKey(0))
      expect(stockSelection.unconfirmedKey()).toBeNull()
    })

    it('узнать не удалось — отправки нет, ошибка, выбор на месте; следующий «Отправить» снова начинает с проверки', async () => {
      const actor = await lose()
      byKey.mockRejectedValueOnce(new TypeError('Failed to fetch'))

      await actor.click(main())
      expect(send).toHaveBeenCalledTimes(1)
      expect(within(dialog()).getByRole('alert').textContent).toBe('Не удалось проверить, создана ли прошлая передача. Проверьте связь и попробуйте снова.')
      expect(Object.keys(stockSelection.get())).toHaveLength(3)
      expect(main().hasAttribute('disabled')).toBe(false)

      byKey.mockResolvedValueOnce(created())
      await actor.click(main())
      expect(byKey).toHaveBeenCalledTimes(2)
      expect(send).toHaveBeenCalledTimes(1)
      expect(within(bar()).getByRole('status').textContent).toContain('отправлены')
    })

    it('во время проверки — «Отправляем…», кнопки недоступны, окно не закрыть', async () => {
      const actor = await lose()
      byKey.mockReturnValueOnce(new Promise(() => {}))

      await actor.click(main())
      expect(main().textContent).toContain('Отправляем…')
      expect(within(dialog()).getByRole('button', { name: 'Вернуться' }).hasAttribute('disabled')).toBe(true)
      await actor.keyboard('{Escape}')
      expect(screen.getByRole('dialog')).toBeTruthy()
      expect(send).toHaveBeenCalledTimes(1)
    })
  })

  it('ошибка сервера (400): текст сервера в окне, кнопки работают, список карго перечитан; выбранного карго больше нет — выбор карго сброшен', async () => {
    server(answer(400, { error: { message: 'Выберите логистику', field: 'cargoId' } }))
    const actor = await openDialog()
    cargos.mockResolvedValue([KHORGOS, { id: 9, name: 'Алматы Транс' }])

    await actor.click(main())
    expect(within(dialog()).getByRole('alert').textContent).toBe('Выберите логистику')
    expect(main().hasAttribute('disabled')).toBe(false)
    expect(cargos).toHaveBeenCalledTimes(2)
    await settle()
    expect(stockSelection.cargo()).toBeNull()

    // Отправить без карго нельзя: окно закрывается, открыт список с подсказкой.
    await actor.click(main())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(within(bar()).getByText('Сначала выберите логистику. Одна передача идёт одной логистике.')).toBeTruthy()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('окно отправляет только своему карго: после 400 в новом списке один другой карго (выбран сам) — ничего не отправлено, выбрать заново', async () => {
    server(answer(400, { error: { message: 'Выберите логистику', field: 'cargoId' } }))
    const actor = await openDialog()
    cargos.mockResolvedValue([KHORGOS])

    await actor.click(main())
    await settle()
    expect(stockSelection.cargo()).toEqual(KHORGOS)
    expect(within(dialog()).getByRole('heading').textContent).toContain('логистике Урумчи Логистик?')

    await actor.click(main())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(within(bar()).getByText('Сначала выберите логистику. Одна передача идёт одной логистике.')).toBeTruthy()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('на складе меньше кодов (409): ничего не отправлено, выбор уменьшен, строка без остатка убрана, окно показывает, что изменилось; снова — только по нажатию и с новым ключом', async () => {
    // 40 + 20 + 5 + 5 = 70; не хватило: у «Туфли» осталось 15, у «Кеды» — 0. Останется 40 + 15 + 5 = 60.
    stockSelection.add([{ fileId: 2, sourceRow: 1, count: 40 }, { fileId: 3, sourceRow: 3, count: 20 }, { fileId: 3, sourceRow: 4, count: 5 }, { fileId: 1, sourceRow: 2, count: 5 }])
    stockSelection.setCargo(URUMQI)
    // Тело — как у сервера: список нехватки внутри error.
    server(answer(409, { error: { message: 'На складе меньше кодов, чем вы отправляете', short: [{ fileId: 3, sourceRow: 3, stock: 15 }, { fileId: 1, sourceRow: 2, stock: 0 }] } }), answer(201, created({ codeCount: 60 })))
    const actor = await openStock()
    await actor.click(within(bar()).getByRole('button', { name: 'Отправить 70 кодов' }))
    stock.mockResolvedValue(rows().map((one) => one.fileId === 3 && one.sourceRow === 3 ? { ...one, stock: 15 } : one.fileId === 1 && one.sourceRow === 2 ? { ...one, stock: 0 } : one))

    await actor.click(main())
    expect(send).toHaveBeenCalledTimes(1)
    expect(stockSelection.get()).toEqual({ '2:1': '40', '3:3': '15', '3:4': '5' })
    expect(within(dialog()).getByRole('heading', { name: 'На складе меньше кодов, чем вы отправляете' })).toBeTruthy()
    expect(within(dialog()).getByText('Пока вы выбирали, остаток изменился. Мы уменьшили количество, проверьте его.')).toBeTruthy()
    const changed = within(dialog()).getByRole('table', { name: 'Где изменился остаток' })
    expect([...changed.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((cell) => cell.textContent))).toEqual([
      ['Туфли, 12F2-2-1106999-202782销售单(1).xlsx', 'выбрано 20', 'на складе 15'],
      ['Кеды, K-2Детская обувь, партия 1.xlsx', 'выбрано 5', 'на складе нет, строка убрана'],
    ])
    expect(within(dialog()).getByText('Остальные коды без изменений. Всего к отправке 60 кодов.')).toBeTruthy()
    // Склад перечитан тихо.
    expect(stock).toHaveBeenCalledTimes(2)

    await actor.click(within(dialog()).getByRole('button', { name: 'Отправить 60 кодов' }))
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][1]).toEqual([{ fileId: 3, sourceRow: 3, count: 15 }, { fileId: 3, sourceRow: 4, count: 5 }, { fileId: 2, sourceRow: 1, count: 40 }])
    expect(sendKey(1)).not.toBe(sendKey(0))
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).requestKey).toBe(sendKey(1))
  })

  it('409, а нехватка не про этот выбор — обычная ошибка с текстом сервера, выбор как был', async () => {
    pick65()
    stockSelection.setCargo(URUMQI)
    server(answer(409, { error: { message: 'Остаток изменился', short: [{ fileId: 1, sourceRow: 1, stock: 3 }, { fileId: 2, sourceRow: 1, stock: 40 }] } }))
    const actor = await openStock()
    await actor.click(within(bar()).getByRole('button', { name: 'Отправить 65 кодов' }))
    await actor.click(main())

    expect(within(dialog()).getByRole('alert').textContent).toBe('Остаток изменился')
    expect(within(dialog()).queryByRole('table', { name: 'Где изменился остаток' })).toBeNull()
    expect(Object.keys(stockSelection.get())).toHaveLength(3)
  })

  it('409, а отправлять больше нечего — «Этих кодов на складе больше нет, отправлять нечего.» и одна кнопка', async () => {
    stockSelection.add([{ fileId: 1, sourceRow: 2, count: 5 }])
    stockSelection.setCargo(URUMQI)
    server(answer(409, { error: { message: 'мало', short: [{ fileId: 1, sourceRow: 2, stock: 0 }] } }))
    const actor = await openStock()
    await actor.click(within(bar()).getByRole('button', { name: 'Отправить 5 кодов' }))
    // После перечитывания на складе ничего не осталось: полосы нет, а окно — на месте.
    stock.mockResolvedValue(rows().map((one) => ({ ...one, stock: 0 })))
    await actor.click(main())

    expect(within(dialog()).getByText('Этих кодов на складе больше нет, отправлять нечего.')).toBeTruthy()
    expect(within(dialog()).getAllByRole('button').map((button) => button.textContent)).toEqual(['Вернуться к выбору'])
    expect(screen.queryByRole('region', { name: 'Отправка логистике' })).toBeNull()
    expect(stock).toHaveBeenCalledTimes(2)
  })

  it('409, отправлять нечего — «Вернуться к выбору»: кнопки «Отправить» нет, фокус на полосе, а не на странице', async () => {
    stockSelection.add([{ fileId: 1, sourceRow: 2, count: 5 }])
    stockSelection.setCargo(URUMQI)
    server(answer(409, { error: { message: 'мало', short: [{ fileId: 1, sourceRow: 2, stock: 0 }] } }))
    const actor = await openStock()
    await actor.click(within(bar()).getByRole('button', { name: 'Отправить 5 кодов' }))
    await actor.click(main())

    await actor.click(within(dialog()).getByRole('button', { name: 'Вернуться к выбору' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(within(bar()).queryByRole('button', { name: /Отправить/ })).toBeNull()
    expect(document.activeElement).toBe(bar())
  })
})

describe('склад карго: отправка импортёру', () => {
  const LEE = { id: 21, name: 'Ли Импорт' }
  const cargoRow = (fileId: number, sourceRow: number, atCargo: number): CargoStockRow => ({
    fileId, sourceRow, fileName: FILES[fileId][0], fileCreatedAt: FILES[fileId][1], clientName: 'ИП Сёмин', name: GOODS[`${fileId}:${sourceRow}`][0],
    article: GOODS[`${fileId}:${sourceRow}`][1], sizes: '', atCargo, sent: 0, accepted: 0,
  })
  const toImporter = (extra: Partial<ImporterShipment> = {}): ImporterShipment => ({
    id: 12, status: 'sent', note: '', rejectedBySystem: false, cargoId: 5, cargoName: 'Урумчи Логистик', cargoDeleted: false, importerId: 21, importerName: 'Ли Импорт',
    importerDeleted: false, codeCount: 40, createdAt: '2026-12-15T08:00:00Z', decidedAt: null, items: [{ fileId: 2, fileName: FILES[2][0], sourceRow: 1, name: '', article: '', sizes: '', count: 40 }], ...extra,
  })
  const importer = vi.mocked(importerShipmentsApi)
  const cargoBar = () => screen.getByRole('region', { name: 'Отправка импортёру' })

  beforeEach(() => {
    importer.stock.mockResolvedValue([cargoRow(2, 1, 40), cargoRow(1, 1, 30)])
    importer.shipments.mockResolvedValue([])
    importer.importers.mockResolvedValue([LEE, { id: 22, name: 'Восток Импорт' }])
    importer.byKey.mockResolvedValue(null)
  })

  async function openCargo() {
    const actor = userEvent.setup()
    render(<StockPage side={cargoSide} user={{ ...client, role: 'cargo' }} onLogout={() => undefined} />)
    await screen.findByRole('region', { name: 'Файлы' })
    return actor
  }

  it('импортёр выбирается в полосе, отправка — importerShipmentsApi.send с выбранным импортёром и ключом; итог — импортёру, ссылка на передачи импортёрам', async () => {
    importer.send.mockResolvedValue(toImporter())
    const actor = await openCargo()
    expect(within(cargoBar()).getAllByRole('listitem')[1].textContent).toBe('2Выберите импортёра')

    await actor.click(screen.getByRole('checkbox', { name: `Отметить файл ${FILES[2][0]}` }))
    await actor.click(within(cargoBar()).getByRole('button', { name: 'Импортёр: не выбрано' }))
    await actor.click(within(cargoBar()).getByRole('radio', { name: 'Ли Импорт' }))
    await actor.click(within(cargoBar()).getByRole('button', { name: 'Отправить 40 кодов' }))
    expect(within(dialog()).getByRole('heading', { name: 'Отправить 40 кодов из 1 файла импортёру Ли Импорт?' })).toBeTruthy()
    expect(within(dialog()).getByText('Отменить передачу после отправки нельзя. Если импортёр отклонит её, коды вернутся на склад.')).toBeTruthy()

    await actor.click(within(dialog()).getByRole('button', { name: 'Отправить 40 кодов' }))
    expect(importer.send).toHaveBeenCalledTimes(1)
    expect(importer.send.mock.calls[0].slice(0, 2)).toEqual([21, [{ fileId: 2, sourceRow: 1, count: 40 }]])
    expect(importer.send.mock.calls[0][2]).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
    expect(send).not.toHaveBeenCalled()
    const status = within(cargoBar()).getByRole('status')
    expect(status.textContent).toContain('40 кодов отправлены импортёру Ли Импорт')
    expect(status.textContent).toContain('Импортёр примет или отклонит передачу.')
    expect(within(status).getByRole('link', { name: 'Открыть передачу' }).getAttribute('href')).toBe('/marking/cargo-stock/transfers?id=12')
  })

  it('ответ потерян — перед новой отправкой передача ищется importerShipmentsApi.byKey; найдена — это итог', async () => {
    importer.send.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    stockSelection.add([{ fileId: 2, sourceRow: 1, count: 40 }])
    stockSelection.setCargo(LEE)
    const actor = await openCargo()
    await actor.click(within(cargoBar()).getByRole('button', { name: 'Отправить 40 кодов' }))
    await actor.click(within(dialog()).getByRole('button', { name: 'Отправить 40 кодов' }))
    expect(within(dialog()).getByRole('alert').textContent).toBe('Не удалось отправить. Проверьте список передач и попробуйте снова.')
    const key = importer.send.mock.calls[0][2]

    importer.byKey.mockResolvedValue(toImporter({ status: 'accepted' }))
    await actor.click(within(dialog()).getByRole('button', { name: 'Отправить 40 кодов' }))
    expect(importer.byKey).toHaveBeenCalledWith(key)
    expect(byKey).not.toHaveBeenCalled()
    expect(importer.send).toHaveBeenCalledTimes(1)
    expect(within(cargoBar()).getByRole('status').textContent).toContain('Импортёр Ли Импорт уже принял эту передачу, 40 кодов')
  })
})
