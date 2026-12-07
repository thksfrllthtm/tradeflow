// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MockInstance, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  // Смена листа спрашивает подтверждение (useConfirm без ConfirmProvider — window.confirm): по умолчанию «да».
  confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
})
afterEach(() => {
  cleanup()
  confirmSpy.mockRestore()
})
let confirmSpy: MockInstance<(message?: string) => boolean>

type Ev = ReturnType<typeof userEvent.setup>

const downloadButton = () => screen.getByRole('button', { name: 'Скачать Excel' })

// Строка таблицы по номеру строки файла (подсказка у ячейки номера — «Строка N в файле»).
const tableRow = (sourceRow: number) => within(screen.getByRole('grid')).getAllByRole('row')
  .find((tr) => (tr as HTMLTableRowElement).cells[0].title === `Строка ${sourceRow} в файле`) as HTMLTableRowElement
// Кнопка ячейки таблицы: «{поле}, строка N: {значение}» (N — номер строки таблицы).
const cellButton = (title: string, sourceRow: number) =>
  within(tableRow(sourceRow)).getByRole('button', { name: new RegExp(`^${title}, строка \\d+:`) })
// Окошко ячейки (портал в <body>) — по имени поля.
const dialog = (title: string) => screen.getByRole('dialog', { name: title })
const noDialog = () => expect(screen.queryByRole('dialog')).toBeNull()
// Окошко открывает щелчок по активной ячейке: первый щелчок делает её активной, второй — открывает
// (уже активна — хватает одного).
async function openCell(user: Ev, title: string, sourceRow: number) {
  await user.click(cellButton(title, sourceRow))
  if (cellButton(title, sourceRow).getAttribute('aria-expanded') !== 'true') await user.click(cellButton(title, sourceRow))
  return dialog(title)
}
// То же без указателя (fireEvent): щелчок, по неактивной — ещё щелчок.
function openCellSync(title: string, sourceRow: number) {
  fireEvent.click(cellButton(title, sourceRow))
  if (cellButton(title, sourceRow).getAttribute('aria-expanded') !== 'true') fireEvent.click(cellButton(title, sourceRow))
  return dialog(title)
}
// Классы ячейки таблицы без отметки активной (mk-active): цвет статуса и прочее.
const statusClass = (td: HTMLElement) => [...td.classList].filter((name) => name !== 'mk-active').join(' ')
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
// Боковая панель: вкладки «Вопросы», «Строка», «Замечания» (Segmented, role tablist) и тело выбранной (tabpanel).
type SideTab = 'Вопросы' | 'Строка' | 'Замечания'
const sideTab = (name: SideTab) => within(screen.getByRole('tablist', { name: 'Боковая панель' })).getByRole('tab', { name: new RegExp(`^${name}`) })
// Тело вкладки; выбрана другая — сначала переключить (щелчок без указателя: открытые окошки не закрываются, фокус не уходит).
function sidePanel(name: SideTab) {
  if (!screen.queryByRole('tabpanel', { name })) fireEvent.click(sideTab(name))
  return screen.getByRole('tabpanel', { name })
}
// Число групп замечаний — у вкладки «Замечания»; групп нет — числа нет (0).
const remarkTabCount = () => Number(sideTab('Замечания').querySelector('.count')?.textContent ?? 0)
// Вкладка «Замечания» (замечания проверки); подписи групп («Строки 2, 3 · Материал верха») — текстом, номера строк в них — кнопки.
const remarksRegion = () => sidePanel('Замечания')
// Групп замечаний нет — null (вкладку не переключает), иначе тело вкладки «Замечания».
const remarksBlock = () => remarkTabCount() === 0 ? null : remarksRegion()
// Дождаться вкладки «Замечания» без переключения: после проверки панель переключается на неё сама.
const findRemarks = () => screen.findByRole('tabpanel', { name: 'Замечания' })
// Строка «✓ Замечаний нет» во вкладке «Замечания» (role status, когда проверено и замечаний нет); нет — undefined.
const checkOk = () => within(remarksRegion()).queryAllByRole('status').find((el) => el.classList.contains('mk-check-ok'))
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
  expect(remarksBlock()).toBeNull()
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
  await screen.findByRole('grid')
  return { user }
}

// Названия столбцов шапки: текст span.mk-th (без бейджа с числом вопросов); у «Строка» — весь текст.
const headerTitles = () => within(screen.getByRole('grid')).getAllByRole('columnheader')
  .map((header) => header.querySelector('span.mk-th')?.textContent ?? header.textContent)
// Текст ячейки таблицы по номеру строки файла и (короткому) заголовку поля. Пустая с вопросом — «выберите» / «укажите», без вопроса — «—».
function tableTd(sourceRow: number, title: string) {
  return tableRow(sourceRow).cells[headerTitles().indexOf(title)]
}
const tableCell = (sourceRow: number, title: string) => tableTd(sourceRow, title).textContent
// Номера строк файла, видимых в таблице (с учётом фильтра), и их номера в столбце «Строка».
const visibleRows = () => within(screen.getByRole('grid')).getAllByRole('row').slice(1)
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

// Фильтр строк: «Все», «Вопросы», «Замечания» — переключатель (radiogroup «Строки»); «Правки человека», «ИИ», «ИИ заменил» —
// пункты меню «Ещё» (выбран пункт меню — кнопка называется им). У каждого — число СТРОК (.count).
const MORE = ['Правки человека', 'ИИ', 'ИИ заменил']
const TABS = ['Все', 'Вопросы', ...MORE, 'Замечания']
const rowFilter = () => screen.getByRole('radiogroup', { name: 'Строки' })
const filterRadio = (name: string) => within(rowFilter()).getByRole('radio', { name: new RegExp(`^${name}\\s*\\d+$`) })
const moreButton = () => document.querySelector<HTMLButtonElement>('.mk-toolbar [aria-haspopup="menu"]') as HTMLButtonElement
const moreMenu = () => screen.queryByRole('menu', { name: 'Другие фильтры строк' })
const moreItem = (name: string) => within(moreMenu() as HTMLElement).getByRole('menuitem', { name: new RegExp(`^${name}\\s*\\d+$`) })
// Число строк у фильтра по названию («Все 4» → 4); пункт меню «Ещё» — меню открывается и закрывается щелчком без указателя.
function tabCount(name: string) {
  let item: HTMLElement
  if (MORE.includes(name)) {
    const closed = !moreMenu()
    if (closed) fireEvent.click(moreButton())
    item = moreItem(name)
    const count = item.querySelector('.count')?.textContent
    if (closed) fireEvent.click(moreButton())
    if (count == null) throw new Error(`нет числа у фильтра «${name}»`)
    return Number(count)
  }
  item = filterRadio(name)
  return Number(item.querySelector('.count')?.textContent)
}
// Все шесть фильтров одной строкой.
const tabs = () => TABS.map((name) => `${name} ${tabCount(name)}`).join(' · ')
// Выбрать фильтр строк: переключатель или пункт меню «Ещё».
async function pickFilter(user: Ev, name: string) {
  if (!MORE.includes(name)) { await user.click(filterRadio(name)); return }
  await user.click(moreButton())
  await user.click(moreItem(name))
}
// Без правок, вопросов, проверки: sample() — вопросы в строках 2, 3, 4, ИИ — строка 2.
const SAMPLE_TABS = 'Все 4 · Вопросы 3 · Правки человека 0 · ИИ 1 · ИИ заменил 0 · Замечания 0'
// Строка состояния внизу страницы.
const statusBar = () => document.querySelector('.mk-statusbar') as HTMLElement
// Главная кнопка «Отвечать на вопросы · N» в шапке; нет — null.
const answerButton = () => within(headActions()).queryByRole('button', { name: /^Отвечать на вопросы · \d+$/ })
// Строка fx (активная ячейка).
const fxBar = () => screen.getByRole('group', { name: 'Активная ячейка' })
// Ячеек без ответа — подсказка у «Скачать Excel»; вопросов нет — подсказки нет.
const askCells = () => downloadButton().getAttribute('title')
// Сообщение об ошибке (role alert), текст которого начинается с prefix; нет — null.
// Выбранный лист в шапке (подзаголовка с листом нет — смену листа видно по выбору).
const sheetSelectValue = () => (screen.getByRole('combobox', { name: 'Лист' }) as HTMLSelectElement).value
// Заголовок списка замечаний во вкладке «Замечания» — текстом.
const remarksTitle = () => within(remarksRegion()).getByRole('heading').textContent?.trim()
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

    // Подпись «Исправлено автоматически: M» в строке состояния; нет — null.
    const autoLine = () => screen.queryByText(/^Исправлено автоматически:/)?.textContent ?? null

    it('итог — числа строк во вкладках фильтра; словарь и прошлые решения — строкой «исправлено автоматически» (ячейки)', async () => {
      const data = sample()
      data.rows[0].cells.sizes = cell('36-40', '36-41', 'fixed', { by: 'человек' })
      data.rows[2].cells.sizes = cell('', '40', 'fixed', { by: 'расчёт' })
      data.rows[3].cells.brand = cell('adidas', 'Adidas', 'fixed', { by: 'решение', note: 'по прошлому решению' })
      data.rows[3].cells.sizes = cell('38 р', '38', 'fixed', { by: '' })
      await openFile(data)

      // Человек (строка 2) и расчёт (строка 4) — 2 строки; словарь строки 4, «решение» и пустой by в строке 5 — 3 ячейки автоматически.
      expect(tabs()).toBe('Все 4 · Вопросы 3 · Правки человека 2 · ИИ 1 · ИИ заменил 0 · Замечания 0')
      expect(autoLine()).toBe('Исправлено автоматически: 3')
    })

    it('«Исправлено автоматически» — в строке состояния под таблицей, а не в панели инструментов', async () => {
      await openFile()

      const auto = screen.getByText(/^Исправлено автоматически:/)
      expect(auto.closest('.mk-statusbar')).toBe(statusBar())
      expect(auto.closest('.mk-toolbar')).toBeNull()
      expect(screen.getByRole('grid').compareDocumentPosition(auto) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      // Одна такая строка.
      expect(screen.getAllByText(/^Исправлено автоматически:/)).toHaveLength(1)
    })

    it('фильтр строк: переключатель «Все · Вопросы · Замечания» без декоративных точек, у «Вопросы» число в тоне warn; редкие фильтры — в меню «Ещё»', async () => {
      await openFile()
      const filter = rowFilter()

      expect(within(filter).getAllByRole('radio').map((radio) => radio.textContent?.replace(/\s*\d+$/, ''))).toEqual(['Все', 'Вопросы', 'Замечания'])
      for (const radio of within(filter).getAllByRole('radio')) expect(radio.querySelector('[aria-hidden="true"]'), radio.textContent ?? '').toBeNull()
      expect(filterRadio('Вопросы').querySelector('.count')?.classList.contains('warn')).toBe(true)
      expect(filterRadio('Все').getAttribute('aria-checked')).toBe('true')
      // Меню «Ещё» закрыто, пока по нему не щёлкнули; в нём — три фильтра с числом строк.
      expect(moreButton().textContent).toBe('Ещё')
      expect(moreButton().getAttribute('aria-expanded')).toBe('false')
      expect(moreMenu()).toBeNull()
      fireEvent.click(moreButton())
      expect(within(moreMenu() as HTMLElement).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Правки человека0', 'ИИ1', 'ИИ заменил0'])
      fireEvent.click(moreButton())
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
      expect(tabs()).toBe('Все 4 · Вопросы 1 · Правки человека 0 · ИИ 1 · ИИ заменил 0 · Замечания 0')
    })

    it('исправленных автоматически нет — строки «исправлено автоматически» нет', async () => {
      const data = sample()
      data.rows[2].cells.upper = cell('иск. кожа', 'Искусственная кожа', 'fixed', { by: 'человек' })
      await openFile(data)

      expect(tabs()).toBe('Все 4 · Вопросы 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · Замечания 0')
      expect(autoLine()).toBeNull()
    })

    it('правка человека увеличивает «Правки человека», «исправлено автоматически» не меняется', async () => {
      const { user } = await openFile()
      expect(autoLine()).toBe('Исправлено автоматически: 1')

      const input = within(await openCell(user, 'Размеры', 2)).getByRole('textbox')
      await user.clear(input)
      await user.type(input, '37{Enter}')

      expect(tabs()).toBe('Все 4 · Вопросы 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · Замечания 0')
      expect(autoLine()).toBe('Исправлено автоматически: 1')

      // Правка поверх словарной (строка 4): ячейка переходит в правки человека, автоматических не остаётся — строки нет.
      await choose(user, 'Материал верха', 4, 'Текстиль')
      expect(tabs()).toBe('Все 4 · Вопросы 3 · Правки человека 2 · ИИ 1 · ИИ заменил 0 · Замечания 0')
      expect(autoLine()).toBeNull()
    })

    it('ответ на вопрос уменьшает «С вопросами», когда в строке не осталось вопросов', async () => {
      const { user } = await openFile()

      // Строка 3: три вопроса — после первого ответа строка ещё с вопросами.
      const sizes = within(await openCell(user, 'Размеры', 3)).getByRole('textbox')
      await user.type(sizes, '{Enter}')
      expect(tabCount('Вопросы')).toBe(3)
      expect(tabCount('Правки человека')).toBe(1)
      await user.keyboard('{Escape}')

      // Строка 2: единственный вопрос — верх, только эта ячейка.
      const popup = await openCell(user, 'Материал верха', 2)
      await user.click(scopeRadio(popup, 'Ячейка'))
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      expect(tabs()).toBe('Все 4 · Вопросы 2 · Правки человека 2 · ИИ 1 · ИИ заменил 0 · Замечания 0')
    })

    it('пока файл загружается — «Загружаем…»', async () => {
      file.mockReturnValue(new Promise(() => undefined))

      render(<MarkingPage user={admin} fileId={12} onLogout={() => undefined} />)

      expect(screen.getByRole('status').textContent).toBe('Загружаем…')
      expect(screen.queryByRole('grid')).toBeNull()
    })

    it('файла нет (404) — сообщение и ссылка на список', async () => {
      file.mockRejectedValue(Object.assign(new Error('Файл не найден: его удалили или ссылка неверная'), { status: 404 }))

      render(<MarkingPage user={admin} fileId={12} onLogout={() => undefined} />)

      expect((await screen.findByRole('alert')).textContent).toMatch(/^Файл не найден/)
      expect(screen.getByRole('link', { name: 'Все файлы' }).getAttribute('href')).toBe('/marking')
      expect(screen.queryByRole('grid')).toBeNull()
    })

    it('ошибка загрузки — текст ошибки, таблицы нет', async () => {
      file.mockRejectedValue(new Error('сеть недоступна'))

      render(<MarkingPage user={admin} fileId={12} onLogout={() => undefined} />)

      expect((await screen.findByRole('alert')).textContent).toBe('сеть недоступна')
      expect(screen.queryByRole('grid')).toBeNull()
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

      expect(tabs()).toBe('Все 4 · Вопросы 0 · Правки человека 3 · ИИ 1 · ИИ заменил 0 · Замечания 0')
      expect(downloadButton().getAttribute('title')).toBeNull()
    })

    it('пока идёт разбор другого листа, таблица недоступна', async () => {
      const { user } = await openFile(sample({ sheets: ['Лист1', 'Лист2'] }))
      let finish: (value: MarkingFile) => void = () => undefined
      changeSheet.mockReturnValue(new Promise((resolve) => { finish = resolve }))

      await user.selectOptions(screen.getByRole('combobox', { name: 'Лист' }), 'Лист2')

      expect(screen.queryByRole('grid')).toBeNull()
      expect(screen.getByRole('status').textContent).toBe('Разбираем файл…')
      await act(async () => finish(sample({ sheets: ['Лист1', 'Лист2'], sheet: 'Лист2' })))
      expect(screen.getByRole('grid')).toBeTruthy()
    })

    it('ошибка ИИ показывается предупреждением', async () => {
      await openFile(sample({ ai: { used: [], error: 'таймаут DeepSeek' } }))

      expect(screen.getByText('ИИ не ответил: таймаут DeepSeek, нерешённое оставлено человеку')).toBeTruthy()
    })

    it('сразу после загрузки — ответ создания без лишнего GET, предупреждение ИИ видно; повторное открытие — GET', async () => {
      takeCreated.mockReturnValueOnce(sample({ ai: { used: [], error: 'таймаут DeepSeek' } }))
      file.mockResolvedValue(sample())

      render(<MarkingPage user={admin} fileId={12} onLogout={() => undefined} />)
      await screen.findByRole('grid')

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

      // Сначала — подтверждение: файл разберётся заново.
      expect(confirmSpy).toHaveBeenCalledTimes(1)
      expect(confirmSpy).toHaveBeenCalledWith('Разобрать файл заново по листу «Лист2»?')
      expect(changeSheet).toHaveBeenCalledWith(12, 'Лист2')
      // Пока идёт разбор, таблицы нет; появилась — разбор закончен.
      await screen.findByRole('grid')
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
      expect(screen.queryByRole('grid')).toBeNull()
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
      // Подтверждение асинхронное — разбор начинается после ответа на него.
      await waitFor(noDialog)

      await screen.findByRole('grid')
      expect(sheetSelectValue()).toBe('Лист2')
      noDialog()
      expect(cellButton('Материал верха', 2).getAttribute('aria-expanded')).toBe('false')
    })

    it('отказ в подтверждении смены листа — лист прежний, запроса разбора нет, таблица и правки на месте', async () => {
      const { user } = await openFile(sample({ sheets: ['Лист1', 'Лист2'] }))
      const input = within(await openCell(user, 'Размеры', 2)).getByRole('textbox')
      await user.clear(input)
      await user.type(input, '37{Enter}')
      confirmSpy.mockReturnValue(false)

      await user.selectOptions(screen.getByRole('combobox', { name: 'Лист' }), 'Лист2')
      await act(async () => undefined)

      expect(confirmSpy).toHaveBeenCalledWith('Разобрать файл заново по листу «Лист2»?')
      expect(changeSheet).not.toHaveBeenCalled()
      expect(sheetSelectValue()).toBe('Лист1')
      expect(screen.queryByText('Разбираем файл…')).toBeNull()
      expect(tableCell(2, 'Размеры')).toBe('37')
      // История отмен не сброшена.
      expect((screen.getByRole('button', { name: 'Отменить правку' }) as HTMLButtonElement).disabled).toBe(false)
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
      const table = screen.getByRole('grid')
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
      place(within(screen.getByRole('grid')).getByRole('columnheader', { name: 'Артикул' }), article)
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
      place(within(screen.getByRole('grid')).getAllByRole('rowgroup')[0], box(-200, -160, 0, 800))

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

      const headers = within(screen.getByRole('grid')).getAllByRole('columnheader')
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

      expect(screen.getByRole('grid').classList.contains('mk-pin-article')).toBe(true)
      const article = within(screen.getByRole('grid')).getByRole('columnheader', { name: 'Артикул' })
      expect(article.className).toBe('mk-article')
      expect(statusClass(tableRow(2).cells[1])).toBe('mk-article')
      // Артикул строки 3 исправлен автоматически (by пустой) — без зелёного фона, только закрепление.
      expect([...tableRow(3).cells[1].classList].sort()).toEqual(['mk-article'])
      expect(tableRow(3).cells[1].title).toBe('Исправлено автоматически')
      expect([...tableRow(2).cells[1].classList].sort()).toEqual(['mk-article'])
      // Другие столбцы не закреплены.
      expect(statusClass(tableRow(3).cells[2])).toBe('mk-ask')
      expect(document.querySelectorAll('.mk-article')).toHaveLength(3)
    })

    it('без поля «Артикул» таблица не закрепляет столбец', async () => {
      await openFile()

      expect(screen.getByRole('grid').classList.contains('mk-pin-article')).toBe(false)
      expect(document.querySelector('.mk-article')).toBeNull()
    })

    it('столбец «Строка» нумерует строки таблицы с 1, номер строки файла — в подсказке', async () => {
      const data = sample()
      data.rows = data.rows.slice(1).map((row, index) => ({ ...row, sourceRow: 3 + index }))
      await openFile(data)

      const numbers = within(screen.getByRole('grid')).getAllByRole('row').slice(1).map((tr) => (tr as HTMLTableRowElement).cells[0])
      expect(numbers.map((td) => td.textContent)).toEqual(['1', '2', '3'])
      expect(numbers.map((td) => td.title)).toEqual(['Строка 3 в файле', 'Строка 4 в файле', 'Строка 5 в файле'])
    })

    it('щелчок открывает окошко со сведениями, поиском, списком и областью ответа в подвале; повторный щелчок закрывает', async () => {
      const { user } = await openFile()

      const popup = await openCell(user, 'Материал верха', 2)

      expect(cellButton('Материал верха', 2).getAttribute('aria-expanded')).toBe('true')
      expect(screen.getByRole('grid').contains(popup)).toBe(false)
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
      expect(tabs()).toBe('Все 4 · Вопросы 2 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · Замечания 0')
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
      expect(tabs()).toBe('Все 4 · Вопросы 2 · Правки человека 2 · ИИ 1 · ИИ заменил 0 · Замечания 0')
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
      expect(tabs()).toBe('Все 4 · Вопросы 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · Замечания 0')

      await chooseIn(user, 'Пол', 2, SAME, 'Женский')
      expect(tableCell(2, 'Пол')).toBe('Женский')
      expect(saveDecision).toHaveBeenLastCalledWith('gender', 'муж', 'Женский')
      // Строка 2 — из «ИИ» в «Правки человека».
      expect(tabs()).toBe('Все 4 · Вопросы 3 · Правки человека 2 · ИИ 0 · ИИ заменил 0 · Замечания 0')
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
      expect(tabs()).toBe('Все 4 · Вопросы 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · Замечания 0')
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
      expect(tabs()).toBe('Все 4 · Вопросы 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · Замечания 0')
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
      expect(tabs()).toBe('Все 2 · Вопросы 2 · Правки человека 0 · ИИ 0 · ИИ заменил 0 · Замечания 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 2')
      const input = within(await openCell(user, 'Итого пар', 2)).getByRole('textbox')

      await user.type(input, '125{Enter}')

      expect(tableCell(2, 'Итого пар')).toBe('125')
      expect(statusClass(tableTd(2, 'Итого пар'))).toBe('mk-ask')
      expect(tableCell(2, 'Пар в коробке')).toBe('укажите')
      expect(statusClass(tableTd(2, 'Пар в коробке'))).toBe('mk-ask')
      // Второй вопрос — в той же строке 2: строк с вопросами столько же, ячеек — на одну больше; правкой человека итого не стало.
      expect(tabs()).toBe('Все 2 · Вопросы 2 · Правки человека 0 · ИИ 0 · ИИ заменил 0 · Замечания 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 3')
    })

    it('итого не делится на коробки — итого становится вопросом с причиной, пары в коробке не меняются, вместо «Проверить» — «Отвечать на вопросы · 1»', async () => {
      // Вопросов нет: 10 коробок × 12 пар = 120, детская строки 3 указана.
      const data = counts()
      data.rows[0].cells.pairsPerBox = cell('12', '12', 'ok')
      data.rows[0].cells.totalPairs = cell('120', '120', 'ok')
      data.rows[1].cells.child = cell('нет', 'Нет', 'ok')
      const { user } = await openFile(data)
      const checkButton = () => within(headActions()).queryByRole('button', { name: 'Проверить' }) as HTMLButtonElement | null
      expect(tabs()).toBe('Все 2 · Вопросы 0 · Правки человека 0 · ИИ 0 · ИИ заменил 0 · Замечания 0')
      expect(checkButton()?.disabled).toBe(false)
      expect(answerButton()).toBeNull()

      const input = within(await openCell(user, 'Итого пар', 2)).getByRole('textbox')
      await user.clear(input)
      await user.type(input, '125{Enter}')

      // Введённое итого видно, ячейка жёлтая — ждёт ответа; пары в коробке как были.
      expect(tableCell(2, 'Итого пар')).toBe('125')
      expect(statusClass(tableTd(2, 'Итого пар'))).toBe('mk-ask')
      expect(tableCell(2, 'Пар в коробке')).toBe('12')
      expect(statusClass(tableTd(2, 'Пар в коробке'))).toBe('')
      expect(tabs()).toBe('Все 2 · Вопросы 1 · Правки человека 0 · ИИ 0 · ИИ заменил 0 · Замечания 0')
      // Проверять рано: «Проверить» и «Скопировать для сайта» скрыты, главная — «Отвечать на вопросы · 1».
      expect(checkButton()).toBeNull()
      expect(within(headActions()).queryByRole('button', { name: 'Скопировать для сайта' })).toBeNull()
      expect(answerButton()?.textContent).toBe('Отвечать на вопросы · 1')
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
      expect(statusClass(tableTd(2, 'Пар в коробке'))).toBe('')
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
      expect(statusClass(tableTd(2, 'Итого пар'))).toBe('')
      expect(tableCell(2, 'Пар в коробке')).toBe('12')
    })
  })

  describe('вопросы: чипы, бейджи столбцов, область ответа, переход', () => {
    // Вкладка «Вопросы» боковой панели: кнопки решений — «{поле}: «текст» (или (пусто)), N ячеек».
    const askPanel = () => sidePanel('Вопросы')
    const groupLabels = () => within(askPanel()).queryAllByRole('button').map((button) => button.getAttribute('aria-label'))

    it('решения по столбцам во вкладке «Вопросы» (открыта по умолчанию): щелчок по решению — окошко первой его ячейки', async () => {
      const { user } = await openFile()

      expect(sideTab('Вопросы').getAttribute('aria-selected')).toBe('true')
      expect(groupLabels()).toEqual(['Материал верха: «иск. кожа», 2 ячейки', 'Пол: (пусто), 2 ячейки', 'Размеры: «36--41», 1 ячейка'])
      // Заголовок столбца — полное название и число ячеек (одно решение в столбце).
      expect(within(askPanel()).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Материал верха2', 'Пол2', 'Размеры1'])

      await user.click(within(askPanel()).getByRole('button', { name: /^Пол:/ }))
      expectOpen('Пол', 3)

      await user.click(within(askPanel()).getByRole('button', { name: /^Размеры:/ }))
      expectOpen('Размеры', 3)
    })

    it('вкладка «Вопросы»: столбец — полным названием; вопросов нет — «Вопросов нет», ни решений, ни бейджей в шапке таблицы', async () => {
      await openFile(counts())
      expect(groupLabels()).toEqual(['Продукция для детей/подростков: (пусто), 1 ячейка', 'Количество пар в одной коробке: (пусто), 1 ячейка'])
      cleanup()

      await openFile(answered())
      expect(groupLabels()).toEqual([])
      expect(within(askPanel()).getByText('Вопросов нет')).toBeTruthy()
      expect(within(askPanel()).queryByRole('progressbar')).toBeNull()
      expect(document.querySelector('.mk-col-ask')).toBeNull()
    })

    it('бейдж в заголовке — окошко первого вопроса столбца с областью «Пустые»', async () => {
      const { user } = await openFile()
      const badge = screen.getByRole('button', { name: 'Заполнить столбец «Материал верха»: вопросов 2' })
      expect(badge.textContent).toBe('2')
      expect(badge.getAttribute('data-tip')).toBe('Заполнить столбец…')
      expect(screen.getByRole('grid').contains(badge)).toBe(true)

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
      expect(tabs()).toBe('Все 4 · Вопросы 2 · Правки человека 3 · ИИ 1 · ИИ заменил 0 · Замечания 0')
    })

    it('«Весь столбец» — меняет и заполненные ячейки, на сервер не уходит', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Материал верха', 2)

      await user.click(scopeRadio(popup, 'Весь столбец 4'))
      await user.click(within(popup).getByRole('option', { name: 'Шёлк' }))

      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Материал верха'))).toEqual(['Шёлк', 'Шёлк', 'Шёлк', 'Шёлк'])
      expect(saveDecision).not.toHaveBeenCalled()
      expect(tabs()).toBe('Все 4 · Вопросы 2 · Правки человека 4 · ИИ 1 · ИИ заменил 0 · Замечания 0')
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
      expect(statusClass(tableTd(2, 'Итого пар'))).toBe('mk-fixed')
      expect(statusClass(tableTd(4, 'Итого пар'))).toBe('')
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
      expect(tabs()).toBe('Все 4 · Вопросы 0 · Правки человека 2 · ИИ 1 · ИИ заменил 0 · Замечания 0')
    })

    // Вопросы sample() по столбцам: верх строк 2, 3; пол строк 3, 4; размеры строки 3.
    it('F8: первый вопрос первого столбца, затем ниже по столбцу, затем следующий столбец, по кругу; окошко закрыто — от активной ячейки; кнопки «Следующий вопрос →» нет', async () => {
      const { user } = await openFile()
      expect(screen.queryByRole('button', { name: 'Следующий вопрос →' })).toBeNull()

      await user.keyboard('{F8}')
      expectOpen('Материал верха', 2)

      await user.keyboard('{F8}')
      expectOpen('Материал верха', 3)

      // Окошко закрыто — от активной ячейки.
      await user.keyboard('{Escape}')
      noDialog()
      await user.keyboard('{F8}')
      expectOpen('Пол', 3)

      await user.keyboard('{F8}')
      expectOpen('Пол', 4)
      await user.keyboard('{F8}')
      expectOpen('Размеры', 3)
      // После последнего — снова первый.
      await user.keyboard('{F8}')
      expectOpen('Материал верха', 2)
    })

    it('Shift+F8 — предыдущий вопрос: выше по столбцу, затем последний вопрос предыдущего столбца, по кругу', async () => {
      const { user } = await openFile()

      // Без активной ячейки — первый вопрос.
      await user.keyboard('{Shift>}{F8}{/Shift}')
      expectOpen('Материал верха', 2)
      await user.keyboard('{Shift>}{F8}{/Shift}')
      expectOpen('Размеры', 3)
      await user.keyboard('{Shift>}{F8}{/Shift}')
      expectOpen('Пол', 4)
      await user.keyboard('{Shift>}{F8}{/Shift}')
      expectOpen('Пол', 3)
      await user.keyboard('{Shift>}{F8}{/Shift}')
      expectOpen('Материал верха', 3)
    })

    it('F8 из поиска окошка — окошко закрывается без ответа, открывается следующий вопрос; буква n в поиске — просто буква', async () => {
      const { user } = await openFile()

      await user.keyboard('{F8}')
      expectOpen('Материал верха', 2)
      const search = within(dialog('Материал верха')).getByRole('combobox', { name: 'Поиск по списку' }) as HTMLInputElement
      expect(document.activeElement).toBe(search)

      await user.keyboard('n')
      expect(search.value).toBe('n')
      expectOpen('Материал верха', 2)

      await user.keyboard('{F8}')

      expectOpen('Материал верха', 3)
      expect(cellButton('Материал верха', 2).getAttribute('aria-expanded')).toBe('false')
      expect(tableCell(2, 'Материал верха')).toBe('выберите')
    })

    it('F8 с Ctrl или Alt не срабатывает', async () => {
      const { user } = await openFile()

      await user.keyboard('{Control>}{F8}{/Control}')
      await user.keyboard('{Alt>}{F8}{/Alt}')

      noDialog()
    })

    it('клавиша N больше не переход к вопросу (ни n, ни «т» на русской раскладке); F8 — да', async () => {
      await openFile()

      fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' })
      fireEvent.keyDown(document.body, { key: 'т', code: 'KeyN' })
      noDialog()

      fireEvent.keyDown(document.body, { key: 'F8', code: 'F8' })
      expectOpen('Материал верха', 2)
    })

    it('вопросов нет — «Следующий вопрос →» не показывается, F8 ничего не открывает', async () => {
      const { user } = await openFile(answered())

      expect(screen.queryByRole('button', { name: 'Следующий вопрос →' })).toBeNull()
      await user.keyboard('{F8}')

      noDialog()
      expect(screen.getByRole('grid').querySelector('td.mk-active')).toBeNull()
    })
  })

  describe('фильтр строк', () => {
    it('«Вопросы», «Правки человека», «ИИ» показывают свои строки с исходными номерами; выбранный фильтр меню — на кнопке «Ещё»', async () => {
      // Правка человека — марка строки 3; верх строки 4 исправил словарь, марку строки 5 — ответ из прошлых файлов:
      // это не правки человека.
      const data = sample()
      data.rows[1].cells.brand = cell('Nike', 'Adidas', 'fixed', { by: 'человек' })
      data.rows[3].cells.brand = cell('adidas', 'Adidas', 'fixed', { by: 'решение', note: 'по прошлому решению' })
      const { user } = await openFile(data)

      // Фильтры по порядку (переключатель и меню «Ещё»), у каждого — число строк.
      expect(tabs()).toBe('Все 4 · Вопросы 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · Замечания 0')
      expect(filterRadio('Все').getAttribute('aria-checked')).toBe('true')

      await pickFilter(user, 'Вопросы')
      expect(filterRadio('Вопросы').getAttribute('aria-checked')).toBe('true')
      expect(visibleRows()).toEqual([['Строка 2 в файле', '1'], ['Строка 3 в файле', '2'], ['Строка 4 в файле', '3']])

      await pickFilter(user, 'Правки человека')
      expect(visibleRows()).toEqual([['Строка 3 в файле', '2']])
      expect(tableCell(3, 'Торговая марка')).toBe('Adidas')
      // Выбран фильтр меню: в переключателе ничего не выбрано, кнопка меню называет фильтр и выделена; меню закрылось.
      expect(within(rowFilter()).getAllByRole('radio').map((radio) => radio.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false'])
      expect(moreButton().textContent).toBe('Правки человека')
      expect(moreButton().classList.contains('active')).toBe(true)
      expect(moreMenu()).toBeNull()

      await pickFilter(user, 'ИИ')
      expect(visibleRows()).toEqual([['Строка 2 в файле', '1']])
      expect(moreButton().textContent).toBe('ИИ')

      await pickFilter(user, 'Все')
      expect(visibleRows().map(([, no]) => no)).toEqual(['1', '2', '3', '4'])
      expect(moreButton().textContent).toBe('Ещё')
    })

    it('«ИИ заменил» — строки, где ИИ по фото заменил вид (was); окошко — «было: …»; выбор человека убирает замену, отмена возвращает', async () => {
      const data = sample({ fields: [...sample().fields, { key: 'kind', title: 'Вид обуви', options: ['Туфли', 'Ботинки', 'Кроссовки'] }] })
      for (const row of data.rows) row.cells.kind = cell('туфли', 'Туфли', 'ok')
      data.rows[1].cells.kind = cell('туфли', 'Ботинки', 'ai', { by: 'Claude Sonnet 5.5 · фото', was: 'Туфли' })
      data.rows[3].cells.kind = cell('туфли', 'Кроссовки', 'ai', { by: 'Claude Sonnet 5.5 · фото', was: 'Туфли' })
      const { user } = await openFile(data)

      expect(tabs()).toBe('Все 4 · Вопросы 3 · Правки человека 0 · ИИ 3 · ИИ заменил 2 · Замечания 0')
      await pickFilter(user, 'ИИ заменил')
      expect(visibleRows()).toEqual([['Строка 3 в файле', '2'], ['Строка 5 в файле', '4']])

      const popup = await openCell(user, 'Вид обуви', 3)
      expect(within(popup).getByText('ИИ заменил по фото, было: Туфли')).toBeTruthy()
      expect(within(popup).getByText('Решил ИИ: Claude Sonnet 5.5 · фото')).toBeTruthy()
      await user.click(within(popup).getByRole('option', { name: 'Кроссовки' }))

      // Строка 3 — правка человека: из «ИИ заменил» уходит.
      expect(tabs()).toBe('Все 4 · Вопросы 3 · Правки человека 1 · ИИ 2 · ИИ заменил 1 · Замечания 0')
      expect(visibleRows()).toEqual([['Строка 5 в файле', '4']])

      await user.click(screen.getByRole('button', { name: 'Отменить правку' }))
      expect(tabs()).toBe('Все 4 · Вопросы 3 · Правки человека 0 · ИИ 3 · ИИ заменил 2 · Замечания 0')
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
      await pickFilter(user, 'Вопросы')
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле', 'Строка 3 в файле', 'Строка 4 в файле'])

      // Строка 2: единственный вопрос — верх («Ячейка», чтобы не тронуть строку 3).
      const popup = await openCell(user, 'Материал верха', 2)
      await user.click(scopeRadio(popup, 'Ячейка'))
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      expect(visibleRows()).toEqual([['Строка 3 в файле', '2'], ['Строка 4 в файле', '3']])
      await user.keyboard('{Escape}')

      await pickFilter(user, 'ИИ')
      expect(visibleRows()).toEqual([['Строка 2 в файле', '1'], ['Строка 5 в файле', '4']])
      await openCell(user, 'Пол', 5)
      await user.click(within(dialog('Пол')).getByRole('option', { name: 'Мужской' }))
      expect(visibleRows()).toEqual([['Строка 2 в файле', '1']])
      await user.keyboard('{Escape}')

      // Правки человека: верх строки 2 и пол строки 5; словарный верх строки 4 не в счёт.
      await pickFilter(user, 'Правки человека')
      expect(visibleRows()).toEqual([['Строка 2 в файле', '1'], ['Строка 5 в файле', '4']])
      // Числа вкладок — по той же живой таблице, от выбранной вкладки не зависят.
      expect(tabs()).toBe('Все 4 · Вопросы 2 · Правки человека 2 · ИИ 1 · ИИ заменил 0 · Замечания 0')
    })

    it('«Правки человека»: строка с пересчитанным количеством (расчёт) — да, только словарь или прошлое решение — нет', async () => {
      const data = counts()
      data.rows[0].cells.totalPairs = cell('', '120', 'fixed', { by: 'расчёт', note: 'посчитано: коробок × пар в коробке' })
      data.rows[1].cells.boxes = cell('5', '5', 'fixed', { by: 'решение' })
      const { user } = await openFile(data)

      await pickFilter(user, 'Правки человека')
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле'])
    })

    it('«Правки человека» без правок человека — таблица без строк', async () => {
      const { user } = await openFile()
      await pickFilter(user, 'Правки человека')
      expect(visibleRows()).toEqual([])
    })

    it('следующий вопрос (F8) в строке, скрытой фильтром, — фильтр сбрасывается на «Все» и окошко открывается', async () => {
      const { user } = await openFile()
      await pickFilter(user, 'ИИ')
      // Видна только строка 2, вопрос в ней — верх; следующий после него — верх строки 3 (скрыта).
      await user.keyboard('{F8}')
      expectOpen('Материал верха', 2)

      await user.keyboard('{Escape}')
      await user.keyboard('{F8}')

      expect(filterRadio('Все').getAttribute('aria-checked')).toBe('true')
      expectOpen('Материал верха', 3)
    })
  })

  describe('активная ячейка и выделение', () => {
    // Ячейка — «{поле}, строка N» (N — номер строки таблицы) по подписи её кнопки.
    const nameOf = (td: Element) => (td.querySelector('.mk-cell')?.getAttribute('aria-label') ?? '').replace(/:.*$/, '')
    const grid = () => screen.getByRole('grid', { name: 'Строки файла' })
    const selected = () => Array.from(grid().querySelectorAll('td[aria-selected="true"]'), nameOf)
    const activeCell = () => { const td = grid().querySelector('td.mk-active'); return td ? nameOf(td) : null }
    const cellButtons = () => Array.from(grid().querySelectorAll<HTMLButtonElement>('.mk-cell'))
    const shiftClick = (user: Ev, el: HTMLElement) => user.keyboard('{Shift>}').then(() => user.click(el)).then(() => user.keyboard('{/Shift}'))
    const ctrlClick = (user: Ev, el: HTMLElement) => user.keyboard('{Control>}').then(() => user.click(el)).then(() => user.keyboard('{/Control}'))
    // sample(), строка 3 без вопросов: под «Вопросы» видны строки 2, 4, 5 скрыта, 3 скрыта в середине.
    function middleHidden() {
      const data = sample()
      for (const value of Object.values(data.rows[1].cells)) value.status = 'ok'
      return data
    }

    it('таблица — сетка с несколькими выделенными; щелчок — ячейка активная и выделена одна, окошко не открыто', async () => {
      const { user } = await openFile()
      expect(grid().getAttribute('aria-multiselectable')).toBe('true')
      // Роль gridcell у td в сетке — неявная (testing-library её не выводит): проверяем aria-selected у каждой ячейки с кнопкой.
      expect(cellButtons().every((button) => button.closest('td')?.getAttribute('aria-selected') === 'false')).toBe(true)
      expect(activeCell()).toBeNull()
      expect(selected()).toEqual([])

      await user.click(cellButton('Материал верха', 2))

      noDialog()
      expect(activeCell()).toBe('Материал верха, строка 1')
      expect(selected()).toEqual(['Материал верха, строка 1'])
      expect(tableTd(3, 'Материал верха').getAttribute('aria-selected')).toBe('false')
      expect(tableTd(2, 'Пол').getAttribute('aria-selected')).toBe('false')
    })

    it('щелчок по активной — окошко открыто, выделение не сброшено; двойной щелчок открывает и не закрывает', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Материал верха', 2))
      await shiftClick(user, cellButton('Материал верха', 4))
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2', 'Материал верха, строка 3'])
      noDialog()

      await user.click(cellButton('Материал верха', 4))

      expectOpen('Материал верха', 4)
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2', 'Материал верха, строка 3'])

      await user.keyboard('{Escape}')
      noDialog()
      await user.dblClick(cellButton('Пол', 5))
      expectOpen('Пол', 5)
      expect(selected()).toEqual(['Пол, строка 4'])
    })

    it('Shift+щелчок — диапазон в том же столбце по видимым строкам: под «Вопросы» скрытая строка не попадает', async () => {
      const { user } = await openFile(middleHidden())
      await user.click(cellButton('Торговая марка', 2))
      await shiftClick(user, cellButton('Торговая марка', 5))
      expect(selected()).toEqual(['Торговая марка, строка 1', 'Торговая марка, строка 2', 'Торговая марка, строка 3', 'Торговая марка, строка 4'])
      expect(activeCell()).toBe('Торговая марка, строка 4')

      await pickFilter(user, 'Вопросы')
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле', 'Строка 4 в файле'])
      await user.click(cellButton('Торговая марка', 2))
      await shiftClick(user, cellButton('Торговая марка', 4))

      noDialog()
      expect(selected()).toEqual(['Торговая марка, строка 1', 'Торговая марка, строка 3'])
      // Фильтр снят — скрытая строка 3 файла (строка 2 таблицы) не выделена.
      await pickFilter(user, 'Все')
      expect(tableTd(3, 'Торговая марка').getAttribute('aria-selected')).toBe('false')
    })

    it('Shift+щелчок в другом столбце — как обычный щелчок', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Материал верха', 2))
      await shiftClick(user, cellButton('Пол', 4))

      noDialog()
      expect(activeCell()).toBe('Пол, строка 3')
      expect(selected()).toEqual(['Пол, строка 3'])
    })

    it('Ctrl+щелчок — добавить или убрать ячейку; окошко не открывает', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Торговая марка', 2))
      await ctrlClick(user, cellButton('Торговая марка', 4))
      expect(selected()).toEqual(['Торговая марка, строка 1', 'Торговая марка, строка 3'])
      noDialog()

      await ctrlClick(user, cellButton('Торговая марка', 2))
      expect(selected()).toEqual(['Торговая марка, строка 3'])
      // Ctrl+щелчок по активной — тоже без окошка.
      await ctrlClick(user, cellButton('Торговая марка', 4))
      noDialog()
    })

    it('щелчок по другой ячейке при открытом окошке — окошко закрыто, та ячейка активная', async () => {
      const { user } = await openFile()
      await openCell(user, 'Материал верха', 2)

      await user.click(cellButton('Пол', 3))

      noDialog()
      expect(activeCell()).toBe('Пол, строка 2')
      expect(selected()).toEqual(['Пол, строка 2'])
    })

    it('↑/↓ — соседняя строка, выделена одна, фокус на ней; Shift+↓/↑ — выделение от якоря', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Материал верха', 2))

      await user.keyboard('{ArrowDown}')
      expect(activeCell()).toBe('Материал верха, строка 2')
      expect(selected()).toEqual(['Материал верха, строка 2'])
      expect(document.activeElement).toBe(cellButton('Материал верха', 3))
      await user.keyboard('{ArrowUp}')
      expect(activeCell()).toBe('Материал верха, строка 1')
      expect(document.activeElement).toBe(cellButton('Материал верха', 2))

      await user.keyboard('{Shift>}{ArrowDown}{ArrowDown}{/Shift}')
      expect(activeCell()).toBe('Материал верха, строка 3')
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2', 'Материал верха, строка 3'])
      await user.keyboard('{Shift>}{ArrowUp}{/Shift}')
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2'])
      noDialog()
    })

    it('←/→ — соседний столбец, выделение сброшено до неё; Shift+←/→ — ничего', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Материал верха', 2))
      await user.keyboard('{Shift>}{ArrowDown}{/Shift}')

      await user.keyboard('{ArrowRight}')
      expect(activeCell()).toBe('Пол, строка 2')
      expect(selected()).toEqual(['Пол, строка 2'])
      expect(document.activeElement).toBe(cellButton('Пол', 3))
      await user.keyboard('{ArrowLeft}')
      expect(activeCell()).toBe('Материал верха, строка 2')

      await user.keyboard('{Shift>}{ArrowRight}{/Shift}')
      await user.keyboard('{Shift>}{ArrowLeft}{/Shift}')
      expect(activeCell()).toBe('Материал верха, строка 2')
      expect(selected()).toEqual(['Материал верха, строка 2'])
    })

    it('Ctrl+Пробел — весь столбец по видимым строкам', async () => {
      const { user } = await openFile()
      await pickFilter(user, 'Вопросы')
      await user.click(cellButton('Торговая марка', 3))

      fireEvent.keyDown(cellButton('Торговая марка', 3), { key: ' ', code: 'Space', ctrlKey: true })

      expect(selected()).toEqual(['Торговая марка, строка 1', 'Торговая марка, строка 2', 'Торговая марка, строка 3'])
      expect(activeCell()).toBe('Торговая марка, строка 2')
      noDialog()
    })

    it('Enter и F2 открывают окошко активной ячейки', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Материал верха', 2))
      await user.keyboard('{Enter}')
      expectOpen('Материал верха', 2)
      await user.keyboard('{Escape}')
      noDialog()

      cellButton('Материал верха', 2).focus()
      await user.keyboard('{F2}')
      expectOpen('Материал верха', 2)
    })

    it('печатный символ — окошко с ним в поиске (у текстового поля — в поле ввода, дальше ввод продолжается); Пробел — не печатный', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Материал верха', 2))

      // Настоящее нажатие (userEvent): без preventDefault на keydown отпускание Пробела щёлкнуло бы кнопку активной
      // ячейки и открыло окошко; fireEvent.keyDown нативного щелчка не вызывает и этого не поймал бы.
      await user.keyboard(' ')
      noDialog()
      expect(cellButton('Материал верха', 2).getAttribute('aria-expanded')).toBe('false')

      await user.keyboard('к')
      expectOpen('Материал верха', 2)
      const search = within(dialog('Материал верха')).getByRole('combobox', { name: 'Поиск по списку' }) as HTMLInputElement
      expect(search.value).toBe('к')
      expect(document.activeElement).toBe(search)
      expect(optionNames(dialog('Материал верха'))).toEqual(['Искусственная кожа', 'Натуральная кожа', 'Текстиль', 'Шёлк'])
      await user.keyboard('о')
      expect(search.value).toBe('ко')
      expect(optionNames(dialog('Материал верха'))).toEqual(['Искусственная кожа', 'Натуральная кожа'])
      await user.keyboard('{Escape}')

      await user.click(cellButton('Размеры', 2))
      await user.keyboard('4')
      const input = within(dialog('Размеры')).getByRole('textbox') as HTMLInputElement
      expect(input.value).toBe('4')
      await user.keyboard('1')
      expect(input.value).toBe('41')
    })

    it('Esc при закрытом окошке — выделение сжимается до активной', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Материал верха', 2))
      await user.keyboard('{Shift>}{ArrowDown}{ArrowDown}{/Shift}')
      expect(selected()).toHaveLength(3)

      await user.keyboard('{Escape}')

      expect(selected()).toEqual(['Материал верха, строка 3'])
      expect(activeCell()).toBe('Материал верха, строка 3')
    })

    it('Delete очищает одну выделенную непустую ячейку (Ctrl+Z возвращает); на несколько выделенных не действует', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Торговая марка', 2))
      await user.keyboard('{Shift>}{ArrowDown}{/Shift}')
      await user.keyboard('{Delete}')
      expect([tableCell(2, 'Торговая марка'), tableCell(3, 'Торговая марка')]).toEqual(['Nike', 'Nike'])

      await user.click(cellButton('Торговая марка', 2))
      await user.keyboard('{Delete}')
      expect(cellButton('Торговая марка', 2).getAttribute('aria-label')).toBe('Торговая марка, строка 1: не заполнено')
      expect(tableCell(3, 'Торговая марка')).toBe('Nike')

      await user.keyboard('{Control>}z{/Control}')
      expect(tableCell(2, 'Торговая марка')).toBe('Nike')
    })

    it('roving tabindex: без активной — 0 у первой ячейки; потом — у активной, у остальных -1; после стрелки фокус на новой активной', async () => {
      const { user } = await openFile()
      const zero = () => cellButtons().filter((button) => button.tabIndex === 0)
      expect(zero()).toEqual([cellButton('Торговая марка', 2)])
      expect(cellButtons().filter((button) => button.tabIndex !== 0).every((button) => button.tabIndex === -1)).toBe(true)

      await user.click(cellButton('Материал верха', 3))
      expect(zero()).toEqual([cellButton('Материал верха', 3)])

      await user.keyboard('{ArrowDown}')
      expect(zero()).toEqual([cellButton('Материал верха', 4)])
      expect(document.activeElement).toBe(cellButton('Материал верха', 4))
    })

    it('строка fx следует за активной ячейкой при переходе стрелками', async () => {
      const { user } = await openFile()
      const fxCell = () => fxBar().querySelector('.mk-fx-cell')?.textContent
      await user.click(cellButton('Материал верха', 2))
      expect(fxCell()).toBe('Материал верха · строка 1')

      await user.keyboard('{ArrowDown}')
      expect(fxCell()).toBe('Материал верха · строка 2')
      await user.keyboard('{ArrowRight}')
      expect(fxCell()).toBe('Пол · строка 2')
    })

    it('F8 срабатывает и с фокусом в боковой панели; у главной кнопки aria-keyshortcuts="F8"', async () => {
      const { user } = await openFile()
      expect(answerButton()?.getAttribute('aria-keyshortcuts')).toBe('F8')

      sideTab('Вопросы').focus()
      await user.keyboard('{F8}')

      expectOpen('Материал верха', 2)
      expect(activeCell()).toBe('Материал верха, строка 1')
      expect(selected()).toEqual(['Материал верха, строка 1'])
    })

    it('F8 при открытом окне поверх страницы (фото, aria-modal) не срабатывает', async () => {
      photos.mockResolvedValue({ 3: 'data:image/jpeg;base64,AAAA' })
      const { user } = await openFile()
      await user.click(cellButton('Пол', 2))
      await user.click(await screen.findByRole('button', { name: 'Фото строки 2' }))
      expect(screen.getByRole('dialog', { name: 'Фотографии товара' })).toBeTruthy()

      await user.keyboard('{F8}')

      expect(activeCell()).toBe('Пол, строка 1')
      expect(screen.queryByRole('dialog', { name: 'Материал верха' })).toBeNull()
    })

    it('смена фильтра строк сжимает выделение до активной; активная скрыта — выделение снимается; у отфильтрованной таблицы класс mk-filtered', async () => {
      const { user } = await openFile()
      expect(grid().classList.contains('mk-filtered')).toBe(false)
      await user.click(cellButton('Торговая марка', 2))
      await shiftClick(user, cellButton('Торговая марка', 4))
      expect(selected()).toHaveLength(3)

      await pickFilter(user, 'Вопросы')
      expect(grid().classList.contains('mk-filtered')).toBe(true)
      expect(selected()).toEqual(['Торговая марка, строка 3'])

      await pickFilter(user, 'Все')
      expect(grid().classList.contains('mk-filtered')).toBe(false)
      // Активная — строка 5 файла (под «Вопросы» скрыта), выделена и видимая там строка 4: выделение снимается целиком.
      await user.click(cellButton('Торговая марка', 4))
      await shiftClick(user, cellButton('Торговая марка', 5))
      expect(selected()).toEqual(['Торговая марка, строка 3', 'Торговая марка, строка 4'])
      await pickFilter(user, 'Вопросы')
      expect(selected()).toEqual([])
    })

    describe('активная ячейка скрыта фильтром', () => {
      // Под «ИИ» строки 2 и 5 (пол решил ИИ); ответ на пол строки 5 — правка человека, строка 5 уходит из фильтра,
      // а активной остаётся её ячейка. Видна одна строка 2.
      async function hideActive() {
        const data = sample()
        data.rows[3].cells.gender = cell('жен', 'Женский', 'ai', { by: 'DeepSeek' })
        const { user } = await openFile(data)
        await pickFilter(user, 'ИИ')
        await choose(user, 'Пол', 5, 'Мужской')
        expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле'])
        expect(activeCell()).toBeNull()
        return { user }
      }

      it('tabIndex 0 — у первой видимой ячейки; Esc и Delete — от ячейки с фокусом, значение скрытой активной на месте; Enter открывает окошко ячейки с фокусом', async () => {
        const { user } = await hideActive()
        expect(cellButtons().filter((button) => button.tabIndex === 0)).toEqual([cellButton('Торговая марка', 2)])
        // Фокус Tab'ом придёт на неё (единственная ячейка с tabIndex 0).
        cellButton('Торговая марка', 2).focus()

        await user.keyboard('{Escape}')
        expect(selected()).toEqual(['Торговая марка, строка 1'])

        await user.keyboard('{Delete}')
        expect(tableCell(2, 'Торговая марка')).toBe('выберите')

        await user.keyboard('{Enter}')
        expectOpen('Торговая марка', 2)
        await user.keyboard('{Escape}')

        await pickFilter(user, 'Все')
        expect(tableCell(5, 'Пол')).toBe('Мужской')
      })

      it('стрелки — от ячейки с фокусом: ↓ (ниже видимых строк нет) — ничего, → — соседний столбец той же строки, фильтр не сброшен', async () => {
        const { user } = await hideActive()
        cellButton('Торговая марка', 2).focus()

        await user.keyboard('{ArrowDown}')
        expect(activeCell()).toBeNull()

        await user.keyboard('{ArrowRight}')
        expect(activeCell()).toBe('Материал верха, строка 1')
        expect(document.activeElement).toBe(cellButton('Материал верха', 2))
        expect(moreButton().textContent).toBe('ИИ')
        expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле'])
      })
    })

    it('выделение — только по видимым строкам: строка ушла из «Вопросы» после ответа — её ячейка не выделена и после снятия фильтра', async () => {
      const { user } = await openFile()
      await pickFilter(user, 'Вопросы')
      await user.click(cellButton('Пол', 4))
      fireEvent.keyDown(cellButton('Пол', 4), { key: ' ', code: 'Space', ctrlKey: true })
      expect(selected()).toEqual(['Пол, строка 1', 'Пол, строка 2', 'Пол, строка 3'])

      // Enter не сбрасывает выделение; ответ «Ячейка» — у строки 4 вопросов больше нет.
      await user.keyboard('{Enter}')
      const popup = dialog('Пол')
      await user.click(scopeRadio(popup, 'Ячейка'))
      await user.click(within(popup).getByRole('option', { name: 'Женский' }))

      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле', 'Строка 3 в файле'])
      expect(selected()).not.toContain('Пол, строка 3')
      await user.keyboard('{Escape}')
      await pickFilter(user, 'Все')
      expect(tableTd(4, 'Пол').getAttribute('aria-selected')).toBe('false')
    })

    it('выделены две, одна строка ушла из фильтра (отмена) — Delete на оставшейся видимой выделенной срабатывает', async () => {
      const { user } = await openFile()
      // Марка строки 5 очищена — вопрос, строка 5 видна под «Вопросы».
      await user.click(cellButton('Торговая марка', 5))
      await user.keyboard('{Delete}')
      await pickFilter(user, 'Вопросы')
      await ctrlClick(user, cellButton('Торговая марка', 4))
      expect(selected()).toEqual(['Торговая марка, строка 3', 'Торговая марка, строка 4'])

      // Отмена очистки: строка 5 снова без вопросов и уходит из фильтра, выделение по видимым — одна ячейка.
      await user.keyboard('{Control>}z{/Control}')
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле', 'Строка 3 в файле', 'Строка 4 в файле'])
      expect(selected()).toEqual(['Торговая марка, строка 3'])

      await user.keyboard('{Delete}')
      expect(tableCell(4, 'Торговая марка')).toBe('выберите')
      await pickFilter(user, 'Все')
      expect(tableCell(5, 'Торговая марка')).toBe('Adidas')
    })

    it('Delete в поле сайта — пустая ячейка становится вопросом, решений больше; один Ctrl+Z возвращает значение и статус', async () => {
      const { user } = await openFile()
      expect(answerButton()?.textContent).toBe('Отвечать на вопросы · 3')
      expect(within(statusBar()).getByText('Осталось 3 решения')).toBeTruthy()

      await user.click(cellButton('Пол', 5))
      await user.keyboard('{Delete}')

      expect(tableCell(5, 'Пол')).toBe('выберите')
      expect(statusClass(tableTd(5, 'Пол'))).toBe('mk-ask')
      expect(answerButton()?.textContent).toBe('Отвечать на вопросы · 4')
      expect(within(statusBar()).getByText('Осталось 4 решения')).toBeTruthy()

      await user.keyboard('{Control>}z{/Control}')
      expect(tableCell(5, 'Пол')).toBe('Женский')
      expect(statusClass(tableTd(5, 'Пол'))).toBe('')
      expect(answerButton()?.textContent).toBe('Отвечать на вопросы · 3')
      expect((screen.getByRole('button', { name: 'Отменить правку' }) as HTMLButtonElement).disabled).toBe(true)

      // Текстовое поле — «укажите».
      await user.click(cellButton('Размеры', 5))
      await user.keyboard('{Delete}')
      expect(tableCell(5, 'Размеры')).toBe('укажите')
      expect(statusClass(tableTd(5, 'Размеры'))).toBe('mk-ask')
    })

    it('Delete по пустой ячейке ничего не делает: ни вопрос, ни пустая без вопроса не меняются, истории нет', async () => {
      const { user } = await openFile(counts())
      const undo = () => screen.getByRole('button', { name: 'Отменить правку' }) as HTMLButtonElement
      const total = () => cellButton('Итого пар', 2).closest('td') as HTMLElement

      await user.click(cellButton('Итого пар', 2))
      await user.keyboard('{Delete}')
      expect(total().textContent).toBe('—')
      expect(statusClass(total())).toBe('')

      await user.click(cellButton('Количество пар в одной коробке', 2))
      await user.keyboard('{Delete}')
      expect(undo().disabled).toBe(true)
    })

    it('Esc в два шага: окошко открыто при нескольких выделенных — первый Esc закрывает окошко (выделение остаётся), второй сжимает выделение до активной', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Материал верха', 2))
      await user.keyboard('{Shift>}{ArrowDown}{ArrowDown}{/Shift}')
      await user.keyboard('{Enter}')
      expectOpen('Материал верха', 4)

      await user.keyboard('{Escape}')
      noDialog()
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2', 'Материал верха, строка 3'])

      await user.keyboard('{Escape}')
      expect(selected()).toEqual(['Материал верха, строка 3'])
      expect(activeCell()).toBe('Материал верха, строка 3')
    })

    it('⌘+щелчок — как Ctrl: добавить или убрать ячейку, окошко не открывает', async () => {
      const { user } = await openFile()
      const metaClick = (el: HTMLElement) => user.keyboard('{Meta>}').then(() => user.click(el)).then(() => user.keyboard('{/Meta}'))
      await user.click(cellButton('Торговая марка', 2))
      await metaClick(cellButton('Торговая марка', 4))
      expect(selected()).toEqual(['Торговая марка, строка 1', 'Торговая марка, строка 3'])
      noDialog()

      await metaClick(cellButton('Торговая марка', 2))
      expect(selected()).toEqual(['Торговая марка, строка 3'])
      await metaClick(cellButton('Торговая марка', 4))
      noDialog()
    })

    describe('F8 при фокусе в другом поповере — ничего', () => {
      const remark: MarkingRemark = { rows: [5], field: 'upper', text: 'В файле «иск. кожа», значение не из списка' }

      it('меню «Ещё»: окошко ячейки не открывается, меню открыто', async () => {
        const { user } = await openFile()
        await user.click(moreButton())
        moreItem('ИИ').focus()

        await user.keyboard('{F8}')

        expect(document.querySelector('.mk-pop-cell')).toBeNull()
        expect(moreMenu()).not.toBeNull()
      })

      it('окошко группы замечания («Изменить ▾»): окошко ячейки не открывается, окошко группы открыто', async () => {
        const { user } = await openFile(sample({ check: { remarks: [remark], checked: 3, ai: { used: [], error: '' } } }))
        await user.click(otherButton(remarkGroup('Строка 4 · Материал верха')))
        const pop = dialog('Материал верха')
        expect(pop.contains(document.activeElement)).toBe(true)

        await user.keyboard('{F8}')

        expect(document.querySelector('.mk-pop-cell')).toBeNull()
        expect(dialog('Материал верха')).toBe(pop)
      })
    })

    it('превью фото и значок замечания в ячейке — вне порядка Tab (tabIndex -1)', async () => {
      photos.mockResolvedValue({ 3: 'data:image/jpeg;base64,AAAA' })
      await openFile(sample({ check: { remarks: [{ rows: [5], field: 'upper', text: 'Не из списка' }], checked: 3, ai: { used: [], error: '' } } }))

      expect((await screen.findByRole('button', { name: 'Фото строки 2' })).tabIndex).toBe(-1)
      expect(screen.getByRole('button', { name: 'Замечание проверки: Материал верха, строка 4' }).tabIndex).toBe(-1)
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

    it('кнопки «отменить» и «вернуть» — значки в панели инструментов слева от фильтра строк, с подсказками клавиш; при открытии файла обе недоступны', async () => {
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
      expect(tabsRow.compareDocumentPosition(undoButton()) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
      expect(tabsRow.compareDocumentPosition(redoButton()) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
      expect(enabled()).toEqual([false, false])
    })

    it('правка одной ячейки: отмена возвращает значение и итог, повтор — правку', async () => {
      const { user } = await openFile()

      await typeSizes(user, 2, '37')
      expect(sizes()).toEqual(['37', '36--41', '40', '38'])
      expect(enabled()).toEqual([true, false])

      await user.click(undoButton())
      expect(sizes()).toEqual(['36-40', '36--41', '40', '38'])
      expect(statusClass(tableTd(2, 'Размеры'))).toBe('')
      expect(tabs()).toBe(initialSummary)
      expect(enabled()).toEqual([false, true])

      await user.click(redoButton())
      expect(sizes()).toEqual(['37', '36--41', '40', '38'])
      expect(statusClass(tableTd(2, 'Размеры'))).toBe('mk-fixed')
      expect(tabs()).toBe('Все 4 · Вопросы 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · Замечания 0')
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
      expect(statusClass(tableTd(2, 'Материал верха'))).toBe('mk-fixed')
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
      expect(statusClass(tableTd(2, 'Итого пар'))).toBe('')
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
      const block = remarksRegion()
      await pickRemark(user, 'Строка 2 · Пол · по фото', 'Пол', 'Мужской')
      expect(within(block).getAllByRole('listitem')).toHaveLength(1)

      await user.click(undoButton())

      expect(tableCell(3, 'Пол')).toBe('—')
      const restored = remarksRegion()
      expect(within(restored).getAllByRole('listitem')).toHaveLength(2)
      expect(captions(restored)).toContain('Строка 2 · Пол · по фото')

      await user.click(redoButton())

      expect(tableCell(3, 'Пол')).toBe('Мужской')
      expect(within(remarksRegion()).getAllByRole('listitem')).toHaveLength(1)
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
      await screen.findByRole('grid')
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
    const remarks: MarkingRemark[] = [
      { rows: [3], field: 'gender', text: 'Размеры детские, а пол не указан', suggestion: 'Женский', byPhoto: true },
      { rows: [5], field: 'upper', text: 'В файле «иск. кожа», значение не из списка' },
    ]

    it('с вопросами «Проверить» нет — вместо неё главная «Отвечать на вопросы · N», подсказки «ответьте на N вопросов» нет; без вопросов — «Проверить» доступна и главная', async () => {
      await openFile()
      expect(within(headActions()).queryByRole('button', { name: 'Проверить' })).toBeNull()
      expect(answerButton()?.textContent).toBe('Отвечать на вопросы · 3')
      expect(answerButton()?.classList.contains('secondary')).toBe(false)
      expect(screen.queryByText(/ответьте на/)).toBeNull()
      expect(downloadButton().classList.contains('secondary')).toBe(true)
      cleanup()

      await openFile(answered())
      expect(answerButton()).toBeNull()
      expect(checkButton().disabled).toBe(false)
      expect(checkButton().getAttribute('title')).toBeNull()
      expect(checkButton().getAttribute('aria-describedby')).toBeNull()
      // Без вопросов «Проверить» — главная (primary: без класса secondary), «Скачать Excel» — по-прежнему вторичная.
      expect(checkButton().classList.contains('secondary')).toBe(false)
      expect(downloadButton().classList.contains('secondary')).toBe(true)
    })

    it('«Отвечать на вопросы · N» — N решений, уменьшается после ответа; щелчок — окошко первой ячейки первого решения', async () => {
      const { user } = await openFile()
      // Решения sample(): «иск. кожа» в верхе (строки 2, 3), пустой пол (строки 3, 4), размеры строки 3.
      expect(answerButton()?.textContent).toBe('Отвечать на вопросы · 3')

      await user.click(answerButton() as HTMLElement)
      expectOpen('Материал верха', 2)

      // «Такой же текст»: верх строк 2 и 3 — осталось два решения.
      await user.click(within(dialog('Материал верха')).getByRole('option', { name: 'Текстиль' }))

      expect(answerButton()?.textContent).toBe('Отвечать на вопросы · 2')
      expect(tabCount('Вопросы')).toBe(2)
      await user.keyboard('{Escape}')
      await user.click(answerButton() as HTMLElement)
      expectOpen('Пол', 3)
    })

    it('склонение «решение / решения / решений» и «строки / строк» в строке состояния и во вкладке «Вопросы»', async () => {
      // n строк, в каждой — вопрос размеров со своим текстом: n решений.
      const withAsks = (n: number) => {
        const data = answered()
        const template = data.rows[3]
        data.rows = Array.from({ length: n }, (_, i) => ({
          sourceRow: i + 2,
          cells: { ...template.cells, sizes: cell(`${30 + i}`, `${30 + i}`, 'ask') },
        }))
        return data
      }
      const cases: [number, string, string, string][] = [
        [1, 'Осталось 1 решение', 'Показано 1 из 1 строки', '0 из 1 решения'],
        [2, 'Осталось 2 решения', 'Показано 2 из 2 строк', '0 из 2 решений'],
        [5, 'Осталось 5 решений', 'Показано 5 из 5 строк', '0 из 5 решений'],
        [11, 'Осталось 11 решений', 'Показано 11 из 11 строк', '0 из 11 решений'],
        [21, 'Осталось 21 решение', 'Показано 21 из 21 строки', '0 из 21 решения'],
        [22, 'Осталось 22 решения', 'Показано 22 из 22 строк', '0 из 22 решений'],
      ]
      for (const [n, left, rows, progress] of cases) {
        await openFile(withAsks(n))
        expect(within(statusBar()).getByText(left), String(n)).toBeTruthy()
        expect(within(statusBar()).getByText(rows), String(n)).toBeTruthy()
        expect(sidePanel('Вопросы').querySelector('.mk-side-progress p')?.textContent, String(n)).toBe(progress)
        expect(answerButton()?.textContent).toBe(`Отвечать на вопросы · ${n}`)
        cleanup()
      }

      // Вопросов нет — «Вопросов нет» вместо «Осталось…».
      const none = answered()
      none.rows = none.rows.slice(0, 2)
      await openFile(none)
      expect(within(statusBar()).getByText('Вопросов нет')).toBeTruthy()
      expect(within(statusBar()).queryByText(/^Осталось/)).toBeNull()
      expect(within(statusBar()).getByText('Показано 2 из 2 строк')).toBeTruthy()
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
      const block = await findRemarks()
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

      const block = await findRemarks()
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
      const block = await findRemarks()

      await pickRemark(user, 'Строка 2 · Пол · по фото', 'Пол', 'Мужской')

      expect(tableCell(3, 'Пол')).toBe('Мужской')
      // Строка 4: тот же текст из файла и то же пустое значение, но в замечание не входит — не тронута
      // (вопросов уже нет — пустая ячейка показана прочерком).
      expect(tableCell(4, 'Пол')).toBe('—')
      expect(tableCell(2, 'Пол')).toBe('Мужской')
      expect(tabs()).toBe('Все 4 · Вопросы 0 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · Замечания 1')
      expect(within(block).getAllByRole('listitem')).toHaveLength(1)
      expect(captions(block)).toEqual(['Строка 4 · Материал верха'])
      noDialog()
      expect(saveDecision).not.toHaveBeenCalled()
    })

    it('до проверки нет ни карточки замечаний, ни строки «Замечаний нет» (и при проверке из файла, где ничего не проверено)', async () => {
      await openFile(answered())
      expect(remarksBlock()).toBeNull()
      expect(checkOk()).toBeUndefined()
      expect(within(remarksRegion()).getByText('Проверки ещё не было')).toBeTruthy()
      expect(screen.queryByText('Проверка не выполнена')).toBeNull()
      expect(within(headActions()).getByRole('button', { name: 'Проверить' })).toBeTruthy()
      cleanup()

      await openFile(answered({ check: { remarks: [], checked: 0, ai: { used: [], error: '' } } }))
      expect(remarksBlock()).toBeNull()
      expect(checkOk()).toBeUndefined()
      expect(within(remarksRegion()).getByText('Проверки ещё не было')).toBeTruthy()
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

      const block = remarksRegion()
      expect(within(block).getAllByRole('listitem')).toHaveLength(2)
      expect(captions(block)[0]).toBe('Строка 2 · Пол · по фото')
      expect(checkFile).not.toHaveBeenCalled()
    })

    it('смена листа убирает замечания', async () => {
      checkFile.mockResolvedValue({ remarks, checked: 3, ai: { used: ['first'], error: 'first: тайм-аут' } })
      const { user } = await openFile(answered({ sheets: ['Лист1', 'Лист2'] }))
      await user.click(checkButton())
      await findRemarks()

      changeSheet.mockResolvedValue(answered({ sheets: ['Лист1', 'Лист2'], sheet: 'Лист2' }))
      fireEvent.change(screen.getByRole('combobox', { name: 'Лист' }), { target: { value: 'Лист2' } })
      await screen.findByRole('grid')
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
      await findRemarks()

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
    const GROUPED_TITLE = '2 группы · 3 строки'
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
      expect(tabs()).toBe('Все 4 · Вопросы 0 · Правки человека 0 · ИИ 1 · ИИ заменил 0 · Замечания 3')

      await user.click(within(group('Строка 4 · Материал верха')).getByRole('button', { name: 'Оставить' }))

      expect(captions(remarksRegion())).toEqual(['Строки 2, 3 · Пол · по фото'])
      expect(tableCell(5, 'Материал верха')).toBe('иск. кожа')
      expect(statusClass(tableTd(5, 'Материал верха'))).toBe('')
      // Таблица та же: правок человека нет; строка 5 ушла из «С замечаниями».
      expect(tabs()).toBe('Все 4 · Вопросы 0 · Правки человека 0 · ИИ 1 · ИИ заменил 0 · Замечания 2')
      expect(undoButton().disabled).toBe(false)
      await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1), { timeout: 2000 })
      expect(lastSentRemarks()).toEqual(grouped.slice(0, 3))

      await user.click(undoButton())

      expect(captions(remarksRegion())).toEqual(['Строки 2, 3 · Пол · по фото', 'Строка 4 · Материал верха'])
      expect(tableCell(5, 'Материал верха')).toBe('иск. кожа')
      expect(tabCount('Замечания')).toBe(3)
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
      await pickFilter(user, 'ИИ')
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле'])

      await user.click(within(remarksRegion()).getByRole('button', { name: 'Показать строку 4' }))

      expect(filterRadio('Все').getAttribute('aria-checked')).toBe('true')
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

      expect(statusClass(tableTd(2, 'Пол'))).toBe('mk-ai')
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

    it('фильтр «Замечания» — только строки из замечаний, с исходными номерами', async () => {
      const { user } = await openFile(withCheck([grouped[0], grouped[3]]))

      await pickFilter(user, 'Замечания')

      expect(visibleRows()).toEqual([['Строка 3 в файле', '2'], ['Строка 5 в файле', '4']])
    })

    it('фильтр «Замечания» без проверки — пустая таблица', async () => {
      const { user } = await openFile(answered())

      await pickFilter(user, 'Замечания')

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

      it('«Принять все подсказки» — фокус на первой кнопке вкладки «Замечания» (не на body), хотя группа без подсказки осталась', async () => {
        const { user } = await openFile(withCheck(three))

        await user.click(within(remarksRegion()).getByRole('button', { name: 'Принять все подсказки (2)' }))

        expect(captions(remarksRegion())).toEqual(['Строка 4 · Материал верха'])
        // Кнопки «Принять все» больше нет — первая кнопка вкладки: номер строки оставшейся группы.
        expect(document.activeElement).toBe(within(remarksRegion()).getAllByRole('button')[0])
        expect(document.activeElement?.getAttribute('aria-label')).toBe('Показать строку 4')
      })
    })

    it('заголовок вкладки «Замечания» — «G групп… · R строк…»: G — группы (= число у вкладки), R — строки таблицы с замечаниями (= фильтр «Замечания»)', async () => {
      await openFile(withCheck(grouped))
      expect(remarksTitle()).toBe(GROUPED_TITLE)
      expect(within(remarksRegion()).getByRole('heading', { name: GROUPED_TITLE })).toBeTruthy()
      expect(remarkTabCount()).toBe(2)
      expect(tabCount('Замечания')).toBe(3)
      cleanup()

      await openFile(withCheck([{ rows: [3], field: 'gender', text: 'Пол не указан', suggestion: 'Женский' }]))
      expect(remarksTitle()).toBe('1 группа · 1 строка')
      expect(tabCount('Замечания')).toBe(1)
      cleanup()

      // Пятая строка файла (6) и пять разных значений размеров — пять групп в пяти строках.
      const five = withCheck([2, 3, 4, 5, 6].map((row) => ({ rows: [row], field: 'sizes', text: `Размеры строки ${row}` })))
      five.rows.push({ sourceRow: 6, cells: { ...five.rows[3].cells, sizes: cell('42', '42', 'ok') } })
      await openFile(five)
      expect(captions(remarksRegion())).toHaveLength(5)
      expect(remarksTitle()).toBe('5 групп · 5 строк')
      expect(tabCount('Замечания')).toBe(5)
      cleanup()

      // Строка не из таблицы: замечание о строке 99 — группа есть, строки таблицы нет.
      await openFile(withCheck([grouped[0], { rows: [99], field: 'upper', text: 'Нет такой строки' }]))
      expect(captions(remarksRegion())).toHaveLength(2)
      expect(remarksTitle()).toBe('2 группы · 1 строка')
      expect(tabCount('Замечания')).toBe(1)
    })

    it('заголовок карточки уменьшается после «Принять» и «Оставить»; отмена возвращает', async () => {
      const { user } = await openFile(withCheck(grouped))

      await user.click(within(group('Строки 2, 3 · Пол · по фото')).getByRole('button', { name: 'Принять' }))

      expect(remarksTitle()).toBe('1 группа · 1 строка')
      expect(tabCount('Замечания')).toBe(1)

      await user.click(undoButton())

      expect(remarksTitle()).toBe(GROUPED_TITLE)
      expect(tabCount('Замечания')).toBe(3)

      await user.click(within(group('Строка 4 · Материал верха')).getByRole('button', { name: 'Оставить' }))

      expect(remarksTitle()).toBe('1 группа · 2 строки')
      expect(tabCount('Замечания')).toBe(2)
    })

    it('«Принять все подсказки (N)» — главная кнопка (primary); в шапке страницы главной нет; после нажатия заголовок — оставшиеся группы', async () => {
      const remarks = [...grouped, { rows: [2], field: 'sizes', text: 'Размер с двумя дефисами', suggestion: '36-41' }]
      const { user } = await openFile(withCheck(remarks))
      expect(remarksTitle()).toBe('3 группы · 4 строки')

      const acceptAll = within(remarksRegion()).getByRole('button', { name: 'Принять все подсказки (2)' })
      expect(isPrimary(acceptAll)).toBe(true)
      // Шапка страницы: «Проверить», «Скопировать для сайта», «Скопировать для робота», «Оценить по фото», «Скачать Excel» — все вторичные.
      const head = document.querySelector('.dir-head') as HTMLElement
      const headButtons = within(head).getAllByRole('button')
      expect(headButtons).toHaveLength(5)
      expect(within(head).getByRole('button', { name: 'Проверить' })).toBeTruthy()
      expect(headButtons.filter(isPrimary)).toEqual([])

      await user.click(acceptAll)

      expect(remarksTitle()).toBe('1 группа · 1 строка')
      expect(tabCount('Замечания')).toBe(1)
    })
  })

  describe('каркас экрана: строка fx, боковая панель, строка состояния, шапка', () => {
    const thumb = 'data:image/jpeg;base64,AAAA'
    const fxCell = () => fxBar().querySelector('.mk-fx-cell')?.textContent
    const fxValue = () => fxBar().querySelector('.mk-fx-value')?.textContent
    const fxNotes = () => Array.from(fxBar().querySelectorAll('.mk-fx-source small'), (el) => el.textContent)
    const fxSource = () => fxBar().querySelector('.mk-fx-source .mk-pop-source-text')?.textContent

    it('строка fx: до щелчка — «Выберите ячейку»; после — поле и «строка N», значение, «В файле · строка {в файле}», текст из файла, пояснение; остаётся после закрытия окошка', async () => {
      const { user } = await openFile()
      expect(within(fxBar()).getByText('Выберите ячейку')).toBeTruthy()
      expect(fxBar().querySelector('.mk-fx-cell')).toBeNull()

      await openCell(user, 'Материал верха', 2)

      expect(fxCell()).toBe('Материал верха · строка 1')
      expect(fxValue()).toBe('выберите')
      expect(fxNotes()).toEqual(['В файле · строка 2', 'не узнали материал'])
      expect(fxSource()).toBe('иск. кожа')
      expect(within(fxBar()).queryByText('Выберите ячейку')).toBeNull()
      // То же «что в файле» — и в окошке (без номера строки файла).
      expect(within(dialog('Материал верха')).getByText('иск. кожа')).toBeTruthy()

      await user.keyboard('{Escape}')
      noDialog()
      expect(fxCell()).toBe('Материал верха · строка 1')

      // Строка 4 таблицы (файл — 5): значение и номер строки файла.
      await openCell(user, 'Торговая марка', 5)
      expect(fxCell()).toBe('Торговая марка · строка 4')
      expect(fxValue()).toBe('Adidas')
      expect(fxNotes()).toEqual(['В файле · строка 5'])
      expect(fxSource()).toBe('Adidas')
    })

    it('строка fx: короткое название поля, «Решил ИИ: …» и «ИИ заменил по фото, было: …»; столбец файла (from) — в подписи', async () => {
      const data = counts()
      data.rows[0].cells.boxes = cell('10', '10', 'ok', { from: 'F «Коробок»' })
      data.rows[1].cells.child = cell('', 'Да', 'ai', { by: 'Claude · фото', was: 'Нет' })
      const { user } = await openFile(data)

      await openCell(user, 'Количество коробок', 2)
      expect(fxCell()).toBe('Коробок · строка 1')
      expect(fxValue()).toBe('10')
      // Связанные количества строки — как в окошке.
      expect(fxNotes()).toEqual(['В файле · строка 2 · F «Коробок»', 'Пар в коробке: не указано', 'Итого пар: не указано'])
      await user.keyboard('{Escape}')

      await openCell(user, 'Продукция для детей/подростков', 3)
      expect(fxCell()).toBe('Детская · строка 2')
      expect(fxValue()).toBe('Да')
      expect(within(fxBar()).getByText('Решил ИИ: Claude · фото')).toBeTruthy()
      expect(within(fxBar()).getByText('ИИ заменил по фото, было: Нет')).toBeTruthy()
      // Тот же текст в окошке — второе совпадение на странице.
      expect(screen.getAllByText('ИИ заменил по фото, было: Нет')).toHaveLength(2)
    })

    it('вкладка «Вопросы»: «X из Y решений» и полоса; одинаковый текст с разными значениями — две строки; пустой текст — «(пусто)»', async () => {
      const data = sample()
      // Верх строки 3 — тот же текст («Иск. Кожа»), но уже со значением: другое решение.
      data.rows[1].cells.upper = cell('Иск. Кожа', 'Текстиль', 'ask')
      await openFile(data)
      const panel = sidePanel('Вопросы')

      expect(panel.querySelector('.mk-side-progress p')?.textContent).toBe('0 из 4 решений')
      const bar = within(panel).getByRole('progressbar', { name: 'Решено' })
      expect([bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax')]).toEqual(['0', '4'])
      expect(within(panel).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Материал верха2 текста · 2 ячейки', 'Пол2', 'Размеры1'])
      expect(within(panel).getAllByRole('button').map((button) => button.textContent)).toEqual(['«иск. кожа»1', '«Иск. Кожа»1', '(пусто)2', '«36--41»1'])
    })

    it('вкладка «Вопросы»: после ответа «Такой же текст» решений меньше, X растёт; строка состояния — тоже', async () => {
      const { user } = await openFile()
      const progress = () => sidePanel('Вопросы').querySelector('.mk-side-progress p')?.textContent
      expect(progress()).toBe('0 из 3 решений')
      expect(within(statusBar()).getByText('Осталось 3 решения')).toBeTruthy()

      await choose(user, 'Материал верха', 2, 'Текстиль')

      expect(progress()).toBe('1 из 3 решений')
      expect(within(sidePanel('Вопросы')).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Пол: (пусто), 2 ячейки', 'Размеры: «36--41», 1 ячейка'])
      expect(within(statusBar()).getByText('Осталось 2 решения')).toBeTruthy()
      expect(within(sidePanel('Вопросы')).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('1')
    })

    it('вкладка «Строка»: без активной ячейки — «Выберите ячейку в таблице»; после щелчка — поля строки с подписью, откуда значение, фото открывается', async () => {
      photos.mockResolvedValue({ 4: thumb })
      const { user } = await openFile()
      await screen.findByRole('button', { name: 'Фото строки 3' })
      expect(within(sidePanel('Строка')).getByText('Выберите ячейку в таблице')).toBeTruthy()

      await user.click(cellButton('Размеры', 4))
      await user.keyboard('{Escape}')

      const panel = sidePanel('Строка')
      expect(sideTab('Строка').getAttribute('aria-selected')).toBe('true')
      expect(panel.querySelector('.mk-side-title')?.textContent).toBe('Строка 3 · в файле 4')
      const fields = Array.from(panel.querySelectorAll('dt'), (dt) => {
        const dd = dt.nextElementSibling as HTMLElement
        return [dt.textContent, dd.querySelector('span')?.textContent, dd.querySelector('small')?.textContent, dd.classList.contains('active')]
      })
      // Марка — из файла, верх исправил словарь, пол ждёт ответа, размеры (активная ячейка) — из файла.
      expect(fields).toEqual([
        ['Торговая марка', 'Nike', 'из файла', false],
        ['Материал верха', 'Искусственная кожа', 'словарь', false],
        ['Пол', '—', 'вопрос', false],
        ['Размеры', '40', 'из файла', true],
      ])

      await user.click(within(panel).getByRole('button', { name: 'Открыть фото строки 3' }))
      const lightbox = screen.getByRole('dialog', { name: 'Фотографии товара' })
      expect(within(lightbox).getByRole('img').getAttribute('src')).toBe('/api/marking/files/12/photos/4')
    })

    it('вкладка «Строка»: ИИ, правка человека — свои подписи', async () => {
      const data = sample()
      data.rows[0].cells.sizes = cell('36-40', '36-41', 'fixed', { by: 'человек' })
      const { user } = await openFile(data)

      await user.click(cellButton('Пол', 2))
      await user.keyboard('{Escape}')

      const origins = Array.from(sidePanel('Строка').querySelectorAll('dd small'), (el) => el.textContent)
      expect(origins).toEqual(['из файла', 'вопрос', 'ИИ', 'человек'])
    })

    it('строка состояния: «Показано X из Y строк» меняется с фильтром «Вопросы»; «Осталось N решений»; «Исправлено автоматически: N»', async () => {
      const { user } = await openFile()
      expect(within(statusBar()).getByText('Показано 4 из 4 строк')).toBeTruthy()
      expect(within(statusBar()).getByText('Осталось 3 решения')).toBeTruthy()
      expect(within(statusBar()).getByText('Исправлено автоматически: 1')).toBeTruthy()

      await pickFilter(user, 'Вопросы')
      expect(within(statusBar()).getByText('Показано 3 из 4 строк')).toBeTruthy()

      await pickFilter(user, 'ИИ')
      expect(within(statusBar()).getByText('Показано 1 из 4 строк')).toBeTruthy()
    })

    it('шапка: при вопросах полей сайта — одна главная кнопка «Отвечать на вопросы · N», остальные вторичные; без вопросов — прежняя логика', async () => {
      await openFile()
      // Главные (primary: без класса secondary) — элементами: у кнопок с loadingText в textContent есть и скрытый текст загрузки.
      const primaries = () => within(headActions()).getAllByRole('button').filter((button) => !button.classList.contains('secondary'))
      const head = (name: string) => within(headActions()).getByRole('button', { name })
      expect(primaries()).toEqual([answerButton()])
      expect(answerButton()?.textContent).toBe('Отвечать на вопросы · 3')
      expect(within(headActions()).queryByRole('button', { name: 'Проверить' })).toBeNull()
      expect(within(headActions()).queryByRole('button', { name: 'Скопировать для сайта' })).toBeNull()
      // «Скопировать для робота» — видимо «Для робота».
      expect(within(headActions()).getByRole('button', { name: 'Скопировать для робота' }).textContent).toBe('Для робота')
      cleanup()

      await openFile(answered())
      expect(primaries()).toEqual([head('Проверить')])
      expect(head('Скопировать для сайта')).toBeTruthy()
      cleanup()

      await openFile(answered({ check: { remarks: [], checked: 3, ai: { used: [], error: '' } } }))
      expect(primaries()).toEqual([head('Скопировать для сайта')])
    })

    it('боковая панель: файл с замечаниями открывается на вкладке «Вопросы», у «Замечания» — число групп; после «Проверить» панель сама переходит на «Замечания»', async () => {
      const remark: MarkingRemark = { rows: [5], field: 'upper', text: 'Не из списка' }
      await openFile(answered({ check: { remarks: [remark], checked: 3, ai: { used: [], error: '' } } }))
      expect(sideTab('Вопросы').getAttribute('aria-selected')).toBe('true')
      expect(sideTab('Замечания').getAttribute('aria-selected')).toBe('false')
      expect(remarkTabCount()).toBe(1)
      expect(screen.queryByRole('tabpanel', { name: 'Замечания' })).toBeNull()
      // Карточки замечаний над таблицей нет.
      expect(screen.queryByRole('region', { name: 'Замечания проверки' })).toBeNull()
      expect(screen.queryByText('Не из списка')).toBeNull()
      cleanup()

      checkFile.mockResolvedValue({ remarks: [remark], checked: 3, ai: { used: [], error: '' } })
      const { user } = await openFile(answered())
      expect(remarkTabCount()).toBe(0)
      await user.click(within(headActions()).getByRole('button', { name: 'Проверить' }))

      const panel = await findRemarks()
      expect(sideTab('Замечания').getAttribute('aria-selected')).toBe('true')
      expect(within(panel).getByText('Не из списка')).toBeTruthy()
      expect(remarkTabCount()).toBe(1)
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
      expect(statusClass(tableTd(4, 'Материал верха'))).toBe('')
      expect(tableTd(4, 'Материал верха').title).toBe('Исправлено автоматически')
      expect(statusClass(tableTd(3, 'Торговая марка'))).toBe('')
      expect(tableTd(3, 'Торговая марка').title).toBe('исправлено словарём')
      expect(statusClass(tableTd(5, 'Размеры'))).toBe('')
      expect(tableTd(5, 'Размеры').title).toBe('Исправлено автоматически')
      expect(statusClass(tableTd(2, 'Размеры'))).toBe('mk-fixed')
      expect(tableTd(2, 'Размеры').title).toBe('')
      expect(statusClass(tableTd(4, 'Размеры'))).toBe('mk-fixed')
      // Прочие статусы — как раньше, без title.
      expect(statusClass(tableTd(2, 'Материал верха'))).toBe('mk-ask')
      expect(statusClass(tableTd(2, 'Пол'))).toBe('mk-ai')
      expect(tableTd(2, 'Пол').title).toBe('')
      expect(statusClass(tableTd(5, 'Торговая марка'))).toBe('')
      expect(tableTd(5, 'Торговая марка').title).toBe('')
    })

    it('ответ из прошлых файлов (by «решение») — без mk-fixed, title из note или «Исправлено автоматически»', async () => {
      const data = sample()
      data.rows[0].cells.brand = cell('Nike', 'Adidas', 'fixed', { by: 'решение', note: 'по прошлому решению' })
      data.rows[3].cells.sizes = cell('38', '39', 'fixed', { by: 'решение' })
      await openFile(data)

      expect(statusClass(tableTd(2, 'Торговая марка'))).toBe('')
      expect(tableTd(2, 'Торговая марка').title).toBe('по прошлому решению')
      expect(statusClass(tableTd(5, 'Размеры'))).toBe('')
      expect(tableTd(5, 'Размеры').title).toBe('Исправлено автоматически')
    })

    it('ответ человека в ячейке — зелёная (mk-fixed), без title', async () => {
      const { user } = await openFile()

      await choose(user, 'Материал верха', 4, 'Текстиль')

      expect(statusClass(tableTd(4, 'Материал верха'))).toBe('mk-fixed')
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
    // «Отвечать на вопросы» — с числом решений в подписи («Отвечать на вопросы · 3»).
    const MAIN = ['Отвечать на вопросы', 'Проверить', 'Проверить заново', 'Скопировать для сайта', 'Скачать Excel']
    const headButton = (name: string) => within(headActions()).queryByRole('button', { name: name === 'Отвечать на вопросы' ? /^Отвечать на вопросы · \d+$/ : name })
    const shown = () => MAIN.filter((name) => headButton(name))
    const primary = () => MAIN.filter((name) => { const button = headButton(name); return button !== null && !button.classList.contains('secondary') })
    const check = (remarks: MarkingRemark[], checked = 3) => ({ remarks, checked, ai: { used: [], error: '' } })

    it('есть вопросы — одна главная «Отвечать на вопросы · N», «Проверить» и «Скопировать для сайта» не показываются', async () => {
      await openFile()
      expect(shown()).toEqual(['Отвечать на вопросы', 'Скачать Excel'])
      expect(primary()).toEqual(['Отвечать на вопросы'])
      expect(answerButton()?.textContent).toBe('Отвечать на вопросы · 3')
    })

    it('вопросы есть и замечания есть — главная по-прежнему «Отвечать на вопросы»', async () => {
      await openFile(sample({ check: check([{ rows: [5], field: 'upper', text: 'Не из списка' }]) }))
      expect(shown()).toEqual(['Отвечать на вопросы', 'Скачать Excel'])
      expect(primary()).toEqual(['Отвечать на вопросы'])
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

      await user.click(within(remarksRegion()).getByRole('button', { name: 'Принять все подсказки (1)' }))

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

    it('ответ на последний вопрос — вместо «Отвечать на вопросы» главной становится «Проверить»', async () => {
      const data = answered()
      data.rows[1].cells.sizes.status = 'ask'
      const { user } = await openFile(data)
      expect(primary()).toEqual(['Отвечать на вопросы'])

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

    it('с вопросами кнопки нет (вместо неё «Отвечать на вопросы · N»), буфер не трогается; без вопросов — доступна', async () => {
      await openFile()
      const writeText = vi.fn().mockResolvedValue(undefined)
      stubClipboard(writeText)

      expect(screen.queryByRole('button', { name: 'Скопировать для сайта' })).toBeNull()
      expect(answerButton()).toBeTruthy()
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
      const block = await findRemarks()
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
      await screen.findByRole('grid')
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      return view
    }
    afterEach(() => vi.useRealTimers())

    const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    const settle = () => act(async () => undefined)
    // Правка текстовой ячейки «Размеры»: окошко → новое значение → Enter.
    function typeSizes(sourceRow: number, value: string) {
      openCellSync('Размеры', sourceRow)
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
      openCellSync('ТН ВЭД по размерам', 2)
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

      openCellSync('Количество пар в одной коробке', 2)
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
      openCellSync(title, sourceRow)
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
      expect(tabs()).toBe('Все 4 · Вопросы 4 · Правки человека 0 · ИИ 1 · ИИ заменил 0 · Замечания 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 7')

      saveScoped('Размеры', 4, 'Пустые 2', '   ', 'enter')

      noDialog()
      expect([4, 5].map((row) => tableCell(row, 'Размеры'))).toEqual(['укажите', 'укажите'])
      expect([4, 5].map((row) => statusClass(tableTd(row, 'Размеры')))).toEqual(['mk-ask', 'mk-ask'])
      expect(tabs()).toBe('Все 4 · Вопросы 4 · Правки человека 0 · ИИ 1 · ИИ заменил 0 · Замечания 0')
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
      expect(screen.getByRole('grid')).toBeTruthy()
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
      expect(screen.getByRole('grid')).toBeTruthy()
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
      expect(within(remarksRegion()).getAllByRole('listitem')).toHaveLength(2)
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
      const block = remarksRegion()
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
    await screen.findByRole('grid')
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

  it('вопросы правила не держат «Проверить» и «Скопировать для сайта» («Отвечать на вопросы» нет); вкладка «Вопросы», фильтр и F8 их считают', async () => {
    await openFile(withDocument([rule('Д-1'), rule('Д-1'), rule('Д-1'), cell('', '', 'ask')], answered()))

    expect(answerButton()).toBeNull()
    expect((screen.getByRole('button', { name: 'Проверить' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: 'Скопировать для сайта' }) as HTMLButtonElement).disabled).toBe(false)
    expect(within(sidePanel('Вопросы')).getByRole('button', { name: 'Документ соответствия: нет значения по правилу, 1 ячейка' })).toBeTruthy()
    expect(within(statusBar()).getByText('Осталось 1 решение')).toBeTruthy()
    expect(tabCount('Вопросы')).toBe(1)
    fireEvent.keyDown(document.body, { key: 'F8', code: 'F8' })
    expect(dialog('Документ соответствия')).toBeTruthy()
  })

  it('«Отвечать на вопросы» появляется только из-за вопросов полей сайта; N в подписи — все решения, включая правило', async () => {
    // sample(): 3 решения полей сайта в строках 2–4; вопрос правила (без пояснения) — в строке 5, ещё одно решение.
    await openFile(withDocument([rule('Д-1'), rule('Д-1'), rule('Д-1'), cell('', '', 'ask')]))

    expect(answerButton()?.textContent).toBe('Отвечать на вопросы · 4')
    expect(screen.queryByRole('button', { name: 'Проверить' })).toBeNull()
    expect(tabCount('Вопросы')).toBe(4)
  })

  it('Delete в поле правила — пустая правка человека, не вопрос', async () => {
    const { user } = await openFile(withDocument([rule('Д-1'), rule('Д-1'), rule('Д-1'), rule('Д-1')], answered()))
    expect(within(statusBar()).getByText('Вопросов нет')).toBeTruthy()

    await user.click(cellButton('Документ соответствия', 2))
    await user.keyboard('{Delete}')

    expect(tableCell(2, 'Документ')).toBe('—')
    expect(statusClass(tableTd(2, 'Документ'))).toBe('mk-fixed mk-rule')
    expect(within(statusBar()).getByText('Вопросов нет')).toBeTruthy()
    expect(tabCount('Вопросы')).toBe(0)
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
