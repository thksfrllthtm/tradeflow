// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { ImporterOperation, ImporterStockRow, importerStockApi } from '../importerStockApi'
import { StockFilePage } from './StockFilePage'
import { StockPage } from './StockPage'
import { stockSelection } from './stockSelection'
import { circulateSide } from './stockSide'

// Полоса действия — на «Вводе в оборот» импортёра. Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('../importerStockApi', () => ({ importerStockApi: { stock: vi.fn(), circulate: vi.fn(), circulateByKey: vi.fn(), handOver: vi.fn(), handOverByKey: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

// Настоящий запрос: ответы сервера идут через request() с подменённым fetch — тест увидит неверный формат тела.
const realApi = (await vi.importActual<typeof import('../importerStockApi')>('../importerStockApi')).importerStockApi
const fetchMock = vi.fn()
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
function server(...responses: Response[]) {
  vi.stubGlobal('fetch', fetchMock)
  for (const response of responses) fetchMock.mockResolvedValueOnce(response)
  send.mockImplementation(realApi.circulate)
}

const importer: User = { id: 21, name: 'Ли Импорт', email: 'importer@example.com', role: 'importer' }
const api = vi.mocked(importerStockApi)
const stock = api.stock
const send = api.circulate
const byKey = api.circulateByKey

const FILES: Record<number, [string, string]> = {
  1: ['Детская обувь, партия 1.xlsx', '2026-12-10T08:00:00Z'],
  2: ['Обувь осень, партия 3.xlsx', '2026-12-09T08:00:00Z'],
  3: ['999-202782销售单(1).xlsx', '2026-12-02T08:00:00Z'],
}
const GOODS: Record<string, [string, string]> = {
  '1:1': ['Сапоги', 'S-1'], '1:2': ['Кеды', 'K-2'], '2:1': ['Ботинки', 'B-1'],
  '3:2': ['Туфли, серый', '12F2-2-1105'], '3:3': ['Туфли', '12F2-2-1106'], '3:4': ['Ботинки, чёрный', '88A-517'],
}
// left — коды у импортёра, которые можно ввести в оборот.
const row = (fileId: number, sourceRow: number, left: number): ImporterStockRow => ({
  fileId, sourceRow, fileName: FILES[fileId][0], fileCreatedAt: FILES[fileId][1], clientName: '', name: GOODS[`${fileId}:${sourceRow}`][0], article: GOODS[`${fileId}:${sourceRow}`][1],
  sizes: '', accepted: left, circulated: 0, handed: 0,
})
// Строка склада в общем виде (как её видит выбор): доступное — в stock.
const sideRow = (one: ImporterStockRow) => ({ ...one, stock: one.accepted, sent: one.circulated, accepted: one.handed })
// Сервер отдаёт строки не по дате файлов: «Показать ошибку» идёт по этому порядку.
const rows = (): ImporterStockRow[] => [row(3, 2, 5), row(3, 3, 25), row(3, 4, 24), row(1, 1, 30), row(1, 2, 10), row(2, 1, 40)]
const created = (extra: Partial<ImporterOperation> = {}): ImporterOperation => ({
  id: 9, kind: 'circulate', codeCount: 65, createdAt: '2026-12-14T08:00:00Z',
  items: [{ fileId: 2, fileName: FILES[2][0], sourceRow: 1, name: '', article: '', sizes: '', count: 40 }], ...extra,
})
// Как на макете: файл 2 целиком (40) и две строки файла 3 (5 + 20) — 2 файла, 65 кодов.
const pick65 = () => stockSelection.add([{ fileId: 2, sourceRow: 1, count: 40 }, { fileId: 3, sourceRow: 2, count: 5 }, { fileId: 3, sourceRow: 3, count: 20 }])

beforeEach(() => {
  vi.resetAllMocks()
  stockSelection.reset()
  window.history.replaceState(null, '', '/marking/importer-stock')
  stock.mockResolvedValue(rows())
  byKey.mockResolvedValue(null)
})
afterEach(() => {
  cleanup()
  fetchMock.mockReset()
  vi.unstubAllGlobals()
})

async function openStock() {
  const actor = userEvent.setup()
  render(<StockPage side={circulateSide} user={importer} onLogout={() => undefined} />)
  await screen.findByRole('region', { name: 'Файлы' })
  return actor
}
async function openFile(fileId: number) {
  const actor = userEvent.setup()
  render(<StockFilePage side={circulateSide} user={importer} fileId={fileId} onLogout={() => undefined} />)
  await screen.findByRole('table', { name: 'Строки файла' })
  return actor
}
const bar = () => screen.getByRole('region', { name: 'Ввод в оборот' })
const steps = () => within(bar()).getAllByRole('listitem')
const dialog = () => screen.getByRole('dialog')
const sendKey = (call: number) => send.mock.calls[call][1]
// Неверное количество, которое сверка с остатками не исправит (больше остатка — сверка уменьшает до остатка).
const wrong = (key: string, text: string) => stockSelection.setCount(key, text)
const settle = () => act(async () => { await Promise.resolve() })

describe('полоса отправки: шаги', () => {
  it('до выбора — две подсказки без кнопок; текущий шаг — первый', async () => {
    await openStock()

    expect(steps().map((step) => step.textContent)).toEqual(['1Отметьте файлыили откройте файл и выберите отдельные строки', '2Введите в оборот'])
    expect(within(bar()).queryAllByRole('button')).toEqual([])
    expect(steps().map((step) => step.getAttribute('aria-current'))).toEqual(['step', null])
  })

  it('на странице файла: «Отметьте строки»; выбор в другом файле — общий итог и «В этом файле ничего не выбрано»', async () => {
    await openFile(3)
    expect(steps()[0].textContent).toBe('1Отметьте строкии укажите, сколько кодов ввести в оборот')
    cleanup()

    stockSelection.add([{ fileId: 2, sourceRow: 1, count: 40 }])
    await openFile(3)
    expect(within(steps()[0]).getByText('1 файл, 40 кодов')).toBeTruthy()
    expect(within(steps()[0]).getByText('В этом файле ничего не выбрано')).toBeTruthy()
  })

  it('выбор из двух файлов: «2 файла, 65 кодов», «Сбросить» снимает выбор; в файле — ещё «В этом файле 2 строки, 25 кодов»', async () => {
    pick65()
    const actor = await openStock()
    expect(within(steps()[0]).getByText('2 файла, 65 кодов')).toBeTruthy()
    expect(within(steps()[0]).getByText('Готово')).toBeTruthy()
    expect(steps().map((step) => step.getAttribute('aria-current'))).toEqual([null, 'step'])
    cleanup()

    await openFile(3)
    expect(within(steps()[0]).getByText('2 файла, 65 кодов')).toBeTruthy()
    expect(within(steps()[0]).getByText('В этом файле 2 строки, 25 кодов')).toBeTruthy()

    await actor.click(within(bar()).getByRole('button', { name: 'Сбросить' }))
    expect(stockSelection.get()).toEqual({})
  })
})

describe('полоса отправки: ошибка количества', () => {
  it('вместо действия — «Показать ошибку»; в шаге 1 — строки, файлы и сколько строк неверно', async () => {
    stockSelection.add([{ fileId: 3, sourceRow: 2, count: 5 }, { fileId: 3, sourceRow: 3, count: 1 }, { fileId: 1, sourceRow: 1, count: 1 }])
    wrong('3:3', '2.5')
    wrong('1:1', '')
    await openStock()

    expect(within(steps()[0]).getByText('3 строки в 2 файлах')).toBeTruthy()
    expect(within(steps()[0]).getByText('Количество неверно в 2 строках')).toBeTruthy()
    expect(within(steps()[0]).getByText('Ошибка')).toBeTruthy()
    expect(within(bar()).queryByRole('button', { name: /Ввести в оборот/ })).toBeNull()
    expect(within(bar()).queryByRole('button', { name: 'Сбросить' })).toBeNull()
    expect(steps().map((step) => step.getAttribute('aria-current'))).toEqual([null, null])
  })

  it('«Показать ошибку» в том же файле: строка скрыта поиском — поиск очищен, курсор в её поле', async () => {
    stockSelection.add([{ fileId: 3, sourceRow: 2, count: 5 }, { fileId: 3, sourceRow: 3, count: 1 }])
    wrong('3:3', '20шт')
    const actor = await openFile(3)
    await actor.type(screen.getByRole('searchbox', { name: 'Найти по наименованию или артикулу' }), 'серый')
    expect(screen.queryByRole('textbox', { name: /Туфли 12F2-2-1106/ })).toBeNull()

    await actor.click(within(bar()).getByRole('button', { name: 'Показать ошибку' }))
    expect((screen.getByRole('searchbox', { name: 'Найти по наименованию или артикулу' }) as HTMLInputElement).value).toBe('')
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Сколько кодов ввести в оборот: Туфли 12F2-2-1106' }))
  })

  it('«Показать ошибку» с ошибкой в другом файле — переход на его страницу и курсор в поле первой ошибочной строки (по порядку склада)', async () => {
    // Ошибки в файлах 3 и 1; на складе строки файла 3 идут первыми.
    stockSelection.add([{ fileId: 1, sourceRow: 1, count: 1 }, { fileId: 3, sourceRow: 4, count: 1 }, { fileId: 2, sourceRow: 1, count: 40 }])
    wrong('1:1', '')
    wrong('3:4', '0')
    const actor = await openFile(2)

    await actor.click(within(bar()).getByRole('button', { name: 'Показать ошибку' }))
    expect(window.location.pathname).toBe('/marking/importer-stock/3')
    cleanup()

    await openFile(3)
    // Курсор ставит эффект: под нагрузкой таблица находится раньше, чем React его выполнит.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Сколько кодов ввести в оборот: Ботинки, чёрный 88A-517' })))
    expect(stockSelection.revealed()).toBeNull()
  })

  it('флаг «Показать ошибку» не залипает: файл не загрузился или со страницы ушли до загрузки', async () => {
    stockSelection.reveal('3:3')
    stock.mockRejectedValueOnce(Object.assign(new Error('сбой'), { status: 500 }))
    render(<StockFilePage side={circulateSide} user={importer} fileId={3} onLogout={() => undefined} />)
    await screen.findByText('Не удалось загрузить файл')
    expect(stockSelection.revealed()).toBeNull()
    cleanup()

    stockSelection.reveal('3:3')
    stock.mockReturnValueOnce(new Promise(() => {}))
    render(<StockFilePage side={circulateSide} user={importer} fileId={3} onLogout={() => undefined} />)
    cleanup()
    await settle()
    expect(stockSelection.revealed()).toBeNull()
  })

  it('«Показать ошибку» на «Складе» — страница файла с ошибкой', async () => {
    stockSelection.add([{ fileId: 1, sourceRow: 2, count: 1 }])
    wrong('1:2', '-1')
    const actor = await openStock()

    await actor.click(within(bar()).getByRole('button', { name: 'Показать ошибку' }))
    expect([window.location.pathname, stockSelection.revealed()]).toEqual(['/marking/importer-stock/1', '1:2'])
  })
})

describe('отправка', () => {
  async function openDialog() {
    pick65()
    const actor = await openStock()
    await actor.click(within(bar()).getByRole('button', { name: 'Ввести в оборот 65 кодов' }))
    return actor
  }
  const main = () => within(dialog()).getByRole('button', { name: /^Ввести в оборот|Вводим в оборот/ })

  it('окно: заголовок, по строке на файл в порядке «Склада», «Всего», предупреждение', async () => {
    await openDialog()

    expect(within(dialog()).getByRole('heading', { name: 'Ввести в оборот 65 кодов из 2 файлов?' })).toBeTruthy()
    expect(dialog().getAttribute('aria-modal')).toBe('true')
    const table = within(dialog()).getByRole('table', { name: 'Выбранные коды' })
    expect([...table.querySelectorAll('tbody tr, tfoot tr')].map((tr) => [...tr.children].map((cell) => cell.textContent))).toEqual([
      ['Обувь осень, партия 3.xlsx', 'целиком, 1 строка', '40'],
      ['999-202782销售单(1).xlsx', '2 строки из 3', '25'],
      ['Всего', '', '65'],
    ])
    expect(within(dialog()).getByText('Отменить ввод в оборот нельзя.')).toBeTruthy()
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
    expect(document.activeElement).toBe(within(bar()).getByRole('button', { name: 'Ввести в оборот 65 кодов' }))
  })

  it('во время отправки: обе кнопки недоступны, «Вводим в оборот…», Esc и щелчок по затемнению не закрывают', async () => {
    send.mockReturnValue(new Promise(() => {}))
    const actor = await openDialog()

    await actor.click(main())
    expect([within(dialog()).getByRole('button', { name: 'Вернуться' }), main()].map((button) => (button as HTMLButtonElement).disabled)).toEqual([true, true])
    expect(main().textContent).toContain('Вводим в оборот…')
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

  it('одним запросом — выбор из нескольких файлов с ключом запроса; двойной щелчок — один запрос', async () => {
    send.mockResolvedValue(created())
    const actor = await openDialog()

    await actor.dblClick(main())
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0]).toEqual([{ fileId: 3, sourceRow: 2, count: 5 }, { fileId: 3, sourceRow: 3, count: 20 }, { fileId: 2, sourceRow: 1, count: 40 }])
    expect(sendKey(0)).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
  })

  it('успех: окно закрыто, выбор сброшен, склад перечитан, в полосе итог, фокус на полосе; новый выбор убирает итог', async () => {
    send.mockResolvedValue(created())
    const actor = await openDialog()

    await actor.click(main())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(stockSelection.get()).toEqual({})
    const status = within(bar()).getByRole('status')
    expect(status.textContent).toBe('65 кодов введены в оборот')
    expect(document.activeElement).toBe(bar())
    expect(stock).toHaveBeenCalledTimes(2)
    // Перечитано тихо: заготовки загрузки не было, страница на месте.
    expect(screen.queryByText('Загружаем склад…')).toBeNull()

    await actor.click(screen.getByRole('checkbox', { name: `Отметить файл ${FILES[1][0]}` }))
    expect(within(bar()).getByRole('status').textContent).toBe('')
    expect(within(steps()[0]).getByText('1 файл, 40 кодов')).toBeTruthy()
  })

  it('сбой сети: выбор на месте, ошибка в окне; повтор — с тем же ключом, в том числе после закрытия окна; изменили количество или состав — ключ новый', async () => {
    send.mockRejectedValue(new TypeError('Failed to fetch'))
    const actor = await openDialog()

    await actor.click(main())
    expect(within(dialog()).getByRole('alert').textContent).toBe('Не удалось ввести в оборот. Проверьте связь и попробуйте снова.')
    expect(Object.keys(stockSelection.get())).toHaveLength(3)
    expect(main().hasAttribute('disabled')).toBe(false)

    // Повтор: сначала — прошла ли прошлая (нет), затем запрос с тем же ключом.
    await actor.click(main())
    expect(byKey).toHaveBeenLastCalledWith(sendKey(0))
    expect(byKey.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[1])
    await actor.click(within(dialog()).getByRole('button', { name: 'Вернуться' }))
    await actor.click(within(bar()).getByRole('button', { name: 'Ввести в оборот 65 кодов' }))
    expect(within(dialog()).queryByRole('alert')).toBeNull()
    await actor.click(main())
    expect([sendKey(1), sendKey(2)]).toEqual([sendKey(0), sendKey(0)])
    expect(byKey).toHaveBeenCalledTimes(2)

    // Количество.
    await actor.click(within(dialog()).getByRole('button', { name: 'Вернуться' }))
    act(() => stockSelection.setCount('3:3', '19'))
    await actor.click(within(bar()).getByRole('button', { name: 'Ввести в оборот 64 кода' }))
    await actor.click(main())
    // Состав.
    await actor.click(within(dialog()).getByRole('button', { name: 'Вернуться' }))
    act(() => stockSelection.pickRows([sideRow(row(1, 2, 10))], true))
    await actor.click(within(bar()).getByRole('button', { name: 'Ввести в оборот 74 кода' }))
    await actor.click(main())

    expect(new Set([0, 3, 4].map(sendKey)).size).toBe(3)
  })

  it('без сбоя сети операцию по ключу не ищут', async () => {
    send.mockResolvedValueOnce(created())
    const actor = await openDialog()
    await actor.click(main())

    pick65()
    send.mockRejectedValueOnce(Object.assign(new Error('Неверный состав'), { status: 400 }))
    await act(async () => { await Promise.resolve() })
    await actor.click(within(bar()).getByRole('button', { name: 'Ввести в оборот 65 кодов' }))
    await actor.click(main())
    expect(send).toHaveBeenCalledTimes(2)
    expect(byKey).not.toHaveBeenCalled()
  })

  describe('ответ на запрос потерян', () => {
    async function lose() {
      send.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      const actor = await openDialog()
      await actor.click(main())
      expect(within(dialog()).getByRole('alert').textContent).toBe('Не удалось ввести в оборот. Проверьте связь и попробуйте снова.')
      return actor
    }

    it('изменили выбор — действие сначала ищет операцию по прежнему ключу; найдена — это итог, второй операции нет', async () => {
      const actor = await lose()
      const first = sendKey(0)
      await actor.click(within(dialog()).getByRole('button', { name: 'Вернуться' }))
      act(() => stockSelection.setCount('3:3', '19'))
      act(() => stockSelection.pickRows([sideRow(row(1, 2, 10))], true))
      byKey.mockResolvedValue(created())

      await actor.click(within(bar()).getByRole('button', { name: 'Ввести в оборот 74 кода' }))
      await actor.click(main())
      expect(byKey).toHaveBeenCalledWith(first)
      expect(send).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(within(bar()).getByRole('status').textContent).toBe('65 кодов введены в оборот')
      expect([stockSelection.get(), stockSelection.unconfirmedKey()]).toEqual([{}, null])
    })

    it('склад перечитан сам (остаток меньше, сверка уменьшила выбор) — тихая проверка нашла операцию: итог, выбор сброшен, второй операции нет', async () => {
      const actor = await lose()
      const first = sendKey(0)
      await actor.click(within(dialog()).getByRole('button', { name: 'Вернуться' }))
      cleanup()
      // Первая операция прошла: доступно меньше, сверка при загрузке уменьшит выбор.
      stock.mockResolvedValue(rows().map((one) => one.fileId === 2 ? { ...one, accepted: 0 } : one))
      byKey.mockResolvedValue(created())

      await openStock()
      await screen.findByText('65 кодов введены в оборот')
      expect(byKey).toHaveBeenCalledTimes(1)
      expect(byKey).toHaveBeenCalledWith(first)
      expect(send).toHaveBeenCalledTimes(1)
      expect(stockSelection.get()).toEqual({})
    })

    it('операции нет — повтор: подпись та же — тот же ключ, изменилась — новый', async () => {
      const actor = await lose()
      // Повтор снова без ответа: ключ остаётся неподтверждённым.
      send.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await actor.click(main())
      expect(byKey).toHaveBeenCalledTimes(1)
      expect(sendKey(1)).toBe(sendKey(0))
      expect(stockSelection.unconfirmedKey()).toBe(sendKey(0))

      await actor.click(within(dialog()).getByRole('button', { name: 'Вернуться' }))
      act(() => stockSelection.setCount('3:3', '19'))
      send.mockRejectedValueOnce(Object.assign(new Error('Неверный состав'), { status: 400 }))
      await actor.click(within(bar()).getByRole('button', { name: 'Ввести в оборот 64 кода' }))
      await actor.click(main())
      expect(byKey).toHaveBeenCalledTimes(2)
      expect(sendKey(2)).not.toBe(sendKey(0))
      expect(stockSelection.unconfirmedKey()).toBeNull()
    })

    it('узнать не удалось — запроса нет, ошибка, выбор на месте; следующее нажатие снова начинает с проверки', async () => {
      const actor = await lose()
      byKey.mockRejectedValueOnce(new TypeError('Failed to fetch'))

      await actor.click(main())
      expect(send).toHaveBeenCalledTimes(1)
      expect(within(dialog()).getByRole('alert').textContent).toBe('Не удалось проверить, прошёл ли прошлый ввод в оборот. Проверьте связь и попробуйте снова.')
      expect(Object.keys(stockSelection.get())).toHaveLength(3)
      expect(main().hasAttribute('disabled')).toBe(false)

      byKey.mockResolvedValueOnce(created())
      await actor.click(main())
      expect(byKey).toHaveBeenCalledTimes(2)
      expect(send).toHaveBeenCalledTimes(1)
      expect(within(bar()).getByRole('status').textContent).toContain('введены в оборот')
    })

    it('во время проверки — «Вводим в оборот…», кнопки недоступны, окно не закрыть', async () => {
      const actor = await lose()
      byKey.mockReturnValueOnce(new Promise(() => {}))

      await actor.click(main())
      expect(main().textContent).toContain('Вводим в оборот…')
      expect(within(dialog()).getByRole('button', { name: 'Вернуться' }).hasAttribute('disabled')).toBe(true)
      await actor.keyboard('{Escape}')
      expect(screen.getByRole('dialog')).toBeTruthy()
      expect(send).toHaveBeenCalledTimes(1)
    })
  })

  it('ошибка сервера (400): текст сервера в окне, кнопки работают', async () => {
    server(answer(400, { error: { message: 'Неверный состав', field: 'items' } }))
    const actor = await openDialog()

    await actor.click(main())
    expect(within(dialog()).getByRole('alert').textContent).toBe('Неверный состав')
    expect(main().hasAttribute('disabled')).toBe(false)
    expect(within(dialog()).getByRole('button', { name: 'Вернуться' }).hasAttribute('disabled')).toBe(false)
  })

  it('кодов меньше (409): ничего не сделано, выбор уменьшен, строка без остатка убрана, окно показывает, что изменилось; снова — только по нажатию и с новым ключом', async () => {
    // 40 + 20 + 5 + 5 = 70; не хватило: у «Туфли» осталось 15, у «Кеды» — 0. Останется 40 + 15 + 5 = 60.
    stockSelection.add([{ fileId: 2, sourceRow: 1, count: 40 }, { fileId: 3, sourceRow: 3, count: 20 }, { fileId: 3, sourceRow: 4, count: 5 }, { fileId: 1, sourceRow: 2, count: 5 }])
    // Тело — как у сервера: список нехватки внутри error.
    server(answer(409, { error: { message: 'Кодов меньше, чем выбрано', short: [{ fileId: 3, sourceRow: 3, stock: 15 }, { fileId: 1, sourceRow: 2, stock: 0 }] } }), answer(201, created({ codeCount: 60 })))
    const actor = await openStock()
    await actor.click(within(bar()).getByRole('button', { name: 'Ввести в оборот 70 кодов' }))
    stock.mockResolvedValue(rows().map((one) => one.fileId === 3 && one.sourceRow === 3 ? { ...one, accepted: 15 } : one.fileId === 1 && one.sourceRow === 2 ? { ...one, accepted: 0 } : one))

    await actor.click(main())
    expect(send).toHaveBeenCalledTimes(1)
    expect(stockSelection.get()).toEqual({ '2:1': '40', '3:3': '15', '3:4': '5' })
    expect(within(dialog()).getByRole('heading', { name: 'Кодов не в обороте меньше, чем вы выбрали' })).toBeTruthy()
    expect(within(dialog()).getByText('Пока вы выбирали, остаток изменился. Мы уменьшили количество, проверьте его.')).toBeTruthy()
    const changed = within(dialog()).getByRole('table', { name: 'Где изменился остаток' })
    expect([...changed.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((cell) => cell.textContent))).toEqual([
      ['Туфли, 12F2-2-1106999-202782销售单(1).xlsx', 'выбрано 20', 'на складе 15'],
      ['Кеды, K-2Детская обувь, партия 1.xlsx', 'выбрано 5', 'на складе нет, строка убрана'],
    ])
    expect(within(dialog()).getByText('Остальные коды без изменений. Всего к отправке 60 кодов.')).toBeTruthy()
    // Склад перечитан тихо.
    expect(stock).toHaveBeenCalledTimes(2)

    await actor.click(within(dialog()).getByRole('button', { name: 'Ввести в оборот 60 кодов' }))
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][0]).toEqual([{ fileId: 3, sourceRow: 3, count: 15 }, { fileId: 3, sourceRow: 4, count: 5 }, { fileId: 2, sourceRow: 1, count: 40 }])
    expect(sendKey(1)).not.toBe(sendKey(0))
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).requestKey).toBe(sendKey(1))
  })

  it('409, а нехватка не про этот выбор — обычная ошибка с текстом сервера, выбор как был', async () => {
    pick65()
    server(answer(409, { error: { message: 'Остаток изменился', short: [{ fileId: 1, sourceRow: 1, stock: 3 }, { fileId: 2, sourceRow: 1, stock: 40 }] } }))
    const actor = await openStock()
    await actor.click(within(bar()).getByRole('button', { name: 'Ввести в оборот 65 кодов' }))
    await actor.click(main())

    expect(within(dialog()).getByRole('alert').textContent).toBe('Остаток изменился')
    expect(within(dialog()).queryByRole('table', { name: 'Где изменился остаток' })).toBeNull()
    expect(Object.keys(stockSelection.get())).toHaveLength(3)
  })

  it('409, а делать больше нечего — «Этих кодов на складе больше нет, отправлять нечего.» и одна кнопка', async () => {
    stockSelection.add([{ fileId: 1, sourceRow: 2, count: 5 }])
    server(answer(409, { error: { message: 'мало', short: [{ fileId: 1, sourceRow: 2, stock: 0 }] } }))
    const actor = await openStock()
    await actor.click(within(bar()).getByRole('button', { name: 'Ввести в оборот 5 кодов' }))
    // После перечитывания доступного ничего не осталось: полосы нет, а окно — на месте.
    stock.mockResolvedValue(rows().map((one) => ({ ...one, accepted: 0 })))
    await actor.click(main())

    expect(within(dialog()).getByText('Этих кодов на складе больше нет, отправлять нечего.')).toBeTruthy()
    expect(within(dialog()).getAllByRole('button').map((button) => button.textContent)).toEqual(['Вернуться к выбору'])
    expect(screen.queryByRole('region', { name: 'Ввод в оборот' })).toBeNull()
    expect(stock).toHaveBeenCalledTimes(2)
  })

  it('409, делать нечего — «Вернуться к выбору»: кнопки действия нет, фокус на полосе, а не на странице', async () => {
    stockSelection.add([{ fileId: 1, sourceRow: 2, count: 5 }])
    server(answer(409, { error: { message: 'мало', short: [{ fileId: 1, sourceRow: 2, stock: 0 }] } }))
    const actor = await openStock()
    await actor.click(within(bar()).getByRole('button', { name: 'Ввести в оборот 5 кодов' }))
    await actor.click(main())

    await actor.click(within(dialog()).getByRole('button', { name: 'Вернуться к выбору' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(within(bar()).queryByRole('button', { name: /Ввести в оборот/ })).toBeNull()
    expect(document.activeElement).toBe(bar())
  })
})
