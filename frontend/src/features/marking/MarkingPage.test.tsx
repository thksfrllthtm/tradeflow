// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { MarkingCell, MarkingCheck, MarkingRemark, MarkingResult, markingApi } from './markingApi'
import { markingStore } from './markingStore'
import { MarkingPage } from './MarkingPage'

// Сеть и IndexedDB подменены; шапка с курсами валют не нужна — заглушка.
vi.mock('./markingApi', () => ({ markingApi: { parse: vi.fn(), check: vi.fn(), saveDecision: vi.fn(), exportXlsx: vi.fn() } }))
vi.mock('./markingStore', () => ({ markingStore: { load: vi.fn(), save: vi.fn() } }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const admin: User = { id: 7, name: 'Админ', email: 'admin@example.com', role: 'admin' }

const cell = (source: string, value: string, status: MarkingCell['status'], extra: Partial<MarkingCell> = {}): MarkingCell => ({ source, value, status, ...extra })

// 4 строки файла (2–5), 4 поля: три списка и текстовые размеры. Итог: исправлено 1, решил ИИ 1, ждёт ответа 5.
// Ждут ответа: «иск. кожа» в материале (строки 2, 3), пустой пол (строки 3, 4), размеры строки 3.
// Материал «иск. кожа» в строке 4 исправил словарь (другое значение), в строке 5 — подошёл как есть (ещё другое значение).
// Пол строки 2 решил ИИ.
function sample(extra: Partial<MarkingResult> = {}): MarkingResult {
  return {
    fileName: 'заказ.xlsx', sheets: ['Лист1'], sheet: 'Лист1',
    fields: [
      { key: 'brand', title: 'Торговая марка', options: ['Nike', 'Adidas'] },
      { key: 'upper', title: 'Материал верха', options: ['Искусственная кожа', 'Натуральная кожа', 'Текстиль', 'Шёлк'] },
      { key: 'gender', title: 'Пол', options: ['Мужской', 'Женский'] },
      { key: 'sizes', title: 'Размеры' },
    ],
    rows: [
      { sourceRow: 2, cells: {
        brand: cell('Nike', 'Nike', 'ok'),
        upper: cell('иск. кожа', '', 'ask', { options: ['Искусственная кожа'], note: 'не узнали материал' }),
        gender: cell('муж', 'Мужской', 'ai', { by: 'DeepSeek' }),
        sizes: cell('36-40', '36-40', 'ok'),
      } },
      { sourceRow: 3, cells: {
        brand: cell('Nike', 'Nike', 'ok'),
        upper: cell('Иск. Кожа', '', 'ask', { options: ['Искусственная кожа'] }),
        gender: cell('', '', 'ask', { options: ['Женский'] }),
        sizes: cell('36--41', '36--41', 'ask', { note: 'проверьте размеры' }),
      } },
      { sourceRow: 4, cells: {
        brand: cell('Nike', 'Nike', 'ok'),
        upper: cell('иск. кожа', 'Искусственная кожа', 'fixed'),
        gender: cell('', '', 'ask'),
        sizes: cell('40', '40', 'ok'),
      } },
      { sourceRow: 5, cells: {
        brand: cell('Adidas', 'Adidas', 'ok'),
        upper: cell('иск. кожа', 'иск. кожа', 'ok'),
        gender: cell('жен', 'Женский', 'ok'),
        sizes: cell('38', '38', 'ok'),
      } },
    ],
    ai: { used: ['DeepSeek'], error: '' },
    ...extra,
  }
}

// Все вопросы отвечены: ячейки ask стали ok, значения прежние.
function answered(): MarkingResult {
  const data = sample()
  for (const row of data.rows) for (const value of Object.values(row.cells)) if (value.status === 'ask') value.status = 'ok'
  return data
}

const parse = vi.mocked(markingApi.parse)
const saveDecision = vi.mocked(markingApi.saveDecision)
const exportXlsx = vi.mocked(markingApi.exportXlsx)
const check = vi.mocked(markingApi.check)
const load = vi.mocked(markingStore.load)
const save = vi.mocked(markingStore.save)

beforeEach(() => {
  vi.resetAllMocks()
  load.mockResolvedValue(undefined)
  save.mockResolvedValue(undefined)
  saveDecision.mockResolvedValue(undefined)
  exportXlsx.mockResolvedValue(undefined)
})
afterEach(cleanup)

type Ev = ReturnType<typeof userEvent.setup>
type Stage = 'Файл' | 'Таблица'

// Этапы: кнопки навигации «Этапы маркировки»; текущий — с aria-current="step".
const stages = () => screen.getByRole('navigation', { name: 'Этапы маркировки' })
const stageButton = (label: Stage) => within(stages()).getByRole('button', { name: new RegExp(label) }) as HTMLButtonElement
const currentStage = () => within(stages()).getAllByRole('button').find((button) => button.getAttribute('aria-current') === 'step')
const goStage = (user: Ev, label: Stage) => user.click(stageButton(label))
const downloadButton = () => screen.getByRole('button', { name: 'Скачать Excel' })

// Строка таблицы по номеру строки файла (подсказка у ячейки номера — «Строка N в файле»).
const tableRow = (sourceRow: number) => within(screen.getByRole('table')).getAllByRole('row')
  .find((tr) => (tr as HTMLTableRowElement).cells[0].title === `Строка ${sourceRow} в файле`) as HTMLTableRowElement
// Кнопка ячейки таблицы: «{поле}, строка N: {значение}» (N — номер строки таблицы).
const cellButton = (title: string, sourceRow: number) =>
  within(tableRow(sourceRow)).getByRole('button', { name: new RegExp(`^${title}, строка \\d+:`) })
// Окошко ячейки (портал в <body>) — по имени поля.
const dialog = (title: string) => screen.getByRole('dialog', { name: title })
const noDialog = () => expect(screen.queryByRole('dialog')).toBeNull()
async function openCell(user: Ev, title: string, sourceRow: number) {
  await user.click(cellButton(title, sourceRow))
  return dialog(title)
}
const optionNames = (popup: HTMLElement) => within(popup).queryAllByRole('option').map((option) => option.textContent)
const activeOption = (popup: HTMLElement) => within(popup).queryAllByRole('option').find((option) => option.getAttribute('aria-selected') === 'true')?.textContent
// Выбор пункта списка в окошке.
async function choose(user: Ev, title: string, sourceRow: number, option: string) {
  const popup = await openCell(user, title, sourceRow)
  await user.click(within(popup).getByRole('option', { name: option }))
}

// Страница открыта, восстановление из хранилища закончилось (поле файла стало доступно).
async function openPage() {
  const user = userEvent.setup()
  render(<MarkingPage user={admin} onLogout={() => undefined} />)
  const input = screen.getByLabelText('Excel поставщика') as HTMLInputElement
  await waitFor(() => expect(input.disabled).toBe(false))
  return { user, input }
}

async function uploadSample(result = sample()) {
  parse.mockResolvedValue(result)
  const page = await openPage()
  const file = new File(['xlsx'], 'заказ.xlsx')
  await page.user.upload(page.input, file)
  await screen.findByRole('table')
  return { ...page, file }
}

// Текст ячейки таблицы по номеру строки файла и заголовку поля (пустая — «выберите» / «укажите»).
function tableCell(sourceRow: number, title: string) {
  const table = screen.getByRole('table')
  const column = within(table).getAllByRole('columnheader').map((header) => header.textContent).indexOf(title)
  return tableRow(sourceRow).cells[column].textContent
}

const summary = () => screen.getByText(/^Строк:/).textContent

describe('MarkingPage', () => {
  describe('этапы и разбор', () => {
    it('после загрузки файла разбирает его и открывает «Таблицу» с итогом', async () => {
      const { file } = await uploadSample()

      expect(parse).toHaveBeenCalledTimes(1)
      expect(parse.mock.calls[0][0]).toBe(file)
      expect(parse.mock.calls[0][1]).toBeUndefined()
      expect(currentStage()).toBe(stageButton('Таблица'))
      expect(screen.queryByLabelText('Excel поставщика')).toBeNull()
      expect(summary()).toBe('Строк: 4 · исправлено: 1 · решил ИИ: 1 · ждёт ответа: 5')
      expect(within(screen.getByRole('table')).getAllByRole('columnheader').map((header) => header.textContent))
        .toEqual(['Строка', 'Торговая марка', 'Материал верха', 'Пол', 'Размеры'])
      expect(tableCell(5, 'Торговая марка')).toBe('Adidas')
    })

    it('без вопросов тоже открывается «Таблица», счётчика на этапе и подсказки у «Скачать Excel» нет', async () => {
      const data = sample()
      for (const row of data.rows) for (const value of Object.values(row.cells)) if (value.status === 'ask') value.status = 'ok'
      await uploadSample(data)

      expect(currentStage()).toBe(stageButton('Таблица'))
      expect(stageButton('Таблица').textContent).toBe('2Таблица')
      expect(stageButton('Таблица').getAttribute('title')).toBe('Таблица')
      expect(downloadButton().getAttribute('title')).toBeNull()
    })

    it('без файла — этап «Файл», «Таблица» недоступна, скачивать нечего', async () => {
      await openPage()

      expect(currentStage()).toBe(stageButton('Файл'))
      expect(stageButton('Таблица').disabled).toBe(true)
      expect(screen.queryByRole('button', { name: 'Скачать Excel' })).toBeNull()
      expect(screen.getByText('Excel поставщика → таблица для загрузки на m-ark.asia')).toBeTruthy()
    })

    it('на этапе «Таблица» — счётчик ячеек без ответа; у «Скачать Excel» — подсказка; оба уменьшаются после ответа', async () => {
      const { user } = await uploadSample()
      expect(stageButton('Таблица').textContent).toMatch(/Таблица5$/)
      expect(stageButton('Таблица').getAttribute('title')).toBe('Ждут ответа: 5')
      expect(downloadButton().getAttribute('title')).toBe('Остались ячейки без ответа: 5')

      await choose(user, 'Материал верха', 2, 'Текстиль')

      expect(stageButton('Таблица').textContent).toMatch(/Таблица3$/)
      expect(downloadButton().getAttribute('title')).toBe('Остались ячейки без ответа: 3')

      await choose(user, 'Пол', 3, 'Женский')
      const sizes = within(await openCell(user, 'Размеры', 3)).getByRole('textbox', { name: 'Размеры, строка 2' })
      await user.type(sizes, '{Enter}')

      expect(summary()).toBe('Строк: 4 · исправлено: 6 · решил ИИ: 1 · ждёт ответа: 0')
      expect(stageButton('Таблица').textContent).toBe('2Таблица')
      expect(downloadButton().getAttribute('title')).toBeNull()
    })

    it('пока идёт разбор другого листа, «Таблица» недоступна', async () => {
      const { user } = await uploadSample(sample({ sheets: ['Лист1', 'Лист2'] }))
      let finish: (value: MarkingResult) => void = () => undefined
      parse.mockReturnValue(new Promise((resolve) => { finish = resolve }))

      await goStage(user, 'Файл')
      await user.selectOptions(screen.getByRole('combobox', { name: 'Лист' }), 'Лист2')

      expect(stageButton('Таблица').disabled).toBe(true)
      expect(screen.getByRole('status').textContent).toBe('Разбираем файл…')
      finish(sample({ sheets: ['Лист1', 'Лист2'], sheet: 'Лист2' }))
      await waitFor(() => expect(currentStage()).toBe(stageButton('Таблица')))
      expect(stageButton('Таблица').disabled).toBe(false)
    })

    it('ошибка ИИ показывается предупреждением', async () => {
      await uploadSample(sample({ ai: { used: [], error: 'таймаут DeepSeek' } }))

      expect(screen.getByText('ИИ не ответил: таймаут DeepSeek, нерешённое оставлено человеку')).toBeTruthy()
    })

    it('без ошибки ИИ предупреждения нет', async () => {
      await uploadSample()

      expect(screen.queryByText(/ИИ не ответил/)).toBeNull()
    })

    it('ошибка разбора — текст ошибки, таблицы нет, остаёмся на этапе «Файл»', async () => {
      parse.mockRejectedValue(new Error('Файл повреждён'))
      const { user, input } = await openPage()

      await user.upload(input, new File(['x'], 'плохой.xlsx'))

      expect((await screen.findByRole('alert')).textContent).toBe('Файл повреждён')
      expect(screen.queryByRole('table')).toBeNull()
      expect(currentStage()).toBe(stageButton('Файл'))
      expect(stageButton('Таблица').disabled).toBe(true)
    })

    it('подзаголовок — имя файла и число строк', async () => {
      await uploadSample()

      expect(screen.getByText('заказ.xlsx · 4 строки')).toBeTruthy()
    })

    it('несколько листов — лист в подзаголовке; выбор листа (над зоной загрузки) разбирает тот же файл заново', async () => {
      const { user, file } = await uploadSample(sample({ sheets: ['Лист1', 'Лист2'] }))
      expect(screen.getByText('заказ.xlsx · лист «Лист1» · 4 строки')).toBeTruthy()
      expect(screen.queryByRole('combobox', { name: 'Лист' })).toBeNull()
      parse.mockResolvedValue(sample({ sheets: ['Лист1', 'Лист2'], sheet: 'Лист2' }))

      await goStage(user, 'Файл')
      const sheet = screen.getByRole('combobox', { name: 'Лист' })
      expect((sheet.closest('label') as HTMLElement).firstChild?.textContent).toBe('Лист')
      expect(sheet.compareDocumentPosition(screen.getByLabelText('Excel поставщика')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      await user.selectOptions(sheet, 'Лист2')

      expect(parse).toHaveBeenCalledTimes(2)
      expect(parse).toHaveBeenLastCalledWith(file, 'Лист2')
      expect(await screen.findByText('заказ.xlsx · лист «Лист2» · 4 строки')).toBeTruthy()
      expect(currentStage()).toBe(stageButton('Таблица'))
      await goStage(user, 'Файл')
      expect((screen.getByRole('combobox', { name: 'Лист' }) as HTMLSelectElement).value).toBe('Лист2')
    })

    it('один лист — выбора листа нет; зона загрузки с именем файла; «Скачать Excel» есть и на этапе «Файл»', async () => {
      const { user } = await uploadSample()

      await goStage(user, 'Файл')

      const zone = screen.getByLabelText('Excel поставщика').closest('label') as HTMLElement
      expect(within(zone).getByText('заказ.xlsx')).toBeTruthy()
      expect(within(zone).getByText('Перетащите другой файл .xlsx / .xls или нажмите, чтобы заменить')).toBeTruthy()
      expect(screen.queryByRole('combobox', { name: 'Лист' })).toBeNull()
      expect(downloadButton()).toBeTruthy()
    })

    it('сохранённый разбор восстанавливается без повторного разбора и открывает «Таблицу»', async () => {
      load.mockResolvedValue({ file: new File(['xlsx'], 'заказ.xlsx'), result: sample() })

      render(<MarkingPage user={admin} onLogout={() => undefined} />)

      await screen.findByRole('table')
      expect(currentStage()).toBe(stageButton('Таблица'))
      expect(load).toHaveBeenCalledWith(7)
      expect(parse).not.toHaveBeenCalled()
      expect(tableCell(5, 'Торговая марка')).toBe('Adidas')
      expect(summary()).toBe('Строк: 4 · исправлено: 1 · решил ИИ: 1 · ждёт ответа: 5')
    })

    it('после нового разбора окошко ячейки закрыто', async () => {
      const { user } = await uploadSample()
      await openCell(user, 'Материал верха', 2)

      // Переход и загрузка без указателя (щелчок мимо сам закрыл бы окошко) — проверяем сброс именно при разборе.
      fireEvent.click(stageButton('Файл'))
      noDialog()
      parse.mockResolvedValue(sample())
      fireEvent.change(screen.getByLabelText('Excel поставщика'), { target: { files: [new File(['xlsx'], 'новый.xlsx')] } })
      expect(parse).toHaveBeenCalledTimes(2)

      await waitFor(() => expect(currentStage()).toBe(stageButton('Таблица')))
      noDialog()
      expect(cellButton('Материал верха', 2).getAttribute('aria-expanded')).toBe('false')
    })
  })

  describe('окошко только на этапе «Таблица»', () => {
    it('переход на «Файл» без указателя (клавиатура) — окошка нет', async () => {
      const { user } = await uploadSample()
      await openCell(user, 'Материал верха', 2)

      fireEvent.click(stageButton('Файл'))

      expect(currentStage()).toBe(stageButton('Файл'))
      noDialog()
    })

    it('переход на «Файл» щелчком — окошка нет', async () => {
      const { user } = await uploadSample()
      await openCell(user, 'Материал верха', 2)

      await goStage(user, 'Файл')

      noDialog()
    })

    it('после возврата на «Таблицу» окошко само не открывается', async () => {
      const { user } = await uploadSample()
      await openCell(user, 'Материал верха', 2)

      fireEvent.click(stageButton('Файл'))
      fireEvent.click(stageButton('Таблица'))

      noDialog()
      expect(cellButton('Материал верха', 2).getAttribute('aria-expanded')).toBe('false')
    })
  })

  describe('прокрутка таблицы при открытом окошке', () => {
    const box = (top: number, bottom: number, left: number, right: number) =>
      ({ top, bottom, left, right, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) }) as DOMRect
    const place = (element: Element, rect: DOMRect) => { element.getBoundingClientRect = () => rect }

    // Обёртка 100–500 × 0–800; угловая th «Строка» (закреплена и сверху, и слева) — 100–140 × 0–60:
    // по ней низ шапки (140) и правый край закреплённого столбца (60). Ячейка «Материал верха», строка 2 — в заданном месте.
    // Возвращает обёртку для прокрутки.
    function layout(cell: DOMRect) {
      const table = screen.getByRole('table')
      const wrap = table.parentElement as HTMLElement
      place(wrap, box(100, 500, 0, 800))
      place(within(table).getAllByRole('columnheader')[0], box(100, 140, 0, 60))
      place(cellButton('Материал верха', 2), cell)
      return wrap
    }

    async function scrollWithCellAt(cell: DOMRect) {
      const { user } = await uploadSample()
      await openCell(user, 'Материал верха', 2)
      fireEvent.scroll(layout(cell))
    }

    it('ячейка частично под шапкой таблицы — окошко остаётся', async () => {
      await scrollWithCellAt(box(120, 150, 200, 300))

      expect(dialog('Материал верха')).toBeTruthy()
    })

    it('ячейка частично под закреплённым столбцом — окошко остаётся', async () => {
      await scrollWithCellAt(box(200, 230, 40, 140))

      expect(dialog('Материал верха')).toBeTruthy()
    })

    it('ячейка целиком выше низа шапки таблицы — окошко закрывается', async () => {
      await scrollWithCellAt(box(110, 140, 200, 300))

      noDialog()
      expect(cellButton('Материал верха', 2).getAttribute('aria-expanded')).toBe('false')
    })

    it('регрессия: thead уехал вверх вместе со строками, угловая th на месте — окошко закрывается', async () => {
      const { user } = await uploadSample()
      await openCell(user, 'Материал верха', 2)
      const wrap = layout(box(110, 140, 200, 300))
      // В браузере закреплены ячейки th, а сам thead прокручивается — его rect выше ячейки.
      place(within(screen.getByRole('table')).getAllByRole('rowgroup')[0], box(-200, -160, 0, 800))

      fireEvent.scroll(wrap)

      noDialog()
    })

    it('ячейка целиком ниже обёртки — окошко закрывается', async () => {
      await scrollWithCellAt(box(500, 530, 200, 300))

      noDialog()
    })

    it('ячейка целиком под закреплённым столбцом слева — окошко закрывается', async () => {
      await scrollWithCellAt(box(200, 230, 0, 60))

      noDialog()
    })

    it('ячейка целиком правее обёртки — окошко закрывается', async () => {
      await scrollWithCellAt(box(200, 230, 800, 900))

      noDialog()
    })

    it('прокрутка без открытого окошка ничего не ломает, окошко потом открывается', async () => {
      const { user } = await uploadSample()

      fireEvent.scroll(layout(box(110, 140, 200, 300)))

      noDialog()
      expect(summary()).toBe('Строк: 4 · исправлено: 1 · решил ИИ: 1 · ждёт ответа: 5')
      expect(await openCell(user, 'Материал верха', 2)).toBeTruthy()
    })
  })

  describe('ячейки и окошко', () => {
    it('ячейки — кнопки с полем, строкой и значением; пустые — «выберите» / «укажите»', async () => {
      const data = sample()
      data.rows[2].cells.sizes = cell('', '', 'ask')
      await uploadSample(data)

      const upper = cellButton('Материал верха', 2)
      expect(upper.getAttribute('aria-label')).toBe('Материал верха, строка 1: не заполнено')
      expect(upper.getAttribute('aria-haspopup')).toBe('dialog')
      expect(upper.getAttribute('aria-expanded')).toBe('false')
      expect(upper.textContent).toBe('выберите')
      expect(cellButton('Размеры', 4).textContent).toBe('укажите')
      expect(cellButton('Торговая марка', 5).getAttribute('aria-label')).toBe('Торговая марка, строка 4: Adidas')
    })

    it('столбец «Строка» нумерует строки таблицы с 1, номер строки файла — в подсказке', async () => {
      const data = sample()
      data.rows = data.rows.slice(1).map((row, index) => ({ ...row, sourceRow: 3 + index }))
      await uploadSample(data)

      const numbers = within(screen.getByRole('table')).getAllByRole('row').slice(1).map((tr) => (tr as HTMLTableRowElement).cells[0])
      expect(numbers.map((td) => td.textContent)).toEqual(['1', '2', '3'])
      expect(numbers.map((td) => td.title)).toEqual(['Строка 3 в файле', 'Строка 4 в файле', 'Строка 5 в файле'])
    })

    it('щелчок открывает окошко со сведениями, поиском, списком и флажком в подвале; повторный щелчок закрывает', async () => {
      const { user } = await uploadSample()

      const popup = await openCell(user, 'Материал верха', 2)

      expect(cellButton('Материал верха', 2).getAttribute('aria-expanded')).toBe('true')
      expect(screen.getByRole('table').contains(popup)).toBe(false)
      expect(within(popup).getByText('В файле')).toBeTruthy()
      // Текст из файла — отдельным элементом, без кавычек.
      expect(within(popup).getByText('иск. кожа')).toBeTruthy()
      expect(within(popup).queryByText(/«/)).toBeNull()
      expect(within(popup).getByText('не узнали материал')).toBeTruthy()
      // Чипов нет: предложенные — первыми пунктами списка.
      expect(within(popup).queryAllByRole('button')).toEqual([])
      expect(document.activeElement).toBe(within(popup).getByRole('combobox', { name: 'Поиск по списку' }))
      const list = within(popup).getByRole('listbox', { name: 'Материал верха' })
      expect(optionNames(list)).toEqual(['Искусственная кожа', 'Натуральная кожа', 'Текстиль', 'Шёлк'])
      const all = within(popup).getByRole('checkbox', { name: 'Во все 2 строки с таким же текстом' }) as HTMLInputElement
      expect(all.checked).toBe(true)
      expect(list.compareDocumentPosition(all) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

      await user.click(cellButton('Материал верха', 2))

      noDialog()
      expect(cellButton('Материал верха', 2).getAttribute('aria-expanded')).toBe('false')
    })

    it('решение ИИ: «Решил ИИ: …», одна такая ячейка — без флажка «Во все…»', async () => {
      const { user } = await uploadSample()

      const popup = await openCell(user, 'Пол', 2)

      expect(within(popup).getByText('В файле')).toBeTruthy()
      expect(within(popup).getByText('муж')).toBeTruthy()
      expect(within(popup).getByText('Решил ИИ: DeepSeek')).toBeTruthy()
      expect(within(popup).queryByRole('checkbox')).toBeNull()
    })

    it('пустой текст в файле — «В файле не указано» и флажок «…где в файле не указано»', async () => {
      const { user } = await uploadSample()

      const popup = await openCell(user, 'Пол', 3)

      expect(within(popup).getByText('В файле не указано')).toBeTruthy()
      expect((within(popup).getByRole('checkbox', { name: 'Во все 2 строки, где в файле не указано' }) as HTMLInputElement).checked).toBe(true)
    })

    it('флажок «Во все…» снят — ответ только в эту ячейку, на сервер не уходит', async () => {
      const { user } = await uploadSample()
      const popup = await openCell(user, 'Материал верха', 2)

      await user.click(within(popup).getByRole('checkbox', { name: 'Во все 2 строки с таким же текстом' }))
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      noDialog()
      expect(tableCell(2, 'Материал верха')).toBe('Текстиль')
      expect(tableCell(3, 'Материал верха')).toBe('выберите')
      expect(saveDecision).not.toHaveBeenCalled()
      expect(summary()).toBe('Строк: 4 · исправлено: 2 · решил ИИ: 1 · ждёт ответа: 4')
      // Оставшаяся ячейка с той же ошибкой — одна, флажка у неё нет.
      expect(within(await openCell(user, 'Материал верха', 3)).queryByRole('checkbox')).toBeNull()
    })

    it('выбор из списка — во все ячейки с той же ошибкой, запоминается один раз; окошко закрывается, фокус на ячейке', async () => {
      const { user } = await uploadSample()

      await choose(user, 'Материал верха', 2, 'Текстиль')

      noDialog()
      expect(document.activeElement).toBe(cellButton('Материал верха', 2))
      expect(tableCell(2, 'Материал верха')).toBe('Текстиль')
      expect(tableCell(3, 'Материал верха')).toBe('Текстиль')
      expect(saveDecision).toHaveBeenCalledTimes(1)
      expect(saveDecision).toHaveBeenCalledWith('upper', 'иск. кожа', 'Текстиль')
      expect(summary()).toBe('Строк: 4 · исправлено: 3 · решил ИИ: 1 · ждёт ответа: 3')
    })

    it('ответ не трогает ячейки с тем же текстом, но другим значением (словарь, «как есть»)', async () => {
      const { user } = await uploadSample()

      await choose(user, 'Материал верха', 2, 'Текстиль')

      expect(tableCell(4, 'Материал верха')).toBe('Искусственная кожа')
      expect(tableCell(5, 'Материал верха')).toBe('иск. кожа')
    })

    it('пустой запрос: предложенные первыми, подписи «Предложенные» и «Весь список» — не пункты списка', async () => {
      const { user } = await uploadSample()

      const list = within(await openCell(user, 'Материал верха', 2)).getByRole('listbox')

      const suggested = within(list).getByText('Предложенные')
      const rest = within(list).getByText('Весь список')
      expect(suggested.getAttribute('aria-hidden')).toBe('true')
      expect(rest.getAttribute('aria-hidden')).toBe('true')
      expect(optionNames(list)).not.toContain('Предложенные')
      // Порядок: «Предложенные» → «Искусственная кожа» → «Весь список» → остальные.
      const first = within(list).getByRole('option', { name: 'Искусственная кожа' })
      const second = within(list).getByRole('option', { name: 'Натуральная кожа' })
      expect(suggested.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(first.compareDocumentPosition(rest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(rest.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('при поиске подписей групп нет', async () => {
      const { user } = await uploadSample()
      const popup = await openCell(user, 'Материал верха', 2)

      await user.type(within(popup).getByRole('combobox', { name: 'Поиск по списку' }), 'кож')

      expect(within(popup).queryByText('Предложенные')).toBeNull()
      expect(within(popup).queryByText('Весь список')).toBeNull()
      expect(optionNames(popup)).toEqual(['Искусственная кожа', 'Натуральная кожа'])
    })

    it('без предложенных вариантов подписей групп нет', async () => {
      const { user } = await uploadSample()

      const popup = await openCell(user, 'Торговая марка', 5)

      expect(within(popup).queryByText('Предложенные')).toBeNull()
      expect(within(popup).queryByText('Весь список')).toBeNull()
      expect(optionNames(popup)).toEqual(['Nike', 'Adidas'])
    })

    it('текущее значение отмечено в списке (active и галочка), остальные — нет', async () => {
      const { user } = await uploadSample()

      const popup = await openCell(user, 'Торговая марка', 5)

      const current = within(popup).getByRole('option', { name: 'Adidas' })
      const other = within(popup).getByRole('option', { name: 'Nike' })
      expect(current.classList.contains('active')).toBe(true)
      expect(current.querySelector('svg')).not.toBeNull()
      expect(other.classList.contains('active')).toBe(false)
      expect(other.querySelector('svg')).toBeNull()
    })

    it('предложенный вариант (первый пункт списка) выбирается щелчком', async () => {
      const { user } = await uploadSample()

      const popup = await openCell(user, 'Материал верха', 3)
      expect(optionNames(popup)[0]).toBe('Искусственная кожа')
      await user.click(within(popup).getByRole('option', { name: 'Искусственная кожа' }))

      noDialog()
      expect(tableCell(2, 'Материал верха')).toBe('Искусственная кожа')
      expect(tableCell(3, 'Материал верха')).toBe('Искусственная кожа')
      expect(saveDecision).toHaveBeenCalledWith('upper', 'Иск. Кожа', 'Искусственная кожа')
      expect(document.activeElement).toBe(cellButton('Материал верха', 3))
    })

    it('пустой текст из файла: ответ применяется, но на сервер не уходит', async () => {
      const { user } = await uploadSample()

      await choose(user, 'Пол', 3, 'Женский')

      expect(tableCell(3, 'Пол')).toBe('Женский')
      expect(tableCell(4, 'Пол')).toBe('Женский')
      expect(saveDecision).not.toHaveBeenCalled()
    })

    it('поиск — по всем словам, без учёта регистра и ё/е; ничего не нашлось — «Ничего не найдено»', async () => {
      const { user } = await uploadSample()
      const popup = await openCell(user, 'Материал верха', 2)
      const search = within(popup).getByRole('combobox', { name: 'Поиск по списку' })

      await user.type(search, 'КОЖ')
      expect(optionNames(popup)).toEqual(['Искусственная кожа', 'Натуральная кожа'])

      await user.clear(search)
      await user.type(search, 'кожа натур')
      expect(optionNames(popup)).toEqual(['Натуральная кожа'])

      await user.clear(search)
      await user.type(search, 'шелк')
      expect(optionNames(popup)).toEqual(['Шёлк'])

      await user.clear(search)
      await user.type(search, 'ШЁЛК')
      expect(optionNames(popup)).toEqual(['Шёлк'])

      await user.clear(search)
      await user.type(search, 'войлок')
      expect(optionNames(popup)).toEqual([])
      expect(within(popup).getByText('Ничего не найдено')).toBeTruthy()
      // Enter при пустом списке ничего не выбирает.
      await user.keyboard('{Enter}')
      expect(dialog('Материал верха')).toBeTruthy()
      expect(saveDecision).not.toHaveBeenCalled()
    })

    it('при вводе активен первый найденный, Enter выбирает его', async () => {
      const { user } = await uploadSample()
      const popup = await openCell(user, 'Материал верха', 2)

      await user.type(within(popup).getByRole('combobox', { name: 'Поиск по списку' }), 'текс')
      expect(activeOption(popup)).toBe('Текстиль')
      await user.keyboard('{Enter}')

      noDialog()
      expect(tableCell(2, 'Материал верха')).toBe('Текстиль')
      expect(saveDecision).toHaveBeenCalledWith('upper', 'иск. кожа', 'Текстиль')
    })

    it('стрелки ходят по списку по кругу, Enter выбирает активный пункт', async () => {
      const { user } = await uploadSample()
      const popup = await openCell(user, 'Материал верха', 2)
      const search = within(popup).getByRole('combobox', { name: 'Поиск по списку' })
      expect(activeOption(popup)).toBeUndefined()

      await user.keyboard('{ArrowUp}')
      expect(activeOption(popup)).toBe('Шёлк')
      await user.keyboard('{ArrowDown}')
      expect(activeOption(popup)).toBe('Искусственная кожа')
      await user.keyboard('{ArrowUp}')
      expect(activeOption(popup)).toBe('Шёлк')
      // Из предложенного «Искусственная кожа» — сразу в «Натуральная кожа», сквозь подпись «Весь список».
      await user.keyboard('{ArrowDown}{ArrowDown}')
      expect(activeOption(popup)).toBe('Натуральная кожа')
      expect(within(popup).getByText('Весь список')).toBeTruthy()
      const active = within(popup).getByRole('option', { name: 'Натуральная кожа' })
      expect(search.getAttribute('aria-activedescendant')).toBe(active.id)

      await user.keyboard('{Enter}')

      noDialog()
      expect(tableCell(2, 'Материал верха')).toBe('Натуральная кожа')
      expect(tableCell(3, 'Материал верха')).toBe('Натуральная кожа')
      expect(document.activeElement).toBe(cellButton('Материал верха', 2))
    })

    it('при открытии заполненной ячейки под стрелками её текущее значение, стрелки идут от него', async () => {
      const { user } = await uploadSample()
      const popup = await openCell(user, 'Торговая марка', 5)
      const search = within(popup).getByRole('combobox', { name: 'Поиск по списку' })

      expect(activeOption(popup)).toBe('Adidas')
      expect(search.getAttribute('aria-activedescendant')).toBe(within(popup).getByRole('option', { name: 'Adidas' }).id)

      await user.keyboard('{ArrowUp}')
      expect(activeOption(popup)).toBe('Nike')
      await user.keyboard('{ArrowDown}')
      expect(activeOption(popup)).toBe('Adidas')
      // Enter на текущем значении — окошко закрывается, ничего не меняется и не запоминается.
      await user.keyboard('{Enter}')
      noDialog()
      expect(saveDecision).not.toHaveBeenCalled()
      expect(summary()).toBe('Строк: 4 · исправлено: 1 · решил ИИ: 1 · ждёт ответа: 5')
    })

    it('Enter при пустом запросе без стрелок ничего не выбирает', async () => {
      const { user } = await uploadSample()
      await openCell(user, 'Материал верха', 2)

      await user.keyboard('{Enter}')

      expect(dialog('Материал верха')).toBeTruthy()
      expect(saveDecision).not.toHaveBeenCalled()
      expect(tableCell(2, 'Материал верха')).toBe('выберите')
    })

    it('Esc закрывает окошко без изменений, фокус возвращается на ячейку', async () => {
      const { user } = await uploadSample()
      const popup = await openCell(user, 'Материал верха', 2)
      await user.type(within(popup).getByRole('combobox', { name: 'Поиск по списку' }), 'текс')

      await user.keyboard('{Escape}')

      noDialog()
      expect(document.activeElement).toBe(cellButton('Материал верха', 2))
      expect(tableCell(2, 'Материал верха')).toBe('выберите')
      expect(saveDecision).not.toHaveBeenCalled()
      expect(summary()).toBe('Строк: 4 · исправлено: 1 · решил ИИ: 1 · ждёт ответа: 5')
    })

    it('исправление ячейки «как есть» и решённой ИИ — запоминается, счётчики итога меняются', async () => {
      const { user } = await uploadSample()

      await choose(user, 'Торговая марка', 5, 'Nike')
      expect(tableCell(5, 'Торговая марка')).toBe('Nike')
      expect(saveDecision).toHaveBeenLastCalledWith('brand', 'Adidas', 'Nike')
      // Строки 2–4 с «Nike» в файле — другой текст, не трогаются; ok → исправлено.
      expect(summary()).toBe('Строк: 4 · исправлено: 2 · решил ИИ: 1 · ждёт ответа: 5')

      await choose(user, 'Пол', 2, 'Женский')
      expect(tableCell(2, 'Пол')).toBe('Женский')
      expect(saveDecision).toHaveBeenLastCalledWith('gender', 'муж', 'Женский')
      expect(summary()).toBe('Строк: 4 · исправлено: 3 · решил ИИ: 0 · ждёт ответа: 5')
    })

    it('повторное исправление ответа человека — снова во все строки с этой ошибкой и снова запоминается', async () => {
      const { user } = await uploadSample()
      await choose(user, 'Материал верха', 2, 'Текстиль')

      await choose(user, 'Материал верха', 3, 'Натуральная кожа')

      expect(saveDecision).toHaveBeenCalledTimes(2)
      expect(saveDecision).toHaveBeenLastCalledWith('upper', 'Иск. Кожа', 'Натуральная кожа')
      expect(tableCell(2, 'Материал верха')).toBe('Натуральная кожа')
      expect(tableCell(3, 'Материал верха')).toBe('Натуральная кожа')
      expect(tableCell(4, 'Материал верха')).toBe('Искусственная кожа')
    })

    it('ячейка с текстом, который встречается в поле один раз, запоминается', async () => {
      const { user } = await uploadSample()

      // «муж» в поле «Пол» — только в строке 2: флажка нет, ответ годится для всех ячеек с этим текстом.
      const popup = await openCell(user, 'Пол', 2)
      expect(within(popup).queryByRole('checkbox')).toBeNull()
      await user.click(within(popup).getByRole('option', { name: 'Женский' }))

      expect(saveDecision).toHaveBeenCalledTimes(1)
      expect(saveDecision).toHaveBeenCalledWith('gender', 'муж', 'Женский')
    })

    it('одна ячейка, у которой есть ячейки с тем же текстом и другим значением, — только в таблице, не запоминается', async () => {
      const { user } = await uploadSample()

      // Строка 4: «иск. кожа» → «Искусственная кожа» (словарь); тот же текст ещё в строках 2, 3, 5 с другими значениями.
      await choose(user, 'Материал верха', 4, 'Текстиль')

      expect(saveDecision).not.toHaveBeenCalled()
      expect(tableCell(4, 'Материал верха')).toBe('Текстиль')
      expect(tableCell(2, 'Материал верха')).toBe('выберите')
      expect(tableCell(5, 'Материал верха')).toBe('иск. кожа')
    })

    it('во все строки с флажком → одна без флажка → она же ещё раз: меняется только она, новых запоминаний нет', async () => {
      const { user } = await uploadSample()

      await choose(user, 'Материал верха', 2, 'Текстиль')
      expect(saveDecision).toHaveBeenCalledTimes(1)
      expect(saveDecision).toHaveBeenLastCalledWith('upper', 'иск. кожа', 'Текстиль')

      const popup = await openCell(user, 'Материал верха', 2)
      await user.click(within(popup).getByRole('checkbox', { name: 'Во все 2 строки с таким же текстом' }))
      await user.click(within(popup).getByRole('option', { name: 'Натуральная кожа' }))
      expect(tableCell(2, 'Материал верха')).toBe('Натуральная кожа')
      expect(tableCell(3, 'Материал верха')).toBe('Текстиль')

      await choose(user, 'Материал верха', 2, 'Шёлк')

      expect(tableCell(2, 'Материал верха')).toBe('Шёлк')
      expect(tableCell(3, 'Материал верха')).toBe('Текстиль')
      expect(tableCell(4, 'Материал верха')).toBe('Искусственная кожа')
      expect(tableCell(5, 'Материал верха')).toBe('иск. кожа')
      expect(saveDecision).toHaveBeenCalledTimes(1)
    })

    it('после ответа выбранный вариант отмечен как текущий при повторном открытии', async () => {
      const { user } = await uploadSample()
      let popup = await openCell(user, 'Материал верха', 2)
      expect(within(popup).getByRole('option', { name: 'Текстиль' }).classList.contains('active')).toBe(false)
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      popup = await openCell(user, 'Материал верха', 2)

      expect(within(popup).getByRole('option', { name: 'Текстиль' }).classList.contains('active')).toBe(true)
      expect(within(popup).getByRole('option', { name: 'Искусственная кожа' }).classList.contains('active')).toBe(false)
    })

    it('выбор уже стоящего значения ничего не меняет и не запоминает', async () => {
      const { user } = await uploadSample()

      await choose(user, 'Торговая марка', 5, 'Adidas')

      noDialog()
      expect(saveDecision).not.toHaveBeenCalled()
      expect(tableCell(5, 'Торговая марка')).toBe('Adidas')
      expect(summary()).toBe('Строк: 4 · исправлено: 1 · решил ИИ: 1 · ждёт ответа: 5')
    })

    it('ошибка запоминания — предупреждение, ответ в таблице остаётся', async () => {
      saveDecision.mockRejectedValue(new Error('сеть недоступна'))
      const { user } = await uploadSample()

      await choose(user, 'Материал верха', 2, 'Текстиль')

      expect(await screen.findByText('Ответ не запомнен на будущее: сеть недоступна')).toBeTruthy()
      expect(tableCell(2, 'Материал верха')).toBe('Текстиль')
      expect(tableCell(3, 'Материал верха')).toBe('Текстиль')
    })
  })

  describe('текстовая ячейка', () => {
    it('окошко: сведения и поле с текущим значением; «Сохранить» меняет ячейку, на сервер не уходит', async () => {
      const { user } = await uploadSample()

      const popup = await openCell(user, 'Размеры', 3)
      const input = within(popup).getByRole('textbox', { name: 'Размеры, строка 2' }) as HTMLInputElement
      expect(input.value).toBe('36--41')
      expect(document.activeElement).toBe(input)
      expect(within(popup).getByText('В файле')).toBeTruthy()
      expect(within(popup).getByText('36--41')).toBeTruthy()
      expect(within(popup).getByText('проверьте размеры')).toBeTruthy()
      expect(within(popup).queryByRole('checkbox')).toBeNull()
      expect(within(popup).queryByRole('combobox')).toBeNull()

      await user.clear(input)
      await user.type(input, ' 36-41 ')
      await user.click(within(popup).getByRole('button', { name: 'Сохранить' }))

      noDialog()
      expect(document.activeElement).toBe(cellButton('Размеры', 3))
      expect(tableCell(3, 'Размеры')).toBe('36-41')
      expect(saveDecision).not.toHaveBeenCalled()
      expect(summary()).toBe('Строк: 4 · исправлено: 2 · решил ИИ: 1 · ждёт ответа: 4')
    })

    it('Enter сохраняет', async () => {
      const { user } = await uploadSample()
      const input = within(await openCell(user, 'Размеры', 3)).getByRole('textbox', { name: 'Размеры, строка 2' })

      await user.clear(input)
      await user.type(input, '36-41{Enter}')

      noDialog()
      expect(tableCell(3, 'Размеры')).toBe('36-41')
      expect(document.activeElement).toBe(cellButton('Размеры', 3))
      // Enter не «нажимает» кнопку ячейки, на которую вернулся фокус: окошко не открылось снова.
      expect(cellButton('Размеры', 3).getAttribute('aria-expanded')).toBe('false')
    })

    // Сохранить без правки и проверить: окошко закрыто, фокус на ячейке.
    async function saveUnchanged(user: Ev, title: string, sourceRow: number, key: 'click' | 'enter') {
      const popup = await openCell(user, title, sourceRow)
      if (key === 'click') await user.click(within(popup).getByRole('button', { name: 'Сохранить' }))
      else await user.keyboard('{Enter}')
      noDialog()
      expect(document.activeElement).toBe(cellButton(title, sourceRow))
    }

    it('вопрос (ask) с непустым значением: «Сохранить» без правки подтверждает — вопрос снят', async () => {
      const { user } = await uploadSample()

      await saveUnchanged(user, 'Размеры', 3, 'click')

      expect(tableCell(3, 'Размеры')).toBe('36--41')
      expect(summary()).toBe('Строк: 4 · исправлено: 2 · решил ИИ: 1 · ждёт ответа: 4')
    })

    it('вопрос (ask) с пустым значением: «Сохранить» без правки вопрос не снимает', async () => {
      const data = sample()
      data.rows[2].cells.sizes = cell('', '', 'ask')
      const { user } = await uploadSample(data)

      await saveUnchanged(user, 'Размеры', 4, 'click')

      expect(tableCell(4, 'Размеры')).toBe('укажите')
      expect(summary()).toBe('Строк: 4 · исправлено: 1 · решил ИИ: 1 · ждёт ответа: 6')
    })

    it('неизменённая ячейка «как есть» и исправленная — Enter без правки их не трогает', async () => {
      const data = sample()
      data.rows[3].cells.sizes = cell('38 р', '38', 'fixed')
      const { user } = await uploadSample(data)

      await saveUnchanged(user, 'Размеры', 2, 'enter')
      await saveUnchanged(user, 'Размеры', 5, 'enter')

      expect(summary()).toBe('Строк: 4 · исправлено: 2 · решил ИИ: 1 · ждёт ответа: 5')
      await user.click(downloadButton())
      const [, rows] = exportXlsx.mock.calls[0]
      expect(rows[0].cells.sizes).toEqual({ source: '36-40', value: '36-40', status: 'ok' })
      expect(rows[3].cells.sizes).toEqual({ source: '38 р', value: '38', status: 'fixed' })
    })

    it('Esc закрывает без сохранения', async () => {
      const { user } = await uploadSample()
      const input = within(await openCell(user, 'Размеры', 3)).getByRole('textbox', { name: 'Размеры, строка 2' })

      await user.clear(input)
      await user.type(input, '99')
      await user.keyboard('{Escape}')

      noDialog()
      expect(tableCell(3, 'Размеры')).toBe('36--41')
      expect(document.activeElement).toBe(cellButton('Размеры', 3))
      expect(summary()).toBe('Строк: 4 · исправлено: 1 · решил ИИ: 1 · ждёт ответа: 5')
    })
  })

  it('«Скачать Excel» отдаёт текущие строки — уже с ответом', async () => {
    const { user } = await uploadSample()
    await choose(user, 'Материал верха', 2, 'Текстиль')

    await user.click(downloadButton())

    expect(exportXlsx).toHaveBeenCalledTimes(1)
    const [fileName, rows] = exportXlsx.mock.calls[0]
    expect(fileName).toBe('заказ.xlsx')
    expect(rows.map((row) => row.cells.upper.value)).toEqual(['Текстиль', 'Текстиль', 'Искусственная кожа', 'иск. кожа'])
    expect(rows[0].cells.upper.status).toBe('fixed')
    expect(rows[0].cells.brand.value).toBe('Nike')
  })

  describe('проверка таблицы', () => {
    const checkButton = () => screen.getByRole('button', { name: 'Проверить' }) as HTMLButtonElement
    const remarksBlock = () => screen.queryByRole('region', { name: 'Замечания проверки' })
    const remarks: MarkingRemark[] = [
      { rows: [3], field: 'gender', text: 'Размеры детские, а пол не указан', suggestion: 'Женский', byPhoto: true },
      { rows: [5], field: 'upper', text: 'В файле «иск. кожа», значение не из списка' },
    ]

    it('с вопросами «Проверить» недоступна, без вопросов — доступна', async () => {
      await uploadSample()
      expect(checkButton().disabled).toBe(true)
      expect(checkButton().getAttribute('title')).toBe('Сначала ответьте на вопросы')
      cleanup()

      await uploadSample(answered())
      expect(checkButton().disabled).toBe(false)
      expect(checkButton().getAttribute('title')).toBeNull()
    })

    it('отправляет текущие строки, файл и лист; показывает замечания', async () => {
      check.mockResolvedValue({ remarks, checked: 3, ai: { used: ['first'], error: '' } })
      const { user, file } = await uploadSample(answered())
      await choose(user, 'Материал верха', 2, 'Текстиль')

      await user.click(checkButton())

      expect(check).toHaveBeenCalledTimes(1)
      const [rows, sent, sheet] = check.mock.calls[0]
      expect(rows.map((row) => row.cells.upper.value)).toEqual(['Текстиль', 'Текстиль', 'Искусственная кожа', 'иск. кожа'])
      expect(sent).toBe(file)
      expect(sheet).toBe('Лист1')
      const block = await screen.findByRole('region', { name: 'Замечания проверки' })
      expect(within(block).getAllByRole('listitem')).toHaveLength(2)
      expect(within(block).getByText('Строка 2 · Пол · по фото')).toBeTruthy()
      expect(within(block).getByText('Размеры детские, а пол не указан')).toBeTruthy()
      expect(within(block).getByText('предлагает: Женский')).toBeTruthy()
      expect(within(block).getByText('Строка 4 · Материал верха')).toBeTruthy()
      expect(within(block).getAllByText(/предлагает/)).toHaveLength(1)
    })

    it('строки замечания подписаны номерами строк таблицы, а не файла', async () => {
      check.mockResolvedValue({ remarks: [{ rows: [4, 5], field: 'upper', text: 'Разный материал' }], checked: 3, ai: { used: ['first'], error: '' } })
      const data = answered()
      data.rows = data.rows.slice(1)
      const { user } = await uploadSample(data)

      await user.click(checkButton())

      const block = await screen.findByRole('region', { name: 'Замечания проверки' })
      expect(within(block).getByText('Строки 2, 3 · Материал верха')).toBeTruthy()
    })

    it('выбор в замечании меняет только строки замечания, убирает замечание и не запоминается', async () => {
      check.mockResolvedValue({ remarks, checked: 3, ai: { used: ['first'], error: '' } })
      const { user } = await uploadSample(answered())
      await user.click(checkButton())
      const block = await screen.findByRole('region', { name: 'Замечания проверки' })

      await user.selectOptions(within(block).getByRole('combobox', { name: 'Пол, строка 2' }), 'Мужской')

      expect(tableCell(3, 'Пол')).toBe('Мужской')
      // Строка 4: тот же текст из файла и то же пустое значение, но в замечание не входит — не тронута.
      expect(tableCell(4, 'Пол')).toBe('выберите')
      expect(tableCell(2, 'Пол')).toBe('Мужской')
      expect(summary()).toBe('Строк: 4 · исправлено: 2 · решил ИИ: 1 · ждёт ответа: 0')
      expect(within(block).queryByText('Строка 2 · Пол · по фото')).toBeNull()
      expect(within(block).getAllByRole('listitem')).toHaveLength(1)
      expect(within(block).getByText('Строка 4 · Материал верха')).toBeTruthy()
      expect(saveDecision).not.toHaveBeenCalled()
    })

    it('замечаний нет — сколько сочетаний проверено', async () => {
      check.mockResolvedValue({ remarks: [], checked: 3, ai: { used: ['first'], error: '' } })
      const { user } = await uploadSample(answered())

      await user.click(checkButton())

      expect(await screen.findByText('Замечаний нет. Проверено сочетаний: 3')).toBeTruthy()
      expect(screen.queryByText(/Проверка неполная/)).toBeNull()
    })

    it('сбой ИИ при проверке — предупреждение «Проверка неполная»', async () => {
      check.mockResolvedValue({ remarks: [], checked: 1, ai: { used: ['first'], error: 'first: тайм-аут' } })
      const { user } = await uploadSample(answered())

      await user.click(checkButton())

      expect(await screen.findByText('Проверка неполная: first: тайм-аут')).toBeTruthy()
    })

    it('ошибка проверки — текст ошибки, замечаний нет', async () => {
      check.mockRejectedValue(new Error('ИИ выключен: проверка недоступна'))
      const { user } = await uploadSample(answered())

      await user.click(checkButton())

      expect((await screen.findByRole('alert')).textContent).toBe('ИИ выключен: проверка недоступна')
      expect(remarksBlock()).toBeNull()
      expect(checkButton().disabled).toBe(false)
    })

    it('новый разбор убирает замечания', async () => {
      check.mockResolvedValue({ remarks, checked: 3, ai: { used: ['first'], error: 'first: тайм-аут' } })
      const { user } = await uploadSample(answered())
      await user.click(checkButton())
      await screen.findByRole('region', { name: 'Замечания проверки' })

      fireEvent.click(stageButton('Файл'))
      parse.mockResolvedValue(answered())
      fireEvent.change(screen.getByLabelText('Excel поставщика'), { target: { files: [new File(['xlsx'], 'новый.xlsx')] } })
      await waitFor(() => expect(currentStage()).toBe(stageButton('Таблица')))

      expect(remarksBlock()).toBeNull()
      expect(screen.queryByText(/Проверка неполная/)).toBeNull()
    })

    it('ничего не проверено и замечаний нет — «Проверка не выполнена»', async () => {
      check.mockResolvedValue({ remarks: [], checked: 0, ai: { used: [], error: 'first: тайм-аут' } })
      const { user } = await uploadSample(answered())

      await user.click(checkButton())

      const block = await screen.findByRole('region', { name: 'Замечания проверки' })
      expect(within(block).getByText('Проверка не выполнена')).toBeTruthy()
      expect(within(block).queryByText(/Замечаний нет/)).toBeNull()
    })

    it('последнее замечание разобрано человеком — «Замечания разобраны»', async () => {
      check.mockResolvedValue({ remarks: [remarks[0]], checked: 3, ai: { used: ['first'], error: '' } })
      const { user } = await uploadSample(answered())
      await user.click(checkButton())
      const block = await screen.findByRole('region', { name: 'Замечания проверки' })

      await user.selectOptions(within(block).getByRole('combobox', { name: 'Пол, строка 2' }), 'Мужской')

      expect(within(block).queryAllByRole('listitem')).toHaveLength(0)
      expect(within(block).getByText('Замечания разобраны')).toBeTruthy()
      expect(within(block).queryByText(/Замечаний нет/)).toBeNull()
      expect(within(block).queryByText('Проверка не выполнена')).toBeNull()
    })

    it('ответ проверки, пришедший после нового разбора, не показывается', async () => {
      let finish: (value: MarkingCheck) => void = () => undefined
      check.mockReturnValue(new Promise((resolve) => { finish = resolve }))
      const { user } = await uploadSample(answered())
      await user.click(checkButton())
      expect(screen.getByRole('button', { name: 'Проверяем…' })).toBeTruthy()

      fireEvent.click(stageButton('Файл'))
      parse.mockResolvedValue(answered())
      fireEvent.change(screen.getByLabelText('Excel поставщика'), { target: { files: [new File(['xlsx'], 'новый.xlsx')] } })
      await waitFor(() => expect(currentStage()).toBe(stageButton('Таблица')))
      await act(async () => finish({ remarks, checked: 3, ai: { used: ['first'], error: '' } }))

      expect(remarksBlock()).toBeNull()
      expect(checkButton().disabled).toBe(false)
    })
  })

  describe('«Скопировать для сайта»', () => {
    function stubClipboard(writeText: (text: string) => Promise<void>) {
      // userEvent.setup ставит свою заглушку буфера — подменяем после него.
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    }

    it('кладёт таблицу в буфер как диапазон Excel и пишет, сколько строк', async () => {
      const { user } = await uploadSample(answered())
      const writeText = vi.fn().mockResolvedValue(undefined)
      stubClipboard(writeText)

      await user.click(screen.getByRole('button', { name: 'Скопировать для сайта' }))

      expect(writeText).toHaveBeenCalledTimes(1)
      expect(writeText).toHaveBeenCalledWith(
        'Торговая марка\tМатериал верха\tПол\tРазмеры\r\n' +
        'Nike\t\tМужской\t36-40\r\n' +
        'Nike\t\t\t36--41\r\n' +
        'Nike\tИскусственная кожа\t\t40\r\n' +
        'Adidas\tиск. кожа\tЖенский\t38\r\n')
      expect(await screen.findByText('Скопировано строк: 4. На сайте: обновите страницу (F5) и не щёлкайте по ячейкам → нажмите «Черновик» над таблицей → Tab 6 раз, пока вокруг таблицы не появится голубая рамка → Ctrl+V. Вставка идёт сверху вниз: уже имеющиеся черновики перезаписываются, недостающие сайт создаёт сам.')).toBeTruthy()
    })

    it('буфер недоступен — ошибка', async () => {
      const { user } = await uploadSample(answered())
      stubClipboard(vi.fn().mockRejectedValue(new Error('нет доступа')))

      await user.click(screen.getByRole('button', { name: 'Скопировать для сайта' }))

      expect((await screen.findByRole('alert')).textContent).toBe('Не удалось скопировать: нет доступа')
      expect(screen.queryByText(/Скопировано строк/)).toBeNull()
    })

    const copyButton = () => screen.getByRole('button', { name: 'Скопировать для сайта' }) as HTMLButtonElement

    it('с вопросами недоступна (подсказка «Сначала ответьте на вопросы»), буфер не трогается; без вопросов — доступна', async () => {
      await uploadSample()
      const writeText = vi.fn().mockResolvedValue(undefined)
      stubClipboard(writeText)

      expect(copyButton().disabled).toBe(true)
      expect(copyButton().getAttribute('title')).toBe('Сначала ответьте на вопросы')
      fireEvent.click(copyButton())
      await act(async () => undefined)
      expect(writeText).not.toHaveBeenCalled()
      expect(screen.queryByText(/Скопировано строк/)).toBeNull()
      cleanup()

      await uploadSample(answered())
      expect(copyButton().disabled).toBe(false)
      expect(copyButton().getAttribute('title')).toBeNull()
    })

    it('сообщение «Скопировано…» исчезает после ответа в ячейке', async () => {
      const { user } = await uploadSample(answered())
      stubClipboard(vi.fn().mockResolvedValue(undefined))
      await user.click(copyButton())
      expect(await screen.findByText(/^Скопировано строк: 4/)).toBeTruthy()

      await choose(user, 'Материал верха', 2, 'Текстиль')

      expect(screen.queryByText(/Скопировано строк/)).toBeNull()
    })

    it('сообщение «Скопировано…» исчезает после правки текстовой ячейки', async () => {
      const { user } = await uploadSample(answered())
      stubClipboard(vi.fn().mockResolvedValue(undefined))
      await user.click(copyButton())
      expect(await screen.findByText(/^Скопировано строк: 4/)).toBeTruthy()

      const input = within(await openCell(user, 'Размеры', 3)).getByRole('textbox', { name: 'Размеры, строка 2' })
      await user.clear(input)
      await user.type(input, '36-41{Enter}')

      expect(screen.queryByText(/Скопировано строк/)).toBeNull()
    })

    it('сообщение «Скопировано…» исчезает после правки по замечанию', async () => {
      check.mockResolvedValue({ remarks: [{ rows: [3], field: 'gender', text: 'Пол не указан', suggestion: 'Женский' }], checked: 3, ai: { used: ['first'], error: '' } })
      const { user } = await uploadSample(answered())
      stubClipboard(vi.fn().mockResolvedValue(undefined))
      await user.click(screen.getByRole('button', { name: 'Проверить' }))
      const block = await screen.findByRole('region', { name: 'Замечания проверки' })
      await user.click(copyButton())
      expect(await screen.findByText(/^Скопировано строк: 4/)).toBeTruthy()

      await user.selectOptions(within(block).getByRole('combobox', { name: 'Пол, строка 2' }), 'Женский')

      expect(tableCell(3, 'Пол')).toBe('Женский')
      expect(screen.queryByText(/Скопировано строк/)).toBeNull()
    })
  })
})
