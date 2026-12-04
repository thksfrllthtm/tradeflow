// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { User } from '@/shared/types/user'
import { MarkingCell, MarkingCheck, MarkingFile, MarkingRemark, MarkingRow, markingApi } from './markingApi'
import { MarkingPage } from './MarkingPage'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./markingApi', () => ({ markingApi: {
  file: vi.fn(), takeCreated: vi.fn(), saveFile: vi.fn(), changeSheet: vi.fn(), checkFile: vi.fn(), exportFile: vi.fn(), markExported: vi.fn(), saveDecision: vi.fn(),
  deleteDecision: vi.fn(), photos: vi.fn(), photoUrl: vi.fn(), robotData: vi.fn(), photoKinds: vi.fn(),
} }))
vi.mock('@/shared/components/AppHeader/AppHeader', () => ({ AppHeader: () => null }))

const admin: User = { id: 7, name: 'Админ', email: 'admin@example.com', role: 'admin' }

const cell = (source: string, value: string, status: MarkingCell['status'], extra: Partial<MarkingCell> = {}): MarkingCell => ({ source, value, status, ...extra })

// 4 строки файла (2–5), 4 поля: три списка и текстовые размеры. Итог: правки человека 0, ИИ 1, ждёт ответа 5,
// исправлено автоматически 1 (словарь).
// Ждут ответа: «иск. кожа» в материале (строки 2, 3), пустой пол (строки 3, 4), размеры строки 3.
// Материал «иск. кожа» в строке 4 исправил словарь (другое значение), в строке 5 — подошёл как есть (ещё другое значение).
// Пол строки 2 решил ИИ.
function sample(extra: Partial<MarkingFile> = {}): MarkingFile {
  return {
    id: 12, check: null, exportedAt: null, hasSource: true, photoKinds: true, createdByName: 'Alina', createdAt: '2026-11-28T10:00:00Z',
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
function answered(extra: Partial<MarkingFile> = {}): MarkingFile {
  const data = sample(extra)
  for (const row of data.rows) for (const value of Object.values(row.cells)) if (value.status === 'ask') value.status = 'ok'
  return data
}

// Артикул, детская и количества: длинные названия полей, в шапке — короткие. Строка 2: 10 коробок, пар в коробке и итого
// пусто (пары ждут ответа); строка 3 — артикул исправлен.
function counts(): MarkingFile {
  return sample({
    fields: [
      { key: 'article', title: 'Артикул' },
      { key: 'child', title: 'Продукция для детей/подростков', options: ['Да', 'Нет'] },
      { key: 'boxes', title: 'Количество коробок' },
      { key: 'pairsPerBox', title: 'Количество пар в одной коробке' },
      { key: 'totalPairs', title: 'Итого пар' },
    ],
    rows: [
      { sourceRow: 2, cells: {
        article: cell('A-1', 'A-1', 'ok'), child: cell('нет', 'Нет', 'ok'),
        boxes: cell('10', '10', 'ok'), pairsPerBox: cell('', '', 'ask'), totalPairs: cell('', '', 'ok'),
      } },
      { sourceRow: 3, cells: {
        article: cell('A 2', 'A-2', 'fixed'), child: cell('', '', 'ask'),
        boxes: cell('5', '5', 'ok'), pairsPerBox: cell('6', '6', 'ok'), totalPairs: cell('30', '30', 'ok'),
      } },
    ],
  })
}

const file = vi.mocked(markingApi.file)
const takeCreated = vi.mocked(markingApi.takeCreated)
const saveFile = vi.mocked(markingApi.saveFile)
const changeSheet = vi.mocked(markingApi.changeSheet)
const photoKinds = vi.mocked(markingApi.photoKinds)
const checkFile = vi.mocked(markingApi.checkFile)
const exportFile = vi.mocked(markingApi.exportFile)
const markExported = vi.mocked(markingApi.markExported)
const saveDecision = vi.mocked(markingApi.saveDecision)
const deleteDecision = vi.mocked(markingApi.deleteDecision)
const photos = vi.mocked(markingApi.photos)
const photoUrl = vi.mocked(markingApi.photoUrl)
const robotData = vi.mocked(markingApi.robotData)

beforeEach(() => {
  vi.resetAllMocks()
  saveFile.mockResolvedValue(undefined)
  saveDecision.mockResolvedValue(undefined)
  deleteDecision.mockResolvedValue(undefined)
  exportFile.mockResolvedValue(undefined)
  markExported.mockResolvedValue(undefined)
  photos.mockResolvedValue({})
  photoUrl.mockImplementation((id, row) => `/api/marking/files/${id}/photos/${row}`)
})
afterEach(cleanup)

type Ev = ReturnType<typeof userEvent.setup>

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
// Выбор пункта с областью ответа, выбранной вручную (у ячейки-не-вопроса по умолчанию «Ячейка»).
async function chooseIn(user: Ev, title: string, sourceRow: number, scope: string | RegExp, option: string) {
  const popup = await openCell(user, title, sourceRow)
  await user.click(scopeRadio(popup, scope))
  await user.click(within(popup).getByRole('option', { name: option }))
}
const SAME = /^Такой же текст/
// Карточка замечаний проверки; подписи групп («Строки 2, 3 · Материал верха») — текстом, номера строк в них — кнопки.
const remarksRegion = () => screen.getByRole('region', { name: 'Замечания проверки' })
const noRemarksRegion = () => screen.queryByRole('region', { name: 'Замечания проверки' })
// Строка «✓ Замечаний нет» (role status, вместо карточки, когда проверено и замечаний нет); нет — undefined.
const checkOk = () => screen.queryAllByRole('status').find((el) => el.classList.contains('mk-check-ok'))
const recheckInRow = () => within(checkOk() as HTMLElement).getByRole('button', { name: 'Проверить заново' })
// Кнопки шапки страницы (PageHead actions).
const headActions = () => document.querySelector('.dir-head-actions') as HTMLElement
// Проверено, замечаний нет: строка с одной кнопкой «Проверить заново» (вторичной), карточки нет, в шапке кнопки проверки нет.
function expectCheckOk() {
  const row = checkOk()
  expect(row).toBeTruthy()
  expect(within(row as HTMLElement).getByText('Замечаний нет')).toBeTruthy()
  expect(within(row as HTMLElement).getAllByRole('button')).toEqual([recheckInRow()])
  expect(recheckInRow().classList.contains('secondary')).toBe(true)
  expect(screen.getAllByRole('button', { name: 'Проверить заново' })).toHaveLength(1)
  expect(within(headActions()).queryByRole('button', { name: /^Провер/ })).toBeNull()
  expect(noRemarksRegion()).toBeNull()
  expect(screen.queryByText('Замечания разобраны')).toBeNull()
  expect(screen.queryByText(/Проверено сочетаний/)).toBeNull()
}
const captions = (block: HTMLElement) => within(block).queryAllByRole('listitem').map((li) => li.querySelector('.mk-check-text small')?.textContent)
// Группа в карточке замечаний — по подписи.
const remarkGroup = (caption: string) => within(remarksRegion()).getAllByRole('listitem').find((li) => li.querySelector('.mk-check-text small')?.textContent === caption) as HTMLElement
// Кнопка окошка группы: «Другое ▾» (есть подсказка) или «Изменить ▾» (нет).
const otherButton = (item: HTMLElement) => within(item).getByRole('button', { name: /^(Другое|Изменить) ▾$/ })
// Своё значение группе замечаний (по подписи группы): «Другое ▾» / «Изменить ▾» → пункт списка в окошке поля.
async function pickRemark(user: Ev, caption: string, title: string, option: string) {
  await user.click(otherButton(remarkGroup(caption)))
  await user.click(within(dialog(title)).getByRole('option', { name: option }))
}
function pickRemarkSync(caption: string, title: string, option: string) {
  fireEvent.click(otherButton(remarkGroup(caption)))
  fireEvent.click(within(dialog(title)).getByRole('option', { name: option }))
}

// Страница файла 12: сервер отдаёт result, таблица показана.
async function openFile(result = sample()) {
  file.mockResolvedValue(result)
  const user = userEvent.setup()
  render(<MarkingPage user={admin} fileId={12} onLogout={() => undefined} />)
  await screen.findByRole('table')
  return { user }
}

// Названия столбцов шапки: текст span.mk-th (без бейджа с числом вопросов); у «Строка» — весь текст.
const headerTitles = () => within(screen.getByRole('table')).getAllByRole('columnheader')
  .map((header) => header.querySelector('span.mk-th')?.textContent ?? header.textContent)
// Текст ячейки таблицы по номеру строки файла и (короткому) заголовку поля. Пустая с вопросом — «выберите» / «укажите», без вопроса — «—».
function tableTd(sourceRow: number, title: string) {
  return tableRow(sourceRow).cells[headerTitles().indexOf(title)]
}
const tableCell = (sourceRow: number, title: string) => tableTd(sourceRow, title).textContent
// Номера строк файла, видимых в таблице (с учётом фильтра), и их номера в столбце «Строка».
const visibleRows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1)
  .map((tr) => [(tr as HTMLTableRowElement).cells[0].title, (tr as HTMLTableRowElement).cells[0].textContent])
// Область ответа в окошке: переключатель «Куда» (radiogroup); нет переключателя — null.
const scopeGroup = (popup: HTMLElement) => within(popup).queryByRole('radiogroup', { name: 'Куда' })
const scopeRadios = (popup: HTMLElement) => { const group = scopeGroup(popup); return group ? within(group).getAllByRole('radio') : [] }
// Подпись варианта с числом через пробел: «Ячейка», «Такой же текст 2», «Пустые 1», «Весь столбец 4».
const scopeName = (radio: HTMLElement) => (radio.textContent ?? '').trim().replace(/(\D)\s*(\d+)$/, '$1 $2')
const scopeNames = (popup: HTMLElement) => scopeRadios(popup).map(scopeName)
function scopeRadio(popup: HTMLElement, name: string | RegExp) {
  const radio = scopeRadios(popup).find((item) => typeof name === 'string' ? scopeName(item) === name : name.test(scopeName(item)))
  if (!radio) throw new Error(`нет области «${name}», есть: ${scopeNames(popup).join(', ')}`)
  return radio
}
const checkedScope = (popup: HTMLElement) => { const radio = scopeRadios(popup).find((item) => item.getAttribute('aria-checked') === 'true'); return radio && scopeName(radio) }
// Пометка «ответ запомнится для следующих файлов» (сколько раз показана).
const rememberNotes = (popup: HTMLElement) => within(popup).queryAllByText(/ответ запомнится для следующих файлов/).length
// Ячейка, окошко которой открыто сейчас.
const expectOpen = (title: string, sourceRow: number) => {
  expect(dialog(title)).toBeTruthy()
  expect(cellButton(title, sourceRow).getAttribute('aria-expanded')).toBe('true')
}

// Вкладки фильтра строк: число СТРОК у вкладки по названию («Все 4» → 4); tabs() — все шесть одной строкой.
const TABS = ['Все', 'С вопросами', 'Правки человека', 'ИИ', 'ИИ заменил', 'С замечаниями']
function tabCount(name: string) {
  const radio = within(screen.getByRole('radiogroup', { name: 'Строки' })).getAllByRole('radio')
    .find((item) => item.textContent?.replace(/\s*\d+$/, '') === name)
  const count = radio?.textContent?.match(/(\d+)$/)?.[1]
  if (count === undefined) throw new Error(`нет числа у вкладки «${name}»`)
  return Number(count)
}
const tabs = () => TABS.map((name) => `${name} ${tabCount(name)}`).join(' · ')
// Без правок, вопросов, проверки: sample() — вопросы в строках 2, 3, 4, ИИ — строка 2.
const SAMPLE_TABS = 'Все 4 · С вопросами 3 · Правки человека 0 · ИИ 1 · ИИ заменил 0 · С замечаниями 0'
// Ячеек без ответа — подсказка у «Скачать Excel»; вопросов нет — подсказки нет.
const askCells = () => downloadButton().getAttribute('title')
// Сообщение об ошибке (role alert), текст которого начинается с prefix; нет — null.
// Выбранный лист в шапке (подзаголовка с листом нет — смену листа видно по выбору).
const sheetSelectValue = () => (screen.getByRole('combobox', { name: 'Лист' }) as HTMLSelectElement).value
// Подпись под кнопками «Проверить» и «Скопировать для сайта»; вопросов нет — null.
const hintText = () => document.querySelector('.mk-actions-hint')?.textContent ?? null
// Заголовок карточки замечаний (кнопка свёртывания) — текстом.
const remarksTitle = () => remarksRegion().querySelector('.mk-check-toggle')?.textContent?.trim()
const alertStarting = (prefix: string) => screen.queryAllByRole('alert').find((alert) => alert.textContent?.startsWith(prefix)) ?? null
// Обещание, которое тест завершает сам: запрос «висит», пока не вызван resolve или reject.
const deferred = () => {
  let resolve: () => void = () => undefined
  let reject: (reason: Error) => void = () => undefined
  const promise = new Promise<void>((ok, fail) => { resolve = () => ok(); reject = fail })
  return { promise, resolve, reject }
}

describe('MarkingPage', () => {
  describe('открытие и лист', () => {
    it('открывает файл по id: таблица с итогом сразу, заголовок — имя файла, подзаголовка «лист «…» · N строк» нет', async () => {
      await openFile()

      expect(file).toHaveBeenCalledWith(12)
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('заказ.xlsx')
      expect(screen.queryByText(/^лист «/)).toBeNull()
      expect(screen.queryByText(/4 строки/)).toBeNull()
      expect(document.querySelector('.dir-head-text p')).toBeNull()
      expect(screen.getByRole('link', { name: 'Все файлы' }).getAttribute('href')).toBe('/marking')
      expect(tabs()).toBe(SAMPLE_TABS)
      expect(headerTitles()).toEqual(['№', 'Торговая марка', 'Материал верха', 'Пол', 'Размеры'])
      expect(tableCell(5, 'Торговая марка')).toBe('Adidas')
      expect(screen.queryByLabelText('Excel поставщика')).toBeNull()
    })

    // Подпись «исправлено автоматически: M» в строке вкладок; нет — null.
    const autoLine = () => screen.queryByText(/^исправлено автоматически:/)?.textContent ?? null

    it('итог — числа строк во вкладках фильтра; словарь и прошлые решения — строкой «исправлено автоматически» (ячейки)', async () => {
      const data = sample()
      data.rows[0].cells.sizes = cell('36-40', '36-41', 'fixed', { by: 'человек' })
      data.rows[2].cells.sizes = cell('', '40', 'fixed', { by: 'расчёт' })
      data.rows[3].cells.brand = cell('adidas', 'Adidas', 'fixed', { by: 'решение', note: 'по прошлому решению' })
      data.rows[3].cells.sizes = cell('38 р', '38', 'fixed', { by: '' })
      await openFile(data)

      // Человек (строка 2) и расчёт (строка 4) — 2 строки; словарь строки 4, «решение» и пустой by в строке 5 — 3 ячейки автоматически.
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 2 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(autoLine()).toBe('исправлено автоматически: 3')
    })

    it('«исправлено автоматически» — в строке вкладок справа (mk-toolbar-end), перед кнопкой «Отменить правку»', async () => {
      await openFile()

      const auto = screen.getByText(/^исправлено автоматически:/)
      const end = auto.closest('.mk-toolbar-end') as HTMLElement
      expect(end).not.toBeNull()
      const undo = within(end).getByRole('button', { name: 'Отменить правку' })
      expect(auto.compareDocumentPosition(undo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      // Одна такая строка: прежней отдельной строки под вкладками нет.
      expect(screen.getAllByText(/^исправлено автоматически:/)).toHaveLength(1)
    })

    it('во вкладках «С вопросами», «Правки человека», «ИИ» — декоративная точка (aria-hidden), имена вкладок прежние', async () => {
      await openFile()
      const filter = screen.getByRole('radiogroup', { name: 'Строки' })

      for (const [name, count] of [['С вопросами', 3], ['Правки человека', 0], ['ИИ', 1]] as [string, number][]) {
        const radio = within(filter).getByRole('radio', { name: new RegExp(`^${name}\\s*${count}$`) })
        expect(radio.querySelector('[aria-hidden="true"]'), name).not.toBeNull()
      }
      expect(within(filter).getByRole('radio', { name: /^С вопросами/ })).toBeTruthy()
      for (const name of ['Все', 'С замечаниями']) {
        expect(within(filter).getByRole('radio', { name: new RegExp(`^${name}\\s*\\d+$`) }).querySelector('[aria-hidden="true"]'), name).toBeNull()
      }
      expect(tabs()).toBe(SAMPLE_TABS)
    })

    it('строки сводки «Строк: N · правки человека… · ИИ… · ждёт ответа…» нет', async () => {
      await openFile()

      expect(screen.queryByText(/^Строк:/)).toBeNull()
      expect(screen.queryByText(/ждёт ответа/)).toBeNull()
    })

    it('во вкладках — строки, а не ячейки: три вопроса в одной строке — «С вопросами 1»', async () => {
      const data = answered()
      data.rows[1].cells.upper.status = 'ask'
      data.rows[1].cells.gender.status = 'ask'
      data.rows[1].cells.sizes.status = 'ask'
      await openFile(data)

      expect(askCells()).toBe('Остались ячейки без ответа: 3')
      expect(tabs()).toBe('Все 4 · С вопросами 1 · Правки человека 0 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
    })

    it('исправленных автоматически нет — строки «исправлено автоматически» нет', async () => {
      const data = sample()
      data.rows[2].cells.upper = cell('иск. кожа', 'Искусственная кожа', 'fixed', { by: 'человек' })
      await openFile(data)

      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(autoLine()).toBeNull()
    })

    it('правка человека увеличивает «Правки человека», «исправлено автоматически» не меняется', async () => {
      const { user } = await openFile()
      expect(autoLine()).toBe('исправлено автоматически: 1')

      const input = within(await openCell(user, 'Размеры', 2)).getByRole('textbox')
      await user.clear(input)
      await user.type(input, '37{Enter}')

      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(autoLine()).toBe('исправлено автоматически: 1')

      // Правка поверх словарной (строка 4): ячейка переходит в правки человека, автоматических не остаётся — строки нет.
      await choose(user, 'Материал верха', 4, 'Текстиль')
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 2 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(autoLine()).toBeNull()
    })

    it('ответ на вопрос уменьшает «С вопросами», когда в строке не осталось вопросов', async () => {
      const { user } = await openFile()

      // Строка 3: три вопроса — после первого ответа строка ещё с вопросами.
      const sizes = within(await openCell(user, 'Размеры', 3)).getByRole('textbox')
      await user.type(sizes, '{Enter}')
      expect(tabCount('С вопросами')).toBe(3)
      expect(tabCount('Правки человека')).toBe(1)
      await user.keyboard('{Escape}')

      // Строка 2: единственный вопрос — верх, только эта ячейка.
      const popup = await openCell(user, 'Материал верха', 2)
      await user.click(scopeRadio(popup, 'Ячейка'))
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      expect(tabs()).toBe('Все 4 · С вопросами 2 · Правки человека 2 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
    })

    it('пока файл загружается — «Загружаем…»', async () => {
      file.mockReturnValue(new Promise(() => undefined))

      render(<MarkingPage user={admin} fileId={12} onLogout={() => undefined} />)

      expect(screen.getByRole('status').textContent).toBe('Загружаем…')
      expect(screen.queryByRole('table')).toBeNull()
    })

    it('файла нет (404) — сообщение и ссылка на список', async () => {
      file.mockRejectedValue(Object.assign(new Error('Файл не найден: его удалили или ссылка неверная'), { status: 404 }))

      render(<MarkingPage user={admin} fileId={12} onLogout={() => undefined} />)

      expect((await screen.findByRole('alert')).textContent).toMatch(/^Файл не найден/)
      expect(screen.getByRole('link', { name: 'Все файлы' }).getAttribute('href')).toBe('/marking')
      expect(screen.queryByRole('table')).toBeNull()
    })

    it('ошибка загрузки — текст ошибки, таблицы нет', async () => {
      file.mockRejectedValue(new Error('сеть недоступна'))

      render(<MarkingPage user={admin} fileId={12} onLogout={() => undefined} />)

      expect((await screen.findByRole('alert')).textContent).toBe('сеть недоступна')
      expect(screen.queryByRole('table')).toBeNull()
    })

    it('без вопросов подсказки у «Скачать Excel» нет', async () => {
      await openFile(answered())

      expect(downloadButton().getAttribute('title')).toBeNull()
    })

    it('у «Скачать Excel» — подсказка, сколько ячеек без ответа; уменьшается после ответа', async () => {
      const { user } = await openFile()
      expect(downloadButton().getAttribute('title')).toBe('Остались ячейки без ответа: 5')

      await choose(user, 'Материал верха', 2, 'Текстиль')

      expect(downloadButton().getAttribute('title')).toBe('Остались ячейки без ответа: 3')

      // Дальше — окошки следующих вопросов открываются сами: пол строки 3, затем размеры строки 3.
      await user.click(within(dialog('Пол')).getByRole('option', { name: 'Женский' }))
      const sizes = within(dialog('Размеры')).getByRole('textbox', { name: 'Размеры, строка 2' })
      await user.type(sizes, '{Enter}')

      expect(tabs()).toBe('Все 4 · С вопросами 0 · Правки человека 3 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(downloadButton().getAttribute('title')).toBeNull()
    })

    it('пока идёт разбор другого листа, таблица недоступна', async () => {
      const { user } = await openFile(sample({ sheets: ['Лист1', 'Лист2'] }))
      let finish: (value: MarkingFile) => void = () => undefined
      changeSheet.mockReturnValue(new Promise((resolve) => { finish = resolve }))

      await user.selectOptions(screen.getByRole('combobox', { name: 'Лист' }), 'Лист2')

      expect(screen.queryByRole('table')).toBeNull()
      expect(screen.getByRole('status').textContent).toBe('Разбираем файл…')
      await act(async () => finish(sample({ sheets: ['Лист1', 'Лист2'], sheet: 'Лист2' })))
      expect(screen.getByRole('table')).toBeTruthy()
    })

    it('ошибка ИИ показывается предупреждением', async () => {
      await openFile(sample({ ai: { used: [], error: 'таймаут DeepSeek' } }))

      expect(screen.getByText('ИИ не ответил: таймаут DeepSeek, нерешённое оставлено человеку')).toBeTruthy()
    })

    it('сразу после загрузки — ответ создания без лишнего GET, предупреждение ИИ видно; повторное открытие — GET', async () => {
      takeCreated.mockReturnValueOnce(sample({ ai: { used: [], error: 'таймаут DeepSeek' } }))
      file.mockResolvedValue(sample())

      render(<MarkingPage user={admin} fileId={12} onLogout={() => undefined} />)
      await screen.findByRole('table')

      expect(takeCreated).toHaveBeenCalledWith(12)
      expect(file).not.toHaveBeenCalled()
      expect(screen.getByText('ИИ не ответил: таймаут DeepSeek, нерешённое оставлено человеку')).toBeTruthy()
      cleanup()

      await openFile()
      expect(file).toHaveBeenCalledWith(12)
      expect(screen.queryByText(/ИИ не ответил/)).toBeNull()
    })

    it('без ошибки ИИ предупреждения нет', async () => {
      await openFile()

      expect(screen.queryByText(/ИИ не ответил/)).toBeNull()
    })

    it('несколько листов и исходник хранится — выбор листа разбирает файл заново на сервере', async () => {
      const { user } = await openFile(sample({ sheets: ['Лист1', 'Лист2'] }))
      changeSheet.mockResolvedValue(sample({ sheets: ['Лист1', 'Лист2'], sheet: 'Лист2' }))

      const sheet = screen.getByRole('combobox', { name: 'Лист' })
      expect((sheet.closest('label') as HTMLElement).firstChild?.textContent).toBe('Лист')
      await user.selectOptions(sheet, 'Лист2')

      expect(changeSheet).toHaveBeenCalledWith(12, 'Лист2')
      // Пока идёт разбор, таблицы нет; появилась — разбор закончен.
      await screen.findByRole('table')
      expect(screen.queryByText(/^лист «/)).toBeNull()
      expect((screen.getByRole('combobox', { name: 'Лист' }) as HTMLSelectElement).value).toBe('Лист2')
    })

    it('один лист или исходник не хранится — выбора листа нет', async () => {
      await openFile()
      expect(screen.queryByRole('combobox', { name: 'Лист' })).toBeNull()
      cleanup()

      await openFile(sample({ sheets: ['Лист1', 'Лист2'], hasSource: false }))
      expect(screen.queryByRole('combobox', { name: 'Лист' })).toBeNull()
    })

    const photoButton = () => screen.queryByRole('button', { name: 'Оценить по фото' })

    it('«Оценить по фото» — только когда исходный Excel хранится', async () => {
      await openFile()
      expect(photoButton()).toBeTruthy()
      cleanup()

      await openFile(sample({ hasSource: false }))
      expect(photoButton()).toBeNull()
    })

    it('оценка по фото выключена или модель не настроена — кнопки нет', async () => {
      await openFile(sample({ photoKinds: false }))
      expect(photoButton()).toBeNull()
    })

    it('«Оценить по фото» — POST, пока идёт таблицы нет, потом таблица и итог ИИ из ответа', async () => {
      const { user } = await openFile()
      let finish: (value: MarkingFile) => void = () => undefined
      photoKinds.mockReturnValue(new Promise((resolve) => { finish = resolve }))
      const next = sample({ ai: { used: ['Claude Sonnet'], error: 'таймаут Claude' } })
      next.rows[3].cells.brand = cell('Adidas', 'Nike', 'ai', { by: 'Claude Sonnet' })

      await user.click(photoButton() as HTMLElement)

      expect(photoKinds).toHaveBeenCalledWith(12)
      expect(saveFile).not.toHaveBeenCalled()
      expect(screen.queryByRole('table')).toBeNull()
      expect((screen.getByRole('button', { name: 'Смотрим фото…' }) as HTMLButtonElement).disabled).toBe(true)
      await act(async () => finish(next))
      expect(tableCell(5, 'Торговая марка')).toBe('Nike')
      expect(screen.getByText('ИИ не ответил: таймаут Claude, нерешённое оставлено человеку')).toBeTruthy()
      expect((photoButton() as HTMLButtonElement).disabled).toBe(false)
    })

    it('ошибка «Оценить по фото» — текст ошибки, таблица прежняя', async () => {
      const { user } = await openFile()
      photoKinds.mockRejectedValue(new Error('В файле нет фото'))

      await user.click(photoButton() as HTMLElement)

      expect((await screen.findByRole('alert')).textContent).toBe('В файле нет фото')
      expect(tableCell(5, 'Торговая марка')).toBe('Adidas')
    })

    it('ошибка смены листа — текст ошибки, таблица прежняя', async () => {
      const { user } = await openFile(sample({ sheets: ['Лист1', 'Лист2'] }))
      changeSheet.mockRejectedValue(new Error('Исходный файл не сохранён: загрузите его заново'))

      await user.selectOptions(screen.getByRole('combobox', { name: 'Лист' }), 'Лист2')

      expect((await screen.findByRole('alert')).textContent).toBe('Исходный файл не сохранён: загрузите его заново')
      expect(tableCell(5, 'Торговая марка')).toBe('Adidas')
    })

    it('после смены листа окошко ячейки закрыто', async () => {
      const { user } = await openFile(sample({ sheets: ['Лист1', 'Лист2'] }))
      await openCell(user, 'Материал верха', 2)
      changeSheet.mockResolvedValue(sample({ sheets: ['Лист1', 'Лист2'], sheet: 'Лист2' }))

      // Смена без указателя (щелчок мимо сам закрыл бы окошко) — проверяем сброс именно при разборе.
      fireEvent.change(screen.getByRole('combobox', { name: 'Лист' }), { target: { value: 'Лист2' } })
      noDialog()

      await screen.findByRole('table')
      expect(sheetSelectValue()).toBe('Лист2')
      noDialog()
      expect(cellButton('Материал верха', 2).getAttribute('aria-expanded')).toBe('false')
    })
  })

  describe('прокрутка таблицы при открытом окошке', () => {
    const box = (top: number, bottom: number, left: number, right: number) =>
      ({ top, bottom, left, right, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) }) as DOMRect
    const place = (element: Element, rect: DOMRect) => { element.getBoundingClientRect = () => rect }

    // Обёртка 100–500 × 0–800; угловая th «Строка» (закреплена и сверху, и слева) — 100–140 × 0–60:
    // по ней низ шапки (140) и правый край закреплённого столбца (60). Ячейка поля title (по умолчанию «Материал верха»), строка 2 — в заданном месте.
    // Возвращает обёртку для прокрутки.
    function layout(cell: DOMRect, title = 'Материал верха') {
      const table = screen.getByRole('table')
      const wrap = table.parentElement as HTMLElement
      place(wrap, box(100, 500, 0, 800))
      place(within(table).getAllByRole('columnheader')[0], box(100, 140, 0, 60))
      place(cellButton(title, 2), cell)
      return wrap
    }

    // Файл с артикулом (counts()): шапка «Артикул» в заданном месте, открыта ячейка поля title строки 2 в месте cell.
    async function scrollWithArticle(title: string, article: DOMRect, cell: DOMRect) {
      const { user } = await openFile(counts())
      await openCell(user, title, 2)
      const wrap = layout(cell, title)
      place(within(screen.getByRole('table')).getByRole('columnheader', { name: 'Артикул' }), article)
      fireEvent.scroll(wrap)
      return { wrap }
    }

    async function scrollWithCellAt(cell: DOMRect) {
      const { user } = await openFile()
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
      const { user } = await openFile()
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

    it('«Артикул» прилип к «Строке» (60–160): ячейка соседнего столбца целиком под ним — окошко закрывается', async () => {
      // Правее угловой (60), но не правее артикула (160).
      await scrollWithArticle('Продукция для детей/подростков', box(100, 140, 60, 160), box(200, 230, 100, 160))

      noDialog()
      expect(cellButton('Продукция для детей/подростков', 2).getAttribute('aria-expanded')).toBe('false')
    })

    it('«Артикул» прилип: ячейка соседнего столбца выглядывает из-под него — окошко остаётся', async () => {
      await scrollWithArticle('Продукция для детей/подростков', box(100, 140, 60, 160), box(200, 230, 100, 161))

      expect(dialog('Продукция для детей/подростков')).toBeTruthy()
    })

    it('«Артикул» ещё не прилип (едет со всеми): граница — правый край угловой, ячейка частично правее неё — окошко остаётся', async () => {
      // Если бы граница была по артикулу (400), ячейка 40–140 считалась бы скрытой.
      await scrollWithArticle('Продукция для детей/подростков', box(100, 140, 300, 400), box(200, 230, 40, 140))

      expect(dialog('Продукция для детей/подростков')).toBeTruthy()
    })

    it('открыта ячейка самого артикула: горизонтальная прокрутка её не закрывает, уход под шапку — закрывает', async () => {
      // Закреплённая ячейка по горизонтали не уезжает; даже если rect левее угловой или правее обёртки — окошко остаётся.
      const { wrap } = await scrollWithArticle('Артикул', box(100, 140, 60, 160), box(200, 230, 0, 60))
      expect(dialog('Артикул')).toBeTruthy()

      place(cellButton('Артикул', 2), box(200, 230, 800, 900))
      fireEvent.scroll(wrap)
      expect(dialog('Артикул')).toBeTruthy()

      place(cellButton('Артикул', 2), box(110, 140, 60, 160))
      fireEvent.scroll(wrap)
      noDialog()
    })

    it('прокрутка без открытого окошка ничего не ломает, окошко потом открывается', async () => {
      const { user } = await openFile()

      fireEvent.scroll(layout(box(110, 140, 200, 300)))

      noDialog()
      expect(tabs()).toBe(SAMPLE_TABS)
      expect(await openCell(user, 'Материал верха', 2)).toBeTruthy()
    })
  })

  describe('ячейки и окошко', () => {
    it('ячейки — кнопки с полем, строкой и значением; пустые — «выберите» / «укажите»', async () => {
      const data = sample()
      data.rows[2].cells.sizes = cell('', '', 'ask')
      await openFile(data)

      const upper = cellButton('Материал верха', 2)
      expect(upper.getAttribute('aria-label')).toBe('Материал верха, строка 1: не заполнено')
      expect(upper.getAttribute('aria-haspopup')).toBe('dialog')
      expect(upper.getAttribute('aria-expanded')).toBe('false')
      expect(upper.textContent).toBe('выберите')
      expect(cellButton('Размеры', 4).textContent).toBe('укажите')
      expect(cellButton('Торговая марка', 5).getAttribute('aria-label')).toBe('Торговая марка, строка 4: Adidas')
    })

    it('пустая ячейка: вопрос со списком — «выберите», без списка — «укажите»; без вопроса (ok, fixed) — «—»', async () => {
      const data = sample()
      data.rows[2].cells.sizes = cell('', '', 'ask')
      data.rows[0].cells.sizes = cell('36-40', '', 'ok')
      data.rows[3].cells.brand = cell('Adidas', '', 'fixed', { by: 'человек' })
      await openFile(data)

      expect(tableCell(3, 'Пол')).toBe('выберите')
      expect(tableCell(4, 'Размеры')).toBe('укажите')
      expect(tableCell(2, 'Размеры')).toBe('—')
      expect(tableCell(5, 'Торговая марка')).toBe('—')
      expect(cellButton('Размеры', 2).getAttribute('aria-label')).toBe('Размеры, строка 1: не заполнено')
    })

    it('короткие заголовки: полное название — в подсказке шапки, в подписях ячеек и в окошке', async () => {
      const { user } = await openFile(counts())

      const headers = within(screen.getByRole('table')).getAllByRole('columnheader')
      expect(headerTitles()).toEqual(['№', 'Артикул', 'Детская', 'Коробок', 'Пар в коробке', 'Итого пар'])
      // Бейдж с числом вопросов — только у столбцов с вопросами (детская строки 3, пары в коробке строки 2).
      expect(headers.map((header) => header.querySelector('.mk-col-ask')?.textContent ?? null)).toEqual([null, null, '1', null, '1', null])
      // Полное название — подсказкой на тексте заголовка (span.mk-th), не на th: над бейджем — только его подсказка.
      expect(headers.map((header) => header.getAttribute('title'))).toEqual(['Номер строки', null, null, null, null, null])
      expect(headers.slice(1).map((header) => header.querySelector('span.mk-th')?.getAttribute('title') ?? null))
        .toEqual([null, 'Продукция для детей/подростков', 'Количество коробок', 'Количество пар в одной коробке', null])
      expect(headers.slice(1).map((header) => header.querySelector('span.mk-th')?.textContent))
        .toEqual(['Артикул', 'Детская', 'Коробок', 'Пар в коробке', 'Итого пар'])
      expect(cellButton('Количество коробок', 2).getAttribute('aria-label')).toBe('Количество коробок, строка 1: 10')
      expect(cellButton('Количество пар в одной коробке', 2).textContent).toBe('укажите')

      const popup = await openCell(user, 'Продукция для детей/подростков', 3)
      expect(within(popup).getByRole('listbox', { name: 'Продукция для детей/подростков' })).toBeTruthy()
    })

    it('«Артикул» закреплён: у таблицы mk-pin-article, у шапки и ячеек артикула — mk-article (вместе со статусом)', async () => {
      await openFile(counts())

      expect(screen.getByRole('table').classList.contains('mk-pin-article')).toBe(true)
      const article = within(screen.getByRole('table')).getByRole('columnheader', { name: 'Артикул' })
      expect(article.className).toBe('mk-article')
      expect(tableRow(2).cells[1].className).toBe('mk-article')
      // Артикул строки 3 исправлен автоматически (by пустой) — без зелёного фона, только закрепление.
      expect([...tableRow(3).cells[1].classList].sort()).toEqual(['mk-article'])
      expect(tableRow(3).cells[1].title).toBe('Исправлено автоматически')
      expect([...tableRow(2).cells[1].classList].sort()).toEqual(['mk-article'])
      // Другие столбцы не закреплены.
      expect(tableRow(3).cells[2].className).toBe('mk-ask')
      expect(document.querySelectorAll('.mk-article')).toHaveLength(3)
    })

    it('без поля «Артикул» таблица не закрепляет столбец', async () => {
      await openFile()

      expect(screen.getByRole('table').classList.contains('mk-pin-article')).toBe(false)
      expect(document.querySelector('.mk-article')).toBeNull()
    })

    it('столбец «Строка» нумерует строки таблицы с 1, номер строки файла — в подсказке', async () => {
      const data = sample()
      data.rows = data.rows.slice(1).map((row, index) => ({ ...row, sourceRow: 3 + index }))
      await openFile(data)

      const numbers = within(screen.getByRole('table')).getAllByRole('row').slice(1).map((tr) => (tr as HTMLTableRowElement).cells[0])
      expect(numbers.map((td) => td.textContent)).toEqual(['1', '2', '3'])
      expect(numbers.map((td) => td.title)).toEqual(['Строка 3 в файле', 'Строка 4 в файле', 'Строка 5 в файле'])
    })

    it('щелчок открывает окошко со сведениями, поиском, списком и областью ответа в подвале; повторный щелчок закрывает', async () => {
      const { user } = await openFile()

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
      // Область «Куда»: такая же ошибка ещё в строке 3 — по умолчанию «Такой же текст», ответ запомнится (пометка одна).
      const scope = scopeGroup(popup) as HTMLElement
      expect(scopeNames(popup)).toEqual(['Ячейка', 'Такой же текст 2', 'Пустые 2', 'Весь столбец 4'])
      expect(checkedScope(popup)).toBe('Такой же текст 2')
      expect(rememberNotes(popup)).toBe(1)
      expect(list.compareDocumentPosition(scope) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

      await user.click(cellButton('Материал верха', 2))

      noDialog()
      expect(cellButton('Материал верха', 2).getAttribute('aria-expanded')).toBe('false')
    })

    it('решение ИИ: «Решил ИИ: …»; ячейка не вопрос — по умолчанию «Ячейка», «Такой же текст 1» (запомнится) — на выбор', async () => {
      const { user } = await openFile()

      const popup = await openCell(user, 'Пол', 2)

      expect(within(popup).getByText('В файле')).toBeTruthy()
      expect(within(popup).getByText('муж')).toBeTruthy()
      expect(within(popup).getByText('Решил ИИ: DeepSeek')).toBeTruthy()
      expect(within(popup).queryByRole('checkbox')).toBeNull()
      // «муж» в поле один: same 1, но ответ запомнится — вариант виден. Пустые в поле есть (строки 3, 4), открытая заполнена.
      expect(scopeNames(popup)).toEqual(['Ячейка', 'Такой же текст 1', 'Пустые 2', 'Весь столбец 4'])
      expect(checkedScope(popup)).toBe('Ячейка')
    })

    it('пометка «запомнится» — одна строка и только при выбранном «Такой же текст»', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Пол', 2)
      expect(rememberNotes(popup)).toBe(0)

      await user.click(scopeRadio(popup, 'Такой же текст 1'))
      expect(checkedScope(popup)).toBe('Такой же текст 1')
      expect(rememberNotes(popup)).toBe(1)

      await user.click(scopeRadio(popup, 'Пустые 2'))
      expect(rememberNotes(popup)).toBe(0)
      await user.click(scopeRadio(popup, 'Весь столбец 4'))
      expect(rememberNotes(popup)).toBe(0)
      await user.click(scopeRadio(popup, 'Ячейка'))
      expect(rememberNotes(popup)).toBe(0)
    })

    it('пустой текст в файле — «В файле не указано», «Такой же текст» нет, по умолчанию «Пустые»', async () => {
      const { user } = await openFile()

      const popup = await openCell(user, 'Пол', 3)

      expect(within(popup).getByText('В файле не указано')).toBeTruthy()
      // Пустые в поле — строки 3 (открытая) и 4.
      expect(scopeNames(popup)).toEqual(['Ячейка', 'Пустые 2', 'Весь столбец 4'])
      expect(checkedScope(popup)).toBe('Пустые 2')
      expect(rememberNotes(popup)).toBe(0)
    })

    it('«Ячейка» — ответ только в неё, на сервер не уходит; дальше — окошко следующего вопроса', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Материал верха', 2)

      await user.click(scopeRadio(popup, 'Ячейка'))
      expect(checkedScope(popup)).toBe('Ячейка')
      expect(rememberNotes(popup)).toBe(0)
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      expect(tableCell(2, 'Материал верха')).toBe('Текстиль')
      expect(tableCell(3, 'Материал верха')).toBe('выберите')
      expect(saveDecision).not.toHaveBeenCalled()
      // В строке 2 вопросов не осталось.
      expect(tabs()).toBe('Все 4 · С вопросами 2 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 4')
      // Следующий вопрос — оставшаяся ячейка с той же ошибкой: она одна и не запомнится — «Такой же текст» скрыт;
      // она же единственная пустая в столбце — «Пустые» скрыт; остаются «Ячейка» (выбрана) и «Весь столбец».
      expectOpen('Материал верха', 3)
      const next = dialog('Материал верха')
      expect(scopeNames(next)).toEqual(['Ячейка', 'Весь столбец 4'])
      expect(checkedScope(next)).toBe('Ячейка')
    })

    it('выбор из списка — во все ячейки с той же ошибкой, запоминается один раз; открывается окошко следующего вопроса', async () => {
      const { user } = await openFile()

      await choose(user, 'Материал верха', 2, 'Текстиль')

      // Следующий вопрос после верха строки 2 — пол строки 3 (верх строки 3 уже отвечен).
      expectOpen('Пол', 3)
      expect(cellButton('Материал верха', 2).getAttribute('aria-expanded')).toBe('false')
      expect(tableCell(2, 'Материал верха')).toBe('Текстиль')
      expect(tableCell(3, 'Материал верха')).toBe('Текстиль')
      expect(saveDecision).toHaveBeenCalledTimes(1)
      expect(saveDecision).toHaveBeenCalledWith('upper', 'иск. кожа', 'Текстиль')
      expect(tabs()).toBe('Все 4 · С вопросами 2 · Правки человека 2 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 3')
    })

    it('ответ не трогает ячейки с тем же текстом, но другим значением (словарь, «как есть»)', async () => {
      const { user } = await openFile()

      await choose(user, 'Материал верха', 2, 'Текстиль')

      expect(tableCell(4, 'Материал верха')).toBe('Искусственная кожа')
      expect(tableCell(5, 'Материал верха')).toBe('иск. кожа')
    })

    it('пустой запрос: предложенные первыми, подписи «Предложенные» и «Весь список» — не пункты списка', async () => {
      const { user } = await openFile()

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
      const { user } = await openFile()
      const popup = await openCell(user, 'Материал верха', 2)

      await user.type(within(popup).getByRole('combobox', { name: 'Поиск по списку' }), 'кож')

      expect(within(popup).queryByText('Предложенные')).toBeNull()
      expect(within(popup).queryByText('Весь список')).toBeNull()
      expect(optionNames(popup)).toEqual(['Искусственная кожа', 'Натуральная кожа'])
    })

    it('без предложенных вариантов подписей групп нет', async () => {
      const { user } = await openFile()

      const popup = await openCell(user, 'Торговая марка', 5)

      expect(within(popup).queryByText('Предложенные')).toBeNull()
      expect(within(popup).queryByText('Весь список')).toBeNull()
      // Список сайта — по алфавиту, а не в порядке поля (['Nike', 'Adidas']).
      expect(optionNames(popup)).toEqual(['Adidas', 'Nike'])
    })

    it('текущее значение отмечено в списке (active и галочка), остальные — нет', async () => {
      const { user } = await openFile()

      const popup = await openCell(user, 'Торговая марка', 5)

      const current = within(popup).getByRole('option', { name: 'Adidas' })
      const other = within(popup).getByRole('option', { name: 'Nike' })
      expect(current.classList.contains('active')).toBe(true)
      expect(current.querySelector('svg')).not.toBeNull()
      expect(other.classList.contains('active')).toBe(false)
      expect(other.querySelector('svg')).toBeNull()
    })

    describe('текущее значение при открытии', () => {
      // jsdom не умеет scrollIntoView — подменяем и запоминаем, на каком элементе вызвали.
      const scrolled: Element[] = []
      beforeEach(() => {
        scrolled.length = 0
        Element.prototype.scrollIntoView = vi.fn(function (this: Element) { scrolled.push(this) })
      })
      afterEach(() => { delete (Element.prototype as Partial<Element>).scrollIntoView })

      // Верх строки 2 уже «Текстиль», сверху — предложенная «Искусственная кожа».
      function withSuggested(value = 'Текстиль') {
        const data = sample()
        data.rows[0].cells.upper = cell('иск. кожа', value, 'fixed', { by: 'человек', options: ['Искусственная кожа'] })
        return data
      }

      it('при «Предложенных» сверху активен не первый пункт, а текущее значение: aria-selected, aria-activedescendant, галочка, прокрутка к нему', async () => {
        const { user } = await openFile(withSuggested())
        const popup = await openCell(user, 'Материал верха', 2)
        const search = within(popup).getByRole('combobox', { name: 'Поиск по списку' })
        const current = within(popup).getByRole('option', { name: 'Текстиль' })

        expect(within(popup).getByText('Предложенные')).toBeTruthy()
        expect(optionNames(popup)).toEqual(['Искусственная кожа', 'Натуральная кожа', 'Текстиль', 'Шёлк'])
        expect(activeOption(popup)).toBe('Текстиль')
        expect(current.getAttribute('aria-selected')).toBe('true')
        expect(search.getAttribute('aria-activedescendant')).toBe(current.id)
        expect(current.querySelector('svg')).not.toBeNull()
        expect(within(popup).getByRole('option', { name: 'Искусственная кожа' }).querySelector('svg')).toBeNull()
        expect(scrolled).toContain(current)
      })

      it('ArrowDown идёт от текущего значения к следующему пункту, ArrowUp — к предыдущему', async () => {
        const { user } = await openFile(withSuggested())
        const popup = await openCell(user, 'Материал верха', 2)
        const search = within(popup).getByRole('combobox', { name: 'Поиск по списку' })

        await user.keyboard('{ArrowDown}')
        expect(activeOption(popup)).toBe('Шёлк')
        expect(search.getAttribute('aria-activedescendant')).toBe(within(popup).getByRole('option', { name: 'Шёлк' }).id)
        expect(scrolled.at(-1)).toBe(within(popup).getByRole('option', { name: 'Шёлк' }))
        await user.keyboard('{ArrowUp}{ArrowUp}')
        expect(activeOption(popup)).toBe('Натуральная кожа')
      })

      it('текущего значения нет в списке — активного пункта нет, прокрутки нет', async () => {
        const { user } = await openFile(withSuggested('Кожзаменитель'))
        const popup = await openCell(user, 'Материал верха', 2)

        expect(activeOption(popup)).toBeUndefined()
        expect(within(popup).getByRole('combobox', { name: 'Поиск по списку' }).getAttribute('aria-activedescendant')).toBeNull()
        expect(within(popup).queryAllByRole('option').some((option) => option.querySelector('svg'))).toBe(false)
        expect(scrolled.filter((element) => element.getAttribute('role') === 'option')).toEqual([])
      })
    })

    it('предложенный вариант (первый пункт списка) выбирается щелчком', async () => {
      const { user } = await openFile()

      const popup = await openCell(user, 'Материал верха', 3)
      expect(optionNames(popup)[0]).toBe('Искусственная кожа')
      await user.click(within(popup).getByRole('option', { name: 'Искусственная кожа' }))

      expect(tableCell(2, 'Материал верха')).toBe('Искусственная кожа')
      expect(tableCell(3, 'Материал верха')).toBe('Искусственная кожа')
      expect(saveDecision).toHaveBeenCalledWith('upper', 'Иск. Кожа', 'Искусственная кожа')
      expectOpen('Пол', 3)
    })

    it('пустой текст из файла: ответ применяется, но на сервер не уходит', async () => {
      const { user } = await openFile()

      await choose(user, 'Пол', 3, 'Женский')

      expect(tableCell(3, 'Пол')).toBe('Женский')
      expect(tableCell(4, 'Пол')).toBe('Женский')
      expect(saveDecision).not.toHaveBeenCalled()
    })

    it('текст из файла из одних пробелов: ответ применяется, но на сервер не уходит', async () => {
      const data = sample()
      data.rows[1].cells.gender.source = '   '
      data.rows[2].cells.gender.source = '   '
      const { user } = await openFile(data)

      await choose(user, 'Пол', 3, 'Женский')

      expect(tableCell(3, 'Пол')).toBe('Женский')
      expect(tableCell(4, 'Пол')).toBe('Женский')
      expect(saveDecision).not.toHaveBeenCalled()
    })

    it('поиск — по всем словам, без учёта регистра и ё/е; ничего не нашлось — «Ничего не найдено»', async () => {
      const { user } = await openFile()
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
      const { user } = await openFile()
      const popup = await openCell(user, 'Материал верха', 2)

      await user.type(within(popup).getByRole('combobox', { name: 'Поиск по списку' }), 'текс')
      expect(activeOption(popup)).toBe('Текстиль')
      await user.keyboard('{Enter}')

      expect(tableCell(2, 'Материал верха')).toBe('Текстиль')
      expect(saveDecision).toHaveBeenCalledWith('upper', 'иск. кожа', 'Текстиль')
      expectOpen('Пол', 3)
    })

    it('стрелки ходят по списку по кругу, Enter выбирает активный пункт', async () => {
      const { user } = await openFile()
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

      expect(tableCell(2, 'Материал верха')).toBe('Натуральная кожа')
      expect(tableCell(3, 'Материал верха')).toBe('Натуральная кожа')
      expectOpen('Пол', 3)
    })

    it('при открытии заполненной ячейки под стрелками её текущее значение, стрелки идут от него', async () => {
      const { user } = await openFile()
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
      expect(tabs()).toBe(SAMPLE_TABS)
    })

    it('наведение мыши не меняет активный пункт; после ухода мыши активно текущее значение', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Торговая марка', 5)
      const search = within(popup).getByRole('combobox', { name: 'Поиск по списку' })
      const adidas = within(popup).getByRole('option', { name: 'Adidas' })
      const nike = within(popup).getByRole('option', { name: 'Nike' })

      await user.hover(nike)
      expect(activeOption(popup)).toBe('Adidas')
      expect(nike.getAttribute('aria-selected')).toBe('false')
      expect(search.getAttribute('aria-activedescendant')).toBe(adidas.id)

      await user.unhover(nike)
      expect(activeOption(popup)).toBe('Adidas')
      expect(search.getAttribute('aria-activedescendant')).toBe(adidas.id)
    })

    it('признак клавиатурной навигации у списка: до стрелок нет, после стрелок есть, после ввода в поиск снова нет', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Материал верха', 2)
      const list = within(popup).getByRole('listbox', { name: 'Материал верха' })
      expect(list.classList.contains('keys')).toBe(false)

      await user.keyboard('{ArrowDown}')
      expect(list.classList.contains('keys')).toBe(true)

      await user.type(within(popup).getByRole('combobox', { name: 'Поиск по списку' }), 'к')
      expect(list.classList.contains('keys')).toBe(false)
    })

    it('наведение не сбивает пункт, выбранный стрелками', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Материал верха', 2)

      await user.keyboard('{ArrowDown}')
      expect(activeOption(popup)).toBe('Искусственная кожа')
      const silk = within(popup).getByRole('option', { name: 'Шёлк' })
      await user.hover(silk)
      expect(activeOption(popup)).toBe('Искусственная кожа')
      await user.unhover(silk)
      expect(activeOption(popup)).toBe('Искусственная кожа')
    })

    it('Enter после наведения и ухода мыши выбирает текущее значение, а не наведённый пункт', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Торговая марка', 5)
      const nike = within(popup).getByRole('option', { name: 'Nike' })

      await user.hover(nike)
      await user.unhover(nike)
      await user.keyboard('{Enter}')

      // Enter на текущем значении — окошко закрывается, ничего не меняется.
      noDialog()
      expect(tableCell(5, 'Торговая марка')).toBe('Adidas')
      expect(saveDecision).not.toHaveBeenCalled()
      expect(tabs()).toBe(SAMPLE_TABS)
    })

    it('Enter после наведения при поиске выбирает первый найденный, а не наведённый пункт', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Материал верха', 2)
      await user.type(within(popup).getByRole('combobox', { name: 'Поиск по списку' }), 'кож')
      expect(activeOption(popup)).toBe('Искусственная кожа')

      const natural = within(popup).getByRole('option', { name: 'Натуральная кожа' })
      await user.hover(natural)
      expect(activeOption(popup)).toBe('Искусственная кожа')
      await user.unhover(natural)
      await user.keyboard('{Enter}')

      expect(tableCell(2, 'Материал верха')).toBe('Искусственная кожа')
      expect(saveDecision).toHaveBeenCalledWith('upper', 'иск. кожа', 'Искусственная кожа')
    })

    it('клик по наведённому пункту сразу выбирает его', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Торговая марка', 5)
      const nike = within(popup).getByRole('option', { name: 'Nike' })

      await user.hover(nike)
      await user.click(nike)

      expect(tableCell(5, 'Торговая марка')).toBe('Nike')
    })

    it('Enter при пустом запросе без стрелок ничего не выбирает', async () => {
      const { user } = await openFile()
      await openCell(user, 'Материал верха', 2)

      await user.keyboard('{Enter}')

      expect(dialog('Материал верха')).toBeTruthy()
      expect(saveDecision).not.toHaveBeenCalled()
      expect(tableCell(2, 'Материал верха')).toBe('выберите')
    })

    it('Esc закрывает окошко без изменений, фокус возвращается на ячейку', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Материал верха', 2)
      await user.type(within(popup).getByRole('combobox', { name: 'Поиск по списку' }), 'текс')

      await user.keyboard('{Escape}')

      noDialog()
      expect(document.activeElement).toBe(cellButton('Материал верха', 2))
      expect(tableCell(2, 'Материал верха')).toBe('выберите')
      expect(saveDecision).not.toHaveBeenCalled()
      expect(tabs()).toBe(SAMPLE_TABS)
    })

    it('исправление ячейки «как есть» и решённой ИИ — запоминается, счётчики итога меняются', async () => {
      const { user } = await openFile()

      // Ячейки не вопросы — по умолчанию «Ячейка»; запоминание — при выборе «Такой же текст».
      await chooseIn(user, 'Торговая марка', 5, SAME, 'Nike')
      expect(tableCell(5, 'Торговая марка')).toBe('Nike')
      expect(saveDecision).toHaveBeenLastCalledWith('brand', 'Adidas', 'Nike')
      // Строки 2–4 с «Nike» в файле — другой текст, не трогаются; ok → правка человека (строка 5).
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')

      await chooseIn(user, 'Пол', 2, SAME, 'Женский')
      expect(tableCell(2, 'Пол')).toBe('Женский')
      expect(saveDecision).toHaveBeenLastCalledWith('gender', 'муж', 'Женский')
      // Строка 2 — из «ИИ» в «Правки человека».
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 2 · ИИ 0 · ИИ заменил 0 · С замечаниями 0')
    })

    it('повторное исправление ответа человека — снова во все строки с этой ошибкой и снова запоминается', async () => {
      const { user } = await openFile()
      await choose(user, 'Материал верха', 2, 'Текстиль')

      // Строка 3 уже не вопрос — «Такой же текст» выбираем сами.
      await chooseIn(user, 'Материал верха', 3, SAME, 'Натуральная кожа')

      expect(saveDecision).toHaveBeenCalledTimes(2)
      expect(saveDecision).toHaveBeenLastCalledWith('upper', 'Иск. Кожа', 'Натуральная кожа')
      expect(tableCell(2, 'Материал верха')).toBe('Натуральная кожа')
      expect(tableCell(3, 'Материал верха')).toBe('Натуральная кожа')
      expect(tableCell(4, 'Материал верха')).toBe('Искусственная кожа')
    })

    it('ячейка с текстом, который встречается в поле один раз, запоминается', async () => {
      const { user } = await openFile()

      // «муж» в поле «Пол» — только в строке 2: флажка нет, ответ «Такой же текст» годится для всех ячеек с этим текстом.
      const popup = await openCell(user, 'Пол', 2)
      expect(within(popup).queryByRole('checkbox')).toBeNull()
      await user.click(scopeRadio(popup, 'Такой же текст 1'))
      expect(rememberNotes(popup)).toBe(1)
      await user.click(within(popup).getByRole('option', { name: 'Женский' }))

      expect(saveDecision).toHaveBeenCalledTimes(1)
      expect(saveDecision).toHaveBeenCalledWith('gender', 'муж', 'Женский')
    })

    it('одна ячейка, у которой есть ячейки с тем же текстом и другим значением, — только в таблице, не запоминается', async () => {
      const { user } = await openFile()

      // Строка 4: «иск. кожа» → «Искусственная кожа» (словарь); тот же текст ещё в строках 2, 3, 5 с другими значениями.
      await choose(user, 'Материал верха', 4, 'Текстиль')

      expect(saveDecision).not.toHaveBeenCalled()
      expect(tableCell(4, 'Материал верха')).toBe('Текстиль')
      expect(tableCell(2, 'Материал верха')).toBe('выберите')
      expect(tableCell(5, 'Материал верха')).toBe('иск. кожа')
    })

    it('«Такой же текст» → «Ячейка» → она же ещё раз: меняется только она, новых запоминаний нет', async () => {
      const { user } = await openFile()

      await choose(user, 'Материал верха', 2, 'Текстиль')
      expect(saveDecision).toHaveBeenCalledTimes(1)
      expect(saveDecision).toHaveBeenLastCalledWith('upper', 'иск. кожа', 'Текстиль')

      const popup = await openCell(user, 'Материал верха', 2)
      // Ячейка уже не вопрос — по умолчанию «Ячейка», «Такой же текст 2» — на выбор.
      expect(checkedScope(popup)).toBe('Ячейка')
      expect(scopeNames(popup)).toContain('Такой же текст 2')
      await user.click(scopeRadio(popup, 'Ячейка'))
      await user.click(within(popup).getByRole('option', { name: 'Натуральная кожа' }))
      // Ячейка не была вопросом — окошко закрывается.
      noDialog()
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
      const { user } = await openFile()
      let popup = await openCell(user, 'Материал верха', 2)
      expect(within(popup).getByRole('option', { name: 'Текстиль' }).classList.contains('active')).toBe(false)
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      popup = await openCell(user, 'Материал верха', 2)

      expect(within(popup).getByRole('option', { name: 'Текстиль' }).classList.contains('active')).toBe(true)
      expect(within(popup).getByRole('option', { name: 'Искусственная кожа' }).classList.contains('active')).toBe(false)
    })

    it('выбор уже стоящего значения ничего не меняет и не запоминает', async () => {
      const { user } = await openFile()

      await choose(user, 'Торговая марка', 5, 'Adidas')

      noDialog()
      expect(saveDecision).not.toHaveBeenCalled()
      expect(tableCell(5, 'Торговая марка')).toBe('Adidas')
      expect(tabs()).toBe(SAMPLE_TABS)
    })

    it('ошибка запоминания — предупреждение, ответ в таблице остаётся; «Повторить» запоминает ещё раз', async () => {
      saveDecision.mockRejectedValueOnce(new Error('сеть недоступна'))
      const { user } = await openFile()

      await choose(user, 'Материал верха', 2, 'Текстиль')

      await waitFor(() => expect(alertStarting('Ответ не запомнен на будущее')).not.toBeNull())
      expect(alertStarting('Ответ не запомнен на будущее')?.textContent).toContain('сеть недоступна')
      expect(tableCell(2, 'Материал верха')).toBe('Текстиль')
      expect(tableCell(3, 'Материал верха')).toBe('Текстиль')

      await user.click(within(alertStarting('Ответ не запомнен на будущее') as HTMLElement).getByRole('button', { name: 'Повторить' }))

      await waitFor(() => expect(alertStarting('Ответ не запомнен на будущее')).toBeNull())
      expect(saveDecision).toHaveBeenCalledTimes(2)
      expect(saveDecision).toHaveBeenLastCalledWith('upper', 'иск. кожа', 'Текстиль')
    })
  })

  describe('текстовая ячейка', () => {
    it('окошко: сведения и поле с текущим значением; «Сохранить» меняет ячейку, на сервер не уходит', async () => {
      const { user } = await openFile()

      const popup = await openCell(user, 'Размеры', 3)
      const input = within(popup).getByRole('textbox', { name: 'Размеры, строка 2' }) as HTMLInputElement
      expect(input.value).toBe('36--41')
      expect(document.activeElement).toBe(input)
      expect(within(popup).getByText('В файле')).toBeTruthy()
      expect(within(popup).getByText('36--41')).toBeTruthy()
      expect(within(popup).getByText('проверьте размеры')).toBeTruthy()
      expect(within(popup).queryByRole('checkbox')).toBeNull()
      expect(within(popup).queryByRole('combobox')).toBeNull()
      // У текстового поля нет «Такой же текст»; пустых размеров нет — нет и «Пустые»; по умолчанию — «Ячейка».
      expect(scopeNames(popup)).toEqual(['Ячейка', 'Весь столбец 4'])
      expect(checkedScope(popup)).toBe('Ячейка')

      await user.clear(input)
      await user.type(input, ' 36-41 ')
      await user.click(within(popup).getByRole('button', { name: 'Сохранить' }))

      expect(tableCell(3, 'Размеры')).toBe('36-41')
      expect(tableCell(2, 'Размеры')).toBe('36-40')
      expect(saveDecision).not.toHaveBeenCalled()
      // В строке 3 ещё вопросы (верх, пол) — она остаётся в «С вопросами».
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 4')
      // Размеры строки 3 были вопросом — открылось окошко следующего: пол строки 4.
      expectOpen('Пол', 4)
    })

    it('окошко количества: многострочный текст из файла и что в файле у связанных количеств строки', async () => {
      const data = counts()
      data.fields.push({ key: 'sizes', title: 'Размерный ряд' })
      data.rows[0].cells.sizes = cell('G «Размерный ряд»: 36 37 38 39 40\nH (без заголовка): 1 2 3 2 2', '36-1, 37-2, 38-3, 39-2, 40-2', 'ok')
      data.rows[0].cells.totalPairs = cell('120', '120', 'ok')
      data.rows[1].cells.sizes = cell('36-40', '36-40', 'ok')
      const { user } = await openFile(data)

      const source = (await openCell(user, 'Размерный ряд', 2)).querySelector('.mk-pop-source') as HTMLElement
      expect(within(source).getByText('В файле')).toBeTruthy()
      expect(source.querySelector('.mk-pop-source-text')?.textContent).toBe('G «Размерный ряд»: 36 37 38 39 40\nH (без заголовка): 1 2 3 2 2')
      // Названия — как в шапке таблицы; пустой текст в файле — «не указано».
      expect(Array.from(source.querySelectorAll('small'), (el) => el.textContent)).toEqual(['В файле', 'Коробок: 10', 'Пар в коробке: не указано', 'Итого пар: 120'])
      await user.keyboard('{Escape}')

      // У поля не из количеств связанных строк нет.
      const article = (await openCell(user, 'Артикул', 2)).querySelector('.mk-pop-source') as HTMLElement
      expect(Array.from(article.querySelectorAll('small'), (el) => el.textContent)).toEqual(['В файле'])
    })

    describe('откуда значение (from)', () => {
      const source = (popup: HTMLElement) => popup.querySelector('.mk-pop-source') as HTMLElement
      const notes = (popup: HTMLElement) => Array.from(source(popup).querySelectorAll('small'), (el) => el.textContent)
      const text = (popup: HTMLElement) => source(popup).querySelector('.mk-pop-source-text')?.textContent

      it('столбец файла — «В файле · C «Наименование»» и текст из файла', async () => {
        const data = counts()
        data.fields.push({ key: 'kind', title: 'Вид обуви', options: ['Кроссовки'] })
        data.rows[0].cells.kind = cell('Кроссовки мужские', 'Кроссовки', 'ok', { from: 'C «Наименование»' })
        data.rows[1].cells.kind = cell('', '', 'ask', { from: 'G (без заголовка)' })
        const { user } = await openFile(data)

        let popup = await openCell(user, 'Вид обуви', 2)
        expect(notes(popup)).toEqual(['В файле · C «Наименование»'])
        expect(text(popup)).toBe('Кроссовки мужские')
        await user.keyboard('{Escape}')

        // Пусто в столбце — столбец и «не указано» одной строкой.
        popup = await openCell(user, 'Вид обуви', 3)
        expect(notes(popup)).toEqual(['В файле · G (без заголовка): не указано'])
      })

      it('поле правила без текста в файле — «По правилу», без «В файле не указано»', async () => {
        const data = counts()
        data.fields.push({ key: 'document', title: 'Документ', rule: true })
        data.rows[0].cells.document = cell('', 'ДС', 'ok')
        data.rows[1].cells.document = cell('', 'ДС', 'ok', { from: 'по правилу' })
        const { user } = await openFile(data)

        for (const row of [2, 3]) {
          const popup = await openCell(user, 'Документ', row)
          expect(notes(popup)).toEqual(['По правилу'])
          expect(within(popup).queryByText(/В файле/)).toBeNull()
          await user.keyboard('{Escape}')
        }
      })

      it('детская по полу — «Определено по полу, …» и текст из файла', async () => {
        const data = counts()
        data.rows[0].cells.child = cell('муж', 'Нет', 'ok', { from: 'по полу, C «Наименование»' })
        const { user } = await openFile(data)

        const popup = await openCell(user, 'Продукция для детей/подростков', 2)
        expect(notes(popup)).toEqual(['Определено по полу, C «Наименование»'])
        expect(text(popup)).toBe('муж')
      })

      it('связанные количества — со столбцом файла в скобках', async () => {
        const data = counts()
        data.rows[0].cells.boxes = cell('10', '10', 'ok', { from: 'F «Коробок», клиент L999' })
        data.rows[0].cells.totalPairs = cell('', '', 'ok', { from: 'H (без заголовка)' })
        const { user } = await openFile(data)

        const popup = await openCell(user, 'Количество пар в одной коробке', 2)
        expect(notes(popup)).toEqual(['В файле не указано', 'Коробок (F «Коробок», клиент L999): 10', 'Итого пар (H (без заголовка)): не указано'])
      })
    })

    it('Enter сохраняет; ячейка не была вопросом — окошко закрыто, фокус на ячейке', async () => {
      const { user } = await openFile()
      const input = within(await openCell(user, 'Размеры', 2)).getByRole('textbox', { name: 'Размеры, строка 1' })

      await user.clear(input)
      await user.type(input, '36-41{Enter}')

      noDialog()
      expect(tableCell(2, 'Размеры')).toBe('36-41')
      expect(document.activeElement).toBe(cellButton('Размеры', 2))
      // Enter не «нажимает» кнопку ячейки, на которую вернулся фокус: окошко не открылось снова.
      expect(cellButton('Размеры', 2).getAttribute('aria-expanded')).toBe('false')
    })

    // Сохранить без правки и проверить: next нет — окошко закрыто, фокус на ячейке; иначе открыто окошко следующего вопроса.
    async function saveUnchanged(user: Ev, title: string, sourceRow: number, key: 'click' | 'enter', next?: [string, number]) {
      const popup = await openCell(user, title, sourceRow)
      if (key === 'click') await user.click(within(popup).getByRole('button', { name: 'Сохранить' }))
      else await user.keyboard('{Enter}')
      if (next) { expectOpen(...next); return }
      noDialog()
      expect(document.activeElement).toBe(cellButton(title, sourceRow))
    }

    it('вопрос (ask) с непустым значением: «Сохранить» без правки подтверждает — вопрос снят', async () => {
      const { user } = await openFile()

      await saveUnchanged(user, 'Размеры', 3, 'click', ['Пол', 4])

      expect(tableCell(3, 'Размеры')).toBe('36--41')
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 4')
    })

    it('вопрос (ask) с пустым значением: «Сохранить» без правки вопрос не снимает, окошко переходит к следующему', async () => {
      const data = sample()
      data.rows[2].cells.sizes = cell('', '', 'ask')
      const { user } = await openFile(data)

      // После последнего вопроса таблицы — по кругу на первый: верх строки 2.
      await saveUnchanged(user, 'Размеры', 4, 'click', ['Материал верха', 2])

      expect(tableCell(4, 'Размеры')).toBe('укажите')
      expect(tabs()).toBe(SAMPLE_TABS)
      expect(askCells()).toBe('Остались ячейки без ответа: 6')
    })

    it('неизменённая ячейка «как есть» и исправленная — Enter без правки их не трогает', async () => {
      const data = sample()
      data.rows[3].cells.sizes = cell('38 р', '38', 'fixed')
      const { user } = await openFile(data)

      await saveUnchanged(user, 'Размеры', 2, 'enter')
      await saveUnchanged(user, 'Размеры', 5, 'enter')

      expect(tabs()).toBe(SAMPLE_TABS)
      // Таблица не менялась — перед скачиванием сохранять нечего.
      await user.click(downloadButton())
      expect(exportFile).toHaveBeenCalledWith(12)
      expect(saveFile).not.toHaveBeenCalled()
    })

    it('Esc закрывает без сохранения', async () => {
      const { user } = await openFile()
      const input = within(await openCell(user, 'Размеры', 3)).getByRole('textbox', { name: 'Размеры, строка 2' })

      await user.clear(input)
      await user.type(input, '99')
      await user.keyboard('{Escape}')

      noDialog()
      expect(tableCell(3, 'Размеры')).toBe('36--41')
      expect(document.activeElement).toBe(cellButton('Размеры', 3))
      expect(tabs()).toBe(SAMPLE_TABS)
    })

    it('пары в коробке → итого пересчитывается в этой строке', async () => {
      const { user } = await openFile(counts())
      const input = within(await openCell(user, 'Количество пар в одной коробке', 2)).getByRole('textbox')

      await user.type(input, '12')
      await user.click(within(dialog('Количество пар в одной коробке')).getByRole('button', { name: 'Сохранить' }))

      expect(tableCell(2, 'Пар в коробке')).toBe('12')
      expect(tableCell(2, 'Итого пар')).toBe('120')
      // Другая строка не тронута.
      expect(tableCell(3, 'Итого пар')).toBe('30')
    })

    it('итого не делится на коробки — итого под вопросом с введённым значением, пустые пары в коробке как были', async () => {
      // В counts() пустые пары строки 2 уже ждут ответа (ask), детская строки 3 — тоже.
      const { user } = await openFile(counts())
      expect(tabs()).toBe('Все 2 · С вопросами 2 · Правки человека 0 · ИИ 0 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 2')
      const input = within(await openCell(user, 'Итого пар', 2)).getByRole('textbox')

      await user.type(input, '125{Enter}')

      expect(tableCell(2, 'Итого пар')).toBe('125')
      expect(tableTd(2, 'Итого пар').className).toBe('mk-ask')
      expect(tableCell(2, 'Пар в коробке')).toBe('укажите')
      expect(tableTd(2, 'Пар в коробке').className).toBe('mk-ask')
      // Второй вопрос — в той же строке 2: строк с вопросами столько же, ячеек — на одну больше; правкой человека итого не стало.
      expect(tabs()).toBe('Все 2 · С вопросами 2 · Правки человека 0 · ИИ 0 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 3')
    })

    it('итого не делится на коробки — итого становится вопросом с причиной, пары в коробке не меняются, «Проверить» недоступна', async () => {
      // Вопросов нет: 10 коробок × 12 пар = 120, детская строки 3 указана.
      const data = counts()
      data.rows[0].cells.pairsPerBox = cell('12', '12', 'ok')
      data.rows[0].cells.totalPairs = cell('120', '120', 'ok')
      data.rows[1].cells.child = cell('нет', 'Нет', 'ok')
      const { user } = await openFile(data)
      const checkButton = () => screen.getByRole('button', { name: 'Проверить' }) as HTMLButtonElement
      expect(tabs()).toBe('Все 2 · С вопросами 0 · Правки человека 0 · ИИ 0 · ИИ заменил 0 · С замечаниями 0')
      expect(checkButton().disabled).toBe(false)

      const input = within(await openCell(user, 'Итого пар', 2)).getByRole('textbox')
      await user.clear(input)
      await user.type(input, '125{Enter}')

      // Введённое итого видно, ячейка жёлтая — ждёт ответа; пары в коробке как были.
      expect(tableCell(2, 'Итого пар')).toBe('125')
      expect(tableTd(2, 'Итого пар').className).toBe('mk-ask')
      expect(tableCell(2, 'Пар в коробке')).toBe('12')
      expect(tableTd(2, 'Пар в коробке').className).toBe('')
      expect(tabs()).toBe('Все 2 · С вопросами 1 · Правки человека 0 · ИИ 0 · ИИ заменил 0 · С замечаниями 0')
      expect(checkButton().disabled).toBe(true)
      expect(document.getElementById(checkButton().getAttribute('aria-describedby') ?? '')?.textContent).toBe('Чтобы проверить и скопировать, ответьте на 1 вопрос в 1 строке')
      expect(within(await openCell(user, 'Итого пар', 2)).getByText('итого 125 не делится на 10 коробок')).toBeTruthy()
    })

    it('коробки очищены после пар, посчитанных из итого, — пары в коробке очищаются, итого остаётся', async () => {
      const { user } = await openFile(counts())
      await user.type(within(await openCell(user, 'Итого пар', 2)).getByRole('textbox'), '120{Enter}')
      expect(tableCell(2, 'Пар в коробке')).toBe('12')

      const input = within(await openCell(user, 'Количество коробок', 2)).getByRole('textbox')
      await user.clear(input)
      await user.keyboard('{Enter}')

      expect(tableCell(2, 'Пар в коробке')).toBe('—')
      expect(tableTd(2, 'Пар в коробке').className).toBe('')
      expect(tableCell(2, 'Итого пар')).toBe('120')
    })

    it('коробки очищены после посчитанного итого — итого очищается', async () => {
      const { user } = await openFile(counts())
      await user.type(within(await openCell(user, 'Количество пар в одной коробке', 2)).getByRole('textbox'), '12{Enter}')
      expect(tableCell(2, 'Итого пар')).toBe('120')

      const input = within(await openCell(user, 'Количество коробок', 2)).getByRole('textbox')
      await user.clear(input)
      await user.keyboard('{Enter}')

      expect(tableCell(2, 'Итого пар')).toBe('—')
      expect(tableTd(2, 'Итого пар').className).toBe('')
      expect(tableCell(2, 'Пар в коробке')).toBe('12')
    })
  })

  describe('вопросы: чипы, бейджи столбцов, область ответа, переход', () => {
    // Чипы вопросов в тулбаре над таблицей; подпись — видимый текст «{короткий заголовок} · N», полное название — в title.
    const chips = () => [...document.querySelectorAll<HTMLButtonElement>('.mk-toolbar button.chip-button')]

    it('чипы вопросов по столбцам: короткий заголовок и число, полное название в подсказке; щелчок — первый вопрос столбца', async () => {
      const { user } = await openFile()

      expect(chips().map((chip) => chip.textContent)).toEqual(['Материал верха · 2', 'Пол · 2', 'Размеры · 1'])
      expect(chips().map((chip) => chip.title)).toEqual(['Вопросы в столбце «Материал верха»', 'Вопросы в столбце «Пол»', 'Вопросы в столбце «Размеры»'])
      expect(chips().every((chip) => chip.classList.contains('warn'))).toBe(true)

      await user.click(screen.getByRole('button', { name: 'Пол · 2' }))
      expectOpen('Пол', 3)

      await user.click(screen.getByRole('button', { name: 'Размеры · 1' }))
      expectOpen('Размеры', 3)
    })

    it('чип с коротким заголовком; вопросов нет — чипов нет', async () => {
      await openFile(counts())
      expect(screen.getByRole('button', { name: 'Пар в коробке · 1' }).title).toBe('Вопросы в столбце «Количество пар в одной коробке»')
      cleanup()

      await openFile(answered())
      expect(chips()).toEqual([])
      expect(document.querySelector('.mk-col-ask')).toBeNull()
    })

    it('бейдж в заголовке — окошко первого вопроса столбца с областью «Пустые»', async () => {
      const { user } = await openFile()
      const badge = screen.getByRole('button', { name: 'Заполнить столбец «Материал верха»: вопросов 2' })
      expect(badge.textContent).toBe('2')
      expect(badge.getAttribute('data-tip')).toBe('Заполнить столбец…')
      expect(screen.getByRole('table').contains(badge)).toBe(true)

      await user.click(badge)

      expectOpen('Материал верха', 2)
      // По ячейке было бы «Такой же текст» — бейдж задаёт «Пустые».
      expect(checkedScope(dialog('Материал верха'))).toBe('Пустые 2')
    })

    it('бейдж: первый вопрос столбца заполнен — окошко первого пустого вопроса; пустых нет — первого вопроса с областью по умолчанию', async () => {
      const data = sample()
      data.rows[2].cells.sizes = cell('', '', 'ask')
      data.rows[3].cells.sizes = cell('', '', 'ask')
      const { user } = await openFile(data)

      // Размеры строки 3 — вопрос с текстом, строк 4 и 5 — пустые.
      await user.click(screen.getByRole('button', { name: 'Заполнить столбец «Размеры»: вопросов 3' }))
      expectOpen('Размеры', 4)
      expect(checkedScope(dialog('Размеры'))).toBe('Пустые 2')
      cleanup()

      const { user: again } = await openFile()
      await again.click(screen.getByRole('button', { name: 'Заполнить столбец «Размеры»: вопросов 1' }))
      expectOpen('Размеры', 3)
      expect(checkedScope(dialog('Размеры'))).toBe('Ячейка')
    })

    it('бейдж: пустой вопрос — единственная пустая ячейка столбца, «Пустые» скрыт — окошко с «Ячейкой»; ответ только в неё', async () => {
      const data = sample()
      data.rows[2].cells.sizes = cell('', '', 'ask')
      const { user } = await openFile(data)

      await user.click(screen.getByRole('button', { name: 'Заполнить столбец «Размеры»: вопросов 2' }))

      expectOpen('Размеры', 4)
      const popup = dialog('Размеры')
      expect(scopeNames(popup)).toEqual(['Ячейка', 'Весь столбец 4'])
      expect(checkedScope(popup)).toBe('Ячейка')
      await user.type(within(popup).getByRole('textbox'), '41{Enter}')
      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Размеры'))).toEqual(['36-40', '36--41', '41', '38'])
    })

    // Верх строки 4 — другой текст («замша»), тоже пустой: «Такой же текст» его не берёт, «Пустые» — берёт.
    function suede() {
      const data = sample()
      data.rows[2].cells.upper = cell('замша', '', 'ask')
      return data
    }

    it('«Пустые» — во все пустые ячейки столбца, заполненные не трогаются, на сервер не уходит', async () => {
      const { user } = await openFile(suede())
      const popup = await openCell(user, 'Материал верха', 2)

      await user.click(scopeRadio(popup, 'Пустые 3'))
      await user.click(within(popup).getByRole('option', { name: 'Шёлк' }))

      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Материал верха'))).toEqual(['Шёлк', 'Шёлк', 'Шёлк', 'иск. кожа'])
      expect(saveDecision).not.toHaveBeenCalled()
      // Строка 2 без вопросов; в строках 3, 4 остались вопросы пола (и размеров).
      expect(tabs()).toBe('Все 4 · С вопросами 2 · Правки человека 3 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
    })

    it('«Весь столбец» — меняет и заполненные ячейки, на сервер не уходит', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Материал верха', 2)

      await user.click(scopeRadio(popup, 'Весь столбец 4'))
      await user.click(within(popup).getByRole('option', { name: 'Шёлк' }))

      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Материал верха'))).toEqual(['Шёлк', 'Шёлк', 'Шёлк', 'Шёлк'])
      expect(saveDecision).not.toHaveBeenCalled()
      expect(tabs()).toBe('Все 4 · С вопросами 2 · Правки человека 4 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
    })

    it('«Такой же текст», выбранный вручную, — только та же ошибка, ответ запоминается', async () => {
      const { user } = await openFile(suede())
      const popup = await openCell(user, 'Материал верха', 2)

      await user.click(scopeRadio(popup, 'Пустые 3'))
      await user.click(scopeRadio(popup, 'Такой же текст 2'))
      await user.click(within(popup).getByRole('option', { name: 'Шёлк' }))

      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Материал верха'))).toEqual(['Шёлк', 'Шёлк', 'выберите', 'иск. кожа'])
      expect(saveDecision).toHaveBeenCalledTimes(1)
      expect(saveDecision).toHaveBeenCalledWith('upper', 'иск. кожа', 'Шёлк')
    })

    it('«Такой же текст» скрыт у ячейки без такой же ошибки, если ответ не запомнится (текст в поле не один); выбор — только в неё', async () => {
      const { user } = await openFile()
      // Строка 5: «иск. кожа» как есть — тот же текст ещё в строках 2–4 с другими значениями. Пустые — строки 2, 3.
      const popup = await openCell(user, 'Материал верха', 5)
      expect(scopeNames(popup)).toEqual(['Ячейка', 'Пустые 2', 'Весь столбец 4'])
      expect(checkedScope(popup)).toBe('Ячейка')

      await user.click(within(popup).getByRole('option', { name: 'Шёлк' }))

      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Материал верха'))).toEqual(['выберите', 'выберите', 'Искусственная кожа', 'Шёлк'])
      expect(saveDecision).not.toHaveBeenCalled()
    })

    it('«Пустые» у заполненной ячейки: число — только пустые ячейки столбца; ответ — в пустые и в открытую', async () => {
      const data = sample()
      data.rows[2].cells.sizes = cell('', '', 'ask')
      const { user } = await openFile(data)
      const popup = await openCell(user, 'Размеры', 2)

      expect(scopeNames(popup)).toEqual(['Ячейка', 'Пустые 1', 'Весь столбец 4'])
      expect(checkedScope(popup)).toBe('Ячейка')
      await user.click(scopeRadio(popup, 'Пустые 1'))
      await user.clear(within(popup).getByRole('textbox'))
      await user.type(within(popup).getByRole('textbox'), '41{Enter}')

      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Размеры'))).toEqual(['41', '36--41', '41', '38'])
    })

    it('одна строка: «Весь столбец» и «Пустые» (открытая — единственная пустая) скрыты, «Такой же текст» с запоминанием остаётся', async () => {
      const data = sample()
      data.rows = data.rows.slice(0, 1)
      const { user } = await openFile(data)

      // Верх строки 2: «иск. кожа» в поле один — ответ запомнится.
      const popup = await openCell(user, 'Материал верха', 2)
      expect(scopeNames(popup)).toEqual(['Ячейка', 'Такой же текст 1'])
      expect(checkedScope(popup)).toBe('Такой же текст 1')
    })

    it('кроме «Ячейки» вариантов нет — переключателя «Куда» нет; ответ — в ячейку', async () => {
      const data = sample()
      data.rows = data.rows.slice(0, 1)
      const { user } = await openFile(data)

      // Размеры: текстовое поле (нет «Такой же текст»), пустых нет, строка одна.
      const popup = await openCell(user, 'Размеры', 2)
      expect(scopeGroup(popup)).toBeNull()
      expect(within(popup).queryByRole('radio')).toBeNull()
      expect(within(popup).queryByText('Куда')).toBeNull()
      await user.clear(within(popup).getByRole('textbox'))
      await user.type(within(popup).getByRole('textbox'), '37{Enter}')
      expect(tableCell(2, 'Размеры')).toBe('37')
    })

    it('массовая правка коробок («Пустые») пересчитывает итого в каждой затронутой строке', async () => {
      // Коробки пусты в строках 2 и 3 (12 и 6 пар в коробке), в строке 4 — 3 коробки по 2 пары, итого 6.
      const data = counts()
      data.rows[0].cells.boxes = cell('', '', 'ask')
      data.rows[0].cells.pairsPerBox = cell('12', '12', 'ok')
      data.rows[1].cells.boxes = cell('', '', 'ask')
      data.rows[1].cells.totalPairs = cell('', '', 'ok')
      data.rows.push({ sourceRow: 4, cells: {
        article: cell('A-3', 'A-3', 'ok'), child: cell('нет', 'Нет', 'ok'),
        boxes: cell('3', '3', 'ok'), pairsPerBox: cell('2', '2', 'ok'), totalPairs: cell('6', '6', 'ok'),
      } })
      const { user } = await openFile(data)
      const popup = await openCell(user, 'Количество коробок', 2)
      expect(checkedScope(popup)).toBe('Ячейка')

      await user.click(scopeRadio(popup, 'Пустые 2'))
      await user.type(within(popup).getByRole('textbox', { name: 'Количество коробок, строка 1' }), '10{Enter}')

      expect([2, 3, 4].map((row) => tableCell(row, 'Коробок'))).toEqual(['10', '10', '3'])
      expect([2, 3, 4].map((row) => tableCell(row, 'Итого пар'))).toEqual(['120', '60', '6'])
      expect(tableTd(2, 'Итого пар').className).toBe('mk-fixed')
      expect(tableTd(4, 'Итого пар').className).toBe('')
      expect(saveDecision).not.toHaveBeenCalled()
    })

    it('ответ на вопрос открывает следующий; после последнего окошко закрыто, фокус на ячейке', async () => {
      const data = answered()
      data.rows[1].cells.sizes.status = 'ask'
      data.rows[2].cells.sizes = cell('40', '40', 'ask')
      const { user } = await openFile(data)

      await user.type(within(await openCell(user, 'Размеры', 3)).getByRole('textbox', { name: 'Размеры, строка 2' }), '{Enter}')

      expectOpen('Размеры', 4)
      expect(cellButton('Размеры', 3).getAttribute('aria-expanded')).toBe('false')
      await user.type(within(dialog('Размеры')).getByRole('textbox', { name: 'Размеры, строка 3' }), '{Enter}')

      noDialog()
      expect(document.activeElement).toBe(cellButton('Размеры', 4))
      expect(tabs()).toBe('Все 4 · С вопросами 0 · Правки человека 2 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
    })

    const nextButton = () => screen.getByRole('button', { name: 'Следующий вопрос →' }) as HTMLButtonElement

    it('«Следующий вопрос →»: первый вопрос, затем следующий после открытой ячейки', async () => {
      const { user } = await openFile()
      expect(nextButton().getAttribute('aria-keyshortcuts')).toBe('N')
      expect(nextButton().disabled).toBe(false)

      await user.click(nextButton())
      expectOpen('Материал верха', 2)

      await user.click(nextButton())
      expectOpen('Материал верха', 3)

      // Окошко закрыто — от последней открывавшейся ячейки.
      await user.keyboard('{Escape}')
      noDialog()
      await user.click(nextButton())
      expectOpen('Пол', 3)
    })

    it('клавиша N открывает следующий вопрос; в поле поиска N — просто буква', async () => {
      const { user } = await openFile()

      await user.keyboard('n')
      expectOpen('Материал верха', 2)
      const search = within(dialog('Материал верха')).getByRole('combobox', { name: 'Поиск по списку' }) as HTMLInputElement
      expect(document.activeElement).toBe(search)

      await user.keyboard('n')

      expect(search.value).toBe('n')
      expectOpen('Материал верха', 2)
      expect(cellButton('Материал верха', 3).getAttribute('aria-expanded')).toBe('false')
    })

    it('N с модификатором не срабатывает', async () => {
      const { user } = await openFile()

      await user.keyboard('{Control>}n{/Control}')
      await user.keyboard('{Shift>}N{/Shift}')

      noDialog()
    })

    it('N — по физической клавише: на русской раскладке («т», KeyN) открывает вопрос, буква n на другой клавише — нет', async () => {
      await openFile()

      fireEvent.keyDown(document.body, { key: 'n', code: 'KeyY' })
      noDialog()

      fireEvent.keyDown(document.body, { key: 'т', code: 'KeyN' })
      expectOpen('Материал верха', 2)
    })

    it('вопросов нет — «Следующий вопрос →» не показывается, N ничего не открывает', async () => {
      const { user } = await openFile(answered())

      expect(screen.queryByRole('button', { name: 'Следующий вопрос →' })).toBeNull()
      await user.keyboard('n')

      noDialog()
    })
  })

  describe('фильтр строк', () => {
    const filter = () => screen.getByRole('radiogroup', { name: 'Строки' })
    const segment = (name: RegExp) => within(filter()).getByRole('radio', { name })

    it('«С вопросами», «Правки человека», «ИИ» показывают свои строки с исходными номерами', async () => {
      // Правка человека — марка строки 3; верх строки 4 исправил словарь, марку строки 5 — ответ из прошлых файлов:
      // это не правки человека.
      const data = sample()
      data.rows[1].cells.brand = cell('Nike', 'Adidas', 'fixed', { by: 'человек' })
      data.rows[3].cells.brand = cell('adidas', 'Adidas', 'fixed', { by: 'решение', note: 'по прошлому решению' })
      const { user } = await openFile(data)

      // Названия вкладок по порядку, у каждой — число строк.
      expect(within(filter()).getAllByRole('radio').map((radio) => radio.textContent?.replace(/\s*\d+$/, ''))).toEqual(TABS)
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(segment(/^Все/).getAttribute('aria-checked')).toBe('true')

      await user.click(segment(/^С вопросами/))
      expect(segment(/^С вопросами/).getAttribute('aria-checked')).toBe('true')
      expect(visibleRows()).toEqual([['Строка 2 в файле', '1'], ['Строка 3 в файле', '2'], ['Строка 4 в файле', '3']])

      await user.click(segment(/^Правки человека/))
      expect(visibleRows()).toEqual([['Строка 3 в файле', '2']])
      expect(tableCell(3, 'Торговая марка')).toBe('Adidas')

      await user.click(segment(/^ИИ\s*\d/))
      expect(visibleRows()).toEqual([['Строка 2 в файле', '1']])

      await user.click(segment(/^Все/))
      expect(visibleRows().map(([, no]) => no)).toEqual(['1', '2', '3', '4'])
    })

    it('«ИИ заменил» — строки, где ИИ по фото заменил вид (was); окошко — «было: …»; выбор человека убирает замену, отмена возвращает', async () => {
      const data = sample({ fields: [...sample().fields, { key: 'kind', title: 'Вид обуви', options: ['Туфли', 'Ботинки', 'Кроссовки'] }] })
      for (const row of data.rows) row.cells.kind = cell('туфли', 'Туфли', 'ok')
      data.rows[1].cells.kind = cell('туфли', 'Ботинки', 'ai', { by: 'Claude Sonnet 5.5 · фото', was: 'Туфли' })
      data.rows[3].cells.kind = cell('туфли', 'Кроссовки', 'ai', { by: 'Claude Sonnet 5.5 · фото', was: 'Туфли' })
      const { user } = await openFile(data)

      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 0 · ИИ 3 · ИИ заменил 2 · С замечаниями 0')
      await user.click(segment(/^ИИ заменил/))
      expect(visibleRows()).toEqual([['Строка 3 в файле', '2'], ['Строка 5 в файле', '4']])

      const popup = await openCell(user, 'Вид обуви', 3)
      expect(within(popup).getByText('ИИ заменил по фото, было: Туфли')).toBeTruthy()
      expect(within(popup).getByText('Решил ИИ: Claude Sonnet 5.5 · фото')).toBeTruthy()
      await user.click(within(popup).getByRole('option', { name: 'Кроссовки' }))

      // Строка 3 — правка человека: из «ИИ заменил» уходит.
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 1 · ИИ 2 · ИИ заменил 1 · С замечаниями 0')
      expect(visibleRows()).toEqual([['Строка 5 в файле', '4']])

      await user.click(screen.getByRole('button', { name: 'Отменить правку' }))
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 0 · ИИ 3 · ИИ заменил 2 · С замечаниями 0')
      expect(visibleRows()).toEqual([['Строка 3 в файле', '2'], ['Строка 5 в файле', '4']])
    })

    it('окошко ячейки без замены ИИ — строки «ИИ заменил по фото» нет', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Пол', 2)
      expect(within(popup).queryByText(/^ИИ заменил по фото/)).toBeNull()
    })

    it('фильтр по живой таблице: строка, где ответили на все вопросы, уходит из «С вопросами», ИИ-строка — из «ИИ»', async () => {
      const data = sample()
      data.rows[3].cells.gender = cell('жен', 'Женский', 'ai', { by: 'DeepSeek' })
      const { user } = await openFile(data)
      await user.click(segment(/^С вопросами/))
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле', 'Строка 3 в файле', 'Строка 4 в файле'])

      // Строка 2: единственный вопрос — верх («Ячейка», чтобы не тронуть строку 3).
      const popup = await openCell(user, 'Материал верха', 2)
      await user.click(scopeRadio(popup, 'Ячейка'))
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      expect(visibleRows()).toEqual([['Строка 3 в файле', '2'], ['Строка 4 в файле', '3']])
      await user.keyboard('{Escape}')

      await user.click(segment(/^ИИ\s*\d/))
      expect(visibleRows()).toEqual([['Строка 2 в файле', '1'], ['Строка 5 в файле', '4']])
      await user.click(cellButton('Пол', 5))
      await user.click(within(dialog('Пол')).getByRole('option', { name: 'Мужской' }))
      expect(visibleRows()).toEqual([['Строка 2 в файле', '1']])
      await user.keyboard('{Escape}')

      // Правки человека: верх строки 2 и пол строки 5; словарный верх строки 4 не в счёт.
      await user.click(segment(/^Правки человека/))
      expect(visibleRows()).toEqual([['Строка 2 в файле', '1'], ['Строка 5 в файле', '4']])
      // Числа вкладок — по той же живой таблице, от выбранной вкладки не зависят.
      expect(tabs()).toBe('Все 4 · С вопросами 2 · Правки человека 2 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
    })

    it('«Правки человека»: строка с пересчитанным количеством (расчёт) — да, только словарь или прошлое решение — нет', async () => {
      const data = counts()
      data.rows[0].cells.totalPairs = cell('', '120', 'fixed', { by: 'расчёт', note: 'посчитано: коробок × пар в коробке' })
      data.rows[1].cells.boxes = cell('5', '5', 'fixed', { by: 'решение' })
      const { user } = await openFile(data)

      await user.click(segment(/^Правки человека/))
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле'])
    })

    it('«Правки человека» без правок человека — таблица без строк', async () => {
      const { user } = await openFile()
      await user.click(segment(/^Правки человека/))
      expect(visibleRows()).toEqual([])
    })

    it('следующий вопрос в строке, скрытой фильтром, — фильтр сбрасывается на «Все» и окошко открывается', async () => {
      const { user } = await openFile()
      await user.click(segment(/^ИИ\s*\d/))
      // Видна только строка 2, вопрос в ней — верх; следующий после него — верх строки 3 (скрыта).
      await user.click(screen.getByRole('button', { name: 'Следующий вопрос →' }))
      expectOpen('Материал верха', 2)

      await user.keyboard('{Escape}')
      await user.click(screen.getByRole('button', { name: 'Следующий вопрос →' }))

      expect(segment(/^Все/).getAttribute('aria-checked')).toBe('true')
      expectOpen('Материал верха', 3)
    })
  })

  describe('отмена и повтор правок', () => {
    const undoButton = () => screen.getByRole('button', { name: 'Отменить правку' }) as HTMLButtonElement
    const redoButton = () => screen.getByRole('button', { name: 'Вернуть правку' }) as HTMLButtonElement
    const enabled = () => [!undoButton().disabled, !redoButton().disabled]
    const sizes = () => [2, 3, 4, 5].map((row) => tableCell(row, 'Размеры'))
    const uppers = () => [2, 3, 4, 5].map((row) => tableCell(row, 'Материал верха'))
    const initialSummary = SAMPLE_TABS
    // Правка текстовой ячейки «Размеры» (строки 2, 4, 5 — не вопросы: окошко после Enter закрывается).
    async function typeSizes(user: Ev, sourceRow: number, value: string) {
      const input = within(await openCell(user, 'Размеры', sourceRow)).getByRole('textbox')
      await user.clear(input)
      await user.type(input, `${value}{Enter}`)
    }
    const ctrlZ = (target: Element = document.body, extra: Partial<KeyboardEventInit> = {}) =>
      fireEvent.keyDown(target, { key: 'z', code: 'KeyZ', ctrlKey: true, ...extra })

    it('кнопки «отменить» и «вернуть» — значки в ряду вкладок (справа от них), с подсказками клавиш; при открытии файла обе недоступны', async () => {
      await openFile()

      // Значок (svg) вместо символов ↶ ↷, подпись — aria-label, подсказка — data-tip.
      expect(undoButton().textContent?.trim()).toBe('')
      expect(undoButton().querySelector('svg')).not.toBeNull()
      expect(undoButton().getAttribute('data-tip')).toBe('Отменить (Ctrl+Z)')
      expect(redoButton().querySelector('svg')).not.toBeNull()
      expect(redoButton().getAttribute('data-tip')).toBe('Вернуть (Ctrl+Shift+Z)')
      expect(undoButton().getAttribute('aria-keyshortcuts')).toBe('Control+Z')
      expect(redoButton().textContent?.trim()).toBe('')
      expect(redoButton().getAttribute('aria-keyshortcuts')).toBe('Control+Shift+Z')
      const tabsRow = screen.getByRole('radiogroup', { name: 'Строки' })
      expect(tabsRow.parentElement?.contains(undoButton())).toBe(true)
      expect(tabsRow.parentElement?.contains(redoButton())).toBe(true)
      expect(tabsRow.compareDocumentPosition(undoButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(enabled()).toEqual([false, false])
    })

    it('правка одной ячейки: отмена возвращает значение и итог, повтор — правку', async () => {
      const { user } = await openFile()

      await typeSizes(user, 2, '37')
      expect(sizes()).toEqual(['37', '36--41', '40', '38'])
      expect(enabled()).toEqual([true, false])

      await user.click(undoButton())
      expect(sizes()).toEqual(['36-40', '36--41', '40', '38'])
      expect(tableTd(2, 'Размеры').className).toBe('')
      expect(tabs()).toBe(initialSummary)
      expect(enabled()).toEqual([false, true])

      await user.click(redoButton())
      expect(sizes()).toEqual(['37', '36--41', '40', '38'])
      expect(tableTd(2, 'Размеры').className).toBe('mk-fixed')
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(enabled()).toEqual([true, false])
    })

    it('несколько правок отменяются по одной; новая правка после отмены очищает «вернуть»', async () => {
      const { user } = await openFile()
      await typeSizes(user, 2, '37')
      await typeSizes(user, 4, '41')

      await user.click(undoButton())
      expect(sizes()).toEqual(['37', '36--41', '40', '38'])
      await user.click(undoButton())
      expect(sizes()).toEqual(['36-40', '36--41', '40', '38'])
      expect(enabled()).toEqual([false, true])

      await user.click(redoButton())
      expect(sizes()).toEqual(['37', '36--41', '40', '38'])
      expect(enabled()).toEqual([true, true])

      await typeSizes(user, 5, '39')
      expect(enabled()).toEqual([true, false])
      await user.click(undoButton())
      expect(sizes()).toEqual(['37', '36--41', '40', '38'])
    })

    it('«Такой же текст» отменяется одним шагом; отмена отзывает запомненное (прежнего ответа не было), повтор запоминает снова', async () => {
      const { user } = await openFile()
      await choose(user, 'Материал верха', 2, 'Текстиль')
      // После ответа открылось окошко следующего вопроса — закрываем.
      await user.keyboard('{Escape}')
      expect(uppers()).toEqual(['Текстиль', 'Текстиль', 'Искусственная кожа', 'иск. кожа'])
      expect(saveDecision).toHaveBeenCalledTimes(1)
      expect(saveDecision).toHaveBeenCalledWith('upper', 'иск. кожа', 'Текстиль')

      await user.click(undoButton())

      expect(uppers()).toEqual(['выберите', 'выберите', 'Искусственная кожа', 'иск. кожа'])
      expect(tabs()).toBe(initialSummary)
      await waitFor(() => expect(deleteDecision).toHaveBeenCalledTimes(1))
      expect(deleteDecision).toHaveBeenCalledWith('upper', 'иск. кожа')
      expect(saveDecision).toHaveBeenCalledTimes(1)

      await user.click(redoButton())

      expect(uppers()).toEqual(['Текстиль', 'Текстиль', 'Искусственная кожа', 'иск. кожа'])
      await waitFor(() => expect(saveDecision).toHaveBeenCalledTimes(2))
      expect(saveDecision).toHaveBeenLastCalledWith('upper', 'иск. кожа', 'Текстиль')
      expect(deleteDecision).toHaveBeenCalledTimes(1)
    })

    // Ячейки «кожзам» (строки 2, 3) уже исправлены человеком на «Текстиль» — такой ответ сервер и помнит.
    function answeredByHuman(prev: Partial<MarkingCell> = {}) {
      const data = sample()
      data.rows[0].cells.upper = cell('кожзам', 'Текстиль', 'fixed', { by: 'человек', ...prev })
      data.rows[1].cells.upper = cell('кожзам', 'Текстиль', 'fixed', { by: 'человек', ...prev })
      return data
    }

    it('ответ поверх ответа человека, запомненного до открытия страницы: отмена отзывает решение (прежнее не возвращает), повтор запоминает новый', async () => {
      const { user } = await openFile(answeredByHuman())
      await chooseIn(user, 'Материал верха', 2, SAME, 'Натуральная кожа')
      // Ячейка не была вопросом — окошко закрылось само.
      noDialog()
      expect(uppers()).toEqual(['Натуральная кожа', 'Натуральная кожа', 'Искусственная кожа', 'иск. кожа'])
      expect(saveDecision).toHaveBeenCalledTimes(1)
      expect(saveDecision).toHaveBeenCalledWith('upper', 'кожзам', 'Натуральная кожа')

      await user.click(undoButton())

      // Таблица вернулась к прежнему ответу, а решение на сервере отозвано: эта сессия его не запоминала.
      expect(uppers()).toEqual(['Текстиль', 'Текстиль', 'Искусственная кожа', 'иск. кожа'])
      await waitFor(() => expect(deleteDecision).toHaveBeenCalledTimes(1))
      expect(deleteDecision).toHaveBeenCalledWith('upper', 'кожзам')
      expect(saveDecision).toHaveBeenCalledTimes(1)

      await user.click(redoButton())

      expect(uppers()).toEqual(['Натуральная кожа', 'Натуральная кожа', 'Искусственная кожа', 'иск. кожа'])
      await waitFor(() => expect(saveDecision).toHaveBeenCalledTimes(2))
      expect(saveDecision).toHaveBeenLastCalledWith('upper', 'кожзам', 'Натуральная кожа')
      expect(deleteDecision).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['решил ИИ', { status: 'ai', by: 'DeepSeek' }],
      ['исправил словарь', { by: 'словарь' }],
      ['значение не из списка', { value: 'Кожзаменитель' }],
    ] as [string, Partial<MarkingCell>][])('прежнее значение — не ответ человека (%s): отмена тоже отзывает решение', async (_, prev) => {
      const { user } = await openFile(answeredByHuman(prev))
      await chooseIn(user, 'Материал верха', 2, SAME, 'Натуральная кожа')
      expect(saveDecision).toHaveBeenCalledWith('upper', 'кожзам', 'Натуральная кожа')

      await user.click(undoButton())

      await waitFor(() => expect(deleteDecision).toHaveBeenCalledTimes(1))
      expect(deleteDecision).toHaveBeenCalledWith('upper', 'кожзам')
      expect(saveDecision).toHaveBeenCalledTimes(1)
    })

    it('«Ячейка», затем «Такой же текст» на той же паре: отмена отзывает решение, а не запоминает ответ «Ячейка»', async () => {
      // «кожзам» — единственная ячейка с таким текстом: ответ «Такой же текст» на неё запоминается.
      const data = sample()
      data.rows[0].cells.upper = cell('кожзам', '', 'ask', { options: ['Текстиль'] })
      const { user } = await openFile(data)
      let popup = await openCell(user, 'Материал верха', 2)
      await user.click(scopeRadio(popup, 'Ячейка'))
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))
      await user.keyboard('{Escape}')
      // Ячейка стала ответом человека из списка, но в решения не ушла.
      expect(tableCell(2, 'Материал верха')).toBe('Текстиль')
      expect(tableTd(2, 'Материал верха').className).toBe('mk-fixed')
      expect(saveDecision).not.toHaveBeenCalled()

      popup = await openCell(user, 'Материал верха', 2)
      await user.click(scopeRadio(popup, SAME))
      await user.click(within(popup).getByRole('option', { name: 'Натуральная кожа' }))
      expect(saveDecision).toHaveBeenCalledTimes(1)
      expect(saveDecision).toHaveBeenCalledWith('upper', 'кожзам', 'Натуральная кожа')

      await user.click(undoButton())

      expect(tableCell(2, 'Материал верха')).toBe('Текстиль')
      await waitFor(() => expect(deleteDecision).toHaveBeenCalledTimes(1))
      expect(deleteDecision).toHaveBeenCalledWith('upper', 'кожзам')
      await act(async () => undefined)
      expect(saveDecision).toHaveBeenCalledTimes(1)
    })

    it('два запоминания одной пары за сессию (текст отличается регистром): отмена второго запоминает первый ответ, отмена первого отзывает; повтор — по порядку', async () => {
      const log: string[] = []
      saveDecision.mockImplementation(async (field, source, value) => { log.push(`save ${field} ${source} ${value}`) })
      deleteDecision.mockImplementation(async (field, source) => { log.push(`delete ${field} ${source}`) })
      const { user } = await openFile()
      // Строки 2 и 3: «иск. кожа» и «Иск. Кожа» — одна пара для запоминания.
      await choose(user, 'Материал верха', 2, 'Текстиль')
      await user.keyboard('{Escape}')
      const popup = await openCell(user, 'Материал верха', 3)
      await user.click(scopeRadio(popup, SAME))
      await user.click(within(popup).getByRole('option', { name: 'Шёлк' }))
      expect(uppers()).toEqual(['Шёлк', 'Шёлк', 'Искусственная кожа', 'иск. кожа'])
      await waitFor(() => expect(log).toEqual(['save upper иск. кожа Текстиль', 'save upper Иск. Кожа Шёлк']))

      await user.click(undoButton())
      expect(uppers()).toEqual(['Текстиль', 'Текстиль', 'Искусственная кожа', 'иск. кожа'])
      await waitFor(() => expect(log).toHaveLength(3))
      expect(log[2]).toBe('save upper Иск. Кожа Текстиль')

      await user.click(undoButton())
      expect(uppers()).toEqual(['выберите', 'выберите', 'Искусственная кожа', 'иск. кожа'])
      await waitFor(() => expect(log).toHaveLength(4))
      expect(log[3]).toBe('delete upper иск. кожа')

      await user.click(redoButton())
      expect(uppers()).toEqual(['Текстиль', 'Текстиль', 'Искусственная кожа', 'иск. кожа'])
      await waitFor(() => expect(log).toHaveLength(5))
      expect(log[4]).toBe('save upper иск. кожа Текстиль')

      await user.click(redoButton())
      expect(uppers()).toEqual(['Шёлк', 'Шёлк', 'Искусственная кожа', 'иск. кожа'])
      await waitFor(() => expect(log).toHaveLength(6))
      expect(log[5]).toBe('save upper Иск. Кожа Шёлк')
    })

    it('после отмены с отзывом новое запоминание той же пары при отмене снова отзывается', async () => {
      const { user } = await openFile()
      await choose(user, 'Материал верха', 2, 'Текстиль')
      await user.keyboard('{Escape}')
      await user.click(undoButton())
      await waitFor(() => expect(deleteDecision).toHaveBeenCalledTimes(1))

      await choose(user, 'Материал верха', 2, 'Шёлк')
      await user.keyboard('{Escape}')
      expect(uppers()).toEqual(['Шёлк', 'Шёлк', 'Искусственная кожа', 'иск. кожа'])
      expect(saveDecision).toHaveBeenCalledTimes(2)
      expect(saveDecision).toHaveBeenLastCalledWith('upper', 'иск. кожа', 'Шёлк')

      await user.click(undoButton())

      expect(uppers()).toEqual(['выберите', 'выберите', 'Искусственная кожа', 'иск. кожа'])
      await waitFor(() => expect(deleteDecision).toHaveBeenCalledTimes(2))
      expect(deleteDecision).toHaveBeenLastCalledWith('upper', 'иск. кожа')
      await act(async () => undefined)
      expect(saveDecision).toHaveBeenCalledTimes(2)
    })

    it('Ctrl+Z отзывает запомненное, Ctrl+Shift+Z запоминает снова', async () => {
      const { user } = await openFile()
      await choose(user, 'Материал верха', 3, 'Текстиль')
      await user.keyboard('{Escape}')

      ctrlZ()

      expect(uppers()).toEqual(['выберите', 'выберите', 'Искусственная кожа', 'иск. кожа'])
      await waitFor(() => expect(deleteDecision).toHaveBeenCalledTimes(1))
      expect(deleteDecision).toHaveBeenCalledWith('upper', 'Иск. Кожа')

      ctrlZ(document.body, { key: 'Z', shiftKey: true })

      expect(uppers()).toEqual(['Текстиль', 'Текстиль', 'Искусственная кожа', 'иск. кожа'])
      await waitFor(() => expect(saveDecision).toHaveBeenCalledTimes(2))
      expect(saveDecision).toHaveBeenLastCalledWith('upper', 'Иск. Кожа', 'Текстиль')
    })

    it('правки без запоминания при отмене и повторе решений не трогают', async () => {
      const { user } = await openFile()
      // «Ячейка».
      let popup = await openCell(user, 'Материал верха', 2)
      await user.click(scopeRadio(popup, 'Ячейка'))
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))
      await user.keyboard('{Escape}')
      // Ячейка, у которой «Такой же текст» скрыт (не запомнится: у «иск. кожа» в других строках другие значения).
      popup = await openCell(user, 'Материал верха', 4)
      expect(scopeNames(popup)).not.toContainEqual(expect.stringMatching(SAME))
      await user.click(within(popup).getByRole('option', { name: 'Шёлк' }))
      // «Пустые».
      await choose(user, 'Пол', 3, 'Женский')
      await user.keyboard('{Escape}')
      // «Весь столбец».
      popup = await openCell(user, 'Торговая марка', 5)
      await user.click(scopeRadio(popup, 'Весь столбец 4'))
      await user.click(within(popup).getByRole('option', { name: 'Nike' }))
      expect(saveDecision).not.toHaveBeenCalled()

      for (let step = 0; step < 4; step++) await user.click(undoButton())
      expect(tabs()).toBe(initialSummary)
      for (let step = 0; step < 4; step++) await user.click(redoButton())
      expect(uppers()).toEqual(['Текстиль', 'выберите', 'Шёлк', 'иск. кожа'])
      await act(async () => undefined)

      expect(saveDecision).not.toHaveBeenCalled()
      expect(deleteDecision).not.toHaveBeenCalled()
    })

    it('запросы к решениям по очереди: отзыв — после ответа на запоминание, повтор — после ответа на отзыв', async () => {
      const remembered = deferred()
      const revoked = deferred()
      saveDecision.mockReturnValueOnce(remembered.promise)
      deleteDecision.mockReturnValueOnce(revoked.promise)
      const { user } = await openFile()
      await choose(user, 'Материал верха', 2, 'Текстиль')
      await user.keyboard('{Escape}')
      expect(saveDecision).toHaveBeenCalledTimes(1)

      await user.click(undoButton())
      // Таблица откатилась сразу, отзыв ждёт ответа на запоминание.
      expect(uppers()).toEqual(['выберите', 'выберите', 'Искусственная кожа', 'иск. кожа'])
      expect(deleteDecision).not.toHaveBeenCalled()

      await act(async () => remembered.resolve())
      await waitFor(() => expect(deleteDecision).toHaveBeenCalledTimes(1))
      expect(deleteDecision).toHaveBeenCalledWith('upper', 'иск. кожа')

      await user.click(redoButton())
      expect(uppers()).toEqual(['Текстиль', 'Текстиль', 'Искусственная кожа', 'иск. кожа'])
      expect(saveDecision).toHaveBeenCalledTimes(1)

      await act(async () => revoked.resolve())
      await waitFor(() => expect(saveDecision).toHaveBeenCalledTimes(2))
      expect(saveDecision).toHaveBeenLastCalledWith('upper', 'иск. кожа', 'Текстиль')
    })

    it('ошибка отзыва: таблица откатилась, «Не удалось отозвать запомненный ответ…»; «Повторить» отзывает ещё раз и убирает сообщение', async () => {
      deleteDecision.mockRejectedValueOnce(new Error('сеть недоступна'))
      const { user } = await openFile()
      await choose(user, 'Материал верха', 2, 'Текстиль')
      await user.keyboard('{Escape}')

      await user.click(undoButton())

      expect(uppers()).toEqual(['выберите', 'выберите', 'Искусственная кожа', 'иск. кожа'])
      await waitFor(() => expect(alertStarting('Не удалось отозвать запомненный ответ')).not.toBeNull())
      expect(deleteDecision).toHaveBeenCalledTimes(1)

      await user.click(within(alertStarting('Не удалось отозвать запомненный ответ') as HTMLElement).getByRole('button', { name: 'Повторить' }))

      await waitFor(() => expect(alertStarting('Не удалось отозвать запомненный ответ')).toBeNull())
      expect(deleteDecision).toHaveBeenCalledTimes(2)
      expect(deleteDecision).toHaveBeenLastCalledWith('upper', 'иск. кожа')
      expect(uppers()).toEqual(['выберите', 'выберите', 'Искусственная кожа', 'иск. кожа'])
    })

    it('ошибка повторного запоминания: «Ответ не запомнен на будущее…»; «Повторить» запоминает ещё раз', async () => {
      saveDecision.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('сеть недоступна'))
      const { user } = await openFile()
      await choose(user, 'Материал верха', 2, 'Текстиль')
      await user.keyboard('{Escape}')
      await user.click(undoButton())
      await waitFor(() => expect(deleteDecision).toHaveBeenCalledTimes(1))

      await user.click(redoButton())

      expect(uppers()).toEqual(['Текстиль', 'Текстиль', 'Искусственная кожа', 'иск. кожа'])
      await waitFor(() => expect(alertStarting('Ответ не запомнен на будущее')).not.toBeNull())
      expect(saveDecision).toHaveBeenCalledTimes(2)

      await user.click(within(alertStarting('Ответ не запомнен на будущее') as HTMLElement).getByRole('button', { name: 'Повторить' }))

      await waitFor(() => expect(alertStarting('Ответ не запомнен на будущее')).toBeNull())
      expect(saveDecision).toHaveBeenCalledTimes(3)
      expect(saveDecision).toHaveBeenLastCalledWith('upper', 'иск. кожа', 'Текстиль')
    })

    it('сообщение об ошибке отзыва закрывается крестиком, запрос не повторяется', async () => {
      deleteDecision.mockRejectedValueOnce(new Error('сеть недоступна'))
      const { user } = await openFile()
      await choose(user, 'Материал верха', 2, 'Текстиль')
      await user.keyboard('{Escape}')
      await user.click(undoButton())
      await waitFor(() => expect(alertStarting('Не удалось отозвать запомненный ответ')).not.toBeNull())

      await user.click(within(alertStarting('Не удалось отозвать запомненный ответ') as HTMLElement).getByRole('button', { name: 'Закрыть' }))

      expect(alertStarting('Не удалось отозвать запомненный ответ')).toBeNull()
      expect(deleteDecision).toHaveBeenCalledTimes(1)
    })

    it('«Весь столбец» отменяется одним шагом', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Материал верха', 2)
      await user.click(scopeRadio(popup, 'Весь столбец 4'))
      await user.click(within(popup).getByRole('option', { name: 'Шёлк' }))
      await user.keyboard('{Escape}')
      expect(uppers()).toEqual(['Шёлк', 'Шёлк', 'Шёлк', 'Шёлк'])

      await user.click(undoButton())

      expect(uppers()).toEqual(['выберите', 'выберите', 'Искусственная кожа', 'иск. кожа'])
      expect(tabs()).toBe(initialSummary)
      expect(enabled()).toEqual([false, true])
    })

    it('«Пустые» по коробкам отменяется одним шагом вместе с пересчитанным итого', async () => {
      // Как в тесте массовой правки коробок: пусты коробки строк 2 и 3, строка 4 — 3 × 2 = 6.
      const data = counts()
      data.rows[0].cells.boxes = cell('', '', 'ask')
      data.rows[0].cells.pairsPerBox = cell('12', '12', 'ok')
      data.rows[1].cells.boxes = cell('', '', 'ask')
      data.rows[1].cells.totalPairs = cell('', '', 'ok')
      data.rows.push({ sourceRow: 4, cells: {
        article: cell('A-3', 'A-3', 'ok'), child: cell('нет', 'Нет', 'ok'),
        boxes: cell('3', '3', 'ok'), pairsPerBox: cell('2', '2', 'ok'), totalPairs: cell('6', '6', 'ok'),
      } })
      const { user } = await openFile(data)
      const popup = await openCell(user, 'Количество коробок', 2)
      await user.click(scopeRadio(popup, 'Пустые 2'))
      await user.type(within(popup).getByRole('textbox', { name: 'Количество коробок, строка 1' }), '10{Enter}')
      await user.keyboard('{Escape}')
      expect([2, 3, 4].map((row) => tableCell(row, 'Итого пар'))).toEqual(['120', '60', '6'])

      await user.click(undoButton())

      expect([2, 3, 4].map((row) => tableCell(row, 'Коробок'))).toEqual(['укажите', 'укажите', '3'])
      expect([2, 3, 4].map((row) => tableCell(row, 'Итого пар'))).toEqual(['—', '—', '6'])
      expect(tableTd(2, 'Итого пар').className).toBe('')
      expect(enabled()).toEqual([false, true])

      await user.click(redoButton())

      expect([2, 3, 4].map((row) => tableCell(row, 'Коробок'))).toEqual(['10', '10', '3'])
      expect([2, 3, 4].map((row) => tableCell(row, 'Итого пар'))).toEqual(['120', '60', '6'])
    })

    it('отмена выбора в замечании возвращает и значение, и замечание; повтор снова убирает его', async () => {
      const remarks: MarkingRemark[] = [
        { rows: [3], field: 'gender', text: 'Размеры детские, а пол не указан', suggestion: 'Женский', byPhoto: true },
        { rows: [5], field: 'upper', text: 'В файле «иск. кожа», значение не из списка' },
      ]
      const { user } = await openFile(answered({ check: { remarks, checked: 3, ai: { used: [], error: '' } } }))
      const block = screen.getByRole('region', { name: 'Замечания проверки' })
      await pickRemark(user, 'Строка 2 · Пол · по фото', 'Пол', 'Мужской')
      expect(within(block).getAllByRole('listitem')).toHaveLength(1)

      await user.click(undoButton())

      expect(tableCell(3, 'Пол')).toBe('—')
      const restored = screen.getByRole('region', { name: 'Замечания проверки' })
      expect(within(restored).getAllByRole('listitem')).toHaveLength(2)
      expect(captions(restored)).toContain('Строка 2 · Пол · по фото')

      await user.click(redoButton())

      expect(tableCell(3, 'Пол')).toBe('Мужской')
      expect(within(screen.getByRole('region', { name: 'Замечания проверки' })).getAllByRole('listitem')).toHaveLength(1)
      // Выбор в замечании не запоминается — и отмена с повтором решений не трогают.
      await act(async () => undefined)
      expect(saveDecision).not.toHaveBeenCalled()
      expect(deleteDecision).not.toHaveBeenCalled()
    })

    it('Ctrl+Z — отмена, Ctrl+Shift+Z — повтор, по физической клавише (русская раскладка «я»); Cmd тоже; с Alt — нет', async () => {
      const { user } = await openFile()
      await typeSizes(user, 2, '37')

      ctrlZ(document.body, { key: 'я' })
      expect(tableCell(2, 'Размеры')).toBe('36-40')

      ctrlZ(document.body, { key: 'Я', shiftKey: true })
      expect(tableCell(2, 'Размеры')).toBe('37')

      ctrlZ(document.body, { altKey: true })
      expect(tableCell(2, 'Размеры')).toBe('37')

      ctrlZ(document.body, { ctrlKey: false, metaKey: true })
      expect(tableCell(2, 'Размеры')).toBe('36-40')
      ctrlZ(document.body, { ctrlKey: false, metaKey: true, shiftKey: true, key: 'Z' })
      expect(tableCell(2, 'Размеры')).toBe('37')

      // Буква z на другой физической клавише — не отмена.
      fireEvent.keyDown(document.body, { key: 'z', code: 'KeyY', ctrlKey: true })
      expect(tableCell(2, 'Размеры')).toBe('37')
    })

    it('Ctrl+Z в поле ввода (поиск в окошке) таблицу не отменяет', async () => {
      const { user } = await openFile()
      await typeSizes(user, 2, '37')
      const search = within(await openCell(user, 'Материал верха', 2)).getByRole('combobox', { name: 'Поиск по списку' })
      expect(document.activeElement).toBe(search)

      ctrlZ(search)

      expect(tableCell(2, 'Размеры')).toBe('37')
      expect(undoButton().disabled).toBe(false)
    })

    it('смена листа сбрасывает историю: обе кнопки недоступны, Ctrl+Z ничего не делает', async () => {
      const sheets = ['Лист1', 'Лист2']
      const { user } = await openFile(sample({ sheets }))
      await typeSizes(user, 2, '37')
      await typeSizes(user, 4, '41')
      await user.click(undoButton())
      expect(enabled()).toEqual([true, true])

      changeSheet.mockResolvedValue(sample({ sheets, sheet: 'Лист2' }))
      await user.selectOptions(screen.getByRole('combobox', { name: 'Лист' }), 'Лист2')
      await screen.findByRole('table')
      expect(sheetSelectValue()).toBe('Лист2')

      expect(enabled()).toEqual([false, false])
      ctrlZ()
      expect(sizes()).toEqual(['36-40', '36--41', '40', '38'])
    })
  })

  it('«Скачать Excel» сначала досылает текущие строки — уже с ответом, потом скачивает файл', async () => {
    const { user } = await openFile()
    await choose(user, 'Материал верха', 2, 'Текстиль')

    await user.click(downloadButton())

    expect(exportFile).toHaveBeenCalledTimes(1)
    expect(exportFile).toHaveBeenCalledWith(12)
    expect(saveFile).toHaveBeenCalledTimes(1)
    const [id, sheet, rows] = saveFile.mock.calls[0]
    expect(id).toBe(12)
    expect(sheet).toBe('Лист1')
    expect(rows.map((row) => row.cells.upper.value)).toEqual(['Текстиль', 'Текстиль', 'Искусственная кожа', 'иск. кожа'])
    expect(rows[0].cells.upper.status).toBe('fixed')
    expect(rows[0].cells.brand.value).toBe('Nike')
    expect(saveFile.mock.invocationCallOrder[0]).toBeLessThan(exportFile.mock.invocationCallOrder[0])
  })

  describe('проверка таблицы', () => {
    const checkButton = () => screen.getByRole('button', { name: 'Проверить' }) as HTMLButtonElement
    const remarksBlock = () => screen.queryByRole('region', { name: 'Замечания проверки' })
    const remarks: MarkingRemark[] = [
      { rows: [3], field: 'gender', text: 'Размеры детские, а пол не указан', suggestion: 'Женский', byPhoto: true },
      { rows: [5], field: 'upper', text: 'В файле «иск. кожа», значение не из списка' },
    ]

    const hint = () => document.querySelector('.mk-actions-hint')

    it('с вопросами «Проверить» недоступна, причина — текстом рядом (aria-describedby); без вопросов — доступна и главная', async () => {
      await openFile()
      expect(checkButton().disabled).toBe(true)
      expect(checkButton().getAttribute('title')).toBeNull()
      expect(hint()?.textContent).toBe('Чтобы проверить и скопировать, ответьте на 5 вопросов в 3 строках')
      expect(hint()?.id).toBeTruthy()
      expect(checkButton().getAttribute('aria-describedby')).toBe(hint()?.id)
      expect(checkButton().classList.contains('secondary')).toBe(true)
      expect(downloadButton().classList.contains('secondary')).toBe(true)
      cleanup()

      await openFile(answered())
      expect(checkButton().disabled).toBe(false)
      expect(checkButton().getAttribute('title')).toBeNull()
      expect(hint()).toBeNull()
      expect(checkButton().getAttribute('aria-describedby')).toBeNull()
      // Без вопросов «Проверить» — главная (primary: без класса secondary), «Скачать Excel» — по-прежнему вторичная.
      expect(checkButton().classList.contains('secondary')).toBe(false)
      expect(downloadButton().classList.contains('secondary')).toBe(true)
    })

    it('подсказка обновляет число вопросов и строк после ответа', async () => {
      const { user } = await openFile()
      expect(hintText()).toBe('Чтобы проверить и скопировать, ответьте на 5 вопросов в 3 строках')

      // «Такой же текст»: верх строк 2 и 3 — остались вопросы строк 3 (пол, размеры) и 4 (пол).
      await choose(user, 'Материал верха', 2, 'Текстиль')

      expect(hintText()).toBe('Чтобы проверить и скопировать, ответьте на 3 вопроса в 2 строках')
      expect(tabCount('С вопросами')).toBe(2)
    })

    it('подсказка: склонение «вопрос / вопроса / вопросов» и «строке / строках»', async () => {
      // n ячеек-вопросов (размеры) в первых rows строках, остальные вопросы отвечены; строк в файле — сколько нужно.
      const withAsks = (asks: number[]) => {
        const data = answered()
        const template = data.rows[3]
        data.rows = asks.map((ask, i) => ({
          sourceRow: i + 2,
          cells: {
            ...template.cells,
            upper: cell('иск. кожа', 'иск. кожа', ask >= 2 ? 'ask' : 'ok'),
            gender: cell('жен', 'Женский', ask >= 3 ? 'ask' : 'ok'),
            sizes: cell('38', '38', ask >= 1 ? 'ask' : 'ok'),
          },
        }))
        return data
      }
      const cases: [number[], string][] = [
        [[1], 'ответьте на 1 вопрос в 1 строке'],
        [[2], 'ответьте на 2 вопроса в 1 строке'],
        [[2, 1], 'ответьте на 3 вопроса в 2 строках'],
        [[3, 2, 0], 'ответьте на 5 вопросов в 2 строках'],
        [[1, 1, 1, 1, 1], 'ответьте на 5 вопросов в 5 строках'],
        [Array(11).fill(1), 'ответьте на 11 вопросов в 11 строках'],
        [Array(21).fill(1), 'ответьте на 21 вопрос в 21 строке'],
        [[3, ...Array(21).fill(1)], 'ответьте на 24 вопроса в 22 строках'],
      ]
      for (const [asks, text] of cases) {
        await openFile(withAsks(asks))
        expect(hintText(), asks.join(',')).toBe(`Чтобы проверить и скопировать, ${text}`)
        expect(checkButton().getAttribute('aria-describedby')).toBe(hint()?.id)
        cleanup()
      }

      // Вопросов нет — подсказки нет.
      await openFile(withAsks([0, 0]))
      expect(hint()).toBeNull()
      expect(checkButton().getAttribute('aria-describedby')).toBeNull()
    })

    it('сначала досылает текущие строки, потом проверяет сохранённое; показывает замечания', async () => {
      checkFile.mockResolvedValue({ remarks, checked: 3, ai: { used: ['first'], error: '' } })
      const { user } = await openFile(answered())
      await chooseIn(user, 'Материал верха', 2, SAME, 'Текстиль')

      await user.click(checkButton())

      expect(checkFile).toHaveBeenCalledTimes(1)
      expect(checkFile).toHaveBeenCalledWith(12)
      expect(saveFile).toHaveBeenCalledTimes(1)
      const [, , rows] = saveFile.mock.calls[0]
      expect(rows.map((row) => row.cells.upper.value)).toEqual(['Текстиль', 'Текстиль', 'Искусственная кожа', 'иск. кожа'])
      expect(saveFile.mock.invocationCallOrder[0]).toBeLessThan(checkFile.mock.invocationCallOrder[0])
      const block = await screen.findByRole('region', { name: 'Замечания проверки' })
      expect(within(block).getAllByRole('listitem')).toHaveLength(2)
      expect(captions(block)).toEqual(['Строка 2 · Пол · по фото', 'Строка 4 · Материал верха'])
      expect(within(block).getByText('Размеры детские, а пол не указан')).toBeTruthy()
      expect(within(block).getByText('не заполнено → Женский')).toBeTruthy()
      expect(within(block).getAllByText(/→/)).toHaveLength(1)
    })

    it('строки замечания подписаны номерами строк таблицы, а не файла', async () => {
      checkFile.mockResolvedValue({ remarks: [{ rows: [4, 5], field: 'upper', text: 'Разный материал' }], checked: 3, ai: { used: ['first'], error: '' } })
      const data = answered()
      data.rows = data.rows.slice(1)
      const { user } = await openFile(data)

      await user.click(checkButton())

      const block = await screen.findByRole('region', { name: 'Замечания проверки' })
      expect(captions(block)).toEqual(['Строки 2, 3 · Материал верха'])
      // Номера — кнопки перехода к строке таблицы.
      expect(within(block).getByRole('button', { name: 'Показать строку 2' })).toBeTruthy()
      expect(within(block).getByRole('button', { name: 'Показать строку 3' })).toBeTruthy()
    })

    it('строк больше четырёх — первые четыре и «… (N)»; строка не из таблицы — номер файла без ссылки', async () => {
      const data = answered()
      data.rows = Array.from({ length: 14 }, (_, i) => ({ sourceRow: 90 + i, cells: { gender: cell('', '', 'ok') } }))
      const rows = [90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103]
      await openFile({ ...data, check: { remarks: [
        { rows, field: 'gender', text: 'Пол не указан' },
        { rows: [200], field: 'sizes', text: 'Нет строки' },
      ], checked: 3, ai: { used: [], error: '' } } })

      const block = remarksRegion()
      expect(captions(block)).toEqual(['Строки 1, 2, 3, 4… (14) · Пол', 'Строка 200 · Размеры'])
      expect(within(block).getAllByRole('button', { name: /^Показать строку/ }).map((button) => button.textContent)).toEqual(['1', '2', '3', '4'])
    })

    it('выбор в замечании меняет только строки замечания, убирает замечание и не запоминается', async () => {
      checkFile.mockResolvedValue({ remarks, checked: 3, ai: { used: ['first'], error: '' } })
      const { user } = await openFile(answered())
      await user.click(checkButton())
      const block = await screen.findByRole('region', { name: 'Замечания проверки' })

      await pickRemark(user, 'Строка 2 · Пол · по фото', 'Пол', 'Мужской')

      expect(tableCell(3, 'Пол')).toBe('Мужской')
      // Строка 4: тот же текст из файла и то же пустое значение, но в замечание не входит — не тронута
      // (вопросов уже нет — пустая ячейка показана прочерком).
      expect(tableCell(4, 'Пол')).toBe('—')
      expect(tableCell(2, 'Пол')).toBe('Мужской')
      expect(tabs()).toBe('Все 4 · С вопросами 0 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · С замечаниями 1')
      expect(within(block).getAllByRole('listitem')).toHaveLength(1)
      expect(captions(block)).toEqual(['Строка 4 · Материал верха'])
      noDialog()
      expect(saveDecision).not.toHaveBeenCalled()
    })

    it('до проверки нет ни карточки замечаний, ни строки «Замечаний нет» (и при проверке из файла, где ничего не проверено)', async () => {
      await openFile(answered())
      expect(remarksBlock()).toBeNull()
      expect(checkOk()).toBeUndefined()
      expect(screen.queryByText('Проверка не выполнена')).toBeNull()
      expect(within(headActions()).getByRole('button', { name: 'Проверить' })).toBeTruthy()
      cleanup()

      await openFile(answered({ check: { remarks: [], checked: 0, ai: { used: [], error: '' } } }))
      expect(remarksBlock()).toBeNull()
      expect(checkOk()).toBeUndefined()
      expect(screen.queryByText('Проверка не выполнена')).toBeNull()
      expect(within(headActions()).getByRole('button', { name: 'Проверить' })).toBeTruthy()
    })

    it('замечаний нет — строка «✓ Замечаний нет» с «Проверить заново» вместо карточки, в шапке проверки нет', async () => {
      checkFile.mockResolvedValue({ remarks: [], checked: 3, ai: { used: ['first'], error: '' } })
      const { user } = await openFile(answered())

      await user.click(checkButton())

      await waitFor(() => expect(checkOk()).toBeTruthy())
      expectCheckOk()
      expect(checkOk()?.querySelector('svg')).toBeTruthy()
      expect(screen.queryByText(/Проверка неполная/)).toBeNull()
    })

    it('сбой ИИ при проверке — предупреждение «Проверка неполная»', async () => {
      checkFile.mockResolvedValue({ remarks: [], checked: 1, ai: { used: ['first'], error: 'first: тайм-аут' } })
      const { user } = await openFile(answered())

      await user.click(checkButton())

      expect(await screen.findByText('Проверка неполная: first: тайм-аут')).toBeTruthy()
    })

    it('ошибка проверки — текст ошибки, замечаний нет', async () => {
      checkFile.mockRejectedValue(new Error('ИИ выключен: проверка недоступна'))
      const { user } = await openFile(answered())

      await user.click(checkButton())

      expect((await screen.findByRole('alert')).textContent).toBe('ИИ выключен: проверка недоступна')
      expect(remarksBlock()).toBeNull()
      expect(checkButton().disabled).toBe(false)
    })

    it('замечания при открытии файла — из последней проверки на сервере', async () => {
      await openFile(answered({ check: { remarks, checked: 3, ai: { used: [], error: '' } } }))

      const block = screen.getByRole('region', { name: 'Замечания проверки' })
      expect(within(block).getAllByRole('listitem')).toHaveLength(2)
      expect(captions(block)[0]).toBe('Строка 2 · Пол · по фото')
      expect(checkFile).not.toHaveBeenCalled()
    })

    it('смена листа убирает замечания', async () => {
      checkFile.mockResolvedValue({ remarks, checked: 3, ai: { used: ['first'], error: 'first: тайм-аут' } })
      const { user } = await openFile(answered({ sheets: ['Лист1', 'Лист2'] }))
      await user.click(checkButton())
      await screen.findByRole('region', { name: 'Замечания проверки' })

      changeSheet.mockResolvedValue(answered({ sheets: ['Лист1', 'Лист2'], sheet: 'Лист2' }))
      fireEvent.change(screen.getByRole('combobox', { name: 'Лист' }), { target: { value: 'Лист2' } })
      await screen.findByRole('table')
      expect(sheetSelectValue()).toBe('Лист2')

      expect(remarksBlock()).toBeNull()
      expect(screen.queryByText(/Проверка неполная/)).toBeNull()
    })

    it('ничего не проверено и замечаний нет — ни карточки, ни строки «Замечаний нет»; предупреждение и «Проверить» в шапке', async () => {
      checkFile.mockResolvedValue({ remarks: [], checked: 0, ai: { used: [], error: 'first: тайм-аут' } })
      const { user } = await openFile(answered())

      await user.click(checkButton())

      expect(await screen.findByText('Проверка неполная: first: тайм-аут')).toBeTruthy()
      expect(remarksBlock()).toBeNull()
      expect(checkOk()).toBeUndefined()
      expect(screen.queryByText('Проверка не выполнена')).toBeNull()
      expect(screen.queryByText(/Замечаний нет/)).toBeNull()
      expect(within(headActions()).getByRole('button', { name: 'Проверить' })).toBeTruthy()
    })

    it('последнее замечание разобрано человеком — карточка уходит, строка «✓ Замечаний нет»', async () => {
      checkFile.mockResolvedValue({ remarks: [remarks[0]], checked: 3, ai: { used: ['first'], error: '' } })
      const { user } = await openFile(answered())
      await user.click(checkButton())
      await screen.findByRole('region', { name: 'Замечания проверки' })

      await pickRemark(user, 'Строка 2 · Пол · по фото', 'Пол', 'Мужской')

      expectCheckOk()
      expect(screen.queryByText('Проверка не выполнена')).toBeNull()
    })

    const sheetSelect = () => screen.getByRole('combobox', { name: 'Лист' }) as HTMLSelectElement

    it('во время проверки выбор листа недоступен, после ответа — доступен', async () => {
      let finish: (value: MarkingCheck) => void = () => undefined
      checkFile.mockReturnValue(new Promise((resolve) => { finish = resolve }))
      const { user } = await openFile(answered({ sheets: ['Лист1', 'Лист2'] }))
      expect(sheetSelect().disabled).toBe(false)

      await user.click(checkButton())

      expect(screen.getByRole('button', { name: 'Проверяем…' })).toBeTruthy()
      expect(sheetSelect().disabled).toBe(true)
      await act(async () => finish({ remarks: [], checked: 3, ai: { used: ['first'], error: '' } }))
      expect(sheetSelect().disabled).toBe(false)
    })

    it('во время смены листа «Проверить» недоступна', async () => {
      const { user } = await openFile(answered({ sheets: ['Лист1', 'Лист2'] }))
      changeSheet.mockReturnValue(new Promise(() => undefined))

      await user.selectOptions(sheetSelect(), 'Лист2')

      expect(checkButton().disabled).toBe(true)
    })

    it('409 «лист сменили» от проверки — текст сервера, замечаний нет', async () => {
      checkFile.mockRejectedValue(Object.assign(new Error('Лист сменили, пока шла проверка: запустите проверку ещё раз'), { status: 409 }))
      const { user } = await openFile(answered())

      await user.click(checkButton())

      expect((await screen.findByRole('alert')).textContent).toBe('Лист сменили, пока шла проверка: запустите проверку ещё раз')
      expect(remarksBlock()).toBeNull()
      expect(checkButton().disabled).toBe(false)
    })
  })

  describe('замечания проверки: группы, переход, свёртывание', () => {
    const undoButton = () => screen.getByRole('button', { name: 'Отменить правку' }) as HTMLButtonElement
    const genders = () => [2, 3, 4, 5].map((row) => tableCell(row, 'Пол'))
    // Пол строк 3 и 4 (строки таблицы 2, 3) пуст — два замечания с одной подсказкой и одним значением — одна группа.
    const grouped: MarkingRemark[] = [
      { rows: [3], field: 'gender', text: 'Пол не указан', suggestion: 'Женский' },
      { rows: [4, 3], field: 'gender', text: 'Пол не указан', suggestion: 'Женский' },
      { rows: [3], field: 'gender', text: 'Размеры детские', suggestion: 'Женский', byPhoto: true },
      { rows: [5], field: 'upper', text: 'В файле «иск. кожа», значение не из списка' },
    ]
    // Заголовок карточки для grouped: группы «Строки 2, 3 · Пол» и «Строка 4 · Материал верха», строки файла 3, 4, 5.
    const GROUPED_TITLE = 'Замечания · 2 группы · 3 строки'
    const withCheck = (remarks: MarkingRemark[], checked = 3) => answered({ check: { remarks, checked, ai: { used: [], error: '' } } })
    const group = remarkGroup
    const lastSentRemarks = () => saveFile.mock.calls[saveFile.mock.calls.length - 1][3]
    // Подписи кнопок действий группы по порядку.
    const actionNames = (item: HTMLElement) => [...item.querySelectorAll('.mk-check-actions button')].map((button) => button.textContent)
    // Главная кнопка: Button без варианта — primary (без класса secondary).
    const isPrimary = (button: HTMLElement) => !button.classList.contains('secondary')

    afterEach(() => {
      vi.useRealTimers()
      localStorage.clear()
    })

    it('замечания с одинаковыми полем, значением и подсказкой — одна группа «Строки 2, 3», тексты без повторов; «текущее → подсказка», «Принять», «Другое ▾», «Оставить»', async () => {
      await openFile(withCheck(grouped))

      const block = remarksRegion()
      expect(within(block).getAllByRole('listitem')).toHaveLength(2)
      expect(captions(block)).toEqual(['Строки 2, 3 · Пол · по фото', 'Строка 4 · Материал верха'])
      const genderGroup = group('Строки 2, 3 · Пол · по фото')
      // Повтор «Пол не указан» схлопнут: второй текст — под «ещё 1 пояснение ▸».
      expect(within(genderGroup).getAllByText('Пол не указан')).toHaveLength(1)
      expect(within(genderGroup).queryByText('Размеры детские')).toBeNull()
      expect(within(genderGroup).getByRole('button', { name: 'ещё 1 пояснение ▸' })).toBeTruthy()
      expect(within(genderGroup).getByText('не заполнено → Женский')).toBeTruthy()
      expect(actionNames(genderGroup)).toEqual(['Принять', 'Другое ▾', 'Оставить'])
      expect(isPrimary(within(genderGroup).getByRole('button', { name: 'Принять' }))).toBe(true)
      expect(isPrimary(within(genderGroup).getByRole('button', { name: 'Оставить' }))).toBe(false)
      const other = within(genderGroup).getByRole('button', { name: 'Другое ▾' })
      expect(isPrimary(other)).toBe(false)
      expect(other.getAttribute('aria-haspopup')).toBe('dialog')
      expect(other.getAttribute('aria-expanded')).toBe('false')
      // Без подсказки — ни «→», ни «Принять»; «Изменить ▾» и «Оставить».
      const upperGroup = group('Строка 4 · Материал верха')
      expect(within(upperGroup).queryByText(/→/)).toBeNull()
      expect(within(upperGroup).queryByRole('button', { name: /^Принять/ })).toBeNull()
      expect(within(upperGroup).queryByRole('button', { name: /^Другое/ })).toBeNull()
      expect(actionNames(upperGroup)).toEqual(['Изменить ▾', 'Оставить'])
      expect(within(upperGroup).getByRole('button', { name: 'Изменить ▾' }).getAttribute('aria-haspopup')).toBe('dialog')
      // Прежних подписей нет.
      expect(within(block).queryByText(/предлагает/)).toBeNull()
      expect(within(block).queryByRole('button', { name: 'Оставить как есть' })).toBeNull()
      expect(within(block).queryByRole('button', { name: /^Принять для/ })).toBeNull()
      // Выпадающего списка в карточке больше нет.
      expect(within(block).queryByRole('combobox')).toBeNull()
      expect(within(block).getByRole('button', { name: 'Принять все подсказки (1)' })).toBeTruthy()
    })

    it('текущее значение заполнено — «{текущее} → {подсказка}»', async () => {
      await openFile(withCheck([{ rows: [2], field: 'gender', text: 'На фото женская модель', suggestion: 'Женский' }]))

      expect(within(group('Строка 1 · Пол')).getByText('Мужской → Женский')).toBeTruthy()
    })

    it('один текст — без «ещё … пояснени…»', async () => {
      await openFile(withCheck([{ rows: [3], field: 'gender', text: 'Пол не указан', suggestion: 'Женский' }]))

      const item = group('Строка 2 · Пол')
      expect(within(item).getByText('Пол не указан')).toBeTruthy()
      expect(within(item).queryByRole('button', { name: /^ещё/ })).toBeNull()
    })

    it('«ещё N пояснений ▸» раскрывает остальные тексты (aria-expanded), повторный щелчок прячет; склонение 1 / 2 / 5', async () => {
      const texts = (n: number): MarkingRemark[] => Array.from({ length: n }, (_, i) => ({ rows: [3], field: 'gender', text: `Пояснение ${i + 1}`, suggestion: 'Женский' }))
      const { user } = await openFile(withCheck(texts(6)))

      const item = group('Строка 2 · Пол')
      expect(within(item).getByText('Пояснение 1')).toBeTruthy()
      for (let i = 2; i <= 6; i++) expect(within(item).queryByText(`Пояснение ${i}`)).toBeNull()
      const more = within(item).getByRole('button', { name: /^ещё 5 пояснений/ })
      expect(more.textContent).toBe('ещё 5 пояснений ▸')
      expect(more.getAttribute('aria-expanded')).toBe('false')

      await user.click(more)

      expect(more.getAttribute('aria-expanded')).toBe('true')
      expect([1, 2, 3, 4, 5, 6].map((i) => within(item).queryByText(`Пояснение ${i}`) !== null)).toEqual([true, true, true, true, true, true])

      await user.click(more)

      expect(more.getAttribute('aria-expanded')).toBe('false')
      expect(within(item).queryByText('Пояснение 2')).toBeNull()
      expect(within(item).getByText('Пояснение 1')).toBeTruthy()
      cleanup()

      await openFile(withCheck(texts(2)))
      expect(within(group('Строка 2 · Пол')).getByRole('button', { name: /^ещё/ }).textContent).toBe('ещё 1 пояснение ▸')
      cleanup()

      await openFile(withCheck(texts(3)))
      expect(within(group('Строка 2 · Пол')).getByRole('button', { name: /^ещё/ }).textContent).toBe('ещё 2 пояснения ▸')
    })

    it('одна строка и несколько строк — одна и та же кнопка «Принять»', async () => {
      await openFile(withCheck([{ rows: [3], field: 'gender', text: 'Пол не указан', suggestion: 'Женский' }]))

      expect(within(group('Строка 2 · Пол')).getByRole('button', { name: 'Принять' })).toBeTruthy()
      cleanup()

      await openFile(withCheck(grouped))
      expect(within(group('Строки 2, 3 · Пол · по фото')).getByRole('button', { name: 'Принять' })).toBeTruthy()
    })

    it('«Другое ▾» — окошко группы без области ответа; выбор применяется ко всем строкам группы, группа уходит', async () => {
      const { user } = await openFile(withCheck(grouped))

      const other = within(group('Строки 2, 3 · Пол · по фото')).getByRole('button', { name: 'Другое ▾' })
      await user.click(other)

      expect(other.getAttribute('aria-expanded')).toBe('true')
      const popup = dialog('Пол')
      expect(within(popup).queryByRole('radiogroup', { name: 'Куда' })).toBeNull()
      expect(within(popup).getByText('Строки 2, 3')).toBeTruthy()
      await user.click(within(popup).getByRole('option', { name: 'Мужской' }))

      noDialog()
      expect(genders()).toEqual(['Мужской', 'Мужской', 'Мужской', 'Женский'])
      expect(captions(remarksRegion())).toEqual(['Строка 4 · Материал верха'])
      expect(saveDecision).not.toHaveBeenCalled()
    })

    it('«Изменить ▾» (без подсказки) — окошко группы; выбор меняет строку группы', async () => {
      const { user } = await openFile(withCheck(grouped))

      await user.click(within(group('Строка 4 · Материал верха')).getByRole('button', { name: 'Изменить ▾' }))
      const popup = dialog('Материал верха')
      expect(within(popup).queryByRole('radiogroup', { name: 'Куда' })).toBeNull()
      await user.click(within(popup).getByRole('option', { name: 'Шёлк' }))

      expect(tableCell(5, 'Материал верха')).toBe('Шёлк')
      expect(captions(remarksRegion())).toEqual(['Строки 2, 3 · Пол · по фото'])
    })

    it('«Принять» на группе из 2 строк меняет все строки группы и убирает её; сохраняется новый список; одна отмена возвращает и значения, и группу', async () => {
      const { user } = await openFile(withCheck(grouped))

      await user.click(within(group('Строки 2, 3 · Пол · по фото')).getByRole('button', { name: 'Принять' }))

      expect(genders()).toEqual(['Мужской', 'Женский', 'Женский', 'Женский'])
      expect(captions(remarksRegion())).toEqual(['Строка 4 · Материал верха'])
      await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1), { timeout: 2000 })
      const [, , rows, sent] = saveFile.mock.calls[0]
      expect(rows.map((row) => row.cells.gender.value)).toEqual(['Мужской', 'Женский', 'Женский', 'Женский'])
      expect(rows[1].cells.gender).toMatchObject({ status: 'fixed', by: 'человек' })
      expect(sent).toEqual([grouped[3]])
      // Правка по замечанию не запоминается.
      expect(saveDecision).not.toHaveBeenCalled()

      await user.click(undoButton())

      expect(genders()).toEqual(['Мужской', '—', '—', 'Женский'])
      expect(captions(remarksRegion())).toEqual(['Строки 2, 3 · Пол · по фото', 'Строка 4 · Материал верха'])
      expect(undoButton().disabled).toBe(true)
      await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(2), { timeout: 2000 })
      expect(lastSentRemarks()).toEqual(grouped)
    })

    it('«Оставить» скрывает группу, таблицу не меняет; отмена возвращает группу', async () => {
      const { user } = await openFile(withCheck(grouped))
      expect(tabs()).toBe('Все 4 · С вопросами 0 · Правки человека 0 · ИИ 1 · ИИ заменил 0 · С замечаниями 3')

      await user.click(within(group('Строка 4 · Материал верха')).getByRole('button', { name: 'Оставить' }))

      expect(captions(remarksRegion())).toEqual(['Строки 2, 3 · Пол · по фото'])
      expect(tableCell(5, 'Материал верха')).toBe('иск. кожа')
      expect(tableTd(5, 'Материал верха').className).toBe('')
      // Таблица та же: правок человека нет; строка 5 ушла из «С замечаниями».
      expect(tabs()).toBe('Все 4 · С вопросами 0 · Правки человека 0 · ИИ 1 · ИИ заменил 0 · С замечаниями 2')
      expect(undoButton().disabled).toBe(false)
      await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1), { timeout: 2000 })
      expect(lastSentRemarks()).toEqual(grouped.slice(0, 3))

      await user.click(undoButton())

      expect(captions(remarksRegion())).toEqual(['Строки 2, 3 · Пол · по фото', 'Строка 4 · Материал верха'])
      expect(tableCell(5, 'Материал верха')).toBe('иск. кожа')
      expect(tabCount('С замечаниями')).toBe(3)
    })

    it('выбор значения в окошке группы (без области ответа) — во все строки группы, группа уходит, не запоминается', async () => {
      const { user } = await openFile(withCheck(grouped))

      await user.click(otherButton(group('Строки 2, 3 · Пол · по фото')))
      const popup = dialog('Пол')
      expect(within(popup).queryByRole('radiogroup', { name: 'Куда' })).toBeNull()
      expect(within(popup).queryByRole('radio')).toBeNull()
      expect(within(popup).getByText('Строки 2, 3')).toBeTruthy()
      // Подсказка — первым пунктом.
      expect(optionNames(popup)).toEqual(['Женский', 'Мужской'])
      await user.click(within(popup).getByRole('option', { name: 'Мужской' }))

      noDialog()
      expect(genders()).toEqual(['Мужской', 'Мужской', 'Мужской', 'Женский'])
      expect(captions(remarksRegion())).toEqual(['Строка 4 · Материал верха'])
      expect(saveDecision).not.toHaveBeenCalled()
    })

    it('«Принять все подсказки (N)» — все группы с подсказкой одним шагом отмены; группа без подсказки остаётся', async () => {
      const remarks = [...grouped, { rows: [2], field: 'sizes', text: 'Размер с двумя дефисами', suggestion: '36-41' }]
      const { user } = await openFile(withCheck(remarks))

      await user.click(within(remarksRegion()).getByRole('button', { name: 'Принять все подсказки (2)' }))

      expect(genders()).toEqual(['Мужской', 'Женский', 'Женский', 'Женский'])
      expect(tableCell(2, 'Размеры')).toBe('36-41')
      expect(captions(remarksRegion())).toEqual(['Строка 4 · Материал верха'])
      expect(within(remarksRegion()).queryByRole('button', { name: /^Принять все подсказки/ })).toBeNull()

      await user.click(undoButton())

      expect(genders()).toEqual(['Мужской', '—', '—', 'Женский'])
      expect(tableCell(2, 'Размеры')).toBe('36-40')
      expect(captions(remarksRegion())).toEqual(['Строки 2, 3 · Пол · по фото', 'Строка 4 · Материал верха', 'Строка 1 · Размеры'])
      expect(undoButton().disabled).toBe(true)
    })

    it('«Показать строку N» — ячейка поля в этой строке подсвечена (mk-flash) 2 с, окошко не открывается', async () => {
      await openFile(withCheck(grouped))
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

      fireEvent.click(within(remarksRegion()).getByRole('button', { name: 'Показать строку 3' }))

      expect(tableTd(4, 'Пол').classList.contains('mk-flash')).toBe(true)
      expect(document.querySelectorAll('.mk-flash')).toHaveLength(1)
      noDialog()
      await act(async () => { await vi.advanceTimersByTimeAsync(1999) })
      expect(tableTd(4, 'Пол').classList.contains('mk-flash')).toBe(true)
      await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      expect(document.querySelector('.mk-flash')).toBeNull()
    })

    it('строка скрыта фильтром — «Показать строку» переключает фильтр на «Все» и подсвечивает ячейку', async () => {
      const { user } = await openFile(withCheck(grouped))
      const filter = screen.getByRole('radiogroup', { name: 'Строки' })
      await user.click(within(filter).getByRole('radio', { name: /^ИИ\s*\d/ }))
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле'])

      await user.click(within(remarksRegion()).getByRole('button', { name: 'Показать строку 4' }))

      expect(within(filter).getByRole('radio', { name: /^Все/ }).getAttribute('aria-checked')).toBe('true')
      expect(tableTd(5, 'Материал верха').classList.contains('mk-flash')).toBe(true)
    })

    it('у строки нет ячейки поля — «Показать строку» подсвечивает номер строки', async () => {
      const data = withCheck([{ rows: [3], field: 'sizes', text: 'Размеры не указаны' }])
      delete data.rows[1].cells.sizes
      await openFile(data)

      fireEvent.click(within(remarksRegion()).getByRole('button', { name: 'Показать строку 2' }))

      expect(tableRow(3).cells[0].classList.contains('mk-flash')).toBe(true)
      expect(document.querySelectorAll('.mk-flash')).toHaveLength(1)
    })

    it('подсказка совпадает с текущим значением — ни «текущее → подсказка», ни «Принять» («Изменить ▾» и «Оставить»), в «Принять все» не входит', async () => {
      await openFile(withCheck([{ rows: [2], field: 'gender', text: 'Пол по фото не виден', suggestion: 'Мужской' }]))

      const item = group('Строка 1 · Пол')
      expect(within(item).queryByText(/→/)).toBeNull()
      expect(within(item).queryByRole('button', { name: /^Принять/ })).toBeNull()
      expect(actionNames(item)).toEqual(['Изменить ▾', 'Оставить'])
      expect(within(remarksRegion()).queryByRole('button', { name: /^Принять все подсказки/ })).toBeNull()
    })

    it('выбор в окошке группы того же значения — как «Оставить»: таблица та же, группа уходит', async () => {
      const { user } = await openFile(withCheck([{ rows: [2], field: 'gender', text: 'Пол по фото не виден' }]))

      await pickRemark(user, 'Строка 1 · Пол', 'Пол', 'Мужской')

      expect(tableTd(2, 'Пол').className).toBe('mk-ai')
      expectCheckOk()
    })

    it('«Принять все»: две подсказки в одну ячейку — принимается первая, вторая группа остаётся', async () => {
      const { user } = await openFile(withCheck([
        { rows: [3], field: 'gender', text: 'Размеры женские', suggestion: 'Женский' },
        { rows: [3], field: 'gender', text: 'Фото мужской модели', suggestion: 'Мужской' },
      ]))
      expect(captions(remarksRegion())).toEqual(['Строка 2 · Пол', 'Строка 2 · Пол'])

      await user.click(within(remarksRegion()).getByRole('button', { name: 'Принять все подсказки (1)' }))

      expect(tableCell(3, 'Пол')).toBe('Женский')
      expect(within(remarksRegion()).getAllByRole('listitem')).toHaveLength(1)
      expect(within(remarksRegion()).getByText('Фото мужской модели')).toBeTruthy()
    })

    it('фильтр «С замечаниями» — только строки из замечаний, с исходными номерами', async () => {
      const { user } = await openFile(withCheck([grouped[0], grouped[3]]))

      await user.click(within(screen.getByRole('radiogroup', { name: 'Строки' })).getByRole('radio', { name: /^С замечаниями/ }))

      expect(visibleRows()).toEqual([['Строка 3 в файле', '2'], ['Строка 5 в файле', '4']])
    })

    it('фильтр «С замечаниями» без проверки — пустая таблица', async () => {
      const { user } = await openFile(answered())

      await user.click(within(screen.getByRole('radiogroup', { name: 'Строки' })).getByRole('radio', { name: /^С замечаниями/ }))

      expect(visibleRows()).toEqual([])
    })

    it('значок «Замечание проверки» — только в ячейках замечаний, не внутри кнопки ячейки; щелчок — окошко с текстами', async () => {
      const { user } = await openFile(withCheck(grouped))

      expect(screen.getAllByRole('button', { name: /^Замечание проверки/ })).toHaveLength(3)
      const td = tableTd(3, 'Пол')
      expect(td.classList.contains('mk-has-remark')).toBe(true)
      expect(tableTd(2, 'Пол').classList.contains('mk-has-remark')).toBe(false)
      expect(tableTd(3, 'Размеры').classList.contains('mk-has-remark')).toBe(false)
      // Подпись значка — с полем и номером строки таблицы.
      const badge = within(td).getByRole('button', { name: 'Замечание проверки: Пол, строка 2' })
      expect(cellButton('Пол', 3).contains(badge)).toBe(false)
      expect(within(tableTd(5, 'Материал верха')).getByRole('button', { name: 'Замечание проверки: Материал верха, строка 4' })).toBeTruthy()

      await user.click(badge)

      const pop = screen.getByRole('dialog', { name: 'Замечание проверки' })
      expect(within(pop).getAllByRole('paragraph').map((p) => p.textContent)).toEqual(['Пол не указан', 'Размеры детские'])
      expect(badge.getAttribute('aria-expanded')).toBe('true')
      // Окошко ячейки не открылось.
      expect(screen.queryByRole('dialog', { name: 'Пол' })).toBeNull()
      expect(cellButton('Пол', 3).getAttribute('aria-expanded')).toBe('false')
    })

    it('окошко значка замечания закрывается при прокрутке таблицы', async () => {
      const { user } = await openFile(withCheck(grouped))
      const badge = within(tableTd(3, 'Пол')).getByRole('button', { name: 'Замечание проверки: Пол, строка 2' })
      await user.click(badge)
      expect(screen.getByRole('dialog', { name: 'Замечание проверки' })).toBeTruthy()

      fireEvent.scroll(document.querySelector('.mk-table-wrap') as HTMLElement)

      expect(screen.queryByRole('dialog', { name: 'Замечание проверки' })).toBeNull()
      expect(badge.getAttribute('aria-expanded')).toBe('false')
    })

    describe('фокус после разбора группы', () => {
      // Три группы по порядку: пол (подсказка), размеры (подсказка), материал (без подсказки).
      const three: MarkingRemark[] = [
        { rows: [3], field: 'gender', text: 'Пол не указан', suggestion: 'Женский' },
        { rows: [2], field: 'sizes', text: 'Размер с двумя дефисами', suggestion: '36-41' },
        { rows: [5], field: 'upper', text: 'Не из списка' },
      ]
      const firstAction = (caption: string) => group(caption).querySelector('.mk-check-actions button')
      const toggle = () => remarksRegion().querySelector('.mk-check-toggle')

      it('«Принять» на первой группе — фокус на первой кнопке группы, вставшей на её место', async () => {
        const { user } = await openFile(withCheck(three))

        await user.click(within(group('Строка 2 · Пол')).getByRole('button', { name: 'Принять' }))

        expect(captions(remarksRegion())).toEqual(['Строка 1 · Размеры', 'Строка 4 · Материал верха'])
        expect(document.activeElement).toBe(firstAction('Строка 1 · Размеры'))
        expect(document.activeElement?.textContent).toBe('Принять')
      })

      it('«Оставить» на средней группе — фокус на следующей («Изменить ▾» группы без подсказки)', async () => {
        const { user } = await openFile(withCheck(three))

        await user.click(within(group('Строка 1 · Размеры')).getByRole('button', { name: 'Оставить' }))

        expect(document.activeElement).toBe(firstAction('Строка 4 · Материал верха'))
        expect(document.activeElement?.textContent).toBe('Изменить ▾')
      })

      it('разобрана последняя группа — фокус на предыдущей', async () => {
        const { user } = await openFile(withCheck(three))

        await user.click(within(group('Строка 4 · Материал верха')).getByRole('button', { name: 'Оставить' }))

        expect(document.activeElement).toBe(firstAction('Строка 1 · Размеры'))
      })

      it('групп не осталось — строка «✓ Замечаний нет», фокус на «Проверить заново» в ней', async () => {
        const { user } = await openFile(withCheck([three[2]]))

        await user.click(within(group('Строка 4 · Материал верха')).getByRole('button', { name: 'Оставить' }))

        expectCheckOk()
        expect(document.activeElement).toBe(recheckInRow())
      })

      it('«Принять» последней группы — тоже фокус на «Проверить заново» в строке', async () => {
        const { user } = await openFile(withCheck([three[0]]))

        await user.click(within(group('Строка 2 · Пол')).getByRole('button', { name: 'Принять' }))

        expectCheckOk()
        expect(document.activeElement).toBe(recheckInRow())
      })

      it('«Принять все подсказки» разобрали всё — фокус на «Проверить заново» в строке', async () => {
        const { user } = await openFile(withCheck([three[0], three[1]]))

        await user.click(within(remarksRegion()).getByRole('button', { name: 'Принять все подсказки (2)' }))

        expectCheckOk()
        expect(document.activeElement).toBe(recheckInRow())
      })

      it('«Принять все подсказки» — фокус на заголовке карточки, хотя группа без подсказки осталась', async () => {
        const { user } = await openFile(withCheck(three))

        await user.click(within(remarksRegion()).getByRole('button', { name: 'Принять все подсказки (2)' }))

        expect(captions(remarksRegion())).toEqual(['Строка 4 · Материал верха'])
        expect(document.activeElement).toBe(toggle())
        expect(document.activeElement?.getAttribute('aria-expanded')).toBe('true')
      })
    })

    it('заголовок карточки — «Замечания · G групп… · R строк…»: G — группы, R — строки таблицы с замечаниями (= «С замечаниями»)', async () => {
      await openFile(withCheck(grouped))
      expect(remarksTitle()).toBe(GROUPED_TITLE)
      expect(within(remarksRegion()).getByRole('button', { name: GROUPED_TITLE }).getAttribute('aria-expanded')).toBe('true')
      expect(tabCount('С замечаниями')).toBe(3)
      cleanup()

      await openFile(withCheck([{ rows: [3], field: 'gender', text: 'Пол не указан', suggestion: 'Женский' }]))
      expect(remarksTitle()).toBe('Замечания · 1 группа · 1 строка')
      expect(tabCount('С замечаниями')).toBe(1)
      cleanup()

      // Пятая строка файла (6) и пять разных значений размеров — пять групп в пяти строках.
      const five = withCheck([2, 3, 4, 5, 6].map((row) => ({ rows: [row], field: 'sizes', text: `Размеры строки ${row}` })))
      five.rows.push({ sourceRow: 6, cells: { ...five.rows[3].cells, sizes: cell('42', '42', 'ok') } })
      await openFile(five)
      expect(captions(remarksRegion())).toHaveLength(5)
      expect(remarksTitle()).toBe('Замечания · 5 групп · 5 строк')
      expect(tabCount('С замечаниями')).toBe(5)
      cleanup()

      // Строка не из таблицы: замечание о строке 99 — группа есть, строки таблицы нет.
      await openFile(withCheck([grouped[0], { rows: [99], field: 'upper', text: 'Нет такой строки' }]))
      expect(captions(remarksRegion())).toHaveLength(2)
      expect(remarksTitle()).toBe('Замечания · 2 группы · 1 строка')
      expect(tabCount('С замечаниями')).toBe(1)
    })

    it('заголовок карточки уменьшается после «Принять» и «Оставить»; отмена возвращает', async () => {
      const { user } = await openFile(withCheck(grouped))

      await user.click(within(group('Строки 2, 3 · Пол · по фото')).getByRole('button', { name: 'Принять' }))

      expect(remarksTitle()).toBe('Замечания · 1 группа · 1 строка')
      expect(tabCount('С замечаниями')).toBe(1)

      await user.click(undoButton())

      expect(remarksTitle()).toBe(GROUPED_TITLE)
      expect(tabCount('С замечаниями')).toBe(3)

      await user.click(within(group('Строка 4 · Материал верха')).getByRole('button', { name: 'Оставить' }))

      expect(remarksTitle()).toBe('Замечания · 1 группа · 2 строки')
      expect(tabCount('С замечаниями')).toBe(2)
    })

    it('«Принять все подсказки (N)» — главная кнопка (primary); в шапке страницы главной нет; после нажатия заголовок — оставшиеся группы', async () => {
      const remarks = [...grouped, { rows: [2], field: 'sizes', text: 'Размер с двумя дефисами', suggestion: '36-41' }]
      const { user } = await openFile(withCheck(remarks))
      expect(remarksTitle()).toBe('Замечания · 3 группы · 4 строки')

      const acceptAll = within(remarksRegion()).getByRole('button', { name: 'Принять все подсказки (2)' })
      expect(isPrimary(acceptAll)).toBe(true)
      // Шапка страницы: «Проверить», «Скопировать для сайта», «Скопировать для робота», «Оценить по фото», «Скачать Excel» — все вторичные.
      const head = document.querySelector('.dir-head') as HTMLElement
      const headButtons = within(head).getAllByRole('button')
      expect(headButtons).toHaveLength(5)
      expect(within(head).getByRole('button', { name: 'Проверить' })).toBeTruthy()
      expect(headButtons.filter(isPrimary)).toEqual([])

      await user.click(acceptAll)

      expect(remarksTitle()).toBe('Замечания · 1 группа · 1 строка')
      expect(tabCount('С замечаниями')).toBe(1)
    })

    it('заголовок — кнопка «Замечания · …»: сворачивает список, «Принять все» прячется; состояние — в localStorage', async () => {
      const { user } = await openFile(withCheck(grouped))
      const toggle = within(remarksRegion()).getByRole('button', { name: GROUPED_TITLE })
      expect(toggle.getAttribute('aria-expanded')).toBe('true')

      await user.click(toggle)

      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      expect(within(remarksRegion()).queryAllByRole('listitem')).toHaveLength(0)
      expect(within(remarksRegion()).queryByRole('button', { name: /^Принять все подсказки/ })).toBeNull()
      expect(localStorage.getItem('marking.remarksCollapsed')).toBe('1')

      await user.click(toggle)

      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      expect(within(remarksRegion()).getAllByRole('listitem')).toHaveLength(2)
      expect(localStorage.getItem('marking.remarksCollapsed')).toBe('0')
    })

    it('свёрнутость читается из localStorage при открытии', async () => {
      localStorage.setItem('marking.remarksCollapsed', '1')
      await openFile(withCheck(grouped))

      expect(within(remarksRegion()).getByRole('button', { name: GROUPED_TITLE }).getAttribute('aria-expanded')).toBe('false')
      expect(within(remarksRegion()).queryAllByRole('listitem')).toHaveLength(0)
    })

    it('localStorage недоступен — карточка развёрнута, сворачивается без ошибок', async () => {
      const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('доступ запрещён') })
      const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('доступ запрещён') })
      try {
        const { user } = await openFile(withCheck(grouped))
        const toggle = within(remarksRegion()).getByRole('button', { name: GROUPED_TITLE })
        expect(toggle.getAttribute('aria-expanded')).toBe('true')

        await user.click(toggle)

        expect(toggle.getAttribute('aria-expanded')).toBe('false')
        expect(setItem).toHaveBeenCalled()
        expect(getItem).toHaveBeenCalled()
        expect(screen.getByRole('table')).toBeTruthy()
      } finally {
        getItem.mockRestore()
        setItem.mockRestore()
      }
    })
  })

  describe('цвет ячеек и область ответа по умолчанию', () => {
    it('fixed без автора (словарь) — без mk-fixed, с пояснением в title; человек и расчёт — mk-fixed', async () => {
      const data = sample()
      data.rows[0].cells.sizes = cell('36-40', '36-41', 'fixed', { by: 'человек' })
      data.rows[1].cells.brand = cell('nike', 'Nike', 'fixed', { note: 'исправлено словарём' })
      data.rows[2].cells.sizes = cell('', '40', 'fixed', { by: 'расчёт' })
      data.rows[3].cells.sizes = cell('38', '38', 'fixed', { by: 'DeepSeek' })
      await openFile(data)

      // Строка 4: «иск. кожа» исправил словарь, пояснения нет — общее.
      expect(tableTd(4, 'Материал верха').className).toBe('')
      expect(tableTd(4, 'Материал верха').title).toBe('Исправлено автоматически')
      expect(tableTd(3, 'Торговая марка').className).toBe('')
      expect(tableTd(3, 'Торговая марка').title).toBe('исправлено словарём')
      expect(tableTd(5, 'Размеры').className).toBe('')
      expect(tableTd(5, 'Размеры').title).toBe('Исправлено автоматически')
      expect(tableTd(2, 'Размеры').className).toBe('mk-fixed')
      expect(tableTd(2, 'Размеры').title).toBe('')
      expect(tableTd(4, 'Размеры').className).toBe('mk-fixed')
      // Прочие статусы — как раньше, без title.
      expect(tableTd(2, 'Материал верха').className).toBe('mk-ask')
      expect(tableTd(2, 'Пол').className).toBe('mk-ai')
      expect(tableTd(2, 'Пол').title).toBe('')
      expect(tableTd(5, 'Торговая марка').className).toBe('')
      expect(tableTd(5, 'Торговая марка').title).toBe('')
    })

    it('ответ из прошлых файлов (by «решение») — без mk-fixed, title из note или «Исправлено автоматически»', async () => {
      const data = sample()
      data.rows[0].cells.brand = cell('Nike', 'Adidas', 'fixed', { by: 'решение', note: 'по прошлому решению' })
      data.rows[3].cells.sizes = cell('38', '39', 'fixed', { by: 'решение' })
      await openFile(data)

      expect(tableTd(2, 'Торговая марка').className).toBe('')
      expect(tableTd(2, 'Торговая марка').title).toBe('по прошлому решению')
      expect(tableTd(5, 'Размеры').className).toBe('')
      expect(tableTd(5, 'Размеры').title).toBe('Исправлено автоматически')
    })

    it('ответ человека в ячейке — зелёная (mk-fixed), без title', async () => {
      const { user } = await openFile()

      await choose(user, 'Материал верха', 4, 'Текстиль')

      expect(tableTd(4, 'Материал верха').className).toBe('mk-fixed')
      expect(tableTd(4, 'Материал верха').title).toBe('')
    })

    it('по умолчанию: не вопрос (ok, ИИ, исправлено) и текстовое поле — «Ячейка»; вопрос со списком — прежняя логика', async () => {
      const { user } = await openFile()

      for (const [title, row] of [['Торговая марка', 5], ['Пол', 2], ['Материал верха', 4], ['Материал верха', 5], ['Размеры', 3], ['Размеры', 2]] as [string, number][]) {
        const popup = await openCell(user, title, row)
        expect(checkedScope(popup), `${title}, строка файла ${row}`).toBe('Ячейка')
        await user.keyboard('{Escape}')
        noDialog()
      }

      // Вопрос: такая же ошибка ещё есть — «Такой же текст»; в файле пусто — «Пустые».
      expect(checkedScope(await openCell(user, 'Материал верха', 2))).toBe('Такой же текст 2')
      await user.keyboard('{Escape}')
      expect(checkedScope(await openCell(user, 'Пол', 3))).toBe('Пустые 2')
    })

    it('вопрос с единственным таким текстом и без запоминания — «Такой же текст» скрыт, по умолчанию «Ячейка»', async () => {
      const data = sample()
      // Строка 3: «Иск. Кожа» — тот же нормализованный текст, что у строки 2; оставляем вопрос только в строке 3.
      data.rows[0].cells.upper = cell('кожзам', 'Текстиль', 'ok')
      const { user } = await openFile(data)

      const popup = await openCell(user, 'Материал верха', 3)

      // Пустые — только сама строка 3: «Пустые» тоже скрыт.
      expect(scopeNames(popup)).toEqual(['Ячейка', 'Весь столбец 4'])
      expect(checkedScope(popup)).toBe('Ячейка')
    })
  })

  describe('главная кнопка по этапу', () => {
    // Кнопки шапки страницы (какие показаны) и главные среди них (primary: без класса secondary).
    const MAIN = ['Проверить', 'Проверить заново', 'Скопировать для сайта', 'Скачать Excel']
    const shown = () => MAIN.filter((name) => within(headActions()).queryByRole('button', { name }))
    const primary = () => MAIN.filter((name) => { const button = within(headActions()).queryByRole('button', { name }); return button !== null && !button.classList.contains('secondary') })
    const check = (remarks: MarkingRemark[], checked = 3) => ({ remarks, checked, ai: { used: [], error: '' } })

    it('есть вопросы — главной нет', async () => {
      await openFile()
      expect(shown()).toEqual(['Проверить', 'Скопировать для сайта', 'Скачать Excel'])
      expect(primary()).toEqual([])
    })

    it('вопросы есть и замечания есть — главной нет', async () => {
      await openFile(sample({ check: check([{ rows: [5], field: 'upper', text: 'Не из списка' }]) }))
      expect(primary()).toEqual([])
    })

    it('вопросов нет, проверки не было (или ничего не проверено) — «Проверить»', async () => {
      await openFile(answered())
      expect(shown()).toEqual(['Проверить', 'Скопировать для сайта', 'Скачать Excel'])
      expect(primary()).toEqual(['Проверить'])
      cleanup()

      await openFile(answered({ check: check([], 0) }))
      expect(shown()).toEqual(['Проверить', 'Скопировать для сайта', 'Скачать Excel'])
      expect(primary()).toEqual(['Проверить'])
    })

    it('после проверки остались неразобранные замечания — главной нет, «Проверить» вторичная', async () => {
      await openFile(answered({ check: check([{ rows: [3], field: 'gender', text: 'Пол не указан' }]) }))
      expect(shown()).toEqual(['Проверить', 'Скопировать для сайта', 'Скачать Excel'])
      expect(primary()).toEqual([])
    })

    it('после проверки замечаний нет — в шапке «Скопировать для сайта» (главная) и «Скачать Excel», «Проверить заново» — в строке', async () => {
      await openFile(answered({ check: check([]) }))
      expect(shown()).toEqual(['Скопировать для сайта', 'Скачать Excel'])
      expect(primary()).toEqual(['Скопировать для сайта'])
      expectCheckOk()
    })

    it('после «Принять все подсказки» замечаний не осталось — строка «Замечаний нет», в шапке «Скопировать для сайта» главная', async () => {
      const { user } = await openFile(answered({ check: check([{ rows: [3], field: 'gender', text: 'Пол не указан', suggestion: 'Женский' }]) }))
      expect(primary()).toEqual([])

      await user.click(screen.getByRole('button', { name: 'Принять все подсказки (1)' }))

      expectCheckOk()
      expect(shown()).toEqual(['Скопировать для сайта', 'Скачать Excel'])
      expect(primary()).toEqual(['Скопировать для сайта'])
    })

    it('«Оставить» последнего замечания — строка «Замечаний нет»; отмена возвращает карточку и «Проверить» в шапке', async () => {
      const { user } = await openFile(answered({ check: check([{ rows: [5], field: 'upper', text: 'Не из списка' }]) }))

      await user.click(within(remarksRegion()).getByRole('button', { name: 'Оставить' }))

      expectCheckOk()
      expect(shown()).toEqual(['Скопировать для сайта', 'Скачать Excel'])
      expect(primary()).toEqual(['Скопировать для сайта'])

      await user.click(screen.getByRole('button', { name: 'Отменить правку' }))

      expect(checkOk()).toBeUndefined()
      expect(captions(remarksRegion())).toEqual(['Строка 4 · Материал верха'])
      expect(screen.queryByRole('button', { name: 'Проверить заново' })).toBeNull()
      expect(shown()).toEqual(['Проверить', 'Скопировать для сайта', 'Скачать Excel'])
      expect(primary()).toEqual([])
    })

    it('проверка из кнопки без замечаний — строка «Замечаний нет»; «Проверить заново» из строки проверяет снова, новые замечания возвращают карточку и «Проверить»', async () => {
      checkFile.mockResolvedValue(check([]))
      const { user } = await openFile(answered())

      await user.click(screen.getByRole('button', { name: 'Проверить' }))

      await waitFor(() => expect(checkOk()).toBeTruthy())
      expectCheckOk()
      expect(shown()).toEqual(['Скопировать для сайта', 'Скачать Excel'])
      expect(primary()).toEqual(['Скопировать для сайта'])

      checkFile.mockResolvedValue(check([{ rows: [5], field: 'upper', text: 'Не из списка' }]))
      await user.click(recheckInRow())

      await screen.findByText('Не из списка')
      expect(checkFile).toHaveBeenCalledTimes(2)
      expect(checkFile).toHaveBeenLastCalledWith(12)
      expect(captions(remarksRegion())).toEqual(['Строка 4 · Материал верха'])
      expect(checkOk()).toBeUndefined()
      expect(screen.queryByRole('button', { name: 'Проверить заново' })).toBeNull()
      expect(shown()).toEqual(['Проверить', 'Скопировать для сайта', 'Скачать Excel'])
      expect(primary()).toEqual([])
    })

    it('«Проверить заново» из строки без новых замечаний — снова строка «Замечаний нет»', async () => {
      checkFile.mockResolvedValue(check([]))
      const { user } = await openFile(answered({ check: check([]) }))

      await user.click(recheckInRow())

      await waitFor(() => expect(checkFile).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(checkOk()).toBeTruthy())
      expectCheckOk()
      expect(shown()).toEqual(['Скопировать для сайта', 'Скачать Excel'])
    })

    it('ответ на последний вопрос — «Проверить» становится главной', async () => {
      const data = answered()
      data.rows[1].cells.sizes.status = 'ask'
      const { user } = await openFile(data)
      expect(primary()).toEqual([])

      await user.type(within(await openCell(user, 'Размеры', 3)).getByRole('textbox'), '{Enter}')

      expect(primary()).toEqual(['Проверить'])
    })
  })

  describe('«Скопировать для сайта»', () => {
    function stubClipboard(writeText: (text: string) => Promise<void>) {
      // userEvent.setup ставит свою заглушку буфера — подменяем после него.
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    }

    it('кладёт таблицу в буфер как диапазон Excel и пишет, сколько строк', async () => {
      const { user } = await openFile(answered())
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
      expect(await screen.findByText('Скопировано строк: 4. Как вставить на m-ark.asia:')).toBeTruthy()
      expect(markExported).toHaveBeenCalledWith(12)
    })

    // Блок инструкции (role status) по заголовку «Скопировано строк: …»; нет — null.
    const copyHelp = () => screen.queryByText(/^Скопировано строк/)?.closest<HTMLElement>('[role="status"]') ?? null

    it('инструкция: заголовок, 4 нумерованных шага, приписка о порядке вставки', async () => {
      const { user } = await openFile(answered())
      stubClipboard(vi.fn().mockResolvedValue(undefined))

      await user.click(copyButton())

      await screen.findByText(/^Скопировано строк/)
      const help = copyHelp() as HTMLElement
      expect(help).toBeTruthy()
      expect(within(help).getByText('Скопировано строк: 4. Как вставить на m-ark.asia:')).toBeTruthy()
      const list = within(help).getByRole('list')
      expect(list.tagName).toBe('OL')
      expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
        'Обновите страницу (F5) и не щёлкайте по ячейкам.',
        'Нажмите «Черновик» над таблицей.',
        'Нажмите Tab 6 раз, пока вокруг таблицы не появится голубая рамка.',
        'Нажмите Ctrl+V.',
      ])
      expect(within(help).getByText(/^Вставка идёт сверху вниз:/)).toBeTruthy()
    })

    it('× «Закрыть инструкцию» закрывает её; повторное копирование показывает снова', async () => {
      const { user } = await openFile(answered())
      stubClipboard(vi.fn().mockResolvedValue(undefined))
      await user.click(copyButton())
      await screen.findByText(/^Скопировано строк: 4/)

      await user.click(within(copyHelp() as HTMLElement).getByRole('button', { name: 'Закрыть инструкцию' }))

      expect(copyHelp()).toBeNull()
      expect(screen.queryByRole('button', { name: 'Закрыть инструкцию' })).toBeNull()

      await user.click(copyButton())
      expect(await screen.findByText('Скопировано строк: 4. Как вставить на m-ark.asia:')).toBeTruthy()
      expect(within(copyHelp() as HTMLElement).getAllByRole('listitem')).toHaveLength(4)
    })

    it('буфер недоступен — ошибка', async () => {
      const { user } = await openFile(answered())
      stubClipboard(vi.fn().mockRejectedValue(new Error('нет доступа')))

      await user.click(screen.getByRole('button', { name: 'Скопировать для сайта' }))

      expect((await screen.findByRole('alert')).textContent).toBe('Не удалось скопировать: нет доступа')
      expect(screen.queryByText(/Скопировано строк/)).toBeNull()
      expect(markExported).not.toHaveBeenCalled()
    })

    const copyButton = () => screen.getByRole('button', { name: 'Скопировать для сайта' }) as HTMLButtonElement

    it('с вопросами недоступна (причина — текстом «…ответьте на N вопросов в M строках» через aria-describedby), буфер не трогается; без вопросов — доступна', async () => {
      await openFile()
      const writeText = vi.fn().mockResolvedValue(undefined)
      stubClipboard(writeText)

      expect(copyButton().disabled).toBe(true)
      expect(copyButton().getAttribute('title')).toBeNull()
      expect(document.getElementById(copyButton().getAttribute('aria-describedby') ?? '')?.textContent).toBe('Чтобы проверить и скопировать, ответьте на 5 вопросов в 3 строках')
      fireEvent.click(copyButton())
      await act(async () => undefined)
      expect(writeText).not.toHaveBeenCalled()
      expect(screen.queryByText(/Скопировано строк/)).toBeNull()
      cleanup()

      await openFile(answered())
      expect(copyButton().disabled).toBe(false)
      expect(copyButton().getAttribute('title')).toBeNull()
    })

    it('сообщение «Скопировано…» исчезает после ответа в ячейке', async () => {
      const { user } = await openFile(answered())
      stubClipboard(vi.fn().mockResolvedValue(undefined))
      await user.click(copyButton())
      expect(await screen.findByText(/^Скопировано строк: 4/)).toBeTruthy()

      await choose(user, 'Материал верха', 2, 'Текстиль')

      expect(screen.queryByText(/Скопировано строк/)).toBeNull()
    })

    it('сообщение «Скопировано…» исчезает после правки текстовой ячейки', async () => {
      const { user } = await openFile(answered())
      stubClipboard(vi.fn().mockResolvedValue(undefined))
      await user.click(copyButton())
      expect(await screen.findByText(/^Скопировано строк: 4/)).toBeTruthy()

      const input = within(await openCell(user, 'Размеры', 3)).getByRole('textbox', { name: 'Размеры, строка 2' })
      await user.clear(input)
      await user.type(input, '36-41{Enter}')

      expect(screen.queryByText(/Скопировано строк/)).toBeNull()
    })

    it('сообщение «Скопировано…» исчезает после правки по замечанию', async () => {
      checkFile.mockResolvedValue({ remarks: [{ rows: [3], field: 'gender', text: 'Пол не указан', suggestion: 'Женский' }], checked: 3, ai: { used: ['first'], error: '' } })
      const { user } = await openFile(answered())
      stubClipboard(vi.fn().mockResolvedValue(undefined))
      await user.click(screen.getByRole('button', { name: 'Проверить' }))
      const block = await screen.findByRole('region', { name: 'Замечания проверки' })
      await user.click(copyButton())
      expect(await screen.findByText(/^Скопировано строк: 4/)).toBeTruthy()

      await user.click(within(block).getByRole('button', { name: 'Принять' }))

      expect(tableCell(3, 'Пол')).toBe('Женский')
      expect(screen.queryByText(/Скопировано строк/)).toBeNull()
    })

    const robotButton = () => screen.getByRole('button', { name: 'Скопировать для робота' }) as HTMLButtonElement

    it('«Скопировать для робота» (и при вопросах): сначала досылает правку, потом данные робота — JSON в буфер, инструкция и закладка', async () => {
      const data = { etlMarkRobot: 1, file: 'заказ.xlsx', rows: [{ row: 2 }] }
      robotData.mockResolvedValue(data)
      const { user } = await openFile()
      const writeText = vi.fn().mockResolvedValue(undefined)
      stubClipboard(writeText)
      const popup = await openCell(user, 'Размеры', 2)
      fireEvent.change(within(popup).getByRole('textbox'), { target: { value: '37' } })
      fireEvent.keyDown(within(popup).getByRole('textbox'), { key: 'Enter' })

      expect(robotButton().disabled).toBe(false)
      await user.click(robotButton())

      await screen.findByText('Скопировано для робота. Как заполнить на m-ark.asia:')
      expect(saveFile).toHaveBeenCalledTimes(1)
      expect(saveFile.mock.invocationCallOrder[0]).toBeLessThan(robotData.mock.invocationCallOrder[0])
      expect(robotData).toHaveBeenCalledWith(12)
      expect(writeText).toHaveBeenCalledWith(JSON.stringify(data))
      const link = screen.getByRole('link', { name: 'Робот m-ark' })
      expect(link.getAttribute('href')).toMatch(/^javascript:/)
      expect(link.getAttribute('href')).toContain(`${window.location.origin}/m-ark-robot.js`)
      expect(link.title).toBe('Перетащите на панель закладок')

      await user.click(screen.getByRole('button', { name: 'Закрыть инструкцию для робота' }))
      expect(screen.queryByText(/Скопировано для робота/)).toBeNull()
    })

    it('«Скопировать для робота»: ошибка запроса — сообщение, буфер не трогается, инструкции нет', async () => {
      robotData.mockRejectedValue(new Error('сервер недоступен'))
      const { user } = await openFile()
      const writeText = vi.fn().mockResolvedValue(undefined)
      stubClipboard(writeText)

      await user.click(robotButton())

      expect(await screen.findByText('Не удалось скопировать: сервер недоступен')).toBeTruthy()
      expect(writeText).not.toHaveBeenCalled()
      expect(screen.queryByText(/Скопировано для робота/)).toBeNull()
    })
  })

  describe('сохранение на сервер', () => {
    // Файл открывается на настоящих таймерах (findBy), дальше — фальшивые setTimeout и только синхронные события:
    // userEvent и findBy ждут через setTimeout и с фальшивыми таймерами зависли бы.
    async function openFake(result = sample()) {
      file.mockResolvedValue(result)
      const view = render(<MarkingPage user={admin} fileId={12} onLogout={() => undefined} />)
      await screen.findByRole('table')
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      return view
    }
    afterEach(() => vi.useRealTimers())

    const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    const settle = () => act(async () => undefined)
    // Правка текстовой ячейки «Размеры»: окошко → новое значение → Enter.
    function typeSizes(sourceRow: number, value: string) {
      fireEvent.click(cellButton('Размеры', sourceRow))
      const input = within(dialog('Размеры')).getByRole('textbox')
      fireEvent.change(input, { target: { value } })
      fireEvent.keyDown(input, { key: 'Enter' })
    }
    const sentSizes = (call: number) => saveFile.mock.calls[call][2].map((row) => row.cells.sizes.value)
    const saveMark = () => document.querySelector('.mk-save')?.textContent ?? null
    const remarks: MarkingRemark[] = [
      { rows: [3], field: 'gender', text: 'Размеры детские, а пол не указан', suggestion: 'Женский' },
      { rows: [5], field: 'upper', text: 'В файле «иск. кожа», значение не из списка' },
    ]
    // Поле правила маркировок «ТН ВЭД по размерам» (пустое — ждёт данных); его считает сервер.
    function withRule(): MarkingFile {
      const data = sample()
      data.fields = [...data.fields, { key: 'tnved', title: 'ТН ВЭД по размерам', rule: true }]
      for (const row of data.rows) row.cells.tnved = cell('', '', 'ok')
      return data
    }
    // Ответ сервера на сохранение: ТН ВЭД посчитан во всех строках, кроме правки человека.
    const ruleReply = (rows: MarkingRow[]) => rows.map((row) => row.cells.tnved.by === 'человек' ? row
      : { ...row, cells: { ...row.cells, tnved: cell('', '36–37: 6403911100', 'ok', { by: 'правило' }) } })

    it('ответ сохранения приносит поля правила — они в таблице; это не правка: без записи истории и нового сохранения', async () => {
      await openFake(withRule())
      saveFile.mockImplementation(async (_id, _sheet, rows) => ruleReply(rows))

      typeSizes(2, '37')
      await tick(800)

      expect(tableCell(2, 'ТН ВЭД')).toBe('36–37: 6403911100')
      expect(tableCell(5, 'ТН ВЭД')).toBe('36–37: 6403911100')
      expect(saveMark()).toBe('Сохранено')
      await tick(800)
      expect(saveFile).toHaveBeenCalledTimes(1)
      // Одна отмена возвращает таблицу до правки человека, дальше отменять нечего.
      fireEvent.click(screen.getByRole('button', { name: 'Отменить правку' }))
      expect(tableCell(2, 'Размеры')).toBe('36-40')
      expect((screen.getByRole('button', { name: 'Отменить правку' }) as HTMLButtonElement).disabled).toBe(true)
    })

    it('правка во время запроса — его ответ не вливается (не затирает правку), поля правила приходят со следующим', async () => {
      await openFake(withRule())
      const first = deferred(), second = deferred()
      saveFile.mockImplementation(async (_id, _sheet, rows) => {
        await (saveFile.mock.calls.length === 1 ? first : second).promise
        return ruleReply(rows)
      })

      typeSizes(2, '37')
      await tick(800)
      fireEvent.click(cellButton('ТН ВЭД по размерам', 2))
      const input = within(dialog('ТН ВЭД по размерам')).getByRole('textbox')
      fireEvent.change(input, { target: { value: '6403999999' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await act(async () => first.resolve())

      expect(saveFile).toHaveBeenCalledTimes(2)
      expect(tableCell(2, 'ТН ВЭД')).toBe('6403999999')
      expect(tableCell(4, 'ТН ВЭД')).toBe('—')

      await act(async () => second.resolve())

      expect(tableCell(2, 'ТН ВЭД')).toBe('6403999999')
      expect(tableCell(4, 'ТН ВЭД')).toBe('36–37: 6403911100')
    })

    it('правка ячейки — один запрос с текущими строками через 800 мс, раньше запроса нет; «Сохраняем…» → «Сохранено»', async () => {
      await openFake()
      expect(saveMark()).toBeNull()

      typeSizes(2, '37')
      expect(saveMark()).toBe('Сохраняем…')
      await tick(799)
      expect(saveFile).not.toHaveBeenCalled()
      await tick(1)

      expect(saveFile).toHaveBeenCalledTimes(1)
      const [id, sheet, rows, sentRemarks] = saveFile.mock.calls[0]
      expect(id).toBe(12)
      expect(sheet).toBe('Лист1')
      expect(sentSizes(0)).toEqual(['37', '36--41', '40', '38'])
      expect(rows[0].cells.sizes).toMatchObject({ source: '36-40', value: '37', status: 'fixed', by: 'человек' })
      expect(rows.map((row) => row.sourceRow)).toEqual([2, 3, 4, 5])
      expect(sentRemarks).toBeUndefined()
      expect(saveMark()).toBe('Сохранено')
    })

    it('пересчитанное итого уходит на сервер вместе с правкой: fixed, by «расчёт»', async () => {
      await openFake(counts())

      fireEvent.click(cellButton('Количество пар в одной коробке', 2))
      const input = within(dialog('Количество пар в одной коробке')).getByRole('textbox')
      fireEvent.change(input, { target: { value: '12' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await tick(800)

      expect(saveFile).toHaveBeenCalledTimes(1)
      const [, , rows] = saveFile.mock.calls[0]
      expect(rows[0].cells.pairsPerBox).toMatchObject({ value: '12', status: 'fixed', by: 'человек' })
      expect(rows[0].cells.totalPairs).toEqual({ source: '', value: '120', status: 'fixed', by: 'расчёт', note: 'посчитано: коробок × пар в коробке' })
      expect(rows[1].cells.totalPairs).toEqual({ source: '30', value: '30', status: 'ok' })
    })

    it('несколько правок в пределах задержки — один запрос с последним состоянием', async () => {
      await openFake()

      typeSizes(2, '37')
      await tick(500)
      typeSizes(4, '41')
      await tick(500)
      expect(saveFile).not.toHaveBeenCalled()
      await tick(300)

      expect(saveFile).toHaveBeenCalledTimes(1)
      expect(sentSizes(0)).toEqual(['37', '36--41', '41', '38'])
    })

    it('правка во время идущего запроса — второй запрос после ответа на первый, одновременно не идут', async () => {
      await openFake()
      const first = deferred()
      let inFlight = 0, maxInFlight = 0
      saveFile.mockImplementation(async (): Promise<undefined> => {
        inFlight++; maxInFlight = Math.max(maxInFlight, inFlight)
        try { if (saveFile.mock.calls.length === 1) await first.promise } finally { inFlight-- }
      })

      typeSizes(2, '37')
      await tick(800)
      expect(saveFile).toHaveBeenCalledTimes(1)
      typeSizes(4, '41')
      await tick(800)
      expect(saveFile).toHaveBeenCalledTimes(1)
      expect(saveMark()).toBe('Сохраняем…')

      await act(async () => first.resolve())

      expect(saveFile).toHaveBeenCalledTimes(2)
      expect(sentSizes(1)).toEqual(['37', '36--41', '41', '38'])
      expect(maxInFlight).toBe(1)
      expect(saveMark()).toBe('Сохранено')
    })

    it('ошибка сохранения — «Не сохранено: …» и «Повторить»; повтор отправляет текущие строки', async () => {
      await openFake()
      saveFile.mockRejectedValueOnce(new Error('сеть недоступна'))

      typeSizes(2, '37')
      await tick(800)

      expect(screen.getByText('Не сохранено: сеть недоступна')).toBeTruthy()
      expect(saveMark()).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
      await settle()

      expect(saveFile).toHaveBeenCalledTimes(2)
      expect(sentSizes(1)).toEqual(['37', '36--41', '40', '38'])
      expect(screen.queryByText(/Не сохранено/)).toBeNull()
      expect(saveMark()).toBe('Сохранено')
    })

    it('ошибка, затем новая правка — уходит одним запросом и прежняя, и новая', async () => {
      await openFake()
      saveFile.mockRejectedValueOnce(new Error('сеть недоступна'))
      typeSizes(2, '37')
      await tick(800)

      typeSizes(4, '41')
      await tick(800)

      expect(saveFile).toHaveBeenCalledTimes(2)
      expect(sentSizes(1)).toEqual(['37', '36--41', '41', '38'])
      expect(saveMark()).toBe('Сохранено')
    })

    it('правка по замечанию — в том же запросе список неразобранных замечаний; обычная правка его не шлёт', async () => {
      await openFake(answered({ check: { remarks, checked: 3, ai: { used: [], error: '' } } }))
      pickRemarkSync('Строка 2 · Пол', 'Пол', 'Мужской')
      await tick(800)

      expect(saveFile).toHaveBeenCalledTimes(1)
      const [, , rows, sent] = saveFile.mock.calls[0]
      expect(rows[1].cells.gender.value).toBe('Мужской')
      expect(sent).toEqual([remarks[1]])

      typeSizes(2, '37')
      await tick(800)

      expect(saveFile).toHaveBeenCalledTimes(2)
      expect(saveFile.mock.calls[1][3]).toBeUndefined()
    })

    it('правка по замечанию и обычная правка в пределах задержки — один запрос, замечания не теряются', async () => {
      await openFake(answered({ check: { remarks, checked: 3, ai: { used: [], error: '' } } }))
      pickRemarkSync('Строка 2 · Пол', 'Пол', 'Мужской')
      typeSizes(2, '37')
      await tick(800)

      expect(saveFile).toHaveBeenCalledTimes(1)
      expect(sentSizes(0)).toEqual(['37', '36--41', '40', '38'])
      expect(saveFile.mock.calls[0][3]).toEqual([remarks[1]])
    })

    it('«Проверить» с несохранённой правкой: сначала сохранение, проверка — только после его ответа', async () => {
      await openFake(answered())
      const save = deferred()
      saveFile.mockReturnValueOnce(save.promise.then(() => undefined))
      checkFile.mockResolvedValue({ remarks: [], checked: 3, ai: { used: [], error: '' } })

      typeSizes(2, '37')
      fireEvent.click(screen.getByRole('button', { name: 'Проверить' }))
      await settle()

      expect(saveFile).toHaveBeenCalledTimes(1)
      expect(sentSizes(0)).toEqual(['37', '36--41', '40', '38'])
      expect(checkFile).not.toHaveBeenCalled()

      await act(async () => save.resolve())

      expect(checkFile).toHaveBeenCalledWith(12)
      expectCheckOk()
      // Задержка истекла — повторно то же самое не уходит.
      await tick(800)
      expect(saveFile).toHaveBeenCalledTimes(1)
    })

    it('«Проверить»: сохранение не удалось — проверки нет, «Не сохранено: …»', async () => {
      await openFake(answered())
      saveFile.mockRejectedValueOnce(new Error('сеть недоступна'))

      typeSizes(2, '37')
      fireEvent.click(screen.getByRole('button', { name: 'Проверить' }))
      await settle()

      expect(saveFile).toHaveBeenCalledTimes(1)
      expect(checkFile).not.toHaveBeenCalled()
      expect(screen.getByText('Не сохранено: сеть недоступна')).toBeTruthy()
      expect((screen.getByRole('button', { name: 'Проверить' }) as HTMLButtonElement).disabled).toBe(false)
    })

    it('«Скачать Excel» с несохранённой правкой: сначала сохранение, скачивание — только после его ответа', async () => {
      await openFake()
      const save = deferred()
      saveFile.mockReturnValueOnce(save.promise.then(() => undefined))

      typeSizes(2, '37')
      fireEvent.click(downloadButton())
      await settle()

      expect(saveFile).toHaveBeenCalledTimes(1)
      expect(exportFile).not.toHaveBeenCalled()

      await act(async () => save.resolve())

      expect(exportFile).toHaveBeenCalledWith(12)
    })

    it('«Скачать Excel»: сохранение не удалось — не скачивается, «Не сохранено: …»', async () => {
      await openFake()
      saveFile.mockRejectedValueOnce(new Error('сеть недоступна'))

      typeSizes(2, '37')
      fireEvent.click(downloadButton())
      await settle()

      expect(exportFile).not.toHaveBeenCalled()
      expect(screen.getByText('Не сохранено: сеть недоступна')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Скачать Excel' })).toBeTruthy()
    })

    it('уход со страницы с несохранённой правкой — отправляется сразу, без задержки', async () => {
      const view = await openFake()
      typeSizes(2, '37')

      view.unmount()
      await settle()

      expect(saveFile).toHaveBeenCalledTimes(1)
      expect(sentSizes(0)).toEqual(['37', '36--41', '40', '38'])
      await tick(800)
      expect(saveFile).toHaveBeenCalledTimes(1)
    })

    it('уход со страницы без правок — ничего не отправляется', async () => {
      const view = await openFake()

      view.unmount()
      await settle()

      expect(saveFile).not.toHaveBeenCalled()
    })

    // Текстовое поле: окошко, область ответа, значение, затем «Сохранить» (click) или Enter.
    function saveScoped(title: string, sourceRow: number, scope: string, value: string, how: 'click' | 'enter') {
      fireEvent.click(cellButton(title, sourceRow))
      const popup = dialog(title)
      fireEvent.click(scopeRadio(popup, scope))
      expect(checkedScope(popup)).toBe(scope)
      const input = within(popup).getByRole('textbox')
      fireEvent.change(input, { target: { value } })
      if (how === 'click') fireEvent.click(within(popup).getByRole('button', { name: 'Сохранить' }))
      else fireEvent.keyDown(input, { key: 'Enter' })
    }

    it('«Весь столбец» с пустым значением — ничего не меняется и не сохраняется, окошко закрыто', async () => {
      await openFake()
      const before = tabs()

      saveScoped('Размеры', 2, 'Весь столбец 4', '', 'click')

      noDialog()
      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Размеры'))).toEqual(['36-40', '36--41', '40', '38'])
      expect(tabs()).toBe(before)
      expect(saveMark()).toBeNull()
      await tick(2000)
      expect(saveFile).not.toHaveBeenCalled()
    })

    it('«Пустые» с пробелами и Enter — вопросы столбца остаются вопросами, ничего не сохраняется', async () => {
      // Размеры строк 4 и 5 пусты и ждут ответа.
      const data = sample()
      data.rows[2].cells.sizes = cell('', '', 'ask')
      data.rows[3].cells.sizes = cell('', '', 'ask')
      await openFake(data)
      expect(tabs()).toBe('Все 4 · С вопросами 4 · Правки человека 0 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 7')

      saveScoped('Размеры', 4, 'Пустые 2', '   ', 'enter')

      noDialog()
      expect([4, 5].map((row) => tableCell(row, 'Размеры'))).toEqual(['укажите', 'укажите'])
      expect([4, 5].map((row) => tableTd(row, 'Размеры').className)).toEqual(['mk-ask', 'mk-ask'])
      expect(tabs()).toBe('Все 4 · С вопросами 4 · Правки человека 0 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 7')
      await tick(2000)
      expect(saveFile).not.toHaveBeenCalled()
    })

    it('«Пустые» с пустыми коробками (counts) — итого не пересчитывается, ничего не сохраняется', async () => {
      // Коробки пусты в обеих строках: «Пустые» виден только при второй пустой ячейке кроме открытой.
      const data = counts()
      data.rows[0].cells.boxes = cell('', '', 'ask')
      data.rows[1].cells.boxes = cell('', '', 'ask')
      await openFake(data)
      const before = tabs()

      saveScoped('Количество коробок', 3, 'Пустые 2', '', 'click')

      noDialog()
      expect([2, 3].map((row) => [tableCell(row, 'Коробок'), tableCell(row, 'Итого пар')])).toEqual([['укажите', '—'], ['укажите', '30']])
      expect(tabs()).toBe(before)
      await tick(2000)
      expect(saveFile).not.toHaveBeenCalled()
    })

    const sheets = ['Лист1', 'Лист2']
    const sheetSelect = () => screen.getByRole('combobox', { name: 'Лист' }) as HTMLSelectElement
    const pickSheet = (sheet: string) => fireEvent.change(sheetSelect(), { target: { value: sheet } })

    it('лист в запросе — тот, что был у таблицы в момент правки', async () => {
      await openFake(sample({ sheets, sheet: 'Лист2' }))

      typeSizes(2, '37')
      await tick(800)

      expect(saveFile.mock.calls[0][1]).toBe('Лист2')
    })

    it('смена листа с несохранённой правкой — сначала она уходит с прежним листом, потом разбор; индикатор сброшен', async () => {
      await openFake(sample({ sheets }))
      changeSheet.mockResolvedValue(sample({ sheets, sheet: 'Лист2' }))

      typeSizes(2, '37')
      pickSheet('Лист2')
      await settle()

      expect(saveFile).toHaveBeenCalledTimes(1)
      expect(saveFile.mock.calls[0][1]).toBe('Лист1')
      expect(sentSizes(0)).toEqual(['37', '36--41', '40', '38'])
      expect(changeSheet).toHaveBeenCalledWith(12, 'Лист2')
      expect(saveFile.mock.invocationCallOrder[0]).toBeLessThan(changeSheet.mock.invocationCallOrder[0])
      expect(sheetSelect().value).toBe('Лист2')
      expect(screen.getByRole('table')).toBeTruthy()
      expect(saveMark()).toBeNull()
      await tick(2000)
      expect(saveFile).toHaveBeenCalledTimes(1)
    })

    it('смена листа: правка не сохранилась — лист не меняется, «Не сохранено: …», правка в таблице', async () => {
      await openFake(sample({ sheets }))
      saveFile.mockRejectedValue(new Error('сеть недоступна'))

      typeSizes(2, '37')
      pickSheet('Лист2')
      await settle()

      expect(saveFile).toHaveBeenCalledTimes(1)
      expect(changeSheet).not.toHaveBeenCalled()
      expect(screen.getByText('Не сохранено: сеть недоступна')).toBeTruthy()
      expect(tableCell(2, 'Размеры')).toBe('37')
      expect(sheetSelect().value).toBe('Лист1')
    })

    it('идущее сохранение упало при смене листа — правка досылается до разбора; потом строки прежнего листа не уходят', async () => {
      const view = await openFake(sample({ sheets }))
      const first = deferred()
      saveFile.mockReturnValueOnce(first.promise.then(() => undefined))
      changeSheet.mockResolvedValue(sample({ sheets, sheet: 'Лист2' }))

      typeSizes(2, '37')
      await tick(800)
      pickSheet('Лист2')
      await settle()
      expect(changeSheet).not.toHaveBeenCalled()

      await act(async () => first.reject(new Error('сеть недоступна')))

      // Повтор — ещё с прежним листом и до разбора.
      expect(saveFile).toHaveBeenCalledTimes(2)
      expect(saveFile.mock.calls[1][1]).toBe('Лист1')
      expect(sentSizes(1)).toEqual(['37', '36--41', '40', '38'])
      expect(changeSheet).toHaveBeenCalledWith(12, 'Лист2')
      expect(saveFile.mock.invocationCallOrder[1]).toBeLessThan(changeSheet.mock.invocationCallOrder[0])
      expect(sheetSelect().value).toBe('Лист2')
      expect(screen.getByRole('table')).toBeTruthy()
      expect(screen.queryByText(/Не сохранено/)).toBeNull()

      // Следующая правка — только строки нового листа.
      typeSizes(4, '41')
      await tick(800)
      expect(saveFile).toHaveBeenCalledTimes(3)
      expect(saveFile.mock.calls[2][1]).toBe('Лист2')
      expect(sentSizes(2)).toEqual(['36-40', '36--41', '41', '38'])

      view.unmount()
      await settle()
      expect(saveFile).toHaveBeenCalledTimes(3)
    })

    it('ошибка самой смены листа — таблица прежняя, индикатор не «Сохраняем…»', async () => {
      await openFake(sample({ sheets }))
      changeSheet.mockRejectedValue(new Error('Исходный файл не сохранён: загрузите его заново'))

      typeSizes(2, '37')
      pickSheet('Лист2')
      await settle()

      expect(screen.getByText('Исходный файл не сохранён: загрузите его заново')).toBeTruthy()
      expect(tableCell(2, 'Размеры')).toBe('37')
      expect(sheetSelect().value).toBe('Лист1')
      expect(saveMark()).toBe('Сохранено')
      await tick(2000)
      expect(saveFile).toHaveBeenCalledTimes(1)
    })

    it('«Оценить по фото» с несохранённой правкой — сначала она уходит, потом запрос; не сохранилась — запроса нет', async () => {
      await openFake()
      photoKinds.mockResolvedValue(sample())

      typeSizes(2, '37')
      fireEvent.click(screen.getByRole('button', { name: 'Оценить по фото' }))
      await settle()

      expect(sentSizes(0)).toEqual(['37', '36--41', '40', '38'])
      expect(photoKinds).toHaveBeenCalledWith(12)
      expect(saveFile.mock.invocationCallOrder[0]).toBeLessThan(photoKinds.mock.invocationCallOrder[0])
      expect(tableCell(2, 'Размеры')).toBe('36-40')
      expect(saveMark()).toBeNull()

      photoKinds.mockClear()
      saveFile.mockRejectedValue(new Error('сеть недоступна'))
      typeSizes(2, '37')
      fireEvent.click(screen.getByRole('button', { name: 'Оценить по фото' }))
      await settle()

      expect(photoKinds).not.toHaveBeenCalled()
      expect(screen.getByText('Не сохранено: сеть недоступна')).toBeTruthy()
      expect(tableCell(2, 'Размеры')).toBe('37')
    })

    const undoButton = () => screen.getByRole('button', { name: 'Отменить правку' })
    const redoButton = () => screen.getByRole('button', { name: 'Вернуть правку' })

    it('отмена и повтор сохраняются: через 800 мс уходит таблица после отмены, затем после повтора', async () => {
      await openFake()
      typeSizes(2, '37')
      await tick(800)
      expect(sentSizes(0)).toEqual(['37', '36--41', '40', '38'])

      fireEvent.click(undoButton())
      await tick(799)
      expect(saveFile).toHaveBeenCalledTimes(1)
      await tick(1)
      expect(saveFile).toHaveBeenCalledTimes(2)
      expect(sentSizes(1)).toEqual(['36-40', '36--41', '40', '38'])
      expect(saveFile.mock.calls[1][2][0].cells.sizes).toEqual({ source: '36-40', value: '36-40', status: 'ok' })

      fireEvent.click(redoButton())
      await tick(800)
      expect(saveFile).toHaveBeenCalledTimes(3)
      expect(sentSizes(2)).toEqual(['37', '36--41', '40', '38'])
    })

    it('Ctrl+Z тоже сохраняется автосохранением', async () => {
      await openFake()
      typeSizes(2, '37')
      await tick(800)

      fireEvent.keyDown(document.body, { key: 'я', code: 'KeyZ', ctrlKey: true })
      await tick(800)

      expect(saveFile).toHaveBeenCalledTimes(2)
      expect(sentSizes(1)).toEqual(['36-40', '36--41', '40', '38'])
    })

    it('отмена правки по замечанию — уходит прежняя таблица и прежний список замечаний', async () => {
      await openFake(answered({ check: { remarks, checked: 3, ai: { used: [], error: '' } } }))
      pickRemarkSync('Строка 2 · Пол', 'Пол', 'Мужской')
      await tick(800)
      expect(saveFile.mock.calls[0][3]).toEqual([remarks[1]])

      fireEvent.click(undoButton())
      await tick(800)

      expect(saveFile).toHaveBeenCalledTimes(2)
      const [, , rows, sent] = saveFile.mock.calls[1]
      expect(rows[1].cells.gender.value).toBe('')
      expect(sent).toEqual(remarks)
      expect(within(screen.getByRole('region', { name: 'Замечания проверки' })).getAllByRole('listitem')).toHaveLength(2)
    })

    it('после новой проверки отмена прежней правки по замечанию возвращает только таблицу — замечания остаются от новой проверки', async () => {
      await openFake(answered({ check: { remarks, checked: 3, ai: { used: [], error: '' } } }))
      pickRemarkSync('Строка 2 · Пол', 'Пол', 'Мужской')
      const fresh: MarkingRemark = { rows: [4], field: 'sizes', text: 'Размер 40 без пары' }
      checkFile.mockResolvedValue({ remarks: [fresh], checked: 3, ai: { used: [], error: '' } })

      fireEvent.click(screen.getByRole('button', { name: 'Проверить' }))
      await settle()
      expect(saveFile).toHaveBeenCalledTimes(1)
      expect(saveFile.mock.calls[0][3]).toEqual([remarks[1]])
      expect(checkFile).toHaveBeenCalledTimes(1)
      expect(screen.getByText('Размер 40 без пары')).toBeTruthy()

      fireEvent.click(undoButton())
      await tick(800)

      expect(tableCell(3, 'Пол')).toBe('—')
      const block = screen.getByRole('region', { name: 'Замечания проверки' })
      expect(within(block).getAllByRole('listitem')).toHaveLength(1)
      expect(captions(block)).toEqual(['Строка 3 · Размеры'])
      expect(within(block).queryByText('Размеры детские, а пол не указан')).toBeNull()
      expect(saveFile).toHaveBeenCalledTimes(2)
      const [, , rows, sent] = saveFile.mock.calls[1]
      expect(rows[1].cells.gender.value).toBe('')
      // Фактическое поведение: список замечаний с отменой не шлётся (на сервере остаётся список новой проверки).
      expect(sent).toBeUndefined()
    })

    // Закрытие вкладки: true — браузер спросит (обработчик отменил событие).
    const closeTab = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }

    it('закрытие вкладки с несохранённой правкой — вопрос браузера; после сохранения — нет', async () => {
      await openFake()
      expect(closeTab()).toBe(false)

      typeSizes(2, '37')
      expect(closeTab()).toBe(true)
      await tick(800)

      expect(saveMark()).toBe('Сохранено')
      expect(closeTab()).toBe(false)
    })

    it('закрытие вкладки после ошибки сохранения — вопрос браузера остаётся', async () => {
      await openFake()
      saveFile.mockRejectedValueOnce(new Error('сеть недоступна'))

      typeSizes(2, '37')
      await tick(800)

      expect(screen.getByText('Не сохранено: сеть недоступна')).toBeTruthy()
      expect(closeTab()).toBe(true)
    })
  })
})

describe('MarkingPage: фото строк', () => {
  const thumb = 'data:image/jpeg;base64,AAAA'

  it('есть фото — столбец «Фото» после «Строка», превью в строке с фото, у строки без фото ячейка пустая', async () => {
    photos.mockResolvedValue({ 3: thumb })
    await openFile()

    await screen.findByRole('button', { name: 'Фото строки 2' })
    expect(photos).toHaveBeenCalledWith(12)
    expect(headerTitles().slice(0, 3)).toEqual(['№', 'Фото', 'Торговая марка'])
    expect(tableRow(3).cells[1].querySelector('img')?.getAttribute('src')).toBe(thumb)
    expect(tableRow(2).cells[1].innerHTML).toBe('')
    // Индексы ячеек полей не сдвинулись.
    expect(cellButton('Торговая марка', 3).getAttribute('data-cell')).toBe('1|brand')
  })

  it('нет фото или сервер не знает адреса — столбца нет, ошибки нет', async () => {
    await openFile()
    await waitFor(() => expect(photos).toHaveBeenCalled())
    expect(headerTitles()).not.toContain('Фото')
    cleanup()

    photos.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }))
    await openFile()
    await waitFor(() => expect(photos).toHaveBeenCalledTimes(2))
    expect(headerTitles()).not.toContain('Фото')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('щелчок по превью — окно с полным фото строки', async () => {
    photos.mockResolvedValue({ 3: thumb })
    const { user } = await openFile()

    await user.click(await screen.findByRole('button', { name: 'Фото строки 2' }))

    const lightbox = screen.getByRole('dialog', { name: 'Фотографии товара' })
    expect(within(lightbox).getByRole('img').getAttribute('src')).toBe('/api/marking/files/12/photos/3')
    await user.click(within(lightbox).getByRole('button', { name: 'Закрыть' }))
    expect(screen.queryByRole('dialog', { name: 'Фотографии товара' })).toBeNull()
  })

  it('другой лист — превью загружаются заново', async () => {
    photos.mockResolvedValue({ 3: thumb })
    const { user } = await openFile(sample({ sheets: ['Лист1', 'Лист2'] }))
    await screen.findByRole('button', { name: 'Фото строки 2' })
    photos.mockResolvedValue({})
    changeSheet.mockResolvedValue(sample({ sheets: ['Лист1', 'Лист2'], sheet: 'Лист2' }))

    await user.selectOptions(screen.getByRole('combobox', { name: 'Лист' }), 'Лист2')

    await waitFor(() => expect(photos).toHaveBeenCalledTimes(2))
    await screen.findByRole('table')
    expect(headerTitles()).not.toContain('Фото')
  })
})

describe('MarkingPage: поля правила маркировок', () => {
  // Поле правила «Документ соответствия» после полей сайта; cells — его ячейки строк 2–5 по порядку.
  function withDocument(cells: MarkingCell[], base = sample()): MarkingFile {
    base.fields = [...base.fields, { key: 'document', title: 'Документ соответствия', rule: true }]
    base.rows.forEach((row, i) => { row.cells.document = cells[i] })
    return base
  }
  const rule = (value: string) => cell('', value, 'ok', { by: 'правило' })

  it('«Пустые» в столбце правила — только вопросы: пустая ok-ячейка (строка ещё ждёт данных) не затирается; «Весь столбец» нет', async () => {
    // Строки 2 и 4 — вопросы правила; в строке 3 документ ещё не посчитан (например, не выбрано «Детская»).
    const { user } = await openFile(withDocument([cell('', '', 'ask', { note: 'нет правила' }), cell('', '', 'ok'), cell('', '', 'ask'), rule('ЕАЭС RU Д-1')]))

    await user.click(screen.getByRole('button', { name: 'Заполнить столбец «Документ соответствия»: вопросов 2' }))
    const popup = dialog('Документ соответствия')
    expect(scopeNames(popup)).toEqual(['Ячейка', 'Пустые 2'])
    expect(checkedScope(popup)).toBe('Пустые 2')
    const input = within(popup).getByRole('textbox')
    fireEvent.change(input, { target: { value: 'ЕАЭС RU Д-2' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(tableCell(2, 'Документ')).toBe('ЕАЭС RU Д-2')
    expect(tableCell(3, 'Документ')).toBe('—')
    expect(tableCell(4, 'Документ')).toBe('ЕАЭС RU Д-2')
    expect(tableCell(5, 'Документ')).toBe('ЕАЭС RU Д-1')
  })

  it('вопросы правила не держат «Проверить» и «Скопировать для сайта»; чипы, вкладка и «Следующий вопрос» их считают', async () => {
    await openFile(withDocument([rule('Д-1'), rule('Д-1'), rule('Д-1'), cell('', '', 'ask')], answered()))

    expect(hintText()).toBeNull()
    expect((screen.getByRole('button', { name: 'Проверить' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: 'Скопировать для сайта' }) as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getByRole('button', { name: 'Документ · 1' }).title).toBe('Вопросы в столбце «Документ соответствия»')
    expect(tabCount('С вопросами')).toBe(1)
    expect(screen.getByRole('button', { name: 'Следующий вопрос →' })).toBeTruthy()
  })

  it('подсказка над кнопками считает только вопросы полей сайта', async () => {
    // sample(): 5 вопросов сайта в строках 2–4; вопрос правила — в строке 5.
    await openFile(withDocument([rule('Д-1'), rule('Д-1'), rule('Д-1'), cell('', '', 'ask')]))

    expect(hintText()).toBe('Чтобы проверить и скопировать, ответьте на 5 вопросов в 3 строках')
    expect(tabCount('С вопросами')).toBe(4)
  })

  it('окошко вопроса правила с частичным значением — курсор в конце, текст не выделен (дописать вместо «?»)', async () => {
    const value = '36–37: 6403919100; 40–45: ?'
    const { user } = await openFile(withDocument([cell('', value, 'ask', { note: 'нет кода для 40–45' }), rule('Д-1'), rule('Д-1'), rule('Д-1')]))

    const popup = await openCell(user, 'Документ соответствия', 2)
    const input = within(popup).getByRole('textbox') as HTMLInputElement
    expect(input.value).toBe(value)
    expect([input.selectionStart, input.selectionEnd]).toEqual([value.length, value.length])
    expect(within(popup).getByText('нет кода для 40–45')).toBeTruthy()
  })
})
