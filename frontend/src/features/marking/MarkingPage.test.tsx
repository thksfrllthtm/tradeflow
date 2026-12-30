// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MockInstance, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmProvider } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { iconPaths } from '@/shared/components/icons'
import { savedAtText } from '@/shared/lib/dates'
import { mayLeave, navigate } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { CodePath, MarkingCell, MarkingCheck, MarkingFile, MarkingRemark, MarkingRow, markingApi } from './markingApi'
import { MarkingPage } from './MarkingPage'
import { SendError, Shipment, ShipmentItem, shipmentsApi } from './shipmentsApi'
import { ClientShipment, clientShipmentsApi } from './clientShipmentsApi'
import { CargoStockRow, importerShipmentsApi } from './importerShipmentsApi'
import { ImporterStockRow, importerStockApi } from './importerStockApi'
import { dateTimeText } from './stock/stockModel'

// Сеть подменена; шапка с курсами валют не нужна — заглушка.
vi.mock('./markingApi', () => ({ markingApi: {
  file: vi.fn(), saveFile: vi.fn(), changeSheet: vi.fn(), checkFile: vi.fn(),
  photos: vi.fn(), photoUrl: vi.fn(), photoKinds: vi.fn(), photoNames: vi.fn(), applyRules: vi.fn(), submitFile: vi.fn(), returnFile: vi.fn(),
  takeFile: vi.fn(), releaseFile: vi.fn(), withdrawFile: vi.fn(), setStages: vi.fn(), marks: vi.fn(), setApplied: vi.fn(), setAppliedRows: vi.fn(), rowCodesUrl: vi.fn(), codesUrl: vi.fn(),
  addOption: vi.fn(), renameOption: vi.fn(), deleteOption: vi.fn(), clients: vi.fn(), setClient: vi.fn(),
  askRowEdit: vi.fn(), cancelRowEdit: vi.fn(), decideRowEdit: vi.fn(), addRow: vi.fn(), askRows: vi.fn(), cancelRows: vi.fn(), decideRows: vi.fn(), uploadRowPhoto: vi.fn(),
} }))
// Сеть подменена; waybillUrl — настоящий.
vi.mock('./shipmentsApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./shipmentsApi')>()
  return { ...actual, shipmentsApi: { cargos: vi.fn(), send: vi.fn(), sendDirect: vi.fn(), addItems: vi.fn(), recall: vi.fn(), byKey: vi.fn(), shipments: vi.fn(), fileShipments: vi.fn(), accept: vi.fn(), undo: vi.fn(), boxes: vi.fn(), reject: vi.fn(), waybillUrl: actual.shipmentsApi.waybillUrl } }
})
// Склад логиста и передачи импортёру — сеть подменена.
vi.mock('./importerShipmentsApi', () => ({ importerShipmentsApi: { stock: vi.fn(), importers: vi.fn(), send: vi.fn(), recall: vi.fn(), byKey: vi.fn() } }))
// Коды импортёра и его накладные клиенту — сеть подменена (по умолчанию пусто).
vi.mock('./importerStockApi', () => ({ importerStockApi: { stock: vi.fn(), circulate: vi.fn(), circulateByKey: vi.fn(), handOver: vi.fn(), handOverByKey: vi.fn() } }))
vi.mock('./clientShipmentsApi', () => ({ clientShipmentsApi: { shipments: vi.fn(), recall: vi.fn() } }))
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
    id: 12, check: null, hasSource: true, photoKinds: true, rulesApplied: true, sent: false, createdBy: 7, returnedAt: null, clientOrder: false, marksOpenedAt: null, importerActs: false, createdByName: 'Alina', clientId: null, clientName: '', createdAt: '2026-11-28T10:00:00Z', updatedAt: '2026-11-28T10:00:00Z',
    importerId: null, importerName: '', free: false, codePath: {}, rowsAsked: 0, rowsNote: '',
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
const saveFile = vi.mocked(markingApi.saveFile)
const changeSheet = vi.mocked(markingApi.changeSheet)
const photoKinds = vi.mocked(markingApi.photoKinds)
const checkFile = vi.mocked(markingApi.checkFile)
const photos = vi.mocked(markingApi.photos)
const photoUrl = vi.mocked(markingApi.photoUrl)
const submitFile = vi.mocked(markingApi.submitFile)
const returnFile = vi.mocked(markingApi.returnFile)
const takeFile = vi.mocked(markingApi.takeFile)
const releaseFile = vi.mocked(markingApi.releaseFile)
const setStages = vi.mocked(markingApi.setStages)
const marks = vi.mocked(markingApi.marks)
const setApplied = vi.mocked(markingApi.setApplied)
const rowCodesUrl = vi.mocked(markingApi.rowCodesUrl)
const setAppliedRows = vi.mocked(markingApi.setAppliedRows)
const codesUrl = vi.mocked(markingApi.codesUrl)
const cargos = vi.mocked(shipmentsApi.cargos)
const send = vi.mocked(shipmentsApi.send)
const addItems = vi.mocked(shipmentsApi.addItems)
const recall = vi.mocked(shipmentsApi.recall)
const byKey = vi.mocked(shipmentsApi.byKey)
const shipments = vi.mocked(shipmentsApi.shipments)
const fileShipments = vi.mocked(shipmentsApi.fileShipments)

beforeEach(() => {
  vi.resetAllMocks()
  saveFile.mockResolvedValue(undefined)
  submitFile.mockResolvedValue(undefined)
  returnFile.mockResolvedValue(undefined)
  takeFile.mockResolvedValue(undefined)
  releaseFile.mockResolvedValue(undefined)
  photos.mockResolvedValue({})
  photoUrl.mockImplementation((id, row) => `/api/marking/files/${id}/photos/${row}`)
  rowCodesUrl.mockImplementation((id, row) => `/api/marking/files/${id}/rows/${row}/codes.xlsx`)
  codesUrl.mockImplementation((id, rows) => `/api/marking/files/${id}/codes.xlsx?rows=${rows.join(',')}`)
  shipments.mockResolvedValue([])
  fileShipments.mockResolvedValue([])
  vi.mocked(importerStockApi.stock).mockResolvedValue([])
  vi.mocked(clientShipmentsApi.shipments).mockResolvedValue([])
  // Смена листа спрашивает подтверждение (useConfirm без ConfirmProvider — window.confirm): по умолчанию «да».
  confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
})
afterEach(() => {
  cleanup()
  confirmSpy.mockRestore()
})
let confirmSpy: MockInstance<(message?: string) => boolean>

type Ev = ReturnType<typeof userEvent.setup>

// Меню «⋯» в шапке файла (кнопка «Ещё действия»): «Оценить по фото», «Проверить», «Отправить на модерацию», черта,
// «Вернуть … на доработку» (отправленный заказ) — кроме пункта главной кнопки; пунктов нет — нет и меню. Под названием пункта может быть причина (тихий текст, <small>).
const moreButton = () => screen.getByRole('button', { name: 'Ещё действия' })
const moreMenu = () => screen.queryByRole('menu', { name: 'Ещё действия' })
// Открыть меню щелчком без указателя (уже открыто — ничего).
function openMore() {
  if (!moreMenu()) fireEvent.click(moreButton())
  return moreMenu() as HTMLElement
}
const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// Пункт меню по началу подписи (за названием — причина); меню открывается, если закрыто. queryMoreItem: нет пункта — null.
const queryMoreItem = (name: string) => within(openMore()).queryByRole('menuitem', { name: new RegExp(`^${escapeRe(name)}`) }) as HTMLButtonElement | null
const moreItem = (name: string) => within(openMore()).getByRole('menuitem', { name: new RegExp(`^${escapeRe(name)}`) }) as HTMLButtonElement
// Прочитать меню и закрыть его, если было закрыто (щелчок без указателя по «⋯»).
function peekMore<T>(read: () => T): T {
  const closed = !moreMenu()
  try { return read() } finally { if (closed && moreMenu()) fireEvent.click(moreButton()) }
}
// Названия пунктов меню по порядку (без причины).
const moreLabels = () => peekMore(() => within(openMore()).getAllByRole('menuitem')
  .map((item) => item.querySelector('.mk-more-text')?.firstChild?.textContent ?? item.textContent))
// Причина под названием пункта; нет — null.
const moreNote = (name: string) => peekMore(() => moreItem(name).querySelector('small')?.textContent ?? null)
// Действие из меню «⋯»: открыть меню и нажать пункт.
const moreAction = (user: Ev, name: string) => user.click(moreItem(name))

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
// То же только в эту ячейку, явно: перед выбором в переключателе «Куда заполнить» — «Эта ячейка».
async function chooseOne(user: Ev, title: string, sourceRow: number, option: string) {
  const popup = await openCell(user, title, sourceRow)
  await thisCell(user)
  await user.click(within(popup).getByRole('option', { name: option }))
}
// Состав карточки передачи (вкладка «Передачи»), по строке таблицы: «товар · артикул [· статус строки] · размеры · кодов»;
// пояснение строки — следующей строкой таблицы, как есть.
const transferLines = (card: HTMLElement) => [...card.querySelectorAll('.mk-transfer-items tbody tr')]
  .map((tr) => [...tr.querySelectorAll('th > *, td')].map((cell) => cell.textContent).join(' · '))
// Боковая панель: вкладки «Вопросы», «Строка», «Замечания» (у владельца заказа с кодами — ещё «Передачи»; Segmented,
// role tablist) и тело выбранной (tabpanel).
type SideTab = 'Вопросы' | 'Строка' | 'Замечания' | 'Передачи'
const sideTab = (name: SideTab) => within(screen.getByRole('tablist', { name: 'Боковая панель' })).getByRole('tab', { name: new RegExp(`^${name}`) })
// Тело вкладки; выбрана другая — сначала переключить (щелчок без указателя: открытые окошки не закрываются, фокус не уходит).
// Панель свёрнута (у заказа с кодами без вопросов и замечаний — сама) — открыть вкладкой полосы.
function sidePanel(name: SideTab) {
  const rail = screen.queryByRole('button', { name: new RegExp(`^Показать панель: ${name}`) })
  if (rail) fireEvent.click(rail)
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
// Правая часть шапки файла: «Отменить»/«Вернуть», «⋯» и главная кнопка этапа.
const headActions = () => document.querySelector('.mk-head-actions') as HTMLElement
// Главная кнопка этапа (не IconButton): «Ответить на N» / «Проверить» / после чистой проверки — «Отправить на модерацию»
// (клиенту) или SEND (остальным); нет — null. «Скопировать для сайта» рядом с SEND — не главная.
const mainButton = () => within(headActions()).queryAllByRole('button').find((button) => !button.classList.contains('icon-button') && button.textContent !== 'Скопировать для сайта') ?? null
// Главная не клиенту после чистой проверки — выдаёт коды всем строкам (setStage).
const SEND = 'Отправить на получение маркировки'
const sendButton = () => within(headActions()).queryByRole('button', { name: SEND }) as HTMLButtonElement | null
// Путь файла в шапке — кружки: «Вопросы», «Проверка» (кнопки, пока там есть дела), дальше клиенту «На модерацию», сотруднику
// «Наименование» и «По правилу» (не кнопки); у заказа с кодами — «Подготовка», «Коды получены», «Нанесение», «Отправка …».
// Полное имя остановки «Название[, подпись] — текущий шаг / пройдено / впереди»: у кнопки aria-label, иначе скрытый текст .sr-only.
type Stop = 'Вопросы' | 'Проверка' | 'На модерацию' | 'Наименование' | 'По правилу'
const path = () => screen.getByRole('navigation', { name: 'Путь файла' })
const pathSteps = () => [...path().querySelectorAll<HTMLElement>('.mk-path-step')]
// Название остановки — подсказка кружка «Название[ · подпись]».
const pathTitle = (stop: HTMLElement) => stop.getAttribute('data-tip')?.split(' · ')[0] as Stop
const pathStop = (name: Stop) => pathSteps().find((stop) => pathTitle(stop) === name) as HTMLElement
const pathStopName = (stop: HTMLElement) => stop.getAttribute('aria-label') ?? stop.querySelector('.sr-only')?.textContent ?? ''
// Полные имена остановок по порядку и видимая подпись после кружков («Нанесение · 1 из 4 строк», всё пройдено — итог).
const pathNames = () => pathSteps().map(pathStopName)
const pathNow = () => path().querySelector('.mk-path-now')?.textContent
const pathState = (name: Stop) => pathStopName(pathStop(name)).replace(/^.* — /, '')
// Состояния всех остановок одной строкой: «Вопросы: текущий шаг · Проверка: впереди · На модерацию: впереди».
const pathStates = () => pathSteps()
  .map(pathTitle).map((name) => `${name}: ${pathState(name)}`).join(' · ')
// Нерешённых решений по «Сделано X из Y · осталось N» во вкладке «Вопросы» (N = Y − X); вкладки или вопросов нет — 0.
const asksLeft = () => {
  const m = document.querySelector('.mk-side-progress p')?.textContent?.match(/^Сделано (\d+) из (\d+) · осталось (\d+)$/)
  if (m) expect(Number(m[3])).toBe(Number(m[2]) - Number(m[1]))
  return m ? Number(m[3]) : 0
}
// Подпись «Проверки» («N замечаний») — в имени остановки; замечаний нет или не проверяли — null.
const pathCheckNote = () => /^Проверка, (.*) — /.exec(pathStopName(pathStop('Проверка')))?.[1] ?? null
// Действие этапа: главная кнопка шапки с этим названием, иначе пункт меню «⋯» (меню открывается).
const stageAction = (name: string) => (within(headActions()).queryByRole('button', { name }) as HTMLButtonElement | null) ?? moreItem(name)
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

// Владелец sample() по умолчанию — администратор: у клиента и поставщика это их собственный заказ (чужой — createdBy явно).
const ownedBy = (result: MarkingFile, actor: User): MarkingFile =>
  (actor.role === 'client' || actor.role === 'supplier') && result.createdBy === admin.id ? { ...result, createdBy: actor.id } : result

// Страница файла 12: сервер отдаёт result, таблица показана; actor — кто открыл (по умолчанию администратор).
async function openFile(result = sample(), actor: User = admin) {
  file.mockResolvedValue(ownedBy(result, actor))
  const user = userEvent.setup()
  render(<MarkingPage user={actor} fileId={12} onLogout={() => undefined} />)
  await screen.findByRole('grid')
  return { user }
}

// Кнопка столбцов в нижней строке: «Столбцы: N с вопросами из M» (набор) / «Столбцы: все M»; щелчок переключает.
// При N = M (или вопросов не было) её нет — null.
const colsSwitch = () => screen.queryByRole('button', { name: /^Столбцы: / })
const colsText = () => colsSwitch()?.textContent ?? null
const allColsOn = () => Boolean(colsText()?.startsWith('Столбцы: все'))
// Вопросы в скрытых столбцах — подсказка кнопки столбцов («в скрытых столбцах 1 вопрос»); нет — null.
const hiddenAsksTip = () => colsSwitch()?.getAttribute('data-tip') ?? null
// Показать все столбцы (по умолчанию уже все). Щелчок без указателя; уже все — ничего.
const allColumns = () => { if (!allColsOn()) fireEvent.click(colsSwitch() as HTMLElement) }
// Обратно к набору «С вопросами»; уже набор — ничего.
const askColumns = () => { if (allColsOn()) fireEvent.click(colsSwitch() as HTMLElement) }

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
// Ячейка, окошко которой открыто сейчас.
const expectOpen = (title: string, sourceRow: number) => {
  expect(dialog(title)).toBeTruthy()
  expect(cellButton(title, sourceRow).getAttribute('aria-expanded')).toBe('true')
}
// Ячейка — «{поле}, строка N» (N — номер строки таблицы) по подписи её кнопки; выделенные (aria-selected) и активная.
const nameOf = (td: Element) => (td.querySelector('.mk-cell')?.getAttribute('aria-label') ?? '').replace(/:.*$/, '')
const grid = () => screen.getByRole('grid', { name: 'Строки файла' })
const selected = () => Array.from(grid().querySelectorAll('td[aria-selected="true"]'), nameOf)
const activeCell = () => { const td = grid().querySelector('td.mk-active'); return td ? nameOf(td) : null }
// Окошко, открытое сейчас (одно на страницу).
const openDialog = () => screen.getByRole('dialog')
// Ctrl+Enter — в окошке то же, что Enter (в таблице ничего не делает).
const ctrlEnter = (user: Ev) => user.keyboard('{Control>}{Enter}{/Control}')
// Решение во вкладке «Вопросы» по подписи кнопки («Материал верха: «иск. кожа», 2 ячейки»): фильтр столбца на его
// текст, выделены все его ячейки, окошко первой открыто — его и возвращает.
async function openDecision(user: Ev, name: string | RegExp) {
  await user.click(within(sidePanel('Вопросы')).getByRole('button', { name }))
  return openDialog()
}
// Решение целиком: открыть и выбрать пункт — заполняются все выделенные ячейки решения.
async function fillDecision(user: Ev, name: string | RegExp, option: string) {
  const popup = await openDecision(user, name)
  await user.click(within(popup).getByRole('option', { name: option }))
}
// После заполнения открыто окошко следующего решения под его фильтром столбца — закрыть окошко и снять фильтр.
async function backToTable(user: Ev) {
  if (screen.queryByRole('dialog')) await user.keyboard('{Escape}')
  const clear = screen.queryByRole('button', { name: 'Снять фильтр столбца' })
  if (clear) await user.click(clear)
}
// Выделить ячейки столбца title в строках файла rows: щелчок по первой, Ctrl+щелчок по остальным (активная — последняя).
async function selectCells(user: Ev, title: string, rows: number[]) {
  await user.click(cellButton(title, rows[0]))
  for (const row of rows.slice(1)) {
    await user.keyboard('{Control>}')
    await user.click(cellButton(title, row))
    await user.keyboard('{/Control}')
  }
}
// Весь столбец по видимым строкам: щелчок по ячейке строки sourceRow (она активная) и Ctrl+Пробел.
async function selectColumn(user: Ev, title: string, sourceRow: number) {
  await user.click(cellButton(title, sourceRow))
  fireEvent.keyDown(cellButton(title, sourceRow), { key: ' ', code: 'Space', ctrlKey: true })
}
// Заполнить выделенное: окошко активной (Enter) и щелчок по пункту списка.
async function fillSelected(user: Ev, option: string) {
  await user.keyboard('{Enter}')
  await user.click(within(openDialog()).getByRole('option', { name: option }))
}
// То же для текстового поля: окошко активной, текст в поле, Enter.
async function fillSelectedText(user: Ev, value: string) {
  await user.keyboard('{Enter}')
  const input = within(openDialog()).getByRole('textbox')
  await user.clear(input)
  await user.type(input, `${value}{Enter}`)
}
// Низ окошка ячейки: переключатель «Куда заполнить» (radiogroup) — «Эта ячейка», «С таким текстом · N», «Весь столбец · N»
// (нет — null); выбранный вариант (ни один — null); строка «Выбор заполнит N ячеек» (нет — null).
const whereGroup = () => document.querySelector<HTMLElement>('.mk-pop-cell [role="radiogroup"][aria-label="Куда заполнить"]')
const whereOptions = () => { const group = whereGroup(); return group ? within(group).getAllByRole('radio').map((radio) => radio.textContent) : null }
const whereOn = () => { const group = whereGroup(); return group ? within(group).getAllByRole('radio').find((radio) => radio.getAttribute('aria-checked') === 'true')?.textContent ?? null : null }
// Вариант по началу названия («Эта ячейка», «С таким текстом», «Весь столбец»).
const whereRadio = (start: string) => within(whereGroup() as HTMLElement).getByRole('radio', { name: new RegExp(`^${escapeRe(start)}`) })
const pickWhere = (user: Ev, start: string) => user.click(whereRadio(start))
const pickWhereSync = (start: string) => fireEvent.click(whereRadio(start))
// Ответ одной ячейке: выбрать «Эта ячейка» явно — чтобы тест не зависел от начального варианта (окошко и так открывается
// на нём; переключателя нет — ячейка и так одна). Начальный вариант проверяют тесты с whereOn() сразу после открытия.
const thisCell = async (user: Ev) => { if (whereGroup()) await pickWhere(user, 'Эта ') }
const thisCellSync = () => { if (whereGroup()) pickWhereSync('Эта ') }
const popNote = () => document.querySelector('.mk-pop-cell .mk-pop-note')?.textContent ?? null
// Кнопок «Заполнить…» в окошке нет.
const noFillButton = () => expect(screen.queryByRole('button', { name: /^Заполнить/ })).toBeNull()
// Чип фильтра столбца в нижней строке (текст без крестика); нет — null.
const filterChip = () => document.querySelector('.mk-filter-chip')?.textContent ?? null
// Все чипы фильтров столбцов по порядку (фильтры окошек складываются).
const filterChips = () => Array.from(document.querySelectorAll('.mk-filter-chip'), (chip) => chip.textContent)
// Окошко фильтра столбца: кнопка «Фильтр: {полное название}» в заголовке, диалог «Фильтр: …» (портал в <body>).
// Кнопка столбца с фильтром подписана «Фильтр: … (включён)» — находим обе; filterOn — включён ли.
const filterButton = (title: string) => within(screen.getByRole('grid'))
  .getByRole('button', { name: new RegExp(`^Фильтр: ${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( \\(включён\\))?$`) })
const filterOn = (title: string) => filterButton(title).getAttribute('aria-label')?.endsWith(' (включён)')
const filterDialog = () => screen.getByRole('dialog', { name: /^Фильтр: / })
async function openFilter(user: Ev, title: string) {
  await user.click(filterButton(title))
  return screen.getByRole('dialog', { name: `Фильтр: ${title}` })
}
// Фильтр по тексту файла: новое окошко открывается на «Значение в таблице», уже стоящий фильтр — в своём режиме.
const bySource = (user: Ev) => user.click(within(filterDialog()).getByRole('radio', { name: 'Текст в файле' }))
const onlyAsksBox = () => within(filterDialog()).getByRole('checkbox', { name: /^Только вопросы · \d+$/ }) as HTMLInputElement
const selectAllBox = () => within(filterDialog()).getByRole('checkbox', { name: '(Выделить все)' }) as HTMLInputElement
// Значения списка: «☑ «текст» (пометка) число» — отметка, текст (пустой — «(пусто)»), сколько решено, число справа.
const valueLabels = () => Array.from(filterDialog().querySelectorAll('.mk-filter-list label'))
  .filter((label) => label.querySelector('.mk-filter-text'))
const filterItems = () => valueLabels().map((label) => {
  const box = label.querySelector('input') as HTMLInputElement
  const note = label.querySelector('small')?.textContent
  return `${box.checked ? '☑' : '☐'} ${label.querySelector('.mk-filter-text')?.textContent}${note ? ` (${note})` : ''} ${label.querySelector('.mk-filter-n')?.textContent}`
})
const valueBox = (text: string) => valueLabels().find((label) => label.querySelector('.mk-filter-text')?.textContent === text)?.querySelector('input') as HTMLInputElement
const showButton = () => within(filterDialog()).getByRole('button', { name: /^Показать \d+ и выделить$/ }) as HTMLButtonElement
// «Показано X из Y строк» в нижней строке (без кнопки «Снять фильтр»); без фильтра его нет — null.
const shownStatus = () => {
  const el = statusBar().querySelector('.mk-bottombar-shown')
  return el ? Array.from(el.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join('').trim() : null
}
// «Снять фильтр» рядом с «Показано…»; без фильтра — null.
const clearFilterButton = () => within(statusBar()).queryByRole('button', { name: 'Снять фильтр' })

// Фильтр строк — кнопка «Строки: {фильтр} {число}» в нижней строке со списком (role menu «Строки», пункты
// menuitemradio): «Все», «С вопросами», «С замечаниями», «Правки человека», «ИИ», «ИИ заменил». У каждого пункта —
// число СТРОК (.count). Порядок в строке tabs() — прежний.
const TABS = ['Все', 'С вопросами', 'Правки человека', 'ИИ', 'ИИ заменил', 'С замечаниями']
const rowsButton = () => within(statusBar()).getByRole('button', { name: /^Строки: / })
const rowsMenu = () => screen.getByRole('menu', { name: 'Строки' })
const rowsItems = () => within(rowsMenu()).getAllByRole('menuitemradio')
const rowsItem = (name: string) => within(rowsMenu()).getByRole('menuitemradio', { name: new RegExp(`^${name}\\s*\\d+$`) })
// Выбранный фильтр — по подписи кнопки («Строки: С вопросами 3» → «С вопросами»).
const currentFilter = () => rowsButton().textContent?.replace(/^Строки:\s*/, '').replace(/\s*\d+$/, '')
// Числа строк у всех фильтров — из списка: открыть (если закрыт), прочитать, закрыть; фокус вернуть на место.
const filterCounts = () => {
  const focused = document.activeElement as HTMLElement | null
  const wasOpen = rowsButton().getAttribute('aria-expanded') === 'true'
  if (!wasOpen) fireEvent.click(rowsButton())
  const counts = new Map(rowsItems().map((item) => [item.textContent?.replace(/\s*\d+$/, ''), Number(item.querySelector('.count')?.textContent)]))
  if (!wasOpen) {
    fireEvent.click(rowsButton())
    focused?.focus()
  }
  return counts
}
// Число строк у фильтра по названию («Все 4» → 4).
const tabCount = (name: string) => filterCounts().get(name)
// Все шесть фильтров одной строкой.
const tabs = () => {
  const counts = filterCounts()
  return TABS.map((name) => `${name} ${counts.get(name)}`).join(' · ')
}
// Выбрать фильтр строк — открыть список кнопкой и щёлкнуть пункт.
const pickFilter = async (user: Ev, name: string) => {
  if (rowsButton().getAttribute('aria-expanded') !== 'true') await user.click(rowsButton())
  await user.click(rowsItem(name))
}
// Без правок, вопросов, проверки: sample() — вопросы в строках 2, 3, 4, ИИ — строка 2.
const SAMPLE_TABS = 'Все 4 · С вопросами 3 · Правки человека 0 · ИИ 1 · ИИ заменил 0 · С замечаниями 0'
// Нижняя строка страницы (фильтр строк, столбцы, «Показано…», «Исправлено автоматически», сохранение).
const statusBar = () => document.querySelector('.mk-bottombar') as HTMLElement
// Главная кнопка «Ответить на N» в шапке (N — решения полей сайта); нет — null.
const answerButton = () => within(headActions()).queryByRole('button', { name: /^Ответить на \d+$/ })
// Открытое окошко ячейки (в режиме просмотра — .mk-pop-view без правки).
const cellPop = () => document.querySelector('.mk-pop-cell') as HTMLElement
// Шапка окошка: «поле · строка N».
const popCell = () => {
  const head = cellPop().querySelector('.mk-pop-head') as HTMLElement
  return `${head.querySelector('b')?.textContent} · ${head.querySelector('span')?.textContent}`
}
// Откуда значение (под шапкой окошка): подписи (откуда, связанные количества, сверка, пояснение, ИИ) и текст из файла.
const popSourceBox = () => cellPop().querySelector('.mk-pop-source') as HTMLElement
// Подпись «откуда» — «слева | справа» (Из файла поставщика | ячейка C2 · «Наименование»), остальные — текстом.
const popNotes = () => Array.from(popSourceBox().querySelectorAll('small'), (el) => el.classList.contains('mk-pop-from') ? Array.from(el.children, (part) => part.textContent).join(' | ') : el.textContent)
const popSource = () => popSourceBox().querySelector('.mk-pop-source-text')?.textContent
// Только просмотр: окошко ячейки открыто, в нём шапка и откуда значение; поиска, поля, списка, «Куда заполнить» и кнопок нет.
function expectViewPop(title: string, sourceRow: number) {
  const pop = dialog(title)
  expect(cellButton(title, sourceRow).getAttribute('aria-expanded')).toBe('true')
  expect(pop.classList.contains('mk-pop-view')).toBe(true)
  expect(pop.querySelector('.mk-pop-head')).toBeTruthy()
  expect(pop.querySelector('.mk-pop-source')).toBeTruthy()
  expect(pop.querySelector('.mk-pop-hint')).toBeNull()
  for (const role of ['combobox', 'textbox', 'listbox', 'radiogroup', 'button'] as const) expect(within(pop).queryAllByRole(role)).toEqual([])
}
// Ячеек без ответа — сумма бейджей вопросов в заголовках видимых столбцов; вопросов нет — null.
const askCells = () => {
  const n = Array.from(document.querySelectorAll('.mk-col-ask'), (el) => Number(el.firstChild?.textContent ?? 0)).reduce((sum, v) => sum + v, 0)
  return n > 0 ? `Остались ячейки без ответа: ${n}` : null
}
// Сообщение об ошибке (role alert), текст которого начинается с prefix; нет — null.
// Выбранный лист в шапке (подзаголовка с листом нет — смену листа видно по выбору).
const sheetSelectValue = () => (screen.getByRole('combobox', { name: 'Лист' }) as HTMLSelectElement).value
// Заголовок списка замечаний во вкладке «Замечания» — текстом.
const remarksTitle = () => within(remarksRegion()).getByRole('heading').textContent?.trim()
// Обещание, которое тест завершает сам: запрос «висит», пока не вызван resolve или reject.
const deferred = () => {
  let resolve: () => void = () => undefined
  let reject: (reason: Error) => void = () => undefined
  const promise = new Promise<void>((ok, fail) => { resolve = () => ok(); reject = fail })
  return { promise, resolve, reject }
}

describe('MarkingPage', () => {
  describe('открытие и лист', () => {
    it('«Все заказы» ведёт в список с тем выбором, с каким из него ушли (адрес списка запомнен)', async () => {
      sessionStorage.setItem('marking.listSearch', '?scope=all&page=2')
      try {
        await openFile()
        expect(screen.getByRole('link', { name: 'Все заказы' }).getAttribute('href')).toBe('/marking?scope=all&page=2')
      } finally { sessionStorage.removeItem('marking.listSearch') }
    })

    it('открывает файл по id: таблица с итогом сразу, над заголовком «Заказ на маркировку», заголовок — имя файла без расширения (полное — в подсказке), подзаголовка «лист «…» · N строк» нет', async () => {
      await openFile()

      expect(file).toHaveBeenCalledWith(12)
      const title = screen.getByRole('heading', { level: 1 })
      expect(title.textContent).toBe('заказ')
      expect(title.getAttribute('data-tip')).toBe('заказ.xlsx')
      expect(title.previousElementSibling?.textContent).toBe('Заказ на маркировку')
      expect(screen.queryByText(/^лист «/)).toBeNull()
      expect(screen.queryByText(/4 строки/)).toBeNull()
      expect(document.querySelector('.dir-head-text p')).toBeNull()
      expect(screen.getByRole('link', { name: 'Все заказы' }).getAttribute('href')).toBe('/marking')
      expect(tabs()).toBe(SAMPLE_TABS)
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Торговая марка', 'Материал верха', 'Пол', 'Размеры', 'Статус', 'Операции'])
      expect(tableCell(5, 'Торговая марка')).toBe('Adidas')
      expect(screen.queryByLabelText('Excel поставщика')).toBeNull()
    })

    // Подпись «Исправлено автоматически: M» в строке состояния; нет — null.
    const autoLine = () => screen.queryByText(/^Исправлено автоматически:/)?.textContent ?? null

    it('итог — числа строк во вкладках фильтра; словарь — строкой «исправлено автоматически» (ячейки)', async () => {
      const data = sample()
      data.rows[0].cells.sizes = cell('36-40', '36-41', 'fixed', { by: 'человек' })
      data.rows[2].cells.sizes = cell('', '40', 'fixed', { by: 'расчёт' })
      data.rows[3].cells.brand = cell('adidas', 'Adidas', 'fixed')
      data.rows[3].cells.sizes = cell('38 р', '38', 'fixed', { by: '' })
      await openFile(data)

      // Человек (строка 2) и расчёт (строка 4) — 2 строки; словарь строки 4, без by и пустой by в строке 5 — 3 ячейки автоматически.
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 2 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(autoLine()).toBe('Исправлено автоматически: 3')
    })

    // Было: в строке состояния над таблицей (ряд fx), потом строка fx. Теперь — в нижней строке под таблицей.
    it('«Исправлено автоматически» — в нижней строке под таблицей, не в шапке; строки fx («Активная ячейка») нет', async () => {
      await openFile()

      const auto = screen.getByText(/^Исправлено автоматически:/)
      expect(auto.closest('.mk-bottombar')).toBe(statusBar())
      expect(auto.closest('.mk-head')).toBeNull()
      expect(auto.closest('[role="group"]')).toBeNull()
      expect(screen.queryByRole('group', { name: 'Активная ячейка' })).toBeNull()
      expect(screen.getByRole('grid').compareDocumentPosition(auto) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      // Одна такая строка.
      expect(screen.getAllByText(/^Исправлено автоматически:/)).toHaveLength(1)
    })

    // Было: переключатель из трёх и меню «Ещё», потом шесть фишек. Теперь одна кнопка «Строки: …» в нижней строке и
    // список из шести пунктов с образцом цвета ячеек; меню «Ещё» нет, тона у числа нет.
    it('фильтр строк: кнопка в нижней строке, в списке семь пунктов «Все · С вопросами · С замечаниями · Правки человека · ИИ · ИИ заменил · Отклонённые» с образцом цвета и числом строк; меню фильтров «Ещё» нет', async () => {
      const { user } = await openFile()

      expect(rowsButton().closest('.mk-bottombar')).toBe(statusBar())
      expect(rowsButton().getAttribute('aria-haspopup')).toBe('menu')
      await user.click(rowsButton())
      expect(rowsItems().map((item) => item.textContent?.replace(/\s*\d+$/, ''))).toEqual(['Все', 'С вопросами', 'С замечаниями', 'Правки человека', 'ИИ', 'ИИ заменил', 'Отклонённые'])
      // Образец цвета — скрыт от скринридера; у «Все» и «Отклонённых» — пустой квадрат.
      expect(rowsItems().map((item) => item.querySelector('.mk-swatch[aria-hidden="true"]')?.className)).toEqual([
        'mk-swatch', 'mk-swatch mk-ask', 'mk-swatch mk-swatch-remark', 'mk-swatch mk-fixed', 'mk-swatch mk-ai', 'mk-swatch mk-ai', 'mk-swatch',
      ])
      expect(rowsItems().map((item) => item.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false', 'false', 'false', 'false'])
      expect(screen.queryByRole('menu', { name: 'Другие фильтры строк' })).toBeNull()
      expect(screen.queryByRole('button', { name: /^Ещё$/ })).toBeNull()
      expect(tabs()).toBe(SAMPLE_TABS)
    })

    it('кнопка фильтра строк показывает выбранный фильтр с числом; зелёная и с образцом цвета — только при включённом фильтре; aria-expanded открытого списка; подписи «Показать строки:» нет', async () => {
      const { user } = await openFile()
      expect(screen.getByRole('button', { name: 'Строки: Все 4' })).toBe(rowsButton())
      // Фильтра нет — кнопка обычная: зелёный значит «что-то включено».
      expect(rowsButton().classList.contains('active')).toBe(false)
      expect(rowsButton().querySelector('.mk-swatch')).toBeNull()
      expect(rowsButton().getAttribute('aria-expanded')).toBe('false')
      expect(screen.queryByRole('menu', { name: 'Строки' })).toBeNull()
      expect(screen.queryByText(/Показать строки/)).toBeNull()

      await user.click(rowsButton())
      expect(rowsButton().getAttribute('aria-expanded')).toBe('true')
      await user.click(rowsItem('С вопросами'))

      expect(screen.queryByRole('menu', { name: 'Строки' })).toBeNull()
      expect(rowsButton().getAttribute('aria-expanded')).toBe('false')
      expect(screen.getByRole('button', { name: 'Строки: С вопросами 3' })).toBe(rowsButton())
      expect(rowsButton().querySelector('.mk-swatch[aria-hidden="true"]')?.className).toBe('mk-swatch mk-ask')
      expect(rowsButton().classList.contains('active')).toBe(true)
      await user.click(rowsButton())
      expect(rowsItem('С вопросами').getAttribute('aria-checked')).toBe('true')
      expect(rowsItem('Все').getAttribute('aria-checked')).toBe('false')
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
      expect(autoLine()).toBe('Исправлено автоматически: 1')

      const input = within(await openCell(user, 'Размеры', 2)).getByRole('textbox')
      await user.clear(input)
      await user.type(input, '37{Enter}')

      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(autoLine()).toBe('Исправлено автоматически: 1')

      // Правка поверх словарной (строка 4): ячейка переходит в правки человека, автоматических не остаётся — строки нет.
      await chooseOne(user, 'Материал верха', 4, 'Текстиль')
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
      // Следующий вопрос (верх строки 2) — в решении «иск. кожа» из двух ячеек, но открыта одна ячейка: фильтра нет.
      expect(filterChip()).toBeNull()
      expect(whereOn()).toBe('Эта ячейка')
      expect(selected()).toEqual(['Материал верха, строка 1'])
      expectOpen('Материал верха', 2)
      // Окошко закрыть, Esc на таблице — выделена одна активная.
      await user.keyboard('{Escape}')
      await user.keyboard('{Escape}')
      expect(selected()).toEqual(['Материал верха, строка 1'])

      // Строка 2: единственный вопрос — верх; «Эта ячейка» — ответ только в неё.
      const popup = await openCell(user, 'Материал верха', 2)
      await thisCell(user)
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      expect(tabs()).toBe('Все 4 · С вопросами 2 · Правки человека 2 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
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
      expect(screen.getByRole('link', { name: 'Все заказы' }).getAttribute('href')).toBe('/marking')
      expect(screen.queryByRole('grid')).toBeNull()
    })

    it('ошибка загрузки — текст ошибки, таблицы нет', async () => {
      file.mockRejectedValue(new Error('сеть недоступна'))

      render(<MarkingPage user={admin} fileId={12} onLogout={() => undefined} />)

      expect((await screen.findByRole('alert')).textContent).toBe('сеть недоступна')
      expect(screen.queryByRole('grid')).toBeNull()
    })

    it('без вопросов ячеек без ответа нет', async () => {
      await openFile(answered())

      expect(askCells()).toBeNull()
    })

    it('сколько ячеек без ответа; уменьшается после ответа', async () => {
      const { user } = await openFile()
      expect(askCells()).toBe('Остались ячейки без ответа: 5')

      // Решение «иск. кожа» в верхе — обе ячейки (строки 2, 3).
      await fillDecision(user, /^Выберите материал верха:/, 'Текстиль')

      expect(askCells()).toBe('Остались ячейки без ответа: 3')

      // Дальше — окошки следующих решений открываются сами: пустой пол (строки 3, 4 выделены), затем размеры строки 3.
      await user.click(within(dialog('Пол')).getByRole('option', { name: 'Женский' }))
      const sizes = within(dialog('Размеры')).getByRole('textbox', { name: 'Размеры, строка 2' })
      await user.type(sizes, '{Enter}')

      expect(tabs()).toBe('Все 4 · С вопросами 0 · Правки человека 3 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBeNull()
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

    it.each([['на всё ответили', answered], ['файл ещё обрабатывается', (extra: Partial<MarkingFile>) => sample({ ...extra, parsing: true })]])('%s — предупреждения об ошибке ИИ нет', async (_, table) => {
      await openFile(table({ ai: { used: [], error: 'таймаут DeepSeek' } }))

      expect(screen.queryByText(/ИИ не ответил/)).toBeNull()
    })

    it('файл обрабатывается — плашка, только просмотр, вопросов и меню нет; перечитывается через 4 секунды после ответа, готовый открывается для правки', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const note = 'Файл обрабатывается: ИИ подбирает значения. Править заказ можно будет, когда он закончит'
        file.mockResolvedValue(sample({ parsing: true }))
        render(<MarkingPage user={admin} fileId={12} onLogout={() => undefined} />)
        await act(async () => { await vi.advanceTimersByTimeAsync(0) })
        expect(screen.getByText(note)).toBeTruthy()
        expect(screen.queryByRole('tab', { name: /^Вопросы/ })).toBeNull()
        expect(screen.queryByRole('button', { name: /^Ответить на/ })).toBeNull()
        expect(screen.queryByRole('button', { name: 'Ещё действия' })).toBeNull()
        fireEvent.keyDown(document.body, { key: 'F8' })
        expect(screen.queryByRole('dialog')).toBeNull()

        let answer: (value: MarkingFile) => void = () => undefined
        file.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
        await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
        expect(file).toHaveBeenCalledTimes(2)
        // Ответа ещё нет — второго запроса тоже.
        await act(async () => { await vi.advanceTimersByTimeAsync(12_000) })
        expect(file).toHaveBeenCalledTimes(2)
        await act(async () => answer(sample({ parsing: true })))
        expect(screen.getByText(note)).toBeTruthy()

        file.mockResolvedValue(sample())
        await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
        expect(screen.queryByText(note)).toBeNull()
        expect(screen.getByRole('tab', { name: /^Вопросы/ })).toBeTruthy()
        expect(screen.getByRole('button', { name: /^Ответить на/ })).toBeTruthy()

        await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
        expect(file).toHaveBeenCalledTimes(3)
      } finally { vi.useRealTimers() }
    })

    it('поставщик видит импортёра своего заказа в подписи шапки, клиент — нет', async () => {
      const chosen = sample({ importerId: 30, importerName: 'ТОО Импорт' })
      await openFile(chosen, { ...admin, id: 9, role: 'supplier' })
      expect(document.querySelector('.mk-head-kind')?.textContent).toBe('Заказ на маркировку · импортёр ТОО Импорт')
      cleanup()
      await openFile(chosen, { ...admin, id: 9, role: 'client' })
      expect(document.querySelector('.mk-head-kind')?.textContent).toBe('Заказ на маркировку')
    })

    it('без ошибки ИИ предупреждения нет', async () => {
      await openFile()

      expect(screen.queryByText(/ИИ не ответил/)).toBeNull()
    })

    it('несколько листов и исходник хранится — выбор листа разбирает файл заново на сервере', async () => {
      const { user } = await openFile(sample({ sheets: ['Лист1', 'Лист2'] }))
      changeSheet.mockResolvedValue(sample({ sheets: ['Лист1', 'Лист2'], sheet: 'Лист2' }))

      const sheet = screen.getByRole('combobox', { name: 'Лист' })
      // Лист — в шапке файла рядом с названием, без видимой подписи (только aria-label).
      expect(sheet.closest('label')).toBeNull()
      expect(sheet.closest('.mk-head-file')).not.toBeNull()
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

    const photoButton = () => queryMoreItem('Оценить по фото')

    // «Оценить по фото» — пункт меню «⋯».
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
      expect(moreItem('Смотрим фото…').disabled).toBe(true)
      // Остальные пункты меню — с причиной.
      expect(moreNote('Отправить на модерацию')).toBe('идёт оценка по фото')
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

    // Обёртка 100–500 × 0–800; угловая th «№» (закреплена и сверху, и слева) — 100–140 × 0–60: по ней низ шапки (140) и
    // правый край закреплённых слева столбцов (60); «Статус» закреплён справа — 700–760 (левый край правой закреплённой
    // области). Ячейка поля title (по умолчанию «Материал верха»), строка 2 — в заданном месте.
    // Возвращает обёртку для прокрутки.
    function layout(cell: DOMRect, title = 'Материал верха') {
      const table = screen.getByRole('grid')
      const wrap = table.parentElement as HTMLElement
      place(wrap, box(100, 500, 0, 800))
      place(within(table).getAllByRole('columnheader')[0], box(100, 140, 0, 60))
      place(within(table).getByRole('columnheader', { name: 'Статус' }), box(100, 140, 700, 760))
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

    it('ячейка целиком под закреплённым «Статусом» справа — окошко закрывается; выглядывает из-под него — остаётся', async () => {
      await scrollWithCellAt(box(200, 230, 699, 760))
      expect(dialog('Материал верха')).toBeTruthy()

      place(cellButton('Материал верха', 2), box(200, 230, 700, 760))
      fireEvent.scroll(screen.getByRole('grid').parentElement as HTMLElement)
      noDialog()
    })

    it('выданы коды — закреплённая справа область начинается с «Кода коробки»: ячейка целиком под ним закрывает окошко', async () => {
      const data = sample()
      data.rows[1] = { ...data.rows[1], stage: 'received', marks: 2 }
      const { user } = await openFile(data)
      await openCell(user, 'Материал верха', 2)
      const wrap = layout(box(200, 230, 599, 700))
      place(within(screen.getByRole('grid')).getByRole('columnheader', { name: 'Код коробки' }), box(100, 140, 600, 700))
      fireEvent.scroll(wrap)
      expect(dialog('Материал верха')).toBeTruthy()

      place(cellButton('Материал верха', 2), box(200, 230, 600, 700))
      fireEvent.scroll(wrap)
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
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Детская', 'Коробок', 'Пар в коробке', 'Итого пар', 'Статус', 'Операции'])
      // Бейдж с числом вопросов — только у столбцов с вопросами (детская строки 3, пары в коробке строки 2).
      // Видимое число — первый узел бейджа (за ним — скрытый текст для скринридера).
      expect(headers.map((header) => header.querySelector('.mk-col-ask')?.firstChild?.textContent ?? null)).toEqual([null, null, null, '1', null, '1', null, null, null])
      // Полное название — подсказкой на тексте заголовка (span.mk-th), не на th: над бейджем — только его подсказка.
      expect(headers.map((header) => header.getAttribute('title'))).toEqual(['Номер строки', null, null, null, null, null, null, null, null])
      expect(headers.slice(2, 7).map((header) => header.querySelector('span.mk-th')?.getAttribute('title') ?? null))
        .toEqual([null, 'Продукция для детей/подростков', 'Количество коробок', 'Количество пар в одной коробке', null])
      expect(headers.slice(2, 7).map((header) => header.querySelector('span.mk-th')?.textContent))
        .toEqual(['Артикул', 'Детская', 'Коробок', 'Пар в коробке', 'Итого пар'])
      expect(cellButton('Количество коробок', 2).getAttribute('aria-label')).toBe('Количество коробок, строка 1: 10')
      expect(cellButton('Количество пар в одной коробке', 2).textContent).toBe('укажите')

      const popup = await openCell(user, 'Продукция для детей/подростков', 3)
      expect(within(popup).getByRole('listbox', { name: 'Продукция для детей/подростков' })).toBeTruthy()
    })

    it('«Клиент»: не указан — «выберите», щелчок — окно с клиентами; выбранный — во всех строках, «Отменить правку» его не снимает; ошибка сервера — в окне', async () => {
      vi.mocked(markingApi.clients).mockResolvedValue([{ id: 9, name: 'L044' }, { id: 10, name: 'L577' }])
      const setClient = vi.mocked(markingApi.setClient)
      setClient.mockReset().mockRejectedValueOnce(new Error('Нет связи')).mockResolvedValue(undefined)
      const { user } = await openFile(sample())
      expect(tableCell(2, 'Клиент')).toBe('выберите')
      await chooseOne(user, 'Пол', 3, 'Женский')

      await user.click(tableTd(3, 'Клиент').querySelector('button') as HTMLElement)
      const dialog = await screen.findByRole('dialog', { name: 'Клиент заказа' })
      const save = within(dialog).getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement
      await within(dialog).findByRole('option', { name: 'L577' })
      expect(save.disabled).toBe(true)
      await user.selectOptions(within(dialog).getByRole('combobox'), 'L044')
      await user.click(save)
      expect(await within(dialog).findByText('Нет связи')).toBeTruthy()
      expect(tableCell(2, 'Клиент')).toBe('выберите')

      await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Клиент заказа' })).toBeNull())
      expect(setClient).toHaveBeenLastCalledWith(12, 9)
      for (const row of [2, 3, 4, 5]) expect(tableCell(row, 'Клиент')).toBe('L044')

      await user.click(screen.getByRole('button', { name: /^Отменить правку/ }))
      expect(tableCell(3, 'Пол')).toBe('выберите')
      expect(tableCell(3, 'Клиент')).toBe('L044')
    })

    it('«Клиент» только для чтения: заказ создал сам клиент, маркировки открыты, коды отправлены, чужой заказ импортера; клиенту столбца нет', async () => {
      const order = (extra: Partial<MarkingFile> = {}) => sample({ clientId: 9, clientName: 'L044', ...extra })
      const button = () => tableTd(2, 'Клиент').querySelector('button')
      await openFile(order())
      expect(button()?.textContent).toBe('L044')
      cleanup()

      const importer: User = { ...admin, id: 8, role: 'importer' }
      const fixed: [string, MarkingFile, User][] = [
        ['создал клиент', order({ createdBy: 9 }), admin],
        ['открыты', order({ marksOpenedAt: '2026-12-20T10:00:00Z' }), admin],
        ['отправлены', order({ codePath: { 2: { shipped: 1, accepted: 0, importer: 0, circulated: 0, handed: 0 } } }), admin],
        ['чужой', order({ createdBy: 30, importerId: 30 }), importer],
      ]
      for (const [name, data, actor] of fixed) {
        await openFile(data, actor)
        expect([name, button(), tableCell(2, 'Клиент')]).toEqual([name, null, 'L044'])
        cleanup()
      }

      await openFile(sample({ clientId: 9, clientName: 'L044' }), { ...admin, id: 9, role: 'client' })
      expect(headerTitles()).not.toContain('Клиент')
    })

    it('«Артикул» закреплён: у таблицы mk-pin-article, у шапки и ячеек артикула — mk-article', async () => {
      await openFile(counts())

      expect(screen.getByRole('grid').classList.contains('mk-pin-article')).toBe(true)
      const article = within(screen.getByRole('grid')).getByRole('columnheader', { name: 'Артикул' })
      expect(article.className).toBe('mk-article')
      // Ячейки: «№», «Клиент», «Артикул», …
      expect(statusClass(tableRow(2).cells[2])).toBe('mk-article')
      // Артикул строки 3 исправлен автоматически (by пустой) — без зелёного фона, только закрепление.
      expect([...tableRow(3).cells[2].classList].sort()).toEqual(['mk-article'])
      expect(tableRow(3).cells[2].title).toBe('Исправлено автоматически')
      expect([...tableRow(2).cells[2].classList].sort()).toEqual(['mk-article'])
      // Другие столбцы не закреплены.
      expect(statusClass(tableRow(3).cells[3])).toBe('mk-ask')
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

    it('щелчок открывает окошко: под шапкой — откуда значение (текст из файла, пояснение), ниже поиск и список; внизу переключатель «Куда заполнить» на «Эта ячейка» (первая); повторный щелчок закрывает', async () => {
      const { user } = await openFile()

      const popup = await openCell(user, 'Материал верха', 2)

      expect(cellButton('Материал верха', 2).getAttribute('aria-expanded')).toBe('true')
      expect(screen.getByRole('grid').contains(popup)).toBe(false)
      // Что в файле — в окошке, сразу под шапкой.
      expect(popup.querySelector('.mk-pop-head')?.nextElementSibling).toBe(popSourceBox())
      expect(popSource()).toBe('иск. кожа')
      expect(popNotes()).toEqual(['Из файла поставщика | строка 2', 'не узнали материал'])
      // Чипов нет: предложенные — первыми пунктами списка.
      expect(within(popup).queryAllByRole('button', { name: (name) => !name.startsWith('Удалить «') })).toEqual([])
      expect(document.activeElement).toBe(within(popup).getByRole('combobox', { name: 'Поиск по списку' }))
      const list = within(popup).getByRole('listbox', { name: 'Материал верха' })
      expect(optionNames(list)).toEqual(['Искусственная кожа', 'Натуральная кожа', 'Текстиль', 'Шёлк'])
      // Внизу — переключатель: у всех 4 ячеек столбца текст «иск. кожа» (регистр не важен), поэтому «Весь столбец» не
      // повторяется; первая и выбранная — «Эта ячейка», выделена одна.
      expect(whereOptions()).toEqual(['Эта ячейка', 'С таким текстом · 4'])
      expect(whereOn()).toBe('Эта ячейка')
      expect(selected()).toEqual(['Материал верха, строка 1'])
      expect(popNote()).toBeNull()
      // «С таким текстом» — выделены все 4.
      await pickWhere(user, 'С таким текстом')
      expect(whereOn()).toBe('С таким текстом · 4')
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2', 'Материал верха, строка 3', 'Материал верха, строка 4'])
      expect(popNote()).toBeNull()

      await user.click(cellButton('Материал верха', 2))

      noDialog()
      expect(cellButton('Материал верха', 2).getAttribute('aria-expanded')).toBe('false')
    })

    it('решение ИИ: «Решил ИИ: …» и текст из файла — в окошке под шапкой; текст уникален — переключатель на «Эта ячейка»', async () => {
      const { user } = await openFile()

      const popup = await openCell(user, 'Пол', 2)

      expect(popNotes()).toEqual(['Из файла поставщика | строка 2', 'Решил ИИ: DeepSeek'])
      expect(popSource()).toBe('муж')
      expect(popup.contains(popSourceBox())).toBe(true)
      expect(within(popup).queryByRole('checkbox')).toBeNull()
      // «муж» только в этой ячейке: «С таким текстом» нет, выбрана «Эта ячейка»; строки «Выбор заполнит…» нет.
      expect(whereOptions()).toEqual(['Эта ячейка', 'Весь столбец · 4'])
      expect(whereOn()).toBe('Эта ячейка')
      expect(selected()).toEqual(['Пол, строка 1'])
      expect(popNote()).toBeNull()
    })

    it('пустой текст в файле — в окошке «в файле · строка N» и «не указано»; решение «(пусто)» — переключатель на «С таким текстом · 2»', async () => {
      const { user } = await openFile()

      await openCell(user, 'Пол', 3)

      expect(popNotes()).toEqual(['Из файла поставщика | строка 3', 'не указано'])
      await user.keyboard('{Escape}')

      // Решение «(пусто)» — строки 3 и 4: выделение совпадает с «С таким текстом» (пустые), строки «Выбор заполнит…» нет.
      await openDecision(user, /^Выберите пол:/)
      expect(selected()).toEqual(['Пол, строка 2', 'Пол, строка 3'])
      expect(whereOptions()).toEqual(['Эта ячейка', 'С таким текстом · 2', 'Весь столбец · 4'])
      expect(whereOn()).toBe('С таким текстом · 2')
      expect(popNote()).toBeNull()
    })

    it('окошко открыли и сразу выбрали значение — ответ только в эту ячейку; дальше — следующий вопрос того же решения, тоже «Эта ячейка», без фильтра столбца', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Материал верха', 2)
      // Переключатель не трогаем: «Эта ячейка» выбрана с открытия, выделена одна, строки «Выбор заполнит…» нет.
      expect(whereOn()).toBe('Эта ячейка')
      expect(selected()).toEqual(['Материал верха, строка 1'])
      expect(popNote()).toBeNull()

      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      expect(tableCell(2, 'Материал верха')).toBe('Текстиль')
      expect(tableCell(3, 'Материал верха')).toBe('выберите')
      // В строке 2 вопросов не осталось.
      expect(tabs()).toBe('Все 4 · С вопросами 2 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 4')
      // Следующий вопрос — того же столбца (строка 3); решение у них одно, но выделена одна ячейка и фильтр не ставится.
      expectOpen('Материал верха', 3)
      expect(whereOn()).toBe('Эта ячейка')
      expect(filterChip()).toBeNull()
      expect(selected()).toEqual(['Материал верха, строка 2'])
      expect(popNote()).toBeNull()
    })

    it('решение целиком (выбор пункта) — во все ячейки с той же ошибкой; открывается следующее решение', async () => {
      const { user } = await openFile()

      await fillDecision(user, /^Выберите материал верха:/, 'Текстиль')

      // Следующее решение — пустой пол строк 3, 4: обе выделены, окошко первой открыто.
      expectOpen('Пол', 3)
      expect(selected()).toEqual(['Пол, строка 2', 'Пол, строка 3'])
      expect(cellButton('Пол', 3).getAttribute('aria-expanded')).toBe('true')
      expect(tabs()).toBe('Все 4 · С вопросами 2 · Правки человека 2 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 3')
      await backToTable(user)
      expect(tableCell(2, 'Материал верха')).toBe('Текстиль')
      expect(tableCell(3, 'Материал верха')).toBe('Текстиль')
    })

    it('ответ не трогает ячейки с тем же текстом, но другим значением (словарь, «как есть»)', async () => {
      const { user } = await openFile()

      await fillDecision(user, /^Выберите материал верха:/, 'Текстиль')
      await backToTable(user)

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
      expect(current.closest('.menu-item')?.classList.contains('active')).toBe(true)
      expect(current.querySelector('svg')).not.toBeNull()
      expect(other.closest('.menu-item')?.classList.contains('active')).toBe(false)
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
      await thisCell(user)
      await user.click(within(popup).getByRole('option', { name: 'Искусственная кожа' }))

      // Ниже в столбце вопросов нет — следующий столбец с вопросами: пол строки 3 в решении «(пусто)» из двух ячеек,
      // но открыта одна ячейка, фильтра нет.
      expectOpen('Пол', 3)
      expect(filterChip()).toBeNull()
      expect(selected()).toEqual(['Пол, строка 2'])
      // Выделена была одна ячейка — ответ только в неё (верх строки 2 — по-прежнему вопрос).
      await backToTable(user)
      expect(tableCell(3, 'Материал верха')).toBe('Искусственная кожа')
      expect(tableCell(2, 'Материал верха')).toBe('выберите')
    })

    it('пустой текст из файла: ответ применяется во все ячейки решения', async () => {
      const { user } = await openFile()

      await fillDecision(user, /^Выберите пол:/, 'Женский')
      await backToTable(user)

      expect(tableCell(3, 'Пол')).toBe('Женский')
      expect(tableCell(4, 'Пол')).toBe('Женский')
    })

    it('текст из файла из одних пробелов — решение «(пусто)», ответ применяется', async () => {
      const data = sample()
      data.rows[1].cells.gender.source = '   '
      data.rows[2].cells.gender.source = '   '
      const { user } = await openFile(data)

      await fillDecision(user, /^Выберите пол: в \d+ строк\S* в файле пусто/, 'Женский')
      await backToTable(user)

      expect(tableCell(3, 'Пол')).toBe('Женский')
      expect(tableCell(4, 'Пол')).toBe('Женский')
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
    })

    it('при вводе активен первый найденный, Enter выбирает его', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Материал верха', 2)
      await thisCell(user)

      await user.type(within(popup).getByRole('combobox', { name: 'Поиск по списку' }), 'текс')
      expect(activeOption(popup)).toBe('Текстиль')
      await user.keyboard('{Enter}')

      expect(tableCell(2, 'Материал верха')).toBe('Текстиль')
      expect(tableCell(3, 'Материал верха')).toBe('выберите')
      expectOpen('Материал верха', 3)
    })

    it('стрелки ходят по списку по кругу, Enter выбирает активный пункт', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Материал верха', 2)
      await thisCell(user)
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

      // Одна выделенная — только она; дальше — следующий вопрос того же столбца.
      expect(tableCell(2, 'Материал верха')).toBe('Натуральная кожа')
      expect(tableCell(3, 'Материал верха')).toBe('выберите')
      expectOpen('Материал верха', 3)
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
      // Enter на текущем значении — окошко закрывается, ничего не меняется.
      await user.keyboard('{Enter}')
      noDialog()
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
      expect(tabs()).toBe(SAMPLE_TABS)
    })

    it('Enter после наведения при поиске выбирает первый найденный, а не наведённый пункт', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Материал верха', 2)
      await thisCell(user)
      await user.type(within(popup).getByRole('combobox', { name: 'Поиск по списку' }), 'кож')
      expect(activeOption(popup)).toBe('Искусственная кожа')

      const natural = within(popup).getByRole('option', { name: 'Натуральная кожа' })
      await user.hover(natural)
      expect(activeOption(popup)).toBe('Искусственная кожа')
      await user.unhover(natural)
      await user.keyboard('{Enter}')

      expect(tableCell(2, 'Материал верха')).toBe('Искусственная кожа')
      expect(tableCell(3, 'Материал верха')).toBe('выберите')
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
      expect(tabs()).toBe(SAMPLE_TABS)
    })

    it('исправление ячеек «как есть» и решённых ИИ (выделены все с этим текстом) — счётчики итога меняются', async () => {
      // Пол строк 2 и 5 решил ИИ по «муж».
      const data = sample()
      data.rows[3].cells.gender = cell('муж', 'Мужской', 'ai', { by: 'DeepSeek' })
      const { user } = await openFile(data)
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 0 · ИИ 2 · ИИ заменил 0 · С замечаниями 0')

      // «Nike» как есть — строки 2–4, все выделены.
      await selectCells(user, 'Торговая марка', [2, 3, 4])
      await user.keyboard('{Enter}')
      await user.click(within(dialog('Торговая марка')).getByRole('option', { name: 'Adidas' }))
      // ok → правки человека (строки 2–4).
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 3 · ИИ 2 · ИИ заменил 0 · С замечаниями 0')
      await backToTable(user)
      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Торговая марка'))).toEqual(['Adidas', 'Adidas', 'Adidas', 'Adidas'])

      await selectCells(user, 'Пол', [2, 5])
      await fillSelected(user, 'Женский')
      // Строки 2 и 5 — из «ИИ» в «Правки человека».
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 4 · ИИ 0 · ИИ заменил 0 · С замечаниями 0')
      await backToTable(user)
      expect([tableCell(2, 'Пол'), tableCell(5, 'Пол')]).toEqual(['Женский', 'Женский'])
    })

    it('повторное исправление ответа человека — снова во все выделенные строки с этой ошибкой', async () => {
      const { user } = await openFile()
      await fillDecision(user, /^Выберите материал верха:/, 'Текстиль')
      await backToTable(user)

      // Строки 2, 3 уже не вопросы — решения нет, выделяем их сами.
      await selectCells(user, 'Материал верха', [2, 3])
      await fillSelected(user, 'Натуральная кожа')
      await backToTable(user)

      expect(tableCell(2, 'Материал верха')).toBe('Натуральная кожа')
      expect(tableCell(3, 'Материал верха')).toBe('Натуральная кожа')
      expect(tableCell(4, 'Материал верха')).toBe('Искусственная кожа')
    })

    it('одна ячейка, у которой есть ячейки с тем же текстом и другим значением, — меняется только она', async () => {
      const { user } = await openFile()

      // Строка 4: «иск. кожа» → «Искусственная кожа» (словарь); тот же текст ещё в строках 2, 3, 5 с другими значениями.
      await chooseOne(user, 'Материал верха', 4, 'Текстиль')

      expect(tableCell(4, 'Материал верха')).toBe('Текстиль')
      expect(tableCell(2, 'Материал верха')).toBe('выберите')
      expect(tableCell(5, 'Материал верха')).toBe('иск. кожа')
    })

    it('решение целиком → одна ячейка → она же ещё раз: меняется только она', async () => {
      const { user } = await openFile()

      await fillDecision(user, /^Выберите материал верха:/, 'Текстиль')
      await backToTable(user)

      const popup = await openCell(user, 'Материал верха', 2)
      // Ячейка уже не вопрос; «Эта ячейка» — выделена одна, строки «Выбор заполнит…» нет, ответ только в неё.
      await thisCell(user)
      expect(popNote()).toBeNull()
      await user.click(within(popup).getByRole('option', { name: 'Натуральная кожа' }))
      // Ячейка не была вопросом — окошко закрывается.
      noDialog()
      expect(tableCell(2, 'Материал верха')).toBe('Натуральная кожа')
      expect(tableCell(3, 'Материал верха')).toBe('Текстиль')

      await chooseOne(user, 'Материал верха', 2, 'Шёлк')

      expect(tableCell(2, 'Материал верха')).toBe('Шёлк')
      expect(tableCell(3, 'Материал верха')).toBe('Текстиль')
      expect(tableCell(4, 'Материал верха')).toBe('Искусственная кожа')
      expect(tableCell(5, 'Материал верха')).toBe('иск. кожа')
    })

    it('после ответа выбранный вариант отмечен как текущий при повторном открытии', async () => {
      const { user } = await openFile()
      let popup = await openCell(user, 'Материал верха', 2)
      expect(within(popup).getByRole('option', { name: 'Текстиль' }).closest('.menu-item')?.classList.contains('active')).toBe(false)
      await thisCell(user)
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      popup = await openCell(user, 'Материал верха', 2)

      expect(within(popup).getByRole('option', { name: 'Текстиль' }).closest('.menu-item')?.classList.contains('active')).toBe(true)
      expect(within(popup).getByRole('option', { name: 'Искусственная кожа' }).closest('.menu-item')?.classList.contains('active')).toBe(false)
    })

    it('выбор уже стоящего значения ничего не меняет', async () => {
      const { user } = await openFile()

      await choose(user, 'Торговая марка', 5, 'Adidas')

      noDialog()
      expect(tableCell(5, 'Торговая марка')).toBe('Adidas')
      expect(tabs()).toBe(SAMPLE_TABS)
    })
  })

  describe('текстовая ячейка', () => {
    it('окошко: под шапкой откуда значение (текст из файла, пояснение), ниже поле с текущим значением; «Сохранить» меняет ячейку', async () => {
      const { user } = await openFile()

      const popup = await openCell(user, 'Размеры', 3)
      const input = within(popup).getByRole('textbox', { name: 'Размеры, строка 2' }) as HTMLInputElement
      expect(input.value).toBe('36--41')
      expect(document.activeElement).toBe(input)
      expect(popCell()).toBe('Размеры · строка 2')
      expect(popNotes()).toEqual(['Из файла поставщика | строка 3', 'проверьте размеры'])
      expect(popSource()).toBe('36--41')
      expect(within(popup).queryByRole('checkbox')).toBeNull()
      expect(within(popup).queryByRole('combobox')).toBeNull()
      // Текст «36--41» только в этой строке: переключатель без «С таким текстом», выбрана «Эта ячейка», «Выбор заполнит…» нет.
      expect(whereOptions()).toEqual(['Эта ячейка', 'Весь столбец · 4'])
      expect(whereOn()).toBe('Эта ячейка')
      expect(popNote()).toBeNull()

      await user.clear(input)
      await user.type(input, ' 36-41 ')
      await user.click(within(popup).getByRole('button', { name: 'Сохранить' }))

      expect(tableCell(3, 'Размеры')).toBe('36-41')
      expect(tableCell(2, 'Размеры')).toBe('36-40')
      // В строке 3 ещё вопросы (верх, пол) — она остаётся в «С вопросами».
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 4')
      // Размеры строки 3 были вопросом — открылось окошко следующего: в столбце ниже вопросов нет, «Размеры» — последний
      // столбец, по кругу — первый вопрос первого столбца (верх строки 2).
      expectOpen('Материал верха', 2)
    })

    it('окошко у количества: многострочный текст из файла и что в файле у связанных количеств строки', async () => {
      const data = counts()
      data.fields.push({ key: 'sizes', title: 'Размерный ряд' })
      data.rows[0].cells.sizes = cell('G «Размерный ряд»: 36 37 38 39 40\nH (без заголовка): 1 2 3 2 2', '36-1, 37-2, 38-3, 39-2, 40-2', 'ok')
      data.rows[0].cells.totalPairs = cell('120', '120', 'ok')
      data.rows[1].cells.sizes = cell('36-40', '36-40', 'ok')
      const { user } = await openFile(data)
      allColumns()

      await openCell(user, 'Размерный ряд', 2)
      expect(popSource()).toBe('G «Размерный ряд»: 36 37 38 39 40\nH (без заголовка): 1 2 3 2 2')
      // Названия — как в шапке таблицы; пустой текст в файле — «не указано». Пар в коробке нет — сверки количеств нет.
      expect(popNotes()).toEqual(['Из файла поставщика | строка 2', 'Коробок: 10', 'Пар в коробке: не указано', 'Итого пар: 120'])
      expect(popSourceBox().querySelector('.mk-pop-qty')).toBeNull()
      await user.keyboard('{Escape}')

      // У поля не из количеств связанных строк нет.
      await openCell(user, 'Артикул', 2)
      expect(popNotes()).toEqual(['Из файла поставщика | строка 2'])
    })

    describe('откуда значение (from) — в окошке ячейки', () => {
      it('столбец файла — «в файле · C2 «Наименование»» (буква и строка файла, название столбца) и текст из файла', async () => {
        const data = counts()
        data.fields.push({ key: 'kind', title: 'Вид обуви', options: ['Кроссовки'] })
        data.rows[0].cells.kind = cell('Кроссовки мужские', 'Кроссовки', 'ok', { from: 'C «Наименование»' })
        data.rows[1].cells.kind = cell('', '', 'ask', { from: 'G (без заголовка)' })
        const { user } = await openFile(data)

        await openCell(user, 'Вид обуви', 2)
        expect(popNotes()).toEqual(['Из файла поставщика | ячейка C2 · «Наименование»'])
        expect(popSource()).toBe('Кроссовки мужские')
        // Подсказки у подписи нет: название столбца — в тексте.
        expect(cellPop().querySelector('.mk-pop-from')?.getAttribute('data-tip')).toBeNull()
        await user.keyboard('{Escape}')

        // Пусто в столбце — столбец и «не указано».
        await openCell(user, 'Вид обуви', 3)
        expect(popNotes()).toEqual(['Из файла поставщика | ячейка G3 · (без заголовка)', 'не указано'])
      })

      it('заголовок столбца Excel с переносом строки и лишними пробелами — «в файле · M2 «Общее кол-во пар»» одной строкой', async () => {
        const data = counts()
        data.fields.push({ key: 'kind', title: 'Вид обуви', options: ['Кроссовки'] })
        data.rows[0].cells.kind = cell('16', '16', 'ok', { from: 'M «Общее\nкол-во    пар»' })
        // Вопрос в столбце — иначе «С вопросами» его скрывает.
        data.rows[1].cells.kind = cell('', '', 'ask')
        const { user } = await openFile(data)

        await openCell(user, 'Вид обуви', 2)
        expect(popNotes()).toEqual(['Из файла поставщика | ячейка M2 · «Общее кол-во пар»'])
      })

      it('поле правила без текста в файле — «По правилу», без «В файле … не указано»', async () => {
        const data = counts()
        data.fields.push({ key: 'document', title: 'Документ', rule: true })
        data.rows[0].cells.document = cell('', 'ДС', 'ok')
        data.rows[1].cells.document = cell('', 'ДС', 'ok', { from: 'по правилу' })
        const { user } = await openFile(data)
        allColumns()

        for (const row of [2, 3]) {
          await openCell(user, 'Документ', row)
          expect(popNotes()).toEqual(['По правилу'])
          expect(within(popSourceBox()).queryByText(/в файле/i)).toBeNull()
          await user.keyboard('{Escape}')
        }
      })

      it('детская по полу — «Определено по полу, …» и текст из файла', async () => {
        const data = counts()
        data.rows[0].cells.child = cell('муж', 'Нет', 'ok', { from: 'по полу, C «Наименование»' })
        const { user } = await openFile(data)

        await openCell(user, 'Продукция для детей/подростков', 2)
        expect(popNotes()).toEqual(['Определено по полу | C «Наименование»'])
        expect(popSource()).toBe('муж')
      })

      it('связанные количества — «Коробок: 10» и справа «F2 · «Коробок», клиент L999» (буква, строка и название столбца файла)', async () => {
        const data = counts()
        data.rows[0].cells.boxes = cell('10', '10', 'ok', { from: 'F «Коробок», клиент L999' })
        data.rows[0].cells.totalPairs = cell('', '', 'ok', { from: 'H (без заголовка)' })
        const { user } = await openFile(data)

        await openCell(user, 'Количество пар в одной коробке', 2)
        expect(popNotes()).toEqual(['Из файла поставщика | строка 2', 'не указано', 'Коробок: 10F2 · «Коробок», клиент L999', 'Итого пар: не указаноH2 · (без заголовка)'])
        expect(Array.from(popSourceBox().querySelectorAll('small'), (el) => el.getAttribute('data-tip'))).toEqual([null, null, null, null])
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

      // Следующий вопрос: ниже в «Размерах» нет, столбец последний — по кругу верх строки 2.
      await saveUnchanged(user, 'Размеры', 3, 'click', ['Материал верха', 2])

      expect(tableCell(3, 'Размеры')).toBe('36--41')
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 4')
    })

    it('вопрос в артикуле (лишнее слово): щелчок по предложенному — ответ вариантом, вопрос снят', async () => {
      const data = sample()
      data.fields.unshift({ key: 'article', title: 'Артикул' })
      const articles = ['17-BME27-50-108', '17-BMY6-57-308', '17-BMO9-11-200', '17-BMO7-12-701 Lukme']
      data.rows.forEach((row, i) => { row.cells.article = cell(articles[i], articles[i], 'ok') })
      data.rows[3].cells.article = cell(articles[3], articles[3], 'ask', { options: ['17-BMO7-12-701'], note: 'в артикуле лишнее: «Lukme»?' })
      const { user } = await openFile(data)
      expect(askCells()).toBe('Остались ячейки без ответа: 6')

      const popup = await openCell(user, 'Артикул', 5)
      // Прежний текст — в поле: оставить как есть — «Сохранить» без правки.
      expect((within(popup).getByRole('textbox', { name: 'Артикул, строка 4' }) as HTMLInputElement).value).toBe('17-BMO7-12-701 Lukme')
      await user.click(within(popup).getByRole('button', { name: '17-BMO7-12-701' }))
      // Был вопрос — открыт следующий (его фильтр скрыл бы строку 5).
      expectOpen('Материал верха', 2)
      await backToTable(user)

      expect(tableCell(5, 'Артикул')).toBe('17-BMO7-12-701')
      expect(askCells()).toBe('Остались ячейки без ответа: 5')
      // Строка 5 ушла из «С вопросами» (было 4).
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
    })

    it('вопрос (ask) с пустым значением: «Сохранить» без правки вопрос не снимает, окошко переходит к следующему', async () => {
      const data = sample()
      data.rows[2].cells.sizes = cell('', '', 'ask')
      const { user } = await openFile(data)

      // После последнего вопроса таблицы — по кругу на первый: верх строки 2.
      await saveUnchanged(user, 'Размеры', 4, 'click', ['Материал верха', 2])
      // Верх строки 2 — в решении «иск. кожа» из двух ячеек, но открыта одна ячейка: фильтра нет.
      expect(filterChip()).toBeNull()
      expect(selected()).toEqual(['Материал верха, строка 1'])
      await backToTable(user)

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
      // Таблица не менялась — правки нет: отменять и сохранять нечего.
      expect((screen.getByRole('button', { name: 'Отменить правку' }) as HTMLButtonElement).disabled).toBe(true)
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
      allColumns()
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
      allColumns()
      expect(tabs()).toBe('Все 2 · С вопросами 2 · Правки человека 0 · ИИ 0 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 2')
      const input = within(await openCell(user, 'Итого пар', 2)).getByRole('textbox')

      await user.type(input, '125{Enter}')

      expect(tableCell(2, 'Итого пар')).toBe('125')
      expect(statusClass(tableTd(2, 'Итого пар'))).toBe('mk-ask')
      expect(tableCell(2, 'Пар в коробке')).toBe('укажите')
      expect(statusClass(tableTd(2, 'Пар в коробке'))).toBe('mk-ask')
      // Второй вопрос — в той же строке 2: строк с вопросами столько же, ячеек — на одну больше; правкой человека итого не стало.
      expect(tabs()).toBe('Все 2 · С вопросами 2 · Правки человека 0 · ИИ 0 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 3')
    })

    it('итого не делится на коробки — итого становится вопросом с причиной, пары в коробке не меняются, вместо «Проверить» — «Ответить на 1»', async () => {
      // Вопросов нет: 10 коробок × 12 пар = 120, детская строки 3 указана.
      const data = counts()
      data.rows[0].cells.pairsPerBox = cell('12', '12', 'ok')
      data.rows[0].cells.totalPairs = cell('120', '120', 'ok')
      data.rows[1].cells.child = cell('нет', 'Нет', 'ok')
      const { user } = await openFile(data)
      const checkButton = () => within(headActions()).queryByRole('button', { name: 'Проверить' }) as HTMLButtonElement | null
      expect(tabs()).toBe('Все 2 · С вопросами 0 · Правки человека 0 · ИИ 0 · ИИ заменил 0 · С замечаниями 0')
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
      expect(tabs()).toBe('Все 2 · С вопросами 1 · Правки человека 0 · ИИ 0 · ИИ заменил 0 · С замечаниями 0')
      // Проверять рано: «Проверить» и «Отправить на модерацию» не в шапке (в меню «⋯» недоступны), главная — «Ответить на 1».
      expect(checkButton()).toBeNull()
      expect(peekMore(() => [moreItem('Проверить').disabled, moreItem('Отправить на модерацию').disabled])).toEqual([true, true])
      expect(answerButton()?.textContent).toBe('Ответить на 1')
      // Причина — в окошке ячейки, под шапкой.
      await openCell(user, 'Итого пар', 2)
      expect(popNotes()).toContain('итого 125 не делится на 10 коробок')
    })

    it('коробки очищены после пар, посчитанных из итого, — пары в коробке очищаются, итого остаётся', async () => {
      const { user } = await openFile(counts())
      allColumns()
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
      allColumns()
      await user.type(within(await openCell(user, 'Количество пар в одной коробке', 2)).getByRole('textbox'), '12{Enter}')
      expect(tableCell(2, 'Итого пар')).toBe('120')

      const input = within(await openCell(user, 'Количество коробок', 2)).getByRole('textbox')
      await user.clear(input)
      await user.keyboard('{Enter}')

      expect(tableCell(2, 'Итого пар')).toBe('—')
      expect(statusClass(tableTd(2, 'Итого пар'))).toBe('')
      expect(tableCell(2, 'Пар в коробке')).toBe('12')
    })

    it('«Наименование» пустое без вопроса: текст вписывается руками, Delete снова делает пустым, но не вопросом', async () => {
      const data = counts()
      data.fields.splice(1, 0, { key: 'name', title: 'Наименование' })
      for (const row of data.rows) row.cells.name = cell('', '', 'ok')
      const { user } = await openFile(data)
      allColumns()
      expect(tableCell(2, 'Наименование')).toBe('—')

      await user.type(within(await openCell(user, 'Наименование', 2)).getByRole('textbox'), 'Кроссовки женские{Enter}')
      expect(tableCell(2, 'Наименование')).toBe('Кроссовки женские')
      // Вписанное — только в свою строку: «с таким текстом» у «Наименования» нет (текст из файла пуст у всех).
      expect(tableCell(3, 'Наименование')).toBe('—')

      // Окошко закрылось, фокус снова на ячейке (щелчок по активной открыл бы окошко заново).
      await user.keyboard('{Delete}')
      expect(tableCell(2, 'Наименование')).toBe('—')
      expect(statusClass(tableTd(2, 'Наименование'))).toBe('')
    })
  })

  describe('вопросы: чипы, бейджи столбцов, область ответа, переход', () => {
    // Вкладка «Вопросы» боковой панели: кнопки решений — «{задание}: в N строках в файле «текст» (или пусто), {причина — что сделать}».
    const askPanel = () => sidePanel('Вопросы')
    const groupLabels = () => within(askPanel()).queryAllByRole('button').map((button) => button.getAttribute('aria-label'))

    it('решения по столбцам во вкладке «Вопросы» (открыта по умолчанию): щелчок по решению — окошко первой его ячейки', async () => {
      const { user } = await openFile()

      expect(sideTab('Вопросы').getAttribute('aria-selected')).toBe('true')
      // Причина (note первой ячейки решения) и что сделать — после первой строки.
      expect(groupLabels()).toEqual([
        'Выберите материал верха: в 2 строках в файле «иск. кожа», не узнали материал — выберите вариант',
        'Выберите пол: в 2 строках в файле пусто, выберите вариант',
        'Проверьте размерный ряд: в 1 строке в файле «36--41», проверьте размеры',
      ])
      // Заголовок карточки — задание, под ним — в скольких строках не заполнено (у количеств — не сходится).
      expect(within(askPanel()).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Выберите материал верха', 'Выберите пол', 'Проверьте размерный ряд'])
      expect(Array.from(askPanel().querySelectorAll('.mk-ask-sub'), (el) => el.textContent)).toEqual(['не заполнено в 2 строках', 'не заполнено в 2 строках', 'не заполнено в 1 строке'])

      await user.click(within(askPanel()).getByRole('button', { name: /^Выберите пол:/ }))
      expectOpen('Пол', 3)

      await user.click(within(askPanel()).getByRole('button', { name: /^Проверьте размерный ряд:/ }))
      expectOpen('Размеры', 3)
    })

    it('вкладка «Вопросы»: задание по полю; вопросов нет — «Вопросов нет», ни решений, ни бейджей в шапке таблицы', async () => {
      await openFile(counts())
      expect(groupLabels()).toEqual([
        'Укажите, детская ли обувь: в 1 строке в файле пусто, выберите вариант',
        'Проверьте количество пар в коробке: в 1 строке в файле пусто, впишите значение',
      ])
      cleanup()

      await openFile(answered())
      expect(groupLabels()).toEqual([])
      expect(within(askPanel()).getByText('Вопросов нет')).toBeTruthy()
      expect(within(askPanel()).queryByRole('progressbar')).toBeNull()
      expect(document.querySelector('.mk-col-ask')).toBeNull()
    })

    it('число вопросов в заголовке — текст, не кнопка; к вопросам столбца — фильтр «Только вопросы» → «Показать N и выделить»: выделены вопросы, активная — первая, окошко не открыто', async () => {
      const { user } = await openFile()
      const header = filterButton('Материал верха').closest('th') as HTMLElement
      const count = header.querySelector('.mk-col-ask') as HTMLElement
      expect(count.firstChild?.textContent).toBe('2')
      expect(count.tagName).toBe('SPAN')
      expect(screen.queryByRole('button', { name: /^Заполнить столбец/ })).toBeNull()

      await openFilter(user, 'Материал верха')
      expect(onlyAsksBox().checked).toBe(true)
      await user.click(showButton())

      noDialog()
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2'])
      expect(activeCell()).toBe('Материал верха, строка 1')
      expect(document.activeElement).toBe(cellButton('Материал верха', 2))
    })

    it('фильтр «Только вопросы»: выделены все вопросы столбца, активная — первая по таблице (заполненный вопрос тоже); один вопрос — Enter открывает его окошко', async () => {
      const data = sample()
      data.rows[2].cells.sizes = cell('', '', 'ask')
      data.rows[3].cells.sizes = cell('', '', 'ask')
      const { user } = await openFile(data)

      // Размеры строки 3 — вопрос с текстом, строк 4 и 5 — пустые.
      await openFilter(user, 'Размеры')
      expect(showButton().textContent).toBe('Показать 3 и выделить')
      await user.click(showButton())
      expect(selected()).toEqual(['Размеры, строка 2', 'Размеры, строка 3', 'Размеры, строка 4'])
      expect(activeCell()).toBe('Размеры, строка 2')
      noDialog()
      cleanup()

      const { user: again } = await openFile()
      await openFilter(again, 'Размеры')
      await again.click(showButton())
      expect(selected()).toEqual(['Размеры, строка 2'])
      noDialog()
      await again.keyboard('{Enter}')
      expectOpen('Размеры', 3)
    })

    it('фильтр: среди вопросов отмечено только «(пусто)» — выделена одна пустая ячейка, окошко не открыто; Enter — её окошко, ответ только в неё', async () => {
      const data = sample()
      data.rows[2].cells.sizes = cell('', '', 'ask')
      const { user } = await openFile(data)

      await openFilter(user, 'Размеры')
      await bySource(user)
      expect(filterItems()).toEqual(['☑ «36--41» 1', '☑ (пусто) 1'])
      await user.click(valueBox('«36--41»'))
      await user.click(showButton())

      expect(filterChip()).toBe('Размеры: в файле (пусто) · вопросы')
      expect(selected()).toEqual(['Размеры, строка 3'])
      noDialog()
      await user.keyboard('{Enter}')
      expectOpen('Размеры', 4)
      const popup = dialog('Размеры')
      await user.type(within(popup).getByRole('textbox'), '41{Enter}')
      // Видимых вопросов под ручным фильтром не осталось — как без фильтра: ниже в «Размерах» вопросов нет, по кругу
      // верх строки 2: открыта одна эта ячейка, ручной фильтр её скрывал — снят.
      expect(filterChip()).toBeNull()
      expect(selected()).toEqual(['Материал верха, строка 1'])
      expectOpen('Материал верха', 2)
      await backToTable(user)
      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Размеры'))).toEqual(['36-40', '36--41', '41', '38'])
    })

    // Верх строки 4 — другой текст («замша»), тоже пустой вопрос: решение «иск. кожа» его не берёт, весь столбец — берёт.
    function suede() {
      const data = sample()
      data.rows[2].cells.upper = cell('замша', '', 'ask')
      return data
    }

    it('пустые вопросы столбца (под «Вопросы» Ctrl+Пробел) — заполняются, заполненные не трогаются; тексты разные — ни один вариант «Куда» не выбран', async () => {
      const { user } = await openFile(suede())
      // Под «Вопросы» строка 5 (верх «как есть») скрыта: Ctrl+Пробел выделяет вопросы верха строк 2–4.
      await pickFilter(user, 'С вопросами')
      await selectColumn(user, 'Материал верха', 2)
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2', 'Материал верха, строка 3'])
      await user.keyboard('{Enter}')
      // Текст в файле у выделенных разный — ни «С таким текстом» (строки 2, 3, 5), ни «Весь столбец» выделение не описывают.
      expect(whereOptions()).toEqual(['Эта ячейка', 'С таким текстом · 3', 'Весь столбец · 4'])
      expect(whereOn()).toBeNull()
      expect(popNote()).toBe('Выбор заполнит 3 ячейки')
      await user.click(within(dialog('Материал верха')).getByRole('option', { name: 'Шёлк' }))
      await backToTable(user)
      await pickFilter(user, 'Все')

      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Материал верха'))).toEqual(['Шёлк', 'Шёлк', 'Шёлк', 'иск. кожа'])
      // Строка 2 без вопросов; в строках 3, 4 остались вопросы пола (и размеров).
      expect(tabs()).toBe('Все 4 · С вопросами 2 · Правки человека 3 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
    })

    it('весь столбец (Ctrl+Пробел) — меняет и заполненные ячейки', async () => {
      const { user } = await openFile()
      await selectColumn(user, 'Материал верха', 2)
      await user.keyboard('{Enter}')
      // У всех ячеек столбца один текст «иск. кожа» — весь столбец и есть «С таким текстом»: он выбран, «Весь столбец» нет.
      expect(whereOptions()).toEqual(['Эта ячейка', 'С таким текстом · 4'])
      expect(whereOn()).toBe('С таким текстом · 4')
      expect(popNote()).toBeNull()
      await user.click(within(dialog('Материал верха')).getByRole('option', { name: 'Шёлк' }))
      await backToTable(user)

      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Материал верха'))).toEqual(['Шёлк', 'Шёлк', 'Шёлк', 'Шёлк'])
      await act(async () => undefined)
      expect(tabs()).toBe('Все 4 · С вопросами 2 · Правки человека 4 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
    })

    it('решение «иск. кожа» — только та же ошибка (не «замша»)', async () => {
      const { user } = await openFile(suede())

      await fillDecision(user, /^Выберите материал верха: в \d+ строк\S* в файле «иск\. кожа»/, 'Шёлк')
      await backToTable(user)

      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Материал верха'))).toEqual(['Шёлк', 'Шёлк', 'выберите', 'иск. кожа'])
    })

    it('одна ячейка без такой же ошибки — тот же текст есть в других строках, но по умолчанию «Эта ячейка»: выбор только в неё', async () => {
      const { user } = await openFile()
      // Строка 5: «иск. кожа» как есть — тот же текст ещё в строках 2–4 с другими значениями.
      const popup = await openCell(user, 'Материал верха', 5)
      expect(whereOptions()).toEqual(['Эта ячейка', 'С таким текстом · 4'])
      expect(whereOn()).toBe('Эта ячейка')
      expect(selected()).toEqual(['Материал верха, строка 4'])
      expect(popNote()).toBeNull()

      await user.click(within(popup).getByRole('option', { name: 'Шёлк' }))

      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Материал верха'))).toEqual(['выберите', 'выберите', 'Искусственная кожа', 'Шёлк'])
    })

    it('заполненная ячейка и пустая (Ctrl+щелчок) — текст из поля окошка в обе', async () => {
      const data = sample()
      data.rows[2].cells.sizes = cell('', '', 'ask')
      const { user } = await openFile(data)

      await selectCells(user, 'Размеры', [2, 4])
      await fillSelectedText(user, '41')
      await backToTable(user)

      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Размеры'))).toEqual(['41', '36--41', '41', '38'])
    })

    it('кроме «Ячейки» вариантов нет — переключателя «Куда» нет; ответ — в ячейку', async () => {
      const data = sample()
      data.rows = data.rows.slice(0, 1)
      const { user } = await openFile(data)
      allColumns()

      // Размеры: текстовое поле (нет «Такой же текст»), пустых нет, строка одна.
      const popup = await openCell(user, 'Размеры', 2)
      expect(within(popup).queryByRole('radiogroup')).toBeNull()
      expect(within(popup).queryByRole('radio')).toBeNull()
      expect(within(popup).queryByText(/^Куда/)).toBeNull()
      await user.clear(within(popup).getByRole('textbox'))
      await user.type(within(popup).getByRole('textbox'), '37{Enter}')
      expect(tableCell(2, 'Размеры')).toBe('37')
    })

    it('массовая правка коробок (решение «(пусто)», Ctrl+Enter) пересчитывает итого в каждой затронутой строке', async () => {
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
      allColumns()
      const popup = await openDecision(user, 'Проверьте количество коробок: в 2 строках в файле пусто, впишите значение')
      expect(selected()).toEqual(['Количество коробок, строка 1', 'Количество коробок, строка 2'])

      await user.type(within(popup).getByRole('textbox', { name: 'Количество коробок, строка 1' }), '10')
      await ctrlEnter(user)
      await backToTable(user)

      expect([2, 3, 4].map((row) => tableCell(row, 'Коробок'))).toEqual(['10', '10', '3'])
      expect([2, 3, 4].map((row) => tableCell(row, 'Итого пар'))).toEqual(['120', '60', '6'])
      expect(statusClass(tableTd(2, 'Итого пар'))).toBe('mk-fixed')
      expect(statusClass(tableTd(4, 'Итого пар'))).toBe('')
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
    it('«Вопросы», «Правки человека», «ИИ» показывают свои строки с исходными номерами; выбранный фильтр отмечен', async () => {
      // Правка человека — марка строки 3; верх строки 4 и марку строки 5 исправил словарь: это не правки человека.
      const data = sample()
      data.rows[1].cells.brand = cell('Nike', 'Adidas', 'fixed', { by: 'человек' })
      data.rows[3].cells.brand = cell('adidas', 'Adidas', 'fixed')
      const { user } = await openFile(data)

      // Фильтры по порядку, у каждого — число строк.
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(currentFilter()).toBe('Все')

      await pickFilter(user, 'С вопросами')
      expect(currentFilter()).toBe('С вопросами')
      expect(visibleRows()).toEqual([['Строка 2 в файле', '1'], ['Строка 3 в файле', '2'], ['Строка 4 в файле', '3']])

      await pickFilter(user, 'Правки человека')
      expect(visibleRows()).toEqual([['Строка 3 в файле', '2']])
      expect(tableCell(3, 'Торговая марка')).toBe('Adidas')
      // Выбран один пункт — «Правки человека» (отмечен в списке, подпись на кнопке).
      expect(currentFilter()).toBe('Правки человека')
      await user.click(rowsButton())
      expect(rowsItems().map((item) => item.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false', 'true', 'false', 'false', 'false'])
      await user.keyboard('{Escape}')

      await pickFilter(user, 'ИИ')
      expect(visibleRows()).toEqual([['Строка 2 в файле', '1']])
      expect(currentFilter()).toBe('ИИ')

      await pickFilter(user, 'Все')
      expect(visibleRows().map(([, no]) => no)).toEqual(['1', '2', '3', '4'])
      expect(currentFilter()).toBe('Все')
    })

    it('«ИИ заменил» — строки, где ИИ по фото заменил вид (was); в окошке — «было: …»; выбор человека убирает замену, отмена возвращает', async () => {
      const data = sample({ fields: [...sample().fields, { key: 'kind', title: 'Вид обуви', options: ['Туфли', 'Ботинки', 'Кроссовки'] }] })
      for (const row of data.rows) row.cells.kind = cell('туфли', 'Туфли', 'ok')
      data.rows[1].cells.kind = cell('туфли', 'Ботинки', 'ai', { by: 'Claude Sonnet 5.5 · фото', was: 'Туфли' })
      data.rows[3].cells.kind = cell('туфли', 'Кроссовки', 'ai', { by: 'Claude Sonnet 5.5 · фото', was: 'Туфли' })
      const { user } = await openFile(data)
      allColumns()

      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 0 · ИИ 3 · ИИ заменил 2 · С замечаниями 0')
      await pickFilter(user, 'ИИ заменил')
      expect(visibleRows()).toEqual([['Строка 3 в файле', '2'], ['Строка 5 в файле', '4']])

      const popup = await openCell(user, 'Вид обуви', 3)
      expect(popNotes()).toEqual(['Из файла поставщика | строка 3', 'Решил ИИ: Claude Sonnet 5.5 · фото', 'ИИ заменил по фото, было: Туфли'])
      expect(popSourceBox().closest('[role="dialog"]')).toBe(popup)
      // «туфли» во всех строках — отвечаем только этой ячейке.
      await thisCell(user)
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
      await pickFilter(user, 'С вопросами')
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле', 'Строка 3 в файле', 'Строка 4 в файле'])

      // Строка 2: единственный вопрос — верх («Эта ячейка» — строка 3 не тронута).
      const popup = await openCell(user, 'Материал верха', 2)
      await thisCell(user)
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
      expect(tabs()).toBe('Все 4 · С вопросами 2 · Правки человека 2 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
    })

    it('«Правки человека»: строка с пересчитанным количеством (расчёт) — да, только словарь — нет', async () => {
      const data = counts()
      data.rows[0].cells.totalPairs = cell('', '120', 'fixed', { by: 'расчёт', note: 'посчитано: коробок × пар в коробке' })
      data.rows[1].cells.boxes = cell('5', '5', 'fixed', { by: '' })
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

      expect(currentFilter()).toBe('Все')
      expectOpen('Материал верха', 3)
    })
  })

  describe('активная ячейка и выделение', () => {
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

    it('щелчок мимо — по пустому месту страницы — снимает активную ячейку и выделение; боковая панель и кнопки их не снимают', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Материал верха', 2))
      await shiftClick(user, cellButton('Материал верха', 4))
      const three = ['Материал верха, строка 1', 'Материал верха, строка 2', 'Материал верха, строка 3']

      // Боковая панель показывает активную строку, кнопка работает с выделенным — они не «мимо».
      await user.click(screen.getByRole('complementary', { name: 'Боковая панель' }))
      await user.click(screen.getByRole('tab', { name: /^Строка/ }))
      expect([activeCell(), selected()]).toEqual(['Материал верха, строка 3', three])

      // Пустое место под строками таблицы.
      await user.click(grid().closest('.mk-table-wrap')!)
      expect([activeCell(), selected()]).toEqual([null, []])

      // Ячейка без кнопки («№») — тоже мимо; окошко открытой ячейки при этом закрывается.
      await user.dblClick(cellButton('Пол', 5))
      expectOpen('Пол', 5)
      await user.click(grid().querySelector('td.mk-row-no')!)
      noDialog()
      expect([activeCell(), selected()]).toEqual([null, []])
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

      await pickFilter(user, 'С вопросами')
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
      await pickFilter(user, 'С вопросами')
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

    // Ctrl+C и Ctrl+V — события буфера обмена на ячейке с фокусом (jsdom своего буфера не даёт: он подменён).
    const copied = () => {
      const setData = vi.fn()
      const untouched = fireEvent.copy(document.activeElement!, { clipboardData: { setData } })
      return untouched ? undefined : setData.mock.calls[0]
    }
    const paste = (text: string, target: Element = document.activeElement!) => fireEvent.paste(target, { clipboardData: { getData: () => text } })
    const column = (title: string) => [2, 3, 4, 5].map((row) => tableCell(row, title))
    const undone = () => (screen.getByRole('button', { name: 'Отменить правку' }) as HTMLButtonElement).disabled
    // Тост вставки («Заполнена» без числа — статус строки).
    const filledToast = () => screen.queryByText(/^Заполнен\S* \d/)?.textContent

    it('Ctrl+C: значение активной ячейки; несколько выделенных в столбце — столбиком; фокус не на ячейке — копирование браузера', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Торговая марка', 5))
      expect(copied()).toEqual(['text/plain', 'Adidas'])

      await user.click(cellButton('Торговая марка', 3))
      await user.keyboard('{Shift>}{ArrowDown}{ArrowDown}{/Shift}')
      expect(copied()).toEqual(['text/plain', 'Nike\nNike\nAdidas'])

      sideTab('Вопросы').focus()
      expect(copied()).toBeUndefined()
    })

    it('Ctrl+V: значение в активную ячейку списка — как записано в списке сайта; Ctrl+Z возвращает; тоста нет', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Торговая марка', 2))
      paste(' adidas \r\n')

      expect(column('Торговая марка')).toEqual(['Adidas', 'Nike', 'Nike', 'Adidas'])
      expect(statusClass(tableTd(2, 'Торговая марка'))).toContain('mk-fixed')
      expect(filledToast()).toBeUndefined()
      expect(document.activeElement).toBe(cellButton('Торговая марка', 2))

      await user.keyboard('{Control>}z{/Control}')
      expect(column('Торговая марка')).toEqual(['Nike', 'Nike', 'Nike', 'Adidas'])
    })

    it('Ctrl+V: одно значение — во все выделенные ячейки столбца, одной записью истории; «Отменить» в тосте возвращает', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Торговая марка', 2))
      await user.keyboard('{Shift>}{ArrowDown}{ArrowDown}{/Shift}')
      paste('Adidas')

      expect(column('Торговая марка')).toEqual(['Adidas', 'Adidas', 'Adidas', 'Adidas'])
      expect(filledToast()).toBe('Заполнены 3 ячейки')

      await user.click(screen.getByRole('button', { name: 'Отменить' }))
      expect(column('Торговая марка')).toEqual(['Nike', 'Nike', 'Nike', 'Adidas'])
    })

    it('Ctrl+V: значения нет в списке поля — ничего не вставлено, сообщение; следующая удачная вставка его убирает', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Торговая марка', 2))
      await user.keyboard('{Shift>}{ArrowDown}{/Shift}')
      paste('Adidas\nPuma')

      expect(column('Торговая марка')).toEqual(['Nike', 'Nike', 'Nike', 'Adidas'])
      expect(screen.getByText('Не вставлено: значения «Puma» нет в списке поля «Торговая марка»')).toBeTruthy()
      expect(undone()).toBe(true)

      paste('Adidas')
      expect(column('Торговая марка')).toEqual(['Adidas', 'Adidas', 'Nike', 'Adidas'])
      expect(screen.queryByText(/^Не вставлено/)).toBeNull()
    })

    it('Ctrl+V: столбик значений (из Excel — первый столбец) — вниз от выделенной ячейки; не поместившиеся — в тосте', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Размеры', 3))
      paste('37-1\tлишний столбец\r\n38-2\r\n39-3\r\n')
      expect(column('Размеры')).toEqual(['36-40', '37-1', '38-2', '39-3'])
      expect(filledToast()).toBe('Заполнены 3 ячейки')

      await user.click(cellButton('Размеры', 4))
      paste('40-1\n41-1\n42-1')
      expect(column('Размеры')).toEqual(['36-40', '37-1', '40-1', '41-1'])
      expect(filledToast()).toBe('Заполнены 2 ячейки, не поместилось значений: 1')

      // Один Ctrl+Z — одна вставка.
      await user.keyboard('{Control>}z{/Control}')
      expect(column('Размеры')).toEqual(['36-40', '37-1', '38-2', '39-3'])
    })

    it('Ctrl+V: то же значение и пустой буфер ничего не меняют — истории и сохранения нет; вставка в поле окошка таблицу не трогает', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Торговая марка', 5))
      paste('Adidas')
      paste('')
      paste(' \n')
      expect(undone()).toBe(true)
      expect(statusClass(tableTd(5, 'Торговая марка'))).not.toContain('mk-fixed')

      await user.keyboard('{Enter}')
      paste('Nike', screen.getByRole('combobox', { name: 'Поиск по списку' }))
      expect(column('Торговая марка')).toEqual(['Nike', 'Nike', 'Nike', 'Adidas'])
      expect(undone()).toBe(true)
      expect(saveFile).not.toHaveBeenCalled()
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

    it('F8 срабатывает и с фокусом в боковой панели; у главной кнопки aria-keyshortcuts="F8"', async () => {
      const { user } = await openFile()
      expect(answerButton()?.getAttribute('aria-keyshortcuts')).toBe('F8')

      sideTab('Вопросы').focus()
      await user.keyboard('{F8}')

      expectOpen('Материал верха', 2)
      expect(activeCell()).toBe('Материал верха, строка 1')
      // Окошко одной ячейки — на «Эта ячейка», хотя «иск. кожа» во всех 4 строках.
      expect(whereOn()).toBe('Эта ячейка')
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

      await pickFilter(user, 'С вопросами')
      expect(grid().classList.contains('mk-filtered')).toBe(true)
      expect(selected()).toEqual(['Торговая марка, строка 3'])

      await pickFilter(user, 'Все')
      expect(grid().classList.contains('mk-filtered')).toBe(false)
      // Активная — строка 5 файла (под «Вопросы» скрыта), выделена и видимая там строка 4: выделение снимается целиком.
      await user.click(cellButton('Торговая марка', 4))
      await shiftClick(user, cellButton('Торговая марка', 5))
      expect(selected()).toEqual(['Торговая марка, строка 3', 'Торговая марка, строка 4'])
      await pickFilter(user, 'С вопросами')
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
        expect(currentFilter()).toBe('ИИ')
        expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле'])
      })
    })

    it('выделение — только по видимым строкам: строка ушла из «Вопросы» (отмена) — её ячейка не выделена, не считается и не заполняется', async () => {
      const { user } = await openFile()
      // Марка строки 5 очищена — вопрос, строка 5 видна под «Вопросы».
      await user.click(cellButton('Торговая марка', 5))
      await user.keyboard('{Delete}')
      await pickFilter(user, 'С вопросами')
      await user.click(cellButton('Пол', 2))
      fireEvent.keyDown(cellButton('Пол', 2), { key: ' ', code: 'Space', ctrlKey: true })
      expect(selected()).toEqual(['Пол, строка 1', 'Пол, строка 2', 'Пол, строка 3', 'Пол, строка 4'])

      // Отмена очистки: строка 5 снова без вопросов и уходит из фильтра — выделены три видимые.
      await user.keyboard('{Control>}z{/Control}')
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле', 'Строка 3 в файле', 'Строка 4 в файле'])
      expect(selected()).toEqual(['Пол, строка 1', 'Пол, строка 2', 'Пол, строка 3'])

      await user.keyboard('{Enter}')
      expect(popNote()).toBe('Выбор заполнит 3 ячейки')
      await user.click(within(dialog('Пол')).getByRole('option', { name: 'Мужской' }))
      await backToTable(user)
      await pickFilter(user, 'Все')

      // Строка 5 (скрытая на момент выбора) не тронута.
      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Пол'))).toEqual(['Мужской', 'Мужской', 'Мужской', 'Женский'])
    })

    it('выделены две, одна строка ушла из фильтра (отмена) — Delete на оставшейся видимой выделенной срабатывает', async () => {
      const { user } = await openFile()
      // Марка строки 5 очищена — вопрос, строка 5 видна под «Вопросы».
      await user.click(cellButton('Торговая марка', 5))
      await user.keyboard('{Delete}')
      await pickFilter(user, 'С вопросами')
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
      expect(answerButton()?.textContent).toBe('Ответить на 3')
      expect(asksLeft()).toBe(3)

      await user.click(cellButton('Пол', 5))
      await user.keyboard('{Delete}')

      expect(tableCell(5, 'Пол')).toBe('выберите')
      expect(statusClass(tableTd(5, 'Пол'))).toBe('mk-ask')
      expect(answerButton()?.textContent).toBe('Ответить на 4')
      expect(asksLeft()).toBe(4)

      await user.keyboard('{Control>}z{/Control}')
      expect(tableCell(5, 'Пол')).toBe('Женский')
      expect(statusClass(tableTd(5, 'Пол'))).toBe('')
      expect(answerButton()?.textContent).toBe('Ответить на 3')
      expect((screen.getByRole('button', { name: 'Отменить правку' }) as HTMLButtonElement).disabled).toBe(true)

      // Текстовое поле — «укажите».
      await user.click(cellButton('Размеры', 5))
      await user.keyboard('{Delete}')
      expect(tableCell(5, 'Размеры')).toBe('укажите')
      expect(statusClass(tableTd(5, 'Размеры'))).toBe('mk-ask')
    })

    it('Delete по пустой ячейке ничего не делает: ни вопрос, ни пустая без вопроса не меняются, истории нет', async () => {
      const { user } = await openFile(counts())
      allColumns()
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

      it('меню «⋯» (Ещё действия): окошко ячейки не открывается, меню открыто', async () => {
        const { user } = await openFile()
        await user.click(moreButton())
        moreItem('Оценить по фото').focus()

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

    it('кнопки «отменить» и «вернуть» — значки в шапке файла слева от «⋯», с подсказками клавиш; при открытии файла обе недоступны', async () => {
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
      expect(headActions().contains(undoButton())).toBe(true)
      expect(headActions().contains(redoButton())).toBe(true)
      expect(undoButton().compareDocumentPosition(redoButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(redoButton().compareDocumentPosition(moreButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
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

    it('заполнение решения отменяется одним шагом, повтор возвращает его', async () => {
      const { user } = await openFile()
      await fillDecision(user, /^Выберите материал верха:/, 'Текстиль')
      // После заполнения открылось следующее решение под своим фильтром — закрываем и снимаем фильтр.
      await backToTable(user)
      expect(uppers()).toEqual(['Текстиль', 'Текстиль', 'Искусственная кожа', 'иск. кожа'])

      await user.click(undoButton())

      expect(uppers()).toEqual(['выберите', 'выберите', 'Искусственная кожа', 'иск. кожа'])
      expect(tabs()).toBe(initialSummary)

      await user.click(redoButton())

      expect(uppers()).toEqual(['Текстиль', 'Текстиль', 'Искусственная кожа', 'иск. кожа'])
    })

    it('Ctrl+Z отменяет заполнение решения, Ctrl+Shift+Z возвращает', async () => {
      const { user } = await openFile()
      await fillDecision(user, /^Выберите материал верха:/, 'Текстиль')
      await backToTable(user)

      ctrlZ()

      expect(uppers()).toEqual(['выберите', 'выберите', 'Искусственная кожа', 'иск. кожа'])

      ctrlZ(document.body, { key: 'Z', shiftKey: true })

      expect(uppers()).toEqual(['Текстиль', 'Текстиль', 'Искусственная кожа', 'иск. кожа'])
    })

    it('правки ячейкой, решением и столбцом отменяются и возвращаются по шагу', async () => {
      const { user } = await openFile()
      // Одна ячейка-вопрос; дальше открылся вопрос строки 3 — закрываем.
      let popup = await openCell(user, 'Материал верха', 2)
      await thisCell(user)
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))
      await user.keyboard('{Escape}')
      // Одна ячейка не вопрос — ответ только в неё.
      popup = await openCell(user, 'Материал верха', 4)
      await thisCell(user)
      await user.click(within(popup).getByRole('option', { name: 'Шёлк' }))
      // Решение «(пусто)» в поле.
      await fillDecision(user, /^Выберите пол:/, 'Женский')
      await backToTable(user)
      // Весь столбец марки.
      await selectColumn(user, 'Торговая марка', 5)
      await fillSelected(user, 'Nike')
      await backToTable(user)

      for (let step = 0; step < 4; step++) await user.click(undoButton())
      expect(tabs()).toBe(initialSummary)
      for (let step = 0; step < 4; step++) await user.click(redoButton())
      expect(uppers()).toEqual(['Текстиль', 'выберите', 'Шёлк', 'иск. кожа'])
    })

    it('заполнение всего столбца (Ctrl+Пробел, выбор пункта) отменяется одним шагом', async () => {
      const { user } = await openFile()
      await selectColumn(user, 'Материал верха', 2)
      await fillSelected(user, 'Шёлк')
      await backToTable(user)
      expect(uppers()).toEqual(['Шёлк', 'Шёлк', 'Шёлк', 'Шёлк'])

      await user.click(undoButton())

      expect(uppers()).toEqual(['выберите', 'выберите', 'Искусственная кожа', 'иск. кожа'])
      expect(tabs()).toBe(initialSummary)
      expect(enabled()).toEqual([false, true])
    })

    it('заполнение пустых коробок отменяется одним шагом вместе с пересчитанным итого', async () => {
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
      allColumns()
      await selectCells(user, 'Количество коробок', [2, 3])
      await fillSelectedText(user, '10')
      await backToTable(user)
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

  describe('проверка таблицы', () => {
    const checkButton = () => stageAction('Проверить') as HTMLButtonElement
    const remarks: MarkingRemark[] = [
      { rows: [3], field: 'gender', text: 'Размеры детские, а пол не указан', suggestion: 'Женский', byPhoto: true },
      { rows: [5], field: 'upper', text: 'В файле «иск. кожа», значение не из списка' },
    ]

    it('с вопросами «Проверить» в шапке нет — вместо неё главная «Ответить на N», в меню «⋯» «Проверить» недоступна с причиной; без вопросов — «Проверить» доступна и главная', async () => {
      await openFile()
      expect(within(headActions()).queryByRole('button', { name: 'Проверить' })).toBeNull()
      expect(answerButton()?.textContent).toBe('Ответить на 3')
      expect(answerButton()?.classList.contains('secondary')).toBe(false)
      expect(mainButton()).toBe(answerButton())
      expect(screen.queryByText(/ответьте на/)).toBeNull()
      expect(peekMore(() => moreItem('Проверить').disabled)).toBe(true)
      expect(moreNote('Проверить')).toBe('сначала ответьте на вопросы сайта')
      cleanup()

      await openFile(answered())
      expect(answerButton()).toBeNull()
      expect(checkButton().disabled).toBe(false)
      expect(checkButton().getAttribute('title')).toBeNull()
      expect(checkButton().getAttribute('aria-describedby')).toBeNull()
      // Без вопросов «Проверить» — главная (primary: без класса secondary) и в меню не повторяется.
      expect(checkButton().classList.contains('secondary')).toBe(false)
      expect(mainButton()).toBe(checkButton())
      expect(moreLabels()).not.toContain('Проверить')
    })

    it('«Ответить на N» — N решений, уменьшается после ответа; щелчок — первое решение: фильтр, выделены все его ячейки, окошко первой', async () => {
      const { user } = await openFile()
      // Решения sample(): «иск. кожа» в верхе (строки 2, 3), пустой пол (строки 3, 4), размеры строки 3.
      expect(answerButton()?.textContent).toBe('Ответить на 3')

      await user.click(answerButton() as HTMLElement)
      expectOpen('Материал верха', 2)
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2'])
      expect(filterChip()).toBe('Материал верха: в файле “иск. кожа” · вопросы')

      // Решение целиком (выбор пункта): верх строк 2 и 3 — осталось два решения.
      await user.click(within(dialog('Материал верха')).getByRole('option', { name: 'Текстиль' }))

      expect(answerButton()?.textContent).toBe('Ответить на 2')
      expect(tabCount('С вопросами')).toBe(2)
      await user.keyboard('{Escape}')
      await user.click(answerButton() as HTMLElement)
      expectOpen('Пол', 3)
    })

    // Было: «Осталось N решение/решения/решений» и «Показано N из N строк» в строке состояния. Строки состояния нет:
    // склонение решений — в подписи вкладки «Вопросы» скрытой панели, «Показано…» — при фильтре, число решений — в пути.
    it('склонение «решение / решения / решений» (полоса скрытой панели) и «строки / строк» («Показано…» при фильтре); путь и вкладка «Вопросы»', async () => {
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
      const cases: [number, string, string, string, string][] = [
        // Во вкладке «Вопросы» — «Сделано X из N · осталось N» без склоняемого слова; под заданием карточки — «в N строке / строках».
        [1, 'Показать панель: Вопросы, 1 решение', 'Показано 1 из 1 строки', 'Сделано 0 из 1 · осталось 1', 'не заполнено в 1 строке'],
        [2, 'Показать панель: Вопросы, 2 решения', 'Показано 2 из 2 строк', 'Сделано 0 из 2 · осталось 2', 'не заполнено в 2 строках'],
        [5, 'Показать панель: Вопросы, 5 решений', 'Показано 5 из 5 строк', 'Сделано 0 из 5 · осталось 5', 'не заполнено в 5 строках'],
        [11, 'Показать панель: Вопросы, 11 решений', 'Показано 11 из 11 строк', 'Сделано 0 из 11 · осталось 11', 'не заполнено в 11 строках'],
        [21, 'Показать панель: Вопросы, 21 решение', 'Показано 21 из 21 строки', 'Сделано 0 из 21 · осталось 21', 'не заполнено в 21 строке'],
        [22, 'Показать панель: Вопросы, 22 решения', 'Показано 22 из 22 строк', 'Сделано 0 из 22 · осталось 22', 'не заполнено в 22 строках'],
      ]
      try {
        for (const [n, left, rows, progress, sub] of cases) {
          const { user } = await openFile(withAsks(n))
          expect(asksLeft(), String(n)).toBe(n)
          expect(sidePanel('Вопросы').querySelector('.mk-side-progress p')?.textContent, String(n)).toBe(progress)
          expect(sidePanel('Вопросы').querySelector('.mk-ask-sub')?.textContent, String(n)).toBe(sub)
          expect(answerButton()?.textContent).toBe(`Ответить на ${n}`)
          // Все строки с вопросами: под «С вопросами» показаны все n.
          await pickFilter(user, 'С вопросами')
          expect(shownStatus(), String(n)).toBe(rows)
          await user.click(screen.getByRole('button', { name: 'Скрыть панель' }))
          expect(screen.getByRole('button', { name: left }), String(n)).toBeTruthy()
          cleanup()
          localStorage.removeItem('marking.sideHidden')
        }
      } finally { localStorage.removeItem('marking.sideHidden') }

      // Вопросов нет — «Вопросы» пройдены; счётчика «Осталось…» нигде нет.
      const none = answered()
      none.rows = none.rows.slice(0, 2)
      await openFile(none)
      expect(asksLeft()).toBe(0)
      expect(pathState('Вопросы')).toBe('пройдено')
      expect(screen.queryByText(/^Осталось/)).toBeNull()
      expect(shownStatus()).toBeNull()
    })

    it('сначала досылает текущие строки, потом проверяет сохранённое; показывает замечания', async () => {
      checkFile.mockResolvedValue({ remarks, checked: 3, ai: { used: ['first'], error: '' } })
      const { user } = await openFile(answered())
      await selectCells(user, 'Материал верха', [2, 3])
      await fillSelected(user, 'Текстиль')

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

    it('выбор в замечании меняет только строки замечания, убирает замечание', async () => {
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
      expect(tabs()).toBe('Все 4 · С вопросами 0 · Правки человека 1 · ИИ 1 · ИИ заменил 0 · С замечаниями 1')
      expect(within(block).getAllByRole('listitem')).toHaveLength(1)
      expect(captions(block)).toEqual(['Строка 4 · Материал верха'])
      noDialog()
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

  describe('скрытие боковой панели', () => {
    const side = () => screen.getByRole('complementary', { name: 'Боковая панель' })
    const work = () => document.querySelector('.mk-work') as HTMLElement
    const hideButton = () => within(side()).getByRole('button', { name: 'Скрыть панель' })
    // Скрыта — полоса из трёх вкладок «Показать панель: …», щелчок открывает панель на этой вкладке.
    const railTab = (name: SideTab) => within(side()).getByRole('button', { name: new RegExp(`^Показать панель: ${name}`) })
    const label = (button: HTMLElement) => button.getAttribute('aria-label')
    const activeRail = () => within(side()).getAllByRole('button').filter((button) => button.classList.contains('active')).map(label)
    const RAIL_NO_COUNTS = ['Показать панель: Вопросы', 'Показать панель: Строка', 'Показать панель: Замечания']
    // sample(): 3 решения, замечаний нет.
    const RAIL_SAMPLE = ['Показать панель: Вопросы, 3 решения', 'Показать панель: Строка', 'Показать панель: Замечания']
    // Скрыта: в панели только вкладки полосы (подписи по порядку), вкладок Segmented и их тел нет, таблица во всю ширину.
    function expectHidden(labels: string[]) {
      expect(within(side()).getAllByRole('button').map(label)).toEqual(labels)
      expect(screen.queryByRole('tablist', { name: 'Боковая панель' })).toBeNull()
      expect(screen.queryByRole('tabpanel')).toBeNull()
      expect(work().classList.contains('mk-side-off')).toBe(true)
    }
    // Открыта на вкладке tab: полосы нет, внизу «Скрыть панель».
    function expectShown(tab: SideTab) {
      expect(work().classList.contains('mk-side-off')).toBe(false)
      expect(screen.getByRole('tablist', { name: 'Боковая панель' })).toBeTruthy()
      expect(screen.getByRole('tabpanel', { name: tab })).toBeTruthy()
      expect(hideButton()).toBeTruthy()
      expect(within(side()).queryByRole('button', { name: /^Показать панель/ })).toBeNull()
    }

    beforeEach(() => localStorage.removeItem('marking.sideHidden'))
    afterEach(() => localStorage.removeItem('marking.sideHidden'))

    it('«Скрыть панель» сворачивает в полосу, активна вкладка, открытая до скрытия; щелчок по вкладке полосы открывает панель на ней', async () => {
      const { user } = await openFile()
      expect(work().classList.contains('mk-side-off')).toBe(false)
      expect(within(side()).queryByRole('button', { name: /^Показать панель/ })).toBeNull()
      sidePanel('Строка')

      await user.click(hideButton())
      expectHidden(RAIL_SAMPLE)
      expect(activeRail()).toEqual(['Показать панель: Строка'])

      await user.click(railTab('Строка'))
      expectShown('Строка')

      await user.click(hideButton())
      await user.click(railTab('Замечания'))
      expectShown('Замечания')

      await user.click(hideButton())
      expect(activeRail()).toEqual(['Показать панель: Замечания'])
      await user.click(railTab('Вопросы'))
      expectShown('Вопросы')
    })

    it('скрытая панель запоминается в localStorage и остаётся скрытой при новом открытии страницы', async () => {
      const { user } = await openFile()
      expect(localStorage.getItem('marking.sideHidden')).not.toBe('1')

      await user.click(hideButton())
      expect(localStorage.getItem('marking.sideHidden')).toBe('1')
      cleanup()

      const second = await openFile()
      expectHidden(RAIL_SAMPLE)

      await second.user.click(railTab('Вопросы'))
      expect(localStorage.getItem('marking.sideHidden')).toBe('0')
      cleanup()

      await openFile()
      expect(screen.getByRole('tablist', { name: 'Боковая панель' })).toBeTruthy()
      expect(work().classList.contains('mk-side-off')).toBe(false)
    })

    it('«Проверить» при скрытой панели открывает её на вкладке «Замечания»; число замечаний — в подписи вкладки полосы', async () => {
      localStorage.setItem('marking.sideHidden', '1')
      checkFile.mockResolvedValue({ remarks: [{ rows: [5], field: 'upper', text: 'В файле «иск. кожа», значение не из списка' }], checked: 3, ai: { used: ['first'], error: '' } })
      const { user } = await openFile(answered())
      // Решений и замечаний нет — подписи без чисел.
      expectHidden(RAIL_NO_COUNTS)

      await user.click(within(headActions()).getByRole('button', { name: 'Проверить' }))

      const block = await findRemarks()
      expect(captions(block)).toEqual(['Строка 4 · Материал верха'])
      expectShown('Замечания')
      expect(localStorage.getItem('marking.sideHidden')).toBe('0')

      await user.click(hideButton())
      expectHidden(['Показать панель: Вопросы', 'Показать панель: Строка', 'Показать панель: Замечания, 1 замечание'])
      expect(activeRail()).toEqual(['Показать панель: Замечания, 1 замечание'])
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
      expect(statusClass(tableTd(5, 'Материал верха'))).toBe('')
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

    it('выбор значения в окошке группы (без области ответа) — во все строки группы, группа уходит', async () => {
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

      expect(currentFilter()).toBe('Все')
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

      await pickFilter(user, 'С замечаниями')

      expect(visibleRows()).toEqual([['Строка 3 в файле', '2'], ['Строка 5 в файле', '4']])
    })

    it('фильтр «Замечания» без проверки — пустая таблица', async () => {
      const { user } = await openFile(answered())

      await pickFilter(user, 'С замечаниями')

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
      expect(tabCount('С замечаниями')).toBe(3)
      cleanup()

      await openFile(withCheck([{ rows: [3], field: 'gender', text: 'Пол не указан', suggestion: 'Женский' }]))
      expect(remarksTitle()).toBe('1 группа · 1 строка')
      expect(tabCount('С замечаниями')).toBe(1)
      cleanup()

      // Пятая строка файла (6) и пять разных значений размеров — пять групп в пяти строках.
      const five = withCheck([2, 3, 4, 5, 6].map((row) => ({ rows: [row], field: 'sizes', text: `Размеры строки ${row}` })))
      five.rows.push({ sourceRow: 6, cells: { ...five.rows[3].cells, sizes: cell('42', '42', 'ok') } })
      await openFile(five)
      expect(captions(remarksRegion())).toHaveLength(5)
      expect(remarksTitle()).toBe('5 групп · 5 строк')
      expect(tabCount('С замечаниями')).toBe(5)
      cleanup()

      // Строка не из таблицы: замечание о строке 99 — группа есть, строки таблицы нет.
      await openFile(withCheck([grouped[0], { rows: [99], field: 'upper', text: 'Нет такой строки' }]))
      expect(captions(remarksRegion())).toHaveLength(2)
      expect(remarksTitle()).toBe('2 группы · 1 строка')
      expect(tabCount('С замечаниями')).toBe(1)
    })

    it('заголовок карточки уменьшается после «Принять» и «Оставить»; отмена возвращает', async () => {
      const { user } = await openFile(withCheck(grouped))

      await user.click(within(group('Строки 2, 3 · Пол · по фото')).getByRole('button', { name: 'Принять' }))

      expect(remarksTitle()).toBe('1 группа · 1 строка')
      expect(tabCount('С замечаниями')).toBe(1)

      await user.click(undoButton())

      expect(remarksTitle()).toBe(GROUPED_TITLE)
      expect(tabCount('С замечаниями')).toBe(3)

      await user.click(within(group('Строка 4 · Материал верха')).getByRole('button', { name: 'Оставить' }))

      expect(remarksTitle()).toBe('1 группа · 2 строки')
      expect(tabCount('С замечаниями')).toBe(2)
    })

    it('«Принять все подсказки (N)» — главная кнопка (primary); в шапке страницы главной нет; после нажатия заголовок — оставшиеся группы', async () => {
      const remarks = [...grouped, { rows: [2], field: 'sizes', text: 'Размер с двумя дефисами', suggestion: '36-41' }]
      const { user } = await openFile(withCheck(remarks))
      expect(remarksTitle()).toBe('3 группы · 4 строки')

      const acceptAll = within(remarksRegion()).getByRole('button', { name: 'Принять все подсказки (2)' })
      expect(isPrimary(acceptAll)).toBe(true)
      // Шапка файла: главной кнопки нет; «Оценить по фото», «Проверить», «Отправить на модерацию» — пункты меню «⋯».
      expect(mainButton()).toBeNull()
      expect(moreLabels()).toEqual(['Оценить по фото', 'Проверить', 'Отправить на модерацию'])
      expect(peekMore(() => moreItem('Проверить').disabled)).toBe(false)

      await user.click(acceptAll)

      expect(remarksTitle()).toBe('1 группа · 1 строка')
      expect(tabCount('С замечаниями')).toBe(1)
    })
  })

  describe('каркас экрана: окошко ячейки, боковая панель, нижняя строка, шапка', () => {
    const thumb = 'data:image/jpeg;base64,AAAA'

    it('строки fx («Активная ячейка») нет; окошко ячейки — шапка «поле · строка N», под ней «в файле · строка {в файле}», текст из файла, пояснение', async () => {
      const { user } = await openFile()
      expect(screen.queryByRole('group', { name: 'Активная ячейка' })).toBeNull()
      expect(document.querySelector('.mk-fx')).toBeNull()
      expect(screen.queryByText('Выберите ячейку')).toBeNull()

      await openCell(user, 'Материал верха', 2)

      expect(popCell()).toBe('Материал верха · строка 1')
      expect(popNotes()).toEqual(['Из файла поставщика | строка 2', 'не узнали материал'])
      expect(popSource()).toBe('иск. кожа')
      expect(screen.queryByRole('group', { name: 'Активная ячейка' })).toBeNull()

      // Закрыли — сведений о файле на странице нет.
      await user.keyboard('{Escape}')
      noDialog()
      expect(document.querySelector('.mk-pop-source')).toBeNull()

      // Строка 4 таблицы (файл — 5): номер строки таблицы в шапке, строки файла — в подписи.
      await openCell(user, 'Торговая марка', 5)
      expect(popCell()).toBe('Торговая марка · строка 4')
      expect(popNotes()).toEqual(['Из файла поставщика | строка 5'])
      expect(popSource()).toBe('Adidas')
    })

    it('окошко ячейки: «Решил ИИ: …» и «ИИ заменил по фото, было: …»; столбец файла (from) — в подписи с названием', async () => {
      const data = counts()
      data.rows[0].cells.boxes = cell('10', '10', 'ok', { from: 'F «Коробок»' })
      data.rows[1].cells.child = cell('', 'Да', 'ai', { by: 'Claude · фото', was: 'Нет' })
      const { user } = await openFile(data)
      allColumns()

      await openCell(user, 'Количество коробок', 2)
      expect(popCell()).toBe('Количество коробок · строка 1')
      // Буква, строка и название столбца файла; связанные количества строки.
      expect(popNotes()).toEqual(['Из файла поставщика | ячейка F2 · «Коробок»', 'Пар в коробке: не указано', 'Итого пар: не указано'])
      await user.keyboard('{Escape}')

      await openCell(user, 'Продукция для детей/подростков', 3)
      expect(popCell()).toBe('Продукция для детей/подростков · строка 2')
      expect(popNotes()).toEqual(['Из файла поставщика | строка 3', 'не указано', 'Решил ИИ: Claude · фото', 'ИИ заменил по фото, было: Нет'])
      // Совпадение на странице одно — только в окошке.
      expect(screen.getAllByText('ИИ заменил по фото, было: Нет')).toHaveLength(1)
    })

    it('вкладка «Вопросы»: «Сделано X из Y · осталось N» и полоса; одинаковый текст с разными значениями — два пункта; пустой текст — «в файле пусто»', async () => {
      const data = sample()
      // Верх строки 3 — тот же текст («Иск. Кожа»), но уже со значением: другое решение.
      data.rows[1].cells.upper = cell('Иск. Кожа', 'Текстиль', 'ask')
      await openFile(data)
      const panel = sidePanel('Вопросы')

      expect(panel.querySelector('.mk-side-progress p')?.textContent).toBe('Сделано 0 из 4 · осталось 4')
      const bar = within(panel).getByRole('progressbar', { name: 'Сделано' })
      expect([bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax')]).toEqual(['0', '4'])
      // Карточка поля — задание; под ним число строк с вопросами (два текста в разных строках — 2 строки).
      expect(within(panel).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Выберите материал верха', 'Выберите пол', 'Проверьте размерный ряд'])
      expect(Array.from(panel.querySelectorAll('.mk-ask-sub'), (el) => el.textContent)).toEqual(['не заполнено в 2 строках', 'не заполнено в 2 строках', 'не заполнено в 1 строке'])
      // Пункт: «В N строках в файле …» без отдельного числа; причина и что сделать — второй строкой (.mk-ask-item-note):
      // есть варианты (у ячейки или поля) — «выберите вариант», нет — «впишите значение»; причины нет — только действие.
      expect(within(panel).getAllByRole('button').map((button) => button.textContent)).toEqual([
        'В 1 строке в файле «иск. кожа»Не узнали материал — выберите вариант', 'В 1 строке в файле «Иск. Кожа»Выберите вариант',
        'В 2 строках в файле пустоВыберите вариант', 'В 1 строке в файле «36--41»Проверьте размеры',
      ])
      expect(panel.querySelector('.mk-ask-n')).toBeNull()
      expect(Array.from(panel.querySelectorAll('.mk-ask-item-note'), (el) => el.textContent))
        .toEqual(['Не узнали материал — выберите вариант', 'Выберите вариант', 'Выберите вариант', 'Проверьте размеры'])
    })

    it('вкладка «Вопросы»: причина из сервера обрамляется — без «в файле », с заглавной; «… — проверьте» без действия; вопрос количеств — «исправьте числа»', async () => {
      const data = counts()
      data.rows[0].cells.pairsPerBox = cell('', '', 'ask', { note: 'в файле нет количества по размерам' })
      data.rows[1].cells.child = cell('', '', 'ask', { note: 'размеров меньше трёх: посчитано как на одну коробку — проверьте' })
      data.rows[1].cells.totalPairs = cell('31', '31', 'ask', { reason: 'boxes', note: 'коробок 5 × пар в коробке 6 = 30, а итого 31' })
      await openFile(data)
      expect(within(sidePanel('Вопросы')).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([
        'Укажите, детская ли обувь: в 1 строке в файле пусто, размеров меньше трёх: посчитано как на одну коробку — проверьте',
        'Проверьте количество пар в коробке: в 1 строке в файле пусто, нет количества по размерам — впишите значение',
        'Проверьте итого пар: строка 2, коробок 5 × пар в коробке 6 = 30, а итого 31 — исправьте числа',
      ])
      expect(Array.from(sidePanel('Вопросы').querySelectorAll('.mk-ask-item-label'), (el) => el.textContent)).toEqual(['В 1 строке в файле пусто', 'В 1 строке в файле пусто', 'Строка 2'])
    })

    it('вкладка «Вопросы»: после заполнения решения решений меньше, X растёт', async () => {
      const { user } = await openFile()
      const progress = () => sidePanel('Вопросы').querySelector('.mk-side-progress p')?.textContent
      expect(progress()).toBe('Сделано 0 из 3 · осталось 3')
      expect(asksLeft()).toBe(3)

      await fillDecision(user, /^Выберите материал верха:/, 'Текстиль')

      expect(progress()).toBe('Сделано 1 из 3 · осталось 2')
      expect(within(sidePanel('Вопросы')).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([
        'Выберите пол: в 2 строках в файле пусто, выберите вариант', 'Проверьте размерный ряд: в 1 строке в файле «36--41», проверьте размеры',
      ])
      expect(asksLeft()).toBe(2)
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

    // Блок «В этой строке осталось сделать: N» над полями строки: пункты и кнопки-ссылки в них.
    const todoBlock = () => sidePanel('Строка').querySelector<HTMLElement>('.mk-row-todo')
    const todoItems = () => Array.from(todoBlock()?.querySelectorAll('li') ?? [], (li) => li.textContent)

    it('вкладка «Строка»: что осталось сделать — вопросы по порядку полей, затем замечания этой строки; щелчок открывает окошко ячейки', async () => {
      const remarks: MarkingRemark[] = [{ rows: [3], field: 'brand', text: 'марка не та' }, { rows: [5], field: 'upper', text: 'чужая строка' }]
      const { user } = await openFile(sample({ check: { remarks, checked: 3, ai: { used: [], error: '' } } }))
      await user.click(cellButton('Торговая марка', 3))

      expect(todoBlock()?.querySelector('p')?.textContent).toBe('В этой строке осталось сделать: 4')
      expect(todoItems()).toEqual(['Выбрать материал верха', 'Выбрать пол', 'Проверить размерный ряд', 'Разобрать замечание: Торговая марка — «марка не та»'])
      expect(within(todoBlock() as HTMLElement).getAllByRole('button').map((button) => button.className)).toEqual(Array(4).fill('button-link'))
      expect(within(sidePanel('Строка')).queryByText('В этой строке всё заполнено')).toBeNull()

      await user.click(within(todoBlock() as HTMLElement).getByRole('button', { name: 'Выбрать пол' }))
      expectOpen('Пол', 3)

      await user.keyboard('{Escape}')
      await user.click(within(todoBlock() as HTMLElement).getByRole('button', { name: 'Разобрать замечание: Торговая марка — «марка не та»' }))
      expectOpen('Торговая марка', 3)
    })

    it('вкладка «Строка»: ничего не осталось — «В этой строке всё заполнено», списка нет', async () => {
      const { user } = await openFile()
      await user.click(cellButton('Размеры', 5))

      expect(within(sidePanel('Строка')).getByText('В этой строке всё заполнено')).toBeTruthy()
      expect(todoBlock()).toBeNull()
    })

    it('вкладка «Строка», только чтение: блок есть, пункты — текст, не кнопки', async () => {
      const { user } = await openFile(sample({ sent: true }), { ...admin, id: 9, role: 'client' })
      await user.click(cellButton('Пол', 4))

      expect(todoBlock()?.querySelector('p')?.textContent).toBe('В этой строке осталось сделать: 1')
      expect(todoItems()).toEqual(['Выбрать пол'])
      expect(within(todoBlock() as HTMLElement).queryAllByRole('button')).toEqual([])
    })

    // Было: строка состояния «Показано X из Y строк» (всегда), «Осталось N решений», «Исправлено автоматически». Теперь
    // «Показано…» — в нижней строке только при фильтре, счётчика решений там нет (решения — в пути файла).
    it('нижняя строка: «Показано X из Y строк» — только при фильтре и меняется с ним; «Исправлено автоматически: N»; счётчика решений нет', async () => {
      const { user } = await openFile()
      expect(shownStatus()).toBeNull()
      expect(asksLeft()).toBe(3)
      expect(within(statusBar()).queryByText(/решени/)).toBeNull()
      expect(within(statusBar()).getByText('Исправлено автоматически: 1')).toBeTruthy()

      await pickFilter(user, 'С вопросами')
      expect(shownStatus()).toBe('Показано 3 из 4 строк')

      await pickFilter(user, 'ИИ')
      expect(shownStatus()).toBe('Показано 1 из 4 строк')
    })

    it('шапка: при вопросах полей сайта — одна главная кнопка «Ответить на N» со стрелкой, остальное — в меню «⋯»; без вопросов — «Проверить», после чистой проверки — главная «Отправить на получение маркировки», «Отправить на модерацию» в меню', async () => {
      await openFile()
      // Главные (primary: без класса secondary, не значки) — элементами: у кнопок с loadingText в textContent есть и скрытый текст загрузки.
      const primaries = () => within(headActions()).getAllByRole('button').filter((button) => !button.classList.contains('secondary') && !button.classList.contains('icon-button'))
      const head = (name: string) => within(headActions()).getByRole('button', { name })
      expect(primaries()).toEqual([answerButton()])
      expect(answerButton()?.textContent).toBe('Ответить на 3')
      expect(answerButton()?.querySelector('svg')).not.toBeNull()
      expect(within(headActions()).queryByRole('button', { name: 'Проверить' })).toBeNull()
      // Подпись пункта «Оценить по фото» видна целиком, без отдельного aria-label.
      const photo = moreItem('Оценить по фото')
      expect(photo.textContent).toBe('Оценить по фото')
      expect(photo.getAttribute('aria-label')).toBeNull()
      cleanup()

      await openFile(answered())
      expect(primaries()).toEqual([head('Проверить')])
      expect(moreNote('Отправить на модерацию')).toBe('сначала проверьте таблицу')
      cleanup()

      await openFile(answered({ check: { remarks: [], checked: 3, ai: { used: [], error: '' } } }))
      expect(primaries()).toEqual([head(SEND)])
      expect(sendButton()?.disabled).toBe(false)
      expect(peekMore(() => moreItem('Отправить на модерацию').disabled)).toBe(false)
    })

    // Было: порядок кнопок шапки. Теперь в шапке — «Отменить», «Вернуть», «⋯» и главная; остальное — пунктами меню по порядку.
    it('шапка: порядок — «Отменить», «Вернуть», «⋯», главная кнопка; в меню — «Оценить по фото», «Проверить», «Отправить на модерацию» (кроме главной)', async () => {
      // По доступным именам: у кнопок с loadingText в textContent есть скрытый текст загрузки.
      const expectHead = (main: string | RegExp) => expect(within(headActions()).getAllByRole('button')).toEqual(
        ['Отменить правку', 'Вернуть правку', 'Ещё действия', main].map((name) => within(headActions()).getByRole('button', { name })))
      await openFile()
      expectHead(/^Ответить на 3$/)
      expect(moreLabels()).toEqual(['Оценить по фото', 'Проверить', 'Отправить на модерацию'])
      cleanup()

      await openFile(answered())
      expectHead('Проверить')
      expect(moreLabels()).toEqual(['Оценить по фото', 'Отправить на модерацию'])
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

  describe('путь файла, меню «⋯», окошко ячейки и нижняя строка', () => {
    const checked = (remarks: MarkingRemark[] = []) => ({ remarks, checked: 3, ai: { used: [], error: '' } })
    const remarks: MarkingRemark[] = [
      { rows: [3], field: 'gender', text: 'Пол не указан' },
      { rows: [5], field: 'upper', text: 'Не из списка' },
    ]

    // Сотрудник: четыре остановки. Старый сервер (rulesApplied по умолчанию true) без столбца «Наименование» — обе последние пройдены.
    it('состояния пути: вопросы сайта есть — «Вопросы» текущий, «Проверка» впереди, главная «Ответить на N»', async () => {
      await openFile()

      expect(pathStates()).toBe('Вопросы: текущий шаг · Проверка: впереди · Наименование: пройдено · По правилу: пройдено')
      expect(pathCheckNote()).toBeNull()
      expect(mainButton()).toBe(answerButton())
      expect(answerButton()?.textContent).toBe('Ответить на 3')
      // «Вопросы» и «Проверка» — кнопки, «Наименование» и «По правилу» — нет; номера по порядку.
      expect([pathStop('Вопросы').tagName, pathStop('Проверка').tagName, pathStop('Наименование').tagName, pathStop('По правилу').tagName]).toEqual(['BUTTON', 'BUTTON', 'SPAN', 'SPAN'])
      expect(pathStop('Вопросы').querySelector('.mk-path-dot')?.textContent).toBe('1')
    })

    it('состояния пути: вопросов нет, проверки не было — «Вопросы» пройден, «Проверка» текущая, главная «Проверить»', async () => {
      await openFile(answered())

      expect(pathStates()).toBe('Вопросы: пройдено · Проверка: текущий шаг · Наименование: пройдено · По правилу: пройдено')
      expect(pathCheckNote()).toBeNull()
      expect(answerButton()).toBeNull()
      expect(mainButton()).toBe(within(headActions()).getByRole('button', { name: 'Проверить' }))
    })

    it('состояния пути: проверено чисто — обе пройдены, «замечаний нет», главная «Отправить на получение маркировки»', async () => {
      await openFile(answered({ check: checked() }))

      expect(pathStates()).toBe('Вопросы: пройдено · Проверка: пройдено · Наименование: пройдено · По правилу: пройдено')
      expect(pathCheckNote()).toBeNull()
      expect(mainButton()).toBe(sendButton())
      expect(sendButton()?.disabled).toBe(false)
    })

    it('проверено с замечаниями — «Проверка» текущая с числом замечаний, главной кнопки нет', async () => {
      await openFile(answered({ check: checked(remarks) }))

      expect(pathStates()).toBe('Вопросы: пройдено · Проверка: текущий шаг · Наименование: пройдено · По правилу: пройдено')
      expect(pathCheckNote()).toBe('2 замечания')
      expect(mainButton()).toBeNull()
    })

    it('во время разбора листа путь недоступен: остановки disabled; после разбора — снова доступны', async () => {
      const { user } = await openFile(sample({ sheets: ['Лист1', 'Лист2'] }))
      let finish: (value: MarkingFile) => void = () => undefined
      changeSheet.mockReturnValue(new Promise((resolve) => { finish = resolve }))
      const pathButtons = () => within(path()).getAllByRole('button') as HTMLButtonElement[]
      expect(pathButtons()).toHaveLength(2)
      expect(pathButtons().some((button) => button.disabled)).toBe(false)

      await user.selectOptions(screen.getByRole('combobox', { name: 'Лист' }), 'Лист2')

      expect(pathButtons()).toHaveLength(2)
      expect(pathButtons().every((button) => button.disabled)).toBe(true)
      await act(async () => finish(sample({ sheets: ['Лист1', 'Лист2'], sheet: 'Лист2' })))
      expect(pathButtons().some((button) => button.disabled)).toBe(false)
    })

    // Занятость действий меню «⋯» — рядом с «⋯» (меню закрывается, в нём её не видно).
    const headBusy = () => headActions().querySelector('.mk-head-busy') as HTMLElement | null

    it('«Проверить» из меню (есть замечания) — рядом с «⋯» «Проверяем…»; главная «Проверить» занятость показывает сама, рядом с «⋯» — ничего', async () => {
      let finish: (value: MarkingCheck) => void = () => undefined
      checkFile.mockReturnValue(new Promise((resolve) => { finish = resolve }))
      const { user } = await openFile(answered({ check: checked(remarks) }))
      expect(mainButton()).toBeNull()

      await moreAction(user, 'Проверить')

      await waitFor(() => expect(headBusy()?.textContent).toBe('Проверяем…'))
      expect(headBusy()?.getAttribute('role')).toBe('status')
      expect(headBusy()?.nextElementSibling).toBe(moreButton())
      await act(async () => finish(checked(remarks)))
      expect(headBusy()).toBeNull()
      cleanup()

      checkFile.mockReturnValue(new Promise(() => undefined))
      const second = await openFile(answered())
      await second.user.click(within(headActions()).getByRole('button', { name: 'Проверить' }))
      expect(within(headActions()).getByRole('button', { name: 'Проверяем…' })).toBeTruthy()
      expect(headBusy()).toBeNull()
    })

    it('щелчок «Вопросы» включает фильтр «С вопросами»; «Проверка» открывает вкладку «Замечания» (и скрытую панель)', async () => {
      localStorage.removeItem('marking.sideHidden')
      try {
        const { user } = await openFile(sample({ check: checked(remarks) }))

        await user.click(pathStop('Вопросы'))
        expect(currentFilter()).toBe('С вопросами')
        expect(shownStatus()).toBe('Показано 3 из 4 строк')

        await user.click(pathStop('Проверка'))
        expect(sideTab('Замечания').getAttribute('aria-selected')).toBe('true')
        expect(screen.getByRole('tabpanel', { name: 'Замечания' })).toBeTruthy()

        // Скрытая панель открывается сразу на «Замечаниях».
        fireEvent.click(sideTab('Вопросы'))
        await user.click(screen.getByRole('button', { name: 'Скрыть панель' }))
        expect(screen.queryByRole('tablist', { name: 'Боковая панель' })).toBeNull()
        await user.click(pathStop('Проверка'))
        expect(sideTab('Замечания').getAttribute('aria-selected')).toBe('true')
      } finally { localStorage.removeItem('marking.sideHidden') }
    })

    it('остановка без дел (вопросов нет, проверка чистая) — надпись с галочкой, а не кнопка; остались замечания — «Проверка» кнопка', async () => {
      await openFile(answered({ check: checked([]) }))
      expect([pathStop('Вопросы').tagName, pathStop('Проверка').tagName]).toEqual(['SPAN', 'SPAN'])
      expect([pathState('Вопросы'), pathState('Проверка')]).toEqual(['пройдено', 'пройдено'])
      cleanup()
      await openFile(answered({ check: checked(remarks) }))
      expect([pathStop('Вопросы').tagName, pathStop('Проверка').tagName]).toEqual(['SPAN', 'BUTTON'])
    })

    it('меню «⋯»: закрыто до щелчка; пункт главной кнопки не дублируется; закрывается после выбора пункта', async () => {
      const { user } = await openFile(answered())
      expect(moreButton().getAttribute('aria-expanded')).toBe('false')
      expect(moreMenu()).toBeNull()

      await user.click(moreButton())
      expect(moreButton().getAttribute('aria-expanded')).toBe('true')
      // Главная — «Проверить»: в меню её нет.
      expect(moreLabels()).toEqual(['Оценить по фото', 'Отправить на модерацию'])

      // Оценка по фото не завершается — меню закрылось по щелчку, а не из-за перерисовки после ответа.
      photoKinds.mockReturnValue(new Promise(() => undefined))
      await user.click(moreItem('Оценить по фото'))
      expect(moreMenu()).toBeNull()
      cleanup()

      // Проверено чисто — главная «Отправить на получение маркировки»: в меню нет «Проверить» (перепроверка — во вкладке), «Отправить на модерацию» есть.
      await openFile(answered({ check: checked() }))
      expect(moreLabels()).toEqual(['Оценить по фото', 'Отправить на модерацию'])
    })

    it('меню «⋯»: пункты по ходу работы — фото, проверка, модерация; у каждого иконка; черты нет; пунктов нет — нет и меню', async () => {
      await openFile()
      const menu = openMore()
      const items = within(menu).getAllByRole('menuitem')
      expect(moreLabels()).toEqual(['Оценить по фото', 'Проверить', 'Отправить на модерацию'])
      expect(items.every((item) => item.querySelector('svg'))).toBe(true)
      expect(menu.querySelector('hr')).toBeNull()
      cleanup()

      // Без фото и проверено чисто, заказ чужой (импортер не владелец — «Отправить на модерацию» нет): пунктов нет —
      // кнопки «⋯» нет.
      await openFile(answered({ photoKinds: false, check: checked() }), { ...admin, id: 8, role: 'importer' })
      expect(screen.queryByRole('button', { name: 'Ещё действия' })).toBeNull()
    })

    it('меню «⋯»: недоступный пункт — с причиной под названием («Отправить на модерацию» — «сначала ответьте на вопросы сайта»)', async () => {
      await openFile()

      expect(peekMore(() => [moreItem('Проверить').disabled, moreItem('Отправить на модерацию').disabled])).toEqual([true, true])
      expect(moreNote('Отправить на модерацию')).toBe('сначала ответьте на вопросы сайта')
      expect(moreNote('Проверить')).toBe('сначала ответьте на вопросы сайта')
      // Доступный — без причины.
      expect(peekMore(() => moreItem('Оценить по фото').disabled)).toBe(false)
      expect(moreNote('Оценить по фото')).toBeNull()
    })

    it('меню «⋯»: «Проверить» при неразобранных замечаниях — доступный пункт, запускает проверку', async () => {
      checkFile.mockResolvedValue(checked([remarks[0]]))
      const { user } = await openFile(answered({ check: checked(remarks) }))
      expect(mainButton()).toBeNull()
      expect(peekMore(() => moreItem('Проверить').disabled)).toBe(false)

      await moreAction(user, 'Проверить')

      await waitFor(() => expect(checkFile).toHaveBeenCalledWith(12))
      await waitFor(() => expect(pathCheckNote()).toBe('1 замечание'))
    })

    it('окошко ячейки: счётчиков нет («Показано», «Осталось», «Исправлено автоматически»); значение отдельно не повторяется; «в файле · <буква><строка> «столбец»»', async () => {
      const data = counts()
      data.rows[1].cells.article = cell('A 2', 'A-2', 'fixed', { from: 'J «Артикул»', by: 'человек' })
      const { user } = await openFile(data)

      const popup = await openCell(user, 'Артикул', 3)

      // Значение — только в поле ввода, текстом не повторяется.
      expect((within(popup).getByRole('textbox') as HTMLInputElement).value).toBe('A-2')
      expect(within(popup).queryByText('A-2')).toBeNull()
      expect(popNotes()).toEqual(['Из файла поставщика | ячейка J3 · «Артикул»'])
      expect(popSource()).toBe('A 2')
      expect(within(popup).queryByText(/Показано|Осталось|Исправлено автоматически|решени/)).toBeNull()
      await user.keyboard('{Escape}')
      // С фильтром — тоже без счётчиков: «Показано…» — только в нижней строке.
      await pickFilter(user, 'Правки человека')
      expect(shownStatus()).toBe('Показано 1 из 2 строк')
      expect(within(await openCell(user, 'Артикул', 3)).queryByText(/Показано/)).toBeNull()
    })

    it('окошко у количеств: итог сверки «коробок × пар = итого» с галочкой; не сходится — «≠» без галочки', async () => {
      const data = counts()
      data.rows[0].cells.pairsPerBox = cell('12', '12', 'ok')
      data.rows[0].cells.totalPairs = cell('121', '121', 'ok')
      const { user } = await openFile(data)
      allColumns()
      const qty = () => cellPop().querySelector('.mk-pop-source .mk-pop-qty') as HTMLElement | null

      // Строка 3: 5 × 6 = 30.
      await openCell(user, 'Количество коробок', 3)
      expect(qty()?.textContent).toBe('5 × 6 = 30')
      expect(qty()?.classList.contains('warn')).toBe(false)
      expect(qty()?.querySelector('svg')).not.toBeNull()
      await user.keyboard('{Escape}')

      // Строка 2: 10 × 12 ≠ 121.
      await openCell(user, 'Итого пар', 2)
      expect(qty()?.textContent).toBe('10 × 12 ≠ 121')
      expect(qty()?.classList.contains('warn')).toBe(true)
      expect(qty()?.querySelector('svg')).toBeNull()
      await user.keyboard('{Escape}')

      // Не количество — сверки нет.
      await openCell(user, 'Артикул', 2)
      expect(qty()).toBeNull()
    })

    // Описание поля (aria-describedby): что писать — над полем, подсказка о набранном — под ним.
    const hint = () => {
      const input = within(cellPop()).queryByRole('textbox')
      return input && document.getElementById(input.getAttribute('aria-describedby')?.split(' ')[1] ?? '')
    }
    const help = () => document.getElementById(within(cellPop()).getByRole('textbox').getAttribute('aria-describedby')?.split(' ')[0] ?? '')?.textContent
    const hintLines = () => Array.from(hint()?.children ?? [], (line) => line.textContent)

    it('размерный ряд: подсказка расшифровывает набранное при вводе; с предупреждением Enter сохраняет', async () => {
      const { user } = await openFile()
      await openCell(user, 'Размеры', 5)
      const input = within(cellPop()).getByRole('textbox')
      expect(hint()?.querySelector('.warn')?.textContent).toMatch(/^Не понятно, сколько пар/)

      await user.clear(input)
      expect(hintLines()).toEqual([])
      expect(help()).toBe('Впишите размер, тире и число пар. Размеры — через запятую')
      expect(input.getAttribute('placeholder')).toBe('Например, 40-1, 41-2, 42-1')
      await user.type(input, '40-1, 41-2')
      expect(hintLines()).toEqual(['40 — 1 пара · 41 — 2 пары', 'Всего 3 пары'])
      expect(hint()?.querySelector('.warn')).toBeNull()

      await user.type(input, ', 42')
      expect(hint()?.querySelector('.warn')).not.toBeNull()
      await user.keyboard('{Enter}')
      expect(tableCell(5, 'Размеры')).toBe('40-1, 41-2, 42')
    })

    it('размерный ряд одной коробки (заказ загружен раньше): «Сохранить» без правки ставит ряд на все коробки', async () => {
      const data = sample()
      Object.assign(data.rows[3].cells, { sizes: cell('', '40-1, 41-2, 42-1', 'ok'), boxes: cell('', '2', 'ok'), pairsPerBox: cell('', '4', 'ok'), totalPairs: cell('', '8', 'ok') })
      const { user } = await openFile(data)
      await openCell(user, 'Размеры', 5)
      expect(hintLines()).toEqual(['40 — 2 пары · 41 — 4 пары · 42 — 2 пары', 'Всего 8, как в «Итого пар»'])
      await user.click(within(cellPop()).getByRole('button', { name: 'Сохранить' }))
      expect(tableCell(5, 'Размеры')).toBe('40-2, 41-4, 42-2')
    })

    it('количества: подсказка поля, у итого — по числам строки; не число — предупреждение, «Сохранить» доступна', async () => {
      const { user } = await openFile(counts())
      allColumns()
      await openCell(user, 'Итого пар', 3)
      expect(hintLines()).toEqual([])
      await user.clear(within(cellPop()).getByRole('textbox'))
      expect(hintLines()).toEqual(['В этой строке: 5 × 6 = 30'])
      // Ответ пойдёт и в другие строки — чисел этой строки нет.
      await pickWhere(user, 'Весь столбец')
      expect(hintLines()).toEqual([])
      await user.keyboard('{Escape}')

      await openCell(user, 'Количество коробок', 3)
      expect(hintLines()).toEqual([])
      expect(help()).toBe('Впишите, сколько коробок в этой строке')
      await user.type(within(cellPop()).getByRole('textbox'), ' шт')
      expect(hintLines()).toEqual(['Нужно только число, например 4'])
      await user.click(within(cellPop()).getByRole('button', { name: 'Сохранить' }))
      expect(tableCell(3, 'Коробок')).toContain('шт')
    })

    it('фильтр строк внизу фильтрует как прежние вкладки: все шесть, числа строк; «Показано X из Y» и «Снять фильтр» — только при фильтре', async () => {
      // Строка 3 — правка человека; строка 5 — ИИ заменил по фото пол и замечание к верху; ИИ — строки 2 и 5.
      const data = sample({ check: checked([remarks[1]]) })
      data.rows[1].cells.brand = cell('Nike', 'Adidas', 'fixed', { by: 'человек' })
      data.rows[3].cells.gender = cell('жен', 'Мужской', 'ai', { by: 'Claude · фото', was: 'Женский' })
      const { user } = await openFile(data)
      expect(tabs()).toBe('Все 4 · С вопросами 3 · Правки человека 1 · ИИ 2 · ИИ заменил 1 · С замечаниями 1')
      expect(shownStatus()).toBeNull()
      expect(clearFilterButton()).toBeNull()

      const cases: [string, string[]][] = [
        ['С вопросами', ['Строка 2 в файле', 'Строка 3 в файле', 'Строка 4 в файле']],
        ['С замечаниями', ['Строка 5 в файле']],
        ['Правки человека', ['Строка 3 в файле']],
        ['ИИ', ['Строка 2 в файле', 'Строка 5 в файле']],
        ['ИИ заменил', ['Строка 5 в файле']],
      ]
      for (const [name, rows] of cases) {
        await pickFilter(user, name)
        expect(currentFilter(), name).toBe(name)
        expect(visibleRows().map(([title]) => title), name).toEqual(rows)
        expect(shownStatus(), name).toBe(`Показано ${rows.length} из 4 строк`)
        expect(clearFilterButton(), name).not.toBeNull()
      }

      await pickFilter(user, 'Все')
      expect(visibleRows()).toHaveLength(4)
      expect(shownStatus()).toBeNull()
      expect(clearFilterButton()).toBeNull()
    })

    it('«Снять фильтр» снимает и фильтр строк, и фильтр столбца — видны все строки', async () => {
      const { user } = await openFile()
      await pickFilter(user, 'С вопросами')
      await openDecision(user, /^Выберите материал верха:/)
      await user.keyboard('{Escape}')
      expect(filterChip()).toBe('Материал верха: в файле “иск. кожа” · вопросы')
      expect(shownStatus()).toBe('Показано 2 из 4 строк')

      await user.click(clearFilterButton() as HTMLElement)

      expect(filterChip()).toBeNull()
      expect(currentFilter()).toBe('Все')
      expect(visibleRows()).toHaveLength(4)
      expect(shownStatus()).toBeNull()
      expect(clearFilterButton()).toBeNull()
    })

    it('«Снять фильтр» после ответа, из-за которого строка выпала из фильтров: активная ячейка остаётся выделенной и получает фокус', async () => {
      // Единственный вопрос файла — верх строки 2: после ответа перейти некуда, активная остаётся на отвеченной ячейке;
      // ручной фильтр столбца (окошко фильтра) после последнего вопроса не снимается.
      const data = answered()
      data.rows[0].cells.upper.status = 'ask'
      const { user } = await openFile(data)
      await pickFilter(user, 'С вопросами')
      await openFilter(user, 'Материал верха')
      await user.click(showButton())
      expect(filterChip()).not.toBeNull()
      const popup = await openCell(user, 'Материал верха', 2)
      // Ответ только этой ячейке («С таким текстом» заполнил бы и скрытые фильтром строки 3–5).
      await thisCell(user)
      expect(selected()).toEqual(['Материал верха, строка 1'])
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))
      if (screen.queryByRole('dialog')) await user.keyboard('{Escape}')
      // Строка выпала из обоих фильтров — на экране строк нет, фильтр столбца на месте.
      expect(visibleRows()).toEqual([])
      expect(filterChip()).not.toBeNull()
      expect(clearFilterButton()).not.toBeNull()

      await user.click(clearFilterButton() as HTMLElement)

      expect(filterChip()).toBeNull()
      expect(currentFilter()).toBe('Все')
      expect(visibleRows()).toHaveLength(4)
      expect(activeCell()).toBe('Материал верха, строка 1')
      expect(selected()).toEqual(['Материал верха, строка 1'])
      await waitFor(() => expect(document.activeElement).toBe(cellButton('Материал верха', 2)))
    })

    it('фильтр строк с клавиатуры: Enter и пробел на кнопке открывают список, фокус на выбранном пункте, Tab по пунктам, Enter выбирает, Esc закрывает и возвращает фокус на кнопку', async () => {
      const { user } = await openFile()

      rowsButton().focus()
      await user.keyboard('{Enter}')
      expect(rowsButton().getAttribute('aria-expanded')).toBe('true')
      await waitFor(() => expect(document.activeElement).toBe(rowsItem('Все')))
      await user.tab()
      expect(document.activeElement).toBe(rowsItem('С вопросами'))
      await user.keyboard('{Enter}')
      expect(screen.queryByRole('menu', { name: 'Строки' })).toBeNull()
      expect(currentFilter()).toBe('С вопросами')
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле', 'Строка 3 в файле', 'Строка 4 в файле'])

      rowsButton().focus()
      await user.keyboard(' ')
      await waitFor(() => expect(document.activeElement).toBe(rowsItem('С вопросами')))
      await user.tab({ shift: true })
      expect(document.activeElement).toBe(rowsItem('Все'))
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('menu', { name: 'Строки' })).toBeNull()
      expect(rowsButton().getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(rowsButton())
      // Esc ничего не выбирает.
      expect(currentFilter()).toBe('С вопросами')
      expect(visibleRows()).toHaveLength(3)
    })

    it('кнопка «Столбцы: …» переключает набор столбцов щелчком', async () => {
      const { user } = await openFile(counts())
      expect(colsText()).toBe('Столбцы: все 5')

      await user.click(colsSwitch() as HTMLElement)
      expect(colsText()).toBe('Столбцы: 3 с вопросами из 5')
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Детская', 'Пар в коробке', 'Статус', 'Операции'])

      await user.click(colsSwitch() as HTMLElement)
      expect(colsText()).toBe('Столбцы: все 5')
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Детская', 'Коробок', 'Пар в коробке', 'Итого пар', 'Статус', 'Операции'])
    })
  })

  describe('столбцы: «С вопросами» / «Все столбцы»', () => {
    // Вопросы в скрытых столбцах — подсказка кнопки «Столбцы: …» (вместо строки «Скрыто K … · в них N вопрос»); нет — null.
    const hiddenText = hiddenAsksTip
    // sample() и k текстовых полей без вопросов в конце.
    function extraCols(k: number) {
      const data = sample()
      for (let i = 1; i <= k; i++) {
        data.fields.push({ key: `extra${i}`, title: `Доп ${i}` })
        for (const row of data.rows) row.cells[`extra${i}`] = cell('x', 'x', 'ok')
      }
      return data
    }
    // Вопрос — только коробки строки 2 («С вопросами» — артикул и коробки); пары и итого скрыты. Коробки строки 2 = 10
    // делают итого (125) вопросом, коробки строки 3 = 7 — тоже (30 не делится на 7).
    function hiddenAsk(): MarkingFile {
      return sample({
        fields: [
          { key: 'article', title: 'Артикул' },
          { key: 'boxes', title: 'Количество коробок' },
          { key: 'pairsPerBox', title: 'Количество пар в одной коробке' },
          { key: 'totalPairs', title: 'Итого пар' },
        ],
        rows: [
          { sourceRow: 2, cells: { article: cell('A-1', 'A-1', 'ok'), boxes: cell('', '', 'ask'), pairsPerBox: cell('', '', 'ok'), totalPairs: cell('125', '125', 'ok') } },
          { sourceRow: 3, cells: { article: cell('A-2', 'A-2', 'ok'), boxes: cell('5', '5', 'ok'), pairsPerBox: cell('', '', 'ok'), totalPairs: cell('30', '30', 'ok') } },
        ],
      })
    }
    // Коробки строки 3 → 7 (не вопрос): итого строки 3 в скрытом столбце становится вопросом; активная — коробки строки 3.
    async function boxesTo7(user: Ev) {
      const input = within(await openCell(user, 'Количество коробок', 3)).getByRole('textbox')
      await user.clear(input)
      await user.type(input, '7{Enter}')
    }

    it('по умолчанию все столбцы; набор «С вопросами»: артикул, марка (без вопросов) и поля с вопросами; числа — сколько в наборе и всего', async () => {
      await openFile(counts())
      expect(colsText()).toBe('Столбцы: все 5')
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Детская', 'Коробок', 'Пар в коробке', 'Итого пар', 'Статус', 'Операции'])
      askColumns()
      expect(colsText()).toBe('Столбцы: 3 с вопросами из 5')
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Детская', 'Пар в коробке', 'Статус', 'Операции'])
      cleanup()

      await openFile(extraCols(1))
      askColumns()
      expect(colsText()).toBe('Столбцы: 4 с вопросами из 5')
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Торговая марка', 'Материал верха', 'Пол', 'Размеры', 'Статус', 'Операции'])
    })

    it('«Все столбцы» показывает все столбцы файла по порядку; обратно — снова набор', async () => {
      await openFile(counts())

      allColumns()
      expect(colsText()).toBe('Столбцы: все 5')
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Детская', 'Коробок', 'Пар в коробке', 'Итого пар', 'Статус', 'Операции'])
      expect(tableCell(3, 'Итого пар')).toBe('30')

      askColumns()
      expect(colsText()).toBe('Столбцы: 3 с вопросами из 5')
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Детская', 'Пар в коробке', 'Статус', 'Операции'])
    })

    it('ответы на все вопросы столбца (и всего файла) его не скрывают: набор прежний, переключатель на месте', async () => {
      const { user } = await openFile(counts())
      askColumns()

      await choose(user, 'Продукция для детей/подростков', 3, 'Нет')
      if (screen.queryByRole('dialog')) await user.keyboard('{Escape}')
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Детская', 'Пар в коробке', 'Статус', 'Операции'])
      await user.type(within(await openCell(user, 'Количество пар в одной коробке', 2)).getByRole('textbox'), '12{Enter}')

      expect(answerButton()).toBeNull()
      expect(colsText()).toBe('Столбцы: 3 с вопросами из 5')
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Детская', 'Пар в коробке', 'Статус', 'Операции'])
      expect(tableCell(2, 'Детская')).toBe('Нет')
      expect(tableCell(2, 'Пар в коробке')).toBe('12')
    })

    it('файл без вопросов — все столбцы, кнопки столбцов нет, подсказки о скрытых вопросах нет', async () => {
      const data = counts()
      data.rows[0].cells.pairsPerBox = cell('12', '12', 'ok')
      data.rows[1].cells.child = cell('нет', 'Нет', 'ok')
      await openFile(data)

      expect(colsSwitch()).toBeNull()
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Детская', 'Коробок', 'Пар в коробке', 'Итого пар', 'Статус', 'Операции'])
      expect(hiddenText()).toBeNull()
    })

    it('набор «С вопросами» — все столбцы файла — кнопки столбцов нет, подсказки о скрытых вопросах нет', async () => {
      await openFile(sample())

      expect(colsSwitch()).toBeNull()
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Торговая марка', 'Материал верха', 'Пол', 'Размеры', 'Статус', 'Операции'])
      expect(hiddenText()).toBeNull()
    })

    it('mk-gap-before — на заголовке и ячейках столбца, перед которым скрыты другие; в конце и в «Все столбцы» — нет', async () => {
      await openFile(counts())
      askColumns()
      const headers = within(grid()).getAllByRole('columnheader')

      // Между «Детская» и «Пар в коробке» скрыт «Коробок»; скрытый последним «Итого пар» линии не даёт.
      expect(headers.filter((th) => th.classList.contains('mk-gap-before')).map((th) => th.querySelector('span.mk-th')?.textContent)).toEqual(['Пар в коробке'])
      for (const row of [2, 3]) {
        expect([...tableRow(row).cells].filter((td) => td.classList.contains('mk-gap-before'))).toEqual([tableTd(row, 'Пар в коробке')])
      }

      allColumns()
      expect(document.querySelectorAll('.mk-gap-before')).toHaveLength(0)
    })

    // Было: «Скрыто K столбец / столбца / столбцов» в строке состояния. Теперь сколько скрыто — на кнопке столбцов
    // («N с вопросами из M», склоняемого слова нет); в «Все столбцы» — «все M».
    it('кнопка столбцов: «Столбцы: N с вопросами из M» при скрытых столбцах; в «Все столбцы» — «Столбцы: все M»', async () => {
      for (const k of [1, 3, 5]) {
        await openFile(extraCols(k))
        askColumns()
        expect(colsText()).toBe(`Столбцы: 4 с вопросами из ${4 + k}`)
        expect(hiddenText()).toBeNull()
        allColumns()
        expect(colsText()).toBe(`Столбцы: все ${4 + k}`)
        expect(hiddenText()).toBeNull()
        cleanup()
      }
    })

    it('вопрос появился в скрытом столбце (правка коробок) — подсказка кнопки столбцов «в скрытых столбцах N вопрос»', async () => {
      const { user } = await openFile(hiddenAsk())
      askColumns()
      expect(colsText()).toBe('Столбцы: 2 с вопросами из 4')
      expect(hiddenText()).toBeNull()

      await boxesTo7(user)

      expect(colsText()).toBe('Столбцы: 2 с вопросами из 4')
      expect(hiddenText()).toBe('в скрытых столбцах 1 вопрос')
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Коробок', 'Статус', 'Операции'])
    })

    it('→ перепрыгивает скрытый столбец; после последнего видимого — ни с места; в «Все столбцы» — соседний', async () => {
      const { user } = await openFile(counts())
      askColumns()
      await user.click(cellButton('Продукция для детей/подростков', 2))

      await user.keyboard('{ArrowRight}')
      expect(activeCell()).toBe('Количество пар в одной коробке, строка 1')
      await user.keyboard('{ArrowRight}')
      expect(activeCell()).toBe('Количество пар в одной коробке, строка 1')
      await user.keyboard('{ArrowLeft}')
      expect(activeCell()).toBe('Продукция для детей/подростков, строка 1')

      allColumns()
      await user.keyboard('{ArrowRight}')
      expect(activeCell()).toBe('Количество коробок, строка 1')
    })

    it('F8 к вопросу в скрытом столбце — «Все столбцы», ячейка активная, окошко открыто', async () => {
      const { user } = await openFile(hiddenAsk())
      await boxesTo7(user)
      noDialog()
      expect(activeCell()).toBe('Количество коробок, строка 2')

      await user.keyboard('{F8}')

      expect(colsText()).toBe('Столбцы: все 4')
      expect(activeCell()).toBe('Итого пар, строка 2')
      expectOpen('Итого пар', 3)
      expect(hiddenText()).toBeNull()
    })

    it('ответ на вопрос делает вопросом ячейку скрытого столбца — переход к ней включает «Все столбцы»', async () => {
      const { user } = await openFile(hiddenAsk())

      await user.type(within(await openCell(user, 'Количество коробок', 2)).getByRole('textbox'), '10{Enter}')

      expect(colsText()).toBe('Столбцы: все 4')
      expect(activeCell()).toBe('Итого пар, строка 1')
      expectOpen('Итого пар', 2)
    })

    it('решение во вкладке «Вопросы» в скрытом столбце — «Все столбцы», окошко его ячейки', async () => {
      const { user } = await openFile(hiddenAsk())
      await boxesTo7(user)

      await user.click(within(sidePanel('Вопросы')).getByRole('button', { name: /^Проверьте итого пар/ }))

      expect(colsText()).toBe('Столбцы: все 4')
      expectOpen('Итого пар', 3)
    })

    it('«Показать строку» из замечания к скрытому столбцу — «Все столбцы», ячейка подсвечена', async () => {
      const data = counts()
      data.check = { remarks: [{ rows: [2], field: 'boxes', text: 'Коробок не может быть 10' }], checked: 2, ai: { used: [], error: '' } }
      await openFile(data)
      askColumns()
      expect(headerTitles()).not.toContain('Коробок')

      fireEvent.click(within(remarksRegion()).getByRole('button', { name: 'Показать строку 1' }))

      expect(colsText()).toBe('Столбцы: все 5')
      expect(tableTd(2, 'Коробок').classList.contains('mk-flash')).toBe(true)
    })

    it('«С вопросами»: активная ячейка и окошко в скрытом столбце снимаются', async () => {
      const { user } = await openFile(hiddenAsk())
      await boxesTo7(user)
      await user.keyboard('{F8}')
      expectOpen('Итого пар', 3)

      askColumns()

      expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Коробок', 'Статус', 'Операции'])
      expect(activeCell()).toBeNull()
      expect(selected()).toEqual([])
      noDialog()
      expect(colsText()).toBe('Столбцы: 2 с вопросами из 4')
      expect(hiddenText()).toBe('в скрытых столбцах 1 вопрос')
    })

    it('«С вопросами»: выделение в скрытом столбце снимается, окошко фильтра скрытого столбца закрывается; активная в видимом — остаётся', async () => {
      const { user } = await openFile(counts())
      allColumns()
      await selectCells(user, 'Количество коробок', [2, 3])
      await openFilter(user, 'Количество коробок')

      askColumns()

      expect(screen.queryByRole('dialog', { name: /^Фильтр: / })).toBeNull()
      expect(selected()).toEqual([])
      expect(activeCell()).toBeNull()

      allColumns()
      await user.click(cellButton('Продукция для детей/подростков', 3))
      askColumns()
      expect(activeCell()).toBe('Продукция для детей/подростков, строка 2')
      expect(selected()).toEqual(['Продукция для детей/подростков, строка 2'])
    })

    it('смена листа — набор и режим заново: все столбцы, «С вопросами» — по новому листу', async () => {
      const { user } = await openFile({ ...counts(), sheets: ['Лист1', 'Лист2'] })
      askColumns()
      changeSheet.mockResolvedValue({ ...hiddenAsk(), sheets: ['Лист1', 'Лист2'], sheet: 'Лист2' })

      await user.selectOptions(screen.getByRole('combobox', { name: 'Лист' }), 'Лист2')

      await waitFor(() => expect(sheetSelectValue()).toBe('Лист2'))
      await screen.findByRole('grid')
      expect(colsText()).toBe('Столбцы: все 4')
      askColumns()
      expect(colsText()).toBe('Столбцы: 2 с вопросами из 4')
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Коробок', 'Статус', 'Операции'])
    })

    describe('«Оценить по фото» — набор заново, выбор человека остаётся', () => {
      const estimate = (user: Ev) => moreAction(user, 'Оценить по фото')
      // После оценки: вопросы в детской — нет, в коробках, парах и итого — есть.
      function estimated() {
        const data = counts()
        data.rows[1].cells.child = cell('нет', 'Нет', 'ok')
        data.rows[0].cells.boxes = cell('', '', 'ask')
        data.rows[1].cells.totalPairs = cell('31', '31', 'ask')
        return data
      }

      it('было «Все столбцы» — остаётся; «С вопросами» — уже новый набор', async () => {
        const { user } = await openFile(counts())
        allColumns()
        photoKinds.mockResolvedValue(estimated())

        await estimate(user)

        await waitFor(() => expect(colsText()).toBe('Столбцы: все 5'))
        expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Детская', 'Коробок', 'Пар в коробке', 'Итого пар', 'Статус', 'Операции'])
        askColumns()
        expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Коробок', 'Пар в коробке', 'Итого пар', 'Статус', 'Операции'])
      })

      it('было «С вопросами» — остаётся, с новым набором', async () => {
        const { user } = await openFile(counts())
        askColumns()
        photoKinds.mockResolvedValue(estimated())

        await estimate(user)

        await waitFor(() => expect(colsText()).toBe('Столбцы: 4 с вопросами из 5'))
        expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Коробок', 'Пар в коробке', 'Итого пар', 'Статус', 'Операции'])
      })

      it('вопросов не осталось — все столбцы, переключателя нет', async () => {
        const { user } = await openFile(counts())
        const data = counts()
        data.rows[0].cells.pairsPerBox = cell('12', '12', 'ok')
        data.rows[1].cells.child = cell('нет', 'Нет', 'ok')
        photoKinds.mockResolvedValue(data)

        await estimate(user)

        await waitFor(() => expect(colsSwitch()).toBeNull())
        await screen.findByRole('grid')
        expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Детская', 'Коробок', 'Пар в коробке', 'Итого пар', 'Статус', 'Операции'])
        expect(hiddenText()).toBeNull()
      })
    })
  })

  describe('цвет ячеек и низ окошка у одной ячейки', () => {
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

    it('тон — кто решил: человек и расчёт — mk-fixed, по правилу — mk-by-rule, ИИ — mk-ai, словарь и файл — без тона', async () => {
      const data = sample()
      data.rows[0].cells.brand = cell('Nike', 'Nike', 'fixed', { by: 'человек' })
      data.rows[1].cells.brand = cell('Nike', 'Adidas', 'fixed', { by: '' })
      data.rows[2].cells.brand = cell('', 'Nike', 'ok', { by: 'правило' })
      data.rows[3].cells.brand = cell('Adidas', 'Adidas', 'fixed', { by: 'словарь' })
      data.rows[2].cells.sizes = cell('', '40', 'fixed', { by: 'расчёт' })
      await openFile(data)

      expect([2, 3, 4, 5].map((row) => statusClass(tableTd(row, 'Торговая марка')))).toEqual(['mk-fixed', '', 'mk-by-rule', ''])
      expect(statusClass(tableTd(4, 'Размеры'))).toBe('mk-fixed')
      expect(statusClass(tableTd(2, 'Пол'))).toBe('mk-ai')
      expect(statusClass(tableTd(2, 'Размеры'))).toBe('')
    })

    it('легенда цветов: вопрос, человек или расчёт, ИИ, по правилу, из файла или словарь, замечание — с образцами тех же тонов', async () => {
      const { user } = await openFile()

      await user.click(within(statusBar()).getByRole('button', { name: 'Вид' }))

      // Накладных нет — в окошке только цвета ячеек; отдельного значка легенды в строке больше нет.
      expect(screen.queryByRole('button', { name: 'Легенда цветов' })).toBeNull()
      expect(within(screen.getByRole('dialog', { name: 'Вид' })).queryByRole('radiogroup')).toBeNull()
      const items = within(screen.getByRole('dialog', { name: 'Вид' })).getAllByRole('listitem')
      // Подпись — без образца (он aria-hidden).
      const label = (li: HTMLElement) => Array.from(li.childNodes).filter((node) => !(node instanceof Element && node.classList.contains('mk-swatch'))).map((node) => node.textContent).join('')
      expect(items.map(label)).toEqual([
        'Вопрос: нужен ответ', 'Человек или расчёт', 'ИИ', 'По правилу', 'Из файла или словарь', 'Замечание проверки',
      ])
      expect(items.map((li) => li.querySelector('.mk-swatch')?.className)).toEqual([
        'mk-swatch mk-ask', 'mk-swatch mk-fixed', 'mk-swatch mk-ai', 'mk-swatch mk-by-rule', 'mk-swatch', 'mk-swatch mk-swatch-remark',
      ])
    })

    it('ответ человека в ячейке — зелёная (mk-fixed), без title', async () => {
      const { user } = await openFile()

      await choose(user, 'Материал верха', 4, 'Текстиль')

      expect(statusClass(tableTd(4, 'Материал верха'))).toBe('mk-fixed')
      expect(tableTd(4, 'Материал верха').title).toBe('')
    })

    it('одна выделенная ячейка: не вопрос (ok, ИИ, исправлено), текстовое поле, вопрос — строки «Выбор заполнит…» нет', async () => {
      const { user } = await openFile()

      // Последние два — вопросы: такая же ошибка ещё в строке 3; в файле пусто.
      for (const [title, row] of [['Торговая марка', 5], ['Пол', 2], ['Материал верха', 4], ['Материал верха', 5], ['Размеры', 3], ['Размеры', 2], ['Материал верха', 2], ['Пол', 3]] as [string, number][]) {
        await openCell(user, title, row)
        expect(popNote(), `${title}, строка файла ${row}`).toBeNull()
        await user.keyboard('{Escape}')
        noDialog()
      }
    })

    it('вопрос с единственным среди вопросов текстом, который есть и в других строках с другим значением, — по умолчанию «Эта ячейка», есть «С таким текстом · 3»; ответ только в ячейку', async () => {
      const data = sample()
      // Строка 3: «Иск. Кожа» — тот же нормализованный текст, что у строк 4, 5 (другие значения); строка 2 — другой текст.
      data.rows[0].cells.upper = cell('кожзам', 'Текстиль', 'ok')
      const { user } = await openFile(data)

      const popup = await openCell(user, 'Материал верха', 3)
      expect(whereOptions()).toEqual(['Эта ячейка', 'С таким текстом · 3', 'Весь столбец · 4'])
      expect(whereOn()).toBe('Эта ячейка')
      expect(selected()).toEqual(['Материал верха, строка 2'])
      expect(popNote()).toBeNull()
      await user.click(within(popup).getByRole('option', { name: 'Шёлк' }))

      // Следующий вопрос — пол строки 3, решение «(пусто)» из двух ячеек, но открыта одна, фильтра нет.
      expect(filterChip()).toBeNull()
      expect(selected()).toEqual(['Пол, строка 2'])
      await backToTable(user)
      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Материал верха'))).toEqual(['Текстиль', 'Шёлк', 'Искусственная кожа', 'иск. кожа'])
    })
  })

  describe('заполнение выделенного: выбор в окошке, переход к следующему решению', () => {
    const shownLine = shownStatus
    // n + 1 строк без вопросов: марка «Adidas» как есть; у n-й текст в файле другой («adidas originals»). Выделение
    // первых n строк не совпадает ни с «С таким текстом» (n строк, но другие), ни с «Весь столбец» (n + 1) — строка
    // «Выбор заполнит N…» видна.
    function sameRows(n: number) {
      const data = answered()
      const template = data.rows[3]
      data.rows = Array.from({ length: n + 1 }, (_, i) => ({ sourceRow: i + 2, cells: { ...template.cells } }))
      data.rows[n - 1].cells = { ...template.cells, brand: cell('adidas originals', 'Adidas', 'ok') }
      return data
    }

    it('решение: внизу окошка «Выбор заполнит 2 ячейки», кнопки «Заполнить» нет; щелчок по пункту заполняет обе', async () => {
      const { user } = await openFile()

      const popup = await openDecision(user, /^Выберите материал верха:/)

      expect(popNote()).toBe('Выбор заполнит 2 ячейки')
      noFillButton()
      expect(within(popup).queryAllByRole('button', { name: (name) => !name.startsWith('Удалить «') })).toEqual([])
      expect([2, 3].map((row) => tableCell(row, 'Материал верха'))).toEqual(['выберите', 'выберите'])

      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      expect(screen.getByText('Заполнены 2 ячейки')).toBeTruthy()
      await backToTable(user)
      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Материал верха'))).toEqual(['Текстиль', 'Текстиль', 'Искусственная кожа', 'иск. кожа'])
    })

    it('низ окошка (переключатель «Куда заполнить», «Выбор заполнит…») — после списка, последним; окошко закрыто — его нет', async () => {
      const { user } = await openFile()
      await selectCells(user, 'Материал верха', [2, 3])
      expect(document.querySelector('.mk-pop-foot')).toBeNull()

      await user.keyboard('{Enter}')
      const popup = dialog('Материал верха')
      const foot = popup.querySelector('.mk-pop-foot') as HTMLElement
      expect(popup.lastElementChild).toBe(foot)
      expect(within(popup).getByRole('listbox').compareDocumentPosition(foot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      // Окошко активной (строка 3, «Иск. Кожа»): тот же текст во всех 4 строках; выделены 2 — ни один вариант не выбран.
      expect(whereOptions()).toEqual(['Эта ячейка', 'С таким текстом · 4'])
      expect(whereOn()).toBeNull()
      expect(popNote()).toBe('Выбор заполнит 2 ячейки')

      // Выбор щелчком заполняет обе выделенные.
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))
      await backToTable(user)
      expect([2, 3].map((row) => tableCell(row, 'Материал верха'))).toEqual(['Текстиль', 'Текстиль'])

      await selectCells(user, 'Материал верха', [2, 3])
      await user.keyboard('{Enter}')
      expect(popNote()).toBe('Выбор заполнит 2 ячейки')
      await user.keyboard('{Escape}')
      noDialog()
      expect(document.querySelector('.mk-pop-foot')).toBeNull()
    })

    it('склонения в строке «Выбор заполнит…» и тосте: 2 ячейки, 5 ячеек, 21 ячейку — «Заполнены 2 ячейки», «Заполнено 5 ячеек», «Заполнена 21 ячейка»', async () => {
      const cases: [number, string, string][] = [
        [2, 'Выбор заполнит 2 ячейки', 'Заполнены 2 ячейки'],
        [5, 'Выбор заполнит 5 ячеек', 'Заполнено 5 ячеек'],
        [21, 'Выбор заполнит 21 ячейку', 'Заполнена 21 ячейка'],
      ]
      for (const [n, note, toast] of cases) {
        const { user } = await openFile(sameRows(n))
        // Строки файла 2…n+1 (Shift+щелчок), последняя (n+2) не выделена.
        await user.click(cellButton('Торговая марка', 2))
        await user.keyboard('{Shift>}')
        await user.click(cellButton('Торговая марка', n + 1))
        await user.keyboard('{/Shift}')
        expect(selected(), String(n)).toHaveLength(n)
        await user.keyboard('{Enter}')
        expect(whereOn(), String(n)).toBeNull()
        expect(popNote(), String(n)).toBe(note)
        await user.click(within(dialog('Торговая марка')).getByRole('option', { name: 'Nike' }))
        expect(screen.getByText(toast), String(n)).toBeTruthy()
        cleanup()
      }
    })

    it('из решения исключена строка (Ctrl+щелчок) — «Выбор заполнит…» и заполнение только по оставшимся', async () => {
      // «иск. кожа» — вопросы в строках 2, 3, 4.
      const data = sample()
      data.rows[2].cells.upper = cell('иск. кожа', '', 'ask')
      const { user } = await openFile(data)
      await openDecision(user, /^Выберите материал верха:/)
      expect(popNote()).toBe('Выбор заполнит 3 ячейки')

      await user.keyboard('{Control>}')
      await user.click(cellButton('Материал верха', 4))
      await user.keyboard('{/Control}')

      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2'])
      // Ctrl+щелчок закрыл окошко; открыть снова — выбор заполнит две оставшиеся.
      noDialog()
      await user.keyboard('{Enter}')
      expect(popNote()).toBe('Выбор заполнит 2 ячейки')
      await user.click(within(dialog('Материал верха')).getByRole('option', { name: 'Шёлк' }))

      await backToTable(user)
      expect([2, 3, 4].map((row) => tableCell(row, 'Материал верха'))).toEqual(['Шёлк', 'Шёлк', 'выберите'])
      await act(async () => undefined)
    })

    it('при нескольких выделенных Enter на найденном пункте заполняет все выделенные', async () => {
      const { user } = await openFile()
      const popup = await openDecision(user, /^Выберите материал верха:/)

      await user.type(within(popup).getByRole('combobox', { name: 'Поиск по списку' }), 'текс')
      expect(activeOption(popup)).toBe('Текстиль')
      await user.keyboard('{Enter}')

      expect(screen.getByText('Заполнены 2 ячейки')).toBeTruthy()
      await backToTable(user)
      expect([2, 3].map((row) => tableCell(row, 'Материал верха'))).toEqual(['Текстиль', 'Текстиль'])
      await act(async () => undefined)
    })

    it('Ctrl+Enter на ячейке таблицы (окошко закрыто) ничего не заполняет и окошко не открывает', async () => {
      const { user } = await openFile()
      await selectCells(user, 'Материал верха', [2, 3])
      expect(document.activeElement).toBe(cellButton('Материал верха', 3))

      await ctrlEnter(user)

      noDialog()
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2'])
      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Материал верха'))).toEqual(['выберите', 'выберите', 'Искусственная кожа', 'иск. кожа'])
      expect(tabs()).toBe(SAMPLE_TABS)
    })

    it('тост «Заполнены 2 ячейки» с «Отменить»: отмена откатывает таблицу одним шагом', async () => {
      const { user } = await openFile()
      await fillDecision(user, /^Выберите материал верха:/, 'Текстиль')
      const toast = screen.getByText('Заполнены 2 ячейки').closest('.toast') as HTMLElement
      expect(toast.getAttribute('role')).toBe('status')

      await user.click(within(toast).getByRole('button', { name: 'Отменить' }))

      expect(screen.queryByText('Заполнены 2 ячейки')).toBeNull()
      await backToTable(user)
      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Материал верха'))).toEqual(['выберите', 'выберите', 'Искусственная кожа', 'иск. кожа'])
      expect(tabs()).toBe(SAMPLE_TABS)
      expect((screen.getByRole('button', { name: 'Отменить правку' }) as HTMLButtonElement).disabled).toBe(true)
    })

    it('после заполнения — следующее решение: фильтр на его текст, его ячейки выделены, окошко открыто; решений не осталось — фильтр снят, окошко закрыто', async () => {
      // Без вопроса размеров: решения — верх «иск. кожа» и пустой пол.
      const data = sample()
      data.rows[1].cells.sizes.status = 'ok'
      const { user } = await openFile(data)

      await fillDecision(user, /^Выберите материал верха:/, 'Текстиль')

      expect(filterChip()).toBe('Пол: в файле (пусто) · вопросы')
      expect(selected()).toEqual(['Пол, строка 2', 'Пол, строка 3'])
      expectOpen('Пол', 3)
      expect(shownLine()).toBe('Показано 2 из 4 строк')

      await user.click(within(dialog('Пол')).getByRole('option', { name: 'Женский' }))

      expect(filterChip()).toBeNull()
      noDialog()
      expect([shownLine(), visibleRows().length]).toEqual([null, 4])
      expect(asksLeft()).toBe(0)
      expect([3, 4].map((row) => tableCell(row, 'Пол'))).toEqual(['Женский', 'Женский'])
    })

    it('«Ответить на N» до последнего решения из одной ячейки, ответ одиночный (Enter) — окошко закрыто, фильтр столбца снят, видны все строки', async () => {
      const { user } = await openFile()
      await user.click(answerButton() as HTMLElement)
      await user.click(within(dialog('Материал верха')).getByRole('option', { name: 'Текстиль' }))
      await user.click(within(dialog('Пол')).getByRole('option', { name: 'Женский' }))

      // Последнее решение — размеры строки 3, одна ячейка, под своим фильтром столбца.
      expectOpen('Размеры', 3)
      expect(filterChip()).toBe('Размеры: в файле “36--41” · вопросы')
      expect(shownLine()).toBe('Показано 1 из 4 строк')
      const input = within(dialog('Размеры')).getByRole('textbox')
      await user.clear(input)
      await user.type(input, '36-41{Enter}')

      noDialog()
      expect(filterChip()).toBeNull()
      expect([shownLine(), visibleRows().length]).toEqual([null, 4])
      expect(asksLeft()).toBe(0)
      expect(tableCell(3, 'Размеры')).toBe('36-41')
    })

    it('чип фильтра: решение ставит его, «Показано X из Y» его учитывает; крестик «Снять фильтр столбца» снимает фильтр, выделенными остаются только ранее видимые строки', async () => {
      const { user } = await openFile()
      // Верх строки 5 очищен — тоже вопрос «иск. кожа»: решение из строк 2, 3, 5.
      await user.click(cellButton('Материал верха', 5))
      await user.keyboard('{Delete}')
      await openDecision(user, /^Выберите материал верха:/)
      expect(filterChip()).toBe('Материал верха: в файле “иск. кожа” · вопросы')
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле', 'Строка 3 в файле', 'Строка 5 в файле'])
      expect(shownLine()).toBe('Показано 3 из 4 строк')
      expect(screen.getByRole('grid').classList.contains('mk-filtered')).toBe(true)

      // Отмена очистки: строка 5 больше не вопрос и скрыта фильтром.
      await user.keyboard('{Escape}')
      await user.keyboard('{Control>}z{/Control}')
      expect(shownLine()).toBe('Показано 2 из 4 строк')
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2'])

      await user.click(screen.getByRole('button', { name: 'Снять фильтр столбца' }))

      expect(filterChip()).toBeNull()
      expect([shownLine(), visibleRows().length]).toEqual([null, 4])
      expect(screen.getByRole('grid').classList.contains('mk-filtered')).toBe(false)
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2'])
      expect(tableTd(5, 'Материал верха').getAttribute('aria-selected')).toBe('false')
    })

    it('решение вопроса количеств — фильтр по тексту не ставится, прежний снят; его ячейка выделена, окошко открыто', async () => {
      const data = counts()
      data.rows[0].cells.totalPairs = cell('125', '125', 'ask', { reason: 'boxes', note: 'итого 125 не делится на 10 коробок' })
      const { user } = await openFile(data)
      await openDecision(user, /^Укажите, детская ли обувь:/)
      expect(filterChip()).toBe('Детская: в файле (пусто) · вопросы')

      // Вопрос количеств: метка «Строка N», причина — после неё.
      await openDecision(user, 'Проверьте итого пар: строка 1, итого 125 не делится на 10 коробок — исправьте числа')

      expect(filterChip()).toBeNull()
      expect([shownLine(), visibleRows().length]).toEqual([null, 2])
      expect(selected()).toEqual(['Итого пар, строка 1'])
      expectOpen('Итого пар', 2)
    })

    it('цифра при одной выделенной и пустом поиске — N-й предложенный: ответ; после набранного символа цифра идёт в поиск', async () => {
      const { user } = await openFile()
      await openCell(user, 'Материал верха', 2)
      await thisCell(user)

      await user.keyboard('1')

      expect(tableCell(2, 'Материал верха')).toBe('Искусственная кожа')
      // Следующий вопрос того же столбца — строка 3; в её поиске «к», затем «1» — текст поиска, не выбор.
      expectOpen('Материал верха', 3)
      const search = within(dialog('Материал верха')).getByRole('combobox', { name: 'Поиск по списку' }) as HTMLInputElement
      await user.keyboard('к1')
      expect(search.value).toBe('к1')
      expect(tableCell(3, 'Материал верха')).toBe('выберите')
      expectOpen('Материал верха', 3)
    })

    it('цифра при нескольких выделенных — N-й предложенный заполняет все выделенные', async () => {
      const { user } = await openFile()
      await openDecision(user, /^Выберите материал верха:/)

      await user.keyboard('1')

      expect(screen.getByText('Заполнены 2 ячейки')).toBeTruthy()
      await backToTable(user)
      expect([2, 3].map((row) => tableCell(row, 'Материал верха'))).toEqual(['Искусственная кожа', 'Искусственная кожа'])
    })

    it('подсветка при открытии — текущее значение активной ячейки, Enter заполняет им выделенное; пустая — ничего, Enter ничего не заполняет', async () => {
      const { user } = await openFile()
      const popup = await openDecision(user, /^Выберите материал верха:/)
      expect(activeOption(popup)).toBeUndefined()
      await user.keyboard('{Enter}')
      expect(dialog('Материал верха')).toBe(popup)
      expect([2, 3].map((row) => tableCell(row, 'Материал верха'))).toEqual(['выберите', 'выберите'])
      await backToTable(user)

      // Столбец марки, активная — строка 5 («Adidas»): подсвечено «Adidas», Enter заполняет им весь столбец.
      await selectColumn(user, 'Торговая марка', 5)
      await user.keyboard('{Enter}')

      expect(activeOption(dialog('Торговая марка'))).toBe('Adidas')
      // Выделен весь столбец — выбран вариант «Весь столбец», строки «Выбор заполнит…» нет.
      expect(whereOn()).toBe('Весь столбец · 4')
      expect(popNote()).toBeNull()
      await user.keyboard('{Enter}')
      expect(screen.getByText('Заполнены 4 ячейки')).toBeTruthy()
      await backToTable(user)
      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Торговая марка'))).toEqual(['Adidas', 'Adidas', 'Adidas', 'Adidas'])
    })

    it('ответ на одиночный вопрос — окошко следующего вопроса того же столбца, а не следующего по строке', async () => {
      const { user } = await openFile()
      const popup = await openCell(user, 'Пол', 3)
      await thisCell(user)

      await user.click(within(popup).getByRole('option', { name: 'Женский' }))

      // По строке следующим был бы «Размеры» строки 3; по столбцу — пол строки 4. Окошко снова на «Эта ячейка»
      // (хотя пусто в строках 3 и 4).
      expectOpen('Пол', 4)
      expect(whereOn()).toBe('Эта ячейка')
      expect(selected()).toEqual(['Пол, строка 3'])
      expect(tableCell(3, 'Пол')).toBe('Женский')
      expect(tableCell(4, 'Пол')).toBe('выберите')
    })

    it('«Проверить заново» при вопросах недоступна, причина — подписью «Сначала ответьте на вопросы» (aria-describedby)', async () => {
      await openFile(sample({ check: { remarks: [], checked: 3, ai: { used: [], error: '' } } }))

      const recheck = recheckInRow() as HTMLButtonElement
      expect(recheck.disabled).toBe(true)
      const reasonId = recheck.getAttribute('aria-describedby')
      expect(reasonId).toBeTruthy()
      expect(document.getElementById(reasonId as string)?.textContent).toBe('Сначала ответьте на вопросы')
    })

    it('подпись «Сначала ответьте на вопросы» — вне role="status" строки «Замечаний нет»; вопросов нет — ни подписи, ни aria-describedby', async () => {
      await openFile(sample({ check: { remarks: [], checked: 3, ai: { used: [], error: '' } } }))

      const reason = within(remarksRegion()).getByText('Сначала ответьте на вопросы')
      expect(reason.closest('[role="status"]')).toBeNull()
      expect(checkOk()?.contains(reason)).toBe(false)
      expect(recheckInRow().getAttribute('aria-describedby')).toBe(reason.id)
      cleanup()

      await openFile(answered({ check: { remarks: [], checked: 3, ai: { used: [], error: '' } } }))
      expect(screen.queryByText('Сначала ответьте на вопросы')).toBeNull()
      expect(recheckInRow().getAttribute('aria-describedby')).toBeNull()
      expect((recheckInRow() as HTMLButtonElement).disabled).toBe(false)
    })

    it('одиночный ответ, следующий вопрос — в решении из нескольких ячеек: открыта одна ячейка («Эта ячейка»), решением фильтр не ставится', async () => {
      const { user } = await openFile()
      // Размеры строки 3 — единственный вопрос столбца; «Сохранить» без правки подтверждает его.
      const input = within(await openCell(user, 'Размеры', 3)).getByRole('textbox')
      await user.type(input, '{Enter}')

      // По кругу — верх строки 2, решение «иск. кожа» из строк 2 и 3.
      expectOpen('Материал верха', 2)
      expect(activeCell()).toBe('Материал верха, строка 1')
      expect(filterChip()).toBeNull()
      expect(whereOn()).toBe('Эта ячейка')
      expect(selected()).toEqual(['Материал верха, строка 1'])
      expect([shownLine(), visibleRows().length]).toEqual([null, 4])
      expect(popNote()).toBeNull()
    })

    it('одиночный ответ под фильтром решения, следующий вопрос — в другом столбце: фильтр прежнего решения снят', async () => {
      const data = answered()
      for (const row of [0, 1]) data.rows[row].cells.upper = cell('иск. кожа', '', 'ask')
      data.rows[0].cells.sizes = cell('', '', 'ask')
      const { user } = await openFile(data)
      await user.click(answerButton() as HTMLElement)
      expect(filterChip()).toBe('Материал верха: в файле “иск. кожа” · вопросы')
      await user.keyboard('{Escape}')

      // Отвечаем только строке 3: верх строки 2 — ещё вопрос, под фильтр решения она подходит.
      const popup = await openCell(user, 'Материал верха', 3)
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      expectOpen('Размеры', 2)
      expect(filterChip()).toBeNull()
      expect(visibleRows().length).toBe(4)
    })

    it('одиночный ответ, следующий вопрос — в решении из одной ячейки: окошко одной ячейки, фильтра столбца нет', async () => {
      // Верх строки 3 — другой текст: решения «иск. кожа» (строка 2) и «кожзам» (строка 3) — по одной ячейке.
      const data = sample()
      data.rows[1].cells.upper = cell('кожзам', '', 'ask')
      const { user } = await openFile(data)
      const popup = await openCell(user, 'Материал верха', 2)
      await thisCell(user)

      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      expect(tableCell(2, 'Материал верха')).toBe('Текстиль')
      expectOpen('Материал верха', 3)
      expect(filterChip()).toBeNull()
      expect(selected()).toEqual(['Материал верха, строка 2'])
      expect([shownLine(), visibleRows().length]).toEqual([null, 4])
    })

    it('«Отменить» в тосте: фильтр столбца снят, окошко закрыто, откатанные ячейки видны и снова вопросы', async () => {
      const { user } = await openFile()
      await fillDecision(user, /^Выберите материал верха:/, 'Текстиль')
      // Открыто следующее решение (пол) под своим фильтром — строка 2 скрыта.
      expect(filterChip()).toBe('Пол: в файле (пусто) · вопросы')

      await user.click(within(screen.getByText('Заполнены 2 ячейки').closest('.toast') as HTMLElement).getByRole('button', { name: 'Отменить' }))

      expect(filterChip()).toBeNull()
      noDialog()
      expect([shownLine(), visibleRows().length]).toEqual([null, 4])
      expect([2, 3].map((row) => tableCell(row, 'Материал верха'))).toEqual(['выберите', 'выберите'])
      expect([2, 3].map((row) => statusClass(tableTd(row, 'Материал верха')))).toEqual(['mk-ask', 'mk-ask'])
    })

    it('Ctrl+Enter в окошке одной выделенной ячейки — как Enter: не вопрос, вопрос, текстовое поле', async () => {
      const { user } = await openFile()

      // Пол строки 2 (ИИ, «Мужской»): стрелка вниз — «Женский», Ctrl+Enter — в ячейку, окошко закрыто.
      await openCell(user, 'Пол', 2)
      await user.keyboard('{ArrowDown}')
      await ctrlEnter(user)
      expect(tableCell(2, 'Пол')).toBe('Женский')
      noDialog()

      // Верх строки 2 — вопрос, тот же текст ещё в строке 3: «Эта ячейка» — только в ячейку, дальше — верх строки 3.
      await openCell(user, 'Материал верха', 2)
      await thisCell(user)
      await user.keyboard('Шёлк')
      await ctrlEnter(user)
      expect(tableCell(2, 'Материал верха')).toBe('Шёлк')
      expect(tableCell(3, 'Материал верха')).toBe('выберите')
      expectOpen('Материал верха', 3)
      await user.keyboard('{Escape}')

      // Размеры строки 2 — текст: Ctrl+Enter сохраняет набранное.
      const input = within(await openCell(user, 'Размеры', 2)).getByRole('textbox')
      await user.clear(input)
      await user.type(input, '37')
      await ctrlEnter(user)
      expect(tableCell(2, 'Размеры')).toBe('37')
      noDialog()
      await act(async () => undefined)
    })

    it('крестик чипа фильтра — фокус на кнопке активной ячейки', async () => {
      const { user } = await openFile()
      await openDecision(user, /^Выберите материал верха:/)

      await user.click(screen.getByRole('button', { name: 'Снять фильтр столбца' }))

      expect(filterChip()).toBeNull()
      expect(activeCell()).toBe('Материал верха, строка 1')
      expect(document.activeElement).toBe(cellButton('Материал верха', 2))
    })

    it('подпись чипа фильтра — с подсказкой data-tip, в ней полный текст (длинный текст из файла)', async () => {
      const long = 'искусственная кожа с тиснением под крокодила, подкладка — текстиль, стелька — натуральная кожа'
      const data = sample()
      data.rows[0].cells.upper.source = long
      data.rows[1].cells.upper.source = long
      const { user } = await openFile(data)

      await openDecision(user, /^Выберите материал верха:/)

      const text = document.querySelector('.mk-filter-chip-text') as HTMLElement
      expect(text.textContent).toBe(`Материал верха: в файле “${long}” · вопросы`)
      expect(text.getAttribute('data-tip')).toBe(`Материал верха: в файле “${long}” · вопросы`)
    })

    it('решение, ячейки которого скрыты фильтром строк («ИИ»), — фильтр строк переключается на «Все», выделены все ячейки решения', async () => {
      const { user } = await openFile()
      // «ИИ» — только строка 2 (пол); верх строки 3 из решения «иск. кожа» скрыт.
      await pickFilter(user, 'ИИ')
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле'])

      await openDecision(user, /^Выберите материал верха:/)

      expect(currentFilter()).toBe('Все')
      expect(filterChip()).toBe('Материал верха: в файле “иск. кожа” · вопросы')
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2'])
      expectOpen('Материал верха', 2)
    })

    it('переход к следующему решению после заполнения под «Замечаниями» — фильтр строк «Все», если ячейки решения скрыты', async () => {
      // Замечания — по строкам 2, 3: под этим фильтром решение «иск. кожа» видно целиком, пол строки 4 — нет.
      const { user } = await openFile(sample({ check: { remarks: [{ rows: [2, 3], field: 'upper', text: 'Не из списка' }], checked: 3, ai: { used: [], error: '' } } }))
      await pickFilter(user, 'С замечаниями')
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле', 'Строка 3 в файле'])

      await fillDecision(user, /^Выберите материал верха:/, 'Текстиль')

      expect(currentFilter()).toBe('Все')
      expect(filterChip()).toBe('Пол: в файле (пусто) · вопросы')
      expect(selected()).toEqual(['Пол, строка 2', 'Пол, строка 3'])
      expectOpen('Пол', 3)
    })
  })

  describe('Переключатель «Куда заполнить» в окошке ячейки', () => {
    // Материал верха: «иск. кожа» в строках 2, 3 («Иск. Кожа»), 5; в строке 4 — «кожа». Строка 5 без вопросов —
    // фильтр «С вопросами» её скрывает.
    function mixed() {
      const data = sample()
      data.rows[2].cells.upper = cell('кожа', 'Натуральная кожа', 'fixed')
      return data
    }
    const upperCells = () => [2, 3, 4, 5].map((row) => tableCell(row, 'Материал верха'))

    it('одна ячейка, у текста три одинаковых: варианты «Эта ячейка» (первая, выбрана), «С таким текстом · 3», «Весь столбец · 4»; «С таким текстом» — выделены три (и скрытая фильтром), выбор заполняет ровно их', async () => {
      const { user } = await openFile(mixed())
      await pickFilter(user, 'С вопросами')
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле', 'Строка 3 в файле', 'Строка 4 в файле'])

      const popup = await openCell(user, 'Материал верха', 2)

      expect(whereOptions()).toEqual(['Эта ячейка', 'С таким текстом · 3', 'Весь столбец · 4'])
      expect(whereOn()).toBe('Эта ячейка')
      expect(selected()).toEqual(['Материал верха, строка 1'])

      await pickWhere(user, 'С таким текстом')

      expect(whereOn()).toBe('С таким текстом · 3')
      // Видимые 2 и 3 выделены (строка 5 скрыта фильтром, но в выделении); строки «Выбор заполнит…» нет; фокус в поиске.
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2'])
      expect(popNote()).toBeNull()
      expect(document.activeElement).toBe(within(popup).getByRole('combobox', { name: 'Поиск по списку' }))

      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      expect(screen.getByText('Заполнены 3 ячейки')).toBeTruthy()
      await backToTable(user)
      await pickFilter(user, 'Все')
      expect(upperCells()).toEqual(['Текстиль', 'Текстиль', 'Натуральная кожа', 'Текстиль'])
    })

    it('с «С таким текстом» обратно на «Эта ячейка» — выделена одна ячейка окошка, окошко и фокус на месте; выбор отвечает только ей, тоста нет', async () => {
      const { user } = await openFile(mixed())
      const popup = await openCell(user, 'Материал верха', 2)
      await pickWhere(user, 'С таким текстом')
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2', 'Материал верха, строка 4'])

      await pickWhere(user, 'Эта ячейка')

      expect(dialog('Материал верха')).toBe(popup)
      expect(document.activeElement).toBe(within(popup).getByRole('combobox', { name: 'Поиск по списку' }))
      expect(whereOn()).toBe('Эта ячейка')
      expect(selected()).toEqual(['Материал верха, строка 1'])
      expect(popNote()).toBeNull()
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      expect(screen.queryByText(/^Заполнен. \d/)).toBeNull()
      expect(upperCells()).toEqual(['Текстиль', 'выберите', 'Натуральная кожа', 'иск. кожа'])
    })

    it('«Весь столбец» — выделены все 4 ячейки, выбор заполняет все', async () => {
      const { user } = await openFile(mixed())
      const popup = await openCell(user, 'Материал верха', 2)

      await pickWhere(user, 'Весь столбец')

      expect(whereOn()).toBe('Весь столбец · 4')
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2', 'Материал верха, строка 3', 'Материал верха, строка 4'])
      expect(popNote()).toBeNull()
      await user.click(within(popup).getByRole('option', { name: 'Шёлк' }))

      expect(screen.getByText('Заполнены 4 ячейки')).toBeTruthy()
      await backToTable(user)
      expect(upperCells()).toEqual(['Шёлк', 'Шёлк', 'Шёлк', 'Шёлк'])
    })

    it('текст уникален — «С таким текстом» нет, выбрана «Эта ячейка»; одинаковый во всём столбце — нет «Весь столбец»; в столбце одна ячейка — переключателя нет', async () => {
      const { user } = await openFile(mixed())

      // «кожа» — только в строке 4.
      await openCell(user, 'Материал верха', 4)
      expect(whereOptions()).toEqual(['Эта ячейка', 'Весь столбец · 4'])
      expect(whereOn()).toBe('Эта ячейка')
      expect(selected()).toEqual(['Материал верха, строка 3'])
      expect(popNote()).toBeNull()
      await user.keyboard('{Escape}')
      // «Adidas» — только в строке 5.
      await openCell(user, 'Торговая марка', 5)
      expect(whereOptions()).toEqual(['Эта ячейка', 'Весь столбец · 4'])
      expect(whereOn()).toBe('Эта ячейка')
      cleanup()

      // Все 4 «иск. кожа» (регистр не важен): «С таким текстом» и есть весь столбец; выбрана всё равно «Эта ячейка».
      const second = await openFile()
      await openCell(second.user, 'Материал верха', 3)
      expect(whereOptions()).toEqual(['Эта ячейка', 'С таким текстом · 4'])
      expect(whereOn()).toBe('Эта ячейка')
      cleanup()

      // Одна строка в файле: остался бы один вариант «Эта ячейка» — переключателя и низа окошка нет.
      const data = mixed()
      data.rows = data.rows.slice(0, 1)
      const third = await openFile(data)
      await openCell(third.user, 'Материал верха', 2)
      expect(whereGroup()).toBeNull()
      expect(document.querySelector('.mk-pop-cell .mk-pop-foot')).toBeNull()
    })

    it('выбрали «С таким текстом» или «Весь столбец», закрыли без ответа — повторное открытие (Enter, F2, печатный символ, щелчок) снова на «Эта ячейка»; ответ только в неё', async () => {
      const { user } = await openFile(mixed())
      await openCell(user, 'Материал верха', 2)
      const reopen = [() => user.keyboard('{Enter}'), () => user.keyboard('{F2}'), () => user.keyboard('т'), () => user.click(cellButton('Материал верха', 2))]
      for (const [i, open] of reopen.entries()) {
        await pickWhere(user, i % 2 ? 'Весь столбец' : 'С таким текстом')
        expect(selected(), `открытие ${i}`).toHaveLength(i % 2 ? 4 : 3)
        await user.keyboard('{Escape}')
        noDialog()

        await open()

        expectOpen('Материал верха', 2)
        expect(whereOn(), `открытие ${i}`).toBe('Эта ячейка')
        expect(selected(), `открытие ${i}`).toEqual(['Материал верха, строка 1'])
      }
      await user.click(within(dialog('Материал верха')).getByRole('option', { name: 'Текстиль' }))
      expect(upperCells()).toEqual(['Текстиль', 'выберите', 'Натуральная кожа', 'иск. кожа'])
    })

    it('своё выделение (Shift) из двух — ни один вариант не выбран, «Выбор заполнит 2 ячейки», выбор заполняет обе', async () => {
      const { user } = await openFile(mixed())
      await user.click(cellButton('Материал верха', 2))
      await user.keyboard('{Shift>}{ArrowDown}{/Shift}')
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2'])

      await user.keyboard('{Enter}')

      // Выделение не меняется (выделено несколько); окошко — у активной (строка 3).
      expectOpen('Материал верха', 3)
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2'])
      expect(whereOptions()).toEqual(['Эта ячейка', 'С таким текстом · 3', 'Весь столбец · 4'])
      expect(whereOn()).toBeNull()
      expect(popNote()).toBe('Выбор заполнит 2 ячейки')
      await user.click(within(dialog('Материал верха')).getByRole('option', { name: 'Шёлк' }))

      expect(screen.getByText('Заполнены 2 ячейки')).toBeTruthy()
      await backToTable(user)
      expect(upperCells()).toEqual(['Шёлк', 'Шёлк', 'Натуральная кожа', 'иск. кожа'])
    })

    it('весь столбец (Ctrl+Пробел) из четырёх — выбран «Весь столбец · 4», «Выбор заполнит…» нет, выбор заполняет все четыре', async () => {
      const { user } = await openFile(mixed())
      await selectColumn(user, 'Материал верха', 2)
      await user.keyboard('{Enter}')

      expect(whereOptions()).toEqual(['Эта ячейка', 'С таким текстом · 3', 'Весь столбец · 4'])
      expect(whereOn()).toBe('Весь столбец · 4')
      expect(popNote()).toBeNull()
      await user.click(within(dialog('Материал верха')).getByRole('option', { name: 'Шёлк' }))

      expect(screen.getByText('Заполнены 4 ячейки')).toBeTruthy()
      await backToTable(user)
      expect(upperCells()).toEqual(['Шёлк', 'Шёлк', 'Шёлк', 'Шёлк'])
    })

    it('текстовое поле: при нескольких выделенных «Сохранить» заполняет все', async () => {
      const { user } = await openFile()
      await selectCells(user, 'Размеры', [2, 3])
      await user.keyboard('{Enter}')
      const popup = dialog('Размеры')
      expect(popNote()).toBe('Выбор заполнит 2 ячейки')
      const input = within(popup).getByRole('textbox')
      await user.clear(input)
      await user.type(input, '37')

      await user.click(within(popup).getByRole('button', { name: 'Сохранить' }))

      expect(screen.getByText('Заполнены 2 ячейки')).toBeTruthy()
      await backToTable(user)
      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Размеры'))).toEqual(['37', '37', '40', '38'])
    })

    it('кнопки «Заполнить» в окошке нет: «Эта ячейка», «С таким текстом», своё выделение', async () => {
      const { user } = await openFile(mixed())
      const popup = await openCell(user, 'Материал верха', 2)
      expect(whereOn()).toBe('Эта ячейка')
      noFillButton()
      expect(within(popup).queryAllByRole('button', { name: (name) => !name.startsWith('Удалить «') })).toEqual([])

      await pickWhere(user, 'С таким текстом')
      expect(whereOn()).toBe('С таким текстом · 3')
      noFillButton()
      expect(within(popup).queryAllByRole('button', { name: (name) => !name.startsWith('Удалить «') })).toEqual([])
      await user.keyboard('{Escape}')

      await user.keyboard('{Shift>}{ArrowDown}{/Shift}')
      await user.keyboard('{Enter}')
      expect(popNote()).toBe('Выбор заполнит 2 ячейки')
      noFillButton()
      expect(within(dialog('Материал верха')).queryAllByRole('button', { name: (name) => !name.startsWith('Удалить «') })).toEqual([])
    })
  })

  describe('главная кнопка по этапу', () => {
    // Кнопки шапки (главная, если есть) и пункты меню «⋯» — одним списком: главная в меню не повторяется.
    // Главные среди кнопок шапки — primary: без класса secondary. «Ответить» — с числом решений в подписи («Ответить на 3»).
    const MAIN = ['Ответить', 'Проверить', 'Проверить заново', SEND]
    const headButton = (name: string) => within(headActions()).queryByRole('button', { name: name === 'Ответить' ? /^Ответить на \d+$/ : name })
    const shown = () => [...MAIN.filter((name) => headButton(name)), ...moreLabels()]
    const primary = () => MAIN.filter((name) => { const button = headButton(name); return button !== null && !button.classList.contains('secondary') })
    const check = (remarks: MarkingRemark[], checked = 3) => ({ remarks, checked, ai: { used: [], error: '' } })
    // Пункты меню «⋯»: фото, затем пункты этапа (middle).
    const menu = (...middle: string[]) => ['Оценить по фото', ...middle, 'Отправить на модерацию']

    it('есть вопросы — одна главная «Ответить на N», «Проверить» и «Отправить на модерацию» — в меню «⋯», недоступны с причиной', async () => {
      await openFile()
      expect(shown()).toEqual(['Ответить', ...menu('Проверить')])
      expect(primary()).toEqual(['Ответить'])
      expect(answerButton()?.textContent).toBe('Ответить на 3')
      expect(peekMore(() => [moreItem('Проверить').disabled, moreItem('Отправить на модерацию').disabled])).toEqual([true, true])
      expect(moreNote('Отправить на модерацию')).toBe('сначала ответьте на вопросы сайта')
    })

    it('«Ответить на N» главная и при открытом решении из нескольких ячеек (кнопки «Заполнить» нет); главная на экране одна', async () => {
      // Главные (без класса secondary, не значки) кнопки шапки.
      const primaries = () => within(headActions()).getAllByRole('button')
        .filter((button) => !button.classList.contains('secondary') && !button.classList.contains('icon-button'))
      const { user } = await openFile()
      expect(primaries()).toEqual([answerButton()])

      await user.click(answerButton() as HTMLElement)

      expect(popNote()).toBe('Выбор заполнит 2 ячейки')
      noFillButton()
      expect(answerButton()?.classList.contains('secondary')).toBe(false)
      expect(primaries()).toEqual([answerButton()])
    })

    it('вопросы есть и замечания есть — главная по-прежнему «Ответить»', async () => {
      await openFile(sample({ check: check([{ rows: [5], field: 'upper', text: 'Не из списка' }]) }))
      expect(shown()).toEqual(['Ответить', ...menu('Проверить')])
      expect(primary()).toEqual(['Ответить'])
    })

    it('вопросов нет, проверки не было (или ничего не проверено) — «Проверить»', async () => {
      await openFile(answered())
      expect(shown()).toEqual(['Проверить', ...menu()])
      expect(primary()).toEqual(['Проверить'])
      cleanup()

      await openFile(answered({ check: check([], 0) }))
      expect(shown()).toEqual(['Проверить', ...menu()])
      expect(primary()).toEqual(['Проверить'])
    })

    it('после проверки остались неразобранные замечания — главной нет, «Проверить» — доступный пункт меню «⋯»', async () => {
      await openFile(answered({ check: check([{ rows: [3], field: 'gender', text: 'Пол не указан' }]) }))
      expect(shown()).toEqual(menu('Проверить'))
      expect(primary()).toEqual([])
      expect(mainButton()).toBeNull()
      expect(peekMore(() => moreItem('Проверить').disabled)).toBe(false)
      expect(moreNote('Проверить')).toBeNull()
    })

    it('после проверки замечаний нет — главная «Отправить на получение маркировки» (доступна), «Отправить на модерацию» в меню «⋯» доступна, «Проверить заново» — в строке; щелчок — коды всем строкам, кнопка уходит', async () => {
      const done = answered({ check: check([]) })
      const { user } = await openFile(done)
      expect(shown()).toEqual([SEND, ...menu()])
      expect(primary()).toEqual([SEND])
      expect(mainButton()).toBe(sendButton())
      expect(sendButton()?.disabled).toBe(false)
      expect(peekMore(() => moreItem('Отправить на модерацию').disabled)).toBe(false)
      expectCheckOk()

      // Один запрос статуса на все строки; ответ — файл, где всем строкам выданы коды: кнопки больше нет.
      setStages.mockResolvedValue({ ...done, rows: done.rows.map((row) => ({ ...row, stage: 'received' as const, marks: 2 })) })
      await user.click(sendButton() as HTMLButtonElement)

      await waitFor(() => expect(sendButton()).toBeNull())
      expect(setStages.mock.calls).toEqual([[12, { all: true, stage: 'received' }]])
      expect([submitFile, saveFile, checkFile].map((fn) => fn.mock.calls.length)).toEqual([0, 0, 0])
      expect(moreMenu()).toBeNull()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(shown()).toEqual(menu())
    })

    it('после «Принять все подсказки» замечаний не осталось — строка «Замечаний нет», главная «Отправить на получение маркировки», «Проверить» ушла из меню', async () => {
      const { user } = await openFile(answered({ check: check([{ rows: [3], field: 'gender', text: 'Пол не указан', suggestion: 'Женский' }]) }))
      expect(primary()).toEqual([])

      await user.click(within(remarksRegion()).getByRole('button', { name: 'Принять все подсказки (1)' }))

      expectCheckOk()
      expect(shown()).toEqual([SEND, ...menu()])
      expect(primary()).toEqual([SEND])
    })

    it('«Оставить» последнего замечания — строка «Замечаний нет»; отмена возвращает карточку и «Проверить» в шапке', async () => {
      const { user } = await openFile(answered({ check: check([{ rows: [5], field: 'upper', text: 'Не из списка' }]) }))

      await user.click(within(remarksRegion()).getByRole('button', { name: 'Оставить' }))

      expectCheckOk()
      expect(shown()).toEqual([SEND, ...menu()])
      expect(primary()).toEqual([SEND])

      await user.click(screen.getByRole('button', { name: 'Отменить правку' }))

      expect(checkOk()).toBeUndefined()
      expect(captions(remarksRegion())).toEqual(['Строка 4 · Материал верха'])
      expect(screen.queryByRole('button', { name: 'Проверить заново' })).toBeNull()
      expect(shown()).toEqual(menu('Проверить'))
      expect(primary()).toEqual([])
    })

    it('проверка из кнопки без замечаний — строка «Замечаний нет»; «Проверить заново» из строки проверяет снова, новые замечания возвращают карточку и «Проверить»', async () => {
      checkFile.mockResolvedValue(check([]))
      const { user } = await openFile(answered())

      await user.click(stageAction('Проверить'))

      await waitFor(() => expect(checkOk()).toBeTruthy())
      expectCheckOk()
      expect(shown()).toEqual([SEND, ...menu()])
      expect(primary()).toEqual([SEND])

      checkFile.mockResolvedValue(check([{ rows: [5], field: 'upper', text: 'Не из списка' }]))
      await user.click(recheckInRow())

      await screen.findByText('Не из списка')
      expect(checkFile).toHaveBeenCalledTimes(2)
      expect(checkFile).toHaveBeenLastCalledWith(12)
      expect(captions(remarksRegion())).toEqual(['Строка 4 · Материал верха'])
      expect(checkOk()).toBeUndefined()
      expect(screen.queryByRole('button', { name: 'Проверить заново' })).toBeNull()
      expect(shown()).toEqual(menu('Проверить'))
      expect(primary()).toEqual([])
    })

    it('«Проверить заново» из строки без новых замечаний — снова строка «Замечаний нет»', async () => {
      checkFile.mockResolvedValue(check([]))
      const { user } = await openFile(answered({ check: check([]) }))

      await user.click(recheckInRow())

      await waitFor(() => expect(checkFile).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(checkOk()).toBeTruthy())
      expectCheckOk()
      expect(shown()).toEqual([SEND, ...menu()])
    })

    it('ответ на последний вопрос — вместо «Ответить на N» главной становится «Проверить»', async () => {
      const data = answered()
      data.rows[1].cells.sizes.status = 'ask'
      const { user } = await openFile(data)
      expect(primary()).toEqual(['Ответить'])

      await user.type(within(await openCell(user, 'Размеры', 3)).getByRole('textbox'), '{Enter}')

      expect(primary()).toEqual(['Проверить'])
    })
  })

  describe('фильтр столбца: окошко в заголовке, чип, переход к скрытой ячейке', () => {
    // Верх строки 4 — «замша» (вопрос): в столбце два текста — «иск. кожа» (строки 2, 3 — вопросы, 5 — решена) и «замша».
    function suede() {
      const data = sample()
      data.rows[2].cells.upper = cell('замша', '', 'ask')
      return data
    }

    it('кнопка «Фильтр: {полное название}» в заголовке каждого столбца; щелчок — окошко-диалог (aria-expanded), повторный — закрывает', async () => {
      const { user } = await openFile(counts())
      askColumns()
      const filterLabels =() => within(screen.getByRole('grid')).getAllByRole('button', { name: /^Фильтр: / }).map((button) => button.getAttribute('aria-label'))
      // «С вопросами»: кнопки только у видимых столбцов.
      expect(filterLabels()).toEqual(['Фильтр: Артикул', 'Фильтр: Продукция для детей/подростков', 'Фильтр: Количество пар в одной коробке'])
      allColumns()
      const buttons = within(screen.getByRole('grid')).getAllByRole('button', { name: /^Фильтр: / })
      expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
        'Фильтр: Артикул', 'Фильтр: Продукция для детей/подростков', 'Фильтр: Количество коробок', 'Фильтр: Количество пар в одной коробке', 'Фильтр: Итого пар',
      ])
      expect(buttons.map((button) => [button.hasAttribute('aria-pressed'), button.getAttribute('aria-expanded')])).toEqual(Array(5).fill([false, 'false']))

      await user.click(filterButton('Продукция для детей/подростков'))
      expect(screen.getByRole('dialog', { name: 'Фильтр: Продукция для детей/подростков' })).toBeTruthy()
      expect(filterButton('Продукция для детей/подростков').getAttribute('aria-expanded')).toBe('true')

      await user.click(filterButton('Продукция для детей/подростков'))
      noDialog()
      expect(filterButton('Продукция для детей/подростков').getAttribute('aria-expanded')).toBe('false')

      // Фильтр поставлен — к подписи добавляется « (включён)», aria-pressed по-прежнему нет.
      await user.click(filterButton('Продукция для детей/подростков'))
      await user.click(showButton())
      expect(filterButton('Продукция для детей/подростков').getAttribute('aria-label')).toBe('Фильтр: Продукция для детей/подростков (включён)')
      expect(filterButton('Продукция для детей/подростков').hasAttribute('aria-pressed')).toBe(false)
      expect(filterButton('Артикул').getAttribute('aria-label')).toBe('Фильтр: Артикул')
    })

    it('счётчик вопросов в заголовке читается «N вопрос/вопроса/вопросов» (слово — скрытым текстом .sr-only)', async () => {
      const data = sample()
      for (const row of data.rows) row.cells.sizes = cell('', '', 'ask')
      data.rows.push({ sourceRow: 6, cells: { ...data.rows[3].cells, sizes: cell('', '', 'ask') } })
      await openFile(data)
      const badge = (title: string) => (filterButton(title).closest('th') as HTMLElement).querySelector('.mk-col-ask')
      // Верх — вопросы в строках 2, 3; размеры — во всех пяти.
      expect(badge('Материал верха')?.textContent).toBe('2 вопроса')
      expect(badge('Материал верха')?.querySelector('.sr-only')?.textContent).toBe(' вопроса')
      expect(badge('Размеры')?.textContent).toBe('5 вопросов')
      cleanup()

      await openFile()
      expect(badge('Размеры')?.textContent).toBe('1 вопрос')
    })

    it('окошко: «Значение в таблице» (первым, выбрано) / «Текст в файле», «Содержит…», «Только вопросы · N» включена; при ней — значения с вопросами и «ещё N решено», без неё — все и число ячеек', async () => {
      const { user } = await openFile(suede())
      await openFilter(user, 'Материал верха')

      const by = within(filterDialog()).getByRole('radiogroup', { name: 'Фильтровать по' })
      expect(within(by).getAllByRole('radio').map((radio) => [radio.textContent, radio.getAttribute('aria-checked')]))
        .toEqual([['Значение в таблице', 'true'], ['Текст в файле', 'false']])
      expect(filterItems()).toEqual(['☑ (пусто) 3'])
      await bySource(user)
      expect(within(filterDialog()).getByRole('searchbox', { name: 'Содержит' })).toBeTruthy()
      expect(onlyAsksBox().checked).toBe(true)
      expect(onlyAsksBox().disabled).toBe(false)
      expect(onlyAsksBox().parentElement?.textContent).toBe('Только вопросы · 3')
      expect(filterItems()).toEqual(['☑ «иск. кожа» (ещё 1 решено) 2', '☑ «замша» 1'])
      expect(selectAllBox().checked).toBe(true)
      expect(selectAllBox().indeterminate).toBe(false)
      expect(within(filterDialog()).getByRole('button', { name: 'Отмена' })).toBeTruthy()
      expect(showButton().textContent).toBe('Показать 3 и выделить')

      await user.click(onlyAsksBox())

      expect(filterItems()).toEqual(['☑ «иск. кожа» (1 решено) 3', '☑ «замша» 1'])
      expect(showButton().textContent).toBe('Показать 4 и выделить')
    })

    it('«(Выделить все)» — три состояния; ничего не отмечено — «Показать 0 и выделить» недоступна', async () => {
      const { user } = await openFile(suede())
      await openFilter(user, 'Материал верха')
      await bySource(user)

      await user.click(valueBox('«замша»'))
      expect(selectAllBox().checked).toBe(false)
      expect(selectAllBox().indeterminate).toBe(true)
      expect(showButton().textContent).toBe('Показать 2 и выделить')

      // Отмечена часть — «(Выделить все)» отмечает все.
      await user.click(selectAllBox())
      expect(filterItems()).toEqual(['☑ «иск. кожа» (ещё 1 решено) 2', '☑ «замша» 1'])
      expect(selectAllBox().indeterminate).toBe(false)

      await user.click(selectAllBox())
      expect(filterItems()).toEqual(['☐ «иск. кожа» (ещё 1 решено) 2', '☐ «замша» 1'])
      expect(selectAllBox().checked).toBe(false)
      expect(selectAllBox().indeterminate).toBe(false)
      expect(showButton().textContent).toBe('Показать 0 и выделить')
      expect(showButton().disabled).toBe(true)
    })

    it('«Показать N и выделить»: фильтр столбца и чип, выделены подходящие вопросы, активная — первая, окошко ячейки не открыто; повторно окошко — с этим состоянием («Текст в файле»); «Отмена» — ничего не меняет, фокус на кнопке фильтра', async () => {
      const { user } = await openFile(suede())
      await openFilter(user, 'Материал верха')
      await bySource(user)
      await user.click(valueBox('«замша»'))

      await user.click(showButton())

      noDialog()
      expect(filterChip()).toBe('Материал верха: в файле “иск. кожа” · вопросы')
      expect(filterOn('Материал верха')).toBe(true)
      expect(filterOn('Пол')).toBe(false)
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле', 'Строка 3 в файле'])
      expect(shownStatus()).toBe('Показано 2 из 4 строк')
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2'])
      expect(activeCell()).toBe('Материал верха, строка 1')

      await openFilter(user, 'Материал верха')
      // Уже стоящий фильтр открывается в своём режиме, а не на «Значение в таблице».
      expect(within(filterDialog()).getByRole('radio', { name: 'Текст в файле' }).getAttribute('aria-checked')).toBe('true')
      expect(onlyAsksBox().checked).toBe(true)
      expect(filterItems()).toEqual(['☑ «иск. кожа» (ещё 1 решено) 2', '☐ «замша» 1'])
      await user.click(valueBox('«замша»'))
      await user.click(within(filterDialog()).getByRole('button', { name: 'Отмена' }))

      noDialog()
      expect(document.activeElement).toBe(filterButton('Материал верха'))
      expect(filterChip()).toBe('Материал верха: в файле “иск. кожа” · вопросы')
      expect(shownStatus()).toBe('Показано 2 из 4 строк')
    })

    it('«Значение в таблице» — список значений, отметки сбрасываются (и при возврате к «Текст в файле»); фильтр по значению без вопросов — выделены все подходящие', async () => {
      const { user } = await openFile(suede())
      await openFilter(user, 'Материал верха')
      await bySource(user)
      await user.click(valueBox('«замша»'))

      await user.click(within(filterDialog()).getByRole('radio', { name: 'Значение в таблице' }))
      expect(filterItems()).toEqual(['☑ (пусто) 3'])
      await user.click(onlyAsksBox())
      expect(filterItems()).toEqual(['☑ (пусто) 3', '☑ «иск. кожа» (решено) 1'])

      await user.click(within(filterDialog()).getByRole('radio', { name: 'Текст в файле' }))
      expect(filterItems()).toEqual(['☑ «иск. кожа» (1 решено) 3', '☑ «замша» 1'])

      await user.click(within(filterDialog()).getByRole('radio', { name: 'Значение в таблице' }))
      await user.click(valueBox('(пусто)'))
      await user.click(showButton())

      expect(filterChip()).toBe('Материал верха: значение “иск. кожа”')
      expect(selected()).toEqual(['Материал верха, строка 4'])
      expect(activeCell()).toBe('Материал верха, строка 4')
      noDialog()
    })

    it('«Содержит…» сужает список и само условие (чип «содержит “…”»); ничего не нашлось — «Показать 0» недоступна', async () => {
      const { user } = await openFile(suede())
      await openFilter(user, 'Материал верха')
      await bySource(user)
      const search = within(filterDialog()).getByRole('searchbox', { name: 'Содержит' })

      await user.type(search, 'xyz')
      expect(filterItems()).toEqual([])
      expect(showButton().textContent).toBe('Показать 0 и выделить')
      expect(showButton().disabled).toBe(true)

      await user.clear(search)
      await user.type(search, 'ЗАМ')
      expect(filterItems()).toEqual(['☑ «замша» 1'])
      await user.click(showButton())

      expect(filterChip()).toBe('Материал верха: в файле содержит “ЗАМ” · вопросы')
      expect(selected()).toEqual(['Материал верха, строка 3'])
      expect(shownStatus()).toBe('Показано 1 из 4 строк')
    })

    it('в столбце нет вопросов — «Только вопросы · 0» выключена и недоступна, все значения с числом ячеек и подписью «решено»; выделены все подходящие', async () => {
      const { user } = await openFile()
      await openFilter(user, 'Торговая марка')
      await bySource(user)

      expect(onlyAsksBox().checked).toBe(false)
      expect(onlyAsksBox().disabled).toBe(true)
      expect(onlyAsksBox().parentElement?.textContent).toBe('Только вопросы · 0')
      expect(filterItems()).toEqual(['☑ «Nike» (решено) 3', '☑ «Adidas» (решено) 1'])
      await user.click(valueBox('«Nike»'))
      await user.click(showButton())

      expect(filterChip()).toBe('Торговая марка: в файле “Adidas”')
      expect(selected()).toEqual(['Торговая марка, строка 4'])
      expect(activeCell()).toBe('Торговая марка, строка 4')
      noDialog()
    })

    it('чип: больше трёх значений — «N значений», 2–3 — через запятую в кавычках; среди подходящих есть вопрос — выделен только он', async () => {
      const data = sample()
      data.rows.push({ sourceRow: 6, cells: { ...data.rows[3].cells, sizes: cell('42', '42', 'ok') } })
      const { user } = await openFile(data)
      await openFilter(user, 'Размеры')
      await bySource(user)
      await user.click(onlyAsksBox())
      expect(filterItems()).toEqual(['☑ «36-40» (решено) 1', '☑ «36--41» 1', '☑ «40» (решено) 1', '☑ «38» (решено) 1', '☑ «42» (решено) 1'])
      await user.click(valueBox('«42»'))
      await user.click(showButton())

      expect(filterChip()).toBe('Размеры: в файле 4 значения')
      expect(shownStatus()).toBe('Показано 4 из 5 строк')
      expect(selected()).toEqual(['Размеры, строка 2'])

      await openFilter(user, 'Размеры')
      await user.click(valueBox('«40»'))
      await user.click(showButton())
      expect(filterChip()).toBe('Размеры: в файле “36-40”, “36--41”, “38”')

      await openFilter(user, 'Размеры')
      await user.click(valueBox('«36-40»'))
      await user.click(showButton())
      expect(filterChip()).toBe('Размеры: в файле “36--41”, “38”')
      expect(shownStatus()).toBe('Показано 2 из 5 строк')
    })

    it('фильтры разных столбцов складываются, как в Excel: окошко — только значения строк, оставшихся после остальных фильтров; чип на каждый, крестик снимает свой, «Снять фильтр» — все', async () => {
      const { user } = await openFile()
      // Размеры: всё, кроме «40» (строка 4) — видны строки 2, 3, 5.
      await openFilter(user, 'Размеры')
      await user.click(onlyAsksBox())
      await user.click(valueBox('«40»'))
      await user.click(showButton())
      expect(filterChips()).toEqual(['Размеры: значение “36-40”, “36--41”, “38”'])

      // Торговая марка: в списке и числах — только видимые строки (Nike в строках 2, 3; строка 4 скрыта).
      await openFilter(user, 'Торговая марка')
      expect(filterItems()).toEqual(['☑ «Nike» (решено) 2', '☑ «Adidas» (решено) 1'])
      expect(showButton().textContent).toBe('Показать 3 и выделить')
      await user.click(valueBox('«Adidas»'))
      expect(showButton().textContent).toBe('Показать 2 и выделить')
      await user.click(showButton())

      expect(filterChips()).toEqual(['Размеры: значение “36-40”, “36--41”, “38”', 'Торговая марка: значение “Nike”'])
      expect([filterOn('Размеры'), filterOn('Торговая марка')]).toEqual([true, true])
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле', 'Строка 3 в файле'])
      expect(shownStatus()).toBe('Показано 2 из 4 строк')
      expect(selected()).toEqual(['Торговая марка, строка 1', 'Торговая марка, строка 2'])

      // Окошко «Размеры» теперь считает по строкам Nike (2, 3, 4): «38» (Adidas) в списке нет, «40» по-прежнему снято.
      await openFilter(user, 'Размеры')
      expect(filterItems()).toEqual(['☑ «36-40» (решено) 1', '☑ «36--41» 1', '☐ «40» (решено) 1'])
      await user.click(within(filterDialog()).getByRole('button', { name: 'Отмена' }))

      // Крестик чипа снимает только свой фильтр.
      const chip = Array.from(document.querySelectorAll<HTMLElement>('.mk-filter-chip')).find((item) => item.textContent?.startsWith('Торговая марка'))
      await user.click(within(chip as HTMLElement).getByRole('button', { name: 'Снять фильтр столбца' }))
      expect(filterChips()).toEqual(['Размеры: значение “36-40”, “36--41”, “38”'])
      expect([filterOn('Размеры'), filterOn('Торговая марка')]).toEqual([true, false])
      expect(shownStatus()).toBe('Показано 3 из 4 строк')

      // «Снять фильтр» — все фильтры столбцов.
      await openFilter(user, 'Торговая марка')
      await user.click(valueBox('«Nike»'))
      await user.click(showButton())
      expect(filterChips()).toEqual(['Размеры: значение “36-40”, “36--41”, “38”', 'Торговая марка: значение “Adidas”'])
      expect(shownStatus()).toBe('Показано 1 из 4 строк')
      await user.click(clearFilterButton() as HTMLElement)
      expect(filterChips()).toEqual([])
      expect([shownStatus(), visibleRows().length]).toEqual([null, 4])
    })

    it('отмечено всё, что осталось в списке после фильтров других столбцов, — фильтр этого столбца снимается, как «(Выделить все)» в Excel', async () => {
      const { user } = await openFile()
      await openFilter(user, 'Размеры')
      await user.click(onlyAsksBox())
      await user.click(valueBox('«40»'))
      await user.click(showButton())
      await openFilter(user, 'Торговая марка')
      await user.click(valueBox('«Nike»'))
      await user.click(showButton())
      expect(filterChips()).toEqual(['Размеры: значение “36-40”, “36--41”, “38”', 'Торговая марка: значение “Adidas”'])

      // Под Adidas — одна строка 5: в «Размерах» только «38», и он отмечен.
      await openFilter(user, 'Размеры')
      expect(filterItems()).toEqual(['☑ «38» (решено) 1'])
      expect(selectAllBox().checked).toBe(true)
      await user.click(showButton())

      expect(filterChips()).toEqual(['Торговая марка: значение “Adidas”'])
      expect(shownStatus()).toBe('Показано 1 из 4 строк')
    })

    it('фильтр строк работает вместе: список, числа и «Показать N» — только по видимым строкам; фильтр окошка заменяет фильтр решения на другом столбце', async () => {
      const { user } = await openFile()
      await openDecision(user, /^Выберите материал верха:/)
      await user.keyboard('{Escape}')
      expect(filterChip()).toBe('Материал верха: в файле “иск. кожа” · вопросы')
      await pickFilter(user, 'С вопросами')

      await openFilter(user, 'Торговая марка')
      await bySource(user)
      // Под «Вопросы» видны строки 2, 3, 4 — все Nike; Adidas (строка 5) скрыта и в списке не показан.
      expect(filterItems()).toEqual(['☑ «Nike» (решено) 3'])
      expect(showButton().textContent).toBe('Показать 3 и выделить')
      await user.type(within(filterDialog()).getByRole('searchbox', { name: 'Содержит' }), 'nik')
      await user.click(showButton())

      expect(filterChip()).toBe('Торговая марка: в файле содержит “nik”')
      expect(filterOn('Материал верха')).toBe(false)
      expect(filterOn('Торговая марка')).toBe(true)
      expect(currentFilter()).toBe('С вопросами')
      expect(shownStatus()).toBe('Показано 3 из 4 строк')
      expect(selected()).toEqual(['Торговая марка, строка 1', 'Торговая марка, строка 2', 'Торговая марка, строка 3'])

      await user.click(screen.getByRole('button', { name: 'Снять фильтр столбца' }))
      expect(filterChip()).toBeNull()
      expect(filterOn('Торговая марка')).toBe(false)
    })

    it('числа «Только вопросы · N» и у значений — по строкам фильтра строк', async () => {
      const { user } = await openFile()
      await openFilter(user, 'Материал верха')
      await bySource(user)
      expect(onlyAsksBox().parentElement?.textContent).toBe('Только вопросы · 2')
      expect(filterItems()).toEqual(['☑ «иск. кожа» (ещё 2 решено) 2'])
      await user.keyboard('{Escape}')

      // «ИИ» — видна только строка 2: один вопрос верха, решённых с этим текстом среди видимых нет.
      await pickFilter(user, 'ИИ')
      await openFilter(user, 'Материал верха')
      await bySource(user)
      expect(onlyAsksBox().parentElement?.textContent).toBe('Только вопросы · 1')
      expect(filterItems()).toEqual(['☑ «иск. кожа» 1'])
      expect(showButton().textContent).toBe('Показать 1 и выделить')
    })

    it('фильтр без условий (все значения, без «Только вопросы» и поиска) не ставится, прежний снимается; выделены все ячейки столбца', async () => {
      const { user } = await openFile()
      await openDecision(user, /^Выберите материал верха:/)
      await user.keyboard('{Escape}')
      expect(filterChip()).toBe('Материал верха: в файле “иск. кожа” · вопросы')

      await openFilter(user, 'Торговая марка')
      expect(showButton().textContent).toBe('Показать 4 и выделить')
      await user.click(showButton())

      expect(filterChip()).toBeNull()
      expect(filterOn('Торговая марка')).toBe(false)
      expect(filterOn('Материал верха')).toBe(false)
      expect([shownStatus(), visibleRows().length]).toEqual([null, 4])
      expect(selected()).toEqual(['Торговая марка, строка 1', 'Торговая марка, строка 2', 'Торговая марка, строка 3', 'Торговая марка, строка 4'])
      noDialog()

      // Столбец с вопросами: «Только вопросы» снята, все значения — тоже без фильтра; выделены вопросы.
      await openFilter(user, 'Материал верха')
      await user.click(onlyAsksBox())
      await user.click(showButton())
      expect(filterChip()).toBeNull()
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2'])
    })

    it('ручной фильтр остаётся после ответа; следующий вопрос — среди видимых строк (скрытый пропускается)', async () => {
      // Верх: строки 2 и 4 — «иск. кожа», 3 — «замша» (все вопросы).
      const data = sample()
      data.rows[1].cells.upper = cell('замша', '', 'ask')
      data.rows[2].cells.upper = cell('иск. кожа', '', 'ask')
      const { user } = await openFile(data)
      await openFilter(user, 'Материал верха')
      await bySource(user)
      await user.click(valueBox('«замша»'))
      await user.click(showButton())
      expect(filterChip()).toBe('Материал верха: в файле “иск. кожа” · вопросы')
      expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 3'])

      // Одна ячейка: щелчок по другой видимой (выделение сбрасывается на неё), затем окошко строки 2.
      await user.click(cellButton('Материал верха', 4))
      const popup = await openCell(user, 'Материал верха', 2)
      await thisCell(user)
      expect(selected()).toEqual(['Материал верха, строка 1'])
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      // Без фильтра следующим был бы верх строки 3 («замша», скрыта) — ручной фильтр её пропускает.
      expect(tableCell(4, 'Материал верха')).toBe('выберите')
      expectOpen('Материал верха', 4)
      expect(filterChip()).toBe('Материал верха: в файле “иск. кожа” · вопросы')
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 4 в файле'])
    })

    it('ручной фильтр: следующий видимый вопрос в решении из нескольких ячеек — решение не открывается, фильтр тот же, окошко одной ячейки', async () => {
      // Верх: строка 2 — «кожзам», строки 3 и 4 — «иск. кожа» (решение из двух ячеек); все вопросы.
      const data = sample()
      data.rows[0].cells.upper = cell('кожзам', '', 'ask')
      data.rows[2].cells.upper = cell('иск. кожа', '', 'ask')
      const { user } = await openFile(data)
      await openFilter(user, 'Торговая марка')
      await bySource(user)
      await user.type(within(filterDialog()).getByRole('searchbox', { name: 'Содержит' }), 'nik')
      await user.click(showButton())

      const popup = await openCell(user, 'Материал верха', 2)
      await user.click(within(popup).getByRole('option', { name: 'Текстиль' }))

      expect(filterChip()).toBe('Торговая марка: в файле содержит “nik”')
      expectOpen('Материал верха', 3)
      // Окошко одной ячейки — как всегда, на «Эта ячейка», хотя «иск. кожа» ещё в строке 4 и скрытой фильтром 5.
      expect(whereOn()).toBe('Эта ячейка')
      expect(selected()).toEqual(['Материал верха, строка 2'])
      expect(popNote()).toBeNull()
    })

    it('ручной фильтр не снимается после последнего вопроса: окошко закрыто, строки фильтра видны', async () => {
      // Единственный вопрос — размеры строки 3 («36--41»).
      const data = answered()
      data.rows[1].cells.sizes.status = 'ask'
      const { user } = await openFile(data)
      await openFilter(user, 'Размеры')
      await bySource(user)
      await user.click(onlyAsksBox())
      await user.type(within(filterDialog()).getByRole('searchbox', { name: 'Содержит' }), '--')
      await user.click(showButton())
      expect(filterChip()).toBe('Размеры: в файле содержит “--”')

      await user.keyboard('{Enter}')
      const input = within(dialog('Размеры')).getByRole('textbox')
      await user.clear(input)
      await user.type(input, '36-41{Enter}')

      noDialog()
      expect(tableCell(3, 'Размеры')).toBe('36-41')
      expect(asksLeft()).toBe(0)
      expect(filterChip()).toBe('Размеры: в файле содержит “--”')
      expect(shownStatus()).toBe('Показано 1 из 4 строк')
    })

    it('F8 к ячейке, скрытой фильтром столбца по значению, — фильтр снят, окошко открыто', async () => {
      const { user } = await openFile()
      await openFilter(user, 'Торговая марка')
      await user.click(within(filterDialog()).getByRole('radio', { name: 'Значение в таблице' }))
      await user.click(valueBox('«Nike»'))
      await user.click(showButton())
      expect(filterChip()).toBe('Торговая марка: значение “Adidas”')

      await user.keyboard('{F8}')

      expect(filterChip()).toBeNull()
      expect([shownStatus(), visibleRows().length]).toEqual([null, 4])
      expectOpen('Материал верха', 2)
    })

    it('F8 к ячейке, скрытой фильтром столбца «содержит», — фильтр снят', async () => {
      const { user } = await openFile()
      await openFilter(user, 'Торговая марка')
      await bySource(user)
      await user.type(within(filterDialog()).getByRole('searchbox', { name: 'Содержит' }), 'adi')
      await user.click(showButton())
      expect(filterChip()).toBe('Торговая марка: в файле содержит “adi”')

      await user.keyboard('{F8}')

      expect(filterChip()).toBeNull()
      expectOpen('Материал верха', 2)
    })

    it('«Показать строку» из замечания к строке, скрытой фильтром столбца, — фильтр снят, строка видна', async () => {
      const { user } = await openFile(answered({ check: { remarks: [{ rows: [5], field: 'upper', text: 'Проверьте материал' }], checked: 3, ai: { used: [], error: '' } } }))
      await openFilter(user, 'Торговая марка')
      await user.type(within(filterDialog()).getByRole('searchbox', { name: 'Содержит' }), 'nik')
      await user.click(showButton())
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле', 'Строка 3 в файле', 'Строка 4 в файле'])

      await user.click(within(remarksRegion()).getByRole('button', { name: 'Показать строку 4' }))

      expect(filterChip()).toBeNull()
      expect(visibleRows().map(([title]) => title)).toContain('Строка 5 в файле')
    })
  })

  describe('сохранение на сервер', () => {
    // Файл открывается на настоящих таймерах (findBy), дальше — фальшивые setTimeout и только синхронные события:
    // userEvent и findBy ждут через setTimeout и с фальшивыми таймерами зависли бы.
    async function openFake(result = sample(), actor: User = admin) {
      file.mockResolvedValue(ownedBy(result, actor))
      const view = render(<MarkingPage user={actor} fileId={12} onLogout={() => undefined} />)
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
    // Время сохранения: из updatedAt открытого файла (sample — 28.11, не сегодня) или «сегодня в ЧЧ:ММ» после успешного сохранения.
    const savedFile = savedAtText(sample().updatedAt)
    const savedToday = /^Сохранено в \d{2}:\d{2}$/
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
    const ruleReply = (rows: MarkingRow[]) => ({ rows: rows.map((row) => row.cells.tnved.by === 'человек' ? row
      : { ...row, cells: { ...row.cells, tnved: cell('', '36–37: 6403911100', 'ok', { by: 'правило' }) } }) })

    it('уходят номера изменённых и удалённых строк; из ответа — чужая правка и чужое удаление, отмена их не трогает', async () => {
      await openFake()
      // Другой человек тем временем поменял размеры строки 5 и удалил строку 4.
      saveFile.mockImplementation(async (_id, _sheet, rows) => ({ rows: rows.filter((row) => row.sourceRow !== 4)
        .map((row) => row.sourceRow === 5 ? { ...row, cells: { ...row.cells, sizes: cell('38', '45', 'fixed', { by: 'человек' }) } } : row) }))

      typeSizes(2, '37')
      await tick(800)

      expect(saveFile.mock.calls[0].slice(4)).toEqual([[2], []])
      expect(tableCell(5, 'Размеры')).toBe('45')
      expect(tableRow(4)).toBeUndefined()

      fireEvent.click(screen.getByRole('button', { name: 'Отменить правку' }))
      expect([2, 5].map((row) => tableCell(row, 'Размеры'))).toEqual(['36-40', '45'])
      expect(tableRow(4)).toBeUndefined()
      await tick(800)
      expect(saveFile.mock.calls[1].slice(4)).toEqual([[2], []])

      fireEvent.click(screen.getByRole('button', { name: 'Удалить строку 2' }))
      await settle()
      await tick(800)
      expect(saveFile.mock.calls[2].slice(4)).toEqual([[], [3]])
      fireEvent.click(screen.getByRole('button', { name: 'Отменить правку' }))
      await tick(800)
      expect(saveFile.mock.calls[3].slice(4)).toEqual([[3], []])
      expect(tableCell(3, 'Размеры')).toBe('36--41')
    })

    // Ответ сервера: таблица из запроса, а в строке 5 — размеры, которые тем временем поставил другой человек.
    const foreign45 = (rows: MarkingRow[]) => rows.map((row) => row.sourceRow === 5 ? { ...row, cells: { ...row.cells, sizes: cell('38', '45', 'fixed', { by: 'человек' }) } } : row)
    const sizesNow = () => [2, 3, 4, 5].map((row) => tableCell(row, 'Размеры'))

    it.each<[string, Error, string]>([
      ['сеть упала', new TypeError('Failed to fetch'), 'Не сохранено: Failed to fetch'],
      ['409 — заказ одновременно меняют', Object.assign(new Error('Заказ меняет другой человек: повторите'), { status: 409 }), 'Не сохранено: Заказ меняет другой человек: повторите'],
    ])('%s: правка остаётся в таблице и уходит со следующей — номера обеих строк; чужое из ответа видно, отмена его не трогает', async (_, failure, text) => {
      await openFake()
      saveFile.mockRejectedValueOnce(failure)

      typeSizes(2, '37')
      await tick(800)
      expect(screen.getByText(text)).toBeTruthy()
      expect(sizesNow()).toEqual(['37', '36--41', '40', '38'])

      saveFile.mockImplementation(async (_id, _sheet, rows) => ({ rows: foreign45(rows) }))
      typeSizes(4, '41')
      await tick(800)

      expect(saveFile).toHaveBeenCalledTimes(2)
      expect(sentSizes(1)).toEqual(['37', '36--41', '41', '38'])
      expect(saveFile.mock.calls[1].slice(4)).toEqual([[2, 4], []])
      expect(screen.queryByText(/Не сохранено/)).toBeNull()
      expect(sizesNow()).toEqual(['37', '36--41', '41', '45'])

      fireEvent.click(screen.getByRole('button', { name: 'Отменить правку' }))
      fireEvent.click(screen.getByRole('button', { name: 'Отменить правку' }))
      expect(sizesNow()).toEqual(['36-40', '36--41', '40', '45'])
    })

    it('правка, сделанная пока идёт запрос: в ответе чужая правка и чужая новая строка — видны и они, и своя; своя уходит следующим запросом, чужое в нём не удалено и не изменено', async () => {
      await openFake()
      const first = deferred()
      const added: MarkingRow = { sourceRow: 6, cells: { ...sample().rows[3].cells, sizes: cell('50', '50', 'ok') } }
      saveFile.mockImplementationOnce(async (_id, _sheet, rows) => { await first.promise; return { rows: [...foreign45(rows), added] } })
      saveFile.mockImplementation(async (_id, _sheet, rows) => ({ rows }))

      typeSizes(2, '37')
      await tick(800)
      typeSizes(4, '41')
      await act(async () => first.resolve())

      expect(sizesNow()).toEqual(['37', '36--41', '41', '45'])
      expect(tableCell(6, 'Размеры')).toBe('50')
      expect(saveFile).toHaveBeenCalledTimes(2)
      expect(sentSizes(1)).toEqual(['37', '36--41', '41', '45', '50'])
      expect(saveFile.mock.calls.map((call) => call.slice(4))).toEqual([[[2], []], [[4], []]])

      // Отмена обеих своих правок: чужие — на месте.
      fireEvent.click(screen.getByRole('button', { name: 'Отменить правку' }))
      fireEvent.click(screen.getByRole('button', { name: 'Отменить правку' }))
      expect(sizesNow()).toEqual(['36-40', '36--41', '40', '45'])
      expect(tableCell(6, 'Размеры')).toBe('50')
      await tick(800)
      expect(saveFile.mock.calls[2].slice(4)).toEqual([[2, 4], []])
    })

    it('другой человек изменил другую ячейку той же строки — отмена своей правки его значение не возвращает', async () => {
      await openFake()
      typeSizes(5, '39')
      await tick(800)
      saveFile.mockImplementation(async (_id, _sheet, rows) => ({ rows: rows.map((row) => row.sourceRow === 5 ? { ...row, cells: { ...row.cells, gender: cell('жен', 'Мужской', 'fixed', { by: 'человек' }) } } : row) }))
      typeSizes(2, '37')
      await tick(800)
      expect(['Размеры', 'Пол'].map((title) => tableCell(5, title))).toEqual(['39', 'Мужской'])

      fireEvent.click(screen.getByRole('button', { name: 'Отменить правку' }))
      fireEvent.click(screen.getByRole('button', { name: 'Отменить правку' }))
      expect(['Размеры', 'Пол'].map((title) => tableCell(5, title))).toEqual(['38', 'Мужской'])
      await tick(800)
      expect(saveFile.mock.calls[2].slice(4)).toEqual([[2, 5], []])
      expect(saveFile.mock.calls[2][2][3].cells.gender.value).toBe('Мужской')
    })

    it('пока сохраняется строка 2, правлю одну ячейку строки 5, а другой человек — другую: видны обе, вторым запросом уходит строка с его значением', async () => {
      await openFake()
      const first = deferred()
      saveFile.mockImplementationOnce(async (_id, _sheet, rows) => { await first.promise
        return { rows: rows.map((row) => row.sourceRow === 5 ? { ...row, cells: { ...row.cells, gender: cell('жен', 'Мужской', 'fixed', { by: 'человек' }) } } : row) } })
      saveFile.mockImplementation(async (_id, _sheet, rows) => ({ rows }))
      const fifth = () => ['Размеры', 'Пол'].map((title) => tableCell(5, title))

      typeSizes(2, '37')
      await tick(800)
      typeSizes(5, '39')
      await act(async () => first.resolve())

      expect(fifth()).toEqual(['39', 'Мужской'])
      expect(saveFile.mock.calls.map((call) => call.slice(4))).toEqual([[[2], []], [[5], []]])
      const sent = saveFile.mock.calls[1][2][3].cells
      expect([sent.sizes.value, sent.gender.value]).toEqual(['39', 'Мужской'])

      fireEvent.click(screen.getByRole('button', { name: 'Отменить правку' }))
      expect(fifth()).toEqual(['38', 'Мужской'])
    })

    it('количества: моя правка коробок и чужая правка пар в той же строке — коробки, пары и итого мои; чужая ячейка не из количеств — видна', async () => {
      await openFake(counts())
      const first = deferred()
      saveFile.mockImplementationOnce(async (_id, _sheet, rows) => { await first.promise
        return { rows: rows.map((row) => row.sourceRow === 3 ? { ...row, cells: { ...row.cells, child: cell('', 'Да', 'fixed', { by: 'человек' }),
          pairsPerBox: cell('6', '8', 'fixed', { by: 'человек' }), totalPairs: cell('30', '40', 'fixed', { by: 'расчёт' }) } } : row) } })
      saveFile.mockImplementation(async (_id, _sheet, rows) => ({ rows }))
      const type = (title: string, sourceRow: number, value: string) => {
        openCellSync(title, sourceRow)
        const input = within(dialog(title)).getByRole('textbox')
        fireEvent.change(input, { target: { value } })
        fireEvent.keyDown(input, { key: 'Enter' })
      }

      type('Артикул', 2, 'A-9')
      await tick(800)
      type('Количество коробок', 3, '7')
      await act(async () => first.resolve())

      const titles = ['Количество коробок', 'Количество пар в одной коробке', 'Итого пар', 'Продукция для детей/подростков']
      expect(titles.map((title) => cellButton(title, 3).textContent)).toEqual(['7', '6', '42', 'Да'])
      expect(saveFile.mock.calls[1].slice(4)).toEqual([[3], []])
      const sent = saveFile.mock.calls[1][2][1].cells
      expect([sent.boxes.value, sent.pairsPerBox.value, sent.totalPairs.value, sent.child.value]).toEqual(['7', '6', '42', 'Да'])
    })

    const ctrlZ = () => fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true })
    // Ответ не пришёл — сервер мог и записать: отменённое уходит ещё раз.
    it.each([['нет связи', new TypeError('Failed to fetch')], ['500', Object.assign(new Error('Ошибка сервера'), { status: 500 })]])('сохранение упало (%s), правку отменили — строка уходит со старым значением; следующая правка — только своя строка', async (_, failure) => {
      saveFile.mockRejectedValueOnce(failure).mockImplementation(async (_id, _sheet, rows) => ({ rows }))
      await openFake()

      typeSizes(2, '37')
      await tick(800)
      expect(screen.getByText(/^Не сохранено: /)).toBeTruthy()
      ctrlZ()
      expect(tableCell(2, 'Размеры')).toBe('36-40')
      await tick(800)
      expect(saveFile.mock.calls[1].slice(4)).toEqual([[2], []])
      expect(sentSizes(1)).toEqual(['36-40', '36--41', '40', '38'])
      expect(screen.queryByText(/Не сохранено/)).toBeNull()

      typeSizes(4, '41')
      await tick(800)
      expect(saveFile.mock.calls[2].slice(4)).toEqual([[4], []])
    })

    it('удаление строки не сохранилось (нет связи), Ctrl+Z — строка вернулась и уходит как изменённая; следующая правка — без неё', async () => {
      saveFile.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockImplementation(async (_id, _sheet, rows) => ({ rows }))
      await openFake()

      fireEvent.click(screen.getByRole('button', { name: 'Удалить строку 2' }))
      await settle()
      await tick(800)
      expect(saveFile.mock.calls[0].slice(4)).toEqual([[], [3]])
      expect(tableRow(3)).toBeUndefined()

      ctrlZ()
      expect(tableCell(3, 'Размеры')).toBe('36--41')
      await tick(800)
      expect(saveFile.mock.calls[1].slice(4)).toEqual([[3], []])
      expect(saveFile.mock.calls[1][2].map((row) => row.sourceRow)).toEqual([2, 3, 4, 5])

      typeSizes(2, '37')
      await tick(800)
      expect(saveFile.mock.calls[2].slice(4)).toEqual([[2], []])
      expect(tableCell(3, 'Размеры')).toBe('36--41')
    })

    it('сервер отказал (409) — он ничего не записал: отменённая правка чужое не перезаписывает', async () => {
      saveFile.mockRejectedValueOnce(Object.assign(new Error('Заказ меняет другой человек'), { status: 409 }))
      saveFile.mockImplementation(async (_id, _sheet, rows) => ({ rows: rows.map((row) => row.sourceRow === 2 ? { ...row, cells: { ...row.cells, sizes: cell('36-40', '44', 'fixed', { by: 'человек' }) } } : row) }))
      await openFake()

      typeSizes(2, '37')
      await tick(800)
      ctrlZ()
      await tick(800)
      expect(saveFile.mock.calls[1].slice(4)).toEqual([[], []])
      expect(tableCell(2, 'Размеры')).toBe('44')
    })

    describe('импортёр в своём заказе за клиента без входа: правка, пока заказ перечитывается', () => {
      const actor: User = { ...admin, id: 8, role: 'importer' }
      const waitingBill: Shipment = { id: 7, status: 'sent', note: '', clientId: 9, clientName: 'ТОО Обувь', cargoId: 4, cargoName: 'Карго Восток', codeCount: 2, createdAt: '2026-12-15T10:00:00Z', decidedAt: null,
        rejectedBySystem: false, cargoDeleted: false, items: [{ fileId: 12, fileName: 'заказ.xlsx', sourceRow: 3, name: 'Кеды', article: '', sizes: '', count: 2 }] }
      // Заказ создал сам импортёр 8 (чужой он только обрабатывает и за клиента не действует): строка 3 файла — с двумя нанесёнными кодами, остальные отклонены (заказ открыт); rows — таблица на сервере.
      const order = (rows: MarkingRow[], shipped: number): MarkingFile => ({ ...answered({ sent: true, createdBy: 8, importerId: 8, clientId: 9, clientName: 'ТОО Обувь', clientNoLogin: true, marksOpenedAt: '2026-12-14T10:00:00Z',
        codePath: { 3: { shipped, accepted: 0, importer: 0, circulated: 0, handed: 0 } } }), rows })

      // Открыть заказ и довести до перечитывания: второй GET ждёт gate, а таблицу отдаёт ту, что была на сервере в его начале.
      async function untilReload(action: 'отзыв' | 'отправка') {
        const server: { rows: MarkingRow[] } = { rows: answered().rows.map((row) => row.sourceRow === 3 ? { ...row, stage: 'received' as const, marks: 2, applied: true } : { ...row, stage: 'rejected' as const }) }
        const gate = deferred()
        fileShipments.mockResolvedValue(action === 'отзыв' ? [waitingBill] : [])
        cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
        send.mockResolvedValue({} as Shipment)
        recall.mockResolvedValue(null)
        saveFile.mockImplementation(async (_id, _sheet, rows, _remarks, changed = []) => {
          server.rows = server.rows.map((row) => changed.includes(row.sourceRow) ? rows.find((one) => one.sourceRow === row.sourceRow) as MarkingRow : row)
          return { rows: server.rows }
        })
        await openFake(order(server.rows, action === 'отзыв' ? 2 : 0), actor)
        await settle()
        file.mockImplementation(async () => { const { rows } = server; await gate.promise; return order(rows, action === 'отзыв' ? 0 : 2) })

        if (action === 'отзыв') fireEvent.click(within(sidePanel('Передачи')).getByRole('button', { name: 'Отозвать накладную № 7' }))
        else {
          fireEvent.click(screen.getByRole('button', { name: 'Отправить строку 2' }))
          await settle()
          const box = within(screen.getByRole('dialog', { name: 'Отправить коды' }))
          fireEvent.click(box.getByRole('radio', { name: 'Карго Восток' }))
          fireEvent.click(box.getByRole('button', { name: 'Отправить' }))
        }
        await settle()
        expect(file).toHaveBeenCalledTimes(2)
        expect(saveFile).not.toHaveBeenCalled()
        return { server, gate }
      }

      it.each(['отзыв', 'отправка'] as const)('%s: правка уходит, заказ перечитан ещё раз, на экране и на сервере — новое значение', async (action) => {
        const { server, gate } = await untilReload(action)
        typeSizes(2, '37')
        await act(async () => gate.resolve())
        await settle()

        expect(saveFile.mock.calls.map((call) => call.slice(4))).toEqual([[[2], []]])
        expect(sentSizes(0)[0]).toBe('37')
        expect(file).toHaveBeenCalledTimes(3)
        expect(saveFile.mock.invocationCallOrder[0]).toBeLessThan(file.mock.invocationCallOrder[2])
        expect(tableCell(2, 'Размеры')).toBe('37')
        // Перечитанное — на странице: коды отозваны или ушли.
        expect((screen.getByRole('button', { name: 'Отправить строку 2' }) as HTMLButtonElement).disabled).toBe(action === 'отправка')

        // Следующая правка прежнюю не затирает.
        typeSizes(5, '39')
        await tick(800)
        expect(saveFile.mock.calls[1].slice(4)).toEqual([[5], []])
        expect(server.rows.map((row) => row.cells.sizes.value)).toEqual(['37', '36--41', '40', '39'])
      })

      it('правка не сохранилась — таблица не подменяется ответом, «Не сохранено», правка на экране', async () => {
        const { server, gate } = await untilReload('отзыв')
        // В задержанном ответе у строки 2 прежние размеры: подменили бы таблицу — было бы видно.
        file.mockClear()
        typeSizes(2, '37')
        saveFile.mockRejectedValue(new Error('сеть недоступна'))
        await act(async () => gate.resolve())
        await settle()

        expect(saveFile).toHaveBeenCalledTimes(1)
        expect(file).not.toHaveBeenCalled()
        expect(screen.getByText('Не сохранено: сеть недоступна')).toBeTruthy()
        expect(tableCell(2, 'Размеры')).toBe('37')
        expect(server.rows[0].cells.sizes.value).toBe('36-40')
      })
    })

    it('ответ сохранения приносит поля правила — они в таблице; это не правка: без записи истории и нового сохранения', async () => {
      await openFake(withRule())
      allColumns()
      saveFile.mockImplementation(async (_id, _sheet, rows) => ruleReply(rows))

      typeSizes(2, '37')
      await tick(800)

      expect(tableCell(2, 'ТН ВЭД')).toBe('36–37: 6403911100')
      expect(tableCell(5, 'ТН ВЭД')).toBe('36–37: 6403911100')
      expect(saveMark()).toMatch(savedToday)
      await tick(800)
      expect(saveFile).toHaveBeenCalledTimes(1)
      // Одна отмена возвращает таблицу до правки человека, дальше отменять нечего.
      fireEvent.click(screen.getByRole('button', { name: 'Отменить правку' }))
      expect(tableCell(2, 'Размеры')).toBe('36-40')
      expect((screen.getByRole('button', { name: 'Отменить правку' }) as HTMLButtonElement).disabled).toBe(true)
    })

    it('правка во время запроса — его ответ её не затирает, остальные строки — из ответа', async () => {
      await openFake(withRule())
      allColumns()
      const first = deferred(), second = deferred()
      saveFile.mockImplementation(async (_id, _sheet, rows) => {
        await (saveFile.mock.calls.length === 1 ? first : second).promise
        return ruleReply(rows)
      })

      typeSizes(2, '37')
      await tick(800)
      openCellSync('ТН ВЭД по размерам', 2)
      // В файле поле пустое во всех строках — правка только этой ячейки.
      thisCellSync()
      const [size, code] = within(dialog('ТН ВЭД по размерам')).getAllByRole('textbox')
      fireEvent.change(size, { target: { value: '37' } })
      fireEvent.change(code, { target: { value: '6403999999' } })
      fireEvent.keyDown(code, { key: 'Enter' })
      await act(async () => first.resolve())

      expect(saveFile).toHaveBeenCalledTimes(2)
      expect(tableCell(2, 'ТН ВЭД')).toBe('37: 6403999999')
      expect(tableCell(4, 'ТН ВЭД')).toBe('36–37: 6403911100')

      await act(async () => second.resolve())

      expect(tableCell(2, 'ТН ВЭД')).toBe('37: 6403999999')
      expect(tableCell(4, 'ТН ВЭД')).toBe('36–37: 6403911100')
    })

    it('правка ячейки — один запрос с текущими строками через 800 мс, раньше запроса нет; «Сохраняем…» → «Сохранено»', async () => {
      await openFake()
      expect(saveMark()).toBe(savedFile)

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
      expect(saveMark()).toMatch(savedToday)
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
      expect(saveMark()).toMatch(savedToday)
    })

    it('ошибка сохранения — «Не сохранено: …» и «Повторить»; повтор отправляет текущие строки', async () => {
      await openFake()
      saveFile.mockRejectedValueOnce(new Error('сеть недоступна'))

      typeSizes(2, '37')
      await tick(800)

      expect(screen.getByText('Не сохранено: сеть недоступна')).toBeTruthy()
      expect([saveMark(), document.querySelector('.mk-save')?.className]).toEqual(['Не сохранено', 'mk-save error'])
      fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
      await settle()

      expect(saveFile).toHaveBeenCalledTimes(2)
      expect(sentSizes(1)).toEqual(['37', '36--41', '40', '38'])
      expect(screen.queryByText(/Не сохранено/)).toBeNull()
      expect(saveMark()).toMatch(savedToday)
    })

    it('ошибка сохранения, уход со страницы — «Уйти без сохранения?»: «Отмена» — остаёмся с правкой, «Уйти» — переход; пока окно открыто, другой переход ничего не меняет', async () => {
      window.history.replaceState(null, '', '/marking/12')
      try {
        file.mockResolvedValue(sample())
        render(<ConfirmProvider><MarkingPage user={admin} fileId={12} onLogout={() => undefined} /></ConfirmProvider>)
        await screen.findByRole('grid')
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        saveFile.mockRejectedValue(new Error('сеть недоступна'))
        typeSizes(2, '37')
        await tick(800)
        expect(screen.getByText('Не сохранено: сеть недоступна')).toBeTruthy()
        const leave = () => fireEvent.click(screen.getByRole('link', { name: 'Все заказы' }))
        const answer = async (name: string) => {
          fireEvent.click(within(dialog('Уйти без сохранения?')).getByRole('button', { name }))
          await settle()
        }

        leave()
        expect(window.location.pathname).toBe('/marking/12')
        await answer('Отмена')
        noDialog()
        expect(window.location.pathname).toBe('/marking/12')
        expect(tableCell(2, 'Размеры')).toBe('37')

        leave()
        // Второй переход при открытом окне: окно одно, «Уйти» ведёт по первому.
        act(() => navigate('/decisions'))
        expect(screen.getAllByRole('dialog')).toHaveLength(1)
        await answer('Уйти')
        expect(window.location.pathname).toBe('/marking')
      } finally { window.history.replaceState(null, '', '/') }
    })

    describe('выход', () => {
      // Выход как в App: сначала спросить страницу, повтор — через proceed. Возвращает, сколько раз вышли.
      async function openLogout() {
        const out = vi.fn()
        const logout = () => { if (mayLeave({ logout: true, proceed: logout })) out() }
        file.mockResolvedValue(sample())
        const view = render(<ConfirmProvider><MarkingPage user={admin} fileId={12} onLogout={logout} /></ConfirmProvider>)
        await screen.findByRole('grid')
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        return { out, view, logout: async () => { act(logout); await settle() } }
      }
      const answer = async (name: string) => {
        fireEvent.click(within(dialog('Уйти без сохранения?')).getByRole('button', { name }))
        await settle()
      }

      it('всё сохранено — сразу', async () => {
        const { out, logout } = await openLogout()
        await logout()
        expect(out).toHaveBeenCalledTimes(1)
        noDialog()
      })

      it('правки не сохранились — вопрос: «Отмена» — остаёмся, снова «Выйти» — снова вопрос; «Уйти» — выход, при размонтировании досылки нет', async () => {
        const { out, view, logout } = await openLogout()
        saveFile.mockRejectedValue(new Error('сеть недоступна'))
        typeSizes(2, '37')
        await tick(800)

        await logout()
        await answer('Отмена')
        noDialog()
        expect(out).not.toHaveBeenCalled()
        expect(tableCell(2, 'Размеры')).toBe('37')

        await logout()
        await logout()
        expect(screen.getAllByRole('dialog')).toHaveLength(1)
        await answer('Уйти')
        expect(out).toHaveBeenCalledTimes(1)
        view.unmount()
        await settle()
        expect(saveFile).toHaveBeenCalledTimes(1)
      })

      it.each(['правка ждёт паузы', 'запрос в пути'])('%s — выход ждёт сохранения; повторный «Выйти» не выходит дважды', async (when) => {
        const { out, logout } = await openLogout()
        const saving = deferred()
        saveFile.mockReturnValueOnce(saving.promise.then(() => undefined))
        typeSizes(2, '37')
        if (when === 'запрос в пути') await tick(800)

        await logout()
        await logout()
        expect(saveFile).toHaveBeenCalledTimes(1)
        expect(out).not.toHaveBeenCalled()
        noDialog()

        saving.resolve()
        await settle()
        expect(out).toHaveBeenCalledTimes(1)
        expect(saveFile).toHaveBeenCalledTimes(1)
        noDialog()
      })

      it('сохранение при выходе не удалось — вопрос; «Отмена» — слушатель работает дальше, «Уйти» — выход', async () => {
        const { out, logout } = await openLogout()
        const saving = deferred()
        saveFile.mockReturnValueOnce(saving.promise.then(() => undefined))
        typeSizes(2, '37')
        await logout()
        saving.reject(new Error('сеть недоступна'))
        await settle()
        expect(screen.getByText('Не сохранено: сеть недоступна')).toBeTruthy()
        // Окно уже ждёт ответа — «Выйти» второго не открывает.
        await logout()
        expect(screen.getAllByRole('dialog')).toHaveLength(1)
        await answer('Отмена')
        expect(out).not.toHaveBeenCalled()

        await logout()
        await answer('Уйти')
        expect(out).toHaveBeenCalledTimes(1)
      })
    })

    it('пока сохраняется, обычный переход не держим', async () => {
      window.history.replaceState(null, '', '/marking/12')
      try {
        await openFake()
        typeSizes(2, '37')
        act(() => navigate('/marking'))
        expect(window.location.pathname).toBe('/marking')
        noDialog()
      } finally { window.history.replaceState(null, '', '/') }
    })

    // Уведомление из колокольчика (navigate с refresh) открывает страницу заново, в том числе этот же заказ: её прочитают с
    // сервера сразу. Правка должна дойти туда раньше — иначе новая страница покажет заказ без неё, а следующая её затрёт.
    it.each(['правка ждёт паузы', 'запрос в пути'])('%s — переход с refresh на этот же заказ ждёт сохранения, обычный — нет', async (when) => {
      window.history.replaceState(null, '', '/marking/12')
      const opened = vi.fn()
      window.addEventListener('tradeflow-navigate', opened)
      try {
        await openFake()
        const saving = deferred()
        saveFile.mockReturnValueOnce(saving.promise.then(() => undefined))
        typeSizes(2, '37')
        if (when === 'запрос в пути') await tick(800)

        act(() => navigate('/marking/12', { refresh: true }))
        await settle()
        expect(saveFile).toHaveBeenCalledTimes(1)
        expect(opened).not.toHaveBeenCalled()
        noDialog()

        saving.resolve()
        await settle()
        expect(opened).toHaveBeenCalledTimes(1)
        expect(saveFile).toHaveBeenCalledTimes(1)
        noDialog()
      } finally { window.removeEventListener('tradeflow-navigate', opened); window.history.replaceState(null, '', '/') }
    })

    it('сохранение перед переходом с refresh не удалось — вопрос; «Уйти» — правка не досылается за спиной новой страницы', async () => {
      window.history.replaceState(null, '', '/marking/12')
      const opened = vi.fn()
      window.addEventListener('tradeflow-navigate', opened)
      try {
        file.mockResolvedValue(sample())
        const view = render(<ConfirmProvider><MarkingPage user={admin} fileId={12} onLogout={() => undefined} /></ConfirmProvider>)
        await screen.findByRole('grid')
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        saveFile.mockRejectedValue(new Error('сеть недоступна'))
        typeSizes(2, '37')

        act(() => navigate('/marking/12', { refresh: true }))
        await settle()
        expect(opened).not.toHaveBeenCalled()
        fireEvent.click(within(dialog('Уйти без сохранения?')).getByRole('button', { name: 'Уйти' }))
        await settle()
        expect(opened).toHaveBeenCalledTimes(1)

        // Страницу закрыли (App монтирует её заново) — потерянная правка больше не отправляется.
        const sent = saveFile.mock.calls.length
        view.unmount()
        await settle()
        expect(saveFile).toHaveBeenCalledTimes(sent)
      } finally { window.removeEventListener('tradeflow-navigate', opened); window.history.replaceState(null, '', '/') }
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
      expect(saveMark()).toMatch(savedToday)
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
      fireEvent.click(stageAction('Проверить'))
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
      fireEvent.click(stageAction('Проверить'))
      await settle()

      expect(saveFile).toHaveBeenCalledTimes(1)
      expect(checkFile).not.toHaveBeenCalled()
      expect(screen.getByText('Не сохранено: сеть недоступна')).toBeTruthy()
      expect((stageAction('Проверить') as HTMLButtonElement).disabled).toBe(false)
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

    // Несколько ячеек текстового поля: щелчок по первой строке, Ctrl+щелчок по остальным (активная — последняя), окошко
    // активной (Enter), новое значение в поле; затем Enter, Ctrl+Enter или «Сохранить» (заполнить выделенное).
    function fillManySync(title: string, rows: number[], value: string, how: 'enter' | 'ctrl' | 'save') {
      fireEvent.click(cellButton(title, rows[0]))
      for (const row of rows.slice(1)) fireEvent.click(cellButton(title, row), { ctrlKey: true })
      const last = rows[rows.length - 1]
      fireEvent.keyDown(cellButton(title, last), { key: 'Enter' })
      const input = within(dialog(title)).getByRole('textbox')
      fireEvent.change(input, { target: { value } })
      if (how === 'save') fireEvent.click(within(dialog(title)).getByRole('button', { name: 'Сохранить' }))
      else fireEvent.keyDown(input, { key: 'Enter', ctrlKey: how === 'ctrl' })
    }

    it('весь столбец с пустым значением — Enter ничего не меняет и не сохраняет, окошко остаётся', async () => {
      await openFake()
      const before = tabs()

      fillManySync('Размеры', [2, 3, 4, 5], '', 'enter')

      // Выделен весь столбец — выбран вариант «Весь столбец · 4».
      expect(whereOn()).toBe('Весь столбец · 4')
      expect(dialog('Размеры')).toBeTruthy()
      expect([2, 3, 4, 5].map((row) => tableCell(row, 'Размеры'))).toEqual(['36-40', '36--41', '40', '38'])
      expect(tabs()).toBe(before)
      expect(saveMark()).toBe(savedFile)
      await tick(2000)
      expect(saveFile).not.toHaveBeenCalled()
    })

    it('пустые вопросы столбца: пробелы и Ctrl+Enter, затем Enter — вопросы остаются вопросами, ничего не сохраняется', async () => {
      // Размеры строк 4 и 5 пусты и ждут ответа.
      const data = sample()
      data.rows[2].cells.sizes = cell('', '', 'ask')
      data.rows[3].cells.sizes = cell('', '', 'ask')
      await openFake(data)
      expect(tabs()).toBe('Все 4 · С вопросами 4 · Правки человека 0 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 7')

      fillManySync('Размеры', [4, 5], '   ', 'ctrl')
      expect(dialog('Размеры')).toBeTruthy()
      // Enter — то же, что Ctrl+Enter: пустое значение выделенное не заполняет, окошко остаётся.
      fireEvent.keyDown(within(dialog('Размеры')).getByRole('textbox'), { key: 'Enter' })

      expect(dialog('Размеры')).toBeTruthy()
      expect([4, 5].map((row) => tableCell(row, 'Размеры'))).toEqual(['укажите', 'укажите'])
      expect([4, 5].map((row) => statusClass(tableTd(row, 'Размеры')))).toEqual(['mk-ask', 'mk-ask'])
      expect(tabs()).toBe('Все 4 · С вопросами 4 · Правки человека 0 · ИИ 1 · ИИ заменил 0 · С замечаниями 0')
      expect(askCells()).toBe('Остались ячейки без ответа: 7')
      await tick(2000)
      expect(saveFile).not.toHaveBeenCalled()
    })

    it('пустые коробки (counts) с пустым значением — итого не пересчитывается, ничего не сохраняется', async () => {
      const data = counts()
      data.rows[0].cells.boxes = cell('', '', 'ask')
      data.rows[1].cells.boxes = cell('', '', 'ask')
      await openFake(data)
      allColumns()
      const before = tabs()

      fillManySync('Количество коробок', [2, 3], '', 'save')

      expect(dialog('Количество коробок')).toBeTruthy()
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
      expect(saveMark()).toBe(savedFile)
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
      expect(saveMark()).toMatch(savedToday)
      await tick(2000)
      expect(saveFile).toHaveBeenCalledTimes(1)
    })

    it('«Оценить по фото» с несохранённой правкой — сначала она уходит, потом запрос; не сохранилась — запроса нет', async () => {
      await openFake()
      photoKinds.mockResolvedValue(sample())

      typeSizes(2, '37')
      fireEvent.click(moreItem('Оценить по фото'))
      await settle()

      expect(sentSizes(0)).toEqual(['37', '36--41', '40', '38'])
      expect(photoKinds).toHaveBeenCalledWith(12)
      expect(saveFile.mock.invocationCallOrder[0]).toBeLessThan(photoKinds.mock.invocationCallOrder[0])
      expect(tableCell(2, 'Размеры')).toBe('36-40')
      expect(saveMark()).toBe(savedFile)

      photoKinds.mockClear()
      saveFile.mockRejectedValue(new Error('сеть недоступна'))
      typeSizes(2, '37')
      fireEvent.click(moreItem('Оценить по фото'))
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

      fireEvent.click(stageAction('Проверить'))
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

      expect(saveMark()).toMatch(savedToday)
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

    describe('stale из ответа сохранения — устарела ли проверка', () => {
      const client: User = { ...admin, id: 9, role: 'client' }
      const cleanCheck = { remarks: [], checked: 3, ai: { used: ['first'], error: '' } }
      // Видимая подпись главной кнопки (подпись загрузки у Button лежит рядом скрытой — без неё).
      const mainName = () => { const button = mainButton(); return button ? (button.querySelector('.btn-swap > span:not([aria-hidden="true"])') ?? button).textContent : null }

      it('клиент: stale: true — «Отправить на модерацию» сменяется на «Проверить»; вернули значение, stale: false — снова «Отправить на модерацию»', async () => {
        await openFake(answered({ check: cleanCheck }), client)
        expect(mainName()).toBe('Отправить на модерацию')
        expect(pathCheckNote()).toBeNull()

        saveFile.mockResolvedValueOnce({ rows: [], stale: true })
        typeSizes(2, '37')
        await tick(800)

        expect(saveFile).toHaveBeenCalledTimes(1)
        expect(mainName()).toBe('Проверить')
        expect(within(headActions()).queryByRole('button', { name: 'Отправить на модерацию' })).toBeNull()
        expect(pathCheckNote()).toBeNull()
        expect(within(remarksRegion()).getByText('После проверки таблицу изменили — проверьте её ещё раз')).toBeTruthy()

        saveFile.mockResolvedValueOnce({ rows: [], stale: false })
        typeSizes(2, '36-40')
        await tick(800)

        expect(saveFile).toHaveBeenCalledTimes(2)
        expect(mainName()).toBe('Отправить на модерацию')
        expect(pathCheckNote()).toBeNull()
        expect(within(checkOk() as HTMLElement).getByText('Замечаний нет')).toBeTruthy()
      })

      it('ответ без stale (старый сервер: без тела или без поля) — состояние проверки не меняется', async () => {
        await openFake(answered({ check: cleanCheck }), client)

        saveFile.mockResolvedValueOnce(undefined)
        typeSizes(2, '37')
        await tick(800)
        expect(mainName()).toBe('Отправить на модерацию')

        saveFile.mockResolvedValueOnce({ stale: true })
        typeSizes(2, '38')
        await tick(800)
        expect(mainName()).toBe('Проверить')

        saveFile.mockResolvedValueOnce({ rows: [] })
        typeSizes(2, '39')
        await tick(800)
        expect(saveFile).toHaveBeenCalledTimes(3)
        expect(mainName()).toBe('Проверить')
      })

      it('правка во время запроса — stale его ответа не применяется, применяется ответ на следующее сохранение', async () => {
        await openFake(answered({ check: cleanCheck }), client)
        const first = deferred(), second = deferred()
        saveFile.mockImplementation(async () => {
          await (saveFile.mock.calls.length === 1 ? first : second).promise
          return { stale: true }
        })

        typeSizes(2, '37')
        await tick(800)
        typeSizes(3, '41')
        await act(async () => first.resolve())

        expect(saveFile).toHaveBeenCalledTimes(2)
        expect(mainName()).toBe('Отправить на модерацию')

        await act(async () => second.resolve())

        expect(mainName()).toBe('Проверить')
      })

      it('сотрудник: stale: true — «Отправить на модерацию» в меню недоступна («сначала проверьте таблицу»), главная — «Проверить»', async () => {
        await openFake(answered({ check: cleanCheck }))
        expect(mainButton()).toBe(sendButton())

        saveFile.mockResolvedValueOnce({ rows: [], stale: true })
        typeSizes(2, '37')
        await tick(800)

        expect(mainName()).toBe('Проверить')
        expect(sendButton()).toBeNull()
        expect(peekMore(() => moreItem('Отправить на модерацию').disabled)).toBe(true)
        expect(moreNote('Отправить на модерацию')).toBe('сначала проверьте таблицу')
      })
    })

    describe('нижняя строка справа: «Черновик» и время сохранения до отправки на модерацию', () => {
      const head = () => document.querySelector('.mk-bottombar-end') as HTMLElement
      const draftMark = () => head().querySelector('.mk-draft')
      // Местное время — ожидания не зависят от часового пояса.
      const updatedAt = new Date(2026, 10, 28, 14, 32).toISOString()

      it('черновик: серая «Черновик» и «Сохранено 28.11 в 14:32» из updatedAt файла; в шапке их нет', async () => {
        await openFake(sample({ updatedAt }))

        expect([draftMark()?.className, draftMark()?.textContent]).toEqual(['badge mk-draft', 'Черновик'])
        expect(head().querySelector('.mk-save')?.textContent).toBe('Сохранено 28.11 в 14:32')
        expect(document.querySelector('.mk-head')?.textContent).not.toMatch(/Сохранено|Черновик/)
      })

      it('после правки и успешного сохранения — время нового сохранения («сегодня в ЧЧ:ММ»); «Черновик» остаётся', async () => {
        await openFake(sample({ updatedAt }))
        vi.useRealTimers()
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
        vi.setSystemTime(new Date(2026, 11, 17, 15, 6))

        typeSizes(2, '37')
        expect(saveMark()).toBe('Сохраняем…')
        await tick(800)

        expect(saveFile).toHaveBeenCalledTimes(1)
        expect(saveMark()).toBe('Сохранено в 15:06')
        expect(draftMark()?.textContent).toBe('Черновик')
        expect(head().querySelector('.mk-save')?.textContent).toBe('Сохранено в 15:06')
      })

      it('возвращённый на доработку: без «Черновик», время сохранения есть', async () => {
        await openFake(sample({ updatedAt, returnedAt: '2026-12-08T10:00:00Z' }))

        expect(draftMark()).toBeNull()
        expect(head().querySelector('.mk-save')?.textContent).toBe('Сохранено 28.11 в 14:32')
      })

      it('отправленный на модерацию: ни «Черновик», ни времени сохранения', async () => {
        await openFake(sample({ updatedAt, sent: true }))

        expect(draftMark()).toBeNull()
        expect(document.querySelector('.mk-save')).toBeNull()
        expect(document.body.textContent).not.toContain('Черновик')
      })

      // Плашка статуса в шапке — orderBadge по таблице страницы, только «Черновик», «Нужно действие», «Возвращён»; «На модерации» и «Маркировки получены» видны по пути — без плашки.
      const headBadge = () => { const el = head().querySelector('.badge'); return el && [el.className, el.textContent] }

      it('плашка статуса: отправленный без вопросов — плашки нет (на модерации — по пути), с вопросами — «Нужно действие»', async () => {
        await openFake(answered({ updatedAt, sent: true }))
        expect(headBadge()).toBeNull()
        cleanup()
        vi.useRealTimers()

        await openFake(sample({ updatedAt, sent: true }))
        expect(headBadge()).toEqual(['badge warn', 'Нужно действие'])
      })

      it('плашка статуса: отправленный, коды получены у всех строк — плашки нет (все этапы пройдены)', async () => {
        const data = answered({ updatedAt, sent: true })
        data.rows = data.rows.map((row) => ({ ...row, stage: 'received', marks: 1 }))
        await openFake(data)
        expect(headBadge()).toBeNull()
      })

      it('плашка статуса: у клиента заказа с отказом «Нужно действие» — только если переданные коды ждут его приёмки', async () => {
        const open = async (clientWaiting: number) => {
          const data = answered({ updatedAt, sent: true, clientOrder: true, createdBy: 9, clientId: 9, marksOpenedAt: '2026-12-14T10:00:00Z',
            codePath: { 3: { shipped: 1, accepted: 1, importer: 1, circulated: 1, handed: 0, clientWaiting } } })
          data.rows = data.rows.map((row) => row.sourceRow === 3 ? { ...row, stage: 'received', marks: 1 } : { ...row, stage: 'rejected', stageNote: 'Нет фото' })
          await openFake(data, { ...admin, id: 9, role: 'client' })
        }
        await open(0)
        expect(headBadge()).toBeNull()
        cleanup()
        vi.useRealTimers()

        await open(1)
        expect(headBadge()).toEqual(['badge warn', 'Нужно действие'])
      })

      it('плашка статуса: возвращённый на доработку — «Возвращён на доработку»', async () => {
        await openFake(answered({ updatedAt, returnedAt: '2026-12-08T10:00:00Z' }))
        expect(headBadge()).toEqual(['badge warn', 'Возвращён на доработку'])
      })

      it('плашка статуса: коды ждут приёмки у другого получателя (otherWaiting) — не ход клиента заказа, у строки — «Передано: имя»; ждёт и часть его кодов — «Нужно действие»', async () => {
        const open = async (path: { handed: number; clientWaiting: number; otherWaiting: number }) => {
          const data = answered({ updatedAt, sent: true, clientOrder: true, createdBy: 9, clientId: 9, marksOpenedAt: '2026-12-14T10:00:00Z',
            codePath: { 3: { shipped: 2, accepted: 2, importer: 2, circulated: 2, recipient: 'Другой Клиент', ...path } } })
          data.rows = data.rows.map((row) => row.sourceRow === 3 ? { ...row, stage: 'received', marks: 2 } : { ...row, stage: 'rejected', stageNote: 'Нет фото' })
          await openFake(data, { ...admin, id: 9, role: 'client' })
        }
        const rowBadge = () => { const el = tableRow(3).querySelector('td.mk-stage .badge'); return [el?.textContent, el?.getAttribute('data-tip')] }
        await open({ handed: 0, clientWaiting: 2, otherWaiting: 2 })
        expect(headBadge()).toBeNull()
        expect(rowBadge()).toEqual(['Передано: Другой Клиент', 'Передано: Другой Клиент, ждёт приёмки'])
        cleanup()
        vi.useRealTimers()

        // Получатель принял — подсказка та же, что в плашке: длинное имя в ней обрезается.
        await open({ handed: 2, clientWaiting: 0, otherWaiting: 0 })
        expect(headBadge()).toBeNull()
        expect(rowBadge()).toEqual(['Передано: Другой Клиент', 'Передано: Другой Клиент'])
        cleanup()
        vi.useRealTimers()

        await open({ handed: 0, clientWaiting: 2, otherWaiting: 1 })
        expect(headBadge()).toEqual(['badge warn', 'Нужно действие'])
      })
    })
  })
})

describe('MarkingPage: фото строк', () => {
  const thumb = 'data:image/jpeg;base64,AAAA'

  it('есть фото — столбец «Фото» сразу после «№», превью в строке с фото, у строки без фото ячейка пустая', async () => {
    photos.mockResolvedValue({ 3: thumb })
    await openFile()

    await screen.findByRole('button', { name: 'Фото строки 2' })
    expect(photos).toHaveBeenCalledWith(12)
    expect(headerTitles().slice(0, 4)).toEqual(['№', 'Фото', 'Клиент', 'Торговая марка'])
    expect(tableRow(3).cells[1].querySelector('img')?.getAttribute('src')).toBe(thumb)
    expect(tableRow(2).cells[1].innerHTML).toBe('')
    // Индексы ячеек полей не сдвинулись.
    expect(cellButton('Торговая марка', 3).getAttribute('data-cell')).toBe('1|brand')
  })

  it('«Фото» закреплён: у таблицы mk-has-photo, у шапки и ячеек «Фото» (и пустых) — mk-photo; без фото — ни того ни другого', async () => {
    photos.mockResolvedValue({ 3: thumb })
    await openFile()
    await screen.findByRole('button', { name: 'Фото строки 2' })

    expect(screen.getByRole('grid').classList.contains('mk-has-photo')).toBe(true)
    const photoHead = within(screen.getByRole('grid')).getAllByRole('columnheader')[1]
    expect(photoHead.textContent).toBe('Фото')
    expect(photoHead.classList.contains('mk-photo')).toBe(true)
    for (const row of [2, 3, 4, 5]) expect(tableRow(row).cells[1].classList.contains('mk-photo')).toBe(true)
    expect(document.querySelectorAll('.mk-photo')).toHaveLength(5)
    cleanup()

    photos.mockResolvedValue({})
    await openFile()
    await waitFor(() => expect(photos).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('grid').classList.contains('mk-has-photo')).toBe(false)
    expect(document.querySelector('.mk-photo')).toBeNull()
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

  it('весь столбец правила (Ctrl+Пробел, Enter) — только вопросы: пустая ok-ячейка (строка ещё ждёт данных) и посчитанная не затираются', async () => {
    // Строки 2 и 4 — вопросы правила; в строке 3 документ ещё не посчитан (например, не выбрано «Детская»).
    const { user } = await openFile(withDocument([cell('', '', 'ask', { note: 'нет правила' }), cell('', '', 'ok'), cell('', '', 'ask'), rule('ЕАЭС RU Д-1')]))

    await selectColumn(user, 'Документ соответствия', 2)
    await user.keyboard('{Enter}')
    const input = within(dialog('Документ соответствия')).getByRole('textbox')
    // Детская обувь или нет, в строках не указано — строк «с таким же» нет. Заполняются только вопросы — это и подписано.
    expect(whereOptions()).toEqual(['Эта строка', 'Все строки · 4'])
    expect(whereOn()).toBe('Все строки · 4')
    expect(popNote()).toBe('Выбор заполнит 2 строки')
    noFillButton()
    await user.type(input, 'ЕАЭС RU Д-2{Enter}')
    expect(screen.getByText('Заполнены 2 ячейки')).toBeTruthy()
    await backToTable(user)

    expect(tableCell(2, 'Документ')).toBe('ЕАЭС RU Д-2')
    expect(tableCell(3, 'Документ')).toBe('—')
    expect(tableCell(4, 'Документ')).toBe('ЕАЭС RU Д-2')
    expect(tableCell(5, 'Документ')).toBe('ЕАЭС RU Д-1')
  })

  it('весь столбец правила без вопросов — меняется только открытая ячейка: её и правят, заполненные и ждущие данных остаются', async () => {
    const { user } = await openFile(withDocument([rule('Д-1'), cell('', '', 'ok'), rule('Д-1'), rule('Д-1')]))

    await selectColumn(user, 'Документ соответствия', 2)
    await user.keyboard('{Enter}')
    expect(whereOn()).toBe('Все строки · 4')
    expect(popNote()).toBe('Выбор заполнит 1 строку')
    const input = within(dialog('Документ соответствия')).getByRole('textbox')
    await user.clear(input)
    await user.type(input, 'Д-2{Enter}')

    await backToTable(user)
    expect([2, 3, 4, 5].map((row) => tableCell(row, 'Документ'))).toEqual(['Д-2', '—', 'Д-1', 'Д-1'])
  })

  it('решение поля правила — фильтр по тексту не ставится, прежний снят; все его ячейки выделены, окошко первой открыто', async () => {
    const note = { note: 'нет правила' }
    const { user } = await openFile(withDocument([cell('', '', 'ask', note), rule('Д-1'), cell('', '', 'ask', note), rule('Д-1')]))
    await openDecision(user, /^Выберите материал верха:/)
    expect(document.querySelector('.mk-filter-chip')).not.toBeNull()

    // Поле правила — в карточке «Нет в правиле»: пункт — пояснение, число — строк.
    await openDecision(user, 'Впишите значения по правилу: нет правила, впишите вручную, 2 строки')

    expect(document.querySelector('.mk-filter-chip')).toBeNull()
    expect([shownStatus(), visibleRows().length]).toEqual([null, 4])
    expect(selected()).toEqual(['Документ соответствия, строка 1', 'Документ соответствия, строка 3'])
    expect(dialog('Документ соответствия')).toBeTruthy()
    expect(cellButton('Документ соответствия', 2).getAttribute('aria-expanded')).toBe('true')
  })

  it('вопросы правила не держат «Проверить» и «Отправить на модерацию» («Ответить на N» нет); вкладка «Вопросы», фильтр и F8 их считают', async () => {
    await openFile(withDocument([rule('Д-1'), rule('Д-1'), rule('Д-1'), cell('', '', 'ask')], answered()))

    expect(answerButton()).toBeNull()
    expect((stageAction('Проверить') as HTMLButtonElement).disabled).toBe(false)
    // «Отправить на модерацию» ждёт только проверки, а не ответа на вопрос правила.
    expect(moreNote('Отправить на модерацию')).toBe('сначала проверьте таблицу')
    expect(within(sidePanel('Вопросы')).getByRole('button', { name: 'Впишите значения по правилу: нет значения по правилу, впишите вручную, 1 строка' })).toBeTruthy()
    expect(asksLeft()).toBe(1)
    // В пути вопрос правила не держит ни «Вопросы» (у сотрудника его держит «По правилу»), ни «Проверку». «По правилу» до чистой проверки — впереди.
    expect(pathStates()).toBe('Вопросы: пройдено · Проверка: текущий шаг · Наименование: пройдено · По правилу: впереди')
    expect(tabCount('С вопросами')).toBe(1)
    fireEvent.keyDown(document.body, { key: 'F8', code: 'F8' })
    expect(dialog('Документ соответствия')).toBeTruthy()
  })

  it('проверено чисто, остался вопрос правила: главная — «Ответить на 1», а не «Отправить на получение маркировки»; ответили — она появляется', async () => {
    const clean = { remarks: [], checked: 3, ai: { used: [], error: '' } }
    const { user } = await openFile(withDocument([rule('Д-1'), rule('Д-1'), rule('Д-1'), cell('', '', 'ask')], answered({ check: clean })))

    expect(answerButton()?.textContent).toBe('Ответить на 1')
    expect(sendButton()).toBeNull()

    await user.click(answerButton() as HTMLElement)
    await user.type(within(dialog('Документ соответствия')).getByRole('textbox'), 'Д-2{Enter}')

    await waitFor(() => expect(sendButton()).not.toBeNull())
    expect(answerButton()).toBeNull()
  })

  // Было: «Отвечать на вопросы · N», N — все решения, включая правило. Теперь N — только решения полей сайта; решение
  // правила считается во вкладке «Вопросы».
  it('«Ответить на N» появляется только из-за вопросов полей сайта; N в подписи — решения полей сайта, правило — во вкладке', async () => {
    // sample(): 3 решения полей сайта в строках 2–4; вопрос правила (без пояснения) — в строке 5, ещё одно решение.
    await openFile(withDocument([rule('Д-1'), rule('Д-1'), rule('Д-1'), cell('', '', 'ask')]))

    expect(answerButton()?.textContent).toBe('Ответить на 3')
    expect(within(headActions()).queryByRole('button', { name: 'Проверить' })).toBeNull()
    expect(peekMore(() => moreItem('Проверить').disabled)).toBe(true)
    expect(asksLeft()).toBe(4)
    expect(tabCount('С вопросами')).toBe(4)
  })

  // Заказ до «Заполнить по правилу»: строки 2 и 3 — кожаные ботинки (женские 36–38, мужские 42), 4 — текстиль, 5 — GPC уже вписан.
  function beforeRule(extra: Partial<MarkingFile> = {}): MarkingFile {
    const base = answered()
    const keys = ['document', 'producer', 'kpved', 'tnved', 'gpc']
    const titles = ['Документ соответствия', 'Компания-производитель', 'Категория КП ВЭД', 'ТН ВЭД по размерам', 'GPC']
    base.fields = [...base.fields, ...keys.map((key, i) => ({ key, title: titles[i], rule: true }))]
    const rows = [['Кожа', 'Женский', '36-1, 37-1, 38-1', 'Нет'], ['Кожа', 'Мужской', '42-1', 'Нет'], ['Текстиль', 'Женский', '40-1', 'Да'], ['Кожа', 'Женский', '40-1', 'Нет']]
    base.rows.forEach((row, i) => {
      const [upper, gender, sizes, child] = rows[i]
      for (const [key, value] of Object.entries({ upper, gender, sizes, child, kind: 'Ботинки' })) row.cells[key] = cell(value, value, 'ok')
      for (const key of keys) row.cells[key] = cell('', '', 'ok')
    })
    base.rows[3].cells.gpc = cell('', '10009999', 'fixed', { by: 'человек' })
    return { ...base, rulesApplied: false, rule: {
      groups: [
        { upper: ['Текстиль'], kinds: ['Ботинки'], kpved: '15.20.14', gpc: '10001076', small: '6404199000', women: '6404199000', men: '6404199000' },
        { upper: ['Кожа'], kinds: ['Ботинки'], kpved: '15.20.13', gpc: '10001076', small: '6403911100', women: '6403911800', men: '6403911600' },
      ],
      adult: { document: 'Декларация 1', producer: 'Завод' }, child: { document: '', producer: 'Завод для детей' },
    }, ...extra }
  }

  it('КП ВЭД: коды правила под полем — щелчок ставит код, строкам с тем же материалом и видом — сразу всем', async () => {
    const { user } = await openFile(beforeRule())
    const popup = await openCell(user, 'Категория КП ВЭД', 2)
    const list = within(popup).getByRole('group', { name: 'Из правила' })
    expect(within(list).getAllByRole('button').map((button) => button.textContent)).toEqual(['15.20.13', '15.20.14'])
    expect(whereOptions()).toEqual(['Эта строка', 'Тот же материал и вид · 3', 'Все строки · 4'])
    await pickWhere(user, 'Тот же материал')
    await user.click(within(list).getByRole('button', { name: '15.20.13' }))

    noDialog()
    expect(screen.getByText('Заполнены 3 ячейки')).toBeTruthy()
    expect([2, 3, 4, 5].map((row) => tableCell(row, 'КП ВЭД'))).toEqual(['15.20.13', '15.20.13', '—', '15.20.13'])
    // Меняется только открытый столбец.
    expect([tableCell(2, 'ТН ВЭД'), tableCell(2, 'GPC')]).toEqual(['—', '—'])
  })

  it('выбран другой документ правила — производитель строки меняется вместе с ним', async () => {
    const table = beforeRule()
    const { user } = await openFile({ ...table, rule: { ...table.rule!, adultMore: [{ document: 'Декларация 2', producer: 'Завод 2' }] } })
    await openCell(user, 'Документ соответствия', 2)
    await user.click(within(screen.getByRole('group', { name: 'Из правила' })).getByRole('button', { name: /Декларация 2/ }))

    noDialog()
    expect([tableCell(2, 'Документ'), tableCell(2, 'Производитель')]).toEqual(['Декларация 2', 'Завод 2'])
    expect(tableCell(3, 'Производитель')).toBe('—')
  })

  const lineValues = () => within(dialog('ТН ВЭД по размерам')).getAllByRole('textbox').map((input) => (input as HTMLInputElement).value)
  const lineField = (label: string) => within(dialog('ТН ВЭД по размерам')).getByLabelText(new RegExp(`^${label},`))

  it('ТН ВЭД: размеры строки уже стоят, фокус в коде; не всё заполнено — не сохраняется, фокус в незаполненном', async () => {
    const { user } = await openFile(beforeRule())
    await openCell(user, 'ТН ВЭД по размерам', 2)
    expect(lineValues()).toEqual(['36–37', '', '38', ''])
    expect(document.activeElement).toBe(lineField('Код 1'))
    await user.type(lineField('Код 1'), '6403 9111 00{Enter}')
    expect(document.activeElement).toBe(lineField('Код 2'))
    expect(screen.getByRole('alert').textContent).toBe('Впишите код для размера 38')
    await user.type(lineField('Код 2'), '6403911800{Enter}')

    noDialog()
    expect(tableCell(2, 'ТН ВЭД')).toBe('36–37: 6403911100; 38: 6403911800')
    await openCell(user, 'ТН ВЭД по размерам', 2)
    expect(lineValues()).toEqual(['36–37', '6403911100', '38', '6403911800'])
  })

  it('ТН ВЭД: размер можно поменять и добавить ещё одну строку; пустая добавленная строка не мешает', async () => {
    const { user } = await openFile(beforeRule())
    await openCell(user, 'ТН ВЭД по размерам', 2)
    await user.clear(lineField('Размер 1'))
    await user.type(lineField('Размер 1'), '36')
    await user.type(lineField('Код 1'), '1111111111')
    await user.type(lineField('Код 2'), '2222222222')
    await user.click(screen.getByRole('button', { name: '+ Добавить размер' }))
    expect(document.activeElement).toBe(lineField('Размер 3'))
    await user.keyboard('37')
    await user.type(lineField('Код 3'), '3333333333')
    await user.click(screen.getByRole('button', { name: '+ Добавить размер' }))
    await user.click(within(dialog('ТН ВЭД по размерам')).getByRole('button', { name: 'Сохранить' }))
    noDialog()
    expect(tableCell(2, 'ТН ВЭД')).toBe('36: 1111111111; 38: 2222222222; 37: 3333333333')
  })

  it('ТН ВЭД всем строкам: размеров, которых нет в окошке, «Сохранить» просит строкой; код встаёт каждой по её размерам', async () => {
    const { user } = await openFile(beforeRule())
    await openCell(user, 'ТН ВЭД по размерам', 3)
    await pickWhere(user, 'Все строки')
    await user.type(lineField('Код 1'), '3333333333{Enter}')
    expect(lineValues()).toEqual(['42', '3333333333', '36–37', '', '38–40', ''])
    expect(document.activeElement).toBe(lineField('Код 2'))
    await user.type(lineField('Код 2'), '1111111111')
    await user.type(lineField('Код 3'), '2222222222{Enter}')
    expect([2, 3, 4, 5].map((row) => tableCell(row, 'ТН ВЭД'))).toEqual(['36–37: 1111111111; 38: 2222222222', '42: 3333333333', '40: 2222222222', '40: 2222222222'])
  })

  it('ТН ВЭД вопроса с «?»: пустой код — не ответ; печатный символ начинает пустой код, готовый не затирает', async () => {
    const base = beforeRule({ rulesApplied: true })
    base.rows[0].cells.tnved = cell('', '36–37: 6403911100; 38: ?', 'ask', { note: 'нет кода' })
    const { user } = await openFile(base)
    await user.click(cellButton('ТН ВЭД по размерам', 2))
    await user.keyboard('6')
    expect(lineValues()).toEqual(['36–37', '6403911100', '38', '6'])
    await user.keyboard('{Enter}')
    expect(screen.getByRole('alert').textContent).toBe('В коде должно быть 10 цифр, сейчас 1')
    expect(tableCell(2, 'ТН ВЭД')).toBe('36–37: 6403911100; 38: ?')
  })

  it('до правила заполнение столбца не открывает посторонний вопрос', async () => {
    const base = beforeRule()
    base.rows[1].cells.brand = cell('найк', '', 'ask')
    const { user } = await openFile(base)
    const popup = await openCell(user, 'Категория КП ВЭД', 2)
    await pickWhere(user, 'Все строки')
    await user.click(within(popup).getByRole('button', { name: '15.20.13' }))
    noDialog()
  })

  it('производитель: варианты из правила, у детской строки детский — первым; щелчок ставит точное название только этой строке', async () => {
    const { user } = await openFile(beforeRule())
    const popup = await openCell(user, 'Компания-производитель', 4)
    const list = within(popup).getByRole('group', { name: 'Из правила' })
    expect(within(list).getAllByRole('button').map((button) => button.textContent)).toEqual(['Завод для детейДля детской обуви', 'ЗаводДля взрослой обуви'])
    await user.click(within(list).getByRole('button', { name: /^Завод для детей/ }))
    expect([3, 4].map((row) => tableCell(row, 'Производитель'))).toEqual(['—', 'Завод для детей'])
  })

  it('правило не пришло (старый сервер) — вариантов нет, вписать руками можно', async () => {
    const { user } = await openFile(beforeRule({ rule: undefined }))
    const popup = await openCell(user, 'Категория КП ВЭД', 2)
    expect(within(popup).queryByRole('group', { name: 'Из правила' })).toBeNull()
    await user.type(within(popup).getByRole('textbox'), '15.20.13{Enter}')
    expect(tableCell(2, 'КП ВЭД')).toBe('15.20.13')
  })

  it('тон ячеек правила: посчитано правилом (by «правило» или from «по правилу») — mk-by-rule; исправленное человеком — mk-fixed', async () => {
    const { user } = await openFile(withDocument([rule('ЕАЭС RU Д-1'), cell('', 'ДС', 'ok', { from: 'по правилу' }), cell('', '', 'ask'), rule('Д-1')]))

    expect(statusClass(tableTd(2, 'Документ'))).toBe('mk-by-rule mk-rule')
    expect(statusClass(tableTd(3, 'Документ'))).toBe('mk-by-rule mk-rule')
    expect(statusClass(tableTd(4, 'Документ'))).toBe('mk-ask mk-rule')
    expect(statusClass(tableTd(5, 'Документ'))).toBe('mk-by-rule mk-rule')

    const input = within(await openCell(user, 'Документ соответствия', 2)).getByRole('textbox')
    // В файле поле пустое во всех строках — правка только этой ячейки.
    await thisCell(user)
    await user.clear(input)
    await user.type(input, 'ЕАЭС RU Д-9{Enter}')

    expect(tableCell(2, 'Документ')).toBe('ЕАЭС RU Д-9')
    expect(statusClass(tableTd(2, 'Документ'))).toBe('mk-fixed mk-rule')
    expect(statusClass(tableTd(3, 'Документ'))).toBe('mk-by-rule mk-rule')
  })

  it('Delete в поле правила — пустая правка человека, не вопрос', async () => {
    const { user } = await openFile(withDocument([rule('Д-1'), rule('Д-1'), rule('Д-1'), rule('Д-1')], answered()))
    expect(asksLeft()).toBe(0)

    await user.click(cellButton('Документ соответствия', 2))
    await user.keyboard('{Delete}')

    expect(tableCell(2, 'Документ')).toBe('—')
    expect(statusClass(tableTd(2, 'Документ'))).toBe('mk-fixed mk-rule')
    expect(asksLeft()).toBe(0)
    expect(tabCount('С вопросами')).toBe(0)
  })

  it('Ctrl+V в поле правила: одно значение — как заполнение из окошка (активная и вопросы, посчитанное правилом остаётся); столбик — каждое значение в свою ячейку', async () => {
    const { user } = await openFile(withDocument([rule('Д-1'), cell('', '', 'ask'), cell('', '', 'ask'), rule('Д-1')], answered()))
    const paste = (text: string) => fireEvent.paste(document.activeElement!, { clipboardData: { getData: () => text } })
    const documents = () => [2, 3, 4, 5].map((row) => tableCell(row, 'Документ'))

    await user.click(cellButton('Документ соответствия', 2))
    paste('ЕАЭС RU Д-9')
    expect(documents()).toEqual(['ЕАЭС RU Д-9', 'укажите', 'укажите', 'Д-1'])
    expect(statusClass(tableTd(2, 'Документ'))).toBe('mk-fixed mk-rule')

    // Выделены строки 2–5, активная — строка 2 (Ctrl+Пробел): её значение и вопросы строк 3–4; посчитанная строка 5 — нет.
    fireEvent.keyDown(cellButton('Документ соответствия', 2), { key: ' ', code: 'Space', ctrlKey: true })
    paste('ЕАЭС RU Д-7')
    expect(documents()).toEqual(['ЕАЭС RU Д-7', 'ЕАЭС RU Д-7', 'ЕАЭС RU Д-7', 'Д-1'])

    // Столбик — как правка каждой ячейки руками: посчитанная правилом строка 5 тоже меняется.
    await user.click(cellButton('Документ соответствия', 4))
    paste('ЕАЭС RU Д-2\nЕАЭС RU Д-3')
    expect(documents()).toEqual(['ЕАЭС RU Д-7', 'ЕАЭС RU Д-7', 'ЕАЭС RU Д-2', 'ЕАЭС RU Д-3'])
    expect(statusClass(tableTd(5, 'Документ'))).toBe('mk-fixed mk-rule')
  })

  it('окошко вопроса правила с частичным значением — курсор в конце, текст не выделен (дописать вместо «?»)', async () => {
    const value = '36–37: 6403919100; 40–45: ?'
    const { user } = await openFile(withDocument([cell('', value, 'ask', { note: 'нет кода для 40–45' }), rule('Д-1'), rule('Д-1'), rule('Д-1')]))

    const popup = await openCell(user, 'Документ соответствия', 2)
    const input = within(popup).getByRole('textbox') as HTMLInputElement
    expect(input.value).toBe(value)
    expect([input.selectionStart, input.selectionEnd]).toEqual([value.length, value.length])
    // Пояснение — в окошке, под шапкой.
    expect(popNotes()).toContain('нет кода для 40–45')
  })

  // Три поля правила (Документ, Производитель, КП ВЭД) с одним пояснением «нет правила»: документ — строки 2, 3;
  // производитель — строка 3; КП ВЭД — строка 4. Всего 3 разные строки. Остальные ячейки правила посчитаны.
  function threeRuleFields(base = sample()): MarkingFile {
    const none = { note: 'нет правила' }
    base.fields = [...base.fields,
      { key: 'document', title: 'Документ соответствия', rule: true },
      { key: 'producer', title: 'Производитель', rule: true },
      { key: 'kpved', title: 'Код КП ВЭД', rule: true }]
    const cols: Record<string, MarkingCell[]> = {
      document: [cell('', '', 'ask', none), cell('', '', 'ask', none), rule('Д-1'), rule('Д-1')],
      producer: [rule('ООО'), cell('', '', 'ask', none), rule('ООО'), rule('ООО')],
      kpved: [rule('15.20'), rule('15.20'), cell('', '', 'ask', none), rule('15.20')],
    }
    base.rows.forEach((row, i) => { for (const key in cols) row.cells[key] = cols[key][i] })
    return base
  }
  const askCards = () => Array.from(sidePanel('Вопросы').querySelectorAll('.mk-ask-card')) as HTMLElement[]

  it('одно пояснение в трёх полях правила — одно решение: «Ответить на 3», «Сделано 0 из 4»; карточка «Впишите значения по правилу» последней, метки полей, один пункт', async () => {
    await openFile(threeRuleFields())

    // 3 решения полей сайта + 1 пункт правила (а групп правила — 3); на кнопке — только решения полей сайта.
    expect(answerButton()?.textContent).toBe('Ответить на 3')
    expect(sidePanel('Вопросы').querySelector('.mk-side-progress p')?.textContent).toBe('Сделано 0 из 4 · осталось 4')
    expect(asksLeft()).toBe(4)
    expect(within(sidePanel('Вопросы')).getAllByRole('heading', { level: 3 }).map((h) => h.textContent))
      .toEqual(['Выберите материал верха', 'Выберите пол', 'Проверьте размерный ряд', 'Впишите значения по правилу'])
    const ruleCard = askCards()[3]
    expect(ruleCard.querySelector('.mk-ask-sub')?.textContent).toBe('не заполнено в 3 строках')
    // У пункта правила число строк остаётся справа.
    expect(ruleCard.querySelector('.mk-ask-n')?.textContent).toBe('3')
    // Метки — короткие названия затронутых полей в порядке полей.
    expect(Array.from(ruleCard.querySelectorAll('.tag'), (tag) => tag.textContent)).toEqual(['Документ', 'Производитель', 'КП ВЭД'])
    expect(within(ruleCard).getAllByRole('button', { name: /^Впишите значения по правилу:/ }).map((button) => button.getAttribute('aria-label')))
      .toEqual(['Впишите значения по правилу: нет правила, впишите вручную, 3 строки'])
  })

  it('щелчок по пункту правила — первое поле правила: его ячейки выделены, окошко первой открыто; после заполнения пункт остаётся, пока есть другие поля', async () => {
    const { user } = await openFile(threeRuleFields())

    const popup = await openDecision(user, 'Впишите значения по правилу: нет правила, впишите вручную, 3 строки')

    expect(selected()).toEqual(['Документ соответствия, строка 1', 'Документ соответствия, строка 2'])
    expect(cellButton('Документ соответствия', 2).getAttribute('aria-expanded')).toBe('true')
    await user.type(within(popup).getByRole('textbox'), 'ЕАЭС RU Д-2')
    await ctrlEnter(user)

    expect([2, 3].map((row) => tableCell(row, 'Документ'))).toEqual(['ЕАЭС RU Д-2', 'ЕАЭС RU Д-2'])
    // Пункт правила — одно решение на все поля: пока остались производитель и КП ВЭД, решённым не считается.
    expect(within(sidePanel('Вопросы')).getByRole('button', { name: 'Впишите значения по правилу: нет правила, впишите вручную, 2 строки' })).toBeTruthy()
    expect(sidePanel('Вопросы').querySelector('.mk-side-progress p')?.textContent).toBe('Сделано 0 из 4 · осталось 4')
    expect(asksLeft()).toBe(4)
    expect(Array.from(askCards()[3].querySelectorAll('.tag'), (tag) => tag.textContent)).toEqual(['Производитель', 'КП ВЭД'])
  })

  it('«Открыть правило маркировок» — у администратора и импортёра в карточке «Нет в правиле»; у модератора нет; без вопросов правила нет и у администратора', async () => {
    await openFile(threeRuleFields())
    // Ссылка (<a>) на страницу правила, а не кнопка.
    const link = within(askCards()[3]).getByRole('link', { name: 'Открыть правило маркировок' })
    expect(link.tagName).toBe('A')
    expect(link.getAttribute('href')).toBe('/marking-rules')
    expect(screen.getAllByText('Открыть правило маркировок')).toHaveLength(1)
    // Сочетаний нет — пояснения про сочетания нет.
    expect(within(askCards()[3]).queryByText(/^Сочетаний верха и вида обуви нет в правиле/)).toBeNull()
    cleanup()

    file.mockResolvedValue(threeRuleFields())
    const importerPage = render(<MarkingPage user={{ ...admin, role: 'importer' }} fileId={12} onLogout={() => undefined} />)
    await screen.findByRole('grid')
    expect(askCards()).toHaveLength(4)
    expect(screen.getByRole('link', { name: 'Открыть правило маркировок' }).getAttribute('href')).toBe('/marking-rules')
    importerPage.unmount()

    render(<MarkingPage user={{ ...admin, role: 'moderator' }} fileId={12} onLogout={() => undefined} />)
    await screen.findByRole('grid')
    expect(screen.queryByText('Открыть правило маркировок')).toBeNull()
    cleanup()

    await openFile()
    expect(screen.queryByText('Открыть правило маркировок')).toBeNull()
  })

  // Два сочетания верха и вида в трёх полях правила (Документ, КП ВЭД, GPC), строки 2–5 файла.
  // dense — в каждом поле A «Натуральная кожа + Туфли» в строках 2, 3 и B «Текстиль + Кеды» в строках 4, 5 (группы по 2
  // ячейки — заполнение выбором в окошке). sparse — A: документ 2, 3; КП ВЭД 3; GPC 2. B: документ 4; КП ВЭД 5; GPC 4.
  const COMBO_A = 'В правиле нет сочетания «Натуральная кожа» + «Туфли»: укажите вручную'
  const COMBO_B = 'В правиле нет сочетания «Текстиль» + «Кеды»: укажите вручную'
  function twoCombos(layout: 'dense' | 'sparse' = 'sparse', base = sample()): MarkingFile {
    const a = () => cell('', '', 'ask', { note: COMBO_A })
    const b = () => cell('', '', 'ask', { note: COMBO_B })
    base.fields = [...base.fields,
      { key: 'document', title: 'Документ соответствия', rule: true },
      { key: 'kpved', title: 'Код КП ВЭД', rule: true },
      { key: 'gpc', title: 'GPC', rule: true }]
    const cols: Record<string, MarkingCell[]> = layout === 'dense' ? {
      document: [a(), a(), b(), b()], kpved: [a(), a(), b(), b()], gpc: [a(), a(), b(), b()],
    } : {
      document: [a(), a(), b(), rule('Д-1')],
      kpved: [rule('15.20'), a(), rule('15.20'), b()],
      gpc: [a(), rule('100'), b(), rule('100')],
    }
    base.rows.forEach((row, i) => { for (const key in cols) row.cells[key] = cols[key][i] })
    return base
  }
  // Вписать текст в поле открытого окошка и Ctrl+Enter.
  async function typeAndFill(user: Ev, value: string) {
    const input = within(openDialog()).getByRole('textbox')
    await user.clear(input)
    await user.type(input, value)
    await ctrlEnter(user)
  }
  const rulePoints = () => within(sidePanel('Вопросы')).getAllByRole('button', { name: /^Впишите значения по правилу:/ }).map((button) => button.getAttribute('aria-label'))

  it('сочетания: пункты «X + Y» без причины, пояснение про сочетания; каждое сочетание — одно решение', async () => {
    await openFile(twoCombos())
    const ruleCard = askCards()[3]
    expect(rulePoints()).toEqual(['Впишите значения по правилу: Натуральная кожа + Туфли, 2 строки', 'Впишите значения по правилу: Текстиль + Кеды, 2 строки'])
    expect(ruleCard.querySelector('.mk-ask-item-note')).toBeNull()
    expect(within(ruleCard).getByText('Сочетаний верха и вида обуви нет в правиле — впишите значения вручную')).toBeTruthy()
    expect(Array.from(ruleCard.querySelectorAll('.tag'), (tag) => tag.textContent)).toEqual(['Документ', 'КП ВЭД', 'GPC'])
    // 3 решения полей сайта + 2 сочетания (групп правила — 6); на кнопке — только решения полей сайта.
    expect(answerButton()?.textContent).toBe('Ответить на 3')
    expect(asksLeft()).toBe(5)
  })

  it('после Ctrl+Enter — то же сочетание в следующем поле правила; заполнено во всех полях — второе сочетание в первом поле с ним', async () => {
    const { user } = await openFile(twoCombos('dense'))

    await openDecision(user, 'Впишите значения по правилу: Натуральная кожа + Туфли, 2 строки')
    expect(selected()).toEqual(['Документ соответствия, строка 1', 'Документ соответствия, строка 2'])
    await typeAndFill(user, 'ДС-1')

    // То же сочетание — в КП ВЭД.
    expect(selected()).toEqual(['Код КП ВЭД, строка 1', 'Код КП ВЭД, строка 2'])
    expectOpen('Код КП ВЭД', 2)
    await typeAndFill(user, '15.21')

    // Потом — в GPC.
    expect(selected()).toEqual(['GPC, строка 1', 'GPC, строка 2'])
    expectOpen('GPC', 2)
    await typeAndFill(user, '101')

    // Сочетание A заполнено везде — следующий пункт панели, «Текстиль + Кеды», в первом поле с ним (документ).
    expect(selected()).toEqual(['Документ соответствия, строка 3', 'Документ соответствия, строка 4'])
    expectOpen('Документ соответствия', 4)
    expect(rulePoints()).toEqual(['Впишите значения по правилу: Текстиль + Кеды, 2 строки'])
    // Решено одно сочетание: на кнопке по-прежнему 3 решения полей сайта, осталось 4 решения.
    expect(answerButton()?.textContent).toBe('Ответить на 3')
    expect(asksLeft()).toBe(4)
    expect([2, 3].map((row) => [tableCell(row, 'Документ'), tableCell(row, 'КП ВЭД'), tableCell(row, 'GPC')])).toEqual([['ДС-1', '15.21', '101'], ['ДС-1', '15.21', '101']])
  })

  it('сочетание в поле правила из одной ячейки: после ответа — то же сочетание в следующем поле правила, а не следующий вопрос столбца', async () => {
    const { user } = await openFile(twoCombos('sparse'))

    await openDecision(user, 'Впишите значения по правилу: Натуральная кожа + Туфли, 2 строки')
    await typeAndFill(user, 'ДС-1')
    // В КП ВЭД сочетание A — одна ячейка (строка 3 файла).
    expect(selected()).toEqual(['Код КП ВЭД, строка 2'])
    expectOpen('Код КП ВЭД', 3)

    await typeAndFill(user, '15.21')

    // Ожидается A в GPC (строка 2 файла), а не B в КП ВЭД (строка 5 файла).
    expect(selected()).toEqual(['GPC, строка 1'])
    expectOpen('GPC', 2)
  })

  it('поле правила, ответ одной ячейке — следующее решение вкладки, но выделена одна ячейка («Эта строка»): та же строка, если она в нём есть, иначе первая', async () => {
    const { user } = await openFile(twoCombos('dense'))
    await openCell(user, 'Документ соответствия', 2)
    expect(whereOn()).toBe('Эта строка')

    await typeAndFill(user, 'ДС-1')

    // Сочетание A в документе ещё не заполнено в строке 3 — ответ был только строке 2.
    expect([2, 3].map((row) => tableCell(row, 'Документ'))).toEqual(['ДС-1', 'укажите'])
    expectOpen('Документ соответствия', 3)
    expect(selected()).toEqual(['Документ соответствия, строка 2'])

    await typeAndFill(user, 'ДС-2')

    // Дальше A в КП ВЭД — строки 2 и 3; открыта та же строка 3, выделена только она.
    expectOpen('Код КП ВЭД', 3)
    expect(whereOn()).toBe('Эта строка')
    expect(selected()).toEqual(['Код КП ВЭД, строка 2'])
    expect(filterChip()).toBeNull()
    await typeAndFill(user, '15.21')
    expect([2, 3].map((row) => tableCell(row, 'КП ВЭД'))).toEqual(['укажите', '15.21'])
  })

  it('пояснение с разделителем — метка до «; », причина второй строкой и в aria-label', async () => {
    const note = { note: 'Для размеров 36, 37 кода в правиле нет; впишите вместо «?»' }
    await openFile(withDocument([cell('', '36: ?', 'ask', note), rule('Д-1'), rule('Д-1'), rule('Д-1')]))
    const ruleCard = askCards()[3]
    expect(within(ruleCard).getByRole('button', { name: 'Впишите значения по правилу: Для размеров 36, 37 кода в правиле нет, впишите вместо «?», 1 строка' })).toBeTruthy()
    expect(ruleCard.querySelector('.mk-ask-item-label')?.textContent).toBe('Для размеров 36, 37 кода в правиле нет')
    expect(ruleCard.querySelector('.mk-ask-item-note')?.textContent).toBe('впишите вместо «?»')
    expect(within(ruleCard).queryByText(/^Сочетаний верха и вида обуви/)).toBeNull()
  })
})

describe('MarkingPage: карточки вкладки «Вопросы»', () => {
  const askPanel = () => sidePanel('Вопросы')
  const current = () => within(askPanel()).queryAllByRole('button')
    .filter((button) => button.getAttribute('aria-current') === 'true').map((button) => button.getAttribute('aria-label'))
  const itemLabels = () => Array.from(askPanel().querySelectorAll('.mk-ask-item'), (button) => button.getAttribute('aria-label'))

  it('«Ответить на N» открывает первый пункт панели (карточка с большим числом строк), а не первое по порядку поле', async () => {
    // Пустой пол — в строках 3, 4, 5 (3 строки) — больше, чем у «Материала верха» (2).
    const data = sample()
    data.rows[3].cells.gender = cell('', '', 'ask')
    const { user } = await openFile(data)
    expect(within(askPanel()).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Выберите пол', 'Выберите материал верха', 'Проверьте размерный ряд'])

    await user.click(answerButton() as HTMLElement)

    expectOpen('Пол', 3)
    expect(selected()).toEqual(['Пол, строка 2', 'Пол, строка 3', 'Пол, строка 4'])
  })

  it('после заполнения пункта поля — следующий по порядку панели (а не следующий столбец таблицы)', async () => {
    // Панель: Пол (3 строки), Материал верха (2), Размеры (1). Следующий столбец после «Пола» в таблице — «Размеры».
    const data = sample()
    data.rows[3].cells.gender = cell('', '', 'ask')
    const { user } = await openFile(data)

    await fillDecision(user, /^Выберите пол:/, 'Женский')

    expectOpen('Материал верха', 2)
    expect(selected()).toEqual(['Материал верха, строка 1', 'Материал верха, строка 2'])

    await user.click(within(dialog('Материал верха')).getByRole('option', { name: 'Текстиль' }))
    expectOpen('Размеры', 3)
  })

  it('пункт поля остался (строку исключили Ctrl+щелчком) — заново не открывается, открывается следующий пункт', async () => {
    // «иск. кожа» — вопросы в строках 2, 3, 4: Материал верха (3 строки) первым, затем Пол.
    const data = sample()
    data.rows[2].cells.upper = cell('иск. кожа', '', 'ask')
    const { user } = await openFile(data)
    await openDecision(user, /^Выберите материал верха:/)
    await user.keyboard('{Control>}')
    await user.click(cellButton('Материал верха', 4))
    await user.keyboard('{/Control}')
    await user.keyboard('{Enter}')

    await user.click(within(dialog('Материал верха')).getByRole('option', { name: 'Шёлк' }))

    expectOpen('Пол', 3)
    expect(within(askPanel()).getByRole('button', { name: /^Выберите материал верха: в 1 строке в файле «иск\. кожа»/ })).toBeTruthy()
  })

  it('aria-current — у пункта, в группах которого активная ячейка; активная вне вопросов — ни у одного; подсказка под карточками', async () => {
    const { user } = await openFile()
    expect(current()).toEqual([])
    expect(within(askPanel()).getByText('Щелчок по пункту выделяет его ячейки. Выбранное в окошке значение заполнит их все.')).toBeTruthy()

    await openDecision(user, /^Выберите пол:/)
    expect(current()).toEqual(['Выберите пол: в 2 строках в файле пусто, выберите вариант'])

    await user.keyboard('{Escape}')
    await user.click(within(askPanel()).getByRole('button', { name: /^Выберите материал верха:/ }))
    expect(current()).toEqual(['Выберите материал верха: в 2 строках в файле «иск. кожа», не узнали материал — выберите вариант'])

    await backToTable(user)
    await user.click(cellButton('Торговая марка', 5))
    expect(current()).toEqual([])
  })

  it('вопросов нет — «Вопросов нет», ни карточек, ни подсказки', async () => {
    await openFile(answered())
    expect(within(askPanel()).getByText('Вопросов нет')).toBeTruthy()
    expect(askPanel().querySelector('.mk-ask-card')).toBeNull()
    expect(within(askPanel()).queryByText(/^Щелчок по пункту/)).toBeNull()
  })

  describe('свёртка после 4 пунктов', () => {
    // Шесть строк, у каждой свой текст верха — 6 пунктов по одной ячейке (порядок — по строкам).
    function sixTexts() {
      const data = answered()
      const template = data.rows[3]
      data.rows = Array.from({ length: 6 }, (_, i) => ({ sourceRow: i + 2, cells: { ...template.cells, upper: cell(`т${i + 1}`, '', 'ask') } }))
      return data
    }
    const labels = (n: number) => Array.from({ length: n }, (_, i) => `Выберите материал верха: в 1 строке в файле «т${i + 1}», выберите вариант`)
    const toggle = () => within(askPanel()).queryByRole('button', { name: /^(Ещё \d+|Свернуть)$/ })

    it('видно 4 пункта и «Ещё 2» (aria-expanded false); «Ещё» — все 6 и «Свернуть» (true); «Свернуть» — снова 4', async () => {
      const { user } = await openFile(sixTexts())
      expect(itemLabels()).toEqual(labels(4))
      expect(toggle()?.textContent).toBe('Ещё 2')
      expect(toggle()?.getAttribute('aria-expanded')).toBe('false')
      // Заголовок карточки — все 6 строк, не только видимые.
      expect(within(askPanel()).getByRole('heading', { level: 3 }).textContent).toBe('Выберите материал верха')
      expect(askPanel().querySelector('.mk-ask-sub')?.textContent).toBe('не заполнено в 6 строках')

      await user.click(toggle() as HTMLElement)
      expect(itemLabels()).toEqual(labels(6))
      expect(toggle()?.textContent).toBe('Свернуть')
      expect(toggle()?.getAttribute('aria-expanded')).toBe('true')

      await user.click(toggle() as HTMLElement)
      expect(itemLabels()).toEqual(labels(4))
      expect(toggle()?.textContent).toBe('Ещё 2')
    })

    it('ровно 4 пункта — кнопки свёртки нет', async () => {
      const data = sixTexts()
      data.rows = data.rows.slice(0, 4)
      await openFile(data)
      expect(itemLabels()).toEqual(labels(4))
      expect(toggle()).toBeNull()
    })

    it('открытое решение в свёрнутой части — карточка раскрыта, пункт отмечен, кнопки свёртки нет', async () => {
      const { user } = await openFile(sixTexts())

      await openCell(user, 'Материал верха', 7)

      expect(itemLabels()).toEqual(labels(6))
      expect(current()).toEqual(['Выберите материал верха: в 1 строке в файле «т6», выберите вариант'])
      expect(toggle()).toBeNull()
    })
  })
})

describe('MarkingPage: окно строк', () => {
  // В jsdom раскладки нет: подменяем ровно то, что меряет страница, — высоту обёртки таблицы (clientHeight у .mk-table-wrap)
  // и высоту строки tbody (getBoundingClientRect; полоса накладной — 60 px). Обёртка 400 px, строка 30 px: в обёртку входит ceil(400 / 30) + 1 = 15
  // строк, окно — они и по 20 строк запаса сверху и снизу. Прокрутка обёртки — scrollTop (в jsdom простое свойство) и
  // событие scroll; замер — в requestAnimationFrame (в jsdom vitest он есть: pretendToBeVisual, настоящий таймер ~16 мс).
  const ROW_H = 30
  const BAND_H = 60
  let wrapH = 400
  const rect = (height: number) => ({ top: 0, bottom: height, left: 0, right: 800, width: 800, height, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
  beforeEach(() => {
    wrapH = 400
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true, get(this: HTMLElement) { return this.classList.contains('mk-table-wrap') ? wrapH : 0 },
    })
    Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
      configurable: true, value(this: HTMLElement) {
        return rect(!(this instanceof HTMLTableRowElement) || this.parentElement?.tagName !== 'TBODY' ? 0 : this.querySelector('td.mk-band') ? BAND_H : ROW_H)
      },
    })
  })
  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight')
    Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect')
  })

  // 200 строк файла (2–201): марка решена, размеры — номер строки файла (строки различимы), пол — вопрос в каждой строке
  // (текст «муж»), материал — вопрос только в строке файла 152 (№ 151). ok — все вопросы отвечены (пол «Мужской»).
  function big(ok = false): MarkingFile {
    return sample({ rows: Array.from({ length: 200 }, (_, i) => ({ sourceRow: i + 2, cells: {
      brand: cell('Nike', 'Nike', 'ok'),
      upper: i === 150 && !ok ? cell('кожзам', '', 'ask') : cell('текстиль', 'Текстиль', 'ok'),
      gender: ok ? cell('муж', 'Мужской', 'ok') : cell('муж', '', 'ask'),
      sizes: cell(`${i + 2}`, `${i + 2}`, 'ok'),
    } })) })
  }
  // № строк (столбец «№»), нарисованных в tbody, и высоты распорок по порядку.
  const drawnNumbers = () => Array.from(grid().querySelectorAll<HTMLTableRowElement>('tbody > tr[aria-rowindex]'), (tr) => Number(tr.cells[0].textContent))
  const spacers = () => Array.from(grid().querySelectorAll<HTMLTableCellElement>('tbody > tr.mk-spacer > td'), (td) => td.style.height)
  // № from…to включительно.
  const numbers = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
  const wrapEl = () => grid().parentElement as HTMLElement
  // Прокрутить обёртку и дождаться кадра, в котором страница меряет окно (наш кадр — после её кадра).
  async function scrollWrap(top: number) {
    wrapEl().scrollTop = top
    fireEvent.scroll(wrapEl())
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
  }
  // Строка (позиция pos, высота 30) целиком в видимой части обёртки.
  const inView = (pos: number) => {
    const top = wrapEl().scrollTop
    expect(pos * ROW_H).toBeGreaterThanOrEqual(top)
    expect((pos + 1) * ROW_H).toBeLessThanOrEqual(top + wrapH)
  }

  it('обёртка с высотой: в DOM окно (15 + 20 запаса = 35 строк), внизу распорка на остальные 165 строк; aria-rowcount — строки + шапка', async () => {
    await openFile(big())
    askColumns()

    expect(drawnNumbers()).toEqual(numbers(1, 35))
    expect(spacers()).toEqual([`${165 * 30}px`])
    expect(grid().getAttribute('aria-rowcount')).toBe('201')
    const rows = grid().querySelectorAll('tbody > tr[aria-rowindex]')
    expect(rows[0].getAttribute('aria-rowindex')).toBe('2')
    expect(rows[rows.length - 1].getAttribute('aria-rowindex')).toBe('36')
    // Распорка — на всю ширину таблицы: №, «Клиент», «Торговая марка» (видна всегда), «Материал верха» и «Пол» (с вопросами), «Статус» и «Операции».
    expect(headerTitles()).toEqual(['№', 'Клиент', 'Торговая марка', 'Материал верха', 'Пол', 'Статус', 'Операции'])
    expect((grid().querySelector('tr.mk-spacer > td') as HTMLTableCellElement).colSpan).toBe(7)
    expect(grid().querySelector('tr.mk-spacer')?.getAttribute('aria-hidden')).toBe('true')
  })

  it('прокрутка на 3000 px (строка 100 вверху) — окно № 81–135, строка с tabIndex 0 (№ 1) остаётся; распорки пересчитаны', async () => {
    await openFile(big())

    await scrollWrap(3000)

    expect(drawnNumbers()).toEqual([1, ...numbers(81, 135)])
    // Между № 1 и № 81 — 79 строк, после № 135 — 65.
    expect(spacers()).toEqual([`${79 * 30}px`, `${65 * 30}px`])
    expect(cellButton('Торговая марка', 2).tabIndex).toBe(0)
    expect(grid().getAttribute('aria-rowcount')).toBe('201')

    // Обратно наверх — снова первое окно.
    await scrollWrap(0)
    expect(drawnNumbers()).toEqual(numbers(1, 35))
    expect(spacers()).toEqual([`${165 * 30}px`])
  })

  it('F8 к вопросу далеко за окном (строка файла 152): обёртка прокручена к нему, ячейка нарисована, активна, окошко открыто', async () => {
    const { user } = await openFile(big())
    expect(tableRow(152)).toBeUndefined()
    expect(wrapEl().scrollTop).toBe(0)

    await user.keyboard('{F8}')

    expect(await screen.findByRole('dialog', { name: 'Материал верха' })).toBeTruthy()
    expectOpen('Материал верха', 152)
    expect(activeCell()).toBe('Материал верха, строка 151')
    expect(selected()).toEqual(['Материал верха, строка 151'])
    // Позиция 150 — в видимой части обёртки, а не только в запасе.
    inView(150)
    expect(drawnNumbers()).toContain(151)
  })

  it('стрелка ↓ с последней нарисованной строки (№ 35): следующая (№ 36) нарисована, активна, в фокусе и видна', async () => {
    const { user } = await openFile(big())
    expect(drawnNumbers().at(-1)).toBe(35)
    await user.click(cellButton('Пол', 36))
    expect(activeCell()).toBe('Пол, строка 35')

    await user.keyboard('{ArrowDown}')

    expect(activeCell()).toBe('Пол, строка 36')
    expect(document.activeElement).toBe(cellButton('Пол', 37))
    expect(selected()).toEqual(['Пол, строка 36'])
    inView(35)
    noDialog()
  })

  it('активная строка (№ 6) остаётся в DOM после прокрутки далеко от неё, распорки — до, между и после', async () => {
    const { user } = await openFile(big())
    await user.click(cellButton('Пол', 7))

    await scrollWrap(3000)

    expect(drawnNumbers()).toEqual([6, ...numbers(81, 135)])
    expect(spacers()).toEqual([`${5 * 30}px`, `${74 * 30}px`, `${65 * 30}px`])
    expect(activeCell()).toBe('Пол, строка 6')
    expect(tableRow(7).getAttribute('aria-rowindex')).toBe('7')
    expect(cellButton('Пол', 7).tabIndex).toBe(0)
  })

  it('Ctrl+Пробел при окне — выделен весь столбец (200 ячеек, а не 35 нарисованных); выбор пункта заполняет все 200, и неотрисованные', async () => {
    const { user } = await openFile(big())
    expect(drawnNumbers()).toHaveLength(35)

    await selectColumn(user, 'Пол', 2)
    await user.keyboard('{Enter}')

    // У всех 200 текст «муж» — выбран «С таким текстом», он считает все 200.
    expect(whereOptions()).toEqual(['Эта ячейка', 'С таким текстом · 200'])
    expect(whereOn()).toBe('С таким текстом · 200')
    // В DOM выделены только нарисованные — их 35.
    expect(selected()).toHaveLength(35)

    await user.click(within(openDialog()).getByRole('option', { name: 'Мужской' }))

    await waitFor(() => expect(saveFile).toHaveBeenCalled(), { timeout: 2000 })
    const rows = saveFile.mock.calls.at(-1)?.[2] as MarkingRow[]
    expect(rows.map((row) => row.sourceRow)).toEqual(numbers(2, 201))
    expect(rows.map((row) => row.cells.gender.value)).toEqual(Array(200).fill('Мужской'))

    // И в таблице: последняя строка после прокрутки к ней — «Мужской».
    await backToTable(user)
    await scrollWrap(199 * ROW_H)
    expect(tableCell(201, 'Пол')).toBe('Мужской')
  })

  it('высота обёртки 0 (скрыта, jsdom) — рисуются все 200 строк, распорок нет', async () => {
    wrapH = 0
    await openFile(big())

    expect(drawnNumbers()).toEqual(numbers(1, 200))
    expect(spacers()).toEqual([])
    expect(grid().getAttribute('aria-rowcount')).toBe('201')
  })

  // Те же 200 строк в 40 накладных по 5 (накладная n — №№ 5n−4…5n): полоса 60 px и 5 строк по 30 — 210 px на накладную,
  // полоса накладной n — на (n − 1) · 210 px, вся таблица — 200 · 30 + 40 · 60 = 8400 px.
  describe('строки по накладным: полоса выше строки', () => {
    const bands = () => [...grid().querySelectorAll<HTMLElement>('td.mk-band button')]
    // Полоса накладной n: рисуются все 40, по порядку номеров.
    const band = (n: number) => bands()[n - 1]
    // №№ строк без полос.
    const rowNumbers = () => [...grid().querySelectorAll('td.mk-row-no')].map((td) => Number(td.textContent))
    const drawnHeight = () => rowNumbers().length * ROW_H + bands().length * BAND_H + spacers().reduce((sum, height) => sum + parseInt(height), 0)
    async function openBills() {
      const data = big()
      fileShipments.mockResolvedValue(Array.from({ length: 40 }, (_, n): Shipment => ({
        id: n + 1, status: 'sent', note: '', clientId: 9, clientName: 'Клиент', cargoId: 4, cargoName: 'Карго Восток', codeCount: 5,
        createdAt: '2026-12-15T10:00:00Z', decidedAt: null, rejectedBySystem: false, cargoDeleted: false,
        items: data.rows.slice(n * 5, n * 5 + 5).map((row) => ({ fileId: 12, fileName: 'заказ.xlsx', sourceRow: row.sourceRow, name: 'Кеды', article: 'A-1', sizes: '36-40', count: 1 })),
      })))
      const opened = await openFile({
        ...data, sent: true, clientOrder: true, createdBy: 9, marksOpenedAt: '2026-12-14T10:00:00Z',
        rows: data.rows.map((row) => ({ ...row, stage: 'received' as const, marks: 1 })),
        codePath: Object.fromEntries(data.rows.map((row) => [row.sourceRow, { shipped: 1, accepted: 0, importer: 0, circulated: 0, handed: 0 }])),
        check: { checked: 200, ai: { used: [], error: '' }, remarks: [{ rows: [152], field: 'upper', text: 'Не из списка' }] },
      })
      await waitFor(() => expect(bands()).toHaveLength(40))
      return opened
    }

    it('прокрутка вглубь: окно — вокруг строки, которая вверху на самом деле; распорки и линии вместе — вся высота таблицы', async () => {
      await openBills()
      expect(drawnHeight()).toBe(8400)

      // 6420 = 30 накладных · 210 + полоса 31-й (60) + 2 её строки (60): вверху № 153, внизу обёртки (6820) — № 162.
      // Если считать полосы как строки (6420 / 30 = линия 214), окно начиналось бы с № 159.
      await scrollWrap(6420)

      expect(rowNumbers()).toEqual([1, ...numbers(134, 179)])
      expect(bands()).toHaveLength(40)
      expect(drawnHeight()).toBe(8400)
    })

    it('«Показать строку 151» далеко за окном: строка нарисована и видна под полосой своей накладной', async () => {
      const { user } = await openBills()
      expect(tableRow(152)).toBeUndefined()

      await user.click(within(remarksRegion()).getByRole('button', { name: 'Показать строку 151' }))

      await waitFor(() => expect(rowNumbers()).toContain(151))
      // № 151 — первая строка 31-й накладной: 30 · 210 + 60 = 6360 px.
      const top = wrapEl().scrollTop
      expect(top + BAND_H).toBeLessThanOrEqual(6360)
      expect(top + wrapH).toBeGreaterThanOrEqual(6360 + ROW_H)
    })

    it('свернули накладную, прокрутив вглубь неё, — вверху её полоса; полосу ниже — прокрутка на месте', async () => {
      const { user } = await openBills()
      await scrollWrap(6420)

      await user.click(band(33))
      expect(band(33).getAttribute('aria-expanded')).toBe('false')
      expect(wrapEl().scrollTop).toBe(6420)

      await user.click(band(31))
      expect(band(31).getAttribute('aria-expanded')).toBe('false')
      expect(wrapEl().scrollTop).toBe(6300)
    })

    it('Tab на полосу, закрытую следующей, — прокрутка к ней; на видимую и при возврате в окно браузера — на месте', async () => {
      await openBills()
      const from = wrapEl()
      // Полоса 32-й накладной — на 6510 px: до 6450 она не задевает 31-ю, закреплённую под шапкой.
      await scrollWrap(6450)
      fireEvent.focus(band(31), { relatedTarget: from })
      fireEvent.focus(band(32), { relatedTarget: from })
      fireEvent.focus(band(11))
      expect(wrapEl().scrollTop).toBe(6450)

      await scrollWrap(6480)
      fireEvent.focus(band(31), { relatedTarget: from })
      expect(wrapEl().scrollTop).toBe(6300)

      fireEvent.focus(band(11), { relatedTarget: from })
      expect(wrapEl().scrollTop).toBe(2100)
    })

    it('свёрнуты все накладные: строк и распорок нет, все 40 полос на месте; развернули одну — её строки', async () => {
      await openBills()
      for (let n = 1; n <= 40; n++) fireEvent.click(band(n))
      await scrollWrap(1200)

      expect(rowNumbers()).toEqual([])
      expect(bands().map((button) => button.getAttribute('aria-expanded'))).toEqual(Array(40).fill('false'))
      expect(drawnHeight()).toBe(40 * BAND_H)

      fireEvent.click(band(31))
      expect(rowNumbers()).toEqual(numbers(151, 155))
      expect(drawnHeight()).toBe(40 * BAND_H + 5 * ROW_H)
    })
  })
})

describe('MarkingPage: заказ клиента и модерация', () => {
  const client: User = { ...admin, id: 9, role: 'client' }
  const importer: User = { ...admin, id: 8, role: 'importer' }
  const clean = { remarks: [], checked: 3, ai: { used: [], error: '' } }
  const notice = 'Заказ на модерации у импортёра: изменения недоступны'
  // Сразу после отправки заказ ещё никто не взял.
  const freeNotice = 'Заказ отправлен на модерацию. Пока импортёр не взял его в работу, можно вернуть на правку'
  const submitButton = () => within(headActions()).getByRole('button', { name: 'Отправить на модерацию' })

  it.each([['клиент', client], ['поставщик', { ...client, role: 'supplier' } as User]])('%s: после чистой проверки главная — «Отправить на модерацию» (путь — «На модерацию»); отправлено — только чтение', async (_, actor) => {
    const { user } = await openFile(answered({ check: clean }), actor)
    expect(submitButton()).toBeTruthy()
    expect(mainButton()).toBe(submitButton())
    expect(sendButton()).toBeNull()
    expect(pathStop('На модерацию')).toBeTruthy()

    await user.click(submitButton())

    expect(submitFile).toHaveBeenCalledWith(12)
    expect(await screen.findByText(freeNotice)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Вернуть на правку' })).toBeTruthy()
    expect(document.querySelector('.mk-head-actions')).toBeNull()
    // У клиента отправленный заказ стоит на «На модерацию»: он там и ждёт.
    expect(pathState('На модерацию')).toBe('текущий шаг')
  })

  it('клиент: имитации модерации нет — после отправки файл не перечитывается ни сразу, ни через 11 с', async () => {
    await openFile(answered({ check: clean, createdBy: client.id }), client)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      fireEvent.click(submitButton())
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(submitFile).toHaveBeenCalledWith(12)
      expect(screen.getByText(freeNotice)).toBeTruthy()
      await act(async () => { await vi.advanceTimersByTimeAsync(11_000) })
      expect(file).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })

  it('отклонение снимается с сохранением правки строки (статус — из ответа сервера); нетронутая отклонённая и после отправки остаётся отклонённой с причиной', async () => {
    const order = answered({ check: clean, createdBy: client.id, clientOrder: true })
    order.rows = order.rows.map((row, i) => i < 2 ? { ...row, stage: 'rejected', stageNote: 'нет фото' } : row)
    const { user } = await openFile(order, client)
    const stages = () => [2, 3].map((row) => { const badge = tableRow(row).querySelector('td.mk-stage .badge'); return [badge?.textContent, badge?.getAttribute('data-tip')] })
    const refused = ['Отклонена', 'Причина: нет фото']
    expect(stages()).toEqual([refused, refused])

    // Сервер снимает отклонение только у изменённой строки.
    saveFile.mockImplementation(async (_id, _sheet, rows) => ({ rows: rows.map((row) => { if (row.sourceRow !== 2) return row; const { stage: _stage, stageNote: _note, ...rest } = row; return rest }) }))
    await chooseOne(user, 'Пол', 2, 'Женский')
    await waitFor(() => expect(stages()).toEqual([['Заполнена', null], refused]), { timeout: 2000 })

    await user.click(submitButton())

    expect(await screen.findByText(freeNotice)).toBeTruthy()
    expect(stages()).toEqual([['На модерации', null], refused])
    expect(file).toHaveBeenCalledTimes(1)
  })

  it('клиент, возвращённый заказ с кодами: после отправки файл перечитан сразу — у строк снова статус «Получена»', async () => {
    await openFile(answered({ check: clean, createdBy: client.id, clientOrder: true, returnedAt: '2026-12-08T10:00:00Z' }), client)
    const reopened = answered({ sent: true, clientOrder: true, createdBy: client.id, marksOpenedAt: '2026-12-17T10:00:00Z', check: clean })
    reopened.rows = reopened.rows.map((row, i) => ({ ...row, stage: 'received', marks: 1, boxNo: 15271 + i }))
    file.mockResolvedValue(reopened)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      fireEvent.click(submitButton())
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(submitFile).toHaveBeenCalledWith(12)
      expect(file).toHaveBeenCalledTimes(2)
      expect(tableRow(2).querySelector('td.mk-stage')?.textContent).toBe('Получена')
    } finally { vi.useRealTimers() }
  })

  it('сотрудник, свой заказ: после отправки файл читается сразу (не открылся ли клиенту), через 11 с — нет', async () => {
    await openFile(answered({ check: clean }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      fireEvent.click(moreItem('Отправить на модерацию'))
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(submitFile).toHaveBeenCalledWith(12)
      expect(file).toHaveBeenCalledTimes(2)

      await act(async () => { await vi.advanceTimersByTimeAsync(11_000) })
      expect(file).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  it('администратор, заказ клиента: правка, пока файл перечитывается после отправки, — таблица не подменена, правка на месте', async () => {
    await openFile(answered({ check: clean, clientOrder: true, createdBy: client.id }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let reply: (next: MarkingFile) => void = () => undefined
      file.mockReturnValue(new Promise((resolve) => { reply = resolve }))
      fireEvent.click(moreItem('Отправить на модерацию'))
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(submitFile).toHaveBeenCalledWith(12)
      expect(file).toHaveBeenCalledTimes(2)

      openCellSync('Размеры', 2)
      const input = within(dialog('Размеры')).getByRole('textbox')
      fireEvent.change(input, { target: { value: '37' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await act(async () => reply(answered({ sent: true, check: clean, clientOrder: true, createdBy: client.id })))

      expect(tableCell(2, 'Размеры')).toBe('37')
      expect((screen.getByRole('button', { name: 'Отменить правку' }) as HTMLButtonElement).disabled).toBe(false)
    } finally { vi.useRealTimers() }
  })

  it('клиент: пункта «Оценить по фото» нет, импортеру он виден', async () => {
    await openFile(undefined, client)
    expect(queryMoreItem('Оценить по фото')).toBeNull()
    cleanup()

    await openFile(sample({ createdBy: importer.id }), importer)
    expect(queryMoreItem('Оценить по фото')).toBeTruthy()
  })

  it.each(['supplier', 'client'] as const)('%s с выбранным импортёром отправил заказ: он только для просмотра, «Вернуть на правку» не предлагается', async (role) => {
    const { user } = await openFile(answered({ check: clean, clientOrder: true, importerId: 30, importerName: 'ТОО Импорт' }), { ...client, role })

    await user.click(submitButton())

    expect(await screen.findByText(notice)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Вернуть на правку' })).toBeNull()
  })

  it('клиент: ошибка отправки — сообщение сервера, заказ остаётся редактируемым', async () => {
    submitFile.mockRejectedValue(new Error('Остались вопросы'))
    const { user } = await openFile(answered({ check: clean }), client)

    await user.click(submitButton())

    expect((await screen.findByRole('alert')).textContent).toContain('Остались вопросы')
    expect(screen.queryByText(notice)).toBeNull()
    expect(submitButton()).toBeTruthy()
  })

  it('клиент, заказ отправлен: уведомление; окошко ячейки — только просмотр (шапка и откуда значение), Delete и замечания ничего не меняют, шапка без действий, сохранений нет', async () => {
    const remark: MarkingRemark = { rows: [5], field: 'upper', text: 'Не из списка', suggestion: 'Текстиль' }
    const { user } = await openFile(answered({ sent: true, check: { ...clean, remarks: [remark] } }), client)
    expect(screen.getByText(notice)).toBeTruthy()
    expect(document.querySelector('.mk-head-actions')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Ещё действия' })).toBeNull()

    // Второй щелчок по активной ячейке, Enter, F2 и печатный символ — окошко просмотра.
    await user.click(cellButton('Размеры', 2))
    await user.click(cellButton('Размеры', 2))
    expectViewPop('Размеры', 2)
    expect(popCell()).toBe('Размеры · строка 1')
    expect(popNotes()).toEqual(['Из файла поставщика | строка 2'])
    for (const key of ['{Enter}', '{F2}', 'x']) {
      await user.keyboard('{Escape}')
      noDialog()
      await user.keyboard(key)
      expectViewPop('Размеры', 2)
    }
    await user.keyboard('{Escape}')
    await user.keyboard('{Delete}')
    // Вставка (Ctrl+V) в заказ только для чтения тоже ничего не меняет.
    fireEvent.paste(cellButton('Размеры', 2), { clipboardData: { getData: () => '37-1' } })
    expect(tableCell(2, 'Размеры')).toBe('36-40')
    fireEvent.click(sideTab('Замечания'))
    expect(within(remarksRegion()).queryByRole('button', { name: /Принять|Оставить|Изменить|Другое/ })).toBeNull()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)) })
    expect(saveFile).not.toHaveBeenCalled()
  })

  it('клиент, маркировки получили все строки: сообщения над таблицей нет (статус — в шапке), шаг «На модерацию» пройден', async () => {
    const data = answered({ sent: true, check: clean })
    await openFile({ ...data, rows: data.rows.map((row) => ({ ...row, stage: 'received' as const, marks: 2 })) }, client)

    expect(document.querySelector('.alert.ok')).toBeNull()
    expect(document.querySelector('.mk-bottombar .badge')).toBeNull()
    expect(screen.queryByText(notice)).toBeNull()
    expect(pathStates()).toBe('Вопросы: пройдено · Проверка: пройдено · На модерацию: пройдено')
    expect(document.querySelector('.mk-head-actions')).toBeNull()
  })

  it('клиент, маркировки получены частично и есть отклонённая: плашка warn с числами, шаг «На модерацию» текущий', async () => {
    const data = answered({ sent: true, check: clean })
    const stages: Record<number, Partial<MarkingRow>> = { 2: { stage: 'received', marks: 2 }, 3: { stage: 'rejected', stageNote: 'нет сертификата' } }
    await openFile({ ...data, rows: data.rows.map((row) => ({ ...row, ...stages[row.sourceRow] })) }, client)

    const note = screen.getByText('Заказ у импортёра: маркировки получены по 1 из 4 строк · отклонено: 1 — причина в столбце «Статус»').closest('.alert') as HTMLElement
    expect(note.className).toBe('alert warn')
    expect(screen.queryByText(notice)).toBeNull()
    expect(pathState('На модерацию')).toBe('текущий шаг')
  })

  describe('клиент возвращает отправленный заказ на правку', () => {
    const withdrawFile = vi.mocked(markingApi.withdrawFile)
    const freeNotice = 'Заказ отправлен на модерацию. Пока импортёр не взял его в работу, можно вернуть на правку'
    const withdrawButton = () => screen.queryByRole('button', { name: 'Вернуть на правку' })
    beforeEach(() => { withdrawFile.mockResolvedValue(undefined) })

    it('отправлен, никто не взял: плашка «можно вернуть на правку» с кнопкой, прежней плашки нет, только чтение', async () => {
      await openFile(answered({ sent: true, free: true, check: clean }), client)

      const note = screen.getByText(freeNotice).closest('.alert') as HTMLElement
      expect(note.className).toBe('alert info')
      expect(within(note).getByRole('button', { name: 'Вернуть на правку' }).className).toBe('secondary sm with-icon')
      expect(screen.queryByText(notice)).toBeNull()
      expect(document.querySelector('.mk-head-actions')).toBeNull()
    })

    it('импортер взял (free: false): прежняя плашка, кнопки «Вернуть на правку» нет', async () => {
      await openFile(answered({ sent: true, free: false, importerId: importer.id, importerName: 'Пётр', check: clean }), client)

      expect(screen.getByText(notice)).toBeTruthy()
      expect(screen.queryByText(freeNotice)).toBeNull()
      expect(withdrawButton()).toBeNull()
    })

    it('«Вернуть на правку»: withdrawFile, файл перечитан — плашки нет, главная «Отправить на модерацию»', async () => {
      const { user } = await openFile(answered({ sent: true, free: true, check: clean }), client)
      file.mockResolvedValue(answered({ sent: false, free: false, createdBy: client.id, check: clean }))

      await user.click(withdrawButton() as HTMLElement)

      expect(withdrawFile).toHaveBeenCalledWith(12)
      await waitFor(() => expect(screen.queryByText(freeNotice)).toBeNull())
      expect(file).toHaveBeenCalledTimes(2)
      expect(screen.queryByText(notice)).toBeNull()
      expect(withdrawButton()).toBeNull()
      expect(mainButton()).toBe(submitButton())
    })

    it('отказ сервера (импортер успел взять): сообщение сервера, файл перечитан — прежняя плашка, кнопки нет', async () => {
      withdrawFile.mockRejectedValue(new Error('Заказ уже взят в работу или не на модерации'))
      const { user } = await openFile(answered({ sent: true, free: true, check: clean }), client)
      file.mockResolvedValue(answered({ sent: true, free: false, createdBy: client.id, importerId: importer.id, importerName: 'Пётр', check: clean }))

      await user.click(withdrawButton() as HTMLElement)

      expect((await screen.findByRole('alert')).textContent).toContain('Заказ уже взят в работу или не на модерации')
      expect(await screen.findByText(notice)).toBeTruthy()
      expect(file).toHaveBeenCalledTimes(2)
      expect(screen.queryByText(freeNotice)).toBeNull()
      expect(withdrawButton()).toBeNull()
      expect(document.querySelector('.mk-head-actions')).toBeNull()
    })

    it('отказ сервера, а заказ уже не на модерации (отозван в другой вкладке): ошибки нет, заказ редактируемый', async () => {
      withdrawFile.mockRejectedValue(new Error('Заказ уже взят в работу или не на модерации'))
      const { user } = await openFile(answered({ sent: true, free: true, check: clean }), client)
      file.mockResolvedValue(answered({ sent: false, free: false, createdBy: client.id, check: clean }))

      await user.click(withdrawButton() as HTMLElement)

      await waitFor(() => expect(withdrawButton()).toBeNull())
      expect(screen.queryByText('Заказ уже взят в работу или не на модерации')).toBeNull()
      expect(screen.queryByText(notice)).toBeNull()
      expect(document.querySelector('.mk-head-actions')).toBeTruthy()
    })

    it('отказ сервера и ошибка перечитывания: сообщение сервера остаётся, заказ по-прежнему только для чтения', async () => {
      withdrawFile.mockRejectedValue(new Error('Заказ уже взят в работу или не на модерации'))
      const { user } = await openFile(answered({ sent: true, free: true, check: clean }), client)
      file.mockRejectedValue(new Error('Сеть недоступна'))

      await user.click(withdrawButton() as HTMLElement)

      expect((await screen.findByRole('alert')).textContent).toContain('Заказ уже взят в работу или не на модерации')
      await waitFor(() => expect(file).toHaveBeenCalledTimes(2))
      expect(screen.queryByText('Сеть недоступна')).toBeNull()
      expect(document.querySelector('.mk-head-actions')).toBeNull()
    })

    it('не клиент на отправленном свободном заказе кнопки «Вернуть на правку» не видит', async () => {
      const order = answered({ sent: true, free: true, createdBy: 3, createdByName: 'Клиент', check: clean })
      await openFile(order, admin)
      expect(withdrawButton()).toBeNull()
      expect(screen.queryByText(freeNotice)).toBeNull()
      cleanup()

      await openFile(order, importer)
      expect(screen.getByRole('button', { name: 'Взять в работу' })).toBeTruthy()
      expect(withdrawButton()).toBeNull()
      expect(screen.queryByText(freeNotice)).toBeNull()
    })
  })

  it('импортер, заказ отправлен: «Вернуть автору заказа на доработку» — подтверждение, возврат и переход в список заказов', async () => {
    window.history.replaceState(null, '', '/marking/12')
    const { user } = await openFile(answered({ sent: true, importerId: importer.id, importerName: 'Пётр' }), importer)
    expect(screen.queryByText(notice)).toBeNull()

    await moreAction(user, 'Вернуть автору заказа на доработку')

    expect(confirmSpy).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(returnFile).toHaveBeenCalledWith(12))
    await waitFor(() => expect(window.location.pathname).toBe('/marking'))
  })

  it('в заказе есть строка с отметкой «Коды нанесены» — «Вернуть … на доработку» недоступен, с причиной (сервер ответил бы 409)', async () => {
    const data = answered({ sent: true, importerId: importer.id, importerName: 'Пётр' })
    data.rows[0] = { ...data.rows[0], stage: 'received', marks: 2, applied: true }
    await openFile(data, importer)
    expect(peekMore(() => moreItem('Вернуть автору заказа на доработку').disabled)).toBe(true)
    expect(moreNote('Вернуть автору заказа на доработку')).toBe('есть строки с отметкой «Коды нанесены»')
  })

  it('«Вернуть на доработку» сервер отклонил (409) — его текст на странице, перехода нет', async () => {
    window.history.replaceState(null, '', '/marking/12')
    const text = 'Строка 2 отмечена «Коды нанесены»: сначала отметку нужно снять'
    returnFile.mockRejectedValue(Object.assign(new Error(text), { status: 409 }))
    const { user } = await openFile(answered({ sent: true, importerId: importer.id, importerName: 'Пётр' }), importer)
    await moreAction(user, 'Вернуть автору заказа на доработку')
    expect((await screen.findByRole('alert')).textContent).toContain(text)
    expect(window.location.pathname).toBe('/marking/12')
  })

  it('клиент: пока идёт отправка на модерацию, правка ячейки не меняет таблицу и не сохраняется', async () => {
    submitFile.mockReturnValue(new Promise(() => undefined))
    const { user } = await openFile(answered({ check: clean }), client)

    await user.click(submitButton())
    expect(submitFile).toHaveBeenCalledWith(12)
    await chooseOne(user, 'Пол', 3, 'Женский')

    expect(tableCell(3, 'Пол')).not.toBe('Женский')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)) })
    expect(saveFile).not.toHaveBeenCalled()
  })

  it('клиент: замечание → «Принять все подсказки» → «Отправить на модерацию» активна; нажатие — сначала досылка правки, потом submitFile', async () => {
    const remark: MarkingRemark = { rows: [3], field: 'gender', text: 'Пол не указан', suggestion: 'Женский' }
    const { user } = await openFile(answered({ check: { ...clean, remarks: [remark] } }), client)
    expect(within(headActions()).queryByRole('button', { name: 'Отправить на модерацию' })).toBeNull()

    await user.click(within(remarksRegion()).getByRole('button', { name: 'Принять все подсказки (1)' }))
    expect((submitButton() as HTMLButtonElement).disabled).toBe(false)
    await user.click(submitButton())

    await waitFor(() => expect(submitFile).toHaveBeenCalledWith(12))
    expect(saveFile).toHaveBeenCalledTimes(1)
    expect(saveFile.mock.calls[0][2][1].cells.gender.value).toBe('Женский')
    expect(saveFile.mock.invocationCallOrder[0]).toBeLessThan(submitFile.mock.invocationCallOrder[0])
    expect(await screen.findByText(freeNotice)).toBeTruthy()
  })

  it('отправленный заказ: выбора листа у импортера нет, у администратора есть', async () => {
    const data = () => answered({ sent: true, sheets: ['Лист1', 'Лист2'] })
    await openFile(data(), importer)
    expect(screen.queryByRole('combobox', { name: 'Лист' })).toBeNull()
    cleanup()

    await openFile(data())
    expect(screen.getByRole('combobox', { name: 'Лист' })).toBeTruthy()
  })

  it('импортер-владелец: «Отправить на модерацию» в меню — досылка правки, submitFile; страница редактируемая, появляется «Вернуть на правку»', async () => {
    const { user } = await openFile(answered({ check: clean, createdBy: importer.id }), importer)
    // Все этапы пройдены: главная — «Отправить на получение маркировки», рядом «Скопировать для сайта»; в меню такого пункта нет.
    expect(mainButton()).toBe(sendButton())
    expect(sendButton()?.disabled).toBe(false)
    expect(within(headActions()).queryByRole('button', { name: 'Скопировать для сайта' })).toBeTruthy()
    expect(peekMore(() => queryMoreItem('Скопировать для сайта'))).toBeNull()
    await chooseOne(user, 'Пол', 3, 'Женский')
    expect(moreItem('Отправить на модерацию').disabled).toBe(false)
    expect(moreNote('Отправить на модерацию')).toBeNull()

    await moreAction(user, 'Отправить на модерацию')

    await waitFor(() => expect(submitFile).toHaveBeenCalledWith(12))
    expect(saveFile).toHaveBeenCalledTimes(1)
    expect(saveFile.mock.invocationCallOrder[0]).toBeLessThan(submitFile.mock.invocationCallOrder[0])
    await waitFor(() => expect(queryMoreItem('Вернуть на правку')).not.toBeNull())
    expect(queryMoreItem('Отправить на модерацию')).toBeNull()
    expect(screen.queryByText(notice)).toBeNull()
    // У сотрудника остановки «На модерацию» нет (дальше — «Наименование» и «По правилу»).
    expect(pathStop('На модерацию')).toBeUndefined()
    await chooseOne(user, 'Пол', 4, 'Женский')
    expect(tableCell(4, 'Пол')).toBe('Женский')
  })

  it('импортер-владелец: заказ не готов — «Отправить на модерацию» недоступна с причиной', async () => {
    await openFile(sample({ createdBy: importer.id }), importer)
    expect(moreItem('Отправить на модерацию').disabled).toBe(true)
    expect(moreNote('Отправить на модерацию')).toBe('сначала ответьте на вопросы сайта')
    cleanup()

    await openFile(answered({ createdBy: importer.id }), importer)
    expect(moreNote('Отправить на модерацию')).toBe('сначала проверьте таблицу')
    cleanup()

    await openFile(answered({ createdBy: importer.id, check: { ...clean, remarks: [{ rows: [3], field: 'gender', text: 'Пол не указан' }] } }), importer)
    expect(moreNote('Отправить на модерацию')).toBe('сначала разберите замечания')
  })

  it('«Отправить на модерацию» в меню: у импортера на чужом заказе нет, у администратора на чужом есть', async () => {
    // Чужой заказ импортер правит, только когда ведёт отправленный.
    await openFile(answered({ check: clean, createdBy: 99, sent: true, importerId: importer.id }), importer)
    expect(queryMoreItem('Отправить на модерацию')).toBeNull()
    cleanup()

    await openFile(answered({ check: clean, createdBy: 99 }))
    expect(moreItem('Отправить на модерацию').disabled).toBe(false)
  })

  it('возвращённый на доработку заказ — уведомление «Заказ возвращён на доработку»; отправленный снова — без него', async () => {
    await openFile(answered({ returnedAt: '2026-12-08T10:00:00Z' }), client)
    expect(screen.getByText('Заказ возвращён на доработку')).toBeTruthy()
    cleanup()

    await openFile(answered({ returnedAt: '2026-12-08T10:00:00Z' }), importer)
    expect(screen.getByText('Заказ возвращён на доработку')).toBeTruthy()
    cleanup()

    await openFile(answered({ returnedAt: '2026-12-08T10:00:00Z', sent: true }), client)
    expect(screen.queryByText('Заказ возвращён на доработку')).toBeNull()
    expect(screen.getByText(notice)).toBeTruthy()
  })

  it('на неотправленном заказе «Вернуть на правку» нет', async () => {
    await openFile(answered({ createdBy: importer.id }), importer)
    expect(queryMoreItem('Вернуть')).toBeNull()
  })
})

describe('MarkingPage: проверка программой (ИИ недоступен) и устаревшая проверка', () => {
  const client: User = { ...admin, id: 9, role: 'client' }
  const ONLY_PROGRAM_CLIENT = 'ИИ сейчас недоступен — таблицу проверила только программа. Заказ можно отправить: модератор увидит, что ИИ его не проверял.'
  const PARTIAL_CLIENT = 'ИИ проверил не всю таблицу — остальное проверила только программа. Заказ можно отправить: модератор увидит пометку.'
  const STALE = 'После проверки таблицу изменили — проверьте её ещё раз'
  const onlyProgram: MarkingCheck = { remarks: [], checked: 0, ai: { used: [], error: 'ИИ выключен', skipped: 3 } }
  const partial: MarkingCheck = { remarks: [], checked: 2, ai: { used: ['first'], error: 'first: тайм-аут', skipped: 1 } }
  const submitButton = () => within(headActions()).queryByRole('button', { name: 'Отправить на модерацию' }) as HTMLButtonElement | null
  // Видимая подпись главной кнопки (подпись загрузки у Button лежит рядом скрытой — без неё).
  const mainName = () => { const button = mainButton(); return button ? (button.querySelector('.btn-swap > span:not([aria-hidden="true"])') ?? button).textContent : null }

  it('клиент, проверила только программа: сообщение без текста ошибки и имени модели; главная «Отправить на модерацию» работает; «Замечаний нет»', async () => {
    const { user } = await openFile(answered({ check: onlyProgram }), client)

    expect(screen.getByText(ONLY_PROGRAM_CLIENT)).toBeTruthy()
    expect(screen.queryByText(/ИИ выключен/)).toBeNull()
    expect(screen.queryByText(/Проверка неполная/)).toBeNull()
    expect(screen.queryByText(/DeepSeek/)).toBeNull()
    expect(mainButton()).toBe(submitButton())
    expect(submitButton()?.disabled).toBe(false)
    expect(pathCheckNote()).toBeNull()
    expect(within(checkOk() as HTMLElement).getByText('Замечаний нет')).toBeTruthy()
    expect(within(remarksRegion()).queryByText(STALE)).toBeNull()

    await user.click(submitButton() as HTMLButtonElement)

    expect(submitFile).toHaveBeenCalledWith(12)
  })

  it('сотрудник, проверила только программа: «ИИ не проверял таблицу — проверила только программа: {ошибка}»; заказ можно отправить', async () => {
    await openFile(answered({ check: onlyProgram }))

    expect(screen.getByText('ИИ не проверял таблицу — проверила только программа: ИИ выключен')).toBeTruthy()
    expect(screen.queryByText(ONLY_PROGRAM_CLIENT)).toBeNull()
    expect(screen.queryByText(/Проверка неполная/)).toBeNull()
    expect(mainButton()).toBe(sendButton())
    expect(peekMore(() => moreItem('Отправить на модерацию').disabled)).toBe(false)
    cleanup()

    // Ошибки нет — без двоеточия.
    await openFile(answered({ check: { ...onlyProgram, ai: { used: [], error: '', skipped: 3 } } }))
    expect(screen.getByText('ИИ не проверял таблицу — проверила только программа')).toBeTruthy()
  })

  it('ИИ проверил часть сочетаний: клиенту — без ошибки, сотруднику — с ошибкой; заказ можно отправить', async () => {
    await openFile(answered({ check: partial }), client)
    expect(screen.getByText(PARTIAL_CLIENT)).toBeTruthy()
    expect(screen.queryByText(/тайм-аут/)).toBeNull()
    expect(mainButton()).toBe(submitButton())
    cleanup()

    await openFile(answered({ check: partial }))
    expect(screen.getByText('ИИ проверил не всю таблицу, остальное — только программа: first: тайм-аут')).toBeTruthy()
    expect(screen.queryByText(PARTIAL_CLIENT)).toBeNull()
    expect(screen.queryByText(/Проверка неполная/)).toBeNull()
    expect(mainButton()).toBe(sendButton())
  })

  it('без skipped, но с ошибкой — «Проверка неполная»: сотруднику с причиной, клиенту без технического текста', async () => {
    const check: MarkingCheck = { remarks: [], checked: 2, ai: { used: ['first'], error: 'first: тайм-аут' } }
    await openFile(answered({ check }), client)
    expect(screen.getByText('Проверка неполная: ИИ ответил не на всё')).toBeTruthy()
    expect(screen.queryByText(/тайм-аут/)).toBeNull()
    expect(screen.queryByText(/только программа/)).toBeNull()
    expect(mainButton()).toBe(submitButton())
    cleanup()

    await openFile(answered({ check }))
    expect(screen.getByText('Проверка неполная: first: тайм-аут')).toBeTruthy()
  })

  it('старая проверка, где ИИ упал целиком (checked: 0, skipped нет): главная «Проверить», отправить на модерацию нельзя', async () => {
    const failed: MarkingCheck = { remarks: [], checked: 0, ai: { used: [], error: 'first: тайм-аут' } }
    await openFile(answered({ check: failed }), client)
    expect(screen.getByText('Проверка неполная: ИИ ответил не на всё')).toBeTruthy()
    expect(mainName()).toBe('Проверить')
    expect(submitButton()).toBeNull()
    expect(pathCheckNote()).toBeNull()
    expect(checkOk()).toBeUndefined()
    expect(within(remarksRegion()).getByText('Проверки ещё не было')).toBeTruthy()
    cleanup()

    await openFile(answered({ check: failed }))
    expect(mainName()).toBe('Проверить')
    expect(peekMore(() => moreItem('Отправить на модерацию').disabled)).toBe(true)
    expect(moreNote('Отправить на модерацию')).toBe('сначала проверьте таблицу')
  })

  it('stale при открытии (проверка была чистой): главная «Проверить», отправки нет; во вкладке «Замечания» — «изменили» и «Проверить заново»; подписи пути нет', async () => {
    await openFile(answered({ check: { remarks: [], checked: 3, ai: { used: ['first'], error: '' }, stale: true } }), client)

    expect(mainName()).toBe('Проверить')
    expect(submitButton()).toBeNull()
    expect(pathCheckNote()).toBeNull()
    expect(pathState('Проверка')).toBe('текущий шаг')
    const row = checkOk() as HTMLElement
    expect(within(row).getByText(STALE)).toBeTruthy()
    expect(within(row).queryByText('Замечаний нет')).toBeNull()
    expect(within(row).getByRole('button', { name: 'Проверить заново' })).toBeTruthy()
    cleanup()

    // Только программой и устарела — то же; предупреждение о том, что ИИ не проверял, остаётся.
    await openFile(answered({ check: { ...onlyProgram, stale: true } }))
    expect(mainName()).toBe('Проверить')
    expect(peekMore(() => moreItem('Отправить на модерацию').disabled)).toBe(true)
    expect(within(checkOk() as HTMLElement).getByText(STALE)).toBeTruthy()
    expect(screen.getByText('ИИ не проверял таблицу — проверила только программа: ИИ выключен')).toBeTruthy()
    cleanup()

    // Клиенту при устаревшей проверке «Заказ можно отправить» не обещаем: сначала проверить заново.
    await openFile(answered({ check: { ...onlyProgram, stale: true } }), client)
    expect(screen.getByText('ИИ сейчас недоступен — таблицу проверила только программа.')).toBeTruthy()
    expect(screen.queryByText(/Заказ можно отправить/)).toBeNull()
  })

  it('stale: «Проверить» с ответом stale: false без замечаний — снова чисто: «Замечаний нет», «Отправить на модерацию»', async () => {
    checkFile.mockResolvedValue({ remarks: [], checked: 3, ai: { used: ['first'], error: '' }, stale: false })
    const { user } = await openFile(answered({ check: { remarks: [], checked: 3, ai: { used: ['first'], error: '' }, stale: true } }), client)

    await user.click(mainButton() as HTMLButtonElement)

    expect(checkFile).toHaveBeenCalledWith(12)
    await waitFor(() => expect(mainButton()).toBe(submitButton()))
    expect(within(checkOk() as HTMLElement).getByText('Замечаний нет')).toBeTruthy()
    expect(within(remarksRegion()).queryByText(STALE)).toBeNull()
    expect(pathCheckNote()).toBeNull()
  })

  it('stale: «Проверить заново» во вкладке «Замечания» проверяет снова', async () => {
    checkFile.mockResolvedValue({ remarks: [], checked: 0, ai: { used: [], error: 'ИИ выключен', skipped: 3 }, stale: false })
    const { user } = await openFile(answered({ check: { remarks: [], checked: 3, ai: { used: ['first'], error: '' }, stale: true } }))

    await user.click(within(checkOk() as HTMLElement).getByRole('button', { name: 'Проверить заново' }))

    expect(checkFile).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(mainButton()).toBe(sendButton()))
    expect(within(checkOk() as HTMLElement).getByText('Замечаний нет')).toBeTruthy()
    expect(screen.getByText('ИИ не проверял таблицу — проверила только программа: ИИ выключен')).toBeTruthy()
  })

  it('замечание программы по текстовому полю без подсказки — текст, «Изменить ▾» и «Оставить», без «Принять»', async () => {
    const data = counts()
    for (const row of data.rows) for (const value of Object.values(row.cells)) if (value.status === 'ask') value.status = 'ok'
    data.check = { remarks: [
      { rows: [2], field: 'article', text: 'Артикул повторяется с другим составом' },
      { rows: [3], field: 'totalPairs', text: 'Итого пар не равно коробки × пар в коробке' },
      // Количество не числом (с 2026-12-28) — замечания по полям, по которым раньше их не было.
      { rows: [2], field: 'boxes', text: 'Нужно целое число, а записано «одна»' },
      { rows: [3], field: 'pairsPerBox', text: 'Нужно целое число, а записано «6 шт»' },
      // Повтор артикула — одно замечание на все его строки.
      { rows: [2, 3], field: 'article', text: 'Артикул повторяется в нескольких строках — проверьте, нет ли ошибки или повтора строки' },
    ], checked: 0, ai: { used: [], error: 'ИИ выключен', skipped: 2 } }
    await openFile(data)

    const block = remarksRegion()
    const shown = [['Строка 1 · Артикул', 'Артикул повторяется с другим составом'], ['Строка 2 · Итого пар', 'Итого пар не равно коробки × пар в коробке'],
      ['Строка 1 · Количество коробок', 'Нужно целое число, а записано «одна»'], ['Строка 2 · Количество пар в одной коробке', 'Нужно целое число, а записано «6 шт»'],
      ['Строки 1, 2 · Артикул', 'Артикул повторяется в нескольких строках — проверьте, нет ли ошибки или повтора строки']]
    expect(captions(block)).toEqual(shown.map(([caption]) => caption))
    for (const [caption, text] of shown) {
      const item = remarkGroup(caption)
      expect(within(item).getByText(text)).toBeTruthy()
      expect([...item.querySelectorAll('.mk-check-actions button')].map((button) => button.textContent)).toEqual(['Изменить ▾', 'Оставить'])
      expect(within(item).queryByRole('button', { name: /^Принять/ })).toBeNull()
    }
    // Замечания не разобраны — главной кнопки нет, отправить нельзя.
    expect(mainButton()).toBeNull()
    expect(peekMore(() => moreItem('Отправить на модерацию').disabled)).toBe(true)
  })
})

describe('MarkingPage: заказ за импортером', () => {
  const importer: User = { ...admin, id: 8, name: 'Пётр', role: 'importer' }
  // Отправленный заказ клиента 3.
  const order = (extra: Partial<MarkingFile> = {}) => answered({ sent: true, createdBy: 3, createdByName: 'Клиент', ...extra })
  const freeNote = 'Заказ свободен. Возьмите его в работу, чтобы править'
  // Только чтение: шапки с действиями нет, окошко ячейки — только просмотр, Delete не меняет ячейку, сохранений нет.
  async function expectReadOnly(user: Ev, menuOnly = false) {
    if (!menuOnly) expect(document.querySelector('.mk-head-actions')).toBeNull()
    await user.click(cellButton('Размеры', 2))
    await user.click(cellButton('Размеры', 2))
    expectViewPop('Размеры', 2)
    await user.keyboard('{Escape}')
    noDialog()
    await user.keyboard('{Delete}')
    expect(tableCell(2, 'Размеры')).toBe('36-40')
    expect(saveFile).not.toHaveBeenCalled()
  }
  // Правка доступна: выбор в окошке меняет таблицу.
  async function expectEditable(user: Ev) {
    expect(document.querySelector('.mk-head-actions')).toBeTruthy()
    await chooseOne(user, 'Пол', 3, 'Женский')
    expect(tableCell(3, 'Пол')).toBe('Женский')
  }

  it('свободный заказ: уведомление с «Взять в работу», только чтение; уведомления клиента нет', async () => {
    const { user } = await openFile(order({ free: true }), importer)

    const note = screen.getByText(freeNote).closest('.alert') as HTMLElement
    expect(note.className).toBe('alert warn')
    expect(within(note).getByRole('button', { name: 'Взять в работу' }).className).toBe('secondary sm with-icon')
    expect(screen.queryByText('Заказ на модерации у импортёра: изменения недоступны')).toBeNull()
    // У импортера после «Проверки» — «Наименование» и «По правилу» (старый сервер без столбца — пройдены).
    expect(pathStates()).toBe('Вопросы: пройдено · Проверка: текущий шаг · Наименование: пройдено · По правилу: пройдено')
    await expectReadOnly(user)
  })

  it('«Взять в работу»: takeFile, файл перечитан — уведомление пропало, правка доступна', async () => {
    const { user } = await openFile(order({ free: true }), importer)
    file.mockResolvedValue(order({ importerId: 8, importerName: 'Пётр' }))

    await user.click(screen.getByRole('button', { name: 'Взять в работу' }))

    expect(takeFile).toHaveBeenCalledWith(12)
    await waitFor(() => expect(screen.queryByText(freeNote)).toBeNull())
    expect(file).toHaveBeenCalledTimes(2)
    await expectEditable(user)
  })

  it('ошибка «Взять в работу» — сообщение сервера, заказ по-прежнему только для чтения', async () => {
    takeFile.mockRejectedValue(new Error('Заказ уже взял другой импортер'))
    const { user } = await openFile(order({ free: true }), importer)

    await user.click(screen.getByRole('button', { name: 'Взять в работу' }))

    expect((await screen.findByRole('alert')).textContent).toContain('Заказ уже взял другой импортер')
    expect(screen.getByText(freeNote)).toBeTruthy()
    await expectReadOnly(user)
  })

  it('отказ «Взять в работу», заказ уже взял другой импортер — файл перечитан: «Заказ ведёт Иван», кнопки нет', async () => {
    takeFile.mockRejectedValue(new Error('Заказ уже взят или не на модерации'))
    const { user } = await openFile(order({ free: true }), importer)
    file.mockResolvedValue(order({ importerId: 9, importerName: 'Иван' }))

    await user.click(screen.getByRole('button', { name: 'Взять в работу' }))

    expect(await screen.findByText('Заказ ведёт Иван: только просмотр')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('Заказ уже взят или не на модерации')
    expect(screen.queryByRole('button', { name: 'Взять в работу' })).toBeNull()
    expect(screen.queryByText(freeNote)).toBeNull()
    expect(file).toHaveBeenCalledTimes(2)
    await expectReadOnly(user)
  })

  it('отказ «Взять в работу», клиент отозвал заказ (перечитывание — 404): «Файл не найден» и сообщение отказа, таблицы нет', async () => {
    takeFile.mockRejectedValue(new Error('Заказ уже взят или не на модерации'))
    const { user } = await openFile(order({ free: true }), importer)
    file.mockRejectedValue(Object.assign(new Error('Файл не найден: его удалили или ссылка неверная'), { status: 404 }))

    await user.click(screen.getByRole('button', { name: 'Взять в работу' }))

    await waitFor(() => expect(screen.queryByRole('grid')).toBeNull())
    expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toEqual([
      'Файл не найден: его удалили или ссылка неверная. Вернитесь к списку файлов.',
      expect.stringContaining('Заказ уже взят или не на модерации'),
    ])
    expect(screen.queryByRole('button', { name: 'Взять в работу' })).toBeNull()
    expect(screen.queryByText(freeNote)).toBeNull()
    expect(file).toHaveBeenCalledTimes(2)
  })

  it('отказ «Взять в работу», перечитывание упало по сети — сообщение отказа, заказ по-прежнему свободен', async () => {
    takeFile.mockRejectedValue(new Error('Заказ уже взят или не на модерации'))
    const { user } = await openFile(order({ free: true }), importer)
    file.mockRejectedValue(new Error('Сеть недоступна'))

    await user.click(screen.getByRole('button', { name: 'Взять в работу' }))

    expect((await screen.findByRole('alert')).textContent).toContain('Заказ уже взят или не на модерации')
    expect(screen.queryByText('Сеть недоступна')).toBeNull()
    expect(file).toHaveBeenCalledTimes(2)
    expect(screen.getByText(freeNote)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Взять в работу' })).toBeTruthy()
    expect(screen.getByRole('grid')).toBeTruthy()
  })

  it('заказ ведёт другой импортер: «Заказ ведёт Иван: только просмотр»', async () => {
    const { user } = await openFile(order({ importerId: 9, importerName: 'Иван' }), importer)

    expect((screen.getByText('Заказ ведёт Иван: только просмотр').closest('.alert') as HTMLElement).className).toBe('alert info')
    expect(screen.queryByRole('button', { name: 'Взять в работу' })).toBeNull()
    await expectReadOnly(user)
  })

  it('свой заказ другого импортера (не отправлен) — тоже только просмотр', async () => {
    const { user } = await openFile(answered({ createdBy: 9, importerId: 9, importerName: 'Иван' }), importer)

    expect(screen.getByText('Заказ ведёт Иван: только просмотр')).toBeTruthy()
    await expectReadOnly(user)
  })

  it('закреплён за мной, но у автора на доработке: «Заказ на доработке у автора: только просмотр», в меню только «Отказаться от заказа», — вместо «Заказ возвращён на доработку»', async () => {
    const { user } = await openFile(order({ sent: false, returnedAt: '2026-12-08T10:00:00Z', importerId: 8, importerName: 'Пётр', sheets: ['Лист1', 'Лист2'] }), importer)

    expect((screen.getByText('Заказ на доработке у автора: только просмотр').closest('.alert') as HTMLElement).className).toBe('alert info')
    expect(moreLabels()).toEqual(['Отказаться от заказа'])
    expect(within(headActions()).getAllByRole('button')).toHaveLength(1)
    expect(screen.queryByText('Заказ возвращён на доработку')).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Лист' })).toBeNull()
    await expectReadOnly(user, true)
  })

  it('принявший заказ: правка доступна, в меню «Вернуть автору заказа на доработку» и «Отказаться от заказа»', async () => {
    const { user } = await openFile(order({ importerId: 8, importerName: 'Пётр' }), importer)

    expect(document.querySelector('.alert')).toBeNull()
    expect(peekMore(() => [queryMoreItem('Вернуть автору заказа на доработку') !== null, queryMoreItem('Отказаться от заказа') !== null])).toEqual([true, true])
    await expectEditable(user)
  })

  it('«Отказаться от заказа»: досылка правки, releaseFile и переход в список заказов', async () => {
    window.history.replaceState(null, '', '/marking/12')
    const { user } = await openFile(order({ importerId: 8, importerName: 'Пётр' }), importer)
    await chooseOne(user, 'Пол', 3, 'Женский')

    expect(peekMore(() => queryMoreItem('Отказаться от заказа')?.classList.contains('danger'))).toBe(true)
    await moreAction(user, 'Отказаться от заказа')

    expect(confirmSpy).toHaveBeenCalledWith('Отказаться от заказа?')
    await waitFor(() => expect(releaseFile).toHaveBeenCalledWith(12))
    expect(saveFile).toHaveBeenCalledTimes(1)
    expect(saveFile.mock.invocationCallOrder[0]).toBeLessThan(releaseFile.mock.invocationCallOrder[0])
    await waitFor(() => expect(window.location.pathname).toBe('/marking'))
  })

  it('«Отказаться от заказа»: в подтверждении отказались — ни досылки, ни releaseFile, остаёмся на заказе', async () => {
    window.history.replaceState(null, '', '/marking/12')
    confirmSpy.mockReturnValue(false)
    const { user } = await openFile(order({ importerId: 8, importerName: 'Пётр' }), importer)

    await moreAction(user, 'Отказаться от заказа')

    expect(confirmSpy).toHaveBeenCalledWith('Отказаться от заказа?')
    expect(releaseFile).not.toHaveBeenCalled()
    expect(window.location.pathname).toBe('/marking/12')
  })

  it('ошибка «Отказаться от заказа» — сообщение сервера, остаёмся на заказе', async () => {
    window.history.replaceState(null, '', '/marking/12')
    releaseFile.mockRejectedValue(new Error('Заказ ведёт другой импортер'))
    const { user } = await openFile(order({ importerId: 8, importerName: 'Пётр' }), importer)

    await moreAction(user, 'Отказаться от заказа')

    expect((await screen.findByRole('alert')).textContent).toContain('Заказ ведёт другой импортер')
    expect(window.location.pathname).toBe('/marking/12')
  })

  it('владелец-импортер: правка доступна, «Отказаться от заказа» нет ни до, ни после отправки', async () => {
    const { user } = await openFile(answered({ createdBy: 8, importerId: 8, importerName: 'Пётр' }), importer)
    expect(document.querySelector('.alert')).toBeNull()
    expect(queryMoreItem('Отказаться от заказа')).toBeNull()
    await expectEditable(user)
    cleanup()

    await openFile(answered({ sent: true, createdBy: 8, importerId: 8, importerName: 'Пётр' }), importer)
    expect(peekMore(() => [queryMoreItem('Вернуть на правку') !== null, queryMoreItem('Отказаться от заказа')])).toEqual([true, null])
  })

  it('администратор: на заказе, который ведёт другой, — правка и «Вернуть автору заказа на доработку», без уведомлений и «Отказаться от заказа»', async () => {
    const { user } = await openFile(order({ importerId: 9, importerName: 'Иван' }))

    expect(document.querySelector('.alert')).toBeNull()
    expect(peekMore(() => [queryMoreItem('Вернуть автору заказа на доработку') !== null, queryMoreItem('Отказаться от заказа')])).toEqual([true, null])
    await expectEditable(user)
  })
})

describe('MarkingPage: значения списка из окошка ячейки', () => {
  const addOption = vi.mocked(markingApi.addOption)
  const renameOption = vi.mocked(markingApi.renameOption)
  const deleteOption = vi.mocked(markingApi.deleteOption)
  const importer: User = { ...admin, role: 'importer' }
  const BRANDS = ['Nike', 'Adidas', 'Puma']
  // Торговая марка: «Puma» добавлена импортером (added), она в строках 3 и 4; строка 2 — Nike, строка 5 — Adidas.
  function lists(): MarkingFile {
    const data = sample()
    data.fields[0] = { key: 'brand', title: 'Торговая марка', options: BRANDS, added: ['Puma'] }
    data.rows[1].cells.brand = cell('Puma', 'Puma', 'ok')
    data.rows[2].cells.brand = cell('Puma', 'Puma', 'ok')
    return data
  }
  const reply = (options: string[], added: string[], value?: string) => ({ field: 'brand', options, added, value })
  const brands = () => [2, 3, 4, 5].map((row) => tableCell(row, 'Торговая марка'))
  const addButton = (popup: HTMLElement) => within(popup).queryByRole('button', { name: /^Добавить «/ })
  // Окошко марки строки 5 (Adidas) только для этой ячейки; поиск окошка.
  async function openBrand(actor: User = importer, data = lists()) {
    const { user } = await openFile(data, actor)
    const popup = await openCell(user, 'Торговая марка', 5)
    await thisCell(user)
    return { user, popup, search: within(popup).getByRole('combobox', { name: 'Поиск по списку' }) }
  }

  it('импортер: «Добавить «текст» в список» добавляет значение, ставит его в ячейку; в списке оно с кнопками правки', async () => {
    addOption.mockResolvedValue(reply([...BRANDS, 'Reebok'], ['Puma', 'Reebok'], 'Reebok'))
    const { user, popup, search } = await openBrand()

    await user.type(search, 'Reebok')
    expect(addButton(popup)?.textContent).toBe('Добавить «Reebok» в список')
    await user.click(addButton(popup) as HTMLElement)

    expect(addOption).toHaveBeenCalledWith('brand', 'Reebok')
    await waitFor(() => expect(tableCell(5, 'Торговая марка')).toBe('Reebok'))
    if (screen.queryByRole('dialog')) await user.keyboard('{Escape}')
    const again = await openCell(user, 'Торговая марка', 2)
    expect(optionNames(again)).toContain('Reebok')
    expect(within(again).getByRole('button', { name: 'Переименовать «Reebok»' })).toBeTruthy()
    expect(within(again).getByRole('button', { name: 'Удалить «Reebok»' })).toBeTruthy()
  })

  it('администратор тоже видит «Добавить «текст» в список»', async () => {
    const { user, popup, search } = await openBrand(admin)
    await user.type(search, 'Reebok')
    expect(addButton(popup)).toBeTruthy()
  })

  it('клиент и модератор: строки «Добавить…» и кнопок у добавленных нет; Enter при пустой выдаче ничего не вызывает', async () => {
    for (const role of ['client', 'moderator'] as const) {
      const { user, popup, search } = await openBrand({ ...admin, role })
      expect(optionNames(popup)).toContain('Puma')
      expect(within(popup).queryByRole('button', { name: /^(Переименовать|Удалить) «/ })).toBeNull()

      await user.type(search, 'Reebok{Enter}')

      expect(addButton(popup)).toBeNull()
      expect(addOption).not.toHaveBeenCalled()
      expect(tableCell(5, 'Торговая марка')).toBe('Adidas')
      cleanup()
    }
  })

  it('текст совпадает с пунктом списка в другом регистре — строки «Добавить…» нет', async () => {
    const { user, popup, search } = await openBrand()
    await user.type(search, 'PUMA')
    expect(optionNames(popup)).toEqual(['Puma'])
    expect(addButton(popup)).toBeNull()
  })

  it('Enter: есть найденные — выбирает подсвеченный без добавления; ничего не найдено — добавляет набранное', async () => {
    addOption.mockResolvedValue(reply([...BRANDS, 'Ree'], ['Puma', 'Ree'], 'Ree'))
    const { user, search } = await openBrand()

    await user.type(search, 'ni{Enter}')
    expect(addOption).not.toHaveBeenCalled()
    expect(tableCell(5, 'Торговая марка')).toBe('Nike')

    if (screen.queryByRole('dialog')) await user.keyboard('{Escape}')
    const popup = await openCell(user, 'Торговая марка', 5)
    await thisCell(user)
    await user.type(within(popup).getByRole('combobox', { name: 'Поиск по списку' }), 'Ree{Enter}')

    expect(addOption).toHaveBeenCalledTimes(1)
    expect(addOption).toHaveBeenCalledWith('brand', 'Ree')
    await waitFor(() => expect(tableCell(5, 'Торговая марка')).toBe('Ree'))
  })

  it('сервер вернул другое написание (дубль) — в ячейке значение сервера', async () => {
    addOption.mockResolvedValue(reply([...BRANDS, 'Reebok'], ['Puma', 'Reebok'], 'Reebok'))
    const { user, popup, search } = await openBrand()

    await user.type(search, 'reebok ')
    await user.click(addButton(popup) as HTMLElement)

    expect(addOption).toHaveBeenCalledWith('brand', 'reebok')
    await waitFor(() => expect(tableCell(5, 'Торговая марка')).toBe('Reebok'))
  })

  it('переименование: щелчок по кнопке пункт не выбирает; Enter — renameOption, ячейки столбца со старым значением получают новое и сохраняются; без изменения — запроса нет', async () => {
    renameOption.mockResolvedValue(reply(['Nike', 'Adidas', 'Puma Sport'], ['Puma Sport']))
    const { user, popup } = await openBrand()

    await user.click(within(popup).getByRole('button', { name: 'Переименовать «Puma»' }))
    expect(dialog('Торговая марка')).toBe(popup)
    expect(tableCell(5, 'Торговая марка')).toBe('Adidas')
    // Название не изменено — запроса нет, строка закрывается.
    await user.type(within(popup).getByRole('textbox', { name: 'Новое название «Puma»' }), '{Enter}')
    expect(renameOption).not.toHaveBeenCalled()
    expect(within(popup).queryByRole('textbox', { name: 'Новое название «Puma»' })).toBeNull()

    await user.click(within(popup).getByRole('button', { name: 'Переименовать «Puma»' }))
    const input = within(popup).getByRole('textbox', { name: 'Новое название «Puma»' })
    await user.clear(input)
    await user.type(input, 'Puma Sport{Enter}')

    expect(renameOption).toHaveBeenCalledWith('brand', 'Puma', 'Puma Sport')
    await waitFor(() => expect(brands()).toEqual(['Nike', 'Puma Sport', 'Puma Sport', 'Adidas']))
    expect(optionNames(popup)).toContain('Puma Sport')
    await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1), { timeout: 2000 })
    const [, , rows] = saveFile.mock.calls[0]
    expect(rows.map((row) => row.cells.brand.value)).toEqual(['Nike', 'Puma Sport', 'Puma Sport', 'Adidas'])
  })

  it('переименование строку с кодами не трогает: в ней значение прежнее, в остальных — новое', async () => {
    renameOption.mockResolvedValue(reply(['Nike', 'Adidas', 'Puma Sport'], ['Puma Sport']))
    const data = lists()
    data.rows[1] = { ...data.rows[1], stage: 'received', marks: 2, locked: true }
    const { user, popup } = await openBrand(importer, data)

    await user.click(within(popup).getByRole('button', { name: 'Переименовать «Puma»' }))
    const input = within(popup).getByRole('textbox', { name: 'Новое название «Puma»' })
    await user.clear(input)
    await user.type(input, 'Puma Sport{Enter}')

    await waitFor(() => expect(brands()).toEqual(['Nike', 'Puma', 'Puma Sport', 'Adidas']))
    expect(screen.queryByText(/коды уже выданы/)).toBeNull()
  })

  it('удаление: подтверждение; отказ — запроса нет; «Удалить» — deleteOption, пункта нет в списке, ячейки не тронуты', async () => {
    deleteOption.mockResolvedValue(reply(['Nike', 'Adidas'], []))
    const { user, popup } = await openBrand()

    confirmSpy.mockReturnValueOnce(false)
    await user.click(within(popup).getByRole('button', { name: 'Удалить «Puma»' }))
    expect(confirmSpy).toHaveBeenLastCalledWith('Удалить «Puma» из списка?')
    expect(deleteOption).not.toHaveBeenCalled()
    expect(optionNames(popup)).toContain('Puma')

    await user.click(within(popup).getByRole('button', { name: 'Удалить «Puma»' }))

    expect(deleteOption).toHaveBeenCalledWith('brand', 'Puma')
    await waitFor(() => expect(optionNames(popup)).not.toContain('Puma'))
    expect(dialog('Торговая марка')).toBe(popup)
    expect(brands()).toEqual(['Nike', 'Puma', 'Puma', 'Adidas'])
  })

  it('ошибка сервера при добавлении — текст в плашке, ячейка прежняя, окошко открыто', async () => {
    addOption.mockRejectedValue(new Error('Такое значение уже есть в списке'))
    const { user, popup, search } = await openBrand()

    await user.type(search, 'Reebok')
    await user.click(addButton(popup) as HTMLElement)

    expect((await screen.findByRole('alert')).textContent).toContain('Такое значение уже есть в списке')
    expect(tableCell(5, 'Торговая марка')).toBe('Adidas')
    expect(dialog('Торговая марка')).toBe(popup)
    expect(addButton(popup)).toBeTruthy()
  })

  it('окошко закрыли, не дождавшись ответа на «Добавить», — ячейка прежняя, окошко не открывается; значение в списке', async () => {
    let answer: (list: Awaited<ReturnType<typeof markingApi.addOption>>) => void = () => {}
    addOption.mockReturnValue(new Promise((done) => { answer = done }))
    const { user, popup, search } = await openBrand()
    await user.type(search, 'Reebok')
    await user.click(addButton(popup) as HTMLElement)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()

    await act(async () => answer(reply([...BRANDS, 'Reebok'], ['Puma', 'Reebok'], 'Reebok')))

    expect(tableCell(5, 'Торговая марка')).toBe('Adidas')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(optionNames(await openCell(user, 'Торговая марка', 2))).toContain('Reebok')
  })

  it('пункт с кнопками: кнопки — рядом с пунктом списка, а не внутри него', async () => {
    const { popup } = await openBrand()
    const puma = within(popup).getByRole('option', { name: 'Puma' })
    expect(within(puma).queryByRole('button')).toBeNull()
    expect(within(popup).getByRole('button', { name: 'Удалить «Puma»' })).toBeTruthy()
  })

  it('отмена после добавления: значение уходит из ячейки, в списке остаётся', async () => {
    addOption.mockResolvedValue(reply([...BRANDS, 'Reebok'], ['Puma', 'Reebok'], 'Reebok'))
    const { user, popup, search } = await openBrand()
    await user.type(search, 'Reebok')
    await user.click(addButton(popup) as HTMLElement)
    await waitFor(() => expect(tableCell(5, 'Торговая марка')).toBe('Reebok'))
    if (screen.queryByRole('dialog')) await user.keyboard('{Escape}')

    await user.click(screen.getByRole('button', { name: 'Отменить правку' }))

    expect(tableCell(5, 'Торговая марка')).toBe('Adidas')
    expect(optionNames(await openCell(user, 'Торговая марка', 2))).toContain('Reebok')
  })

  it('импортер: у встроенного значения есть «Удалить», нет «Переименовать»', async () => {
    const { popup } = await openBrand()
    for (const name of ['Nike', 'Adidas']) {
      expect(within(popup).getByRole('button', { name: `Удалить «${name}»` })).toBeTruthy()
      expect(within(popup).queryByRole('button', { name: `Переименовать «${name}»` })).toBeNull()
      expect(within(within(popup).getByRole('option', { name })).queryByRole('button')).toBeNull()
    }
  })

  it('удаление встроенного: подтверждение — deleteOption, пункта нет в списке', async () => {
    deleteOption.mockResolvedValue(reply(['Adidas', 'Puma'], ['Puma']))
    const { user, popup } = await openBrand()

    await user.click(within(popup).getByRole('button', { name: 'Удалить «Nike»' }))

    expect(confirmSpy).toHaveBeenLastCalledWith('Удалить «Nike» из списка?')
    expect(deleteOption).toHaveBeenCalledWith('brand', 'Nike')
    await waitFor(() => expect(optionNames(popup)).not.toContain('Nike'))
    expect(dialog('Торговая марка')).toBe(popup)
  })

  it('закрытое поле (fixed): у встроенных кнопок нет, у добавленного — обе', async () => {
    const data = lists()
    data.fields[0] = { ...data.fields[0], fixed: true }
    const { popup } = await openBrand(importer, data)
    for (const name of ['Nike', 'Adidas']) expect(within(popup).queryByRole('button', { name: new RegExp(`«${name}»`) })).toBeNull()
    expect(within(popup).getByRole('button', { name: 'Переименовать «Puma»' })).toBeTruthy()
    expect(within(popup).getByRole('button', { name: 'Удалить «Puma»' })).toBeTruthy()
  })

  it('клиент и модератор: кнопок нет ни у встроенных, ни у добавленных', async () => {
    for (const role of ['client', 'moderator'] as const) {
      const { popup } = await openBrand({ ...admin, role })
      expect(optionNames(popup)).toEqual(expect.arrayContaining(BRANDS))
      expect(within(popup).queryAllByRole('button', { name: /^(Переименовать|Удалить) «/ })).toEqual([])
      cleanup()
    }
  })
})

describe('MarkingPage: «Наименование» и «Заполнить по правилу» (сотрудник)', () => {
  const client: User = { ...admin, id: 9, role: 'client' }
  const clean: MarkingCheck = { remarks: [], checked: 3, ai: { used: [], error: '' } }
  const thumb = 'data:image/jpeg;base64,AAAA'
  // Столбец «Наименование» первым; names — наименования строк 2–5 по порядку ('' — пустое). По умолчанию вопросов нет,
  // проверено чисто.
  function named(names: string[], extra: Partial<MarkingFile> = {}, base = answered({ check: clean, ...extra })): MarkingFile {
    base.fields = [{ key: 'name', title: 'Наименование' }, ...base.fields]
    base.rows.forEach((row, i) => { row.cells.name = cell('', names[i], 'ok') })
    return base
  }
  // Поле правила «Документ соответствия» последним; cells — ячейки строк 2–5.
  function withDocument(data: MarkingFile, cells: MarkingCell[]): MarkingFile {
    data.fields = [...data.fields, { key: 'document', title: 'Документ соответствия', rule: true }]
    data.rows.forEach((row, i) => { row.cells.document = cells[i] })
    return data
  }
  const rule = (value: string) => cell('', value, 'ok', { by: 'правило' })
  const FULL = ['Ботинки', 'Сапоги', 'Кроссовки', 'Кеды']
  // Подпись главной кнопки в покое (у кнопки с загрузкой вторая подпись лежит рядом); нет — null.
  const mainLabel = () => {
    const button = mainButton()
    return button ? (button.querySelector('.btn-swap > span:first-child') ?? button).textContent : null
  }
  const NEW_BUTTONS = /^(Поставить наименования|Вписать наименование|Заполнить по правилу)/
  const noNewButtons = () => expect(screen.queryAllByRole('button', { name: NEW_BUTTONS })).toEqual([])
  // Превью пришли: столбец «Фото» с кнопкой хотя бы у одной строки.
  const photosShown = () => screen.findAllByRole('button', { name: /^Фото строки/ })

  it('пустые наименования и фото у пустой строки — «Поставить наименования»: photoNames, наименования из ответа, затем «Заполнить по правилу»', async () => {
    photos.mockResolvedValue({ 3: thumb })
    const { user } = await openFile(named(['', '', 'Кроссовки', 'Кеды'], { rulesApplied: false }))
    await photosShown()
    expect(mainLabel()).toBe('Поставить наименования')
    let finish: (value: MarkingFile) => void = () => undefined
    vi.mocked(markingApi.photoNames).mockReturnValue(new Promise((resolve) => { finish = resolve }))

    await user.click(mainButton() as HTMLElement)

    expect(markingApi.photoNames).toHaveBeenCalledWith(12)
    expect(photoKinds).not.toHaveBeenCalled()
    expect(saveFile).not.toHaveBeenCalled()
    // Пока идёт — таблицы нет, статус «Ставим наименования…».
    expect(screen.queryByRole('grid')).toBeNull()
    expect(document.querySelector('.mk-status-line')?.textContent).toBe('Ставим наименования…')
    await act(async () => finish(named(FULL, { rulesApplied: false })))

    expect([2, 3, 4, 5].map((row) => tableCell(row, 'Наименование'))).toEqual(FULL)
    expect(document.querySelector('.mk-status-line')).toBeNull()
    expect(mainLabel()).toBe('Заполнить по правилу')
    expect(markingApi.applyRules).not.toHaveBeenCalled()
  })

  it('«Поставить наименования»: сбой ИИ в ответе — предупреждение, как после «Оценить по фото»; ошибка запроса — ошибка страницы', async () => {
    photos.mockResolvedValue({ 2: thumb })
    vi.mocked(markingApi.photoNames).mockResolvedValue(named(['', 'Сапоги', 'Кроссовки', 'Кеды'], { ai: { used: [], error: 'таймаут Gemini' } }))
    const { user } = await openFile(named(['', '', 'Кроссовки', 'Кеды']))
    await photosShown()

    await user.click(within(headActions()).getByRole('button', { name: 'Поставить наименования' }))

    expect(await screen.findByText('ИИ не ответил: таймаут Gemini, нерешённое оставлено человеку')).toBeTruthy()
    expect(tableCell(3, 'Наименование')).toBe('Сапоги')
    cleanup()

    photos.mockResolvedValue({ 2: thumb })
    vi.mocked(markingApi.photoNames).mockRejectedValue(new Error('Модель для фото не настроена'))
    const second = await openFile(named(['', '', 'Кроссовки', 'Кеды']))
    await photosShown()

    await second.user.click(within(headActions()).getByRole('button', { name: 'Поставить наименования' }))

    expect((await screen.findByRole('alert')).textContent).toBe('Модель для фото не настроена')
    expect(screen.getByRole('grid')).toBeTruthy()
    expect(mainLabel()).toBe('Поставить наименования')
  })

  it('«Поставить наименования» без сбоя ИИ, строка с фото осталась пустой — «Вписать наименование · 1», повтора нет', async () => {
    photos.mockResolvedValue({ 2: thumb })
    vi.mocked(markingApi.photoNames).mockResolvedValue(named(['', 'Сапоги', 'Кроссовки', 'Кеды']))
    const { user } = await openFile(named(['', '', 'Кроссовки', 'Кеды']))
    await photosShown()

    await user.click(within(headActions()).getByRole('button', { name: 'Поставить наименования' }))

    await waitFor(() => expect(mainLabel()).toBe('Вписать наименование · 1'))
    await user.click(mainButton() as HTMLElement)
    expect(markingApi.photoNames).toHaveBeenCalledTimes(1)
    expect(activeCell()).toBe('Наименование, строка 1')
  })

  it('«Поставить наименования» со сбоем ИИ: пустых стало меньше — можно повторить; столько же — «Вписать наименование · N»', async () => {
    photos.mockResolvedValue({ 2: thumb, 3: thumb })
    vi.mocked(markingApi.photoNames).mockResolvedValue(named(['', 'Сапоги', '', 'Кеды'], { ai: { used: [], error: 'не успели за 4 мин' } }))
    const { user } = await openFile(named(['', '', '', 'Кеды']))
    await photosShown()

    await user.click(within(headActions()).getByRole('button', { name: 'Поставить наименования' }))

    await screen.findByText('ИИ не ответил: не успели за 4 мин, нерешённое оставлено человеку')
    expect(mainLabel()).toBe('Поставить наименования')
    cleanup()

    photos.mockResolvedValue({ 2: thumb, 3: thumb })
    vi.mocked(markingApi.photoNames).mockResolvedValue(named(['', '', '', 'Кеды'], { ai: { used: [], error: 'таймаут Gemini' } }))
    const second = await openFile(named(['', '', '', 'Кеды']))
    await photosShown()

    await second.user.click(within(headActions()).getByRole('button', { name: 'Поставить наименования' }))

    await waitFor(() => expect(mainLabel()).toBe('Вписать наименование · 3'))
  })

  it('наименование из одних пробелов — пустое: «Вписать наименование · 1», а не «Заполнить по правилу»', async () => {
    await openFile(named(['  ', 'Сапоги', 'Кроссовки', 'Кеды'], { rulesApplied: false }))

    await waitFor(() => expect(mainLabel()).toBe('Вписать наименование · 1'))
  })

  it('пустое наименование строки с кодами не в счёт (строка закрыта, вписать нельзя): «Вписать наименование · 1»', async () => {
    const data = named(['', '', 'Кроссовки', 'Кеды'], { rulesApplied: false })
    await openFile({ ...data, rows: data.rows.map((row, index) => index === 0 ? { ...row, stage: 'received' as const, marks: 2, locked: true } : row) })

    await waitFor(() => expect(mainLabel()).toBe('Вписать наименование · 1'))
  })

  it('пока превью грузятся — считается, что фото есть: «Поставить наименования»', async () => {
    photos.mockReturnValue(new Promise(() => undefined))
    await openFile(named(['', '', 'Кроссовки', 'Кеды']))

    expect(mainLabel()).toBe('Поставить наименования')
  })

  it('фото только у строк с наименованием — «Вписать наименование · N»: активной становится ячейка первой пустой строки, окошка нет', async () => {
    // Фото у строки 2, а пустые наименования — у строк 3 и 4.
    photos.mockResolvedValue({ 2: thumb })
    const { user } = await openFile(named(['Ботинки', '', '', 'Кеды']))
    await photosShown()
    expect(mainLabel()).toBe('Вписать наименование · 2')

    await user.click(mainButton() as HTMLElement)

    expect(activeCell()).toBe('Наименование, строка 2')
    noDialog()
    expect(markingApi.photoNames).not.toHaveBeenCalled()
  })

  it('превью нет совсем — «Вписать наименование · N»', async () => {
    await openFile(named(['', 'Сапоги', '', '']))

    await waitFor(() => expect(mainLabel()).toBe('Вписать наименование · 3'))
  })

  it('фото есть, но оценка по фото выключена или исходник не хранится — «Вписать наименование · N», а не «Поставить наименования»', async () => {
    for (const extra of [{ photoKinds: false }, { hasSource: false }]) {
      photos.mockResolvedValue({ 2: thumb, 3: thumb })
      await openFile(named(['', '', 'Кроссовки', 'Кеды'], extra))
      await photosShown()
      expect(mainLabel()).toBe('Вписать наименование · 2')
      expect(within(headActions()).queryByRole('button', { name: 'Поставить наименования' })).toBeNull()
      cleanup()
    }
  })

  it('наименования стоят, правило не применено — «Заполнить по правилу»: applyRules; ответ с вопросом правила — «Ответить на 1», ответили — SEND', async () => {
    vi.mocked(markingApi.applyRules).mockResolvedValue(withDocument(named(FULL), [rule('Д-1'), rule('Д-1'), rule('Д-1'), cell('', '', 'ask')]))
    const { user } = await openFile(named(FULL, { rulesApplied: false }))
    expect(mainLabel()).toBe('Заполнить по правилу')

    await user.click(mainButton() as HTMLElement)

    expect(markingApi.applyRules).toHaveBeenCalledWith(12)
    await waitFor(() => expect(mainLabel()).toBe('Ответить на 1'))
    expect(tableCell(2, 'Документ')).toBe('Д-1')
    expect(sendButton()).toBeNull()
  })

  it('«Заполнить по правилу»: ответ без вопросов правила — «Отправить на получение маркировки»', async () => {
    vi.mocked(markingApi.applyRules).mockResolvedValue(withDocument(named(FULL), [rule('Д-1'), rule('Д-1'), rule('Д-2'), rule('Д-2')]))
    const { user } = await openFile(named(FULL, { rulesApplied: false }))

    await user.click(within(headActions()).getByRole('button', { name: 'Заполнить по правилу' }))

    await waitFor(() => expect(mainButton()).toBe(sendButton()))
    expect(pathStates()).toBe('Вопросы: пройдено · Проверка: пройдено · Наименование: пройдено · По правилу: пройдено')
  })

  it('пока идёт «Заполнить по правилу» — правки таблицы не принимаются', async () => {
    let finish: (value: MarkingFile) => void = () => undefined
    vi.mocked(markingApi.applyRules).mockReturnValue(new Promise((resolve) => { finish = resolve }))
    const { user } = await openFile(named(FULL, { rulesApplied: false }))

    await user.click(mainButton() as HTMLElement)
    expect(within(headActions()).getByRole('button', { name: 'Заполняем…' })).toBeTruthy()
    await user.click(cellButton('Размеры', 2))
    await user.keyboard('{Delete}')

    expect(tableCell(2, 'Размеры')).toBe('36-40')
    expect(saveFile).not.toHaveBeenCalled()
    await act(async () => finish(named(FULL)))
    expect(mainButton()).toBe(sendButton())
  })

  it('ошибка «Заполнить по правилу» — сообщение сервера на странице, главная остаётся «Заполнить по правилу»', async () => {
    vi.mocked(markingApi.applyRules).mockRejectedValue(new Error('Впишите наименование: пустых строк — 2'))
    const { user } = await openFile(named(FULL, { rulesApplied: false }))

    await user.click(mainButton() as HTMLElement)

    expect((await screen.findByRole('alert')).textContent).toBe('Впишите наименование: пустых строк — 2')
    expect(mainLabel()).toBe('Заполнить по правилу')
    expect((mainButton() as HTMLButtonElement).disabled).toBe(false)
  })

  describe('состояния пути сотрудника', () => {
    it('проверка не пройдена — «Наименование» и «По правилу» впереди, главная «Проверить»', async () => {
      await openFile(named(['', '', 'Кроссовки', 'Кеды'], { check: null, rulesApplied: false }))

      expect(pathStates()).toBe('Вопросы: пройдено · Проверка: текущий шаг · Наименование: впереди · По правилу: впереди')
      expect(mainLabel()).toBe('Проверить')
    })

    it('пустые наименования (правило применено) — «Наименование» текущий, «По правилу» впереди', async () => {
      await openFile(named(['', 'Сапоги', 'Кроссовки', 'Кеды']))

      expect(pathStates()).toBe('Вопросы: пройдено · Проверка: пройдено · Наименование: текущий шаг · По правилу: впереди')
    })

    it('наименования стоят, правило не применено — «Наименование» пройдено, текущий «По правилу», как и главная кнопка', async () => {
      await openFile(named(FULL, { rulesApplied: false }))

      expect(pathStates()).toBe('Вопросы: пройдено · Проверка: пройдено · Наименование: пройдено · По правилу: текущий шаг')
      expect(pathNow()).toBe('По правилу · шаг 4 из 4')
      expect(mainLabel()).toBe('Заполнить по правилу')
    })

    it('правило применено, остался вопрос правила — «Вопросы» и «Наименование» пройдены, «По правилу» текущий', async () => {
      await openFile(withDocument(named(FULL), [rule('Д-1'), rule('Д-1'), rule('Д-1'), cell('', '', 'ask')]))

      expect(pathStates()).toBe('Вопросы: пройдено · Проверка: пройдено · Наименование: пройдено · По правилу: текущий шаг')
      // Вопросы правила остались — «Вопросы» с галочкой, но ведёт к ним.
      expect([pathStop('Вопросы').tagName, pathStop('Проверка').tagName]).toEqual(['BUTTON', 'SPAN'])
      expect(mainLabel()).toBe('Ответить на 1')
    })

    it('всё готово — все остановки пройдены, главная «Отправить на получение маркировки»', async () => {
      await openFile(withDocument(named(FULL), [rule('Д-1'), rule('Д-1'), rule('Д-1'), rule('Д-1')]))

      expect(pathStates()).toBe('Вопросы: пройдено · Проверка: пройдено · Наименование: пройдено · По правилу: пройдено')
      expect(mainButton()).toBe(sendButton())
    })
  })

  it.each([['клиент', client], ['поставщик', { ...client, role: 'supplier' } as User]])('%s: путь из трёх остановок, новых кнопок нет, photoNames и applyRules не вызываются', async (_, actor) => {
    photos.mockResolvedValue({ 2: thumb, 3: thumb })
    const { user } = await openFile(named(['', '', 'Кроссовки', 'Кеды'], { rulesApplied: false }), actor)
    await photosShown()

    expect(pathStates()).toBe('Вопросы: пройдено · Проверка: пройдено · На модерацию: текущий шаг')
    expect(mainLabel()).toBe('Отправить на модерацию')
    noNewButtons()
    await user.click(mainButton() as HTMLElement)
    expect(submitFile).toHaveBeenCalledWith(12)
    expect(markingApi.photoNames).not.toHaveBeenCalled()
    expect(markingApi.applyRules).not.toHaveBeenCalled()
  })

  it('проверка не чистая — новых кнопок нет: вопросы сайта — «Ответить на N», замечания — главной нет, проверки не было — «Проверить»', async () => {
    photos.mockResolvedValue({ 2: thumb })
    await openFile(named(['', '', '', ''], { rulesApplied: false, check: clean }, sample({ check: clean, rulesApplied: false })))
    await photosShown()
    expect(mainLabel()).toBe('Ответить на 3')
    noNewButtons()
    cleanup()

    photos.mockResolvedValue({ 2: thumb })
    await openFile(named(['', '', '', ''], { rulesApplied: false, check: { ...clean, remarks: [{ rows: [5], field: 'upper', text: 'Не из списка' }] } }))
    await photosShown()
    expect(mainButton()).toBeNull()
    noNewButtons()
    cleanup()

    photos.mockResolvedValue({ 2: thumb })
    await openFile(named(['', '', '', ''], { rulesApplied: false, check: { ...clean, stale: true } }))
    await photosShown()
    expect(mainLabel()).toBe('Проверить')
    noNewButtons()
  })

  describe('«Скопировать для сайта»', () => {
    const COPY = 'Скопировать для сайта'
    const copyButton = () => within(headActions()).queryByRole('button', { name: COPY }) as HTMLButtonElement | null
    // Все этапы пройдены: наименования стоят, правило применено, «Документ» и «Производитель» из правила, вопросов нет.
    function done(extra: Partial<MarkingFile> = {}): MarkingFile {
      const data = withDocument(named(FULL, extra), Array.from({ length: 4 }, () => rule('Декларация ЕАЭС N RU Д-CN.РА01.В.12345/24, 11.01.2025 – 10.01.2028')))
      data.fields = [...data.fields, { key: 'producer', title: 'Производитель', rule: true }]
      data.rows.forEach((row) => { row.cells.producer = rule('Wenzhou Shoes Co., Ltd') })
      data.producers = [{ name: 'Wenzhou Shoes Co., Ltd', taxId: '91330300MA2', address: 'Китай, Вэньчжоу' }]
      return data
    }
    const DOC = 'ЕАЭС N RU Д-CN.РА01.В.12345/24, 11.01.2025 – 10.01.2028'
    const TAIL = `${DOC}\tWenzhou Shoes Co., Ltd\t91330300MA2\tКитай, Вэньчжоу\r\n`
    // Вся таблица done(): заголовки, строки 2–5 (верх строк 2–3 и пол строк 3–4 пустые).
    const COPIED =
      'Наименование\tТорговая марка\tМатериал верха\tПол\tРазмеры\tДокумент соответствия\tПроизводитель\tНалоговый номер производителя\tЮридический адрес производителя\r\n' +
      `Ботинки\tNike\t\tМужской\t36-40\t${TAIL}` +
      `Сапоги\tNike\t\t\t36--41\t${TAIL}` +
      `Кроссовки\tNike\tИскусственная кожа\t\t40\t${TAIL}` +
      `Кеды\tAdidas\tиск. кожа\tЖенский\t38\t${TAIL}`
    function stubClipboard(writeText: (text: string) => Promise<void>) {
      // userEvent.setup ставит свою заглушку буфера — подменяем после него.
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    }
    // Плашка-инструкция (role status) по заголовку «Скопировано строк: …»; нет — null.
    const copyHelp = () => screen.queryByText(/^Скопировано строк/)?.closest<HTMLElement>('[role="status"]') ?? null
    // Сколько раз вызван каждый метод API — копирование на сервер ничего не шлёт.
    const apiCalls = () => Object.values(markingApi).map((fn) => vi.mocked(fn).mock.calls.length)

    it('все этапы пройдены — кнопка перед «Отправить на получение маркировки»; щелчок кладёт в буфер всю таблицу, плашка с инструкцией, запросов нет', async () => {
      const { user } = await openFile(done())
      const writeText = vi.fn().mockResolvedValue(undefined)
      stubClipboard(writeText)

      const buttons = within(headActions()).getAllByRole('button').filter((button) => !button.classList.contains('icon-button'))
      expect(buttons).toEqual([copyButton(), sendButton()])
      expect(copyButton()?.textContent).toBe(COPY)
      expect(mainButton()).toBe(sendButton())
      expect(copyButton()?.disabled).toBe(false)
      expect(peekMore(() => queryMoreItem(COPY))).toBeNull()
      const before = apiCalls()

      await user.click(copyButton() as HTMLElement)

      expect(writeText).toHaveBeenCalledTimes(1)
      expect(writeText).toHaveBeenCalledWith(COPIED)
      expect(await screen.findByText('Скопировано строк: 4. Как вставить на m-ark.asia:')).toBeTruthy()
      const help = copyHelp() as HTMLElement
      const list = within(help).getByRole('list')
      expect(list.tagName).toBe('OL')
      expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
        'Откройте «Маркировки» → «Заказы на маркировку», вкладка «Черновик».',
        'Щёлкните по строке, с которой начать. Ничего не выбрано — вставка начнётся с первого черновика.',
        'Нажмите Ctrl+V.',
      ])
      expect(within(help).getByText(/^Столбцы сайт находит по заголовкам\./).textContent).toContain('Клиента и фото укажите на сайте.')
      expect(screen.queryByRole('alert')).toBeNull()
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)) })
      expect(apiCalls()).toEqual(before)
    })

    it('у заказа есть клиент — он первым столбцом буфера в каждой строке; в инструкции на сайте указать только фото', async () => {
      const { user } = await openFile(done({ clientId: 9, clientName: 'L044' }))
      const writeText = vi.fn().mockResolvedValue(undefined)
      stubClipboard(writeText)

      await user.click(copyButton() as HTMLElement)

      expect(writeText).toHaveBeenCalledWith(COPIED.split('\r\n').map((line, at) => !line ? line : `${at === 0 ? 'Клиент' : 'L044'}\t${line}`).join('\r\n'))
      const hint = (await screen.findByText(/^Столбцы сайт находит по заголовкам\./)).textContent
      expect(hint).toContain('сам. Фото укажите на сайте.')
    })

    it('импортер-владелец и модератор — кнопка есть', async () => {
      const importer: User = { ...admin, id: 8, role: 'importer' }
      const moderator: User = { ...admin, id: 10, role: 'moderator' }
      await openFile(done({ createdBy: importer.id }), importer)
      expect(copyButton()).toBeTruthy()
      cleanup()

      await openFile(done(), moderator)
      expect(copyButton()).toBeTruthy()
    })

    it('кнопки нет: у клиента, при вопросах сайта, без проверки, при замечаниях, устаревшей проверке, пустых наименованиях, до «Заполнить по правилу», при вопросах правила', async () => {
      const remark: MarkingRemark = { rows: [5], field: 'upper', text: 'Не из списка' }
      const siteAsks = done()
      siteAsks.rows[1].cells.gender = cell('', '', 'ask')
      const emptyName = done()
      emptyName.rows[1].cells.name = cell('', '', 'ok')
      const ruleAsk = done()
      ruleAsk.rows[3].cells.document = cell('', '', 'ask')
      const cases: [string, MarkingFile, User][] = [
        ['клиент', done(), client],
        ['вопросы сайта', siteAsks, admin],
        ['проверки не было', done({ check: null }), admin],
        ['замечания', done({ check: { ...clean, remarks: [remark] } }), admin],
        ['проверка устарела', done({ check: { ...clean, stale: true } }), admin],
        ['пустое наименование', emptyName, admin],
        ['правило не применено', done({ rulesApplied: false }), admin],
        ['вопрос правила', ruleAsk, admin],
      ]
      for (const [name, data, actor] of cases) {
        await openFile(data, actor)
        expect([name, copyButton()]).toEqual([name, null])
        expect([name, peekMore(() => screen.queryByRole('menuitem', { name: new RegExp(COPY) }))]).toEqual([name, null])
        cleanup()
      }
    })

    it('«Закрыть инструкцию» закрывает плашку; повторное копирование показывает снова; правка ячейки и новая таблица от сервера снимают', async () => {
      const { user } = await openFile(done({ sheets: ['Лист1', 'Лист2'] }))
      stubClipboard(vi.fn().mockResolvedValue(undefined))
      await user.click(copyButton() as HTMLElement)
      await screen.findByText(/^Скопировано строк: 4/)

      await user.click(within(copyHelp() as HTMLElement).getByRole('button', { name: 'Закрыть инструкцию' }))

      expect(copyHelp()).toBeNull()
      expect(screen.queryByRole('button', { name: 'Закрыть инструкцию' })).toBeNull()

      await user.click(copyButton() as HTMLElement)
      expect(await screen.findByText('Скопировано строк: 4. Как вставить на m-ark.asia:')).toBeTruthy()

      await chooseOne(user, 'Пол', 3, 'Женский')
      expect(tableCell(3, 'Пол')).toBe('Женский')
      expect(copyHelp()).toBeNull()
      cleanup()

      const second = await openFile(done({ sheets: ['Лист1', 'Лист2'] }))
      stubClipboard(vi.fn().mockResolvedValue(undefined))
      await second.user.click(copyButton() as HTMLElement)
      await screen.findByText(/^Скопировано строк: 4/)
      changeSheet.mockResolvedValue(done({ sheets: ['Лист1', 'Лист2'], sheet: 'Лист2' }))

      await second.user.selectOptions(screen.getByRole('combobox', { name: 'Лист' }), 'Лист2')

      await waitFor(() => expect(sheetSelectValue()).toBe('Лист2'))
      expect(copyHelp()).toBeNull()
    })

    it('буфер недоступен — «Не удалось скопировать: …», плашки нет', async () => {
      const { user } = await openFile(done())
      stubClipboard(vi.fn().mockRejectedValue(new Error('нет доступа')))

      await user.click(copyButton() as HTMLElement)

      expect((await screen.findByRole('alert')).textContent).toBe('Не удалось скопировать: нет доступа')
      expect(copyHelp()).toBeNull()
      expect(screen.queryByText(/Скопировано строк/)).toBeNull()
    })

    it('фильтр строк и фильтр столбца не сужают копию: в буфер уходит вся таблица', async () => {
      const { user } = await openFile(done())
      const writeText = vi.fn().mockResolvedValue(undefined)
      stubClipboard(writeText)

      await pickFilter(user, 'ИИ')
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 2 в файле'])
      await user.click(copyButton() as HTMLElement)
      expect(writeText).toHaveBeenLastCalledWith(COPIED)
      expect(await screen.findByText('Скопировано строк: 4. Как вставить на m-ark.asia:')).toBeTruthy()

      await pickFilter(user, 'Все')
      await openFilter(user, 'Торговая марка')
      await user.click(valueBox('«Nike»'))
      await user.click(showButton())
      expect(visibleRows().map(([title]) => title)).toEqual(['Строка 5 в файле'])
      await user.click(copyButton() as HTMLElement)
      expect(writeText).toHaveBeenCalledTimes(2)
      expect(writeText).toHaveBeenLastCalledWith(COPIED)
    })

    // Подсказка недоступной кнопки; нет — null.
    const copyTip = () => copyButton()?.getAttribute('data-tip') ?? null
    const WAIT_TIP = 'Дождитесь сохранения правок'

    it('правка ячейки — до ответа сохранения кнопка недоступна («Дождитесь сохранения правок»), щелчок буфер не трогает; после ответа в буфер уходит пересчитанное сервером', async () => {
      const { user } = await openFile(done())
      const writeText = vi.fn().mockResolvedValue(undefined)
      stubClipboard(writeText)
      // Сервер пересчитал «Производителя» (другой завод, реквизитов в правиле нет); проверка не устарела.
      const reply = deferred()
      saveFile.mockImplementation(async (_id, _sheet, rows) => {
        await reply.promise
        return { rows: rows.map((row) => ({ ...row, cells: { ...row.cells, producer: rule('Ningbo Shoes Co.') } })), stale: false }
      })

      await chooseOne(user, 'Пол', 3, 'Женский')

      expect(copyButton()?.disabled).toBe(true)
      expect(copyTip()).toBe(WAIT_TIP)
      await user.click(copyButton() as HTMLElement)
      expect(writeText).not.toHaveBeenCalled()
      // Запрос ушёл, ответа нет — всё ещё недоступна.
      await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1), { timeout: 2000 })
      expect(copyButton()?.disabled).toBe(true)
      expect(copyTip()).toBe(WAIT_TIP)

      await act(async () => reply.resolve())

      expect(copyButton()?.disabled).toBe(false)
      expect(copyTip()).toBeNull()
      await user.click(copyButton() as HTMLElement)
      const tail = `${DOC}\tNingbo Shoes Co.\t\t\r\n`
      expect(writeText).toHaveBeenCalledTimes(1)
      expect(writeText).toHaveBeenCalledWith(
        'Наименование\tТорговая марка\tМатериал верха\tПол\tРазмеры\tДокумент соответствия\tПроизводитель\tНалоговый номер производителя\tЮридический адрес производителя\r\n' +
        `Ботинки\tNike\t\tМужской\t36-40\t${tail}` +
        `Сапоги\tNike\t\tЖенский\t36--41\t${tail}` +
        `Кроссовки\tNike\tИскусственная кожа\t\t40\t${tail}` +
        `Кеды\tAdidas\tиск. кожа\tЖенский\t38\t${tail}`)
      expect(await screen.findByText('Скопировано строк: 4. Как вставить на m-ark.asia:')).toBeTruthy()
    })

    it('сохранение не удалось — кнопка недоступна и после ошибки; «Повторить» сохранил — снова доступна', async () => {
      const { user } = await openFile(done())
      const writeText = vi.fn().mockResolvedValue(undefined)
      stubClipboard(writeText)
      saveFile.mockRejectedValueOnce(new Error('сеть недоступна'))

      await chooseOne(user, 'Пол', 3, 'Женский')

      expect(await screen.findByText('Не сохранено: сеть недоступна', undefined, { timeout: 2000 })).toBeTruthy()
      expect(copyButton()?.disabled).toBe(true)
      expect(copyTip()).toBe(WAIT_TIP)
      await user.click(copyButton() as HTMLElement)
      expect(writeText).not.toHaveBeenCalled()
      expect(copyHelp()).toBeNull()

      await user.click(screen.getByRole('button', { name: 'Повторить' }))

      await waitFor(() => expect(copyButton()?.disabled).toBe(false))
      expect(saveFile).toHaveBeenCalledTimes(2)
      expect(screen.queryByText(/Не сохранено/)).toBeNull()
      expect(copyTip()).toBeNull()
      await user.click(copyButton() as HTMLElement)
      expect(writeText).toHaveBeenCalledTimes(1)
      expect(writeText.mock.calls[0][0]).toContain('Сапоги\tNike\t\tЖенский\t36--41\t')
    })
  })
})

describe('MarkingPage: выбор и удаление строк', () => {
  // Файл открывается на настоящих таймерах, дальше — фальшивые setTimeout и только синхронные события (как в «сохранение на сервер»).
  function fakeTimers() { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) }
  afterEach(() => vi.useRealTimers())
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const settle = () => act(async () => undefined)

  const rowBox = (n: number) => screen.getByRole('checkbox', { name: `Выбрать строку ${n}` }) as HTMLInputElement
  const headBox = () => screen.getByRole('checkbox', { name: 'Выбрать все показанные строки' }) as HTMLInputElement
  const pickBar = () => screen.queryByRole('group', { name: 'Выбранные строки' })
  const pickText = () => pickBar()?.querySelector('span')?.textContent ?? null
  const deleteButton = () => within(pickBar() as HTMLElement).getByRole('button', { name: 'Удалить' }) as HTMLButtonElement
  // Корзина в строке N таблицы (последний столбец).
  const rowTrash = (n: number) => screen.getByRole('button', { name: `Удалить строку ${n}` }) as HTMLButtonElement
  const sentRows = (call: number) => saveFile.mock.calls[call][2].map((row) => row.sourceRow)
  const shownSourceRows = () => visibleRows().map(([title]) => title)
  const ctrlZ = () => fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true })
  const clean = { checked: 3, ai: { used: [], error: '' } }

  it('галочки — у каждой строки и в шапке; клиенту с отправленным заказом (только чтение) их нет', async () => {
    await openFile()
    expect([1, 2, 3, 4].map((n) => rowBox(n).checked)).toEqual([false, false, false, false])
    expect(headBox().checked).toBe(false)
    expect(pickBar()).toBeNull()
    // Номер строки остаётся текстом ячейки «№».
    expect(visibleRows().map(([, no]) => no)).toEqual(['1', '2', '3', '4'])
    cleanup()

    const client: User = { ...admin, id: 9, role: 'client' }
    await openFile(answered({ sent: true, check: { ...clean, remarks: [] } }), client)
    expect(within(grid()).queryAllByRole('checkbox')).toEqual([])
    expect(pickBar()).toBeNull()
  })

  it('отмеченная строка — в шапке «Выбрано: 1 строка» вместо главной кнопки этапа (панели внизу нет, путь файла на месте), галочка шапки частичная; «Снять выбор» возвращает шапку', async () => {
    await openFile()
    const stageButton = mainButton()?.textContent
    expect(stageButton).toBeTruthy()

    fireEvent.click(rowBox(2))

    // «Выбрано» — среди действий шапки, а не панелью поверх таблицы; путь файла на месте. Главная кнопка этапа — про весь
    // заказ: рядом с «Выбрано» её нет.
    expect(headActions().contains(pickBar())).toBe(true)
    expect(document.querySelector('.mk-pick-bar')).toBeNull()
    expect(within(headActions()).queryAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).not.toContain(stageButton)
    expect(path()).toBeTruthy()
    expect(path().contains(pickBar())).toBe(false)
    expect(screen.queryByRole('group', { name: 'Активная ячейка' })).toBeNull()
    expect(rowBox(2).checked).toBe(true)
    expect(tableRow(3).classList.contains('mk-picked')).toBe(true)
    expect(tableRow(2).classList.contains('mk-picked')).toBe(false)
    expect(pickText()).toBe('Выбрано: 1 строка')
    expect(deleteButton().disabled).toBe(false)
    expect(headBox().checked).toBe(false)
    expect(headBox().indeterminate).toBe(true)

    fireEvent.click(within(pickBar() as HTMLElement).getByRole('button', { name: 'Снять выбор' }))

    expect(pickBar()).toBeNull()
    // Плашки с крестиком больше нет — фокус на галочке шапки таблицы.
    expect(document.activeElement).toBe(headBox())
    expect(mainButton()?.textContent).toBe(stageButton)
    expect(path()).toBeTruthy()
    expect(rowBox(2).checked).toBe(false)
    expect(tableRow(3).classList.contains('mk-picked')).toBe(false)
    expect(headBox().indeterminate).toBe(false)
    expect(headBox().checked).toBe(false)
  })

  it('двойной щелчок по «Снять выбор»: второй щелчок не нажимает главную кнопку этапа, вставшую на место плашки; следующий обычный — нажимает', async () => {
    await openFile(answered({ check: { ...clean, remarks: [] } }))
    expect(mainButton()).toBe(sendButton())
    fireEvent.click(rowBox(2))
    expect(sendButton()).toBeNull()

    fireEvent.click(within(pickBar() as HTMLElement).getByRole('button', { name: 'Снять выбор' }), { detail: 1 })
    fireEvent.click(sendButton() as HTMLButtonElement, { detail: 2 })
    await settle()
    expect(setStages).not.toHaveBeenCalled()

    setStages.mockReturnValue(new Promise(() => undefined))
    fireEvent.click(sendButton() as HTMLButtonElement, { detail: 1 })
    await waitFor(() => expect(setStages.mock.calls).toEqual([[12, { all: true, stage: 'received' }]]))
  })

  it('строку отметили, пока идёт проверка, — «Проверяем…» остаётся в шапке рядом с «Выбрано»', async () => {
    checkFile.mockReturnValue(new Promise(() => undefined))
    const { user } = await openFile(answered())
    await user.click(within(headActions()).getByRole('button', { name: 'Проверить' }))

    fireEvent.click(rowBox(2))

    expect(pickText()).toBe('Выбрано: 1 строка')
    expect(within(headActions()).getByRole('button', { name: 'Проверяем…' })).toBeTruthy()
  })

  it('повторный щелчок по галочке строки снимает отметку', async () => {
    await openFile()
    fireEvent.click(rowBox(1))
    fireEvent.click(rowBox(1))
    expect(rowBox(1).checked).toBe(false)
    expect(pickBar()).toBeNull()
  })

  it('галочка шапки отмечает все строки — «Удалить» недоступна с подсказкой; повторный щелчок снимает все', async () => {
    await openFile()

    fireEvent.click(headBox())

    expect([1, 2, 3, 4].map((n) => rowBox(n).checked)).toEqual([true, true, true, true])
    expect(headBox().checked).toBe(true)
    expect(headBox().indeterminate).toBe(false)
    expect(pickText()).toBe('Выбрано: 4 строки')
    expect(deleteButton().disabled).toBe(true)
    expect(deleteButton().getAttribute('data-tip')).toBe('В заказе должна остаться хотя бы одна строка')

    fireEvent.click(headBox())

    expect([1, 2, 3, 4].map((n) => rowBox(n).checked)).toEqual([false, false, false, false])
    expect(pickBar()).toBeNull()
  })

  it('«Удалить» → подтверждение «Удалить строк: 2?» → строк нет в таблице, одно сохранение без них, выбор снят', async () => {
    await openFile()
    fakeTimers()
    fireEvent.click(rowBox(1))
    fireEvent.click(rowBox(3))
    expect(deleteButton().getAttribute('data-tip')).toBeNull()

    fireEvent.click(deleteButton())
    await settle()

    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(confirmSpy).toHaveBeenCalledWith('Удалить строк: 2?')
    // Строки 2 и 4 файла ушли, оставшиеся пронумерованы заново.
    expect(visibleRows()).toEqual([['Строка 3 в файле', '1'], ['Строка 5 в файле', '2']])
    expect(pickBar()).toBeNull()
    expect([1, 2].map((n) => rowBox(n).checked)).toEqual([false, false])
    expect(headBox().indeterminate).toBe(false)
    expect(saveFile).not.toHaveBeenCalled()

    await tick(800)

    expect(saveFile).toHaveBeenCalledTimes(1)
    expect(saveFile.mock.calls[0][0]).toBe(12)
    expect(saveFile.mock.calls[0][1]).toBe('Лист1')
    expect(sentRows(0)).toEqual([3, 5])
    // Проверки нет — замечаний не шлём.
    expect(saveFile.mock.calls[0][3]).toBeUndefined()
  })

  it('отказ в подтверждении — строки на месте, выбор остаётся, сохранения нет', async () => {
    await openFile()
    fakeTimers()
    confirmSpy.mockReturnValue(false)
    fireEvent.click(rowBox(1))
    fireEvent.click(rowBox(3))

    fireEvent.click(deleteButton())
    await settle()
    await tick(900)

    expect(confirmSpy).toHaveBeenCalledWith('Удалить строк: 2?')
    expect(shownSourceRows()).toEqual(['Строка 2 в файле', 'Строка 3 в файле', 'Строка 4 в файле', 'Строка 5 в файле'])
    expect(pickText()).toBe('Выбрано: 2 строки')
    expect(saveFile).not.toHaveBeenCalled()
  })

  it('замечания проверки: замечание удалённой строки уходит, у замечания по двум строкам остаётся одна; список — в том же сохранении', async () => {
    const remarks: MarkingRemark[] = [
      { rows: [3], field: 'gender', text: 'Пол не указан' },
      { rows: [3, 5], field: 'upper', text: 'Не из списка' },
      { rows: [4], field: 'sizes', text: 'Проверьте размеры' },
    ]
    await openFile(answered({ check: { ...clean, remarks } }))
    fakeTimers()
    fireEvent.click(rowBox(2))

    fireEvent.click(deleteButton())
    await settle()
    await tick(800)

    expect(confirmSpy).toHaveBeenCalledWith('Удалить строк: 1?')
    expect(saveFile).toHaveBeenCalledTimes(1)
    expect(sentRows(0)).toEqual([2, 4, 5])
    expect(saveFile.mock.calls[0][3]).toEqual([
      { rows: [5], field: 'upper', text: 'Не из списка' },
      { rows: [4], field: 'sizes', text: 'Проверьте размеры' },
    ])
  })

  it('Ctrl+Z после удаления возвращает строки и замечания; следующее сохранение — полный состав', async () => {
    const remarks: MarkingRemark[] = [{ rows: [3, 5], field: 'upper', text: 'Не из списка' }]
    await openFile(answered({ check: { ...clean, remarks } }))
    fakeTimers()
    fireEvent.click(rowBox(2))
    fireEvent.click(rowBox(4))
    fireEvent.click(deleteButton())
    await settle()
    await tick(800)
    expect(sentRows(0)).toEqual([2, 4])
    expect(saveFile.mock.calls[0][3]).toEqual([])

    ctrlZ()
    await tick(800)

    expect(visibleRows()).toEqual([['Строка 2 в файле', '1'], ['Строка 3 в файле', '2'], ['Строка 4 в файле', '3'], ['Строка 5 в файле', '4']])
    expect(tableCell(3, 'Размеры')).toBe('36--41')
    expect(saveFile).toHaveBeenCalledTimes(2)
    expect(sentRows(1)).toEqual([2, 3, 4, 5])
    expect(saveFile.mock.calls[1][3]).toEqual(remarks)
    // Вернувшиеся строки не отмечены.
    expect([1, 2, 3, 4].map((n) => rowBox(n).checked)).toEqual([false, false, false, false])
  })

  it('«Отменить правку» после удаления возвращает строки', async () => {
    await openFile()
    fakeTimers()
    fireEvent.click(rowBox(4))
    fireEvent.click(deleteButton())
    await settle()
    expect(shownSourceRows()).toEqual(['Строка 2 в файле', 'Строка 3 в файле', 'Строка 4 в файле'])

    fireEvent.click(screen.getByRole('button', { name: 'Отменить правку' }))
    await tick(800)

    expect(shownSourceRows()).toEqual(['Строка 2 в файле', 'Строка 3 в файле', 'Строка 4 в файле', 'Строка 5 в файле'])
    expect(saveFile).toHaveBeenCalledTimes(1)
    expect(sentRows(0)).toEqual([2, 3, 4, 5])
  })

  it('корзина у каждой строки без кодов — в «Операциях» (последний столбец), иконкой без подписи, вне Tab; клиенту с отправленным заказом её нет', async () => {
    await openFile()
    const last = (sourceRow: number) => [...tableRow(sourceRow).cells].at(-1) as HTMLTableCellElement
    expect([2, 3, 4, 5].map((row) => last(row).className)).toEqual(['mk-ops', 'mk-ops', 'mk-ops', 'mk-ops'])
    expect(within(last(3)).getByRole('button')).toBe(rowTrash(2))
    expect(rowTrash(2).textContent).toBe('')
    expect(rowTrash(2).tabIndex).toBe(-1)
    expect(rowTrash(2).disabled).toBe(false)
    expect(headerTitles().at(-1)).toBe('Операции')
    cleanup()

    const client: User = { ...admin, id: 9, role: 'client' }
    await openFile(answered({ sent: true, check: { ...clean, remarks: [] } }), client)
    expect(screen.queryByRole('button', { name: /^Удалить строку/ })).toBeNull()
    expect(headerTitles().at(-1)).toBe('Операции')
  })

  it('корзина → «Удалить строку N?» → строки нет, одно сохранение без неё; другие отмеченные остаются; щелчок не выделяет ячейку', async () => {
    await openFile()
    fakeTimers()
    fireEvent.click(rowBox(3))

    fireEvent.click(rowTrash(2))
    await settle()

    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(confirmSpy).toHaveBeenCalledWith('Удалить строку 2?')
    expect(visibleRows()).toEqual([['Строка 2 в файле', '1'], ['Строка 4 в файле', '2'], ['Строка 5 в файле', '3']])
    expect(pickText()).toBe('Выбрано: 1 строка')
    expect(rowBox(2).checked).toBe(true)
    expect(selected()).toEqual([])

    await tick(800)

    expect(saveFile).toHaveBeenCalledTimes(1)
    expect(sentRows(0)).toEqual([2, 4, 5])
    expect(saveFile.mock.calls[0][3]).toBeUndefined()
  })

  it('корзина: отказ в подтверждении — строка на месте, сохранения нет', async () => {
    await openFile()
    fakeTimers()
    confirmSpy.mockReturnValue(false)

    fireEvent.click(rowTrash(1))
    await settle()
    await tick(900)

    expect(confirmSpy).toHaveBeenCalledWith('Удалить строку 1?')
    expect(shownSourceRows()).toEqual(['Строка 2 в файле', 'Строка 3 в файле', 'Строка 4 в файле', 'Строка 5 в файле'])
    expect(saveFile).not.toHaveBeenCalled()
  })

  it('корзина: замечания удалённой строки уходят в том же сохранении; Ctrl+Z возвращает строку и замечания', async () => {
    const remarks: MarkingRemark[] = [{ rows: [3, 5], field: 'upper', text: 'Не из списка' }, { rows: [3], field: 'gender', text: 'Пол не указан' }]
    await openFile(answered({ check: { ...clean, remarks } }))
    fakeTimers()

    fireEvent.click(rowTrash(2))
    await settle()
    await tick(800)

    expect(sentRows(0)).toEqual([2, 4, 5])
    expect(saveFile.mock.calls[0][3]).toEqual([{ rows: [5], field: 'upper', text: 'Не из списка' }])

    ctrlZ()
    await tick(800)

    expect(shownSourceRows()).toEqual(['Строка 2 в файле', 'Строка 3 в файле', 'Строка 4 в файле', 'Строка 5 в файле'])
    expect(saveFile).toHaveBeenCalledTimes(2)
    expect(sentRows(1)).toEqual([2, 3, 4, 5])
    expect(saveFile.mock.calls[1][3]).toEqual(remarks)
  })

  it('единственная строка заказа — корзина недоступна с подсказкой', async () => {
    const one = sample()
    await openFile({ ...one, rows: one.rows.slice(0, 1) })

    expect(rowTrash(1).disabled).toBe(true)
    expect(rowTrash(1).getAttribute('data-tip')).toBe('В заказе должна остаться хотя бы одна строка')
    fireEvent.click(rowTrash(1))
    expect(confirmSpy).not.toHaveBeenCalled()
  })

  it('фильтр «С вопросами»: спрятанная отмеченная строка в действия не идёт, но шапка говорит о ней; галочка шапки отмечает только показанные; удаляются только они', async () => {
    const { user } = await openFile()
    const stageButton = mainButton()?.textContent
    fireEvent.click(rowBox(4))
    expect(pickText()).toBe('Выбрано: 1 строка')

    await pickFilter(user, 'С вопросами')

    // Строка 5 файла (без вопросов) спрятана: кнопок для неё нет, галочка шапки не частичная. Но шапка не становится «про
    // весь заказ» молча — отметка названа, главной кнопки этапа нет, пока её не снимут.
    expect(shownSourceRows()).toEqual(['Строка 2 в файле', 'Строка 3 в файле', 'Строка 4 в файле'])
    expect(pickText()).toBe('Выбранные строки скрыты: 1')
    expect(within(pickBar() as HTMLElement).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['Снять выбор'])
    expect(within(headActions()).queryAllByRole('button').map((button) => button.textContent)).not.toContain(stageButton)
    expect(headBox().indeterminate).toBe(false)

    fakeTimers()
    fireEvent.click(headBox())

    expect(headBox().checked).toBe(true)
    expect(pickText()).toBe('Выбрано: 3 строки, ещё 1 скрыто')
    // Показаны не все строки заказа — удалять можно.
    expect(deleteButton().disabled).toBe(false)

    fireEvent.click(deleteButton())
    await settle()
    await tick(800)

    expect(confirmSpy).toHaveBeenCalledWith('Удалить строк: 3?')
    expect(saveFile).toHaveBeenCalledTimes(1)
    expect(sentRows(0)).toEqual([5])
  })

  it('удалённые строки с вопросами — не ответы: «Сделано» не растёт; Ctrl+Z возвращает прежний счёт', async () => {
    await openFile()
    const progress = () => document.querySelector('.mk-side-progress p')?.textContent ?? ''
    const before = progress()
    expect(before).toMatch(/^Сделано 0 из [1-9]/)

    // Строки 2–4 файла — все с вопросами; остаётся строка 5 без вопросов.
    fakeTimers()
    for (const n of [1, 2, 3]) fireEvent.click(rowBox(n))
    fireEvent.click(deleteButton())
    await settle()

    expect(shownSourceRows()).toEqual(['Строка 5 в файле'])
    expect(progress()).not.toMatch(/^Сделано [1-9]/)

    ctrlZ()
    await settle()

    expect(progress()).toBe(before)
  })
})

describe('MarkingPage: у строки уже есть коды (locked)', () => {
  // Строка 2 файла (1 в таблице) — с кодами, строка 3 — без; количества сходятся, вопросов нет.
  const coded = (extra: Partial<MarkingFile> = {}): MarkingFile => {
    const data = counts()
    for (const row of data.rows) for (const value of Object.values(row.cells)) if (value.status === 'ask') value.status = 'ok'
    data.rows[0] = { ...data.rows[0], stage: 'received', marks: 60, locked: true }
    return { ...data, ...extra }
  }
  const NOTE = 'оды уже выданы, поэтому строка не меняется. Сначала снимите статус «Получена»'
  const undoButton = () => screen.getByRole('button', { name: 'Отменить правку' }) as HTMLButtonElement
  const save = () => act(async () => { await vi.advanceTimersByTimeAsync(800) })
  const dialogTextbox = (popup: HTMLElement) => within(popup).getByRole('textbox') as HTMLInputElement
  const fake = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  afterEach(() => vi.useRealTimers())

  it('окошко любой ячейки — просмотр с причиной, Delete — ошибка; строки без кодов правятся', async () => {
    const { user } = await openFile(coded())
    for (const title of ['Артикул', 'Количество коробок', 'Количество пар в одной коробке', 'Итого пар', 'Продукция для детей/подростков']) {
      expect(await openCell(user, title, 2)).toBeTruthy()
      expectViewPop(title, 2)
      expect(dialog(title).textContent).toContain(`К${NOTE}`)
      await user.keyboard('{Escape}')
    }

    await user.click(cellButton('Артикул', 2))
    await user.keyboard('{Delete}')
    expect(screen.getByText(`Строка 1: к${NOTE}`)).toBeTruthy()
    expect(cellButton('Артикул', 2).textContent).toBe('A-1')
    expect(undoButton().disabled).toBe(true)

    await chooseOne(user, 'Продукция для детей/подростков', 3, 'Да')
    expect(cellButton('Продукция для детей/подростков', 3).textContent).toBe('Да')
    expect(dialogTextbox(await openCell(user, 'Артикул', 3))).toBeTruthy()
  })

  it('Ctrl+V: вставка, задевающая строку с кодами, не выполняется целиком — ошибка; в строку без кодов вставляется, ошибка уходит', async () => {
    const { user } = await openFile(coded())
    const paste = (text: string) => fireEvent.paste(document.activeElement!, { clipboardData: { getData: () => text } })
    const articles = () => [2, 3].map((row) => cellButton('Артикул', row).textContent)

    await user.click(cellButton('Артикул', 2))
    paste('B-1\nB-2')
    expect(screen.getByText(`Строка 1: к${NOTE}`)).toBeTruthy()
    expect(articles()).toEqual(['A-1', 'A-2'])
    expect(undoButton().disabled).toBe(true)

    await user.click(cellButton('Артикул', 3))
    paste('B-2')
    expect(articles()).toEqual(['A-1', 'B-2'])
    expect(screen.queryByText(`Строка 1: к${NOTE}`)).toBeNull()
  })

  it('вопрос у такой строки: другое значение — ошибка, подтверждение того же снимает вопрос и сохраняется', async () => {
    const data = coded()
    data.rows[0].cells.article.status = 'ask'
    await openFile(data)
    fake()
    const answer = (value: string) => {
      const field = dialogTextbox(openCellSync('Артикул', 2))
      fireEvent.change(field, { target: { value } })
      fireEvent.keyDown(field, { key: 'Enter' })
    }
    answer('A-9')
    await save()
    expect(screen.getByText(`Строка 1: к${NOTE}`)).toBeTruthy()
    expect(cellButton('Артикул', 2).textContent).toContain('A-1')
    expect(saveFile).not.toHaveBeenCalled()

    answer('A-1')
    await save()
    expect(saveFile).toHaveBeenCalledTimes(1)
    expect(saveFile.mock.calls[0][2][0].cells.article).toMatchObject({ value: 'A-1', status: 'fixed' })
    // Вопроса больше нет — окошко снова только для просмотра.
    openCellSync('Артикул', 2)
    expectViewPop('Артикул', 2)
  })

  it('клиенту — «Попросите импортёра…»', async () => {
    const { user } = await openFile(coded(), { ...admin, id: 9, role: 'client' })
    expect((await openCell(user, 'Артикул', 2)).textContent).toContain('Попросите импортёра снять статус «Получена»')
  })

  it('массовое заполнение и принятие замечаний, где есть такая строка, не выполняются целиком: таблица, замечания и история те же', async () => {
    const remarks = [{ rows: [2, 3], field: 'article', text: 'Артикул не тот', suggestion: 'B-7' }]
    const { user } = await openFile(coded({ check: { checked: 2, ai: { used: [], error: '' }, remarks } }))
    const articles = () => [2, 3].map((row) => cellButton('Артикул', row).textContent)

    await user.click(within(remarksRegion()).getByRole('button', { name: 'Принять' }))
    expect(screen.getByText(`Строка 1: к${NOTE}`)).toBeTruthy()
    expect(articles()).toEqual(['A-1', 'A-2'])
    expect(remarkTabCount()).toBe(1)
    await user.click(screen.getByRole('button', { name: 'Закрыть' }))

    const popup = await openCell(user, 'Артикул', 3)
    await user.click(within(popup).getByRole('radio', { name: /^Весь столбец/ }))
    const field = dialogTextbox(popup)
    await user.clear(field)
    await user.type(field, 'C-1{Enter}')
    expect(screen.getByText(`Строка 1: к${NOTE}`)).toBeTruthy()
    expect(articles()).toEqual(['A-1', 'A-2'])
    expect(screen.queryByText(/^Заполнен/)).toBeNull()
    expect(undoButton().disabled).toBe(true)
    expect(saveFile).not.toHaveBeenCalled()
  })

  it('отмена правки артикула, после которой строке выдали коды, не выполняется; запись остаётся в истории', async () => {
    const data = coded()
    data.rows[0] = { ...data.rows[0], stage: undefined, marks: undefined, locked: undefined }
    await openFile(data)
    fake()
    const field = dialogTextbox(openCellSync('Артикул', 2))
    fireEvent.change(field, { target: { value: 'A-9' } })
    // Ответ сохранения: строке уже выдали коды.
    saveFile.mockImplementation(async (_id, _sheet, rows) => ({ rows: rows.map((row) => row.sourceRow === 2 ? { ...row, stage: 'received', marks: 60, locked: true } : row) }))
    fireEvent.keyDown(field, { key: 'Enter' })
    await save()
    expect(saveFile).toHaveBeenCalledTimes(1)

    fireEvent.click(undoButton())
    await save()

    expect(screen.getByText(`Строка 1: к${NOTE}`)).toBeTruthy()
    expect(cellButton('Артикул', 2).textContent).toBe('A-9')
    expect(undoButton().disabled).toBe(false)
    expect(saveFile).toHaveBeenCalledTimes(1)
  })

  it('лист у заказа с кодами не сменить: выбор недоступен, с причиной', async () => {
    await openFile(coded({ sheets: ['Лист1', 'Лист2'] }))
    const sheet = screen.getByRole('combobox', { name: 'Лист' }) as HTMLSelectElement
    expect([sheet.disabled, sheet.getAttribute('aria-description')]).toEqual([true, 'Коды уже выданы: лист не сменить. Сначала снимите статус «Получена»'])
  })

  it('строку с кодами не удалить: «Удалить» у выбранной недоступна, с причиной; у строки без кодов — доступна', async () => {
    await openFile(coded())
    const remove = () => within(screen.getByRole('group', { name: 'Выбранные строки' })).getByRole('button', { name: 'Удалить' }) as HTMLButtonElement
    fireEvent.click(screen.getByRole('checkbox', { name: 'Выбрать строку 1' }))
    expect([remove().disabled, remove().getAttribute('data-tip')]).toEqual([true, 'Коды уже выданы: строку не удалить. Сначала снимите статус «Получена»'])
    fireEvent.click(screen.getByRole('checkbox', { name: 'Выбрать строку 1' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Выбрать строку 2' }))
    expect([remove().disabled, remove().getAttribute('data-tip')]).toEqual([false, null])
  })
})

describe('MarkingPage: статусы строк и коды маркировки', () => {
  const importer: User = { ...admin, id: 8, role: 'importer' }
  const client: User = { ...admin, id: 9, role: 'client' }
  const moderator: User = { ...admin, id: 10, role: 'moderator' }
  const clean = { checked: 3, ai: { used: [], error: '' } }
  // Отправленный заказ клиента 9, который ведёт импортер 8; проверено, замечаний нет.
  const led = (extra: Partial<MarkingFile> = {}) => answered({ sent: true, createdBy: 9, importerId: 8, importerName: 'Импортер', check: { ...clean, remarks: [] }, ...extra })
  // Файл с отметками строк: sourceRow → поля статуса.
  function staged(file: MarkingFile, stages: Record<number, Partial<MarkingRow>>): MarkingFile {
    return { ...file, rows: file.rows.map((row) => ({ ...row, ...stages[row.sourceRow] })) }
  }

  const stageTd = (sourceRow: number) => tableRow(sourceRow).querySelector('td.mk-stage') as HTMLTableCellElement
  const stageTexts = () => [2, 3, 4, 5].map((row) => stageTd(row).textContent)
  const stageBadge = (sourceRow: number) => stageTd(sourceRow).querySelector('.badge') as HTMLElement
  const rowBox = (n: number) => screen.getByRole('checkbox', { name: `Выбрать строку ${n}` }) as HTMLInputElement
  const pickBar = () => screen.queryByRole('group', { name: 'Выбранные строки' })
  const stageButton = () => within(pickBar() as HTMLElement).queryByRole('button', { name: 'Статус' }) as HTMLButtonElement | null
  const stageMenu = () => screen.queryByRole('menu', { name: 'Статус строк' })
  const marksTd = (sourceRow: number) => tableRow(sourceRow).querySelector('td.mk-marks') as HTMLTableCellElement | null
  const boxTd = (sourceRow: number) => tableRow(sourceRow).querySelector('td.mk-box') as HTMLTableCellElement | null

  describe('столбец «Статус»', () => {
    it('в конце, перед «Операциями», не ячейка сетки; до отправки — по строке: ждёт ответа, замечание, заполнена', async () => {
      await openFile(sample({ check: { ...clean, remarks: [{ rows: [5], field: 'upper', text: 'Не из списка' }] } }))

      expect(headerTitles().slice(0, 3)).toEqual(['№', 'Клиент', 'Торговая марка'])
      expect(headerTitles().slice(-2)).toEqual(['Статус', 'Операции'])
      // «Статус» и «Операции» закреплены справа: у шапки — mk-stage и mk-ops; кодов нет — «Кода коробки» и «Кодов» нет.
      expect(within(grid()).getAllByRole('columnheader').slice(-2).map((head) => head.className)).toEqual(['mk-stage', 'mk-ops'])
      expect(grid().classList.contains('mk-has-marks')).toBe(false)
      // Строки 2–4 — с вопросами (вопрос важнее замечания), строка 5 — с замечанием.
      expect(stageTexts()).toEqual(['Ждёт ответа', 'Ждёт ответа', 'Ждёт ответа', 'Замечание'])
      expect(stageBadge(2).className).toBe('badge warn')
      // В ячейке статуса нет кнопки ячейки: выделение и окошко сюда не ходят.
      expect(stageTd(2).querySelector('button')).toBeNull()
      cleanup()

      await openFile(answered())
      expect(stageTexts()).toEqual(['Заполнена', 'Заполнена', 'Заполнена', 'Заполнена'])
      expect(stageBadge(2).className).toBe('badge')
    })

    it('отправленный заказ — «На модерации»; статусы сотрудника — «Получена», «На обработке», «Отклонена» с причиной в подсказке', async () => {
      await openFile(answered({ sent: true }))
      expect(stageTexts()).toEqual(['На модерации', 'На модерации', 'На модерации', 'На модерации'])
      cleanup()

      await openFile(staged(answered({ sent: true }), { 2: { stage: 'received', marks: 3 }, 3: { stage: 'processing' }, 4: { stage: 'rejected', stageNote: 'нет сертификата' } }))
      expect(stageTexts()).toEqual(['Получена', 'На обработке', 'Отклонена', 'На модерации'])
      expect([2, 3, 4].map((row) => stageBadge(row).className)).toEqual(['badge ok', 'badge info', 'badge error'])
      expect(stageBadge(4).getAttribute('data-tip')).toBe('Причина: нет сертификата')
      expect(stageBadge(3).getAttribute('data-tip')).toBeNull()
    })

    it('клиент на отправленном заказе видит столбец, но ни галочек, ни кнопки «Статус»', async () => {
      await openFile(staged(answered({ sent: true, createdBy: 9 }), { 3: { stage: 'rejected', stageNote: 'нет сертификата' } }), client)

      // Только чтение — корзин нет, «Операции» пустые; «Статус» и «Операции» последние.
      expect(headerTitles().slice(-2)).toEqual(['Статус', 'Операции'])
      expect([2, 3, 4, 5].map((row) => tableRow(row).querySelector('td.mk-ops')?.innerHTML)).toEqual(['', '', '', ''])
      expect(stageTexts()).toEqual(['На модерации', 'Отклонена', 'На модерации', 'На модерации'])
      expect(within(grid()).queryAllByRole('checkbox')).toEqual([])
      expect(pickBar()).toBeNull()
      expect(screen.queryByRole('button', { name: 'Статус' })).toBeNull()
      expect(screen.queryByRole('button', { name: SEND })).toBeNull()
    })

    it('вкладка «Строка» у отклонённой строки — «Отклонена: причина»; у остальных — нет', async () => {
      const { user } = await openFile(staged(answered({ sent: true }), { 3: { stage: 'rejected', stageNote: 'нет сертификата' } }))

      await user.click(cellButton('Торговая марка', 3))
      expect(within(sidePanel('Строка')).getByText('Отклонена: нет сертификата')).toBeTruthy()

      await user.click(cellButton('Торговая марка', 4))
      expect(within(sidePanel('Строка')).queryByText(/^Отклонена/)).toBeNull()
    })
  })

  describe('строки отмечены: кнопка «Статус» в шапке', () => {
    it('у выбранных строк есть коды — сначала подтверждение с их числом; «Отклонена…» — предупреждение в окне причины', async () => {
      const data = staged(led({ clientOrder: true, clientId: 9, marksOpenedAt: '2026-12-14T10:00:00Z' }), { 2: { stage: 'received', marks: 3 }, 3: { stage: 'received', marks: 2 } })
      setStages.mockResolvedValue(data)
      confirmSpy.mockReturnValue(false)
      const { user } = await openFile(data, importer)
      const pick = async (name: string) => { await user.click(stageButton() as HTMLButtonElement); await user.click(within(stageMenu() as HTMLElement).getByRole('menuitem', { name })) }
      await user.click(rowBox(1))
      await user.click(rowBox(2))

      await pick('На обработке')
      expect(confirmSpy).toHaveBeenLastCalledWith('Сменить статус и стереть 5 кодов?')
      expect(setStages).not.toHaveBeenCalled()

      await pick('Отклонена…')
      expect(confirmSpy).toHaveBeenCalledTimes(1)
      expect(dialog('Отклонить строк: 2').textContent).toContain('У строк 5 кодов. Коды сотрутся, новая выдача даст другие.')
      // Отказ — тоже решение: заказ для клиента остаётся открытым.
      expect(dialog('Отклонить строк: 2').textContent).not.toContain('закроется')
      await user.click(within(dialog('Отклонить строк: 2')).getByRole('button', { name: 'Отмена' }))

      confirmSpy.mockReturnValue(true)
      await pick('Снять статус')
      await waitFor(() => expect(setStages).toHaveBeenCalledWith(12, { rows: [2, 3], stage: '' }))
    })

    it('коды строки у логистики — статус (кроме «Получена»), удаление, смена листа и возврат недоступны', async () => {
      const data = staged(led({ clientOrder: true, clientId: 9, sheets: ['Лист1', 'Лист2'], shippedRows: [3] }), { 3: { stage: 'received', marks: 2, locked: true } })
      const { user } = await openFile(data)
      expect((screen.getByRole('combobox', { name: 'Лист' }) as HTMLSelectElement).disabled).toBe(true)
      expect(queryMoreItem('Вернуть')).toBeNull()

      await user.click(rowBox(2))
      const remove = within(pickBar() as HTMLElement).getByRole('button', { name: 'Удалить' }) as HTMLButtonElement
      expect([remove.disabled, remove.getAttribute('data-tip')]).toEqual([true, 'Коды строки уже отправлены'])
      await user.click(stageButton() as HTMLButtonElement)
      expect(within(stageMenu() as HTMLElement).getAllByRole('menuitem').map((item) => (item as HTMLButtonElement).disabled)).toEqual([true, false, true, true])
      cleanup()

      // Клиент в возвращённом заказе: число кодов от него скрыто, корзина всё равно недоступна.
      await openFile(staged(answered({ createdBy: 9, shippedRows: [3] }), { 3: { stage: 'processing', locked: true } }), client)
      const bin = screen.getByRole('button', { name: 'Удалить строку 2' }) as HTMLButtonElement
      expect([bin.disabled, bin.getAttribute('data-tip')]).toEqual([true, 'Коды строки уже отправлены'])
    })

    it('среди выбранных есть строка с кодами и отметкой «Коды нанесены» — статус (кроме «Получена») недоступен с причиной; без неё — можно', async () => {
      const { user } = await openFile(staged(led({ clientOrder: true, clientId: 9 }), { 2: { stage: 'received', marks: 3 }, 3: { stage: 'received', marks: 2, applied: true } }))
      const items = async () => {
        await user.click(stageButton() as HTMLButtonElement)
        const read = within(stageMenu() as HTMLElement).getAllByRole('menuitem').map((item) => [(item as HTMLButtonElement).disabled, item.querySelector('small')?.textContent ?? ''])
        await user.click(stageButton() as HTMLButtonElement)
        return read
      }
      const why = 'Строки с отметкой «Коды нанесены» не сменить: сначала отметку нужно снять'
      await user.click(rowBox(1))
      expect((await items()).map(([disabled]) => disabled)).toEqual([false, false, false, false])
      await user.click(rowBox(2))
      expect(await items()).toEqual([[true, why], [false, ''], [true, why], [true, why]])
    })

    it('модератор кнопки не видит (удалить может); импортер, который не ведёт заказ, — только просмотр', async () => {
      await openFile(led(), moderator)
      fireEvent.click(rowBox(1))
      expect(within(pickBar() as HTMLElement).getByRole('button', { name: 'Удалить' })).toBeTruthy()
      expect(stageButton()).toBeNull()
      expect(sendButton()).toBeNull()
      cleanup()

      await openFile(led({ importerId: 11, importerName: 'Другой' }), importer)
      expect(within(grid()).queryAllByRole('checkbox')).toEqual([])
      expect(screen.queryByRole('button', { name: SEND })).toBeNull()
    })

    it('импортер, ведущий отправленный заказ: меню «На обработке · Получена · Отклонена… · Снять статус»; каждый пункт — свой статус выбранным показанным строкам', async () => {
      const { user } = await openFile(led(), importer)
      const cases = [['На обработке', 'processing'], ['Получена', 'received'], ['Снять статус', '']] as const
      for (const [item, stage] of cases) {
        setStages.mockClear()
        // Ответ — файл, где у строк 2 и 4 новый статус.
        setStages.mockResolvedValueOnce(staged(led(), stage ? { 2: { stage }, 4: { stage } } : {}))
        fireEvent.click(rowBox(1))
        fireEvent.click(rowBox(3))
        await user.click(stageButton() as HTMLButtonElement)
        expect(within(stageMenu() as HTMLElement).getAllByRole('menuitem').map((button) => button.textContent))
          .toEqual(['На обработке', 'Получена', 'Отклонена…', 'Снять статус'])
        await user.click(within(stageMenu() as HTMLElement).getByRole('menuitem', { name: item }))

        await waitFor(() => expect(setStages).toHaveBeenCalledTimes(1))
        expect(setStages).toHaveBeenCalledWith(12, { rows: [2, 4], stage })
        // Таблица — из ответа, выбор строк снят.
        const label = stage === 'processing' ? 'На обработке' : stage === 'received' ? 'Получена' : 'На модерации'
        await waitFor(() => expect(stageTexts()).toEqual([label, 'На модерации', label, 'На модерации']))
        expect(pickBar()).toBeNull()
      }
      expect(saveFile).not.toHaveBeenCalled()
    })

    it('несохранённая правка уходит до запроса статуса; пока идёт запрос — кнопки панели недоступны; Ctrl+Z после ответа нечего отменять', async () => {
      const { user } = await openFile(led(), importer)
      let answer: (file: MarkingFile) => void = () => undefined
      setStages.mockReturnValue(new Promise((resolve) => { answer = resolve }))
      await chooseOne(user, 'Торговая марка', 2, 'Adidas')
      expect(saveFile).not.toHaveBeenCalled()

      fireEvent.click(rowBox(2))
      await user.click(stageButton() as HTMLButtonElement)
      await user.click(within(stageMenu() as HTMLElement).getByRole('menuitem', { name: 'На обработке' }))

      await waitFor(() => expect(setStages).toHaveBeenCalledTimes(1))
      expect(saveFile).toHaveBeenCalledTimes(1)
      expect(saveFile.mock.invocationCallOrder[0]).toBeLessThan(setStages.mock.invocationCallOrder[0])
      expect(setStages).toHaveBeenCalledWith(12, { rows: [3], stage: 'processing' })
      expect(stageButton()?.disabled).toBe(true)
      expect(within(pickBar() as HTMLElement).getByRole('button', { name: 'Удалить' }).hasAttribute('disabled')).toBe(true)

      const next = staged(led(), { 3: { stage: 'processing' } })
      next.rows[0].cells.brand = cell('Nike', 'Adidas', 'fixed', { by: 'человек' })
      await act(async () => answer(next))

      expect(stageTexts()).toEqual(['На модерации', 'На обработке', 'На модерации', 'На модерации'])
      expect(tableCell(2, 'Торговая марка')).toBe('Adidas')
      expect((screen.getByRole('button', { name: 'Отменить правку' }) as HTMLButtonElement).disabled).toBe(true)
    })

    it('«Отклонена…» — окошко с причиной: пустая не отправляется, с причиной — note в теле', async () => {
      const { user } = await openFile(led(), importer)
      setStages.mockResolvedValue(staged(led(), { 3: { stage: 'rejected', stageNote: 'нет сертификата' } }))
      fireEvent.click(rowBox(2))
      await user.click(stageButton() as HTMLButtonElement)
      await user.click(within(stageMenu() as HTMLElement).getByRole('menuitem', { name: 'Отклонена…' }))

      const reject = screen.getByRole('dialog', { name: 'Отклонить строк: 1' })
      const submit = within(reject).getByRole('button', { name: 'Отклонить' }) as HTMLButtonElement
      const note = within(reject).getByRole('textbox', { name: 'Причина' }) as HTMLTextAreaElement
      expect(submit.disabled).toBe(true)
      expect(note.maxLength).toBe(500)
      await user.type(note, '   ')
      expect(submit.disabled).toBe(true)
      await user.click(submit)
      expect(setStages).not.toHaveBeenCalled()

      await user.clear(note)
      await user.type(note, ' нет сертификата ')
      await user.click(submit)

      await waitFor(() => expect(setStages).toHaveBeenCalledTimes(1))
      expect(setStages).toHaveBeenCalledWith(12, { rows: [3], stage: 'rejected', note: 'нет сертификата' })
      expect(screen.queryByRole('dialog', { name: 'Отклонить строк: 1' })).toBeNull()
      await waitFor(() => expect(stageTd(3).textContent).toBe('Отклонена'))
    })

    it('«Отмена» в окошке причины — запроса нет, выбор строк остаётся', async () => {
      const { user } = await openFile(led(), importer)
      fireEvent.click(rowBox(2))
      await user.click(stageButton() as HTMLButtonElement)
      await user.click(within(stageMenu() as HTMLElement).getByRole('menuitem', { name: 'Отклонена…' }))
      await user.click(within(screen.getByRole('dialog', { name: 'Отклонить строк: 1' })).getByRole('button', { name: 'Отмена' }))

      expect(screen.queryByRole('dialog')).toBeNull()
      expect(setStages).not.toHaveBeenCalled()
      expect(rowBox(2).checked).toBe(true)
    })

    it('ошибка сервера — сообщение, таблица и выбор прежние', async () => {
      const { user } = await openFile(led(), importer)
      setStages.mockRejectedValue(new Error('Таблицу изменили — обновите страницу'))
      fireEvent.click(rowBox(1))
      await user.click(stageButton() as HTMLButtonElement)
      await user.click(within(stageMenu() as HTMLElement).getByRole('menuitem', { name: 'Получена' }))

      expect(await screen.findByText('Таблицу изменили — обновите страницу')).toBeTruthy()
      expect(stageTexts()).toEqual(['На модерации', 'На модерации', 'На модерации', 'На модерации'])
      expect(rowBox(1).checked).toBe(true)
      expect(stageButton()?.disabled).toBe(false)
    })

    it('администратор на своём неотправленном заказе — кнопка есть', async () => {
      await openFile(answered())
      fireEvent.click(rowBox(1))
      expect(stageButton()).toBeTruthy()
    })
  })

  describe('«Отправить на получение маркировки»', () => {
    it('импортер, ведущий заказ: одно тело { all: true, stage: received }; пока идёт — «Получаем маркировки…»', async () => {
      const { user } = await openFile(led(), importer)
      let answer: (file: MarkingFile) => void = () => undefined
      setStages.mockReturnValue(new Promise((resolve) => { answer = resolve }))

      await user.click(sendButton() as HTMLButtonElement)

      expect(setStages.mock.calls).toEqual([[12, { all: true, stage: 'received' }]])
      const busy = within(headActions()).getByRole('button', { name: 'Получаем маркировки…' }) as HTMLButtonElement
      expect(busy.disabled).toBe(true)
      // Отклонённая строка кодов не получает; кнопка остаётся, пока есть строки без статуса или «на обработке».
      await act(async () => answer(staged(led(), { 2: { stage: 'received', marks: 2 }, 3: { stage: 'rejected', stageNote: 'нет' }, 4: { stage: 'received', marks: 1 }, 5: { stage: 'processing' } })))
      expect(stageTexts()).toEqual(['Получена', 'Отклонена', 'Получена', 'На обработке'])
      expect(sendButton()?.disabled).toBe(false)
    })

    it('всем строкам выдано или отказано — кнопки нет; модератору и клиенту — нет', async () => {
      await openFile(staged(led(), { 2: { stage: 'received', marks: 1 }, 3: { stage: 'rejected' }, 4: { stage: 'received', marks: 1 }, 5: { stage: 'received', marks: 1 } }), importer)
      expect(sendButton()).toBeNull()
      expect(mainButton()).toBeNull()
      cleanup()

      await openFile(led(), moderator)
      expect(sendButton()).toBeNull()
      cleanup()

      await openFile(answered({ createdBy: 9, check: { ...clean, remarks: [] } }), client)
      expect(sendButton()).toBeNull()
      expect(mainButton()?.textContent).toContain('Отправить на модерацию')
    })
  })

  describe('маркировки клиенту открывает сервер', () => {
    const received = { stage: 'received', marks: 1 } as const
    const rejected = { stage: 'rejected', stageNote: 'нет сертификата' } as const
    const allReceived = { 2: received, 3: received, 4: received, 5: received }
    // Отправленный заказ клиента, маркировки закрыты; ведёт импортер 8.
    const closed = (stages: Record<number, Partial<MarkingRow>> = allReceived, extra: Partial<MarkingFile> = {}) => staged(led({ clientOrder: true, clientId: 9, ...extra }), stages)
    const openButton = () => screen.queryByRole('button', { name: /^Открыть (клиенту|поставщику|маркировки)$/ })

    describe.each([['администратор', admin], ['ведущий импортер', importer]])('%s', (_, actor) => {
      it.each<[string, MarkingFile]>([
        ['заказ клиента', closed()],
        ['часть строк отклонена', closed({ ...allReceived, 3: rejected })],
        ['заказ поставщика', closed(allReceived, { clientId: 3 })],
        ['кто создал, не узнать', closed(allReceived, { clientId: null })],
        ['заказ сотрудника для клиента, не отправлен', closed(allReceived, { clientOrder: false, sent: false, createdBy: actor.id })],
      ])('все строки решены — главной кнопки нет, «Скопировать для сайта» и «⋯» есть: %s', async (_, result) => {
        await openFile(result, actor)
        expect(openButton()).toBeNull()
        expect(mainButton()).toBeNull()
        expect(within(headActions()).getByRole('button', { name: 'Скопировать для сайта' })).toBeTruthy()
        expect(moreLabels().length).toBeGreaterThan(0)
      })

      it('последний статус — ответ с marksOpenedAt принят, кнопки открытия нет; снятие статуса предупреждает, что заказ закроется, только когда стираются все его коды', async () => {
        file.mockResolvedValue(closed({ ...allReceived, 5: { stage: 'processing' } }))
        setStages.mockResolvedValue(closed(allReceived, { marksOpenedAt: '2026-12-14T10:00:00Z' }))
        const user = userEvent.setup()
        render(<ConfirmProvider><MarkingPage user={actor} fileId={12} onLogout={() => undefined} /></ConfirmProvider>)
        await screen.findByRole('grid')

        await user.click(sendButton() as HTMLButtonElement)

        await waitFor(() => expect(stageTexts()).toEqual(['Получена', 'Получена', 'Получена', 'Получена']))
        expect(openButton()).toBeNull()
        expect(mainButton()).toBeNull()

        await user.click(rowBox(1))
        await user.click(stageButton() as HTMLButtonElement)
        await user.click(within(stageMenu() as HTMLElement).getByRole('menuitem', { name: 'Снять статус' }))
        expect(within(dialog('Сменить статус и стереть 1 код?')).getByText('Коды сотрутся, новая выдача даст другие.')).toBeTruthy()
        await user.click(screen.getByRole('button', { name: 'Отмена' }))

        for (const n of [2, 3, 4]) await user.click(rowBox(n))
        await user.click(stageButton() as HTMLButtonElement)
        await user.click(within(stageMenu() as HTMLElement).getByRole('menuitem', { name: 'Снять статус' }))
        expect(within(dialog('Сменить статус и стереть 4 кода?')).getByText('Коды сотрутся, новая выдача даст другие. Других кодов в заказе нет: он закроется для клиента, пока у каждой строки снова не будет маркировки или отказа.')).toBeTruthy()
      })

      it('строки без кодов не в счёт: стёрты коды единственной строки с кодами — заказ закроется', async () => {
        file.mockResolvedValue(closed({ 2: received, 3: rejected, 4: rejected, 5: rejected }, { marksOpenedAt: '2026-12-14T10:00:00Z' }))
        const user = userEvent.setup()
        render(<ConfirmProvider><MarkingPage user={actor} fileId={12} onLogout={() => undefined} /></ConfirmProvider>)
        await screen.findByRole('grid')
        await user.click(rowBox(1))
        await user.click(stageButton() as HTMLButtonElement)
        await user.click(within(stageMenu() as HTMLElement).getByRole('menuitem', { name: 'Снять статус' }))
        expect(dialog('Сменить статус и стереть 1 код?').textContent).toContain('Других кодов в заказе нет: он закроется для клиента')
      })
    })

    describe('ответ на действие об открытии не говорит — страница перечитывает файл', () => {
      const opened = { marksOpenedAt: '2026-12-14T10:00:00Z', clientNoLogin: true }
      // Заказ сотрудника 7 для клиента 9; у последней строки статус last.
      const own = (extra: Partial<MarkingFile> = {}, last: Partial<MarkingRow> = received) =>
        staged(answered({ clientId: 9, clientName: 'L044', check: { ...clean, remarks: [] }, ...extra }), { ...allReceived, 2: { ...received, applied: true }, 5: last })
      // Работа за клиента без входа: «Нанести» у ненанесённой строки, «Отправить» у нанесённой.
      const actButtons = () => [screen.queryByRole('button', { name: 'Коды строки 2 нанесены' }), screen.queryByRole('button', { name: 'Отправить строку 1 логистике' })].map(Boolean)
      const undo = () => screen.getByRole('button', { name: 'Отменить правку' }) as HTMLButtonElement
      const undecided: Partial<MarkingRow> = { stage: 'processing' }

      it('выбрали клиента без входа — «Нанести» и «Отправить» появились, клиента уже не сменить; несохранённая правка, выбор строк и отмена остались', async () => {
        vi.mocked(markingApi.clients).mockResolvedValue([{ id: 9, name: 'L044' }])
        vi.mocked(markingApi.setClient).mockReset().mockResolvedValue(undefined)
        const { user } = await openFile(own({ clientId: null, clientName: '' }))
        expect(actButtons()).toEqual([false, false])
        // Правка не сохраняется: ответа на сохранение нет, пока читается файл.
        saveFile.mockReturnValue(new Promise(() => undefined))
        await chooseOne(user, 'Торговая марка', 5, 'Nike')
        await user.click(rowBox(1))
        let answer: (file: MarkingFile) => void = () => undefined
        file.mockClear()
        file.mockReturnValue(new Promise((resolve) => { answer = resolve }))

        await user.click(tableTd(3, 'Клиент').querySelector('button') as HTMLElement)
        const dialog = await screen.findByRole('dialog', { name: 'Клиент заказа' })
        await within(dialog).findByRole('option', { name: 'L044' })
        await user.selectOptions(within(dialog).getByRole('combobox'), 'L044')
        await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
        await waitFor(() => expect(file).toHaveBeenCalledTimes(1))
        await act(async () => answer(own(opened)))

        expect(actButtons()).toEqual([true, true])
        expect(tableTd(3, 'Клиент').querySelector('button')).toBeNull()
        expect(tableCell(5, 'Торговая марка')).toBe('Nike')
        expect(rowBox(1).checked).toBe(true)
        expect(undo().disabled).toBe(false)
      })

      it('сотрудник снова отправил свой возвращённый заказ — открылся сразу', async () => {
        const { user } = await openFile(own({ clientNoLogin: true, returnedAt: '2026-12-10T10:00:00Z' }))
        expect(actButtons()).toEqual([false, false])
        file.mockClear()
        file.mockResolvedValue(own({ ...opened, sent: true }))

        await moreAction(user, 'Отправить на модерацию')

        await waitFor(() => expect(actButtons()).toEqual([true, true]))
        expect(file).toHaveBeenCalledTimes(1)
      })

      it('удалили последнюю строку без решения — открылся; ошибка чтения — молча', async () => {
        for (const fails of [false, true]) {
          const { user } = await openFile(own({ clientNoLogin: true }, undecided))
          file.mockClear()
          if (fails) file.mockRejectedValue(new Error('Нет связи'))
          else { const next = own(opened); file.mockResolvedValue({ ...next, rows: next.rows.slice(0, 3) }) }
          saveFile.mockImplementation(async (_id, _sheet, rows) => ({ rows }))

          await user.click(screen.getByRole('button', { name: 'Удалить строку 4' }))

          await waitFor(() => expect(file).toHaveBeenCalledTimes(1), { timeout: 3000 })
          await waitFor(() => expect(actButtons()).toEqual([!fails, !fails]))
          expect(screen.queryByText('Нет связи')).toBeNull()
          cleanup()
        }
      })

      it('удалили последнюю «Получена», остались отказы — заказ закрылся: клиента снова можно сменить', async () => {
        const data = own(opened)
        const rows = data.rows.map((row) => row.sourceRow === 5 ? row : { ...row, ...rejected, marks: 0, applied: false })
        const { user } = await openFile({ ...data, rows })
        expect(tableTd(3, 'Клиент').querySelector('button')).toBeNull()
        file.mockClear()
        file.mockResolvedValue({ ...data, rows: rows.slice(0, 3), marksOpenedAt: null })
        saveFile.mockImplementation(async (_id, _sheet, rows) => ({ rows }))

        await user.click(rowBox(4))
        await user.click(within(pickBar() as HTMLElement).getByRole('button', { name: 'Удалить' }))

        await waitFor(() => expect(tableTd(3, 'Клиент').querySelector('button')).not.toBeNull(), { timeout: 3000 })
        expect(file).toHaveBeenCalledTimes(1)
      })

      it('обычная правка — файл не перечитывается: заказ не закончен, открыт, открыт, но клиента удалили', async () => {
        saveFile.mockImplementation(async (_id, _sheet, rows) => ({ rows }))
        for (const order of [own({}, undecided), own(opened), own({ ...opened, clientId: null })]) {
          const { user } = await openFile(order)
          file.mockClear(); saveFile.mockClear()
          await chooseOne(user, 'Торговая марка', 5, 'Nike')
          await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1), { timeout: 3000 })
          await act(async () => undefined)
          expect(file).not.toHaveBeenCalled()
          cleanup()
        }
      })

      it('сервер ответил прежним (заказ не открыл) — следующие правки файл не перечитывают', async () => {
        const { user } = await openFile(own({}, undecided))
        file.mockClear(); file.mockResolvedValue(own())
        saveFile.mockImplementation(async (_id, _sheet, rows) => ({ rows }))
        await user.click(screen.getByRole('button', { name: 'Удалить строку 4' }))
        await waitFor(() => expect(file).toHaveBeenCalledTimes(1), { timeout: 3000 })
        await chooseOne(user, 'Торговая марка', 2, 'Adidas')
        await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(2), { timeout: 3000 })
        await act(async () => undefined)
        expect(file).toHaveBeenCalledTimes(1)
      })

      it.each<[string, MarkingFile, boolean]>([
        ['все строки решены', own({ clientId: null }), true],
        ['есть строка без решения', own({ clientId: null }, undecided), false],
        ['одни отказы', staged(own({ clientId: null }), { 2: rejected, 3: rejected, 4: rejected, 5: rejected }), false],
        ['возвращён и не отправлен снова', own({ clientId: null, returnedAt: '2026-12-10T10:00:00Z' }), false],
      ])('окно «Клиент заказа» предупреждает, что заказ сразу откроется, — только когда так и будет: %s', async (_, order, shown) => {
        vi.mocked(markingApi.clients).mockResolvedValue([{ id: 9, name: 'L044' }])
        const { user } = await openFile(order)
        await user.click(tableTd(3, 'Клиент').querySelector('button') as HTMLElement)
        const dialog = await screen.findByRole('dialog', { name: 'Клиент заказа' })
        await within(dialog).findByRole('option', { name: 'L044' })
        expect(within(dialog).queryByText('Заказ сразу откроется клиенту, сменить его потом будет нельзя') !== null).toBe(shown)
      })

      it('пока файл читали, таблицу сохранили — ответ мог устареть: он отброшен, файл читается ещё раз', async () => {
        const { user } = await openFile(own({ clientNoLogin: true, returnedAt: '2026-12-10T10:00:00Z' }, undecided))
        let answer: (file: MarkingFile) => void = () => undefined
        file.mockClear()
        file.mockReturnValueOnce(new Promise((resolve) => { answer = resolve })).mockResolvedValue(own({ clientNoLogin: true, sent: true }, undecided))
        saveFile.mockImplementation(async (_id, _sheet, rows) => ({ rows }))
        await moreAction(user, 'Отправить на модерацию')
        await waitFor(() => expect(file).toHaveBeenCalledTimes(1))
        await chooseOne(user, 'Торговая марка', 5, 'Nike')
        await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1), { timeout: 3000 })
        expect(file).toHaveBeenCalledTimes(1)

        await act(async () => answer(own({ ...opened, sent: true }, undecided)))

        expect(file).toHaveBeenCalledTimes(2)
        expect(actButtons()).toEqual([false, false])
        expect(tableCell(5, 'Торговая марка')).toBe('Nike')
      })
    })

    it('клиент открытого ему заказа сотрудника (не отправлен): только просмотр, путь кодов без подготовки и черновика; нанести и отправить можно', async () => {
      const opened = (stages: Record<number, Partial<MarkingRow>>) => staged(answered({ createdBy: 8, clientId: 9, clientName: 'Клиент', marksOpenedAt: '2026-12-14T10:00:00Z',
        returnedAt: '2026-12-10T10:00:00Z', check: { ...clean, remarks: [] } }), stages)
      const { user } = await openFile(opened({ ...allReceived, 2: { ...received, applied: true } }), client)

      // Ни отмены правок, ни меню — только коды; путь — без остановок подготовки.
      expect([...headActions().querySelectorAll('a, button')].map((el) => el.querySelector('.btn-swap > [aria-hidden="false"]')?.textContent ?? el.textContent)).toEqual(['Скачать коды', 'Отправить логистике · 1', 'Нанести коды · 3'])
      expect(pathNames()).toEqual(['Подготовка — пройдено', 'Коды получены — пройдено', 'Нанесение, 1 из 4 строк — текущий шаг', 'Отправка логистике, 0 из 4 строк — впереди'])
      expect(document.body.textContent).not.toMatch(/модераци|Черновик|на доработку|Вернуть на правку|Сохранено/)
      expect(stageTexts()).toEqual(['Коды нанесены', 'Получена', 'Получена', 'Получена'])
      expect(sidePanel('Передачи')).toBeTruthy()
      expect(within(tableRow(3)).queryByRole('button', { name: /^Удалить/ })).toBeNull()
      expect((within(tableRow(3)).getByRole('button', { name: 'Коды строки 2 нанесены' }) as HTMLButtonElement).disabled).toBe(false)
      expect((within(tableRow(2)).getByRole('button', { name: 'Отправить строку 1 логистике' }) as HTMLButtonElement).disabled).toBe(false)
      await user.click(rowBox(1))
      // Строка отмечена — кнопки шапки про неё: её коды нанесены — только «Скачать коды» и «Отправить».
      expect([...headActions().querySelectorAll('a, button')].map((el) => el.getAttribute('aria-label') ?? el.querySelector('.btn-swap > [aria-hidden="false"]')?.textContent ?? el.textContent)).toEqual(['Снять выбор', 'Скачать коды · 1', 'Отправить логистике · 1'])
      await openCell(user, 'Торговая марка', 2)
      expectViewPop('Торговая марка', 2)
      cleanup()

      // Есть отказ — плашка с числами; статуса «Нужно действие» и «Черновик» нет (спокойные статусы на странице не пишутся).
      await openFile(opened({ ...allReceived, 3: rejected }), client)
      expect(screen.queryByText('Нужно действие')).toBeNull()
      expect(screen.getByText(/маркировки получены по 3 из 4 строк · отклонено: 1/)).toBeTruthy()
      expect(document.body.textContent).not.toMatch(/модераци|Черновик|на доработку/)
      cleanup()

      // Маркировки снова закрыты: клиенту строки «на обработке» — тоже не черновик.
      const processing = { stage: 'processing' } as const
      await openFile({ ...opened({ 2: processing, 3: processing, 4: processing, 5: processing }), marksOpenedAt: null }, client)
      expect(document.body.textContent).not.toMatch(/Черновик|Сохранено/)
    })

    it('есть строка без статуса или «на обработке» — «Отправить на получение маркировки»', async () => {
      for (const stage of [undefined, 'processing'] as const) {
        await openFile(closed({ ...allReceived, 5: { stage } }), importer)
        expect(sendButton()?.disabled).toBe(false)
        expect(mainButton()).toBe(sendButton())
        cleanup()
      }
    })

    it('возврат: заказ поставщика — поставщику; кто создал, не узнать — автору заказа', async () => {
      await openFile(closed(allReceived, { clientId: 3 }), importer)
      expect(queryMoreItem('Вернуть поставщику на доработку')).toBeTruthy()
      cleanup()

      await openFile(closed(allReceived, { clientId: null }), importer)
      expect(queryMoreItem('Вернуть автору заказа на доработку')).toBeTruthy()
    })
  })

  describe('столбцы «Код коробки» и «Коды»', () => {
    it('кодов нет — столбцов нет; есть — закреплены справа перед «Статусом»: «N кодов» со склонением, у строки без кодов — «—»', async () => {
      await openFile(led())
      expect(headerTitles()).not.toContain('Коды')
      expect(headerTitles()).not.toContain('Код коробки')
      expect(document.querySelector('.mk-marks')).toBeNull()
      expect(document.querySelector('.mk-box')).toBeNull()
      cleanup()

      await openFile(staged(led(), { 2: { stage: 'received', marks: 1 }, 3: { stage: 'received', marks: 2 }, 4: { stage: 'received', marks: 5 } }))
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Торговая марка', 'Материал верха', 'Пол', 'Размеры', 'Код коробки', 'Коды', 'Статус', 'Операции'])
      // Справа закреплены четыре столбца: у шапки и ячеек — mk-box, mk-marks, mk-stage, mk-ops; у таблицы — mk-has-marks.
      expect(within(grid()).getAllByRole('columnheader').slice(-4).map((head) => head.className)).toEqual(['mk-box', 'mk-marks', 'mk-stage', 'mk-ops'])
      expect([...tableRow(2).cells].slice(-4).map((td) => td.className)).toEqual(['mk-box', 'mk-marks', 'mk-stage', 'mk-ops'])
      expect(grid().classList.contains('mk-has-marks')).toBe(true)
      expect([2, 3, 4, 5].map((row) => marksTd(row)?.textContent)).toEqual(['1 код', '2 кода', '5 кодов', '—'])
      expect(within(marksTd(3) as HTMLElement).getByRole('button').getAttribute('aria-label')).toBe('Коды маркировки строки 2: 2 кода')
      // Индексы ячеек полей не сдвинулись, кнопка кодов — не ячейка сетки.
      expect(cellButton('Торговая марка', 3).getAttribute('data-cell')).toBe('1|brand')
      expect(marksTd(3)?.querySelector('.mk-cell')).toBeNull()
      cleanup()

      // С артикулом (закреплён слева) — тоже справа, а не за ним.
      const withArticle = counts()
      withArticle.rows[0] = { ...withArticle.rows[0], stage: 'received', marks: 21 }
      await openFile(withArticle)
      expect(headerTitles()).toEqual(['№', 'Клиент', 'Артикул', 'Детская', 'Коробок', 'Пар в коробке', 'Итого пар', 'Код коробки', 'Коды', 'Статус', 'Операции'])
      expect([2, 3].map((row) => marksTd(row)?.textContent)).toEqual(['21 код', '—'])
    })

    it('«Код коробки» — номер строки и число коробок в 3 знака; нет номера, коробок или кодов — «—»; текст, не ячейка сетки', async () => {
      const data = counts()
      // Строка 2 файла: 10 коробок, номер 15271; строка 3: 5 коробок, номер 15272; строка 4 — коробок нет; строка 5 — кодов нет.
      data.rows = [
        { ...data.rows[0], stage: 'received', marks: 20, boxNo: 15271 },
        { ...data.rows[1], stage: 'received', marks: 30, boxNo: 15272 },
        { sourceRow: 4, cells: { ...data.rows[1].cells, boxes: cell('', '', 'ask') }, stage: 'received', marks: 1, boxNo: 15273 },
        { sourceRow: 5, cells: data.rows[1].cells, boxNo: 15274 },
        // Номера нет (клиенту до открытия маркировок) — прочерк.
        { sourceRow: 6, cells: data.rows[1].cells, stage: 'received', marks: 2 },
      ]
      data.rows[0].cells = { ...data.rows[0].cells, boxes: cell('2', '2', 'ok') }
      data.rows[1].cells = { ...data.rows[1].cells, boxes: cell('12', '12', 'ok') }
      await openFile(data)

      expect([2, 3, 4, 5, 6].map((row) => boxTd(row)?.textContent)).toEqual(['15271-002', '15272-012', '—', '—', '—'])
      expect(boxTd(2)?.querySelector('button')).toBeNull()
      expect(boxTd(2)?.getAttribute('aria-selected')).toBeNull()
      // Индексы ячеек полей не сдвинулись.
      expect(cellButton('Количество коробок', 2).getAttribute('data-cell')).toBe('0|boxes')
    })

    it('«N кодов» — окошко «Коды маркировки · строка N»: «Загружаем…», затем коды списком; и у клиента', async () => {
      for (const actor of [admin, client]) {
        let answer: (codes: string[]) => void = () => undefined
        marks.mockReturnValue(new Promise((resolve) => { answer = resolve }))
        const { user } = await openFile(staged(answered({ sent: true, createdBy: 9 }), { 3: { stage: 'received', marks: 2 } }), actor)

        await user.click(within(marksTd(3) as HTMLElement).getByRole('button', { name: /^Коды маркировки строки 2/ }))

        const box = screen.getByRole('dialog', { name: 'Коды маркировки · строка 2' })
        expect(marks).toHaveBeenLastCalledWith(12, 3)
        expect(within(box).getByText('Загружаем…')).toBeTruthy()
        await act(async () => answer(['0104600000000017215ABC', '0104600000000017215DEF']))
        expect(within(within(box).getByRole('list', { name: 'Коды маркировки' })).getAllByRole('listitem').map((li) => li.textContent))
          .toEqual(['0104600000000017215ABC', '0104600000000017215DEF'])
        // Ни «скопировать», ни «скачать» — только закрыть.
        expect(within(box).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Закрыть'])

        await user.click(within(box).getByRole('button', { name: 'Закрыть' }))
        expect(screen.queryByRole('dialog')).toBeNull()
        cleanup()
      }
    })

    it('ошибка загрузки кодов — текстом в окошке', async () => {
      marks.mockRejectedValue(new Error('Нет доступа'))
      const { user } = await openFile(staged(led(), { 2: { stage: 'received', marks: 1 } }))
      await user.click(within(marksTd(2) as HTMLElement).getByRole('button'))
      expect(await within(screen.getByRole('dialog', { name: 'Коды маркировки · строка 1' })).findByText('Нет доступа')).toBeTruthy()
    })
  })

  describe('столбец «Операции»', () => {
    const supplier: User = { ...admin, id: 9, role: 'supplier' }
    // Заказ клиента 9 с открытыми маркировками; строка 3 файла получила 2 кода (stages — поверх).
    const owned = (stages: Record<number, Partial<MarkingRow>> = {}, extra: Partial<MarkingFile> = {}) =>
      staged(led({ clientOrder: true, marksOpenedAt: '2026-12-14T10:00:00Z', ...extra }), { 3: { stage: 'received', marks: 2, ...stages[3] }, ...Object.fromEntries(Object.entries(stages).filter(([row]) => row !== '3')) })
    const opsTd = (sourceRow: number) => tableRow(sourceRow).querySelector('td.mk-ops') as HTMLTableCellElement
    const opsLabels = (sourceRow: number) => [...opsTd(sourceRow).querySelectorAll('a, button')].map((item) => item.getAttribute('aria-label'))
    const downloadLink = (n: number) => screen.getByRole('link', { name: `Скачать коды строки ${n}` }) as HTMLAnchorElement
    // Флажок «Нанести»: подпись постоянная, состояние — aria-pressed, что сделает щелчок — в подсказке.
    const applyButton = (n: number) => screen.getByRole('button', { name: `Коды строки ${n} нанесены` }) as HTMLButtonElement
    const sendButton = (n: number) => screen.getByRole('button', { name: `Отправить строку ${n} логистике` }) as HTMLButtonElement
    const sendDialog = () => screen.getByRole('dialog', { name: 'Отправить логистике' })
    const dialogButton = (name: string) => within(sendDialog()).getByRole('button', { name }) as HTMLButtonElement
    // Логистика сама не выбирается, даже единственная: человек выбирает её в окне.
    const pickCargo = async (user: Ev, box: HTMLElement, name: string) => user.click(await within(box).findByRole('radio', { name }))

    it('владелец заказа (клиент, поставщик): у строки с кодами — «Скачать», «Нанести», «Отправить», «Попросить изменить»; без кодов — пусто', async () => {
      for (const actor of [client, supplier]) {
        await openFile(owned(), actor)
        expect(opsLabels(3)).toEqual(['Скачать коды строки 2', 'Коды строки 2 нанесены', 'Отправить строку 2 логистике', 'Попросить изменить строку 2'])
        expect([2, 4, 5].map((row) => opsTd(row).innerHTML)).toEqual(['', '', ''])
        // Скачать — ссылка на Excel кодов строки, вне Tab.
        expect(downloadLink(2).getAttribute('href')).toBe('/api/marking/files/12/rows/3/codes.xlsx')
        expect(downloadLink(2).hasAttribute('download')).toBe(true)
        expect(downloadLink(2).tabIndex).toBe(-1)
        expect(rowCodesUrl).toHaveBeenCalledWith(12, 3)
        // Не нанесено: «Нанести» не нажата; «Отправить» недоступна с причиной.
        expect(applyButton(2).getAttribute('aria-pressed')).toBe('false')
        expect(applyButton(2).tabIndex).toBe(-1)
        expect(sendButton(2).disabled).toBe(true)
        expect(sendButton(2).getAttribute('data-tip')).toBe('Сначала нанесите коды')
        expect(stageTd(3).textContent).toBe('Получена')
        cleanup()
      }
    })

    it('сотрудник: у строки с кодами — только «Скачать» и «Изменить»; у строки без кодов — корзина (заказ можно править)', async () => {
      for (const actor of [importer, admin]) {
        await openFile(owned(), actor)
        expect(opsLabels(3)).toEqual(['Скачать коды строки 2', 'Изменить строку 2'])
        expect(opsLabels(2)).toEqual(['Удалить строку 1'])
        expect(screen.queryByRole('button', { name: /^Коды строки \d+ нанесены$/ })).toBeNull()
        expect(screen.queryByRole('button', { name: /^Отправить строку/ })).toBeNull()
        cleanup()
      }
    })

    it('клиент без входа: администратор наносит и отправляет за него; заказ самого клиента или закрытый — нет; импортёр, который заказ только ведёт, — тоже нет', async () => {
      const data = (stages: Record<number, Partial<MarkingRow>> = {}, extra: Partial<MarkingFile> = {}) =>
        owned(stages, { clientOrder: false, createdBy: 7, clientId: 9, clientName: 'ТОО Обувь', clientNoLogin: true, ...extra })
      setApplied.mockResolvedValue(data({ 3: { applied: true } }))
      cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
      send.mockRejectedValue(new TypeError('Failed to fetch'))
      byKey.mockResolvedValue({} as Shipment)
      const { user } = await openFile(data(), admin)
      expect(opsLabels(3)).toEqual(['Скачать коды строки 2', 'Коды строки 2 нанесены', 'Отправить строку 2 логистике', 'Изменить строку 2'])
      expect(within(sidePanel('Передачи')).getByText('Клиент ТОО Обувь не входит в систему: коды наносите и отправляете вы')).toBeTruthy()

      // Несохранённая правка уходит до отметки и не теряется.
      await chooseOne(user, 'Пол', 4, 'Женский')
      await user.click(applyButton(2))
      await waitFor(() => expect(setApplied).toHaveBeenCalledWith(12, 3, true))
      expect(saveFile.mock.invocationCallOrder[0]).toBeLessThan(setApplied.mock.invocationCallOrder[0])

      await user.click(sendButton(2))
      const box = screen.getByRole('dialog', { name: 'Отправить логистике' })
      await pickCargo(user, box, 'Карго Восток')
      await user.click(within(box).getByRole('button', { name: 'Отправить' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(byKey).toHaveBeenCalledWith(send.mock.calls[0][2], 12)
      expect(fileShipments).toHaveBeenCalledWith(12)
      expect(shipments).not.toHaveBeenCalled()
      cleanup()

      for (const extra of [{ clientOrder: true }, { marksOpenedAt: null }, { clientNoLogin: false }]) {
        await openFile(data({}, extra), admin)
        expect(opsLabels(3)).toEqual(['Скачать коды строки 2', 'Изменить строку 2'])
        cleanup()
      }
      // Импортёр ведёт этот заказ, но создал его не он: только обрабатывает — ни «нанести», ни «отправить», ни вкладки «Передачи».
      await openFile(data(), importer)
      expect(opsLabels(3)).toEqual(['Скачать коды строки 2', 'Изменить строку 2'])
      expect(screen.queryByRole('tab', { name: /^Передачи/ })).toBeNull()
      expect(screen.queryByText(/не входит в систему/)).toBeNull()
    })

    it('импортёр в заказе, который создал сам (клиент входит): наносит и отправляет, в том числе сразу в свою приёмку; администратору и ведущему — нет', async () => {
      const data = (stages: Record<number, Partial<MarkingRow>> = {}, extra: Partial<MarkingFile> = {}) =>
        owned(stages, { clientOrder: false, createdBy: importer.id, clientId: 9, clientName: 'ТОО Обувь', clientNoLogin: false, ...extra })
      cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
      const sendDirect = vi.mocked(shipmentsApi.sendDirect).mockResolvedValue({} as Shipment)
      const { user } = await openFile(data({ 3: { applied: true } }), importer)
      expect(opsLabels(3)).toEqual(['Скачать коды строки 2', 'Коды строки 2 нанесены', 'Отправить строку 2', 'Изменить строку 2'])
      expect(screen.queryByText(/не входит в систему/)).toBeNull()

      const sent = data({ 3: { applied: true } }, { shippedRows: [3], codePath: { 3: { shipped: 2, accepted: 2, importer: 2, circulated: 0, handed: 0 } } })
      file.mockResolvedValue(sent)
      fileShipments.mockResolvedValue([{ id: 4, directId: 11, status: 'accepted', note: '', clientId: 9, clientName: 'ТОО Обувь', cargoId: 0, cargoName: 'Без логистики', codeCount: 2,
        createdAt: '2026-12-24T10:00:00Z', decidedAt: '2026-12-24T10:00:00Z', rejectedBySystem: false, cargoDeleted: false,
        items: [{ fileId: 12, fileName: 'заказ.xlsx', sourceRow: 3, name: 'Кеды', article: '', sizes: '', count: 2, status: 'accepted' }] }])
      await user.click(screen.getByRole('button', { name: 'Отправить строку 2' }))
      await user.click(await screen.findByRole('radio', { name: /^Себе, без логистики/ }))
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Отправить' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(sendDirect.mock.calls).toEqual([[[{ fileId: 12, sourceRow: 3, count: 2 }], expect.any(String)]])
      expect(send).not.toHaveBeenCalled()
      // Номер — накладной в «Приёмке», ссылка ведёт на неё.
      expect(await screen.findByRole('button', { name: /^Без логистики, накладная № 11 от / })).toBeTruthy()
      expect(within(sidePanel('Передачи')).getByRole('link', { name: 'Открыть в приёмке' }).getAttribute('href')).toBe('/marking/importer-shipments?id=11')
      expect(['.mk-transfer-head', '.mk-transfer-to'].map((part) => sidePanel('Передачи').querySelector(part)?.textContent)).toEqual(['Накладная № 11Принято', 'Без логистики'])
      cleanup()

      for (const [actor, extra] of [[admin, {}], [importer, { createdBy: 7 }], [importer, { clientId: null, clientName: '' }]] as const) {
        await openFile(data({}, extra), actor)
        expect(opsLabels(3)).toEqual(['Скачать коды строки 2', 'Изменить строку 2'])
        cleanup()
      }
    })

    describe('импортёр в своём заказе за клиента без входа: пока идёт отметка «нанесены» и после ответа', () => {
      const acting = (stages: Record<number, Partial<MarkingRow>> = {}) => owned(stages, { clientOrder: false, createdBy: importer.id, clientId: 9, clientName: 'ТОО Обувь', clientNoLogin: true })
      // Отметка строки 2 отправлена, ответ ждёт finish.
      async function applying() {
        let finish: (next: MarkingFile) => void = () => undefined
        setApplied.mockReturnValue(new Promise((resolve) => { finish = resolve }))
        fireEvent.click(applyButton(2))
        await waitFor(() => expect(setApplied).toHaveBeenCalledWith(12, 3, true))
        return (next: MarkingFile) => act(async () => finish(next))
      }
      function typeSizes(value: string) {
        openCellSync('Размеры', 2)
        const input = within(dialog('Размеры')).getByRole('textbox')
        fireEvent.change(input, { target: { value } })
        fireEvent.keyDown(input, { key: 'Enter' })
      }
      const REFUSED = 'Правка не внесена: дождитесь, пока закончится текущее действие, и повторите'

      it('открытое окошко закрыто; корзина, «Удалить» и «Статус» недоступны; правка — сообщение, значение прежнее, запроса нет; ответ пришёл — всё снова доступно', async () => {
        await openFile(acting(), importer)
        fireEvent.click(rowBox(1))
        const buttons = () => [screen.getByRole('button', { name: 'Удалить строку 1' }), within(pickBar() as HTMLElement).getByRole('button', { name: 'Удалить' }), stageButton()].map((button) => (button as HTMLButtonElement).disabled)
        expect(buttons()).toEqual([false, false, false])
        openCellSync('Размеры', 2)

        const finish = await applying()
        noDialog()
        expect(buttons()).toEqual([true, true, true])
        expect(screen.queryByText(REFUSED)).toBeNull()
        typeSizes('37')
        expect(screen.getByText(REFUSED)).toBeTruthy()
        expect(tableCell(2, 'Размеры')).toBe('36-40')

        await finish(acting({ 3: { applied: true } }))
        expect(saveFile).not.toHaveBeenCalled()
        expect(applyButton(2).getAttribute('aria-pressed')).toBe('true')
        expect(buttons()).toEqual([false, false, false])
        typeSizes('37')
        expect(tableCell(2, 'Размеры')).toBe('37')
      })

      it.each([['той же таблицей', null, 'Пол, строка 3'], ['без строки, которую удалил другой', 2, null]] as const)('ответ пришёл %s — активная ячейка, выделение и окошко: остались или сняты', async (_, gone, active) => {
        await openFile(acting(), importer)
        const finish = await applying()
        openCellSync('Пол', 4)
        expect([activeCell(), selected()]).toEqual(['Пол, строка 3', ['Пол, строка 3']])

        const next = acting({ 3: { applied: true } })
        await finish({ ...next, rows: next.rows.filter((row) => row.sourceRow !== gone) })
        expect(activeCell()).toBe(active)
        expect(selected()).toEqual(active ? [active] : [])
        expect(screen.queryByRole('dialog') !== null).toBe(active !== null)
      })
    })

    it('нанесено: «Снять отметку…» нажата, «Отправить» доступна, статус «Коды нанесены»', async () => {
      await openFile(owned({ 3: { applied: true } }), client)
      expect(applyButton(2).getAttribute('data-tip')).toBe('Снять отметку «нанесены», строка 2')
      expect(applyButton(2).getAttribute('aria-pressed')).toBe('true')
      expect(sendButton(2).disabled).toBe(false)
      expect(sendButton(2).getAttribute('data-tip')).toBe('Отправить строку 2 логистике')
      expect(stageTd(3).textContent).toBe('Коды нанесены')
      expect(stageBadge(3).className).toBe('badge ok')
    })

    it('все коды строки отправлены — «Отправить» недоступна: «Коды строки уже отправлены»; часть — доступна, уходит остаток', async () => {
      cargos.mockResolvedValue([{ id: 4, name: 'Карго' }])
      await openFile(owned({ 3: { applied: true } }, { codePath: { 3: { shipped: 2, accepted: 0, importer: 0, circulated: 0, handed: 0 } } }), client)
      expect(sendButton(2).disabled).toBe(true)
      expect(sendButton(2).getAttribute('data-tip')).toBe('Коды строки уже отправлены')
      expect(stageTd(3).textContent).toBe('Отправлено логистике')
      cleanup()

      const { user } = await openFile(owned({ 3: { applied: true } }, { codePath: { 3: { shipped: 1, accepted: 0, importer: 0, circulated: 0, handed: 0 } } }), client)
      expect(sendButton(2).disabled).toBe(false)
      await user.click(sendButton(2))
      expect(await within(sendDialog()).findByText('Отправится строка 2 (1 код)')).toBeTruthy()
    })

    it('коды ушли до появления отметки: все — «нанесены», «Нанести» недоступна; часть — можно нанести', async () => {
      const path = (shipped: number) => ({ codePath: { 3: { shipped, accepted: 0, importer: 0, circulated: 0, handed: 0 } } })
      await openFile(owned({}, path(2)), client)
      expect([applyButton(2).disabled, applyButton(2).getAttribute('aria-pressed')]).toEqual([true, 'true'])
      expect(applyButton(2).getAttribute('data-tip')).toBe('Коды строки уже отправлены: отметку не снять')
      cleanup()

      await openFile(owned({}, path(1)), client)
      expect([applyButton(2).disabled, applyButton(2).getAttribute('aria-pressed')]).toEqual([false, 'false'])
      expect(sendButton(2).getAttribute('data-tip')).toBe('Сначала нанесите коды')
    })

    it('логистика приняла коды строки — статус «Принято логистикой» (часть — «N/M»), а не «Отправлено логистике»', async () => {
      for (const actor of [client, supplier]) {
        await openFile(owned({ 3: { applied: true } }, { codePath: { 3: { shipped: 2, accepted: 1, importer: 0, circulated: 0, handed: 0 } } }), actor)
        expect(stageTd(3).textContent).toBe('Принято логистикой 1/2')
        expect(stageBadge(3).className).toBe('badge info')
        cleanup()

        await openFile(owned({ 3: { applied: true } }, { codePath: { 3: { shipped: 2, accepted: 2, importer: 0, circulated: 0, handed: 0 } } }), actor)
        expect(stageTd(3).textContent).toBe('Принято логистикой')
        expect(stageBadge(3).className).toBe('badge ok')
        cleanup()
      }
    })

    it('коды у клиента и в обороте — «У клиента» / «Введено в оборот»; старых названий в таблице нет', async () => {
      await openFile(owned({ 3: { applied: true } }, { codePath: { 3: { shipped: 2, accepted: 2, importer: 2, circulated: 2, handed: 2 } } }), client)
      expect(stageTd(3).textContent).toBe('У клиента')
      cleanup()

      await openFile(owned({ 3: { applied: true } }, { codePath: { 3: { shipped: 2, accepted: 2, importer: 2, circulated: 1, handed: 0 } } }), client)
      expect(stageTd(3).textContent).toBe('Введено в оборот 1/2')
      const table = stageTd(3).closest('table')?.textContent ?? ''
      for (const old of ['Передано клиенту', 'В обороте', 'Введены в оборот', 'Коды высланы']) expect(table).not.toContain(old)
    })

    it('«Нанести» → подтверждение → setApplied, ответ сервера на странице; отказ в подтверждении — запроса нет', async () => {
      const { user } = await openFile(owned(), client)
      confirmSpy.mockReturnValueOnce(false)
      await user.click(applyButton(2))
      expect(confirmSpy).toHaveBeenLastCalledWith('Коды строки 2 нанесены?')
      expect(setApplied).not.toHaveBeenCalled()

      setApplied.mockResolvedValue(owned({ 3: { applied: true } }))
      await user.click(applyButton(2))

      expect(setApplied).toHaveBeenCalledWith(12, 3, true)
      await waitFor(() => expect(stageTd(3).textContent).toBe('Коды нанесены'))
      expect(applyButton(2).getAttribute('aria-pressed')).toBe('true')
      expect(sendButton(2).disabled).toBe(false)
    })

    it('«Снять отметку»: подтверждение «Снять отметку у строки N?», setApplied(…, false); 409 — ошибка видна, отметка прежняя', async () => {
      const { user } = await openFile(owned({ 3: { applied: true } }), client)
      setApplied.mockRejectedValue(Object.assign(new Error('Коды строки уже у логистики'), { status: 409 }))

      await user.click(applyButton(2))

      expect(confirmSpy).toHaveBeenLastCalledWith('Снять отметку у строки 2?')
      expect(setApplied).toHaveBeenCalledWith(12, 3, false)
      expect(await screen.findByText('Коды строки уже у логистики')).toBeTruthy()
      expect(applyButton(2).getAttribute('aria-pressed')).toBe('true')
      expect(applyButton(2).disabled).toBe(false)
      expect(stageTd(3).textContent).toBe('Коды нанесены')
    })

    it('окно «Отправить логистике»: даже одна логистика сначала не выбрана, «Отправить» недоступна; после выбора — send, окно закрыто, файл перечитан', async () => {
      cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
      const { user } = await openFile(owned({ 3: { applied: true } }), client)
      send.mockResolvedValue({} as Awaited<ReturnType<typeof shipmentsApi.send>>)

      await user.click(sendButton(2))

      const box = sendDialog()
      expect(await within(box).findByText('Отправится строка 2 (2 кода)')).toBeTruthy()
      const radio = within(within(box).getByRole('radiogroup', { name: 'Кому' })).getByRole('radio', { name: 'Карго Восток' }) as HTMLInputElement
      expect(radio.checked).toBe(false)
      expect(dialogButton('Отправить').disabled).toBe(true)
      expect(dialogButton('Отмена').disabled).toBe(false)
      expect(send).not.toHaveBeenCalled()

      await user.click(radio)
      expect(radio.checked).toBe(true)
      expect(dialogButton('Отправить').disabled).toBe(false)

      file.mockResolvedValue(owned({ 3: { applied: true } }, { codePath: { 3: { shipped: 2, accepted: 0, importer: 0, circulated: 0, handed: 0 } } }))
      await user.click(dialogButton('Отправить'))

      expect(send).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith(4, [{ fileId: 12, sourceRow: 3, count: 2 }], expect.any(String))
      expect((send.mock.calls[0][2] as string).length).toBeGreaterThan(0)
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      await waitFor(() => expect(stageTd(3).textContent).toBe('Отправлено логистике'))
      expect(file).toHaveBeenCalledTimes(2)
      expect(sendButton(2).getAttribute('data-tip')).toBe('Коды строки уже отправлены')
    })

    it('несколько логистик — «Отправить» недоступна до выбора; ошибка отправки — в окне, окно открыто; «Отмена» закрывает', async () => {
      cargos.mockResolvedValue([{ id: 4, name: 'Карго А' }, { id: 5, name: 'Карго Б' }])
      send.mockRejectedValue(Object.assign(new Error('Коды строки не нанесены'), { status: 400 }))
      const { user } = await openFile(owned({ 3: { applied: true } }), client)

      await user.click(sendButton(2))
      const radios = await within(sendDialog()).findAllByRole('radio') as HTMLInputElement[]
      expect(radios.map((radio) => radio.checked)).toEqual([false, false])
      expect(dialogButton('Отправить').disabled).toBe(true)

      await user.click(within(sendDialog()).getByRole('radio', { name: 'Карго Б' }))
      await user.click(dialogButton('Отправить'))

      expect(send).toHaveBeenCalledWith(5, [{ fileId: 12, sourceRow: 3, count: 2 }], expect.any(String))
      expect((await within(sendDialog()).findByRole('alert')).textContent).toBe('Коды строки не нанесены')
      expect(dialogButton('Отправить').disabled).toBe(false)
      expect(file).toHaveBeenCalledTimes(1)
      // Ответ сервера получен — передачи точно нет, по ключу не ищется.
      expect(byKey).not.toHaveBeenCalled()

      await user.click(dialogButton('Отмена'))
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('ключ повтора — один на окно: повтор после ошибки — с тем же ключом; новое окно — новый ключ', async () => {
      cargos.mockResolvedValue([{ id: 4, name: 'Карго' }])
      send.mockRejectedValue(Object.assign(new Error('Логистика отключена'), { status: 400 }))
      const { user } = await openFile(owned({ 3: { applied: true } }), client)

      await user.click(sendButton(2))
      await within(sendDialog()).findByText('Отправится строка 2 (2 кода)')
      await pickCargo(user, sendDialog(), 'Карго')
      await user.click(dialogButton('Отправить'))
      await within(sendDialog()).findByRole('alert')
      await user.click(dialogButton('Отправить'))
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
      const first = send.mock.calls[0][2] as string
      expect(first).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
      expect(send.mock.calls[1][2]).toBe(first)

      await user.click(dialogButton('Отмена'))
      await user.click(sendButton(2))
      await within(sendDialog()).findByText('Отправится строка 2 (2 кода)')
      await pickCargo(user, sendDialog(), 'Карго')
      await user.click(dialogButton('Отправить'))
      await waitFor(() => expect(send).toHaveBeenCalledTimes(3))
      expect(send.mock.calls[2][2]).not.toBe(first)
    })

    it('ответ на отправку потерян: передача найдена по ключу — успех (окно закрыто, файл перечитан); не найдена — ошибка в окне', async () => {
      cargos.mockResolvedValue([{ id: 4, name: 'Карго' }])
      send.mockRejectedValue(new TypeError('Failed to fetch'))
      byKey.mockResolvedValueOnce(null)
      const { user } = await openFile(owned({ 3: { applied: true } }), client)

      await user.click(sendButton(2))
      await within(sendDialog()).findByText('Отправится строка 2 (2 кода)')
      await pickCargo(user, sendDialog(), 'Карго')
      await user.click(dialogButton('Отправить'))
      expect(await within(sendDialog()).findByRole('alert')).toBeTruthy()
      const key = send.mock.calls[0][2] as string
      expect(byKey).toHaveBeenLastCalledWith(key)
      expect(file).toHaveBeenCalledTimes(1)

      byKey.mockResolvedValueOnce({} as Awaited<ReturnType<typeof shipmentsApi.byKey>>)
      file.mockResolvedValue(owned({ 3: { applied: true } }, { codePath: { 3: { shipped: 2, accepted: 0, importer: 0, circulated: 0, handed: 0 } } }))
      await user.click(dialogButton('Отправить'))

      expect(send.mock.calls[1][2]).toBe(key)
      expect(byKey).toHaveBeenCalledTimes(2)
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      await waitFor(() => expect(stageTd(3).textContent).toBe('Отправлено логистике'))
      expect(file).toHaveBeenCalledTimes(2)
    })

    it('нанесено и часть кодов отправлена — снять отметку нельзя: кнопка недоступна, «Коды строки уже отправлены: отметку не снять»', async () => {
      await openFile(owned({ 3: { applied: true } }, { codePath: { 3: { shipped: 1, accepted: 0, importer: 0, circulated: 0, handed: 0 } } }), client)
      expect(applyButton(2).disabled).toBe(true)
      expect(applyButton(2).getAttribute('data-tip')).toBe('Коды строки уже отправлены: отметку не снять')
      expect(sendButton(2).disabled).toBe(false)
      cleanup()

      await openFile(owned({ 3: { applied: true } }), client)
      expect(applyButton(2).disabled).toBe(false)
      expect(applyButton(2).getAttribute('data-tip')).toBe('Снять отметку «нанесены», строка 2')
    })

    it('логистики нет — «Нет логистики», «Отправить» недоступна', async () => {
      cargos.mockResolvedValue([])
      const { user } = await openFile(owned({ 3: { applied: true } }), client)

      await user.click(sendButton(2))

      expect(await within(sendDialog()).findByText('Нет логистики')).toBeTruthy()
      expect(dialogButton('Отправить').disabled).toBe(true)
      expect(send).not.toHaveBeenCalled()
    })

    it('значки без подписей: «Скачать» — стрелка вниз, «Нанести» — штрихкод в рамке (нанесено — зелёная рамка с галочкой), «Отправить» — грузовик', async () => {
      await openFile(owned(), client)
      expect(downloadLink(2).querySelector('svg path')?.getAttribute('d')).toBe(iconPaths.Download)
      expect(downloadLink(2).textContent).toBe('')
      // Не нанесено — штрихкод в рамке.
      const flag = applyButton(2).querySelector('svg.mk-flag') as SVGElement
      expect(flag.classList.contains('on')).toBe(false)
      expect(flag.querySelector('path')?.getAttribute('d')).toBe(iconPaths.Barcode)
      expect(applyButton(2).textContent).toBe('')
      expect(sendButton(2).querySelector('svg path')?.getAttribute('d')).toBe(iconPaths.Truck)
      expect(sendButton(2).textContent).toBe('')
      cleanup()

      await openFile(owned({ 3: { applied: true } }), client)
      const on = applyButton(2).querySelector('svg.mk-flag') as SVGElement
      expect(on.classList.contains('on')).toBe(true)
      expect(on.querySelector('path')?.getAttribute('d')).toBe(iconPaths.BarcodeCheck)
      expect(applyButton(2).getAttribute('aria-pressed')).toBe('true')
    })

    // Строка 2 файла: 3 кода, нанесены; 3: 2 кода, не нанесены; 4: 4 кода, нанесены, 1 отправлен; 5: 1 код, нанесён и отправлен.
    const mixed = () => owned({ 2: { stage: 'received', marks: 3, applied: true }, 4: { stage: 'received', marks: 4, applied: true }, 5: { stage: 'received', marks: 1, applied: true } },
      { codePath: { 4: { shipped: 1, accepted: 0, importer: 0, circulated: 0, handed: 0 }, 5: { shipped: 1, accepted: 0, importer: 0, circulated: 0, handed: 0 } } })

    describe('выбор строк с кодами', () => {
      const rowBox = (n: number) => screen.getByRole('checkbox', { name: `Выбрать строку ${n}` }) as HTMLInputElement
      const headBox = () => screen.getByRole('checkbox', { name: 'Выбрать все показанные строки' }) as HTMLInputElement
      const bar = () => pickBar() as HTMLElement
      // Подписи кнопок и ссылок панели по порядку (у кнопки с индикатором — видимая подпись, у значка — aria-label).
      const barItems = () => [...bar().querySelectorAll('a, button')].map((item) => item.getAttribute('aria-label')
        ?? item.querySelector('.btn-swap > [aria-hidden="false"]')?.textContent ?? item.textContent)
      const barButton = (name: string | RegExp) => within(bar()).getByRole('button', { name }) as HTMLButtonElement
      const APPLY = /^Нанести коды · /, SEND = /^Отправить логистике · /

      it('только чтение и есть коды — галочки в «№» (та же ширина, mk-pick) у владельца; без кодов — нет', async () => {
        for (const actor of [client, supplier]) {
          await openFile(owned(), actor)
          expect([1, 2, 3, 4].map((n) => rowBox(n).checked)).toEqual([false, false, false, false])
          expect(headBox()).toBeTruthy()
          expect(grid().classList.contains('mk-pick')).toBe(true)
          expect(pickBar()).toBeNull()
          cleanup()
        }
        await openFile(led({ clientOrder: true, marksOpenedAt: '2026-12-14T10:00:00Z' }), client)
        expect(within(grid()).queryAllByRole('checkbox')).toEqual([])
        expect(grid().classList.contains('mk-pick')).toBe(false)
      })

      it('строка отмечена — кнопки шапки про неё: владелец — «Скачать коды» и шаг её кодов; модератор — «Скачать коды» и «Удалить»; ведущий импортёр — ещё «Статус»', async () => {
        for (const actor of [client, supplier]) {
          await openFile(owned(), actor)
          fireEvent.click(rowBox(2))
          expect(bar().querySelector('span')?.textContent).toBe('Выбрано: 1 строка')
          // Коды строки не нанесены — отправлять нечего: кнопки «Отправить» нет. Кнопок про весь заказ рядом тоже нет.
          expect(barItems()).toEqual(['Снять выбор', 'Скачать коды · 1', 'Нанести коды · 1'])
          expect([...headActions().querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual(['/api/marking/files/12/codes.xlsx?rows=3'])
          cleanup()
        }

        await openFile(owned(), moderator)
        fireEvent.click(rowBox(2))
        expect(barItems()).toEqual(['Снять выбор', 'Удалить', 'Скачать коды · 1'])
        fireEvent.click(barButton('Снять выбор'))
        expect(pickBar()).toBeNull()
        expect(rowBox(2).checked).toBe(false)
        cleanup()

        // Импортер ведёт заказ (правит) — «Статус» и «Удалить», затем «Скачать коды».
        await openFile(owned(), importer)
        fireEvent.click(rowBox(2))
        expect(barItems()).toEqual(['Снять выбор', 'Статус', 'Удалить', 'Скачать коды · 1'])
      })

      it('строку отметили, пока идёт «Нанести коды» всего заказа, — индикатор на кнопке остаётся', async () => {
        setAppliedRows.mockReturnValue(new Promise(() => undefined))
        // Не нанесена только строка 3 файла (строка 2 таблицы).
        const { user } = await openFile(mixed(), client)
        await user.click(within(headActions()).getByRole('button', { name: APPLY }))

        fireEvent.click(rowBox(2))

        expect(barItems()).toEqual(['Снять выбор', 'Скачать коды · 1', 'Отмечаем…'])
      })

      it('«Скачать коды · N» — один Excel кодов отмеченных строк с кодами, N — сколько таких строк; без отметок — «Скачать коды» без числа, про все строки; у отмеченных нет кодов — кнопки нет', async () => {
        await openFile(owned(), client)
        fireEvent.click(rowBox(1))
        fireEvent.click(rowBox(2))
        const link = within(bar()).getByRole('link', { name: 'Скачать коды · 1' }) as HTMLAnchorElement
        // Строка 2 файла без кодов в адрес не входит.
        expect(link.getAttribute('href')).toBe('/api/marking/files/12/codes.xlsx?rows=3')
        expect(link.hasAttribute('download')).toBe(true)
        expect(codesUrl).toHaveBeenLastCalledWith(12, [3])

        fireEvent.click(rowBox(2))
        expect(barItems()).toEqual(['Снять выбор'])
        cleanup()

        await openFile(mixed(), client)
        expect(within(headActions()).getByRole('link', { name: 'Скачать коды' }).getAttribute('href')).toBe('/api/marking/files/12/codes.xlsx?rows=2,3,4,5')
        fireEvent.click(rowBox(2))
        expect(within(bar()).getByRole('link', { name: 'Скачать коды · 1' }).getAttribute('href')).toBe('/api/marking/files/12/codes.xlsx?rows=3')
        fireEvent.click(headBox())
        expect((within(bar()).getByRole('link', { name: 'Скачать коды · 4' }) as HTMLAnchorElement).getAttribute('href')).toBe('/api/marking/files/12/codes.xlsx?rows=2,3,4,5')
      })

      it('«Нанести коды · N» — подтверждение, setAppliedRows только с ненанесёнными отмеченными строками, файл из ответа; отказ — запроса нет', async () => {
        const { user } = await openFile(mixed(), client)
        fireEvent.click(headBox())
        // Из четырёх отмеченных не нанесена одна, нанесённых с остатком — две.
        expect(barItems()).toEqual(['Снять выбор', 'Скачать коды · 4', 'Отправить логистике · 2', 'Нанести коды · 1'])
        confirmSpy.mockReturnValueOnce(false)
        await user.click(barButton(APPLY))
        expect(confirmSpy).toHaveBeenLastCalledWith('Коды нанесены у строк: 1?')
        expect(setAppliedRows).not.toHaveBeenCalled()

        const after = mixed()
        after.rows = after.rows.map((row) => row.sourceRow === 3 ? { ...row, applied: true } : row)
        setAppliedRows.mockResolvedValue(after)
        await user.click(barButton(APPLY))

        expect(setAppliedRows).toHaveBeenCalledWith(12, [3], true)
        expect(setApplied).not.toHaveBeenCalled()
        await waitFor(() => expect(stageTd(3).textContent).toBe('Коды нанесены'))
        expect(applyButton(2).getAttribute('aria-pressed')).toBe('true')
        // Выбор остаётся — тут же «Отправить» тем же строкам.
        expect(bar().querySelector('span')?.textContent).toBe('Выбрано: 4 строки')
        expect(barItems()).toEqual(['Снять выбор', 'Скачать коды · 4', 'Отправить логистике · 3'])
        expect(barButton(SEND).disabled).toBe(false)
      })

      it('после «Нанести коды» (кнопкой шапки и флажком в строке) выбор, фильтр столбца и активная ячейка остаются; «Отправить» сразу доступна тем же строкам', async () => {
        cargos.mockResolvedValue([{ id: 4, name: 'Карго' }])
        const { user } = await openFile(mixed(), client)
        // Фильтр «Торговая марка» без Adidas — видны строки 2–4 файла.
        await openFilter(user, 'Торговая марка')
        await user.click(valueBox('«Adidas»'))
        await user.click(showButton())
        expect(filterOn('Торговая марка')).toBe(true)
        await user.click(cellButton('Пол', 2))
        fireEvent.click(headBox())
        expect(bar().querySelector('span')?.textContent).toBe('Выбрано: 3 строки')

        const after = mixed()
        after.rows = after.rows.map((row) => row.sourceRow === 3 ? { ...row, applied: true } : row)
        setAppliedRows.mockResolvedValue(after)
        await user.click(barButton(APPLY))
        await waitFor(() => expect(applyButton(2).getAttribute('aria-pressed')).toBe('true'))

        expect(bar().querySelector('span')?.textContent).toBe('Выбрано: 3 строки')
        expect([1, 2, 3].map((n) => rowBox(n).checked)).toEqual([true, true, true])
        expect(filterOn('Торговая марка')).toBe(true)
        expect(tableRow(2).querySelector('td.mk-active')).toBeTruthy()
        expect(barButton(SEND).disabled).toBe(false)
        await user.click(barButton(SEND))
        expect(await within(screen.getByRole('dialog', { name: 'Отправить логистике' })).findByText('Отправятся строки 1–3 (8 кодов)')).toBeTruthy()
        await user.click(screen.getByRole('button', { name: 'Отмена' }))

        // Флажок в строке — тоже без сброса.
        const unapplied = mixed()
        unapplied.rows = unapplied.rows.map((row) => row.sourceRow === 3 ? { ...row, applied: false } : row)
        setApplied.mockResolvedValue(unapplied)
        await user.click(applyButton(2))
        await waitFor(() => expect(applyButton(2).getAttribute('aria-pressed')).toBe('false'))
        expect(bar().querySelector('span')?.textContent).toBe('Выбрано: 3 строки')
        expect(filterOn('Торговая марка')).toBe(true)
        expect(tableRow(2).querySelector('td.mk-active')).toBeTruthy()
      })

      it('«Нанести коды» нет: отмеченные уже нанесены, отправлены или без кодов; ошибка сервера — видна', async () => {
        const { user } = await openFile(mixed(), client)
        fireEvent.click(rowBox(1))
        expect(barItems()).toEqual(['Снять выбор', 'Скачать коды · 1', 'Отправить логистике · 1'])
        cleanup()

        // Коды ушли без отметки — наносить нечего.
        await openFile(owned({}, { codePath: { 3: { shipped: 2, accepted: 0, importer: 0, circulated: 0, handed: 0 } } }), client)
        fireEvent.click(rowBox(2))
        expect(barItems()).toEqual(['Снять выбор', 'Скачать коды · 1'])
        cleanup()

        await openFile(owned(), client)
        fireEvent.click(rowBox(1))
        expect(barItems()).toEqual(['Снять выбор'])
        cleanup()

        await openFile(owned(), client)
        setAppliedRows.mockRejectedValue(Object.assign(new Error('Коды строки 3 не выданы'), { status: 409 }))
        fireEvent.click(rowBox(2))
        await user.click(barButton(APPLY))
        expect(await screen.findByText('Коды строки 3 не выданы')).toBeTruthy()
        expect(applyButton(2).getAttribute('aria-pressed')).toBe('false')
      })

      it('«Отправить» — окно на несколько строк: нанесённые с остатком, исключения и итог; send одной передачей, выбор снят, файл перечитан', async () => {
        cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
        send.mockResolvedValue({} as Awaited<ReturnType<typeof shipmentsApi.send>>)
        const { user } = await openFile(mixed(), client)
        fireEvent.click(headBox())

        await user.click(barButton(SEND))

        const box = screen.getByRole('dialog', { name: 'Отправить логистике' })
        // Строка 2 файла — 3 кода, строка 4 — остаток 3 из 4; строка 3 не нанесена, строка 5 отправлена целиком.
        expect(await within(box).findByText('Отправятся строки 1, 3 (6 кодов)')).toBeTruthy()
        expect(within(box).getByText('Строка 2: сначала отметьте «Коды нанесены»')).toBeTruthy()
        expect(within(box).getByText('Строка 4 уже отправлена')).toBeTruthy()

        file.mockResolvedValue(mixed())
        await pickCargo(user, box, 'Карго Восток')
        await user.click(within(box).getByRole('button', { name: 'Отправить' }))

        expect(send).toHaveBeenCalledTimes(1)
        expect(send).toHaveBeenCalledWith(4, [{ fileId: 12, sourceRow: 2, count: 3 }, { fileId: 12, sourceRow: 4, count: 3 }], expect.any(String))
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        await waitFor(() => expect(file).toHaveBeenCalledTimes(2))
        await waitFor(() => expect(pickBar()).toBeNull())
        expect(headBox().checked).toBe(false)
      })

      it('«Отправить»: без исключений — только итог; одна строка — заголовок как у строки; нечего отправлять — кнопки нет', async () => {
        cargos.mockResolvedValue([{ id: 4, name: 'Карго' }])
        const { user } = await openFile(mixed(), client)
        fireEvent.click(rowBox(1))
        fireEvent.click(rowBox(3))
        await user.click(barButton(SEND))
        const box = screen.getByRole('dialog', { name: 'Отправить логистике' })
        expect(await within(box).findByText('Отправятся строки 1, 3 (6 кодов)')).toBeTruthy()
        expect(within(box).queryByText(/уже отправлен|сначала отметьте/)).toBeNull()
        await user.click(within(box).getByRole('button', { name: 'Отмена' }))

        fireEvent.click(rowBox(1))
        await user.click(barButton(SEND))
        expect(await within(screen.getByRole('dialog', { name: 'Отправить логистике' })).findByText('Отправится строка 3 (3 кода)')).toBeTruthy()
        await user.click(screen.getByRole('button', { name: 'Отмена' }))

        // Только ненанесённая — сначала «Нанести коды»; только отправленная целиком или без кодов — шага нет.
        fireEvent.click(rowBox(3))
        fireEvent.click(rowBox(2))
        expect(barItems()).toEqual(['Снять выбор', 'Скачать коды · 1', 'Нанести коды · 1'])
        fireEvent.click(rowBox(2))
        fireEvent.click(rowBox(4))
        expect(barItems()).toEqual(['Снять выбор', 'Скачать коды · 1'])
        cleanup()

        await openFile(owned(), client)
        fireEvent.click(rowBox(1))
        expect(barItems()).toEqual(['Снять выбор'])
        expect(send).not.toHaveBeenCalled()
      })
    })

    describe('шапка, когда подготовка позади (у каждой строки коды или отказ)', () => {
      const ALL_CODES = '/api/marking/files/12/codes.xlsx?rows=2,3,4,5'
      const codes = { stage: 'received', marks: 2 } as const
      const gone = { shipped: 2, accepted: 0, importer: 0, circulated: 0, handed: 0 }
      // У всех строк по 2 кода, ни один не нанесён; stages — поверх.
      const ready = (stages: Record<number, Partial<MarkingRow>> = {}, extra: Partial<MarkingFile> = {}) =>
        owned(Object.fromEntries([2, 3, 4, 5].map((row) => [row, { ...codes, ...stages[row] }])), extra)
      const appliedAll = { 2: { applied: true }, 3: { applied: true }, 4: { applied: true }, 5: { applied: true } }
      // Заказ, который импортёр 8 создал для клиента 9 и не отправлял на модерацию.
      const ownByImporter = { sent: false, clientOrder: false, createdBy: importer.id, clientId: 9, clientName: 'ТОО Обувь', clientNoLogin: false, importerActs: true }
      const downloadAll = () => within(headActions()).queryByRole('link', { name: 'Скачать коды' }) as HTMLAnchorElement | null
      // Кнопки шапки с подписью (без значков), по порядку; у кнопки с индикатором — видимая подпись.
      const stepButtons = () => within(headActions()).queryAllByRole('button').filter((button) => !button.classList.contains('icon-button'))
      const stepLabels = () => stepButtons().map((button) => button.querySelector('.btn-swap > [aria-hidden="false"]')?.textContent ?? button.textContent)
      const stepButton = (label: string) => stepButtons()[stepLabels().indexOf(label)] as HTMLButtonElement
      const rail = () => document.querySelector('.mk-side-rail')

      beforeEach(() => localStorage.removeItem('marking.sideHidden'))
      afterEach(() => localStorage.removeItem('marking.sideHidden'))

      it.each<[string, () => MarkingFile, string[], string, boolean]>([
        ['ничего не нанесено', () => ready(), ['Нанесение, 0 из 4 строк — текущий шаг', 'Отправка логистике, 0 из 4 строк — впереди'], 'Нанесение · 0 из 4 строк', false],
        // Строка, ушедшая целиком, нанесена и без отметки; отправлена — только когда ушли все её коды.
        ['часть нанесена и отправлена', () => mixed(), ['Нанесение, 3 из 4 строк — текущий шаг', 'Отправка логистике, 1 из 4 строк — впереди'], 'Нанесение · 3 из 4 строк', false],
        ['всё нанесено', () => ready(appliedAll), ['Нанесение, 4 из 4 строк — пройдено', 'Отправка логистике, 0 из 4 строк — текущий шаг'], 'Отправка логистике · 0 из 4 строк', false],
        ['всё отправлено, отметок нет', () => ready({}, { codePath: { 2: gone, 3: gone, 4: gone, 5: gone } }), ['Нанесение, 4 из 4 строк — пройдено', 'Отправка логистике, 4 из 4 строк — пройдено'], 'Всё отправлено логистике', true],
        ['отклонённые строки не в счёт', () => ready({ 2: { stage: 'rejected', marks: 0 }, 4: { stage: 'rejected', marks: 0 }, 5: { stage: 'rejected', marks: 0 } }), ['Нанесение, 0 из 1 строки — текущий шаг', 'Отправка логистике, 0 из 1 строки — впереди'], 'Нанесение · 0 из 1 строки', false],
      ])('путь — подготовка и коды пройдены, дальше нанесение и отправка с числом строк: %s', async (_, result, stops, now, done) => {
        await openFile(result(), client)
        expect(pathNames()).toEqual(['Подготовка — пройдено', 'Коды получены — пройдено', ...stops])
        expect(pathNow()).toBe(now)
        expect(path().querySelector('.mk-path-now')?.classList.contains('done')).toBe(done)
        expect(within(path()).queryAllByRole('button')).toEqual([])
      })

      it('все коды приняты клиентом — «Все коды у клиента» всем, кто видит шапку; часть ждёт приёмки или передана не клиенту заказа — как раньше', async () => {
        const handed = { shipped: 2, accepted: 2, importer: 2, circulated: 2, handed: 2 }
        const paths = (last: Partial<CodePath> = {}) => ({ codePath: { 2: handed, 3: handed, 4: handed, 5: { ...handed, ...last } } })
        for (const actor of [client, importer, admin]) {
          await openFile(ready({}, paths()), actor)
          expect(pathNow()).toBe('Все коды у клиента')
          cleanup()
        }
        // У отклонённой строки кодов нет — не в счёт.
        await openFile(ready({ 5: { stage: 'rejected', marks: 0 } }, { codePath: { 2: handed, 3: handed, 4: handed } }), client)
        expect(pathNow()).toBe('Все коды у клиента')
        cleanup()
        for (const last of [{ handed: 1, clientWaiting: 1 }, { recipient: 'ТОО Другой' }]) {
          await openFile(ready({}, paths(last)), client)
          expect(pathNow()).toBe('Всё отправлено логистике')
          cleanup()
        }
      })

      it('хоть одна строка ещё без решения — путь подготовки, «Скачать коды» и кнопок шага нет', async () => {
        await openFile(ready({ 5: { stage: 'processing', marks: 0 } }), client)
        expect(pathStates()).toBe('Вопросы: пройдено · Проверка: пройдено · На модерацию: текущий шаг')
        expect(headActions()).toBeNull()
        expect(screen.queryByRole('link', { name: 'Скачать коды' })).toBeNull()
      })

      it('коды выданы, но маркировки закрыты (заказ вернули на правку) — путь подготовки, «Отправить на модерацию» в меню; «Скачать коды» и кнопок шага нет', async () => {
        await openFile(ready({ 2: { applied: true } }, { ...ownByImporter, marksOpenedAt: null, returnedAt: '2026-12-15T10:00:00Z' }), importer)
        expect(pathStates()).toBe('Вопросы: пройдено · Проверка: пройдено · Наименование: пройдено · По правилу: пройдено')
        expect(pathNow()).toBe('Подготовка пройдена')
        expect(moreLabels()).toEqual(['Оценить по фото', 'Отправить на модерацию'])
        expect(downloadAll()).toBeNull()
        expect(stepLabels()).toEqual(['Скопировать для сайта'])
      })

      it('«Скачать коды» — ссылка на Excel всех строк с кодами (без отклонённых): у владельца, администратора, модератора и импортёра, который заказ ведёт', async () => {
        for (const [actor, extra] of [[client, {}], [supplier, {}], [admin, {}], [moderator, {}], [importer, {}]] as const) {
          await openFile(ready({}, extra), actor)
          expect(downloadAll()?.getAttribute('href')).toBe(ALL_CODES)
          expect(downloadAll()?.hasAttribute('download')).toBe(true)
          cleanup()
        }
        await openFile(ready({ 3: { stage: 'rejected', marks: 0 } }), client)
        expect(downloadAll()?.getAttribute('href')).toBe('/api/marking/files/12/codes.xlsx?rows=2,4,5')
      })

      it('«Нанести коды · N» — подтверждение, setAppliedRows по всем ненанесённым строкам; дальше главная — «Отправить логистике · N»; отказ — запроса нет', async () => {
        const { user } = await openFile(ready({ 4: { applied: true } }, { codePath: { 5: gone } }), client)
        // Строка 4 нанесена, 5 ушла целиком — наносить 2 и 3.
        expect(stepLabels()).toEqual(['Отправить логистике · 1', 'Нанести коды · 2'])
        confirmSpy.mockReturnValueOnce(false)
        await user.click(stepButton('Нанести коды · 2'))
        expect(confirmSpy).toHaveBeenLastCalledWith('Коды нанесены у строк: 2?')
        expect(setAppliedRows).not.toHaveBeenCalled()

        setAppliedRows.mockResolvedValue(ready(appliedAll, { codePath: { 5: gone } }))
        await user.click(stepButton('Нанести коды · 2'))
        expect(setAppliedRows.mock.calls).toEqual([[12, [2, 3], true]])
        await waitFor(() => expect(stepLabels()).toEqual(['Отправить логистике · 3']))
        expect(stepButton('Отправить логистике · 3').classList.contains('secondary')).toBe(false)
        expect(pathNow()).toBe('Отправка логистике · 1 из 4 строк')
      })

      it('пока отметка идёт — «Отмечаем…», кнопка недоступна; ошибка сервера видна, кнопка снова доступна', async () => {
        const { user } = await openFile(ready(), client)
        const answer = deferred()
        setAppliedRows.mockImplementation(async () => { await answer.promise; return ready() })
        await user.click(stepButton('Нанести коды · 4'))
        await waitFor(() => expect(stepLabels()).toEqual(['Отмечаем…']))
        expect(stepButton('Отмечаем…').disabled).toBe(true)

        await act(async () => answer.reject(new Error('Коды строки уже у логистики')))
        expect(await screen.findByText('Коды строки уже у логистики')).toBeTruthy()
        expect(stepButton('Нанести коды · 4').disabled).toBe(false)
      })

      it('есть и что наносить, и что отправлять — обе кнопки, отправка второстепенной; «Отправить логистике» — окно с остатком всех нанесённых строк', async () => {
        cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
        send.mockResolvedValue({} as Awaited<ReturnType<typeof shipmentsApi.send>>)
        const { user } = await openFile(mixed(), client)
        expect(stepLabels()).toEqual(['Отправить логистике · 2', 'Нанести коды · 1'])
        expect(stepButtons().map((button) => button.classList.contains('secondary'))).toEqual([true, false])

        await user.click(stepButton('Отправить логистике · 2'))
        expect(await within(sendDialog()).findByText('Отправятся строки 1, 3 (6 кодов)')).toBeTruthy()
        expect(within(sendDialog()).getByText('Строка 2: сначала отметьте «Коды нанесены»')).toBeTruthy()
        await pickCargo(user, sendDialog(), 'Карго Восток')
        await user.click(dialogButton('Отправить'))
        expect(send.mock.calls).toEqual([[4, [{ fileId: 12, sourceRow: 2, count: 3 }, { fileId: 12, sourceRow: 4, count: 3 }], expect.any(String)]])
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      })

      it('всё отправлено — кнопок шага нет, «Скачать коды» остаётся', async () => {
        await openFile(ready(appliedAll, { codePath: { 2: gone, 3: gone, 4: gone, 5: gone } }), client)
        expect(stepLabels()).toEqual([])
        expect(downloadAll()?.getAttribute('href')).toBe(ALL_CODES)
      })

      it('импортёр в своём заказе — «Отправить коды · N» и остановка «Отправка кодов»; всё ушло — «Все коды отправлены»', async () => {
        cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
        const { user } = await openFile(ready(appliedAll, ownByImporter), importer)
        expect(pathNames().slice(2)).toEqual(['Нанесение, 4 из 4 строк — пройдено', 'Отправка кодов, 0 из 4 строк — текущий шаг'])
        expect(stepLabels()).toEqual(['Отправить коды · 4'])
        await user.click(stepButton('Отправить коды · 4'))
        expect(await within(screen.getByRole('dialog', { name: 'Отправить коды' })).findByText('Отправятся строки 1–4 (8 кодов)')).toBeTruthy()
        cleanup()

        await openFile(ready(appliedAll, { ...ownByImporter, codePath: { 2: gone, 3: gone, 4: gone, 5: gone } }), importer)
        expect(pathNow()).toBe('Все коды отправлены')
        expect(stepLabels()).toEqual([])
      })

      it('заказ клиента у администратора и ведущего импортёра — путь есть, кнопок шага нет', async () => {
        // Заказ клиента он сам отправляет логистике; у импортёра остановка всегда «Отправка кодов».
        for (const [actor, sending] of [[admin, 'Отправка логистике'], [importer, 'Отправка кодов']] as const) {
          await openFile(mixed(), actor)
          expect(pathNow()).toBe('Нанесение · 3 из 4 строк')
          expect(pathNames()[3]).toBe(`${sending}, 1 из 4 строк — впереди`)
          expect(stepLabels()).toEqual([])
          expect(downloadAll()).toBeTruthy()
          cleanup()
        }
      })

      it('клиент в заказе, который создал для него импортёр: путь и «Скачать коды» есть, кнопок шага в шапке нет — ход импортёра; кнопки в строках остаются', async () => {
        await openFile(ready({ 2: { applied: true } }, ownByImporter), client)
        expect(pathNames().slice(2)).toEqual(['Нанесение, 1 из 4 строк — текущий шаг', 'Отправка кодов, 0 из 4 строк — впереди'])
        expect(downloadAll()?.getAttribute('href')).toBe(ALL_CODES)
        expect(stepLabels()).toEqual([])
        expect(opsLabels(2)).toEqual(['Скачать коды строки 1', 'Коды строки 1 нанесены', 'Отправить строку 1 логистике'])
        // Отмеченным строкам — как кнопками в строках: клиент наносит и отправляет их и не в свой ход.
        fireEvent.click(rowBox(2))
        expect(stepLabels()).toEqual(['Нанести коды · 1'])
        fireEvent.click(rowBox(1))
        expect(stepLabels()).toEqual(['Отправить логистике · 1', 'Нанести коды · 1'])
        cleanup()

        // Тот же заказ у автора-импортёра — обе кнопки.
        await openFile(ready({ 2: { applied: true } }, ownByImporter), importer)
        expect(stepLabels()).toEqual(['Отправить коды · 1', 'Нанести коды · 3'])
      })

      it('администратор за клиента без входа — «Отправка логистике» и кнопки шага; заказ создал импортёр или клиент входит — кнопок нет', async () => {
        const noLogin = { clientOrder: false, createdBy: 7, clientId: 9, clientName: 'ТОО Обувь', clientNoLogin: true }
        await openFile(ready({ 2: { applied: true } }, noLogin), admin)
        expect(pathNames()[3]).toBe('Отправка логистике, 0 из 4 строк — впереди')
        expect(stepLabels()).toEqual(['Отправить логистике · 1', 'Нанести коды · 3'])
        // Отмечена нанесённая строка — её шаг и то, что администратор делает со строками сам.
        fireEvent.click(rowBox(1))
        expect(stepLabels()).toEqual(['Статус', 'Удалить', 'Отправить логистике · 1'])
        cleanup()

        // Подпись не зависит от того, остался ли шаг: всё ушло — «Всё отправлено логистике».
        await openFile(ready({}, { ...noLogin, codePath: { 2: gone, 3: gone, 4: gone, 5: gone } }), admin)
        expect(pathNow()).toBe('Всё отправлено логистике')
        expect(stepLabels()).toEqual([])
        cleanup()

        // Заказ создал импортёр — он мог отправить коды и себе: «Отправка кодов»; клиент входит сам — отправляет логистике он.
        for (const [extra, sending] of [[{ createdBy: importer.id, importerActs: true }, 'Отправка кодов'], [{ clientNoLogin: false }, 'Отправка логистике']] as const) {
          await openFile(ready({ 2: { applied: true } }, { ...noLogin, ...extra }), admin)
          expect(pathNames()[3]).toBe(`${sending}, 0 из 4 строк — впереди`)
          expect(stepLabels()).toEqual([])
          cleanup()
        }
      })

      it('у сотрудника не доделана подготовка (наименования, правило) — в шапке её кнопка, кнопок шага с кодами нет', async () => {
        const nameless = ready({ 2: { applied: true } }, { ...ownByImporter, photoKinds: false })
        nameless.fields = [{ key: 'name', title: 'Наименование' }, ...nameless.fields]
        nameless.rows.forEach((row, i) => { row.cells.name = cell('', i === 0 ? 'Кеды' : '', 'ok') })
        await openFile(nameless, importer)
        expect(stepLabels()).toEqual(['Вписать наименование · 3'])
        expect(downloadAll()).toBeTruthy()
        cleanup()

        await openFile(ready({ 2: { applied: true } }, { ...ownByImporter, rulesApplied: false }), importer)
        expect(stepLabels()).toEqual(['Заполнить по правилу'])
      })

      it('клиент, чей заказ создал сотрудник: до кодов у всех строк пути нет, после — путь кодов и кнопки шага', async () => {
        const staffOrder = { clientOrder: false, createdBy: 6, clientId: 9 }
        await openFile(ready({ 5: { stage: 'processing', marks: 0 } }, staffOrder), client)
        expect(screen.queryByRole('navigation', { name: 'Путь файла' })).toBeNull()
        cleanup()

        await openFile(ready({}, staffOrder), client)
        expect(pathNames()).toEqual(['Подготовка — пройдено', 'Коды получены — пройдено', 'Нанесение, 0 из 4 строк — текущий шаг', 'Отправка логистике, 0 из 4 строк — впереди'])
        expect(stepLabels()).toEqual(['Нанести коды · 4'])
      })

      it('меню «⋯»: «Оценить по фото» и «Отправить на модерацию» — только до кодов у всех строк, после — «Скопировать для сайта» (в шапке её нет)', async () => {
        await openFile(ready({ 5: { stage: 'processing', marks: 0 } }, ownByImporter), importer)
        expect(moreLabels()).toEqual(['Оценить по фото', 'Отправить на модерацию'])
        expect(within(headActions()).getByRole('button', { name: 'Скопировать для сайта' })).toBeTruthy()
        cleanup()

        // И пока есть шаг с кодами, и когда всё отправлено.
        for (const codePath of [{}, { 2: gone, 3: gone, 4: gone, 5: gone }] as MarkingFile['codePath'][]) {
          await openFile(ready({}, { ...ownByImporter, codePath }), importer)
          expect(moreLabels()).toEqual(['Скопировать для сайта'])
          expect(within(headActions()).queryByRole('button', { name: 'Скопировать для сайта' })).toBeNull()
          cleanup()
        }
      })

      it('проверка устарела: в шапке шаг с кодами — «Проверить» в меню; шага нет — «Проверить» главной кнопкой', async () => {
        await openFile(ready({}, { ...ownByImporter, check: null }), importer)
        expect(stepLabels()).toEqual(['Нанести коды · 4'])
        expect(moreItem('Проверить').disabled).toBe(false)
        cleanup()

        await openFile(ready({}, { ...ownByImporter, check: null, codePath: { 2: gone, 3: gone, 4: gone, 5: gone } }), importer)
        expect(stepLabels()).toEqual(['Проверить'])
      })

      it('ни вопросов, ни замечаний — панель свёрнута сама; вкладка полосы открывает её; выбор «скрыть» в localStorage не меняется', async () => {
        const { user } = await openFile(ready(), client)
        expect(rail()).toBeTruthy()
        expect(document.querySelector('.mk-work')?.classList.contains('mk-side-off')).toBe(true)
        expect(localStorage.getItem('marking.sideHidden')).toBeNull()

        await user.click(screen.getByRole('button', { name: 'Показать панель: Передачи' }))
        expect(rail()).toBeNull()
        expect(document.querySelector('.mk-work')?.classList.contains('mk-side-off')).toBe(false)
        expect(screen.getByRole('tabpanel', { name: 'Передачи' })).toBeTruthy()
        expect(localStorage.getItem('marking.sideHidden')).toBeNull()
      })

      it('панель была открыта из-за замечания — после его разбора сама не сворачивается', async () => {
        const { user } = await openFile(ready({}, { ...ownByImporter, check: { ...clean, remarks: [{ rows: [5], field: 'upper', text: 'Не из списка' }] } }), importer)
        expect(rail()).toBeNull()
        await user.click(within(remarksRegion()).getByRole('button', { name: 'Оставить' }))
        expect(remarkTabCount()).toBe(0)
        expect(rail()).toBeNull()
        expect(screen.getByRole('tabpanel', { name: 'Замечания' })).toBeTruthy()
      })

      it.each<[string, () => MarkingFile]>([
        ['остался вопрос', () => { const data = ready(); data.rows[0].cells.gender = cell('', '', 'ask'); return data }],
        ['есть замечание', () => ready({}, { check: { ...clean, remarks: [{ rows: [5], field: 'upper', text: 'Не из списка' }] } })],
        ['не у всех строк коды', () => ready({ 5: { stage: 'processing', marks: 0 } })],
      ])('панель открыта: %s', async (_, result) => {
        await openFile(result(), admin)
        expect(rail()).toBeNull()
        expect(screen.getByRole('tablist', { name: 'Боковая панель' })).toBeTruthy()
      })
    })

    describe('передачи заказа: вкладка «Передачи» и отказ логистики', () => {
      const shipment = (extra: Partial<Shipment>): Shipment => ({
        id: 1, status: 'sent', note: '', clientId: 9, clientName: 'Клиент', cargoId: 4, cargoName: 'Карго Восток', codeCount: 2,
        createdAt: '2026-12-15T10:00:00Z', decidedAt: null, items: [], rejectedBySystem: false, cargoDeleted: false, ...extra,
      })
      const item = (fileId: number, sourceRow: number, count: number, name = 'Кеды') => ({ fileId, fileName: `заказ ${fileId}.xlsx`, sourceRow, name, article: 'A-1', sizes: '36-40', count })
      const cards = () => [...sidePanel('Передачи').querySelectorAll('li.mk-transfer')] as HTMLElement[]
      // Статус строки файла: подпись, тон, подсказка (у «Отклонена» — тот же data-tip на плашке).
      const stage = (sourceRow: number) => { const badge = stageTd(sourceRow).querySelector('.badge') as HTMLElement; return [badge.textContent, badge.className, badge.getAttribute('data-tip')] }
      const byCargo = (note: string) => ['Отклонено логистикой', 'badge error', `Причина: ${note}`]
      const again = (card: HTMLElement) => within(card).queryByRole('button', { name: 'Отправить снова' }) as HTMLButtonElement | null
      // Плашки отказа над таблицей («Логистика … отклонила …», «Передачу отклонила система») больше нет.
      const noBanner = () => expect(screen.queryByText(/отклонил[а]? /)).toBeNull()
      // Отказ логистики по строке 3 файла (2 кода вернулись: codePath пуст).
      const rejected = shipment({ id: 5, status: 'rejected', note: 'Не тот рейс', decidedAt: '2026-12-16T09:00:00Z', items: [item(12, 3, 2)] })

      it('владельцу — вкладка «Передачи»: только передачи этого заказа и его строки, статус, логистика, причина отказа', async () => {
        shipments.mockResolvedValue([
          shipment({ id: 7, status: 'rejected', note: 'Логистика удалена', rejectedBySystem: true, cargoDeleted: true, cargoName: 'Хоргос', decidedAt: '2026-12-17T09:00:00Z', items: [item(12, 3, 2)] }),
          shipment({ id: 6, items: [item(20, 2, 5)] }),
          shipment({ id: 4, status: 'accepted', decidedAt: '2026-12-16T09:00:00Z', items: [item(12, 3, 2, 'Сапоги'), item(20, 4, 3)] }),
        ])
        await openFile(owned({ 3: { applied: true } }), client)
        await waitFor(() => expect(cards()).toHaveLength(2))
        const [system, accepted] = cards()
        expect(system.querySelector('.badge')?.textContent).toBe('Отклонено')
        expect(system.querySelector('.mk-transfer-to')?.textContent).toBe('Хоргос · логистика удалена')
        expect(system.querySelector('.mk-transfer-note')?.textContent).toBe('Отклонила система: Логистика удалена')
        expect(system.querySelector('.mk-transfer-time')?.textContent).toMatch(/^Отправлено.+Отклонено.+/)
        expect(accepted.querySelector('.badge')?.textContent).toBe('Принято')
        // Коды и строки — только этого заказа: позиция заказа 20 не видна.
        expect(['.mk-transfer-head', '.mk-transfer-to'].map((part) => accepted.querySelector(part)?.textContent)).toEqual(['Накладная № 4Принято', 'Карго Восток'])
        expect(accepted.querySelector('summary')?.textContent).toBe('1 товар, 2 кода')
        expect(transferLines(accepted)).toEqual(['Сапоги · A-1 · 36-40 · 2'])
        expect(accepted.querySelector('.mk-transfer-note')).toBeNull()
        cleanup()

        shipments.mockResolvedValue([shipment({ id: 6, items: [item(20, 2, 5)] })])
        await openFile(owned(), client)
        expect(await within(sidePanel('Передачи')).findByText('Передач пока нет')).toBeTruthy()
      })

      it('состав — свёрнутая таблица «Товар / Размеры / Кодов»: «N товаров, M кодов», «Всего» — когда строк больше одной; пары размеров не рвутся', async () => {
        shipments.mockResolvedValue([
          shipment({ id: 8, items: [{ ...item(12, 3, 8), sizes: '40-1, 41-2' }, item(12, 4, 5, 'Сапоги')] }),
          shipment({ id: 7, items: [item(12, 3, 2)] }),
        ])
        await openFile(owned(), client)
        await waitFor(() => expect(cards()).toHaveLength(2))
        const [two, one] = cards()
        expect(cards().map((card) => card.querySelector('summary')?.textContent)).toEqual(['2 товара, 13 кодов', '1 товар, 2 кода'])
        expect(cards().map((card) => card.querySelector('details')?.open)).toEqual([false, false])
        expect(transferLines(two)).toEqual(['Кеды · A-1 · 40-1, 41-2 · 8', 'Сапоги · A-1 · 36-40 · 5'])
        expect([...two.querySelectorAll('tbody td span')].map((pair) => pair.textContent)).toEqual(['40-1', '41-2', '36-40'])
        expect(two.querySelector('tfoot')?.textContent).toBe('Всего13')
        expect(one.querySelector('tfoot')).toBeNull()
      })

      it('у каждой передачи — «Скачать накладную» по адресу накладной', async () => {
        shipments.mockResolvedValue([rejected, shipment({ id: 4, items: [item(12, 3, 2)] })])
        await openFile(owned({ 3: { applied: true } }), client)
        await waitFor(() => expect(cards()).toHaveLength(2))
        expect(cards().map((card) => within(card).getByRole('link', { name: 'Скачать накладную' }).getAttribute('href')))
          .toEqual(['/api/marking/shipments/5/waybill.xlsx', '/api/marking/shipments/4/waybill.xlsx'])
        expect(within(cards()[0]).getByRole('link', { name: 'Скачать накладную' }).hasAttribute('download')).toBe(true)
        // На кнопке — короткое «Накладная» (полная подпись — в подсказке и для скринридера).
        expect(cards().map((card) => { const link = within(card).getByRole('link', { name: 'Скачать накладную' }); return [link.textContent, link.getAttribute('data-tip')] }))
          .toEqual([['Накладная', 'Скачать накладную'], ['Накладная', 'Скачать накладную']])
      })

      it('сотруднику вкладки «Передачи», статуса отказа и «Отправить снова» нет, передачи не загружаются', async () => {
        shipments.mockResolvedValue([rejected])
        for (const actor of [importer, admin]) {
          await openFile(owned({ 3: { applied: true } }), actor)
          expect(within(screen.getByRole('tablist', { name: 'Боковая панель' })).queryByRole('tab', { name: 'Передачи' })).toBeNull()
          expect(stage(3)).toEqual(['Коды нанесены', 'badge ok', null])
          expect(screen.queryByRole('button', { name: 'Отправить снова' })).toBeNull()
          noBanner()
          cleanup()
        }
        expect(shipments).not.toHaveBeenCalled()
      })

      it('отказ целиком — в статусе строки с причиной в подсказке, плашки над таблицей нет; «Отправить снова» в карточке — окно со строками отказа; после отправки статус — «Отправлено логистике», кнопка пропадает', async () => {
        cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
        send.mockResolvedValue({} as Awaited<ReturnType<typeof shipmentsApi.send>>)
        shipments.mockResolvedValue([rejected])
        const { user } = await openFile(owned({ 3: { applied: true } }), client)

        await waitFor(() => expect(stage(3)).toEqual(byCargo('Не тот рейс')))
        noBanner()
        await user.click(again(cards()[0])!)
        expect(await within(sendDialog()).findByText('Отправится строка 2 (2 кода)')).toBeTruthy()

        file.mockResolvedValue(owned({ 3: { applied: true } }, { codePath: { 3: { shipped: 2, accepted: 0, importer: 0, circulated: 0, handed: 0 } } }))
        shipments.mockResolvedValue([shipment({ id: 8, createdAt: '2026-12-17T10:00:00Z', items: [item(12, 3, 2)] }), rejected])
        await pickCargo(user, sendDialog(), 'Карго Восток')
        await user.click(dialogButton('Отправить'))

        expect(send).toHaveBeenCalledWith(4, [{ fileId: 12, sourceRow: 3, count: 2 }], expect.any(String))
        await waitFor(() => expect(shipments).toHaveBeenCalledTimes(2))
        await waitFor(() => expect(stage(3)).toEqual(['Отправлено логистике', 'badge ok', null]))
        expect(cards().map(again)).toEqual([null, null])
        expect(cards().map((card) => card.querySelector('.badge')?.textContent)).toEqual(['Ждёт приёмки', 'Отклонено'])
      })

      // Решение логистики по строке (приёмка по строкам).
      const decidedItem = (base: ReturnType<typeof item>, status: Shipment['status'], note = '', decidedAt: string | null = '2026-12-16T09:00:00Z') => ({ ...base, status, note, decidedAt, bySystem: false })

      it('приёмка по строкам: «Принимается N/M» и «Принято частично»; решения строк разные — у каждой строки статус, у отклонённой — причина', async () => {
        shipments.mockResolvedValue([
          shipment({ id: 9, items: [decidedItem(item(12, 3, 2), 'accepted'), decidedItem(item(12, 4, 1), 'sent', '', null), decidedItem(item(12, 5, 1), 'sent', '', null)] }),
          shipment({ id: 8, status: 'accepted', decidedAt: '2026-12-16T09:00:00Z', items: [decidedItem(item(12, 3, 2), 'accepted'), decidedItem(item(12, 4, 1, 'Сапоги'), 'rejected', 'Брак')] }),
        ])
        await openFile(owned(), client)
        await waitFor(() => expect(cards()).toHaveLength(2))
        const [partly, accepted] = cards()
        expect(partly.querySelector('.badge')?.textContent).toBe('Принимается 1/3')
        expect(transferLines(partly)).toEqual(['Кеды · A-1 · принята · 36-40 · 2', 'Кеды · A-1 · ждёт приёмки · 36-40 · 1', 'Кеды · A-1 · ждёт приёмки · 36-40 · 1'])
        expect(partly.querySelector('.mk-transfer-time')?.textContent).toMatch(/^Отправлено[^П]+$/)

        expect(accepted.querySelector('.badge')?.textContent).toBe('Принято частично')
        expect(transferLines(accepted)).toEqual(['Кеды · A-1 · принята · 36-40 · 2', 'Сапоги · A-1 · отклонена · 36-40 · 1', 'Причина: «Брак»'])
        expect(accepted.querySelector('.mk-transfer-time')?.textContent).toMatch(/^Отправлено.+Принято.+/)
        expect(accepted.querySelector('.mk-transfer-note')).toBeNull()
        // У строк свои статусы — состав раскрыт сразу: свёрнутым отказ строки не видно.
        expect(cards().map((card) => card.querySelector('details')?.open)).toEqual([true, true])
      })

      it('отклонена часть строк — статус только у них, по времени отказа строки; «Отправить снова» — только отклонённые строки', async () => {
        cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
        send.mockResolvedValue({} as Awaited<ReturnType<typeof shipmentsApi.send>>)
        const partly = shipment({ id: 5, status: 'accepted', decidedAt: '2026-12-16T09:00:00Z', items: [
          decidedItem(item(12, 3, 2), 'rejected', 'Брак', '2026-12-16T08:00:00Z'), decidedItem(item(12, 4, 3), 'accepted'),
        ] })
        const rows = { 3: { applied: true }, 4: { stage: 'received' as const, marks: 3, applied: true } }
        const accepted = { shipped: 3, accepted: 3, importer: 0, circulated: 0, handed: 0 }
        shipments.mockResolvedValue([partly])
        const { user } = await openFile(owned(rows, { codePath: { 4: accepted } }), client)

        await waitFor(() => expect(stage(3)).toEqual(byCargo('Брак')))
        expect(stage(4)).toEqual(['Принято логистикой', 'badge ok', null])
        await user.click(again(cards()[0])!)
        await pickCargo(user, sendDialog(), 'Карго Восток')
        await user.click(dialogButton('Отправить'))
        expect(send).toHaveBeenCalledWith(4, [{ fileId: 12, sourceRow: 3, count: 2 }], expect.any(String))
        cleanup()

        // Строку 3 отправили снова после её отказа (08:00), хоть и раньше решения всей передачи (09:00), — отказа нет.
        shipments.mockResolvedValue([shipment({ id: 6, createdAt: '2026-12-16T08:30:00Z', items: [item(12, 3, 2)] }), partly])
        await openFile(owned(rows, { codePath: { 3: { shipped: 2, accepted: 0, importer: 0, circulated: 0, handed: 0 }, 4: accepted } }), client)
        await waitFor(() => expect(cards()).toHaveLength(2))
        expect(stage(3)).toEqual(['Отправлено логистике', 'badge ok', null])
        expect(cards().map(again)).toEqual([null, null])
      })

      it('причины у строк разные — у каждой своя в подсказке; без причины — без подсказки; «Отправить снова» шлёт обе строки, ненанесённую окно называет', async () => {
        cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
        send.mockResolvedValue({} as Awaited<ReturnType<typeof shipmentsApi.send>>)
        shipments.mockResolvedValue([shipment({ id: 7, status: 'rejected', decidedAt: '2026-12-16T09:00:00Z', items: [
          decidedItem(item(12, 3, 2), 'rejected', 'Брак'), decidedItem(item(12, 4, 3), 'rejected', 'Не тот размер'), decidedItem(item(12, 5, 1), 'rejected'),
        ] })])
        const { user } = await openFile(owned({ 3: { applied: true }, 4: { stage: 'received', marks: 3, applied: true }, 5: { stage: 'received', marks: 1 } }), client)
        await waitFor(() => expect(stage(3)).toEqual(byCargo('Брак')))
        expect(stage(4)).toEqual(byCargo('Не тот размер'))
        // Строка 5 не нанесена — всё равно отклонена.
        expect(stage(5)).toEqual(['Отклонено логистикой', 'badge error', null])

        await user.click(again(cards()[0])!)
        const box = screen.getByRole('dialog', { name: /^Отправить логистике/ })
        expect(within(box).getByText('Строка 4: сначала отметьте «Коды нанесены»')).toBeTruthy()
        await pickCargo(user, box, 'Карго Восток')
        await user.click(within(box).getByRole('button', { name: 'Отправить' }))
        expect(send).toHaveBeenCalledWith(4, [{ fileId: 12, sourceRow: 3, count: 2 }, { fileId: 12, sourceRow: 4, count: 3 }], expect.any(String))
      })

      it('кто отклонил — по строкам: логистика — «Отклонено логистикой», система — «Отклонено системой» с её причиной', async () => {
        const rows = { 3: { applied: true }, 4: { stage: 'received' as const, marks: 3, applied: true } }
        const system = { ...decidedItem(item(12, 4, 3), 'rejected', 'Логистика удалена'), bySystem: true }
        const mixed = shipment({ id: 5, status: 'rejected', note: 'Логистика удалена', rejectedBySystem: true, decidedAt: '2026-12-16T09:00:00Z', items: [
          decidedItem(item(12, 3, 2), 'rejected', 'Брак', '2026-12-16T08:00:00Z'), system,
        ] })
        shipments.mockResolvedValue([mixed])
        await openFile(owned(rows), client)
        await waitFor(() => expect(stage(3)).toEqual(byCargo('Брак')))
        expect(stage(4)).toEqual(['Отклонено системой', 'badge error', 'Логистика удалена'])
        noBanner()
        cleanup()

        // Строку 4 отправили снова — отказ остался только у строки 3.
        shipments.mockResolvedValue([shipment({ id: 6, createdAt: '2026-12-16T09:30:00Z', items: [item(12, 4, 3)] }), mixed])
        await openFile(owned(rows, { codePath: { 4: { shipped: 3, accepted: 0, importer: 0, circulated: 0, handed: 0 } } }), client)
        await waitFor(() => expect(stage(3)).toEqual(byCargo('Брак')))
        expect(stage(4)).toEqual(['Отправлено логистике', 'badge ok', null])
        expect(cards().map((card) => again(card) !== null)).toEqual([false, true])
      })

      it('две отклонённые передачи с разными строками — статус у обеих строк, у каждой карточки своя «Отправить снова» со своими строками', async () => {
        cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
        shipments.mockResolvedValue([
          shipment({ id: 6, createdAt: '2026-12-15T11:00:00Z', status: 'rejected', note: 'Брак', decidedAt: '2026-12-16T10:00:00Z', items: [item(12, 4, 3)] }), rejected,
        ])
        const { user } = await openFile(owned({ 3: { applied: true }, 4: { stage: 'received', marks: 3, applied: true } }), client)
        await waitFor(() => expect(stage(3)).toEqual(byCargo('Не тот рейс')))
        expect(stage(4)).toEqual(byCargo('Брак'))
        noBanner()

        await user.click(again(cards()[0])!)
        expect(await within(sendDialog()).findByText('Отправится строка 3 (3 кода)')).toBeTruthy()
        await user.click(dialogButton('Отмена'))
        await user.click(again(cards()[1])!)
        expect(await within(sendDialog()).findByText('Отправится строка 2 (2 кода)')).toBeTruthy()
      })

      it('строку после отказа отправили снова: новую передачу тоже отклонили — самый поздний отказ, кнопка у его карточки; ждёт приёмки — отказа нет', async () => {
        const shippedPart = { codePath: { 3: { shipped: 1, accepted: 0, importer: 0, circulated: 0, handed: 0 } } }
        shipments.mockResolvedValue([shipment({ id: 8, createdAt: '2026-12-17T10:00:00Z', status: 'rejected', decidedAt: '2026-12-17T12:00:00Z', note: 'Поздно', items: [item(12, 3, 1)] }), rejected])
        await openFile(owned({ 3: { applied: true } }, shippedPart), client)
        // Прежний «Не тот рейс» перекрыт передачей 8; отказ важнее «Отправлено логистике 1/2».
        await waitFor(() => expect(stage(3)).toEqual(byCargo('Поздно')))
        expect(cards().map((card) => again(card) !== null)).toEqual([true, false])
        cleanup()

        // Обе передачи созданы до отказов (подходят обе) — причина более позднего, в каком бы порядке они ни пришли.
        const late = shipment({ id: 8, createdAt: '2026-12-15T11:00:00Z', status: 'rejected', decidedAt: '2026-12-17T12:00:00Z', note: 'Поздно', items: [item(12, 3, 1)] })
        for (const list of [[late, rejected], [rejected, late]]) {
          shipments.mockResolvedValue(list)
          await openFile(owned({ 3: { applied: true } }), client)
          await waitFor(() => expect(stage(3)).toEqual(byCargo('Поздно')))
          expect(cards().map((card) => again(card) !== null)).toEqual(list.map((one) => one === late))
          cleanup()
        }

        shipments.mockResolvedValue([shipment({ id: 8, createdAt: '2026-12-17T10:00:00Z', items: [item(12, 3, 1)] }), rejected])
        await openFile(owned({ 3: { applied: true } }, shippedPart), client)
        await waitFor(() => expect(cards()).toHaveLength(2))
        expect(stage(3)).toEqual(['Отправлено логистике 1/2', 'badge info', null])
        expect(cards().map(again)).toEqual([null, null])
      })

      it('отметка нанесения снята — строка всё равно «Отклонено логистикой», «Отправить снова» недоступна с причиной', async () => {
        shipments.mockResolvedValue([rejected])
        await openFile(owned(), client)
        await waitFor(() => expect(stage(3)).toEqual(byCargo('Не тот рейс')))
        expect(again(cards()[0])!.disabled).toBe(true)
        expect(again(cards()[0])!.getAttribute('data-tip')).toBe('Сначала нанесите коды')
      })

      describe('приехало не всё', () => {
        const TEXT = 'Приехало не всё: нет 15272-010. Причина: «Не приехала»'
        // Строка 3 файла: 120 кодов, логистика приняла 108 — коробка на 12 кодов не приехала.
        const short = shipment({ id: 5, status: 'accepted', decidedAt: '2026-12-16T09:00:00Z', items: [{ ...decidedItem(item(12, 3, 120), 'accepted', 'Не приехала'), missing: 12, missingBoxes: ['15272-010'] }] })
        const partly = (shipped: number) => owned({ 3: { marks: 120, applied: true } }, { codePath: { 3: { shipped, accepted: 108, importer: 0, circulated: 0, handed: 0 } } })

        it('клиент видит «108 из 120», коробку и причину; «Отправить снова» — на остаток; остаток отправлен — отказ закрыт', async () => {
          cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
          send.mockResolvedValue({} as Shipment)
          shipments.mockResolvedValue([short])
          const { user } = await openFile(partly(108), client)

          await waitFor(() => expect(stage(3)).toEqual(['Приехало не всё 108/120', 'badge warn', TEXT]))
          expect(cards()[0].querySelector('.badge')?.textContent).toBe('Принято частично')
          expect(transferLines(cards()[0])).toEqual(['Кеды · A-1 · 36-40 · 108 из 120', TEXT])
          expect(cards()[0].querySelector('details')?.open).toBe(true)

          await user.click(again(cards()[0])!)
          expect(await within(sendDialog()).findByText('Отправится строка 2 (12 кодов)')).toBeTruthy()
          await pickCargo(user, sendDialog(), 'Карго Восток')
          file.mockResolvedValue(partly(120))
          shipments.mockResolvedValue([shipment({ id: 8, createdAt: '2026-12-17T10:00:00Z', items: [item(12, 3, 12)] }), short])
          await user.click(dialogButton('Отправить'))

          expect(send).toHaveBeenCalledWith(4, [{ fileId: 12, sourceRow: 3, count: 12 }], expect.any(String))
          await waitFor(() => expect(stage(3)).toEqual(['Принято логистикой 108/120', 'badge info', null]))
          expect(cards().map(again)).toEqual([null, null])
          // Что не приехало, в прежней накладной видно и дальше.
          expect(cards().map((card) => card.querySelector('.mk-transfer-why')?.textContent)).toEqual([undefined, TEXT])
        })

        it('остаток дослали в ждущую накладную, созданную раньше приёмки, — отказ тоже закрыт', async () => {
          shipments.mockResolvedValue([short, shipment({ id: 4, createdAt: '2026-12-14T10:00:00Z', changedAt: '2026-12-17T10:00:00Z', items: [item(12, 3, 12)] })])
          await openFile(partly(120), client)
          await waitFor(() => expect(cards()).toHaveLength(2))
          expect(stage(3)).toEqual(['Принято логистикой 108/120', 'badge info', null])
          expect(cards().map(again)).toEqual([null, null])
        })
      })

      it('«Изменено» — у накладной, которую меняли после отправки; не меняли или старый сервер — нет', async () => {
        const created = dateTimeText('2026-12-15T10:00:00Z')
        shipments.mockResolvedValue([
          shipment({ id: 8, changedAt: '2026-12-15T12:30:00Z', items: [item(12, 3, 2)] }), shipment({ id: 7, changedAt: null, items: [item(12, 3, 2)] }), shipment({ id: 6, items: [item(12, 3, 2)] }),
        ])
        await openFile(owned(), client)
        await waitFor(() => expect(cards()).toHaveLength(3))
        expect(cards().map((card) => card.querySelector('.mk-transfer-time')?.textContent))
          .toEqual([`Отправлено${created}Изменено${dateTimeText('2026-12-15T12:30:00Z')}`, `Отправлено${created}`, `Отправлено${created}`])
      })

      describe('«Отозвать накладную»', () => {
        const recallAll = (id: number) => screen.queryByRole('button', { name: `Отозвать накладную № ${id}` }) as HTMLButtonElement | null
        const whole = shipment({ id: 7, items: [item(12, 3, 2), item(12, 5, 4)] })
        const partial = shipment({ id: 6, items: [decidedItem(item(12, 2, 2), 'accepted'), decidedItem(item(12, 4, 3), 'sent', '', null), decidedItem(item(12, 5, 4), 'rejected', 'Брак')] })
        const accepted = shipment({ id: 5, status: 'accepted', decidedAt: '2026-12-16T09:00:00Z', items: [item(12, 2, 2)] })

        it.each([['клиент', client], ['поставщик', supplier]])('%s: только у накладной с ждущими строками; отказ в подтверждении — запроса нет; уходят только ждущие строки, всё перечитано', async (_, actor) => {
          file.mockResolvedValue(owned())
          shipments.mockResolvedValue([whole, partial, accepted])
          recall.mockResolvedValue(null)
          const user = userEvent.setup()
          render(<ConfirmProvider><MarkingPage user={actor} fileId={12} onLogout={() => undefined} /></ConfirmProvider>)
          await screen.findByRole('grid')
          await waitFor(() => expect(cards()).toHaveLength(3))
          expect([7, 6, 5].map((id) => recallAll(id) !== null)).toEqual([true, true, false])

          await user.click(recallAll(7)!)
          let ask = screen.getByRole('dialog', { name: 'Отозвать накладную № 7?' })
          expect(ask.querySelector('.modal-body')?.textContent).toBe('Коды вернутся на склад.')
          await user.click(within(ask).getByRole('button', { name: 'Отмена' }))
          expect(recall).not.toHaveBeenCalled()

          // Часть строк уже решена — в запросе только ждущая.
          await user.click(recallAll(6)!)
          ask = screen.getByRole('dialog', { name: 'Отозвать накладную № 6?' })
          expect(ask.querySelector('.modal-body')?.textContent).toBe('Коды ждущих строк вернутся на склад. Принятые и отклонённые строки останутся.')
          shipments.mockResolvedValue([whole, accepted])
          await user.click(within(ask).getByRole('button', { name: 'Отозвать' }))
          expect(recall.mock.calls).toEqual([[6, [{ fileId: 12, sourceRow: 4 }]]])
          await waitFor(() => expect(cards()).toHaveLength(2))
          expect(file).toHaveBeenCalledTimes(2)

          await waitFor(() => expect(recallAll(7)!.disabled).toBe(false))
          await user.click(recallAll(7)!)
          await user.click(within(screen.getByRole('dialog', { name: 'Отозвать накладную № 7?' })).getByRole('button', { name: 'Отозвать' }))
          expect(recall).toHaveBeenLastCalledWith(7, [{ fileId: 12, sourceRow: 3 }, { fileId: 12, sourceRow: 5 }])
        })

        it('логист уже решил (409) — ошибка на странице, передачи перечитаны', async () => {
          shipments.mockResolvedValue([whole])
          recall.mockRejectedValue(Object.assign(new Error('Логист уже принял накладную'), { status: 409 }))
          const { user } = await openFile(owned(), client)
          await waitFor(() => expect(cards()).toHaveLength(1))
          await user.click(recallAll(7)!)
          expect(await screen.findByText('Логист уже принял накладную')).toBeTruthy()
          await waitFor(() => expect(shipments).toHaveBeenCalledTimes(2))
        })

        it('администратору не показывается', async () => {
          fileShipments.mockResolvedValue([whole])
          await openFile(owned(), admin)
          await waitFor(() => expect(document.querySelector('.mk-band')).not.toBeNull())
          expect(screen.queryByRole('button', { name: /^Отозвать накладную/ })).toBeNull()
        })
      })

      describe('строки по накладным', () => {
        const got = (marks: number): Partial<MarkingRow> => ({ stage: 'received', marks, applied: true })
        const way = (shipped: number, accepted = 0) => ({ shipped, accepted, importer: 0, circulated: 0, handed: 0 })
        // Коды у всех строк: №1 (строка 2) — 2, №2 (3) — 2, №3 (4) — 3, №4 (5) — 4. Накладная 4 — №2 (принята) и №4 (ждёт),
        // накладная 7 — №1 (ждёт), передачу 6 с №3 логистика отклонила.
        const billed = (codePath: MarkingFile['codePath'] = { 2: way(2), 3: way(2, 2), 5: way(4) }) => owned({ 2: got(2), 3: got(2), 4: got(3), 5: got(4) }, { codePath })
        const bill4 = shipment({ id: 4, createdAt: '2026-12-13T10:00:00Z', items: [decidedItem(item(12, 3, 2), 'accepted'), decidedItem(item(12, 5, 4), 'sent', '', null)] })
        const bill6 = shipment({ id: 6, createdAt: '2026-12-14T10:00:00Z', status: 'rejected', note: 'Брак', decidedAt: '2026-12-15T10:00:00Z', items: [item(12, 4, 3)] })
        const bill7 = shipment({ id: 7, createdAt: '2026-12-16T10:00:00Z', cargoName: 'Хоргос', items: [item(12, 2, 2)] })
        const BY_BILL = ['Накладная № 4', '2', '4', 'Накладная № 7', '1', 'Ещё не отправлено', '3']
        const BY_FILE = ['1', '2', '3', '4']

        const bands = () => [...grid().querySelectorAll<HTMLElement>('td.mk-band button')]
        // Название полосы: «Накладная № N» из второй строки (первая — имя логистики, у накладных оно общее), без накладной — первая строка.
        const bandName = (el: Element) => el.querySelector('.mk-band-info')?.textContent?.match(/^Накладная № \d+/)?.[0] ?? el.querySelector('b')?.textContent
        const band = (title: string) => bands().find((button) => bandName(button) === title) as HTMLElement
        // Ход приёмки накладной: тон подписи и заполнение полоски; без накладной — null.
        const progress = (button: HTMLElement) => button.querySelector('.progress') && [button.querySelector('.mk-band-side b')?.className, button.querySelector<HTMLElement>('.progress > span')?.style.transform]
        // Таблица сверху вниз: у полосы — название, у строки — её «№».
        const lines = () => within(grid()).getAllByRole('row').slice(1)
          .map((tr) => tr.querySelector('td.mk-band') ? bandName(tr) : (tr as HTMLTableRowElement).cells[0].textContent)
        // Переключатель порядка — в окошке «Вид» нижней строки: открываем его (если закрыто) и ищем; нет накладных — null.
        const orderSwitch = () => {
          if (!screen.queryByRole('dialog', { name: 'Вид' })) fireEvent.click(screen.getByRole('button', { name: 'Вид' }))
          return screen.queryByRole('radiogroup', { name: 'Порядок строк' })
        }
        const pickOrder = (user: Ev, name: string) => user.click(within(orderSwitch() as HTMLElement).getByRole('radio', { name }))
        async function openBilled(actor = client, data = billed()) {
          shipments.mockResolvedValue([bill7, bill6, bill4])
          fileShipments.mockResolvedValue([bill7, bill6, bill4])
          const opened = await openFile(data, actor)
          await waitFor(() => expect(bands().length).toBeGreaterThan(0))
          return opened
        }
        // Фильтр столбца «Торговая марка» без значения value: Nike — №1–№3, Adidas — №4.
        async function without(user: Ev, value: string) {
          await openFilter(user, 'Торговая марка')
          await user.click(valueBox(`«${value}»`))
          await user.click(showButton())
        }

        it('полосы видны сразу: номер, логистика, дата, строки, коды и приёмка; строки под своими накладными, «№» — номера файла', async () => {
          await openBilled()
          expect(lines()).toEqual(BY_BILL)
          expect(bands().map((button) => button.getAttribute('aria-label'))).toEqual([
            'Логистика «Карго Восток», накладная № 4 от 13.12.2026, 2 строки, 6 кодов, Принимается 1 из 2',
            'Логистика «Хоргос», накладная № 7 от 16.12.2026, 1 строка, 2 кода, Ждёт приёмки 0 из 1',
            'Ещё не отправлено, 1 строка, 3 кода, Отклонено логистикой: 1',
          ])
          // То же — видимым текстом, не только подписью кнопки.
          expect(bands().map((button) => button.textContent)).toEqual([
            'Логистика «Карго Восток»Накладная № 4 от 13.12.2026 · 2 строки, 6 кодовПринимается1 из 2',
            'Логистика «Хоргос»Накладная № 7 от 16.12.2026 · 1 строка, 2 кодаЖдёт приёмки0 из 1',
            'Ещё не отправлено1 строка, 3 кодаОтклонено логистикой: 1',
          ])
          expect(bands().map(progress)).toEqual([['info', 'scaleX(0.5)'], ['warn', 'scaleX(0)'], null])
          expect(bands().map((button) => button.querySelector('.badge')?.className)).toEqual([undefined, undefined, 'badge error'])
          expect(bands().map((button) => button.getAttribute('aria-expanded'))).toEqual(['true', 'true', 'true'])
          expect(visibleRows().filter(([title]) => title)).toEqual([['Строка 3 в файле', '2'], ['Строка 5 в файле', '4'], ['Строка 2 в файле', '1'], ['Строка 4 в файле', '3']])
        })

        it('строка, отклонённая модератором (кодов нет), — в «Без кодов» последней: без числа кодов и плашки', async () => {
          shipments.mockResolvedValue([bill4])
          await openFile(owned({ 2: { stage: 'rejected', stageNote: 'Нет фото' }, 3: got(2), 4: got(3), 5: got(4) }, { codePath: { 3: way(2, 2), 5: way(4) } }), client)
          await waitFor(() => expect(lines()).toEqual(['Накладная № 4', '2', '4', 'Ещё не отправлено', '3', 'Без кодов', '1']))
          expect(band('Без кодов').getAttribute('aria-label')).toBe('Без кодов, 1 строка, коды не выданы, отправить нельзя')
          expect(band('Без кодов').textContent).toBe('Без кодов1 строка · коды не выданы, отправить нельзя')
        })

        it('все строки накладной приняты — «Принято»; логистика удалена — пометка у имени; в «Ещё не отправлено» без отказов плашки нет', async () => {
          shipments.mockResolvedValue([shipment({ id: 4, status: 'accepted', cargoName: 'Хоргос', cargoDeleted: true, items: [item(12, 3, 2), item(12, 5, 4)] })])
          await openFile(billed({ 3: way(2, 2), 5: way(4, 4) }), client)
          await waitFor(() => expect(bands().map((button) => button.getAttribute('aria-label'))).toEqual([
            'Логистика «Хоргос» · логистика удалена, накладная № 4 от 15.12.2026, 2 строки, 6 кодов, Принято 2 из 2',
            'Ещё не отправлено, 2 строки, 5 кодов',
          ]))
          expect(bands().map(progress)).toEqual([['ok', 'scaleX(1)'], null])
          expect(band('Ещё не отправлено').querySelector('.badge')).toBeNull()
        })

        it('щелчок по полосе сворачивает и разворачивает её строки; «выбрать все» свёрнутые строки не отмечает', async () => {
          const { user } = await openBilled()
          await user.click(band('Накладная № 4'))
          expect(band('Накладная № 4').getAttribute('aria-expanded')).toBe('false')
          expect(lines()).toEqual(['Накладная № 4', 'Накладная № 7', '1', 'Ещё не отправлено', '3'])

          fireEvent.click(screen.getByRole('checkbox', { name: 'Выбрать все показанные строки' }))
          expect(pickBar()?.querySelector('span')?.textContent).toBe('Выбрано: 2 строки')

          await user.click(band('Накладная № 4'))
          expect(band('Накладная № 4').getAttribute('aria-expanded')).toBe('true')
          expect(lines()).toEqual(BY_BILL)
          expect([1, 2, 3, 4].map((n) => rowBox(n).checked)).toEqual([true, false, true, false])
          expect(pickBar()?.querySelector('span')?.textContent).toBe('Выбрано: 2 строки')
        })

        it('свёрнуты все накладные — «Выбрать все показанные строки» недоступна; развернули одну — снова доступна', async () => {
          const { user } = await openBilled()
          const headBox = () => screen.getByRole('checkbox', { name: 'Выбрать все показанные строки' }) as HTMLInputElement
          expect(headBox().disabled).toBe(false)
          for (const button of bands()) await user.click(button)
          expect(lines()).toEqual(['Накладная № 4', 'Накладная № 7', 'Ещё не отправлено'])
          expect(headBox().disabled).toBe(true)
          expect(headBox().checked).toBe(false)
          await user.click(band('Накладная № 7'))
          expect(headBox().disabled).toBe(false)
        })

        it('«Показано N из M» при фильтре считает и строки свёрнутой накладной', async () => {
          const { user } = await openBilled()
          await without(user, 'Adidas')
          expect(shownStatus()).toBe('Показано 3 из 4 строк')
          await user.click(band('Накладная № 4'))
          expect(lines()).toEqual(['Накладная № 4', 'Накладная № 7', '1', 'Ещё не отправлено', '3'])
          expect(shownStatus()).toBe('Показано 3 из 4 строк')
        })

        it('накладная без подходящих фильтру строк — без полосы; числа остальных полос — по всей накладной', async () => {
          const { user } = await openBilled()
          await without(user, 'Nike')
          expect(lines()).toEqual(['Накладная № 4', '4'])
          expect(band('Накладная № 4').getAttribute('aria-label')).toBe('Логистика «Карго Восток», накладная № 4 от 13.12.2026, 2 строки, 6 кодов, Принимается 1 из 2')
          await user.click(clearFilterButton() as HTMLElement)
          expect(lines()).toEqual(BY_BILL)
        })

        it('«Как в файле Excel» — полос нет, порядок файла, даже если накладная была свёрнута; «По накладным логистики» — снова полосы', async () => {
          const { user } = await openBilled()
          // Переключатель — только в окошке «Вид», в самой нижней строке его нет.
          expect(within(statusBar()).queryByRole('radiogroup')).toBeNull()
          expect(within(orderSwitch() as HTMLElement).getAllByRole('radio').map((radio) => [radio.textContent, radio.getAttribute('aria-checked')])).toEqual([['По накладным логистики', 'true'], ['Как в файле Excel', 'false']])
          await user.click(band('Накладная № 7'))
          await pickOrder(user, 'Как в файле Excel')
          expect(lines()).toEqual(BY_FILE)
          expect(bands()).toEqual([])

          await pickOrder(user, 'По накладным логистики')
          expect(lines()).toEqual(['Накладная № 4', '2', '4', 'Накладная № 7', 'Ещё не отправлено', '3'])
        })

        it('передач нет или все отклонены — ни полос, ни переключателя, порядок файла', async () => {
          for (const list of [[], [bill6]]) {
            shipments.mockResolvedValue(list)
            await openFile(billed({}), client)
            await waitFor(() => expect(cards()).toHaveLength(list.length))
            if (list.length > 0) await waitFor(() => expect(stage(4)).toEqual(byCargo('Брак')))
            else expect(within(sidePanel('Передачи')).getByText('Передач пока нет')).toBeTruthy()
            expect(lines()).toEqual(BY_FILE)
            expect(orderSwitch()).toBeNull()
            cleanup()
          }
        })

        it('администратор — накладные заказа (fileShipments), полосы и «Отклонено логистикой»; вкладки «Передачи» и действий владельца нет', async () => {
          await openBilled(admin)
          expect(fileShipments).toHaveBeenCalledTimes(1)
          expect(fileShipments).toHaveBeenCalledWith(12)
          expect(shipments).not.toHaveBeenCalled()
          expect(lines()).toEqual(BY_BILL)
          expect(orderSwitch()).toBeTruthy()
          expect(stage(4)).toEqual(byCargo('Брак'))
          sidePanel('Строка')
          expect(within(screen.getByRole('tablist', { name: 'Боковая панель' })).queryByRole('tab', { name: 'Передачи' })).toBeNull()
          expect(screen.queryByRole('button', { name: /^Отправить строку|^Коды строки|^Отправить снова$/ })).toBeNull()
        })

        it('администратор: накладные не загрузились — «Не удалось загрузить накладные», «Повторить» запрашивает снова', async () => {
          fileShipments.mockRejectedValueOnce(new Error('Сервер недоступен')).mockResolvedValue([bill7, bill6, bill4])
          const { user } = await openFile(billed(), admin)
          const text = 'Не удалось загрузить накладные: Сервер недоступен'
          expect(await screen.findByText(text)).toBeTruthy()
          expect(lines()).toEqual(BY_FILE)

          await user.click(screen.getByRole('button', { name: 'Повторить' }))
          await waitFor(() => expect(lines()).toEqual(BY_BILL))
          expect(fileShipments).toHaveBeenCalledTimes(2)
          expect(screen.queryByText(text)).toBeNull()
        })

        it('владелец: накладные не загрузились — та же плашка с «Повторить»; открыта вкладка «Передачи» — ошибка только в ней', async () => {
          shipments.mockRejectedValueOnce(new Error('Сервер недоступен')).mockResolvedValue([bill7, bill6, bill4])
          const { user } = await openFile(billed(), client)
          const text = 'Не удалось загрузить накладные: Сервер недоступен'
          expect(await screen.findByText(text)).toBeTruthy()

          expect(within(sidePanel('Передачи')).getByRole('alert').textContent).toContain('Сервер недоступен')
          expect(screen.queryByText(text)).toBeNull()
          expect(screen.getAllByRole('button', { name: 'Повторить' })).toHaveLength(1)

          sidePanel('Строка')
          expect(screen.getByText(text)).toBeTruthy()
          await user.click(screen.getByRole('button', { name: 'Повторить' }))
          await waitFor(() => expect(lines()).toEqual(BY_BILL))
          expect(shipments).toHaveBeenCalledTimes(2)
          expect(screen.queryByText(text)).toBeNull()
        })

        it('импортёр: полос и переключателя нет, передачи не запрашиваются', async () => {
          shipments.mockResolvedValue([bill7, bill6, bill4])
          fileShipments.mockResolvedValue([bill7, bill6, bill4])
          await openFile(billed(), importer)
          await act(async () => undefined)
          expect(lines()).toEqual(BY_FILE)
          expect(orderSwitch()).toBeNull()
          expect(shipments).not.toHaveBeenCalled()
          expect(fileShipments).not.toHaveBeenCalled()
        })

        it('после «Нанести» передачи перечитываются: строка, которую логистика тем временем отклонила, — в «Ещё не отправлено» со статусом отказа', async () => {
          const { user } = await openBilled()
          expect(stage(2)).toEqual(['Отправлено логистике', 'badge ok', null])
          shipments.mockResolvedValue([{ ...bill7, status: 'rejected', note: 'Не тот рейс', decidedAt: '2026-12-17T10:00:00Z' }, bill6, bill4])
          setApplied.mockResolvedValue(billed({ 3: way(2, 2), 5: way(4) }))
          await user.click(applyButton(3))

          await waitFor(() => expect(lines()).toEqual(['Накладная № 4', '2', '4', 'Ещё не отправлено', '1', '3']))
          expect(shipments).toHaveBeenCalledTimes(2)
          expect(stage(2)).toEqual(byCargo('Не тот рейс'))
          expect(band('Ещё не отправлено').getAttribute('aria-label')).toBe('Ещё не отправлено, 2 строки, 5 кодов, Отклонено логистикой: 2')
        })

        it('строку отправили логистике — после перечитывания она под новой накладной', async () => {
          cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
          send.mockResolvedValue({} as Awaited<ReturnType<typeof shipmentsApi.send>>)
          const { user } = await openBilled()
          await user.click(sendButton(3))
          await pickCargo(user, sendDialog(), 'Карго Восток')
          file.mockResolvedValue(billed({ 2: way(2), 3: way(2, 2), 4: way(3), 5: way(4) }))
          shipments.mockResolvedValue([shipment({ id: 9, createdAt: '2026-12-18T10:00:00Z', items: [item(12, 4, 3)] }), bill7, bill6, bill4])
          await user.click(dialogButton('Отправить'))

          await waitFor(() => expect(lines()).toEqual(['Накладная № 4', '2', '4', 'Накладная № 7', '1', 'Накладная № 9', '3']))
          expect(band('Накладная № 9').getAttribute('aria-label')).toBe('Логистика «Карго Восток», накладная № 9 от 18.12.2026, 1 строка, 3 кода, Ждёт приёмки 0 из 1')
        })

        const recallButton = (sourceRow: number) => within(opsTd(sourceRow)).queryByRole('button', { name: /^Убрать строку \d+ из накладной$/ }) as HTMLButtonElement | null

        it('«Убрать из накладной» — у строк, ждущих приёмки (№1 в накладной 7, №4 в накладной 4); у принятой и отклонённой — нет; у администратора — нет', async () => {
          await openBilled()
          expect([2, 3, 4, 5].map((row) => recallButton(row) !== null)).toEqual([true, false, false, true])
          cleanup()

          await openBilled(admin)
          expect(screen.queryByRole('button', { name: /^Убрать строку \d+ из накладной$/ })).toBeNull()
        })

        it('«Убрать из накладной» → подтверждение → recall накладной со строкой, заказ и передачи перечитаны; отказ — запроса нет', async () => {
          shipments.mockResolvedValue([bill7, bill6, bill4])
          file.mockResolvedValue(billed())
          const user = userEvent.setup()
          render(<ConfirmProvider><MarkingPage user={client} fileId={12} onLogout={() => undefined} /></ConfirmProvider>)
          await waitFor(() => expect(recallButton(5)).not.toBeNull())

          await user.click(recallButton(5)!)
          let ask = screen.getByRole('dialog', { name: 'Убрать строку из накладной № 4?' })
          expect(within(ask).getByText('Коды вернутся на склад.')).toBeTruthy()
          await user.click(within(ask).getByRole('button', { name: 'Отмена' }))
          expect(recall).not.toHaveBeenCalled()

          recall.mockResolvedValue({ ...bill4, items: [bill4.items[0]], status: 'accepted' })
          file.mockResolvedValue(billed({ 2: way(2), 3: way(2, 2) }))
          shipments.mockResolvedValue([bill7, bill6, { ...bill4, items: [bill4.items[0]], status: 'accepted' }])
          await user.click(recallButton(5)!)
          ask = screen.getByRole('dialog', { name: 'Убрать строку из накладной № 4?' })
          await user.click(within(ask).getByRole('button', { name: 'Убрать' }))

          expect(recall).toHaveBeenCalledTimes(1)
          expect(recall).toHaveBeenCalledWith(4, [{ fileId: 12, sourceRow: 5 }])
          await waitFor(() => expect(shipments).toHaveBeenCalledTimes(2))
          expect(file).toHaveBeenCalledTimes(2)
          await waitFor(() => expect(recallButton(5)).toBeNull())
          expect(lines()).toEqual(['Накладная № 4', '2', 'Накладная № 7', '1', 'Ещё не отправлено', '3', '4'])
        })

        it('ошибка «Убрать из накладной» — на странице; передачи всё равно перечитаны', async () => {
          recall.mockRejectedValue(Object.assign(new Error('Логист уже принял или отклонил эту строку: обновите страницу'), { status: 409 }))
          const { user } = await openBilled()
          await user.click(recallButton(2)!)

          expect(confirmSpy).toHaveBeenLastCalledWith('Убрать строку из накладной № 7?')
          expect(recall).toHaveBeenCalledWith(7, [{ fileId: 12, sourceRow: 2 }])
          expect(await screen.findByText('Логист уже принял или отклонил эту строку: обновите страницу')).toBeTruthy()
          expect(shipments).toHaveBeenCalledTimes(2)
        })

        describe('окно «Отправить логистике»: дослать в ждущую накладную', () => {
          const billGroup = () => within(sendDialog()).queryByRole('radiogroup', { name: 'Накладная' })
          const billRadio = (name: string) => within(billGroup() as HTMLElement).getByRole('radio', { name }) as HTMLInputElement

          it('ждущие накладные выбранной логистики — выбор «Новая накладная» (по умолчанию) и «Накладная № N от …»; по умолчанию — send', async () => {
            cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
            send.mockResolvedValue({} as Shipment)
            const { user } = await openBilled()
            await user.click(sendButton(3))
            await within(sendDialog()).findByText('Отправится строка 3 (3 кода)')
            expect(billGroup()).toBeNull()

            await pickCargo(user, sendDialog(), 'Карго Восток')
            expect(within(billGroup() as HTMLElement).getAllByRole('radio').map((radio) => [radio.closest('label')?.textContent, (radio as HTMLInputElement).checked]))
              .toEqual([['Новая накладная', true], ['Накладная № 7 от 16.12.2026', false], ['Накладная № 4 от 13.12.2026', false]])
            await user.click(dialogButton('Отправить'))

            expect(send).toHaveBeenCalledWith(4, [{ fileId: 12, sourceRow: 4, count: 3 }], expect.any(String))
            expect(addItems).not.toHaveBeenCalled()
          })

          it('выбрана ждущая накладная — addItems(N, позиции), send не вызван; окно закрыто, передачи перечитаны', async () => {
            cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
            addItems.mockResolvedValue({} as Shipment)
            const { user } = await openBilled()
            await user.click(sendButton(3))
            await pickCargo(user, sendDialog(), 'Карго Восток')
            await user.click(billRadio('Накладная № 7 от 16.12.2026'))
            expect(billRadio('Новая накладная').checked).toBe(false)
            await user.click(dialogButton('Отправить'))

            expect(addItems).toHaveBeenCalledWith(7, [{ fileId: 12, sourceRow: 4, count: 3 }])
            expect(send).not.toHaveBeenCalled()
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
            expect(shipments).toHaveBeenCalledTimes(2)
          })

          it('у логистики нет ждущих накладных (только принятые и отклонённые) — выбора накладной нет; смена логистики возвращает «Новую накладную»', async () => {
            cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }, { id: 5, name: 'Хоргос' }])
            send.mockResolvedValue({} as Shipment)
            shipments.mockResolvedValue([{ ...bill7, cargoId: 5 }, bill6, { ...bill4, status: 'accepted' }])
            file.mockResolvedValue(billed())
            const user = userEvent.setup()
            render(<MarkingPage user={client} fileId={12} onLogout={() => undefined} />)
            await waitFor(() => expect(bands().length).toBeGreaterThan(0))
            await user.click(sendButton(3))

            await pickCargo(user, sendDialog(), 'Карго Восток')
            expect(billGroup()).toBeNull()

            await pickCargo(user, sendDialog(), 'Хоргос')
            await user.click(billRadio('Накладная № 7 от 16.12.2026'))
            await pickCargo(user, sendDialog(), 'Карго Восток')
            await pickCargo(user, sendDialog(), 'Хоргос')
            expect(billRadio('Новая накладная').checked).toBe(true)

            await pickCargo(user, sendDialog(), 'Карго Восток')
            await user.click(dialogButton('Отправить'))
            expect(send).toHaveBeenCalledWith(4, [{ fileId: 12, sourceRow: 4, count: 3 }], expect.any(String))
            expect(addItems).not.toHaveBeenCalled()
          })

          describe('досылка: ответ потерян или 409 — накладная перечитывается', () => {
            const lost = new TypeError('Failed to fetch')
            const failed = (status: number) => Object.assign(new Error(`Ошибка ${status}`), { status })
            // Накладная 7, где у строки 4 файла count кодов (0 — строки нет).
            const bill7with = (count: number) => ({ ...bill7, items: [item(12, 2, 2), ...(count ? [item(12, 4, count)] : [])] })
            // Дослать остаток строки 4 (№ 3) в накладную 7: было before кодов, при перечитывании — after (null — перечитать не удалось).
            async function append(failure: Error, before: number, after: number | null) {
              cargos.mockResolvedValue([{ id: 4, name: 'Карго Восток' }])
              addItems.mockRejectedValue(failure)
              shipments.mockResolvedValue([bill7with(before), bill6, bill4])
              const { user } = await openFile(billed({ 2: way(2), 3: way(2, 2), 4: way(before), 5: way(4) }), client)
              await waitFor(() => expect(bands().length).toBeGreaterThan(0))
              await user.click(sendButton(3))
              await pickCargo(user, sendDialog(), 'Карго Восток')
              await user.click(billRadio('Накладная № 7 от 16.12.2026'))
              if (after === null) shipments.mockRejectedValue(new Error('Нет связи'))
              else shipments.mockResolvedValue([bill7with(after), bill6, bill4])
              await user.click(dialogButton('Отправить'))
              expect(addItems).toHaveBeenCalledWith(7, [{ fileId: 12, sourceRow: 4, count: 3 - before }])
            }

            it.each([
              ['обрыв связи', lost, 0, 3], ['500', failed(500), 0, 3], ['409 на повтор', failed(409), 0, 3], ['строка уже была — выросла ровно на отправленное', lost, 1, 3],
            ])('коды уже в накладной (%s) — успех: окно закрыто, заказ перечитан', async (_, failure, before, after) => {
              await append(failure, before, after)
              await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
              await waitFor(() => expect(file).toHaveBeenCalledTimes(2))
              expect(addItems).toHaveBeenCalledTimes(1)
              expect(send).not.toHaveBeenCalled()
            })

            it.each([
              ['обрыв связи', lost, 0, 0, 'Failed to fetch'], ['500', failed(500), 0, 0, 'Ошибка 500'], ['409', failed(409), 0, 0, 'Ошибка 409'],
              ['строка уже была и не выросла', failed(409), 1, 1, 'Ошибка 409'], ['выросла меньше, чем отправляли', failed(409), 1, 2, 'Ошибка 409'], ['перечитать не удалось', failed(500), 0, null, 'Ошибка 500'],
            ])('кодов в накладной нет (%s) — ошибка в окне, оно открыто', async (_, failure, before, after, text) => {
              await append(failure, before, after)
              expect((await within(sendDialog()).findByRole('alert')).textContent).toBe(text)
              expect(dialogButton('Отправить').disabled).toBe(false)
              // 409 — на странице уже не то: заказ перечитан.
              await waitFor(() => expect(file).toHaveBeenCalledTimes((failure as SendError).status === 409 ? 2 : 1))
            })

            it('сервер отказал (400) — ошибка сразу, накладная не перечитывается', async () => {
              await append(failed(400), 0, 3)
              expect((await within(sendDialog()).findByRole('alert')).textContent).toBe('Ошибка 400')
              expect(shipments).toHaveBeenCalledTimes(1)
            })
          })
        })

        it('↑/↓ и Shift+↓ — по порядку на экране через полосы; свёрнутая накладная пропускается', async () => {
          const { user } = await openBilled()
          await user.click(cellButton('Пол', 5))
          await user.keyboard('{ArrowDown}')
          expect(activeCell()).toBe('Пол, строка 1')
          expect(document.activeElement).toBe(cellButton('Пол', 2))
          await user.keyboard('{ArrowUp}')
          expect(activeCell()).toBe('Пол, строка 4')

          await user.keyboard('{Shift>}{ArrowDown}{ArrowDown}{/Shift}')
          expect(activeCell()).toBe('Пол, строка 3')
          expect(selected()).toEqual(['Пол, строка 4', 'Пол, строка 1', 'Пол, строка 3'])
          await user.keyboard('{Shift>}{ArrowUp}{/Shift}')
          expect(selected()).toEqual(['Пол, строка 4', 'Пол, строка 1'])

          await user.click(band('Накладная № 7'))
          await user.click(cellButton('Пол', 5))
          await user.keyboard('{ArrowDown}')
          expect(activeCell()).toBe('Пол, строка 3')
        })

        it('переход к ячейке в свёрнутой накладной разворачивает только её: «Показать строку N» у замечания, вопрос, «Показать и выделить»', async () => {
          const data = billed()
          data.check = { ...clean, remarks: [{ rows: [5], field: 'upper', text: 'Не из списка' }] }
          data.rows = data.rows.map((row) => row.sourceRow === 2 ? { ...row, cells: { ...row.cells, gender: cell('муж', '', 'ask') } } : row)
          const { user } = await openBilled(admin, data)
          const foldAll = async () => { for (const button of bands()) if (button.getAttribute('aria-expanded') === 'true') await user.click(button) }

          await foldAll()
          expect(lines()).toEqual(['Накладная № 4', 'Накладная № 7', 'Ещё не отправлено'])
          await user.click(within(remarksRegion()).getByRole('button', { name: 'Показать строку 4' }))
          expect(lines()).toEqual(['Накладная № 4', '2', '4', 'Накладная № 7', 'Ещё не отправлено'])
          expect(tableTd(5, 'Материал верха').classList.contains('mk-flash')).toBe(true)

          await foldAll()
          await openDecision(user, /^Выберите пол/)
          expectOpen('Пол', 2)
          expect(band('Накладная № 7').getAttribute('aria-expanded')).toBe('true')
          await backToTable(user)
          expect(lines()).toEqual(['Накладная № 4', 'Накладная № 7', '1', 'Ещё не отправлено'])

          await foldAll()
          await without(user, 'Nike')
          expect(lines()).toEqual(['Накладная № 4', '4'])
          expect(activeCell()).toBe('Торговая марка, строка 4')
        })
      })
    })
  })

  describe('тексты подтверждений: смена листа и возврат на доработку', () => {
    // Окно подтверждения настоящее — виден его текст.
    async function openWithConfirm(result: MarkingFile, actor: User) {
      file.mockResolvedValue(result)
      const user = userEvent.setup()
      render(<ConfirmProvider><MarkingPage user={actor} fileId={12} onLogout={() => undefined} /></ConfirmProvider>)
      await screen.findByRole('grid')
      return user
    }
    const received = { stage: 'received', marks: 2 } as const
    const RESET = 'Таблица соберётся из файла заново: правки в ней, проверка и история отмен сбросятся.'
    const STAGES = 'Статусы строк тоже удалятся.'
    const MODERATION = 'Заказ снимется с модерации.'
    const CLOSED = 'Выданные коды закроются до новой отправки.'
    const HIDDEN = 'Маркировки закроются для клиента, пока заказ не отправят снова.'
    const marksOpenedAt = '2026-12-14T10:00:00Z'
    const stays = (who: string) => `Заказ останется за вами, но пока ${who} не отправит его снова, вы сможете его только смотреть.`

    it.each<[string, Partial<MarkingFile>, Record<number, Partial<MarkingRow>>, string]>([
      ['черновик без кодов', { sent: false, createdBy: 7 }, {}, RESET],
      ['черновик, статус без кодов', { sent: false, createdBy: 7 }, { 3: { stage: 'processing' } }, `${RESET} ${STAGES}`],
      ['на модерации, статус без кодов', {}, { 3: { stage: 'processing' } }, `${RESET} ${STAGES} ${MODERATION}`],
      ['на модерации', {}, {}, `${RESET} ${MODERATION}`],
    ])('смена листа, %s — окно говорит, что пропадёт; «Отмена» — лист прежний', async (_, extra, stages, text) => {
      const user = await openWithConfirm(staged(led({ sheets: ['Лист1', 'Лист2'], ...extra }), stages), admin)
      const sheet = screen.getByRole('combobox', { name: 'Лист' }) as HTMLSelectElement
      await user.selectOptions(sheet, 'Лист2')
      const box = within(dialog('Разобрать файл заново по листу «Лист2»?'))
      expect(box.getByText(text)).toBeTruthy()
      await user.click(box.getByRole('button', { name: 'Отмена' }))
      expect(changeSheet).not.toHaveBeenCalled()
      expect(sheet.value).toBe('Лист1')
    })

    it.each<[string, User, Partial<MarkingFile>, string, string, string]>([
      ['заказ клиента, импортёр', importer, { clientOrder: true, clientId: 9 }, 'Вернуть клиенту на доработку', 'Вернуть заказ клиенту на доработку?', `${stays('клиент')} ${CLOSED}`],
      ['заказ поставщика, импортёр', importer, { clientOrder: true, clientId: 3 }, 'Вернуть поставщику на доработку', 'Вернуть заказ поставщику на доработку?', `${stays('поставщик')} ${CLOSED}`],
      ['заказ сотрудника, маркировки открыты, импортёр', importer, { clientId: 9, createdBy: 5, marksOpenedAt }, 'Вернуть автору заказа на доработку', 'Вернуть заказ автору на доработку?', `${stays('автор заказа')} ${HIDDEN}`],
      ['заказ сотрудника, маркировки закрыты, импортёр', importer, { clientId: 9, createdBy: 5 }, 'Вернуть автору заказа на доработку', 'Вернуть заказ автору на доработку?', stays('автор заказа')],
      ['заказ клиента, администратор', admin, { clientOrder: true, clientId: 9 }, 'Вернуть клиенту на доработку', 'Вернуть заказ клиенту на доработку?', CLOSED],
      ['свой заказ, маркировки открыты, импортёр', importer, { createdBy: 8, clientId: 9, marksOpenedAt }, 'Вернуть на правку', 'Вернуть заказ на правку?', `Заказ снимется с модерации. Править его вы сможете и дальше. ${HIDDEN}`],
      ['свой заказ, маркировки закрыты, импортёр', importer, { createdBy: 8 }, 'Вернуть на правку', 'Вернуть заказ на правку?', 'Заказ снимется с модерации. Править его вы сможете и дальше.'],
    ])('возврат при выданных кодах: %s — кому и что будет с кодами; «Отмена» — не возвращён', async (_, actor, extra, item, title, text) => {
      const user = await openWithConfirm(staged(led(extra), { 3: received }), actor)
      await moreAction(user, item)
      const box = within(dialog(title))
      expect(box.getByText(text)).toBeTruthy()
      await user.click(box.getByRole('button', { name: 'Отмена' }))
      expect(returnFile).not.toHaveBeenCalled()
    })

    it('кодов нет — о них в окне возврата ни слова', async () => {
      const user = await openWithConfirm(led({ clientOrder: true, clientId: 9 }), importer)
      await moreAction(user, 'Вернуть клиенту на доработку')
      expect(within(dialog('Вернуть заказ клиенту на доработку?')).getByText(stays('клиент'))).toBeTruthy()
    })

    it('хоть одна строка ушла логистике — у ведущего импортёра возврата в меню нет, «Отказаться от заказа» остаётся', async () => {
      await openFile(staged(led({ clientOrder: true, clientId: 9, shippedRows: [3] }), { 3: received }), importer)
      expect(moreLabels().filter((label) => /^(Вернуть|Отказаться)/.test(label ?? ''))).toEqual(['Отказаться от заказа'])
    })
  })

  it('фильтр «Отклонённые» — число и только отклонённые строки', async () => {
    const { user } = await openFile(staged(led(), { 3: { stage: 'rejected', stageNote: 'нет' }, 5: { stage: 'rejected', stageNote: 'нет' }, 4: { stage: 'received', marks: 1 } }), importer)

    expect(tabCount('Отклонённые')).toBe(2)
    await pickFilter(user, 'Отклонённые')

    expect(currentFilter()).toBe('Отклонённые')
    expect(visibleRows()).toEqual([['Строка 3 в файле', '2'], ['Строка 5 в файле', '4']])
  })
})

describe('MarkingPage: удаление строк со статусом и кодами', () => {
  const importer: User = { ...admin, id: 8, role: 'importer' }
  // Отправленный заказ, который ведёт импортер 8: строке 2 файла выдан 1 код, строке 3 — 2 кода.
  function led(): MarkingFile {
    const data = answered({ sent: true, createdBy: 9, importerId: 8, importerName: 'Импортер', check: { checked: 3, ai: { used: [], error: '' }, remarks: [] } })
    data.rows[0] = { ...data.rows[0], stage: 'received', marks: 1 }
    data.rows[1] = { ...data.rows[1], stage: 'received', marks: 2 }
    return data
  }
  // С настоящим окном подтверждения (ConfirmProvider): виден текст под вопросом.
  async function openWithConfirm(result: MarkingFile) {
    file.mockResolvedValue(result)
    const user = userEvent.setup()
    render(<ConfirmProvider><MarkingPage user={importer} fileId={12} onLogout={() => undefined} /></ConfirmProvider>)
    await screen.findByRole('grid')
    return { user }
  }
  const rowBox = (n: number) => screen.getByRole('checkbox', { name: `Выбрать строку ${n}` }) as HTMLInputElement
  const deleteButton = () => within(screen.getByRole('group', { name: 'Выбранные строки' })).getByRole('button', { name: 'Удалить' })
  const stageText = (sourceRow: number) => tableRow(sourceRow).querySelector('td.mk-stage')?.textContent
  const marksText = (sourceRow: number) => tableRow(sourceRow).querySelector('td.mk-marks')?.textContent
  const OLD_TEXT = 'Строки уйдут из этого заказа. В исходном Excel и на m-ark.asia ничего не изменится. Вернуть их можно кнопкой «Отменить правку» (Ctrl+Z).'

  it('статус полученной строки — по пути её кодов из codePath: самый дальний шаг, часть — с N/всего', async () => {
    await openWithConfirm({ ...led(), codePath: { 2: { shipped: 1, accepted: 1, importer: 1, circulated: 0, handed: 0 }, 3: { shipped: 2, accepted: 2, importer: 2, circulated: 1, handed: 0 } } })
    expect([stageText(2), stageText(3)]).toEqual(['У импортёра', 'Введено в оборот 1/2'])
  })

  it('подсказка статуса — накладные этапа и чужой держатель кодов; нет полей или они пустые — подсказки нет', async () => {
    const at = { shipped: 2, accepted: 2, importer: 0, circulated: 0, handed: 0 }
    const tip = async (path: Partial<CodePath>, marks = 2) => {
      const data = led()
      data.rows[1] = { ...data.rows[1], marks }
      await openWithConfirm({ ...data, codePath: { 3: { ...at, ...path } } })
      const cell = tableRow(3).querySelector('td.mk-stage'), badge = cell?.querySelector('.badge')
      const read = [badge?.textContent, badge?.getAttribute('data-tip'), cell?.getAttribute('aria-description')]
      cleanup()
      return read
    }
    const both = (label: string, text: string) => [label, text, text]
    // Едет к импортёру; у импортёра, который заказ не ведёт.
    expect(await tip({ importerBills: '20588' })).toEqual(both('Принято логистикой', 'Накладная импортёру № 20588'))
    expect(await tip({ importer: 2, importerBills: '20588, 20589', holder: 'Ли Импорт' })).toEqual(both('У импортёра', 'Накладные импортёру № 20588, 20589. У импортёра: Ли Импорт'))
    // Ждёт клиента, у клиента: накладная — клиенту; у импортёра кодов не осталось — держателя нет.
    const handed = { importer: 2, circulated: 2, importerBills: '20588', clientBills: '7178', holder: 'Ли Импорт' }
    expect(await tip({ ...handed, clientWaiting: 2 })).toEqual(both('Передано клиенту', 'Передано клиенту, ждёт приёмки. Накладная клиенту № 7178'))
    expect(await tip({ ...handed, handed: 2 })).toEqual(both('У клиента', 'Накладная клиенту № 7178'))
    expect(await tip({ ...handed, handed: 1 })).toEqual(both('У клиента 1/2', 'Накладная клиенту № 7178. У импортёра: Ли Импорт'))
    // Логисту накладные клиенту не приходят — у него остаётся номер его накладной импортёру.
    expect((await tip({ importer: 2, circulated: 2, handed: 2, importerBills: '20588' }))[1]).toBe('Накладная импортёру № 20588')
    // Имя другого получателя в плашке обрезается — в подсказке оно остаётся.
    expect((await tip({ ...handed, handed: 2, recipient: 'ТОО Другой' }))[1]).toBe('Передано: ТОО Другой. Накладная клиенту № 7178')
    expect(await tip({ importer: 2 })).toEqual(['У импортёра', null, null])
    expect(await tip({ importer: 2, importerBills: '', clientBills: '', holder: '' })).toEqual(['У импортёра', null, null])
  })

  it('строка со статусом: подтверждение предупреждает, что Ctrl+Z вернёт её без статуса; после отмены статус — из ответа сервера', async () => {
    const data = led()
    data.rows[1] = { ...data.rows[1], stage: 'processing', marks: undefined }
    const { user } = await openWithConfirm(data)
    expect(stageText(3)).toBe('На обработке')

    fireEvent.click(rowBox(2))
    await user.click(deleteButton())
    const ask = screen.getByRole('dialog', { name: 'Удалить строк: 1?' })
    expect(within(ask).getByText(/^Строки уйдут/).textContent).toBe('Строки уйдут из этого заказа вместе со статусами. «Отменить правку» (Ctrl+Z) вернёт сами строки, но без статуса. В исходном Excel и на m-ark.asia ничего не изменится.')
    await user.click(within(ask).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1), { timeout: 2000 })
    expect(saveFile.mock.calls[0][2].map((row) => row.sourceRow)).toEqual([2, 4, 5])

    // Вернувшаяся отменой строка 3 для сервера новая — ответ без статуса.
    const saved = data.rows.map((row) => row.sourceRow === 3 ? { sourceRow: row.sourceRow, cells: row.cells } : row)
    saveFile.mockResolvedValueOnce({ rows: saved })
    fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true })
    // До ответа — снимок до удаления.
    expect(stageText(3)).toBe('На обработке')
    await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(2), { timeout: 2000 })

    await waitFor(() => expect(stageText(3)).toBe('На модерации'))
    expect(marksText(3)).toBe('—')
    expect([stageText(2), marksText(2)]).toEqual(['Получена', '1 код'])
    // Вливание ответа — не правка: истории отмен не прибавилось, нового сохранения нет.
    expect((screen.getByRole('button', { name: 'Отменить правку' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Вернуть правку' }) as HTMLButtonElement).disabled).toBe(false)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)) })
    expect(saveFile).toHaveBeenCalledTimes(2)
  })

  it('строки без статуса и кодов — текст подтверждения прежний', async () => {
    const { user } = await openWithConfirm(led())
    fireEvent.click(rowBox(3))
    fireEvent.click(rowBox(4))
    await user.click(deleteButton())

    const ask = screen.getByRole('dialog', { name: 'Удалить строк: 2?' })
    expect(within(ask).getByText(/^Строки уйдут/).textContent).toBe(OLD_TEXT)
    await user.click(within(ask).getByRole('button', { name: 'Отмена' }))
    expect(saveFile).not.toHaveBeenCalled()
  })

  it('сервер не прислал строки (старый сервер, 204) — статусы и коды не трогаются', async () => {
    const { user } = await openWithConfirm(led())
    fireEvent.click(rowBox(2))
    await user.click(deleteButton())
    await user.click(within(screen.getByRole('dialog', { name: 'Удалить строк: 1?' })).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1), { timeout: 2000 })

    fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true })
    await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(2), { timeout: 2000 })
    await act(async () => undefined)

    expect([stageText(3), marksText(3)]).toEqual(['Получена', '2 кода'])
  })
})

describe('MarkingPage: логистика (cargo)', () => {
  const cargo: User = { ...admin, id: 11, role: 'cargo' }
  const client: User = { ...admin, id: 9, role: 'client' }
  const stock = vi.mocked(importerShipmentsApi.stock)
  const importers = vi.mocked(importerShipmentsApi.importers)
  const importerSend = vi.mocked(importerShipmentsApi.send)
  const importerByKey = vi.mocked(importerShipmentsApi.byKey)
  const accept = vi.mocked(shipmentsApi.accept)
  const reject = vi.mocked(shipmentsApi.reject)
  const boxes = vi.mocked(shipmentsApi.boxes)
  const undo = vi.mocked(shipmentsApi.undo)
  const importerRecall = vi.mocked(importerShipmentsApi.recall)
  // Кодов у строк файла: 2 — 2, 3 — 2, 4 — 3, 5 — 4.
  const MARKS: Record<number, number> = { 2: 2, 3: 2, 4: 3, 5: 4 }
  const path = (shipped: number, importer = 0, circulated = 0, handed = 0) => ({ shipped, accepted: importer, importer, circulated, handed })
  // Заказ клиента 9 (ведёт импортер 8) с открытыми маркировками; у всех строк коды; codePath — по его кодам.
  const order = (codePath: MarkingFile['codePath'] = {}, extra: Partial<MarkingFile> = {}): MarkingFile => {
    const base = answered({ sent: true, createdBy: 9, importerId: 8, importerName: 'Импортер', clientOrder: true, marksOpenedAt: '2026-12-14T10:00:00Z',
      check: { checked: 3, remarks: [], ai: { used: [], error: '' } }, codePath, ...extra })
    return { ...base, rows: base.rows.map((row) => ({ ...row, stage: 'received' as const, marks: MARKS[row.sourceRow] })) }
  }
  const stockRow = (sourceRow: number, atCargo: number, sent = 0, fileId = 12): CargoStockRow =>
    ({ fileId, fileName: `заказ ${fileId}.xlsx`, fileCreatedAt: '2026-12-01T10:00:00Z', clientName: 'ИП Сёмин', sourceRow, name: 'Кеды', article: 'A-1', sizes: '36-40', atCargo, sent, accepted: 0 })
  const shipment = (extra: Partial<Shipment>): Shipment => ({
    id: 1, status: 'sent', note: '', clientId: 9, clientName: 'ИП Сёмин', cargoId: 11, cargoName: 'Карго Восток', codeCount: 2,
    createdAt: '2026-12-15T10:00:00Z', decidedAt: null, items: [], rejectedBySystem: false, cargoDeleted: false, ...extra,
  })
  const item = (fileId: number, sourceRow: number, count: number, status: ShipmentItem['status'] = '', name = 'Кеды'): ShipmentItem =>
    ({ fileId, fileName: `заказ ${fileId}.xlsx`, sourceRow, name, article: 'A-1', sizes: '36-40', count, status, note: '', decidedAt: status && status !== 'sent' ? '2026-12-16T09:00:00Z' : null, bySystem: false })

  const stageTd = (sourceRow: number) => tableRow(sourceRow).querySelector('td.mk-stage') as HTMLTableCellElement
  const stageBadge = (sourceRow: number) => stageTd(sourceRow).querySelector('.badge') as HTMLElement
  const stages = () => [2, 3, 4, 5].map((row) => [stageBadge(row).textContent, stageBadge(row).className])
  const opsLabels = (sourceRow: number) => [...(tableRow(sourceRow).querySelector('td.mk-ops') as HTMLElement).querySelectorAll('a, button')].map((el) => el.getAttribute('aria-label'))
  const toImporterButton = (n: number) => screen.getByRole('button', { name: `Отправить строку ${n} импортёру` }) as HTMLButtonElement
  const sendDialog = () => screen.getByRole('dialog', { name: 'Отправить импортёру' })
  const allCards = () => [...sidePanel('Передачи').querySelectorAll('li.mk-transfer')] as HTMLElement[]
  // Накладные — со ссылкой на файл накладной; остальные карточки логиста — его передачи импортёру.
  const isBill = (card: HTMLElement) => card.querySelector('.mk-transfer-waybill') !== null
  const cards = () => allCards().filter(isBill)
  const importerCards = () => allCards().filter((card) => !isBill(card))
  const buttonNames = (card: HTMLElement) => within(card).queryAllByRole('button')
    .map((button) => button.getAttribute('aria-label') ?? button.querySelector('.btn-swap > [aria-hidden="false"]')?.textContent ?? button.textContent)
  const cardButtons = () => allCards().flatMap((card) => within(card).queryAllByRole('button')) as HTMLButtonElement[]
  // «Принять» на карточке накладной и её окно приёмки.
  const acceptButton = (id: number) => within(sidePanel('Передачи')).queryByRole('button', { name: `Принять накладную № ${id}` }) as HTMLButtonElement | null
  const billDialog = (id = 5) => screen.getByRole('dialog', { name: `Принять накладную № ${id}` })
  const boxChecks = (id = 5) => within(billDialog(id)).getAllByRole('checkbox') as HTMLInputElement[]
  // Главная кнопка окна: «Принять…» или «Отклонить накладную».
  const submit = (name: string | RegExp = /^(Принять|Отклонить)/, id = 5) => within(billDialog(id)).getByRole('button', { name }) as HTMLButtonElement
  const note = () => within(billDialog()).getByLabelText('Причина') as HTMLInputElement
  // Щелчок «Принять» на карточке и ожидание коробок (по умолчанию коды коробок не известны: у строки одна отметка).
  async function openAccept(user: Ev, id = 5) {
    await user.click(acceptButton(id)!)
    await waitFor(() => expect(boxChecks(id).length).toBeGreaterThan(0))
  }
  const rowBox = (n: number) => screen.getByRole('checkbox', { name: `Выбрать строку ${n}` }) as HTMLInputElement
  const bar = () => screen.getByRole('group', { name: 'Выбранные строки' })
  const barItems = () => [...bar().querySelectorAll('a, button')].map((el) => el.getAttribute('aria-label')
    ?? el.querySelector('.btn-swap > [aria-hidden="false"]')?.textContent ?? el.textContent)
  // Ни одного запроса записи по заказу (сервер ответил бы 403).
  const writes = () => [saveFile, changeSheet, checkFile, submitFile, returnFile, takeFile, releaseFile, setStages, setApplied, setAppliedRows,
    vi.mocked(markingApi.withdrawFile), vi.mocked(markingApi.applyRules), vi.mocked(markingApi.photoKinds), vi.mocked(markingApi.photoNames),
    vi.mocked(markingApi.addOption), vi.mocked(markingApi.renameOption), vi.mocked(markingApi.deleteOption), send].filter((fn) => fn.mock.calls.length > 0).length

  // Строка 3 ждёт его приёмки (передача 5); строки 2, 4, 5 приняты передачей 4. У логиста: строки 2 — 1 код (1 отправлен
  // импортёру), 4 — 3 кода, 5 — ничего (все 4 у импортёра).
  const waiting = shipment({ id: 5, items: [item(12, 3, 2, 'sent')] })
  const acceptedShipment = shipment({ id: 4, status: 'accepted', decidedAt: '2026-12-16T09:00:00Z', items: [item(12, 2, 2, 'accepted'), item(12, 4, 3, 'accepted'), item(12, 5, 4, 'accepted')] })
  const mixedPath = { 2: path(2), 3: path(2), 4: path(3), 5: path(4, 4, 1) }
  const mixedStock = () => [stockRow(2, 1, 1), stockRow(4, 3), stockRow(5, 0), stockRow(7, 9, 0, 20)]

  beforeEach(() => {
    localStorage.removeItem('marking.sideHidden')
    window.history.replaceState(null, '', '/marking/12')
    stock.mockResolvedValue(mixedStock())
    shipments.mockResolvedValue([waiting, acceptedShipment])
    accept.mockResolvedValue({} as Shipment)
    reject.mockResolvedValue({} as Shipment)
    boxes.mockResolvedValue([])
    importers.mockResolvedValue([{ id: 30, name: 'Импортёр Алма' }])
  })
  afterEach(() => window.history.replaceState(null, '', '/'))

  describe('статус строки', () => {
    it('ждёт его приёмки — «Ждёт приёмки»; принято и ничего не отправлено импортёру — «Принято»; часть отправлена — «Отправлено импортёру N/M»; дальше — как у клиента', async () => {
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(stageBadge(2).textContent).toBe('Отправлено импортёру 1/2'))
      expect(stages()).toEqual([
        ['Отправлено импортёру 1/2', 'badge info'], ['Ждёт приёмки', 'badge warn'], ['Принято', 'badge ok'], ['Введено в оборот 1/4', 'badge info'],
      ])
      expect(stock).toHaveBeenCalledTimes(1)
    })

    it('строка ждёт его приёмки — «Убрать из накладной» у логиста нет', async () => {
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(stageBadge(3).textContent).toBe('Ждёт приёмки'))
      expect(screen.queryByRole('button', { name: /^Убрать строку \d+ из накладной$/ })).toBeNull()
    })

    it('все его коды строки отправлены импортёру — «Отправлено импортёру»; импортёр принял — «У импортёра», у клиента — «У клиента»; части — из его кодов строки', async () => {
      stock.mockResolvedValue([stockRow(2, 0, 2), stockRow(3, 0, 0), stockRow(4, 0, 0), stockRow(5, 0, 0)])
      shipments.mockResolvedValue([acceptedShipment, shipment({ id: 3, status: 'accepted', decidedAt: '2026-12-16T09:00:00Z', items: [item(12, 3, 1, 'accepted')] })])
      // Строка 3: у логиста 1 код из 2 (shipped — его коды), импортёр принял 1 — целиком.
      await openFile(order({ 2: path(2), 3: path(1, 1), 4: path(3, 2), 5: path(4, 4, 4, 4) }), cargo)
      await waitFor(() => expect(stageBadge(2).textContent).toBe('Отправлено импортёру'))
      expect(stages()).toEqual([
        ['Отправлено импортёру', 'badge ok'], ['У импортёра', 'badge ok'], ['У импортёра 2/3', 'badge info'], ['У клиента', 'badge ok'],
      ])
    })
  })

  describe('только чтение', () => {
    it('в шапке — клиент заказа; клиента нет — только «Заказ на маркировку»; не логисту — без клиента', async () => {
      const kind = () => document.querySelector('.mk-head-kind')?.textContent
      await openFile(order(mixedPath, { clientId: 9, clientName: 'L044' }), cargo)
      expect(kind()).toBe('Заказ на маркировку · L044')
      cleanup()
      await openFile(order(mixedPath), cargo)
      expect(kind()).toBe('Заказ на маркировку')
      cleanup()
      await openFile(order(mixedPath, { clientId: 9, clientName: 'L044' }))
      expect(kind()).toBe('Заказ на маркировку')
    })

    it('нет пути, действий шапки, вкладок «Вопросы» и «Замечания»; панель открыта на «Передачах»; нет плашки статуса и времени сохранения', async () => {
      // Неотправленный заказ: клиенту здесь были бы «Черновик» и время сохранения.
      await openFile(sample({ updatedAt: new Date(2026, 10, 28, 14, 32).toISOString(), clientId: 9, clientName: 'L044' }), cargo)

      expect(headerTitles()).not.toContain('Клиент')
      expect(screen.queryByRole('navigation', { name: 'Путь файла' })).toBeNull()
      expect(document.querySelector('.mk-head-actions')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Ещё действия' })).toBeNull()
      expect(within(screen.getByRole('tablist', { name: 'Боковая панель' })).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Строка', 'Передачи'])
      expect(screen.getByRole('tabpanel', { name: 'Передачи' })).toBeTruthy()
      const end = document.querySelector('.mk-bottombar-end') as HTMLElement
      expect(end.querySelector('.badge')).toBeNull()
      expect(end.querySelector('.mk-save')).toBeNull()
      expect(within(grid()).queryAllByRole('checkbox')).toEqual([])
    })

    it('полос накладных и переключателя порядка строк нет — строки как в файле', async () => {
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(cards()).toHaveLength(2))
      expect(visibleRows().map(([, n]) => n)).toEqual(['1', '2', '3', '4'])
      expect(document.querySelector('.mk-band')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Вид' }))
      expect(screen.getByRole('dialog', { name: 'Вид' })).toBeTruthy()
      expect(screen.queryByRole('radiogroup', { name: 'Порядок строк' })).toBeNull()
      expect(fileShipments).not.toHaveBeenCalled()
    })

    it('свёрнутая панель — в полосе только «Строка» и «Передачи»', async () => {
      localStorage.setItem('marking.sideHidden', '1')
      try {
        await openFile(order(mixedPath), cargo)
        expect([...document.querySelectorAll('.mk-side-rail button')].map((button) => button.textContent)).toEqual(['Строка', 'Передачи'])
      } finally { localStorage.removeItem('marking.sideHidden') }
    })

    it('ни одного запроса записи: ни при открытии, ни после выбора строк и открытия ячейки; статуса отказа и «Отправить снова» нет даже при отклонённой передаче', async () => {
      shipments.mockResolvedValue([waiting, shipment({ id: 2, status: 'rejected', note: 'Не тот рейс', decidedAt: '2026-12-16T09:00:00Z', items: [item(12, 4, 3, 'rejected')] })])
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(cards()).toHaveLength(2))

      fireEvent.click(rowBox(1))
      await user.click(cellButton('Пол', 2))
      await user.click(cellButton('Пол', 2))
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)) })

      expect(writes()).toBe(0)
      // Во вкладке «Строка» нет «что осталось сделать» — заказ ведёт не он.
      expect(sidePanel('Строка').textContent).not.toMatch(/осталось сделать|всё заполнено/)
      expect(stageBadge(4).textContent).toBe('Принято')
      await user.click(within(screen.getByRole('tablist', { name: 'Боковая панель' })).getByRole('tab', { name: 'Передачи' }))
      expect(cards()).toHaveLength(2)
      expect(screen.queryByRole('button', { name: 'Отправить снова' })).toBeNull()
    })
  })

  describe('вкладка «Передачи»', () => {
    it('карточка — клиент вместо логистики, номер накладной, только строки этого заказа; ждёт приёмки — одна «Принять» на накладную, коды принятой ещё у него — «Отменить приёмку»; «Отозвать накладную» нет', async () => {
      shipments.mockResolvedValue([shipment({ id: 5, items: [item(12, 3, 2, 'sent'), item(12, 5, 1, 'sent'), item(20, 2, 5, 'sent')] }), acceptedShipment])
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(cards()).toHaveLength(2))
      const [sent, done] = cards()

      expect(['.mk-transfer-bill', '.mk-transfer-to'].map((part) => sent.querySelector(part)?.textContent)).toEqual(['Накладная № 5', 'ИП Сёмин'])
      expect(sent.querySelector('.mk-transfer-time')?.textContent).toBe(`Отправлено${dateTimeText('2026-12-15T10:00:00Z')}`)
      expect(transferLines(sent)).toHaveLength(2)
      expect(within(sent).getAllByRole('button').map((button) => button.textContent)).toEqual(['Принять'])
      expect(buttonNames(sent)).toEqual(['Принять накладную № 5'])
      expect(within(sent).getByRole('link', { name: 'Скачать накладную' }).getAttribute('href')).toBe('/api/marking/shipments/5/waybill.xlsx')
      await waitFor(() => expect(buttonNames(done)).toEqual(['Отменить приёмку накладной № 4']))
      expect(within(done).getByRole('link', { name: 'Скачать накладную' })).toBeTruthy()
    })

    it('порядок карточек: ждущие накладные, передачи импортёру, решённые накладные — даже если решённая новее', async () => {
      shipments.mockResolvedValue([acceptedShipment, waiting])
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(allCards()).toHaveLength(3))
      expect(allCards().map((card) => card.querySelector('.badge')?.textContent)).toEqual(['Ждёт приёмки', 'Ждёт импортёра', 'Принято'])
    })

    it('«Принять» → окно → accept(накладная, [строка]) без недостачи; после — передачи, склад и заказ заново, окно закрыто, статус строки — «Принято»', async () => {
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(cards()).toHaveLength(2))
      await waitFor(() => expect(stageBadge(3).textContent).toBe('Ждёт приёмки'))

      await openAccept(user)
      expect(accept).not.toHaveBeenCalled()
      shipments.mockResolvedValue([shipment({ id: 5, items: [item(12, 3, 2, 'accepted')] }), acceptedShipment])
      stock.mockResolvedValue([...mixedStock(), stockRow(3, 2)])
      await user.click(submit('Принять'))

      expect(accept.mock.calls).toEqual([[5, [{ fileId: 12, sourceRow: 3, count: 2 }], undefined]])
      expect(reject).not.toHaveBeenCalled()
      await waitFor(() => expect(file).toHaveBeenCalledTimes(2))
      expect(shipments).toHaveBeenCalledTimes(2)
      expect(stock).toHaveBeenCalledTimes(2)
      await waitFor(() => expect(stageBadge(3).textContent).toBe('Принято'))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(acceptButton(5)).toBeNull()
    })

    it('принимаются все ждущие строки ЭТОГО заказа (не без rows: в накладной есть строки других заказов), решённых и чужих в окне нет', async () => {
      shipments.mockResolvedValue([shipment({ id: 6, items: [item(12, 3, 2, 'sent', 'Кеды'), item(20, 2, 5, 'sent', 'Чужие'), item(12, 4, 3, 'sent', 'Сапоги'), item(12, 5, 4, 'accepted', 'Туфли')] })])
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(cards()).toHaveLength(1))

      await openAccept(user, 6)
      expect(within(billDialog(6)).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell').slice(1).map((cell) => cell.textContent)))
        .toEqual([['Вся строка', 'A-1', 'Кеды', '36-40', '2'], ['Вся строка', 'A-1', 'Сапоги', '36-40', '3']])
      await user.click(submit('Принять', 6))

      expect(accept.mock.calls).toEqual([[6, [{ fileId: 12, sourceRow: 3, count: 2 }, { fileId: 12, sourceRow: 4, count: 3 }], undefined]])
      expect(reject).not.toHaveBeenCalled()
    })

    it('ничего не приехало — «Отклонить накладную»: причина обязательна; «Отмена» — ничего; иначе — reject(накладная, причина, [строка])', async () => {
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(cards()).toHaveLength(2))

      await openAccept(user)
      await user.click(boxChecks()[0])
      await user.clear(note())
      expect(submit('Отклонить накладную').disabled).toBe(true)
      await user.click(within(billDialog()).getByRole('button', { name: 'Отмена' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(reject).not.toHaveBeenCalled()

      await openAccept(user)
      await user.click(boxChecks()[0])
      await user.clear(note())
      await user.type(note(), '  Брак ')
      shipments.mockResolvedValue([shipment({ id: 5, status: 'rejected', note: 'Брак', items: [item(12, 3, 2, 'rejected')] }), acceptedShipment])
      await user.click(submit('Отклонить накладную'))

      expect(reject.mock.calls).toEqual([[5, 'Брак', [{ fileId: 12, sourceRow: 3, count: 2 }]]])
      expect(accept).not.toHaveBeenCalled()
      await waitFor(() => expect(file).toHaveBeenCalledTimes(2))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    })

    it('пока идёт запрос по накладной — кнопки недоступны во всех карточках', async () => {
      shipments.mockResolvedValue([waiting, shipment({ id: 6, items: [item(12, 5, 4, 'sent')] }), shipment({ id: 4, status: 'accepted', items: [item(12, 4, 3, 'accepted')] })])
      let done: (value: Shipment) => void = () => undefined
      undo.mockReturnValue(new Promise((resolve) => { done = resolve }))
      const { user } = await openFile(order(mixedPath), cargo)
      const names = ['Принять накладную № 5', 'Принять накладную № 6', 'Вернуть от импортёра', 'Отменить приёмку накладной № 4']
      await waitFor(() => expect(allCards().flatMap(buttonNames)).toEqual(names))

      await user.click(screen.getByRole('button', { name: 'Отменить приёмку накладной № 4' }))

      expect(cardButtons().map((button) => button.disabled)).toEqual([true, true, true, true])
      await act(async () => done({} as Shipment))
      await waitFor(() => expect(cardButtons().map((button) => button.disabled)).toEqual([false, false, false, false]))
    })

    it('после решения заказ вернул 404 (строк логиста в нём не осталось) — переход в список заказов', async () => {
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(cards()).toHaveLength(2))
      file.mockRejectedValue(Object.assign(new Error('Не найдено'), { status: 404 }))

      await openAccept(user)
      await user.click(boxChecks()[0])
      await user.click(submit('Отклонить накладную'))

      await waitFor(() => expect(window.location.pathname).toBe('/marking'))
      expect(reject).toHaveBeenCalledTimes(1)
    })

    it('ошибка решения — текст ошибки в окне, всё перечитано; заказ 404 — «Файл не найден», остаёмся на адресе заказа', async () => {
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(cards()).toHaveLength(2))
      accept.mockRejectedValue(Object.assign(new Error('Строка уже решена'), { status: 409 }))

      await openAccept(user)
      await user.click(submit())

      expect((await within(billDialog()).findByRole('alert')).textContent).toBe('Строка уже решена')
      await waitFor(() => expect(file).toHaveBeenCalledTimes(2))
      expect(shipments).toHaveBeenCalledTimes(2)
      expect(stock).toHaveBeenCalledTimes(2)
      cleanup()

      const again = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(cards()).toHaveLength(2))
      file.mockRejectedValue(Object.assign(new Error('Не найдено'), { status: 404 }))
      await openAccept(again.user)
      await again.user.click(submit())

      expect(await screen.findByText(/^Файл не найден/)).toBeTruthy()
      expect(window.location.pathname).toBe('/marking/12')
    })
  })

  describe('из «Приёмки»: ?bill=<накладная>', () => {
    // jsdom не умеет scrollIntoView — подменяем и запоминаем карточки накладных, к которым прокрутили.
    let scrolled: Element[]
    beforeEach(() => {
      scrolled = []
      Element.prototype.scrollIntoView = vi.fn(function (this: Element) { if (this.matches('li.mk-transfer')) scrolled.push(this) })
    })
    afterEach(() => { delete (Element.prototype as Partial<Element>).scrollIntoView; localStorage.removeItem('marking.sideHidden') })
    const rail = () => document.querySelector('.mk-side-rail')

    it('скрытая панель раскрыта на «Передачах», прокручена карточка этой накладной; после решения по другой накладной — не ещё раз', async () => {
      localStorage.setItem('marking.sideHidden', '1')
      window.history.replaceState(null, '', '/marking/12?bill=4')
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(cards()).toHaveLength(2))
      expect(rail()).toBeNull()
      expect(scrolled).toEqual([cards()[1]])
      // Выбор «скрыть панель» — человека: переход из «Приёмки» его не стирает.
      expect(localStorage.getItem('marking.sideHidden')).toBe('1')

      await openAccept(user)
      shipments.mockResolvedValue([shipment({ id: 5, status: 'accepted', items: [item(12, 3, 2, 'accepted')] }), acceptedShipment])
      await user.click(submit())
      await waitFor(() => expect(shipments).toHaveBeenCalledTimes(2))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(scrolled).toHaveLength(1)
    })

    it('приняли саму эту накладную — карточка ушла вниз, под карточки импортёра, второй раз к ней не прокручено', async () => {
      window.history.replaceState(null, '', '/marking/12?bill=5')
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(allCards()).toHaveLength(3))
      expect(scrolled).toEqual([allCards()[0]])

      await openAccept(user)
      shipments.mockResolvedValue([shipment({ id: 5, status: 'accepted', items: [item(12, 3, 2, 'accepted')] }), acceptedShipment])
      await user.click(submit())
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(allCards().map((card) => card.querySelector('.badge')?.textContent)).toEqual(['Ждёт импортёра', 'Принято', 'Принято'])
      expect(scrolled).toEqual([allCards()[1]])
    })

    it('без ?bill= — скрытая панель остаётся скрытой, открытая ни к чему не прокручена', async () => {
      localStorage.setItem('marking.sideHidden', '1')
      await openFile(order(mixedPath), cargo)
      expect(rail()).toBeTruthy()
      cleanup()

      localStorage.removeItem('marking.sideHidden')
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(cards()).toHaveLength(2))
      expect(scrolled).toEqual([])
    })

    it('клиенту ?bill= не действует: скрытая панель скрыта, во вкладке «Передачи» прокрутки нет', async () => {
      localStorage.setItem('marking.sideHidden', '1')
      window.history.replaceState(null, '', '/marking/12?bill=4')
      const { user } = await openFile(order(mixedPath), client)
      expect(rail()).toBeTruthy()
      await user.click(await screen.findByRole('button', { name: 'Показать панель: Передачи' }))
      await waitFor(() => expect(cards()).toHaveLength(2))
      expect(scrolled).toEqual([])
    })
  })

  describe('«Операции» и отправка импортёру', () => {
    // Всё решено: накладная 5 (строка 3 файла) отклонена.
    beforeEach(() => { shipments.mockResolvedValue([shipment({ id: 5, status: 'rejected', items: [item(12, 3, 2, 'rejected')] }), acceptedShipment]) })

    it('ждёт хоть одна строка заказа — недоступны все три отправки, с подсказкой; отклонил последнюю — доступны', async () => {
      const tip = 'Сначала примите или отклоните все накладные заказа'
      shipments.mockResolvedValue([waiting, acceptedShipment])
      stock.mockResolvedValue([{ ...stockRow(2, 1), returned: { boxes: null, count: 1, note: 'Брак', bySystem: false, at: '2026-12-17T09:00:00Z' } }, stockRow(4, 3)])
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(stageBadge(3).textContent).toBe('Ждёт приёмки'))
      fireEvent.click(rowBox(3))
      const buttons = () => [toImporterButton(3), within(bar()).getByRole('button', { name: /^Отправить импортёру · / }), screen.getByRole('button', { name: 'Отправить снова' })] as HTMLButtonElement[]
      expect(buttons().map((button) => [button.disabled, button.getAttribute('data-tip')])).toEqual([[true, tip], [true, tip], [true, tip]])

      await openAccept(user)
      await user.click(boxChecks()[0])
      shipments.mockResolvedValue([shipment({ id: 5, status: 'rejected', items: [item(12, 3, 2, 'rejected')] }), acceptedShipment])
      await user.click(submit('Отклонить накладную'))
      await waitFor(() => expect(toImporterButton(3).disabled).toBe(false))
      if (!screen.queryByRole('group', { name: 'Выбранные строки' })) fireEvent.click(rowBox(3))
      await waitFor(() => expect(buttons().map((button) => button.disabled)).toEqual([false, false, false]))
    })

    it('409 без short (накладная пришла, пока страница открыта) — текст сервера в окне', async () => {
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(toImporterButton(3).disabled).toBe(false))
      importerSend.mockRejectedValue(Object.assign(new Error('Сначала примите или отклоните все накладные этого заказа'), { status: 409 }))
      await user.click(toImporterButton(3))
      const box = sendDialog()
      await user.click(await within(box).findByRole('radio', { name: 'Импортёр Алма' }))
      await user.click(within(box).getByRole('button', { name: 'Отправить' }))
      expect((await within(box).findByRole('alert')).textContent).toBe('Сначала примите или отклоните все накладные этого заказа')
    })

    it('у строки с кодами — «Скачать» и «Отправить строку N импортёру», ждёт импортёра — «Вернуть строку N от импортёра»; нет его кодов — недоступна с причиной; «Нанести» и «логистике» нет', async () => {
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(toImporterButton(3).disabled).toBe(false))

      expect(opsLabels(2)).toEqual(['Скачать коды строки 1', 'Отправить строку 1 импортёру', 'Вернуть строку 1 от импортёра'])
      expect(toImporterButton(1).disabled).toBe(false)
      // У строки 5 файла его кодов не осталось.
      expect(toImporterButton(4).disabled).toBe(true)
      expect(toImporterButton(4).getAttribute('data-tip')).toBe('Коды строки уже отправлены импортёру')
      expect(screen.queryByRole('button', { name: /^Коды строки \d+ нанесены$/ })).toBeNull()
      expect(screen.queryByRole('button', { name: /^Отправить строку \d+$/ })).toBeNull()
    })

    it('окно «Отправить импортёру»: импортёр не выбран; после выбора — send(импортёр, [его коды строки], ключ); окно закрыто, склад и заказ заново', async () => {
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(toImporterButton(3).disabled).toBe(false))
      importerSend.mockResolvedValue({} as Awaited<ReturnType<typeof importerShipmentsApi.send>>)

      await user.click(toImporterButton(3))

      const box = sendDialog()
      expect(await within(box).findByText('Отправится строка 3 (3 кода)')).toBeTruthy()
      const radio = within(within(box).getByRole('radiogroup', { name: 'Кому' })).getByRole('radio', { name: 'Импортёр Алма' }) as HTMLInputElement
      expect(radio.checked).toBe(false)
      expect((within(box).getByRole('button', { name: 'Отправить' }) as HTMLButtonElement).disabled).toBe(true)
      await user.click(radio)
      await user.click(within(box).getByRole('button', { name: 'Отправить' }))

      expect(importerSend).toHaveBeenCalledWith(30, [{ fileId: 12, sourceRow: 4, count: 3 }], expect.any(String))
      expect(send).not.toHaveBeenCalled()
      expect(cargos).not.toHaveBeenCalled()
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      await waitFor(() => expect(file).toHaveBeenCalledTimes(2))
      expect(stock).toHaveBeenCalledTimes(2)
    })

    it('импортёров нет — «Нет импортёров»', async () => {
      importers.mockResolvedValue([])
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(toImporterButton(3).disabled).toBe(false))
      await user.click(toImporterButton(3))
      expect(await within(sendDialog()).findByText('Нет импортёров')).toBeTruthy()
    })

    it('ответ потерян — передача ищется по тому же ключу у importerShipmentsApi; найдена — успех', async () => {
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(toImporterButton(3).disabled).toBe(false))
      importerSend.mockRejectedValue(new Error('Нет связи'))
      importerByKey.mockResolvedValue({} as Awaited<ReturnType<typeof importerShipmentsApi.byKey>>)

      await user.click(toImporterButton(3))
      await user.click(await within(sendDialog()).findByRole('radio', { name: 'Импортёр Алма' }))
      await user.click(within(sendDialog()).getByRole('button', { name: 'Отправить' }))

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(importerByKey).toHaveBeenCalledWith(importerSend.mock.calls[0][2])
      expect(byKey).not.toHaveBeenCalled()
    })

    it('409 с short — количество уменьшено до остатка, склад перечитан; повтор — с остатком и новым ключом', async () => {
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(toImporterButton(3).disabled).toBe(false))
      importerSend.mockRejectedValueOnce(Object.assign(new Error('Кодов меньше'), { status: 409, short: [{ fileId: 12, sourceRow: 4, stock: 1 }] }))
      importerSend.mockResolvedValueOnce({} as Awaited<ReturnType<typeof importerShipmentsApi.send>>)

      await user.click(toImporterButton(3))
      const box = sendDialog()
      await user.click(await within(box).findByRole('radio', { name: 'Импортёр Алма' }))
      await user.click(within(box).getByRole('button', { name: 'Отправить' }))

      expect(await within(box).findByText('Пока окно было открыто, кодов стало меньше. Мы уменьшили количество — проверьте его и отправьте снова.')).toBeTruthy()
      expect(within(box).getByText('Отправится строка 3 (1 код)')).toBeTruthy()
      expect(stock).toHaveBeenCalledTimes(2)

      await user.click(within(box).getByRole('button', { name: 'Отправить' }))
      expect(importerSend).toHaveBeenCalledTimes(2)
      expect(importerSend.mock.calls[1][1]).toEqual([{ fileId: 12, sourceRow: 4, count: 1 }])
      expect(importerSend.mock.calls[1][2]).not.toBe(importerSend.mock.calls[0][2])
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    })

    it('409 с short без остатка — «отправлять нечего», «Отправить» недоступна', async () => {
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(toImporterButton(3).disabled).toBe(false))
      importerSend.mockRejectedValue(Object.assign(new Error('Кодов нет'), { status: 409, short: [{ fileId: 12, sourceRow: 4, stock: 0 }] }))

      await user.click(toImporterButton(3))
      const box = sendDialog()
      await user.click(await within(box).findByRole('radio', { name: 'Импортёр Алма' }))
      await user.click(within(box).getByRole('button', { name: 'Отправить' }))

      expect(await within(box).findByText('Этих кодов у вас больше нет, отправлять нечего.')).toBeTruthy()
      expect((within(box).getByRole('button', { name: 'Отправить' }) as HTMLButtonElement).disabled).toBe(true)
      expect(importerSend).toHaveBeenCalledTimes(1)
    })

    it('строки отмечены — в шапке «Скачать коды» и «Отправить импортёру · N» про них; уходят его коды отмеченных строк, остальные названы: уже отправлены', async () => {
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(toImporterButton(3).disabled).toBe(false))
      importerSend.mockResolvedValue({} as Awaited<ReturnType<typeof importerShipmentsApi.send>>)

      for (const n of [1, 3, 4]) fireEvent.click(rowBox(n))
      // Все коды строки 4 принял импортёр — их логисту сервер уже не отдаёт.
      expect(barItems()).toEqual(['Снять выбор', 'Скачать коды · 2', 'Отправить импортёру · 2'])
      await user.click(within(bar()).getByRole('button', { name: 'Отправить импортёру · 2' }))

      const box = sendDialog()
      expect(await within(box).findByText('Отправятся строки 1, 3 (4 кода)')).toBeTruthy()
      expect(within(box).getByText('Строка 4 уже отправлена')).toBeTruthy()
      await user.click(within(box).getByRole('radio', { name: 'Импортёр Алма' }))
      await user.click(within(box).getByRole('button', { name: 'Отправить' }))

      expect(importerSend).toHaveBeenCalledWith(30, [{ fileId: 12, sourceRow: 2, count: 1 }, { fileId: 12, sourceRow: 4, count: 3 }], expect.any(String))
    })

    it('отмечена только строка, коды которой принял импортёр, — ни «Скачать коды», ни «Отправить импортёру»', async () => {
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(toImporterButton(3).disabled).toBe(false))

      fireEvent.click(rowBox(4))
      expect(barItems()).toEqual(['Снять выбор'])
    })

    it('коды строки доступны, пока импортёр не принял их все: принял часть — «Скачать» и список есть, принял все — только число кодов', async () => {
      await openFile(order({ 2: path(2), 3: path(2, 2), 4: path(3, 2), 5: path(4, 4, 4, 4) }), cargo)
      await waitFor(() => expect(stageBadge(5).textContent).toBe('У клиента'))
      const open = (sourceRow: number) => [opsLabels(sourceRow).some((label) => label?.startsWith('Скачать коды')), tableRow(sourceRow).querySelector('td.mk-marks button') !== null]
      expect([2, 3, 4, 5].map(open)).toEqual([[true, true], [false, false], [true, true], [false, false]])
      expect([3, 5].map((row) => tableRow(row).querySelector('td.mk-marks')?.textContent)).toEqual(['2 кода', '4 кода'])
      expect(within(headActions()).getByRole('link', { name: 'Скачать коды' }).getAttribute('href')).toBe('/api/marking/files/12/codes.xlsx?rows=2,4')
    })

    it('импортёр принял все коды заказа — ни кнопок кодов, ни галочек строк', async () => {
      stock.mockResolvedValue([])
      await openFile(order({ 2: path(2, 2), 3: path(2, 2), 4: path(3, 3), 5: path(4, 4) }), cargo)
      await waitFor(() => expect(stageBadge(5).textContent).toBe('У импортёра'))
      expect(screen.queryByRole('link', { name: /^Скачать коды/ })).toBeNull()
      expect(document.querySelector('td.mk-marks button')).toBeNull()
      expect(within(grid()).queryAllByRole('checkbox')).toEqual([])
    })
  })

  describe('шапка', () => {
    const headLabels = () => within(headActions()).queryAllByRole('button').map((button) => button.textContent)
    const sendAll = () => within(headActions()).getByRole('button', { name: /^Отправить импортёру · / }) as HTMLButtonElement

    it('пути нет; «Скачать коды» и «Отправить импортёру · N» — строки, коды которых ещё не принял импортёр, и у него на складе; окно — на все такие строки', async () => {
      shipments.mockResolvedValue([acceptedShipment])
      importerSend.mockResolvedValue({} as Awaited<ReturnType<typeof importerShipmentsApi.send>>)
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(headLabels()).toEqual(['Отправить импортёру · 2']))
      expect(screen.queryByRole('navigation', { name: 'Путь файла' })).toBeNull()
      expect(within(headActions()).getByRole('link', { name: 'Скачать коды' }).getAttribute('href')).toBe('/api/marking/files/12/codes.xlsx?rows=2,3,4')

      await user.click(sendAll())
      expect(await within(sendDialog()).findByText('Отправятся строки 1, 3 (4 кода)')).toBeTruthy()
      await user.click(await within(sendDialog()).findByRole('radio', { name: 'Импортёр Алма' }))
      await user.click(within(sendDialog()).getByRole('button', { name: 'Отправить' }))
      expect(importerSend).toHaveBeenCalledWith(30, [{ fileId: 12, sourceRow: 2, count: 1 }, { fileId: 12, sourceRow: 4, count: 3 }], expect.any(String))
    })

    it('заказ ждёт его приёмки — «Отправить импортёру» недоступна с причиной; кодов на складе нет — кнопки нет', async () => {
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(sendAll().disabled).toBe(true))
      expect(sendAll().getAttribute('data-tip')).toBe('Сначала примите или отклоните все накладные заказа')
      cleanup()

      stock.mockResolvedValue([stockRow(2, 0, 2), stockRow(4, 0, 3)])
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(stageBadge(2).textContent).toBe('Отправлено импортёру'))
      expect(headLabels()).toEqual([])
    })

    it('панель с передачами сама не сворачивается', async () => {
      await openFile(order(mixedPath), cargo)
      expect(document.querySelector('.mk-side-rail')).toBeNull()
      expect(screen.getByRole('tabpanel', { name: 'Передачи' })).toBeTruthy()
    })
  })

  describe('данные логиста ещё не пришли или не загрузились', () => {
    const never = <T,>() => new Promise<T>(() => undefined)

    it('склад или передачи грузятся — статус строк «…», не «Принято»', async () => {
      stock.mockReturnValue(never())
      await openFile(order(mixedPath), cargo)
      expect(stages().map(([label]) => label)).toEqual(['…', '…', '…', '…'])
      cleanup()

      shipments.mockReturnValue(never())
      stock.mockResolvedValue(mixedStock())
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(stock).toHaveBeenCalledTimes(2))
      await act(async () => undefined)
      expect(stages().map(([label]) => label)).toEqual(['…', '…', '…', '…'])
    })

    it('склад или передачи упали — «Нет данных», не «Принято»', async () => {
      stock.mockRejectedValue(new Error('Склад недоступен'))
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(stageBadge(4).textContent).toBe('Нет данных'))
      expect(stages().map(([label]) => label)).toEqual(['Нет данных', 'Нет данных', 'Нет данных', 'Нет данных'])
      cleanup()

      stock.mockResolvedValue(mixedStock())
      shipments.mockRejectedValue(new Error('Передачи недоступны'))
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(stageBadge(4).textContent).toBe('Нет данных'))
      expect(screen.queryByText('Принято')).toBeNull()
    })

    it('склад упал — «Отправить импортёру» в строке недоступна: «Не удалось загрузить ваши коды: обновите страницу»; у отмеченных строк кнопки нет', async () => {
      stock.mockRejectedValue(new Error('Склад недоступен'))
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(stageBadge(4).textContent).toBe('Нет данных'))

      expect(toImporterButton(3).disabled).toBe(true)
      expect(toImporterButton(3).getAttribute('data-tip')).toBe('Не удалось загрузить ваши коды: обновите страницу')
      fireEvent.click(rowBox(3))
      expect(within(bar()).queryByRole('button', { name: /^Отправить импортёру/ })).toBeNull()
    })
  })

  describe('окно приёмки, отмена приёмки, передачи импортёру', () => {
    // Отметки коробок (в шапке таблицы — своя, на все показанные).
    const codeChecks = () => within(billDialog()).getAllByRole('checkbox', { name: /^15272-/ }) as HTMLInputElement[]
    const undoButton = () => screen.queryByRole('button', { name: 'Отменить приёмку накладной № 4' }) as HTMLButtonElement | null
    const recallLabels = () => screen.queryAllByRole('button', { name: /^Вернуть строку \d+ от импортёра$/ }).map((button) => button.getAttribute('aria-label'))

    async function openBoxed() {
      boxes.mockResolvedValue([{ fileId: 12, sourceRow: 3, boxes: [{ code: '15272-001', count: 1 }, { code: '15272-002', count: 1 }] }])
      const opened = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(cards()).toHaveLength(2))
      await waitFor(() => expect(stageBadge(3).textContent).toBe('Ждёт приёмки'))
      return opened
    }
    async function openMissing() {
      const opened = await openBoxed()
      await openAccept(opened.user)
      expect(codeChecks()).toHaveLength(2)
      return opened
    }

    it('окно: все коробки отмечены, причины нет — принять можно; снято всё — «Отклонить накладную»; пустая причина — нельзя; иначе — accept с неприехавшими коробками и причиной', async () => {
      const { user } = await openMissing()
      expect(boxes.mock.calls).toEqual([[5]])
      expect(codeChecks().map((box) => [box.getAttribute('aria-label'), box.checked])).toEqual([['15272-001', true], ['15272-002', true]])
      expect(submit('Принять 2 коробки').disabled).toBe(false)
      expect(within(billDialog()).queryByLabelText('Причина')).toBeNull()

      await user.click(codeChecks()[0])
      expect(note().value).toBe('Не приехала')
      await user.click(codeChecks()[1])
      expect(submit('Отклонить накладную').disabled).toBe(false)

      await user.click(codeChecks()[0])
      expect(submit('Принять 1 из 2').disabled).toBe(false)
      await user.clear(note())
      expect(submit().disabled).toBe(true)
      await user.type(note(), '   ')
      expect(submit().disabled).toBe(true)
      await user.type(note(), 'Осталась в Урумчи ')
      shipments.mockResolvedValue([shipment({ id: 5, status: 'accepted', items: [{ ...item(12, 3, 2, 'accepted'), missing: 1 }] }), acceptedShipment])
      await user.click(submit())

      expect(accept.mock.calls).toEqual([[5, [{ fileId: 12, sourceRow: 3, count: 2, missingBoxes: ['15272-002'] }], 'Осталась в Урумчи']])
      expect(reject).not.toHaveBeenCalled()
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      await waitFor(() => expect(file).toHaveBeenCalledTimes(2))
      expect([shipments.mock.calls.length, stock.mock.calls.length]).toEqual([2, 2])
    })

    it('ошибка сервера — в окне, отметки и причина на месте; пока идёт запрос, окно не закрывается; повтор проходит', async () => {
      let fail: (reason: Error) => void = () => undefined
      accept.mockReturnValueOnce(new Promise((_, rejectWith) => { fail = rejectWith }))
      const { user } = await openMissing()
      await user.click(codeChecks()[1])
      await user.clear(note())
      await user.type(note(), 'Потеряли')
      await user.click(submit())

      expect((within(billDialog()).getByRole('button', { name: 'Отмена' }) as HTMLButtonElement).disabled).toBe(true)
      expect([submit().disabled, note().disabled, ...boxChecks().map((box) => box.disabled)]).toEqual([true, true, true, true, true])
      await user.keyboard('{Escape}')
      expect(billDialog()).toBeTruthy()

      await act(async () => fail(Object.assign(new Error('Клиент изменил строку'), { status: 409 })))
      expect((await within(billDialog()).findByRole('alert')).textContent).toBe('Клиент изменил строку')
      expect(screen.getAllByText('Клиент изменил строку')).toHaveLength(1)
      await waitFor(() => expect(submit().disabled).toBe(false))
      expect(codeChecks().map((box) => box.checked)).toEqual([true, false])
      expect(note().value).toBe('Потеряли')

      shipments.mockResolvedValue([shipment({ id: 5, status: 'accepted', items: [item(12, 3, 2, 'accepted')] }), acceptedShipment])
      await user.click(submit())
      expect(accept).toHaveBeenCalledTimes(2)
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    })

    it('коробки не загрузились — ошибка и «Повторить»; принять нельзя, пока их нет', async () => {
      const { user } = await openBoxed()
      boxes.mockRejectedValueOnce(new Error('Сервер недоступен'))
      await user.click(acceptButton(5)!)
      expect((await within(billDialog()).findByRole('alert')).textContent).toContain('Сервер недоступен')
      expect(submit().disabled).toBe(true)

      await user.click(within(billDialog()).getByRole('button', { name: 'Повторить' }))
      await waitFor(() => expect(codeChecks()).toHaveLength(2))
      expect(within(billDialog()).queryByRole('alert')).toBeNull()
      expect(boxes).toHaveBeenCalledTimes(2)
    })

    // Снять вторую коробку, вписать причину и принять: первый ответ сервера — 409.
    async function conflict(user: Ev) {
      accept.mockRejectedValueOnce(Object.assign(new Error('Клиент изменил строку'), { status: 409 }))
      await user.click(codeChecks()[1])
      await user.clear(note())
      await user.type(note(), 'Потеряли')
      await user.click(submit())
    }

    it('409: клиент дослал коды — в окне новые коробки, снятая отметка и причина целы, повтор уходит с новым count', async () => {
      const { user } = await openMissing()
      shipments.mockResolvedValue([shipment({ id: 5, items: [item(12, 3, 3, 'sent')] }), acceptedShipment])
      boxes.mockResolvedValue([{ fileId: 12, sourceRow: 3, boxes: ['15272-001', '15272-002', '15272-003'].map((code) => ({ code, count: 1 })) }])
      await conflict(user)

      await waitFor(() => expect(codeChecks().map((box) => box.checked)).toEqual([true, false, true]))
      expect(note().value).toBe('Потеряли')
      expect(within(billDialog()).getByRole('alert').textContent).toBe('Клиент изменил строку')
      await waitFor(() => expect(submit('Принять 2 из 3').disabled).toBe(false))
      shipments.mockResolvedValue([shipment({ id: 5, status: 'accepted', items: [{ ...item(12, 3, 3, 'accepted'), missing: 1 }] }), acceptedShipment])
      await user.click(submit())

      expect(accept.mock.calls.map(([, rows]) => rows?.[0].count)).toEqual([2, 3])
      expect(accept).toHaveBeenLastCalledWith(5, [{ fileId: 12, sourceRow: 3, count: 3, missingBoxes: ['15272-002'] }], 'Потеряли')
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    })

    it('409: снятой коробки в накладной больше нет — снятых отметок не осталось: причины нет, повтор — без недостачи и с новым count', async () => {
      const { user } = await openMissing()
      shipments.mockResolvedValue([shipment({ id: 5, items: [item(12, 3, 1, 'sent')] }), acceptedShipment])
      boxes.mockResolvedValue([{ fileId: 12, sourceRow: 3, boxes: [{ code: '15272-001', count: 1 }] }])
      await conflict(user)
      await waitFor(() => expect(codeChecks().map((box) => box.checked)).toEqual([true]))
      await waitFor(() => expect(submit('Принять 1 коробку').disabled).toBe(false))
      expect(within(billDialog()).queryByLabelText('Причина')).toBeNull()
      await user.click(submit())
      expect(accept).toHaveBeenLastCalledWith(5, [{ fileId: 12, sourceRow: 3, count: 1 }], undefined)
    })

    it.each([
      ['строка уже решена', [shipment({ id: 5, status: 'accepted', decidedAt: '2026-12-16T10:00:00Z', items: [item(12, 3, 2, 'accepted')] }), acceptedShipment]], ['клиент отозвал накладную', [acceptedShipment]],
    ])('409: %s — окно закрыто, ошибка на странице', async (_, list) => {
      const { user } = await openMissing()
      shipments.mockResolvedValue(list)
      await conflict(user)
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(await screen.findByText('Клиент изменил строку')).toBeTruthy()
      expect(accept).toHaveBeenCalledTimes(1)
    })

    it('409, и новые коробки не загрузились — «Повторить»; принять нельзя; после повтора отметка и причина целы', async () => {
      const { user } = await openMissing()
      boxes.mockRejectedValueOnce(new Error('Сервер недоступен'))
      shipments.mockResolvedValue([shipment({ id: 5, changedAt: '2026-12-15T12:30:00Z', items: [item(12, 3, 2, 'sent')] }), acceptedShipment])
      await conflict(user)

      const again = await within(billDialog()).findByRole('button', { name: 'Повторить' })
      expect(within(billDialog()).getAllByRole('alert').map((alert) => alert.querySelector('.alert-body')?.textContent)).toEqual(['Сервер недоступен', 'Клиент изменил строку'])
      expect(submit().disabled).toBe(true)

      await user.click(again)
      await waitFor(() => expect(codeChecks().map((box) => box.checked)).toEqual([true, false]))
      expect(note().value).toBe('Потеряли')
      expect(submit('Принять 1 из 2').disabled).toBe(false)
    })

    // Строка 4 файла: принято 3 кода, из них missing не приехало; у логиста сейчас atCargo.
    it.each([[3, 0, true], [2, 0, false], [0, 0, false], [2, 1, true], [1, 1, false]])('«Отменить приёмку» — пока все принятые коды у логиста: у него %i из 3, не приехало %i — %s', async (atCargo, missing, seen) => {
      stock.mockResolvedValue([stockRow(4, atCargo)])
      shipments.mockResolvedValue([shipment({ id: 4, status: 'accepted', decidedAt: '2026-12-16T09:00:00Z', items: [{ ...item(12, 4, 3, 'accepted'), missing }] })])
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(stageBadge(4).textContent).toBe('Принято'))
      expect(cards()).toHaveLength(1)
      expect(undoButton() !== null).toBe(seen)
    })

    it('«Отменить приёмку» → подтверждение → undo, всё перечитано, строка снова ждёт; «Не отменять» — запроса нет', async () => {
      file.mockResolvedValue(order(mixedPath))
      undo.mockResolvedValue({} as Shipment)
      const user = userEvent.setup()
      render(<ConfirmProvider><MarkingPage user={cargo} fileId={12} onLogout={() => undefined} /></ConfirmProvider>)
      await waitFor(() => expect(undoButton()).not.toBeNull())

      await user.click(undoButton()!)
      let ask = screen.getByRole('dialog', { name: 'Отменить приёмку строки 3?' })
      expect(within(ask).getByText('Строка снова будет ждать вашей приёмки.')).toBeTruthy()
      await user.click(within(ask).getByRole('button', { name: 'Не отменять' }))
      expect(undo).not.toHaveBeenCalled()

      await user.click(undoButton()!)
      ask = screen.getByRole('dialog', { name: 'Отменить приёмку строки 3?' })
      stock.mockResolvedValue([stockRow(2, 1, 1)])
      shipments.mockResolvedValue([waiting, shipment({ id: 4, items: [item(12, 2, 2, 'accepted'), item(12, 4, 3, 'sent')] })])
      await user.click(within(ask).getByRole('button', { name: 'Отменить приёмку' }))

      expect(undo.mock.calls).toEqual([[4, [{ fileId: 12, sourceRow: 4 }]]])
      await waitFor(() => expect(stageBadge(4).textContent).toBe('Ждёт приёмки'))
      expect(acceptButton(4)).not.toBeNull()
      expect([file.mock.calls.length, shipments.mock.calls.length, stock.mock.calls.length]).toEqual([2, 2, 2])
      expect(undoButton()).toBeNull()
    })

    it('«Отменить приёмку» — одна на накладную: все её строки, чьи коды ещё у логиста, одним запросом', async () => {
      stock.mockResolvedValue([stockRow(2, 2), stockRow(4, 3), stockRow(5, 1, 3)])
      undo.mockResolvedValue({} as Shipment)
      const { user } = await openBoxed()
      await waitFor(() => expect(undoButton()).not.toBeNull())
      expect(screen.getAllByRole('button', { name: /^Отменить приёмку/ })).toHaveLength(1)

      await user.click(undoButton()!)
      expect(confirmSpy).toHaveBeenLastCalledWith('Отменить приёмку строк: 2?')
      expect(undo.mock.calls).toEqual([[4, [{ fileId: 12, sourceRow: 2 }, { fileId: 12, sourceRow: 4 }]]])
    })

    it('«Отменить приёмку» — строка принята в двух накладных, коды одной уже у импортёра: ни в одной её не отменить, остальные — можно', async () => {
      // Строка 4: в № 4 принято 4 из 10 (ушли импортёру), дослано и принято в № 6 ещё 6 — у логиста 6.
      stock.mockResolvedValue([stockRow(4, 6, 4), stockRow(5, 4)])
      shipments.mockResolvedValue([
        shipment({ id: 6, status: 'accepted', decidedAt: '2026-12-17T09:00:00Z', items: [item(12, 4, 6, 'accepted')] }),
        shipment({ id: 4, status: 'accepted', decidedAt: '2026-12-16T09:00:00Z', items: [{ ...item(12, 4, 10, 'accepted'), missing: 6 }, item(12, 5, 4, 'accepted')] }),
      ])
      undo.mockResolvedValue({} as Shipment)
      const { user } = await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(undoButton()).not.toBeNull())
      expect(screen.getAllByRole('button', { name: /^Отменить приёмку/ })).toEqual([undoButton()])
      await user.click(undoButton()!)
      expect(undo.mock.calls).toEqual([[4, [{ fileId: 12, sourceRow: 5 }]]])
    })

    it('«Отменить приёмку» строки с недостачей — подтверждение предупреждает, что неприехавшие коробки остались у клиента', async () => {
      file.mockResolvedValue(order(mixedPath))
      stock.mockResolvedValue([stockRow(4, 2)])
      shipments.mockResolvedValue([shipment({ id: 4, status: 'accepted', decidedAt: '2026-12-16T09:00:00Z', items: [{ ...item(12, 4, 3, 'accepted'), missing: 1, note: 'Не приехала' }] })])
      const user = userEvent.setup()
      render(<ConfirmProvider><MarkingPage user={cargo} fileId={12} onLogout={() => undefined} /></ConfirmProvider>)
      await waitFor(() => expect(undoButton()).not.toBeNull())
      await user.click(undoButton()!)
      expect(screen.getByRole('dialog', { name: 'Отменить приёмку строки 3?' }).querySelector('.modal-body')?.textContent)
        .toBe('Строка снова будет ждать вашей приёмки. Коды неприехавших коробок остались у клиента: чтобы принять и их, он должен отправить их снова.')
    })

    it('импортёр вернул коды: всю строку — «Вернул импортёр»; часть, часть снова отправлена, есть принятые или строка ждёт приёмки — обычный шаг; что и почему — в подсказке и описании ячейки', async () => {
      const returned = (count: number, codes: string[] | null = null) => ({ boxes: codes, count, note: 'Не приехала', bySystem: false, at: '2026-12-17T09:00:00Z' })
      const tip = (count: string) => `Импортёр вернул ${count}. Причина: «Не приехала»`
      // Статус строки: подпись, тон, подсказка и описание ячейки для диктора.
      const view = (sourceRow: number) => { const badge = stageBadge(sourceRow); return [badge.textContent, badge.className, badge.getAttribute('data-tip'), stageTd(sourceRow).getAttribute('aria-description')] }

      stock.mockResolvedValue([{ ...stockRow(2, 2), returned: returned(2, ['15271-001', '15271-002']) }, { ...stockRow(3, 0), returned: returned(2) }, { ...stockRow(4, 3), returned: returned(1) }, { ...stockRow(5, 1), returned: returned(1) }])
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(stageBadge(2).textContent).toBe('Вернул импортёр'))
      const got = 'Импортёр не получил: 15271-001, 15271-002. Причина: «Не приехала»'
      expect(view(2)).toEqual(['Вернул импортёр', 'badge error', got, got])
      expect(view(3)).toEqual(['Ждёт приёмки', 'badge warn', tip('2 кода'), tip('2 кода')])
      expect(view(4)).toEqual(['Принято', 'badge ok', tip('1 код'), tip('1 код')])
      expect(view(5)).toEqual(['Введено в оборот 1/4', 'badge info', tip('1 код'), tip('1 код')])
      cleanup()

      // Строку 4 вернули целиком, 1 код из 3 уже отправлен снова; строку 2 не возвращали.
      stock.mockResolvedValue([stockRow(2, 2), { ...stockRow(4, 2, 1), returned: returned(3) }])
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(stageBadge(2).textContent).toBe('Принято'))
      expect(view(4)).toEqual(['Отправлено импортёру 1/3', 'badge info', tip('3 кода'), tip('3 кода')])
      expect(view(2)).toEqual(['Принято', 'badge ok', null, null])
    })

    it('отмена приёмки не прошла (409) — ошибка на странице, всё перечитано', async () => {
      undo.mockRejectedValue(Object.assign(new Error('Коды уже отправлены импортёру'), { status: 409 }))
      const { user } = await openBoxed()
      await waitFor(() => expect(undoButton()).not.toBeNull())
      await user.click(undoButton()!)
      expect(await screen.findByText('Коды уже отправлены импортёру')).toBeTruthy()
      await waitFor(() => expect(file).toHaveBeenCalledTimes(2))
      expect(shipments).toHaveBeenCalledTimes(2)
    })

    it('«Вернуть строку N от импортёра» — только у строки, чьи коды ждут импортёра; подтверждение → recall, всё перечитано', async () => {
      importerRecall.mockResolvedValue(undefined)
      const { user } = await openBoxed()
      await waitFor(() => expect(recallLabels()).toEqual(['Вернуть строку 1 от импортёра']))

      confirmSpy.mockReturnValueOnce(false)
      await user.click(screen.getByRole('button', { name: 'Вернуть строку 1 от импортёра' }))
      expect(confirmSpy).toHaveBeenLastCalledWith('Вернуть строку 1 от импортёра?')
      expect(importerRecall).not.toHaveBeenCalled()

      stock.mockResolvedValue([stockRow(2, 2), stockRow(4, 3), stockRow(5, 0)])
      await user.click(screen.getByRole('button', { name: 'Вернуть строку 1 от импортёра' }))
      expect(importerRecall.mock.calls).toEqual([[[{ fileId: 12, sourceRow: 2 }]]])
      expect(recall).not.toHaveBeenCalled()
      await waitFor(() => expect(stageBadge(2).textContent).toBe('Принято'))
      expect(recallLabels()).toEqual([])
      expect([file.mock.calls.length, shipments.mock.calls.length, stock.mock.calls.length]).toEqual([2, 2, 2])
    })

    it('импортёр уже принял (409) — ошибка на странице, всё перечитано', async () => {
      importerRecall.mockRejectedValue(Object.assign(new Error('Импортёр уже принял эти коды'), { status: 409 }))
      const { user } = await openBoxed()
      await user.click(await screen.findByRole('button', { name: 'Вернуть строку 1 от импортёра' }))
      expect(await screen.findByText('Импортёр уже принял эти коды')).toBeTruthy()
      await waitFor(() => expect(stock).toHaveBeenCalledTimes(2))
    })

    describe('карточки передач импортёру', () => {
      const back = (sourceRow: number, note: string, extra: Partial<CargoStockRow['returned'] & object> = {}): CargoStockRow =>
        ({ ...stockRow(sourceRow, 2), returned: { boxes: null, count: 1, note, bySystem: false, at: '2026-12-17T09:00:00Z', importerName: 'Импортёр Алма', ...extra } })
      const lines = transferLines

      it('«Вернул импортёр», «Ждёт импортёра», «Принято»: кто, сколько кодов, строки; строк других заказов нет; у принятой кнопок нет', async () => {
        stock.mockResolvedValue([back(2, 'Не приехала', { boxes: ['15271-001'] }), back(3, 'Не приехала'), { ...stockRow(4, 0, 3), sentTo: 'Импортёр Алма' },
          { ...stockRow(5, 0), accepted: 4, acceptedBy: 'Импортёр Бета' }, { ...stockRow(7, 0, 9, 20), accepted: 9 }])
        await openFile(order(mixedPath), cargo)
        await waitFor(() => expect(importerCards()).toHaveLength(3))
        const [returned, sent, taken] = importerCards()

        expect(importerCards().map((card) => card.querySelector('.badge')?.textContent)).toEqual(['Вернул импортёр', 'Ждёт импортёра', 'Принято'])
        expect(importerCards().map((card) => card.querySelector('summary')?.textContent)).toEqual(['2 товара, 2 кода', '1 товар, 3 кода', '1 товар, 4 кода'])
        expect(importerCards().map((card) => card.querySelector('.mk-transfer-cargo')?.textContent)).toEqual(['Импортёр Алма', 'Импортёр Алма', 'Импортёр Бета'])
        expect(importerCards().map(buttonNames)).toEqual([['Отправить снова'], ['Вернуть от импортёра'], []])
        expect(returned.querySelector('.mk-transfer-time')?.textContent).toBe(`Возвращено ${dateTimeText('2026-12-17T09:00:00Z')}`)
        // Причина одна на всех — один раз над строками, у строки — только неприехавшие коробки.
        expect(within(returned).getAllByText(/Причина/).map((el) => el.textContent)).toEqual(['Причина: «Не приехала»'])
        expect(lines(returned)).toEqual(['Кеды · A-1 · 36-40 · 1', 'Импортёр не получил: 15271-001.', 'Кеды · A-1 · 36-40 · 1'])
        expect(lines(sent)).toEqual(['Кеды · A-1 · 36-40 · 3'])
        expect(lines(taken)).toEqual(['Кеды · A-1 · 36-40 · 4'])
      })

      it('номера накладных импортёру — в карточках «Ждёт импортёра» и «Принято», без повторов; старый сервер их не отдаёт', async () => {
        const time = () => importerCards().map((card) => card.querySelector('.mk-transfer-time')?.textContent)
        stock.mockResolvedValue([{ ...stockRow(2, 0, 1), sentBills: '20588' }, { ...stockRow(4, 0, 3), sentBills: '20588, 20589' }, { ...stockRow(5, 0), accepted: 4, acceptedBills: '20101' }])
        await openFile(order(mixedPath), cargo)
        await waitFor(() => expect(time()).toEqual(['Отправлено импортёру · накладные № 20588, 20589', 'Принято импортёром · накладная № 20101']))
        cleanup()
        stock.mockResolvedValue([stockRow(4, 0, 3), { ...stockRow(5, 0), accepted: 4 }])
        await openFile(order(mixedPath), cargo)
        await waitFor(() => expect(time()).toEqual(['Отправлено импортёру', 'Принято импортёром']))
      })

      it('причины возврата разные — у каждой строки своя; имени импортёра нет (старый сервер) — «Импортёр»', async () => {
        stock.mockResolvedValue([back(2, 'Брак', { importerName: undefined }), back(4, 'Импортёр удалён', { importerName: undefined, bySystem: true })])
        await openFile(order(mixedPath), cargo)
        await waitFor(() => expect(importerCards()).toHaveLength(1))
        expect(importerCards()[0].querySelector('.mk-transfer-cargo')?.textContent).toBe('Импортёр')
        expect(lines(importerCards()[0])).toEqual(['Кеды · A-1 · 36-40 · 1', 'Импортёр вернул 1 код. Причина: «Брак»', 'Кеды · A-1 · 36-40 · 1', 'Отклонила система: Импортёр удалён'])
      })

      it('«Отправить снова» — окно импортёра со всеми возвращёнными строками и всеми их кодами у логиста; после отправки всё перечитано', async () => {
        shipments.mockResolvedValue([shipment({ id: 5, status: 'accepted', items: [item(12, 3, 2, 'accepted')] }), acceptedShipment])
        stock.mockResolvedValue([back(2, 'Брак'), stockRow(3, 1), back(4, 'Брак')])
        importerSend.mockResolvedValue({} as Awaited<ReturnType<typeof importerShipmentsApi.send>>)
        const { user } = await openFile(order(mixedPath), cargo)
        await user.click(await screen.findByRole('button', { name: 'Отправить снова' }))

        const box = sendDialog()
        expect(await within(box).findByText('Отправятся строки 1, 3 (4 кода)')).toBeTruthy()
        await user.click(within(box).getByRole('radio', { name: 'Импортёр Алма' }))
        await user.click(within(box).getByRole('button', { name: 'Отправить' }))

        expect(importerSend.mock.calls).toEqual([[30, [{ fileId: 12, sourceRow: 2, count: 2 }, { fileId: 12, sourceRow: 4, count: 2 }], expect.any(String)]])
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        await waitFor(() => expect([file.mock.calls.length, shipments.mock.calls.length, stock.mock.calls.length]).toEqual([2, 2, 2]))
      })

      it('«Вернуть от импортёра» — подтверждение, один запрос со всеми ждущими импортёра строками; отказ от подтверждения — ничего; 409 — ошибка на странице, всё перечитано', async () => {
        stock.mockResolvedValue([stockRow(2, 1, 1), stockRow(4, 0, 3), stockRow(5, 0), stockRow(7, 0, 9, 20)])
        importerRecall.mockRejectedValue(Object.assign(new Error('Импортёр уже принял эти коды'), { status: 409 }))
        const { user } = await openFile(order(mixedPath), cargo)
        const button = await screen.findByRole('button', { name: 'Вернуть от импортёра' })

        confirmSpy.mockReturnValueOnce(false)
        await user.click(button)
        expect(confirmSpy).toHaveBeenLastCalledWith('Вернуть от импортёра строк: 2?')
        expect(importerRecall).not.toHaveBeenCalled()

        await user.click(button)
        expect(importerRecall.mock.calls).toEqual([[[{ fileId: 12, sourceRow: 2 }, { fileId: 12, sourceRow: 4 }]]])
        expect(recall).not.toHaveBeenCalled()
        expect(await screen.findByText('Импортёр уже принял эти коды')).toBeTruthy()
        await waitFor(() => expect([file.mock.calls.length, shipments.mock.calls.length, stock.mock.calls.length]).toEqual([2, 2, 2]))
      })
    })

    it('клиент изменил накладную — логист видит «Изменено»', async () => {
      shipments.mockResolvedValue([{ ...waiting, changedAt: '2026-12-15T12:30:00Z' }, { ...acceptedShipment, changedAt: null }])
      await openFile(order(mixedPath), cargo)
      await waitFor(() => expect(cards()).toHaveLength(2))
      const times = cards().map((card) => card.querySelector('.mk-transfer-time')?.textContent)
      expect(times[0]).toBe(`Отправлено${dateTimeText('2026-12-15T10:00:00Z')}Изменено${dateTimeText('2026-12-15T12:30:00Z')}`)
      expect(times[1]).not.toContain('Изменено')
    })
  })

  it('после решения окно переходит к следующей накладной; её кнопки доступны, только когда перечитаны и заказ, и передачи, и склад', async () => {
    const other = shipment({ id: 6, items: [item(12, 4, 3, 'sent')] })
    shipments.mockResolvedValue([waiting, other])
    const { user } = await openFile(order(mixedPath), cargo)
    await waitFor(() => expect(cards()).toHaveLength(2))
    await waitFor(() => expect(stageBadge(3).textContent).toBe('Ждёт приёмки'))
    await openAccept(user)
    let stockDone: (rows: CargoStockRow[]) => void = () => undefined
    stock.mockReturnValueOnce(new Promise((resolve) => { stockDone = resolve }))
    shipments.mockResolvedValue([shipment({ id: 5, status: 'accepted', items: [item(12, 3, 2, 'accepted')] }), other])

    await user.click(submit())
    await waitFor(() => expect(file).toHaveBeenCalledTimes(2))
    // Отметка в шапке таблицы и строка накладной № 6.
    await waitFor(() => expect(boxChecks(6)).toHaveLength(2))
    await act(async () => undefined)

    const decideButtons = () => [submit(/^Принять/, 6), within(billDialog(6)).getByRole('button', { name: 'Отмена' }) as HTMLButtonElement, ...boxChecks(6)]
    expect(decideButtons().map((button) => button.disabled)).toEqual([true, true, true, true])
    await act(async () => stockDone(mixedStock()))
    await waitFor(() => expect(decideButtons().map((button) => button.disabled)).toEqual([false, false, false, false]))
    expect(accept).toHaveBeenCalledTimes(1)
  })

  it('ждущих накладных больше нет — кнопки карточек доступны, только когда перечитан и склад', async () => {
    const { user } = await openFile(order(mixedPath), cargo)
    await waitFor(() => expect(allCards().flatMap(buttonNames)).toContain('Отменить приёмку накладной № 4'))
    await openAccept(user)
    let stockDone: (rows: CargoStockRow[]) => void = () => undefined
    stock.mockReturnValueOnce(new Promise((resolve) => { stockDone = resolve }))
    shipments.mockResolvedValue([shipment({ id: 5, status: 'accepted', items: [item(12, 3, 2, 'accepted')] }), acceptedShipment])

    await user.click(submit())
    await waitFor(() => expect(file).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(acceptButton(5)).toBeNull())
    await act(async () => undefined)

    expect(cardButtons().length).toBeGreaterThan(0)
    // Окно ещё открыто (закрывает карточки) или кнопки недоступны.
    expect(screen.queryByRole('dialog') !== null || cardButtons().every((button) => button.disabled)).toBe(true)
    await act(async () => stockDone(mixedStock()))
    await waitFor(() => expect(cardButtons().every((button) => !button.disabled)).toBe(true))
    expect(screen.queryByRole('dialog')).toBeNull()

    // Отменили приёмку другой накладной — она снова ждёт, но окно само не открывается.
    undo.mockResolvedValue({} as Shipment)
    shipments.mockResolvedValue([shipment({ id: 4, items: [item(12, 4, 3, 'sent')] })])
    await user.click(screen.getByRole('button', { name: 'Отменить приёмку накладной № 4' }))
    await waitFor(() => expect(acceptButton(4)?.disabled).toBe(false))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('«Коды» и «Код коробки» — число его кодов строки (codePath.shipped), а не все коды строки', async () => {
    const data = counts()
    data.rows = [{ ...data.rows[0], stage: 'received', marks: 20, boxNo: 15271 }, { ...data.rows[1], stage: 'received', marks: 30, boxNo: 15272 }]
    // У логиста 5 кодов строки 2; строки 3 в его передачах нет.
    data.codePath = { 2: path(5) }
    stock.mockResolvedValue([stockRow(2, 5)])
    shipments.mockResolvedValue([shipment({ id: 4, status: 'accepted', decidedAt: '2026-12-16T09:00:00Z', items: [item(12, 2, 5, 'accepted')] })])
    await openFile(data, cargo)

    const marksTd = (sourceRow: number) => tableRow(sourceRow).querySelector('td.mk-marks') as HTMLElement
    const boxTd = (sourceRow: number) => tableRow(sourceRow).querySelector('td.mk-box') as HTMLElement
    expect([marksTd(2).textContent, marksTd(3).textContent]).toEqual(['5 кодов', '—'])
    expect([boxTd(2).textContent, boxTd(3).textContent]).toEqual(['15271-010', '—'])
    cleanup()

    // Клиенту — все коды строки.
    await openFile(data, client)
    expect([(tableRow(2).querySelector('td.mk-marks') as HTMLElement).textContent, (tableRow(3).querySelector('td.mk-marks') as HTMLElement).textContent]).toEqual(['20 кодов', '30 кодов'])
  })

  it('409 с short, но состав окна не меняется (нехватка по другой строке) — ошибка сервера как есть, ключ прежний; склад перечитан', async () => {
    shipments.mockResolvedValue([acceptedShipment])
    const { user } = await openFile(order(mixedPath), cargo)
    await waitFor(() => expect(toImporterButton(3).disabled).toBe(false))
    importerSend.mockRejectedValueOnce(Object.assign(new Error('Кодов у логиста меньше'), { status: 409, short: [{ fileId: 12, sourceRow: 2, stock: 0 }, { fileId: 12, sourceRow: 4, stock: 3 }] }))
    importerSend.mockResolvedValueOnce({} as Awaited<ReturnType<typeof importerShipmentsApi.send>>)

    await user.click(toImporterButton(3))
    const box = sendDialog()
    await user.click(await within(box).findByRole('radio', { name: 'Импортёр Алма' }))
    await user.click(within(box).getByRole('button', { name: 'Отправить' }))

    expect(await within(box).findByText('Кодов у логиста меньше')).toBeTruthy()
    expect(within(box).queryByText(/Мы уменьшили количество/)).toBeNull()
    expect(within(box).getByText('Отправится строка 3 (3 кода)')).toBeTruthy()
    await waitFor(() => expect(stock).toHaveBeenCalledTimes(2))

    await user.click(within(box).getByRole('button', { name: 'Отправить' }))
    expect(importerSend.mock.calls[1][1]).toEqual([{ fileId: 12, sourceRow: 4, count: 3 }])
    expect(importerSend.mock.calls[1][2]).toBe(importerSend.mock.calls[0][2])
  })

  it('клиенту — прежнее: склад логиста не запрашивается, в карточке логистика, кнопок приёмки нет, «Отправить строку N логистике»', async () => {
    shipments.mockResolvedValue([waiting])
    await openFile(order({}), client)
    await waitFor(() => expect(cards()).toHaveLength(1))

    expect(stock).not.toHaveBeenCalled()
    expect(cards()[0].querySelector('.mk-transfer-to')?.textContent).toBe('Карго Восток')
    expect(within(cards()[0]).queryAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Отозвать накладную № 5'])
    expect(screen.getByRole('button', { name: 'Отправить строку 2 логистике' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /импортёру$/ })).toBeNull()
    expect(within(screen.getByRole('tablist', { name: 'Боковая панель' })).getAllByRole('tab').map((tab) => tab.textContent?.replace(/\d+$/, ''))).toEqual(['Вопросы', 'Строка', 'Замечания', 'Передачи'])
  })
})

describe('MarkingPage: импортёр, у которого коды заказа', () => {
  const importer: User = { ...admin, id: 8, name: 'Пётр', role: 'importer' }
  const row = (sourceRow: number, extra: Partial<ImporterStockRow>): ImporterStockRow => ({ fileId: 12, fileName: 'заказ.xlsx', fileCreatedAt: '', clientName: 'ИП Сёмин', sourceRow, name: '', article: '', sizes: '', accepted: 0, circulated: 0, handed: 0, ...extra })
  const path = (circulated: number, clientWaiting = 0) => ({ shipped: 10, accepted: 10, importer: 10, circulated, handed: 0, clientWaiting })
  // Заказ создал другой (9), импортёр его только ведёт; коды — у строк 2 и 3 файла.
  const order = (circulated: number, clientWaiting = 0) => {
    const data = answered({ sent: true, createdBy: 9, importerId: 8, importerName: 'Пётр', clientName: 'ИП Сёмин', codePath: { 2: path(circulated, clientWaiting), 3: path(circulated) } })
    return { ...data, rows: data.rows.map((one) => one.sourceRow < 4 ? { ...one, stage: 'received' as const, marks: 10 } : one) }
  }
  const stage = (sourceRow: number) => tableRow(sourceRow).querySelector('td.mk-stage')?.textContent
  const bar = () => within(screen.getByRole('group', { name: 'Выбранные строки' }))
  const bill = (extra: Partial<ClientShipment> = {}): ClientShipment => ({ id: 5, status: 'sent', note: '', rejectedBySystem: false, importerId: 8, importerName: 'Пётр', importerDeleted: false,
    clientId: 3, clientName: 'ИП Сёмин', clientDeleted: false, codeCount: 10, createdAt: '2026-12-20T10:00:00Z', decidedAt: null,
    items: [{ fileId: 12, fileName: 'заказ.xlsx', sourceRow: 2, name: 'Кеды', article: '', sizes: '', count: 10 }], ...extra })
  // Свой заказ (создал он сам): только в нём у импортёра вкладка «Передачи» и отзыв накладной клиенту.
  const own = (circulated: number, clientWaiting = 0) => ({ ...order(circulated, clientWaiting), createdBy: 8 })
  // Коды загружены — в своём заказе появилась вкладка «Передачи»; в заказе, который он только ведёт, её нет (loadedCodes).
  const loaded = () => screen.findByRole('tab', { name: /^Передачи/ })
  const loadedCodes = async () => { await waitFor(() => expect(importerStockApi.stock).toHaveBeenCalled()); await act(async () => {}) }
  const recallButton = () => screen.getByRole('button', { name: 'Отозвать накладную № 5' }) as HTMLButtonElement
  // Ввод в оборот и передача клиенту — в «Приёмке», по накладным: в заказе этих кнопок нет ни в строке, ни в шапке.
  const noActions = () => expect(screen.queryAllByRole('button', { name: /ввести в оборот|передать/i })).toEqual([])

  it('«Ввести в оборот» и «Передать клиенту» нет ни в строках, ни у отмеченных строк в шапке — и у не введённых, и у введённых кодов; статусы видны', async () => {
    vi.mocked(importerStockApi.stock).mockResolvedValue([row(2, { accepted: 10 }), row(3, { circulated: 10 })])
    const { user } = await openFile({ ...order(0), codePath: { 2: path(0), 3: path(10) } }, importer)
    await loadedCodes()
    expect([stage(2), stage(3)]).toEqual(['У импортёра', 'Введено в оборот'])
    expect([...tableRow(2).querySelectorAll('td.mk-ops a, td.mk-ops button')].map((one) => one.getAttribute('aria-label'))).toEqual(['Скачать коды строки 1', 'Изменить строку 1'])
    noActions()
    expect(screen.queryByRole('tab', { name: /^Передачи/ })).toBeNull()
    for (const n of [1, 2]) await user.click(screen.getByRole('checkbox', { name: `Выбрать строку ${n}` }))
    expect(bar().getByRole('link', { name: 'Скачать коды · 2' }).getAttribute('href')).toBe('/api/marking/files/12/codes.xlsx?rows=2,3')
    noActions()
  })

  it('чужой неотправленный заказ, коды которого он держит, — только просмотр с причиной; выбор строк и «Скачать» есть, действий нет', async () => {
    vi.mocked(importerStockApi.stock).mockResolvedValue([row(2, { accepted: 10 })])
    const { user } = await openFile({ ...order(0), sent: false, importerId: null, importerName: '' }, importer)
    await loadedCodes()
    expect(screen.getByText('Заказ ведёт другой сотрудник: только просмотр')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Удалить строку/ })).toBeNull()
    await user.click(screen.getByRole('checkbox', { name: 'Выбрать строку 1' }))
    expect(bar().getByRole('link', { name: 'Скачать коды · 1' }).getAttribute('href')).toBe('/api/marking/files/12/codes.xlsx?rows=2')
    expect(bar().getAllByRole('button').map((one) => one.getAttribute('aria-label'))).toEqual(['Снять выбор'])
    noActions()
  })

  describe('импортёр, который заказ не ведёт: сами коды — только принятые им по накладным', () => {
    const codeLinks = () => screen.queryAllByRole('link', { name: /^Скачать коды/ }).map((link) => link.getAttribute('href'))
    const lists = () => [...document.querySelectorAll('td.mk-marks button')].map((one) => one.getAttribute('aria-label'))
    // Коды у всех четырёх строк, маркировки открыты.
    const full = (extra: Partial<MarkingFile>) => {
      const data = { ...order(0), createdBy: 3, clientOrder: true, marksOpenedAt: '2026-12-14T10:00:00Z', ...extra }
      return { ...data, rows: data.rows.map((one) => ({ ...one, stage: 'received' as const, marks: 10 })) }
    }

    it.each<[string, Partial<MarkingFile>]>([
      ['ведёт другой', { importerId: 11, importerName: 'ТОО Другой' }],
      ['создал другой импортёр', { createdBy: 11, clientOrder: false, importerId: null, importerName: '' }],
      ['свободен', { importerId: null, importerName: '', free: true }],
    ])('заказ %s, его кодов нет — ни «Скачать коды», ни списка кодов, ни галочек; число кодов видно', async (_, extra) => {
      vi.mocked(importerStockApi.stock).mockResolvedValue([row(2, { fileId: 99, accepted: 10 })])
      await openFile(full(extra), importer)
      await loadedCodes()
      expect([codeLinks(), lists(), within(grid()).queryAllByRole('checkbox')]).toEqual([[], [], []])
      expect(tableRow(2).querySelector('td.mk-marks')?.textContent).toBe('10 кодов')
      expect(marks).not.toHaveBeenCalled()
    })

    it('принял коды строк 2 и 4 — «Скачать коды» и список только у них, в шапке — только они, и у отмеченных тоже; до загрузки склада — ничего', async () => {
      let answer: (rows: ImporterStockRow[]) => void = () => undefined
      vi.mocked(importerStockApi.stock).mockReturnValue(new Promise((resolve) => { answer = resolve }))
      const { user } = await openFile(full({ importerId: 11, importerName: 'ТОО Другой' }), importer)
      expect([codeLinks(), lists()]).toEqual([[], []])
      await act(async () => answer([row(2, { accepted: 10 }), row(4, { handed: 10 })]))
      expect(lists()).toEqual(['Коды маркировки строки 1: 10 кодов', 'Коды маркировки строки 3: 10 кодов'])
      expect(codeLinks()).toEqual(['/api/marking/files/12/codes.xlsx?rows=2,4', '/api/marking/files/12/rows/2/codes.xlsx', '/api/marking/files/12/rows/4/codes.xlsx'])
      await user.click(screen.getByRole('checkbox', { name: 'Выбрать все показанные строки' }))
      expect(bar().getByRole('link', { name: 'Скачать коды · 2' }).getAttribute('href')).toBe('/api/marking/files/12/codes.xlsx?rows=2,4')
    })

    it('ведёт сам — коды всех строк, и пока заказ на доработке', async () => {
      for (const extra of [{}, { sent: false, returnedAt: '2026-12-15T10:00:00Z' }]) {
        vi.mocked(importerStockApi.stock).mockResolvedValue([])
        await openFile(full(extra), importer)
        await loadedCodes()
        expect(codeLinks()).toHaveLength(5)
        expect(lists()).toHaveLength(4)
        cleanup()
      }
    })
  })

  it('клиент вернул все коды — «Вернул клиент»; старая накладная с другим заказом — предупреждение при отзыве', async () => {
    vi.mocked(importerStockApi.stock).mockResolvedValue([row(2, { circulated: 10, returned: { boxes: null, count: 10, note: 'Брак', bySystem: false, at: '' } })])
    const item = { fileId: 12, fileName: 'заказ.xlsx', sourceRow: 3, name: 'Кеды', article: '', sizes: '', count: 10 }
    vi.mocked(clientShipmentsApi.shipments).mockResolvedValue([bill({ codeCount: 40, items: [item, { ...item, fileId: 99, count: 30 }] })])
    file.mockResolvedValue(own(10))
    const user = userEvent.setup()
    render(<ConfirmProvider><MarkingPage user={importer} fileId={12} onLogout={() => undefined} /></ConfirmProvider>)
    await waitFor(() => expect(stage(2)).toBe('Вернул клиент'))
    expect(tableRow(2).querySelector('td.mk-stage')?.getAttribute('aria-description')).toBe('Клиент вернул 10 кодов. Причина: «Брак»')

    const panel = sidePanel('Передачи')
    expect(within(panel).getByText('1 товар, 10 кодов')).toBeTruthy()
    expect(within(panel).queryByRole('link')).toBeNull()
    await user.click(recallButton())
    expect(dialog('Отозвать накладную № 5?').textContent).toContain('вернутся и их коды, всего 40 кодов')
    await user.click(screen.getByRole('button', { name: 'Отозвать' }))
    await waitFor(() => expect(clientShipmentsApi.recall).toHaveBeenCalledWith(5))
  })

  // Кнопки «за клиента» — нанести и отправить логистике, в строках и в шапке.
  const forClient = () => screen.queryAllByRole('button', { name: /^(Коды строки \d+ нанесены|Отправить строку \d+ логистике|Нанести коды · \d+|Отправить (логистике|коды) · \d+)$/ }).map((button) => button.getAttribute('aria-label') ?? button.textContent)
  const NO_LOGIN = 'Клиент ИП Сёмин не входит в систему: коды наносите и отправляете вы'

  it('ведущий импортёр, клиент без входа: заказ он только обрабатывает — «за клиента» не действует, вкладки «Передачи» и отзыва накладной нет', async () => {
    vi.mocked(importerStockApi.stock).mockResolvedValue([row(2, { accepted: 4, circulated: 6 })])
    vi.mocked(clientShipmentsApi.shipments).mockResolvedValue([bill()])
    const { user } = await openFile({ ...order(6), createdBy: 5, clientId: 3, clientNoLogin: true, marksOpenedAt: '2026-12-14T10:00:00Z' }, importer)
    await loadedCodes()

    expect([...tableRow(2).querySelectorAll('td.mk-ops a, td.mk-ops button')].map((one) => one.getAttribute('aria-label'))).toEqual(['Скачать коды строки 1', 'Изменить строку 1'])
    await user.click(screen.getByRole('checkbox', { name: 'Выбрать строку 1' }))
    expect(bar().getByRole('link', { name: 'Скачать коды · 1' })).toBeTruthy()
    expect(forClient()).toEqual([])
    expect(screen.queryByText(NO_LOGIN)).toBeNull()
    expect(screen.queryByRole('tab', { name: /^Передачи/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Отозвать накладную/ })).toBeNull()
    expect(fileShipments).not.toHaveBeenCalled()
    noActions()
  })

  // Заказ импортёра-автора (id 11) передали ему от отключённого: ведёт его автор, а накладные клиенту остались за прежним (id 8).
  it('заказ ведёт другой импортёр — его автор: у прежнего вкладка «Передачи» со своей накладной клиенту и её отзывом', async () => {
    vi.mocked(importerStockApi.stock).mockResolvedValue([row(2, { clientWaiting: 10 })])
    vi.mocked(clientShipmentsApi.shipments).mockResolvedValue([bill()])
    const { user } = await openFile({ ...order(10, 10), createdBy: 11, importerId: 11, importerName: 'ТОО Другой' }, importer)
    await loaded()
    const panel = sidePanel('Передачи')
    expect(panel.querySelectorAll('li.mk-transfer')).toHaveLength(1)
    expect(within(panel).getByText('Накладная № 5')).toBeTruthy()
    await user.click(recallButton())
    await waitFor(() => expect(clientShipmentsApi.recall).toHaveBeenCalledWith(5))
    noActions()
  })

  it.each<[string, Partial<MarkingFile>, number]>([
    ['заказ клиента ведёт он сам', { createdBy: 3, importerId: 8 }, 12],
    ['заказ клиента ведёт другой импортёр', { createdBy: 3, importerId: 11, importerName: 'ТОО Другой' }, 12],
    ['заказ клиента никто не ведёт', { createdBy: 3, importerId: null, importerName: '' }, 12],
    ['заказ другого импортёра-автора, но его кодов в нём нет', { createdBy: 11, importerId: 11, importerName: 'ТОО Другой' }, 99],
  ])('%s — вкладки «Передачи» нет', async (_, extra, fileId) => {
    vi.mocked(importerStockApi.stock).mockResolvedValue([row(2, { fileId, clientWaiting: 10 })])
    vi.mocked(clientShipmentsApi.shipments).mockResolvedValue([bill()])
    await openFile({ ...order(10, 10), ...extra }, importer)
    await loadedCodes()
    expect(screen.queryByRole('tab', { name: /^Передачи/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Отозвать накладную/ })).toBeNull()
  })

  it.each<[string, User, number]>([
    ['клиент, смотрит импортёр', importer, 3], ['поставщик, смотрит импортёр', importer, 9], ['клиент, смотрит администратор', admin, 3], ['поставщик, смотрит администратор', admin, 9],
  ])('заказ создал %s — кнопок «за клиента» нет, даже если клиент без входа', async (_, actor, createdBy) => {
    vi.mocked(importerStockApi.stock).mockResolvedValue([row(2, { accepted: 4, circulated: 6 })])
    const { user } = await openFile({ ...order(6), clientOrder: true, createdBy, clientId: 3, clientNoLogin: true, marksOpenedAt: '2026-12-14T10:00:00Z' }, actor)
    if (actor === importer) await loadedCodes()
    await user.click(screen.getByRole('checkbox', { name: 'Выбрать строку 1' }))
    expect(bar().getByRole('link', { name: 'Скачать коды · 1' })).toBeTruthy()
    expect(forClient()).toEqual([])
    expect(screen.queryByText(NO_LOGIN)).toBeNull()
  })

  it('коды не загрузились — плашка с «Повторить», после повтора они есть; упало перечитывание — плашка снова, отзыв недоступен', async () => {
    const stock = vi.mocked(importerStockApi.stock)
    stock.mockRejectedValueOnce(new Error('Сервер занят')).mockResolvedValueOnce([row(2, { circulated: 10 })]).mockRejectedValue(new Error('Сервер занят'))
    vi.mocked(clientShipmentsApi.shipments).mockResolvedValue([bill()])
    const { user } = await openFile(own(10), importer)
    const failed = async () => (await screen.findByText('Не удалось загрузить ваши коды: Сервер занят')).closest('[role="alert"]') as HTMLElement
    const alert = await failed()
    expect(screen.queryByRole('tab', { name: /^Передачи/ })).toBeNull()
    await user.click(within(alert).getByRole('button', { name: 'Повторить' }))
    await loaded()
    expect(screen.queryByText(/^Не удалось загрузить ваши коды/)).toBeNull()

    sidePanel('Передачи')
    await user.click(recallButton())
    await failed()
    expect(recallButton().disabled).toBe(true)
  })

  it('его кодов в заказе нет — вкладки «Передачи» нет', async () => {
    vi.mocked(importerStockApi.stock).mockResolvedValue([row(2, { fileId: 99, accepted: 5 })])
    await openFile(order(0), importer)
    await waitFor(() => expect(importerStockApi.stock).toHaveBeenCalledTimes(1))
    await act(async () => {})
    expect(screen.queryByRole('tab', { name: /^Передачи/ })).toBeNull()
  })

  it.each(['admin', 'moderator', 'client', 'cargo'] as const)('%s — запроса кодов импортёра нет', async (role) => {
    vi.mocked(importerShipmentsApi.stock).mockResolvedValue([])
    await openFile(order(0), { ...admin, id: 9, role })
    await act(async () => {})
    expect(importerStockApi.stock).not.toHaveBeenCalled()
  })

  it('«Отозвать накладную»: клиент уже решил (409) — ошибка и перечитывание; у решённых отзыва нет, у отклонённой — причина', async () => {
    const bills = vi.mocked(clientShipmentsApi.shipments)
    const rejected = bill({ id: 4, status: 'rejected', note: 'Не тот цвет', decidedAt: '2026-12-20T12:00:00Z' })
    vi.mocked(importerStockApi.stock).mockResolvedValue([row(2, { circulated: 10 })])
    bills.mockResolvedValue([bill(), rejected])
    vi.mocked(clientShipmentsApi.recall).mockRejectedValue(Object.assign(new Error('Клиент уже принял накладную'), { status: 409 }))
    const { user } = await openFile(own(10), importer)
    await loaded()
    const panel = sidePanel('Передачи')
    const recalls = () => within(panel).queryAllByRole('button', { name: /^Отозвать накладную/ }).map((button) => button.getAttribute('aria-label'))
    expect(recalls()).toEqual(['Отозвать накладную № 5'])
    expect(within(panel).getByText('Причина: «Не тот цвет»')).toBeTruthy()
    expect(within(panel).queryByRole('link', { name: 'Скачать накладную' })).toBeNull()

    bills.mockResolvedValue([bill({ status: 'accepted', decidedAt: '2026-12-20T13:00:00Z' }), rejected])
    await user.click(recallButton())
    expect(await screen.findByText('Клиент уже принял накладную')).toBeTruthy()
    await waitFor(() => expect(recalls()).toEqual([]))
    expect(importerStockApi.stock).toHaveBeenCalledTimes(2)
    expect(file).toHaveBeenCalledTimes(2)
  })

  it('отзыв накладной: пока идёт — кнопка недоступна; перечитывание не теряет несохранённую правку и выбор, «Отменить правку» возвращает ячейку, а не статус', async () => {
    const stock = vi.mocked(importerStockApi.stock)
    stock.mockResolvedValue([row(2, { clientWaiting: 10 })])
    vi.mocked(clientShipmentsApi.shipments).mockResolvedValue([bill()])
    let finish = () => {}
    vi.mocked(clientShipmentsApi.recall).mockReturnValue(new Promise((resolve) => { finish = () => resolve(undefined as never) }))
    saveFile.mockReturnValue(new Promise(() => {}))
    const { user } = await openFile(own(10, 10), importer)
    await loaded()
    expect(stage(2)).toBe('Передано клиенту')
    expect(cellButton('Пол', 5).textContent).toBe('Женский')
    await choose(user, 'Пол', 5, 'Мужской')
    await user.click(screen.getByRole('checkbox', { name: 'Выбрать строку 1' }))

    sidePanel('Передачи')
    await user.click(recallButton())
    expect(recallButton().disabled).toBe(true)
    stock.mockResolvedValue([row(2, { circulated: 10 })])
    vi.mocked(clientShipmentsApi.shipments).mockResolvedValue([])
    file.mockResolvedValue(own(10))
    await act(async () => finish())

    await waitFor(() => expect(stage(2)).toBe('Введено в оборот'))
    expect(cellButton('Пол', 5).textContent).toBe('Мужской')
    expect((screen.getByRole('checkbox', { name: 'Выбрать строку 1' }) as HTMLInputElement).checked).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Отменить правку' }))
    expect(cellButton('Пол', 5).textContent).toBe('Женский')
    expect(stage(2)).toBe('Введено в оборот')
  })
})
