import { ClipboardEvent, Fragment, KeyboardEvent, MouseEvent, ReactNode, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button, FileButton, IconButton } from '@/shared/components/Button/Button'
import { NOTHING_FOUND_SHORT } from '@/shared/components/EmptyState/EmptyState'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { ArrowLeftIcon, ArrowRightIcon, CameraIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, ChevronUpIcon, CloseIcon, CopyIcon, DownloadIcon, EditIcon, ExternalIcon, FilterIcon, InfoIcon, MoreIcon, PlusIcon, RedoIcon, SearchIcon, ShieldIcon, BanIcon, BarcodeCheckIcon, BarcodeIcon, BoxIcon, PlayIcon, SaveIcon, TrashIcon, TruckIcon, UndoIcon } from '@/shared/components/icons'
import { Modal } from '@/shared/components/Modal/Modal'
import { PhotoLightbox } from '@/shared/components/PhotoLightbox/PhotoLightbox'
import { Menu, MenuItem, Popover, usePopover } from '@/shared/components/Popover/Popover'
import { ProgressBar } from '@/shared/components/ProgressBar/ProgressBar'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { Toast } from '@/shared/components/Toast/Toast'
import { savedAtText } from '@/shared/lib/dates'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { Link } from '@/shared/router/Link'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { BeforeNavigate, beforeNavigateEvent, navigate, paths } from '@/shared/router/router'
import { canMarkingRules, User, isAdmin, onlyMarking, onlyShipments } from '@/shared/types/user'
import { AcceptBillDialog } from './AcceptBillDialog'
import { ClientDialog } from './ClientDialog'
import { CodePath, MarkingAI, MarkingCell, MarkingCheck, MarkingClient, MarkingField, MarkingFile, MarkingOptions, MarkingRemark, MarkingResult, MarkingRow, MarkingRuleValues, MarkingStage, markingApi } from './markingApi'
import { AskGroup, BY_CALC, count as cellCount, BY_HUMAN, clientStageNote, ColumnFilter, HintLine, RemarkGroup, RowFilter, RowReject, RowStage, applyToRows, askByField, askGroups, cellHelp, cellHint, clearToAsk, clipboardValues, countDecisions, countStatuses, fillRows, filterOptions, fullSizes, groupRemarks, initialFields, isByRule, isGreenFix, lockedChange, matchesColumnFilter, mergeStages, nextGroup, nextPanelGroup, optionOf, PanelItem, panelItems, pasteCells, pasteTargets, remarkCells, remarkRowSet, rowMatches, rowStage, rowTodos, sameEdit, selectOptions, sourceKey, stepAsk, toClipboardText, upperFirst, WaybillGroup, NO_CODES, waybillGroups } from './markingGroups'
import { MarkingPath, type PathItem } from './MarkingPath'
import { RuleChoices, SizeLinesEditor } from './RuleEditor'
import { SizeLine, ruleEdit, fillRule, linesText, openLines, ruleChoices, ruleFillable, sameByRule, textFor } from './ruleFill'
import { listPath, listed, marksReady, orderBadge, orderSteps, pageOrder, pollParsing } from './markingList'
import { ClientShipment, clientShipmentsApi } from './clientShipmentsApi'
import { CargoStockRow, ReturnedCodes, importerShipmentsApi } from './importerShipmentsApi'
import { ImporterStockRow, importerStockApi } from './importerStockApi'
import { SendDialog, SendOf } from './SendDialog'
import { Bill, SendError, Shipment, ShipmentItem, ShipmentStatus, itemState, shipmentsApi } from './shipmentsApi'
import { ShipmentBadge } from './stock/ShipmentBadge'
import { billNote, codesText, dateText, dateTimeText, itemCountText, missingText, returnedText, rowsText } from './stock/stockModel'
import '@/shared/styles/list-page.css'
import './MarkingPage.css'

// Пауза после последней правки до сохранения на сервер: несколько правок подряд — один запрос.
const SAVE_DELAY = 800

// Короткие заголовки таблицы — столбцы уже; полное название — в подсказке заголовка, окошке и подписях ячеек.
export const SHORT_TITLES: Record<string, string> = {
  child: 'Детская', gender: 'Пол', usage: 'Назначение', boxes: 'Коробок', pairsPerBox: 'Пар в коробке',
  document: 'Документ', producer: 'Производитель', kpved: 'КП ВЭД', tnved: 'ТН ВЭД',
}
// Связанные поля количеств: окошко одного показывает, что в файле у остальных.
const COUNT_KEYS = ['boxes', 'pairsPerBox', 'totalPairs']
const QTY_KEYS = ['sizes', ...COUNT_KEYS]

// sheet — лист таблицы в момент правки: опоздавшее сохранение прежнего листа сервер отклонит (409), а не затрёт новый разбор.
type Pending = { sheet: string; rows: MarkingRow[]; remarks?: MarkingRemark[] }
type SaveState = { state: 'idle' | 'saving' | 'saved' } | { state: 'error'; message: string }
// Ячейка таблицы (индекс строки в result.rows); query — начальный текст поиска или поля (окошко открыто печатным
// символом на ячейке).
type CellRef = { index: number; key: string; query?: string }
// Выделение — строки одного столбца key (индексы в result.rows); anchor — строка, от которой тянут Shift. withHidden —
// строки, скрытые фильтром, остаются в выделении (переключатель «Куда» в окошке ячейки).
type Selection = { key: string; indexes: number[]; anchor: number; withHidden?: boolean }
// Куда перейти программно: окошко ячейки; flash — только прокрутка и подсветка (номер строки в замечании);
// move — сделать активной, прокрутить и перевести на неё фокус, без окошка (стрелки); select — выделение вместо
// одной этой ячейки (решение целиком).
type Target = CellRef & { flash?: boolean; move?: boolean; select?: Selection }
// Фильтр столбца и что нужно для подписи чипа: texts — отмеченные значения (как написаны в файле или таблице), если
// отмечены не все из списка окошка фильтра; нет — фильтр не по отдельным значениям. manual — поставлен окошком фильтра
// (не фильтр решения из openGroup).
type ColFilter = ColumnFilter & { texts?: string[]; manual?: boolean }
// Фильтров столбцов нет — один и тот же массив: повторная установка не перерисовывает страницу.
const NO_FILTERS: ColFilter[] = []
const single = (cell: { index: number; key: string }): Selection => ({ key: cell.key, indexes: [cell.index], anchor: cell.index })
const sameCell = (a: MarkingCell | undefined, b: MarkingCell | undefined) => a === b || a !== undefined && b !== undefined
  && a.value === b.value && a.status === b.status && a.source === b.source && String(a.options ?? '') === String(b.options ?? '')
  && (['by', 'note', 'reason', 'was', 'from'] as const).every((key) => (a[key] ?? '') === (b[key] ?? ''))
const sameCells = (a: MarkingRow, b: MarkingRow) => a.cells === b.cells
  || Object.keys(a.cells).length === Object.keys(b.cells).length && Object.keys(a.cells).every((key) => sameCell(a.cells[key], b.cells[key]))
const sameRow = (a: MarkingRow, b: MarkingRow) => sameCells(a, b) && (a.stage ?? '') === (b.stage ?? '') && (a.stageNote ?? '') === (b.stageNote ?? '')
  && (a.marks ?? 0) === (b.marks ?? 0) && (a.boxNo ?? 0) === (b.boxNo ?? 0) && Boolean(a.applied) === Boolean(b.applied) && Boolean(a.locked) === Boolean(b.locked) && sameEdit(a, b)
const byNo = (rows: MarkingRow[]) => new Map(rows.map((row) => [row.sourceRow, row]))
// Строки added — на свои места: таблица идёт по номерам строк файла.
const withRows = (rows: MarkingRow[], added: MarkingRow[]) => added.length === 0 ? rows : [...rows, ...added].sort((a, b) => a.sourceRow - b.sourceRow)

// Что в таблице rows изменил и удалил этот человек (номера строк) после base — последней таблицы сервера. lost — строки
// запроса, на который ответа не было: сервер мог их и сохранить, поэтому уходят снова, даже если правку уже отменили.
function tableDiff(base: MarkingRow[], rows: MarkingRow[], lost: ReadonlySet<number>) {
  const was = byNo(base), now = byNo(rows)
  return {
    changed: rows.flatMap((row) => { const old = was.get(row.sourceRow); return old && sameCells(old, row) && !lost.has(row.sourceRow) ? [] : [row.sourceRow] }),
    removed: [...new Set([...was.keys(), ...lost])].filter((sourceRow) => !now.has(sourceRow)),
  }
}

// Состав или порядок строк другой — индексы строк сдвинулись.
const rowsMoved = (a: MarkingRow[], b: MarkingRow[]) => a.length !== b.length || a.some((row, at) => row.sourceRow !== b[at].sourceRow)

// Ответ сервера saved (таблица вместе с чужими правками) на сохранение sent — в таблицу current: строки, которых человек
// с отправки не трогал, — как на сервере, удалённые другим — убрать, возвращённые другим — показать; в тронутых с тех пор свои —
// только изменённые ячейки, остальное — сервера (количества посчитаны друг из друга — свои все, если изменено хоть одно). removed — строки, удалённые этим сохранением. Ничего не изменилось — та же таблица.
function mergeSaved(current: MarkingFile, sent: MarkingRow[], saved: MarkingRow[], removed: number[]): MarkingFile {
  const was = byNo(sent), server = byNo(saved), own = byNo(current.rows), gone = new Set(removed)
  const rows = withRows(current.rows.flatMap((row) => {
    const before = was.get(row.sourceRow), next = server.get(row.sourceRow)
    if (!before) return [row]
    if (before === row || sameCells(before, row)) return !next ? [] : [sameRow(row, next) ? row : next]
    if (!next) return [row]
    const touched = Object.keys(row.cells).filter((key) => !sameCell(before.cells[key], row.cells[key]))
    const mine = touched.some((key) => COUNT_KEYS.includes(key)) ? [...touched, ...COUNT_KEYS.filter((key) => row.cells[key])] : touched
    const merged = { ...row, cells: { ...next.cells, ...Object.fromEntries(mine.map((key) => [key, row.cells[key]])) } }
    return [sameCells(row, merged) ? row : merged]
  }), saved.filter(({ sourceRow }) => !own.has(sourceRow) && !was.has(sourceRow) && !gone.has(sourceRow)))
  const same = rows.length === current.rows.length && rows.every((row, at) => row === current.rows[at])
  return mergeStages(same ? current : { ...current, rows }, saved)
}

// Шаг истории над строками rows: меняются только ячейки, разные в from и to; строка, которой нет в to, уходит, которой
// нет в from — возвращается (без кодов, пока сервер не ответит иначе). Строки, удалённой другим, нет — её шаг не возвращает.
function applyStep(rows: MarkingRow[], { from, to }: HistoryEntry): MarkingRow[] {
  const was = byNo(from), next = byNo(to), own = byNo(rows)
  return withRows(rows.flatMap((row) => {
    const a = was.get(row.sourceRow), b = next.get(row.sourceRow)
    if (!a || a === b) return [row]
    if (!b) return []
    const keys = Object.keys(b.cells).filter((key) => !sameCell(a.cells[key], b.cells[key]))
    return [keys.length === 0 ? row : { ...row, cells: { ...row.cells, ...Object.fromEntries(keys.map((key) => [key, b.cells[key]])) } }]
  }), to.flatMap((row) => was.has(row.sourceRow) || own.has(row.sourceRow) ? [] : [row.locked ? { ...row, locked: false } : row]))
}

// Ячейки столбца с тем же текстом из файла (и скрытые фильтром). У «Наименования» (name) текста из файла нет ни в одной
// строке — только сама ячейка: иначе вписанное в одну строку разошлось бы по всему столбцу. У добавленной вручную строки его тоже
// нет: она сама по себе и к чужим пустым ячейкам не относится.
const sameIndexes = (table: MarkingResult, cell: { index: number; key: string }) => {
  if (cell.key === 'name' || table.rows[cell.index]?.added) return [cell.index]
  const text = sourceKey(table.rows[cell.index]?.cells[cell.key]?.source ?? '')
  return table.rows.flatMap((row, index) => row.cells[cell.key] && !row.added && sourceKey(row.cells[cell.key].source) === text ? [index] : [])
}
// Вкладка боковой панели.
type Panel = 'ask' | 'row' | 'remarks' | 'transfers'
// Фильтры строк (кнопка со списком в нижней строке); swatch — образец цвета ячеек этого вида (как в легенде), '' — пустой квадрат.
const ROW_CHIPS: { value: RowFilter; label: string; swatch: string }[] = [
  { value: 'all', label: 'Все', swatch: '' }, { value: 'ask', label: 'С вопросами', swatch: 'mk-ask' },
  { value: 'remark', label: 'С замечаниями', swatch: 'mk-swatch-remark' }, { value: 'fixed', label: 'Правки человека', swatch: 'mk-fixed' },
  { value: 'ai', label: 'ИИ', swatch: 'mk-ai' }, { value: 'replaced', label: 'ИИ заменил', swatch: 'mk-ai' },
  { value: 'rejected', label: 'Отклонённые', swatch: '' },
]
const rowSwatch = (chip: (typeof ROW_CHIPS)[number]) =>
  <span className={chip.swatch ? `mk-swatch ${chip.swatch}` : 'mk-swatch'} aria-hidden="true">{chip.value === 'remark' && <InfoIcon size={12} />}</span>
// Подсказка недоступных кнопок логиста и импортёра, когда их коды не загрузились.
const STOCK_FAILED = 'Не удалось загрузить ваши коды: обновите страницу'
// Подсказка недоступных отправок импортёру, пока в заказе есть строки, ждущие приёмки логиста.
const ACCEPT_FIRST = 'Сначала примите или отклоните все накладные заказа'
// Почему строку, коды которой ушли логистике, не удалить и её статус не сменить (сервер ответит 409).
const SHIPPED = 'Коды строки уже отправлены'
const APPLIED = 'Строки с отметкой «Коды нанесены» не сменить: сначала отметку нужно снять'
// Почему владельцу отправленного заказа закрыта строка без кодов, пока он правит открытые ему.
const MODERATED = 'Строка на модерации: менять можно только строки на правке'
// Самое большое фото строки (сервер больше не примет).
const PHOTO_LIMIT = 10 * 1024 * 1024
// Кому открываются маркировки и кому возвращают заказ.
const WHO = {
  client: { nom: 'Клиент', gen: 'клиента', dat: 'клиенту' },
  supplier: { nom: 'Поставщик', gen: 'поставщика', dat: 'поставщику' },
  author: { nom: 'Автор заказа', gen: 'автора', dat: 'автору заказа' },
}
// Сколько держится подсветка ячейки после перехода из замечания.
const FLASH_MS = 2000
// Шаг истории — разница двух таблиц: from — строки, от которых уходим, to — к которым (applyStep). Не снимок таблицы: чужие
// правки, пришедшие с сервера после шага, отмена не трогает.
type HistoryEntry = { from: MarkingRow[]; to: MarkingRow[]; remarks?: MarkingRemark[] }
// Пустой список замечаний — один на страницу: от него зависят useMemo (новый [] на каждую перерисовку пересчитывал бы их).
const NO_REMARKS: MarkingRemark[] = []
// Линия таблицы: строка заказа (индекс в result.rows) или полоса накладной над её строками.
type Line = number | WaybillGroup
// Окно строк таблицы: рисуются строки в обёртке и OVERSCAN сверху и снизу; до первого замера — первые FIRST_ROWS.
const OVERSCAN = 20
const FIRST_ROWS = 60
// Боковая панель свёрнута — запоминается между открытиями страницы.
const SIDE_HIDDEN_KEY = 'marking.sideHidden'
// Окно строк: height — высота обёртки, rowH — высота строки, bandH — высота полосы накладной (первых отрисованных), first —
// позиция среди линий (строк и полос) верхней линии под шапкой (по прокрутке обёртки). height или rowH 0 (jsdom, скрытая
// обёртка) — рисуются все строки.
type LineSizes = { rowH: number; bandH: number }
type RowView = LineSizes & { height: number; first: number }
// Высоты строки и полосы на экране; нет их в таблице (накладных нет или все свёрнуты) — 0.
function lineSizes(wrap: HTMLElement): LineSizes {
  const height = (cell: string) => wrap.querySelector(cell)?.parentElement?.getBoundingClientRect().height ?? 0
  return { rowH: height('td.mk-row-no'), bandH: height('td.mk-band') }
}
// Верх линии pos в пикселях прокрутки; bands — позиции полос по порядку: полоса выше строки.
const lineTop = (pos: number, bands: number[], { rowH, bandH }: LineSizes) => pos * rowH + bands.filter((band) => band < pos).length * (bandH - rowH)
// Обратное: линия, в которую попадает top.
function lineAt(top: number, bands: number[], { rowH, bandH }: LineSizes) {
  let extra = 0
  for (const band of bands) {
    const inside = top - extra - band * rowH
    if (inside < 0) break
    if (inside < bandH) return band
    extra += bandH - rowH
  }
  return Math.floor((top - extra) / rowH)
}
const ROW_FILTERS: RowFilter[] = ['all', 'ask', 'fixed', 'ai', 'replaced', 'remark', 'rejected']

// Стабильная ссылка на функцию, которая пересоздаётся на каждую перерисовку: вызывается всегда свежая версия, а строки
// в memo не перерисовываются и слушатели не переподписываются.
function useEvent<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn)
  useLayoutEffect(() => { ref.current = fn })
  return useCallback((...args: A) => ref.current(...args), [])
}

// Свёрнутая карточка вкладки «Вопросы» показывает столько пунктов.
const ASK_FOLD = 4
// Первая буква строчной для середины фразы; аббревиатуры («ПУ — это…») не трогаем.
const lowerFirst = (text: string) => /^\p{Lu}(?!\p{Lu})/u.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text

// Счётчики таблицы — на правку (result) и список замечаний, а не на каждую перерисовку: группы вопросов (askGroups),
// карточки вкладки «Вопросы» и число решений в них (cards, decisions), вопросы по
// столбцам (askIn; каждая ячейка-вопрос — ровно в одном решении), вопросы полей сайта, статусы ячеек, строки фильтров
// (rows) и самый длинный текст ячейки столбца в символах (widths — ширина столбца не зависит от окна строк). asks — таблица, вопросы
// которой в счёт (asksOf страницы).
function tableStats(result: MarkingResult, asks: MarkingResult, remarkRows: ReadonlySet<number>) {
  const askList = askGroups(asks)
  const askIn = new Map<string, number>()
  for (const group of askList) askIn.set(group.field, (askIn.get(group.field) ?? 0) + group.indexes.length)
  const rule = new Set(result.fields.filter((field) => field.rule).map((field) => field.key))
  let siteAskCount = 0
  for (const [key, count] of askIn) if (!rule.has(key)) siteAskCount += count
  const rows = Object.fromEntries(ROW_FILTERS.map((filter) => [filter, 0])) as Record<RowFilter, number>
  const widths = new Map<string, number>()
  for (const [at, row] of result.rows.entries()) {
    for (const filter of ROW_FILTERS) if (rowMatches(filter === 'ask' ? asks.rows[at] : row, filter, remarkRows)) rows[filter]++
    for (const key in row.cells) {
      const cell = row.cells[key]
      // Пустая — подсказка «выберите» / «укажите» или прочерк.
      const length = cell.value ? cell.value.length : cell.status === 'ask' ? 8 : 1
      if (length > (widths.get(key) ?? 0)) widths.set(key, length)
    }
  }
  const cards = panelItems(result, askList)
  return { askList, cards, decisions: countDecisions(cards), askIn, siteAskCount, counts: countStatuses(result), rows, widths }
}

// Файл маркировок: таблица в порядке столбцов m-ark.asia со значениями из списков сайта, хранится на сервере.
// Очевидное решили словарь и ИИ; остальное — решениями: выделение ячеек столбца, выбор значения в окошке ячейки сразу
// заполняет выделенное (ответ действует только в этом файле). Каждая правка таблицы сохраняется (с паузой SAVE_DELAY).
export function MarkingPage({ user, fileId, onLogout }: { user: User; fileId: number; onLogout: () => void }) {
  const [result, setResult] = useState<MarkingFile | null>(null)
  // Клиент отправляет заказ на модерацию главной кнопкой; отправленный заказ ему — только для чтения
  // (сервер на правки отвечает 409): правки (change), окошко ячейки, действия с замечаниями и шапки недоступны.
  // Импортер правит свой заказ и отправленный, который ведёт; остальное только смотрит (сервер отвечает 403/409).
  // Поставщик ведёт заказ так же, как клиент.
  const client = onlyMarking(user)
  const importer = user.role === 'importer'
  // Логист (cargo) только смотрит свои строки заказа (сервер на любую запись по заказу отвечает 403); со страницы он
  // принимает свои накладные и отправляет принятые коды импортёру.
  const cargo = onlyShipments(user)
  // leads — заказ создал или ведёт он (за кем закреплён — с отправки на модерацию, и пока на доработке).
  const leads = result !== null && (result.createdBy === user.id || result.importerId === user.id && (result.sent || result.returnedAt !== null))
  const locked = importer && result !== null && result.createdBy !== user.id && !(result.importerId === user.id && result.sent)
  // Заказ для клиента создал сотрудник: клиент видит его, когда у каждой строки есть маркировка или отказ, и только смотрит, даже если
  // на модерацию заказ не отправляли (коды наносит и отправляет, как в своём).
  const foreign = client && result !== null && result.createdBy !== user.id
  // ИИ ещё подбирает значения (файл обрабатывается): до конца заказ всем только для просмотра (сервер отвечает 409).
  const processing = Boolean(result?.parsing)
  // Свой отправленный заказ клиента или поставщика (sentOwn): изменить строку с кодами и добавить строки он просит у импортёра
  // (asker). Есть строки, открытые ему для правки (edit 'open'), — страница не «только чтение» (reworking): правит и снова
  // отправляет на модерацию только их, остальные строки закрыты (locked — и у строк без кодов).
  const sentOwn = (file: MarkingFile) => client && file.clientOrder && file.sent && file.createdBy === user.id
  const inRework = (file: MarkingFile) => sentOwn(file) && file.rows.some((row) => row.edit === 'open')
  const asker = result !== null && !processing && sentOwn(result)
  const reworking = asker && inRework(result)
  // Строки, вопросы которых не в счёт: владельцу в правке открытых строк — закрытые, сотруднику — открытые владельцу (edit
  // 'open'): на них отвечает он.
  const askless = (table: MarkingFile): (row: MarkingRow) => boolean => inRework(table) ? (row) => Boolean(row.locked) : (row) => !client && row.edit === 'open'
  // Таблица, вопросы которой в счёт: такие строки — без ячеек (номера строк те же).
  function asksOf(table: MarkingFile): MarkingFile {
    const skip = askless(table)
    return table.rows.some(skip) ? { ...table, rows: table.rows.map((row) => skip(row) ? { ...row, cells: {} } : row) } : table
  }
  // Подходит ли строка таблицы table под фильтр строк (rowMatches; «С вопросами» — только вопросы в счёт).
  const fitsRows = (table: MarkingFile, row: MarkingRow, by: RowFilter, remarkRows: ReadonlySet<number>) => !(by === 'ask' && askless(table)(row)) && rowMatches(row, by, remarkRows)
  // Решений во вкладке «Вопросы» (пунктов панели) в таблице.
  const decisionsIn = (table: MarkingFile) => countDecisions(panelItems(table, askGroups(asksOf(table))))
  const readOnly = client && Boolean(result?.sent) && !reworking || foreign || locked || cargo || processing
  // Клиент заказа, который создал сотрудник, сам войти не может (clientNoLogin): открытые маркировки наносит и отправляет за
  // него сотрудник — администратор или автор заказа. Импортёр, который чужой заказ только ведёт (обрабатывает), с кодами в нём не
  // действует: не наносит, не отправляет, вкладки «Передачи» у него нет (сервер отвечает 403). В заказе, который импортёр создал
  // сам, это делает и он, даже если клиент входит (клиента удалили — действовать не за кого). owner — кто делает это сейчас.
  const acts = !client && !cargo && result !== null && !result.clientOrder && result.marksOpenedAt !== null
    && (importer && result.createdBy === user.id && result.clientId !== null || Boolean(result.clientNoLogin) && (isAdmin(user) || result.createdBy === user.id))
  const owner = client || acts
  // Кому открываются маркировки (viewer) и кому возвращают заказ (author): у заказа клиента он же и клиент заказа, у
  // поставщика клиент — другой; клиента нет — кто создал, не узнать.
  const orderer = result === null || result.createdBy === null || result.clientId === null ? WHO.author : result.createdBy === result.clientId ? WHO.client : WHO.supplier
  const viewer = result?.clientOrder ? orderer : WHO.client
  const author = result?.clientOrder ? orderer : WHO.author
  // Строки (sourceRow), хоть один код которых в передаче логистике.
  const shippedRows = useMemo(() => new Set(result?.shippedRows), [result?.shippedRows])
  // Строка с выданными кодами закрыта целиком: почему её не изменить и не удалить (unlockHow — как открыть).
  const unlockHow = `${client ? 'Попросите импортёра снять' : 'Сначала снимите'} статус «Получена»`
  const codesNote = `коды уже выданы, поэтому строка не меняется. ${unlockHow}`
  const noDelete = `Коды уже выданы: строку не удалить. ${unlockHow}`
  // Строка закрыта не кодами, а модерацией (только пока владелец правит открытые ему строки).
  const moderated = (row: MarkingRow) => reworking && Boolean(row.locked) && !row.marks
  const noDeleteOf = (row: MarkingRow) => shippedRows.has(row.sourceRow) ? SHIPPED : moderated(row) ? MODERATED : noDelete
  // Значения списков полей добавляют, переименовывают и удаляют в окошке ячейки импортер и администратор.
  const manageLists = importer || isAdmin(user)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'notFound' | 'error'>('loading')
  const [parsing, setParsing] = useState(false)
  // Идёт «Оценить по фото» (вместе с parsing — таблица и правки недоступны).
  const [estimating, setEstimating] = useState(false)
  // Идёт «Поставить наименования» (так же, как оценка по фото) и «Заполнить по правилу» (правки таблицы недоступны).
  const [naming, setNaming] = useState(false)
  // Повтор «Поставить наименования» ничего не даст (ИИ отработал без сбоя или не продвинулся) — вместо неё «Вписать
  // наименование · N»; до смены листа.
  const [namesTried, setNamesTried] = useState(false)
  // Итог ИИ последней оценки по фото или «Поставить наименования»: её сбой виден и без вопросов в таблице.
  const [photoAi, setPhotoAi] = useState<MarkingAI | null>(null)
  const [applying, setApplying] = useState(false)
  // Идёт запрос статуса строк: rows — «Статус» отмеченных строк в шапке, all — «Отправить на получение маркировки»
  // (правки недоступны).
  const [staging, setStaging] = useState<'rows' | 'all' | null>(null)
  // Окошко причины для «Отклонена…» и окошко кодов строки (index — номер в result.rows).
  const [rejecting, setRejecting] = useState(false)
  // Окошко причины «Отказать»: в правке строки (номер строки файла) или в добавлении строк ('rows').
  const [refusing, setRefusing] = useState<number | 'rows' | null>(null)
  const [marksOf, setMarksOf] = useState<{ index: number; sourceRow: number } | null>(null)
  // Окно «Отправить логистике» (строки и сколько их кодов уйдёт) и отметка «Коды нанесены», которая идёт сейчас
  // (номер строки файла, 'picked' — отмеченные строки или 'all' — все строки заказа, кнопка шапки одна; пока идёт — кнопки отметки недоступны у всех строк).
  const [sendOf, setSendOf] = useState<SendOf | null>(null)
  const [applyingRow, setApplyingRow] = useState<number | 'picked' | 'all' | null>(null)
  // Отзыв, который идёт сейчас: «Убрать из накладной» или «Вернуть от импортёра» — номер строки файла, «Отозвать
  // накладную» — 'bill<номер>', у логиста «Вернуть от импортёра» в карточке — 'importer', «Отменить приёмку» — 'undo<номер накладной>'; пока идёт —
  // все эти кнопки недоступны.
  const [recalling, setRecalling] = useState<number | string | null>(null)
  // Передачи логистике с кодами этого заказа (в составе — только его строки), новые сверху; null — ещё не загружены.
  // Сотруднику — передачи заказа (fileShipments), владельцу и логисту — их собственные. Номер запроса отсекает
  // устаревший ответ.
  const admin = isAdmin(user)
  const [transfers, setTransfers] = useState<Shipment[] | null>(null)
  const [transfersError, setTransfersError] = useState('')
  const transfersRun = useRef(0)
  // Обещание — когда ответ разобран (ошибка — тоже: в transfersError).
  const loadTransfers = useCallback((): Promise<void> => {
    const run = ++transfersRun.current
    return (client || cargo ? shipmentsApi.shipments() : shipmentsApi.fileShipments(fileId)).then((list) => {
      if (run !== transfersRun.current) return
      setTransfers(orderShipments(list, fileId)); setTransfersError('')
    }, (reason) => { if (run === transfersRun.current) setTransfersError(errorMessage(reason)) })
  }, [fileId, client, cargo])
  // Порядок строк: по накладным (полоса над строками каждой) или как в файле; closed — свёрнутые накладные (id группы).
  const [order, setOrder] = useState<'waybills' | 'file'>('waybills')
  const [closed, setClosed] = useState<ReadonlySet<number>>(new Set())
  // Идёт «Отправить на модерацию» (клиент).
  const [submitting, setSubmitting] = useState(false)
  // Идёт «Взять в работу» (импортер, свободный заказ).
  const [taking, setTaking] = useState(false)
  // Идёт «Вернуть на правку» (клиент, заказ ещё никто не взял).
  const [withdrawing, setWithdrawing] = useState(false)
  const [error, setError] = useState('')
  // Логист: строки его склада с кодами этого заказа. Из них по sourceRow: atCargo — сколько кодов у него и ещё не отправлено
  // импортёру, toImporter — сколько отправлено и ждёт приёмки импортёром, returned — что импортёр вернул. Номер запроса
  // отсекает устаревший ответ. stockState — склад ещё не пришёл (loading), пришёл (ready), последняя загрузка упала (error);
  // перечитывание прежние числа не сбрасывает. Обещание — когда ответ разобран.
  const [stock, setStock] = useState<CargoStockRow[]>([])
  const atCargo = useMemo(() => new Map(stock.map((row) => [row.sourceRow, row.atCargo])), [stock])
  const toImporter = useMemo(() => new Map(stock.map((row) => [row.sourceRow, row.sent])), [stock])
  const returned = useMemo(() => new Map(stock.flatMap((row): [number, ReturnedCodes][] => row.returned ? [[row.sourceRow, row.returned]] : [])), [stock])
  const [stockState, setStockState] = useState<'loading' | 'ready' | 'error'>('loading')
  const stockRun = useRef(0)
  const loadStock = useCallback((): Promise<void> => {
    const run = ++stockRun.current
    return importerShipmentsApi.stock().then((rows) => {
      if (run !== stockRun.current) return
      setStock(rows.filter((row) => row.fileId === fileId))
      setStockState('ready')
    }, (reason) => { if (run === stockRun.current) { setStockState('error'); setError(errorMessage(reason)) } })
  }, [fileId])
  useEffect(() => {
    if (!cargo) return
    loadStock()
    return () => { stockRun.current++ }
  }, [cargo, loadStock])
  // Импортёр: его коды строк этого заказа (sourceRow → строка его склада; кодов нет — карта пуста) и накладные, которыми он
  // передал их клиенту (в составе — только строки этого заказа); null — ещё не загружены. Последняя загрузка упала —
  // mineError: прежние данные остаются, действия недоступны. Номер запроса отсекает устаревший ответ.
  const [mine, setMine] = useState<{ rows: ReadonlyMap<number, ImporterStockRow>; bills: ClientShipment[] } | null>(null)
  const [mineError, setMineError] = useState('')
  const mineRun = useRef(0)
  const loadMine = useCallback((): Promise<void> => {
    const run = ++mineRun.current
    return Promise.all([importerStockApi.stock(), clientShipmentsApi.shipments()]).then(([rows, bills]) => {
      if (run !== mineRun.current) return
      setMine({ rows: new Map(rows.flatMap((row) => row.fileId === fileId ? [[row.sourceRow, row]] : [])), bills: orderShipments(bills, fileId) })
      setMineError('')
    }, (reason) => { if (run === mineRun.current) setMineError(errorMessage(reason)) })
  }, [fileId])
  // Логист: накладная, с которой открыто окно приёмки (null — закрыто).
  const [accepting, setAccepting] = useState<number | null>(null)
  // «Скопировать для сайта»: сколько строк скопировано — плашка-инструкция под шапкой (null — нет); правка таблицы снимает.
  const [copied, setCopied] = useState<number | null>(null)
  // Окно «Клиент заказа» (щелчок по ячейке столбца «Клиент») и его запрос.
  const [clientOpen, setClientOpen] = useState(false)
  const [clientBusy, setClientBusy] = useState(false)
  const [clientError, setClientError] = useState('')
  // Замечания проверки — до смены листа; номер запуска отсекает ответ, пришедший после неё.
  const [checking, setChecking] = useState(false)
  // resolved — человек разобрал хотя бы одно замечание (пустой список — «разобраны», а не «нет»).
  const [check, setCheck] = useState<(MarkingCheck & { resolved?: boolean }) | null>(null)
  const checkRun = useRef(0)
  // Открытое окошко ячейки (одно на страницу) и кнопка ячейки, к которой оно привязано.
  const [editing, setEditing] = useState<CellRef | null>(null)
  const anchor = useRef<HTMLElement | null>(null)
  // Ячейка, окошко которой открыть программно (вопрос, решение, F8) или куда перейти стрелкой, — эффект ниже
  // после перерисовки; active — активная ячейка: её показывает вкладка «Строка», от неё идут стрелки и F8;
  // selection — выделенные ячейки (в одном столбце).
  const [target, setTarget] = useState<Target | null>(null)
  const [active, setActive] = useState<CellRef | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  // Строки, отмеченные галочками в «№» для удаления, — номера строк листа (sourceRow): индексы сдвигаются после удаления
  // и отмены. С выделением ячеек не связаны; в счёт и удаление идут только видимые (pickedIndexes).
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set())
  // Выбор только что сняли крестиком в шапке: на его месте уже другая кнопка (главная кнопка этапа — без подтверждения), и
  // второй щелчок двойного её нажимать не должен (guardUnpick на действиях шапки).
  const unpicked = useRef(false)
  // Решений (пунктов вкладки «Вопросы») при открытии файла или смене листа — знаменатель «Сделано X из Y».
  const [askTotal, setAskTotal] = useState(0)
  // Логисту вкладок «Вопросы» и «Замечания» нет — панель открывается на его передачах.
  const [panelTab, setPanel] = useState<Panel>(cargo ? 'transfers' : 'ask')
  // Логист пришёл из «Приёмки» (?bill=<накладная>): панель открыта, даже если её скрывали, карточка накладной — на виду.
  const [billId] = useState(() => cargo ? Number(new URLSearchParams(window.location.search).get('bill')) : 0)
  // Панель свёрнута в полосу с кнопкой — таблица во всю ширину.
  const [sideHidden, setSideHidden] = useState(() => { if (billId) return false; try { return localStorage.getItem(SIDE_HIDDEN_KEY) === '1' } catch { return false } })
  // Панель в этот заход уже показана (сама или открыта полосой вкладок, итогом проверки) — до ухода со страницы сама не
  // сворачивается (sideOff ниже).
  const [sideOpened, setSideOpened] = useState(false)
  const openSide = (tab: Panel) => { setPanel(tab); setSideHidden(false); setSideOpened(true) }
  // Запоминается только выбор человека, а не панель, раскрытая из «Приёмки».
  const sideSaved = useRef(sideHidden)
  useEffect(() => {
    if (sideSaved.current === sideHidden) return
    sideSaved.current = sideHidden
    try { localStorage.setItem(SIDE_HIDDEN_KEY, sideHidden ? '1' : '0') } catch { /* без сохранения */ }
  }, [sideHidden])
  // Развёрнутые карточки вкладки «Вопросы» (ключи карточек); сбрасываются при смене листа.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const viewPop = usePopover()
  // Меню «⋯» в шапке файла.
  const morePop = usePopover()
  // Список фильтров строк в нижней строке.
  const rowsPop = usePopover()
  // Меню «Статус» у выбранных строк.
  const stagePop = usePopover()
  // «+» в шапке «Операций» у владельца отправленного заказа: сколько строк попросить.
  const addPop = usePopover()
  const confirm = useConfirm()
  // Подсвеченная ячейка (`${index}|${key}`) после перехода из замечания; снимается через FLASH_MS.
  const [flash, setFlash] = useState('')
  const flashTimer = useRef(0)
  useEffect(() => () => window.clearTimeout(flashTimer.current), [])
  const wrapRef = useRef<HTMLDivElement>(null)
  // Окно строк таблицы (null — ещё не мерили); замер прокрутки — не чаще кадра (viewFrame).
  const [view, setView] = useState<RowView | null>(null)
  const viewFrame = useRef(0)
  // Куда перевести фокус после разбора группы замечаний (группа исчезла): индекс группы, вставшей на её место, или
  // 'head' — первая кнопка вкладки «Замечания». Эффект ниже после перерисовки.
  const focusAfter = useRef<number | 'head' | null>(null)
  const remarksRef = useRef<HTMLDivElement>(null)
  // Подпись-причина у недоступной «Проверить заново».
  const recheckReason = useId()
  const [filter, setFilter] = useState<RowFilter>('all')
  // Фильтры столбцов (не больше одного на столбец) — вместе с фильтром строк; строка видна, если подходит под все.
  // Фильтры окошек в заголовках (manual) складываются, как в Excel; фильтр решения (openGroup) — всегда один: он
  // заменяет остальные, а первый же фильтр окошка заменяет его.
  const [colFilters, setColFilters] = useState<ColFilter[]>(NO_FILTERS)
  const manualFilter = colFilters.some((item) => item.manual)
  // Открытое окошко фильтра — ключ столбца; кнопка заголовка, к которой оно привязано.
  const [filterField, setFilterField] = useState<string | null>(null)
  const filterAnchor = useRef<HTMLButtonElement | null>(null)
  // Тост «Заполнено N ячеек» с «Отменить»; id — новый тост заново запускает таймер.
  // extra — сколько значений вставки не поместилось до конца таблицы.
  const [toast, setToast] = useState<{ id: number; filled: number; extra?: number } | null>(null)
  // Столбцы таблицы: «С вопросами» — набор askFields (initialFields при открытии файла, смене листа и оценке по фото;
  // ответы его не меняют), «Все столбцы». hadAsks — в тот момент были
  // вопросы (без них переключатель не показываем: «С вопросами» оставил бы только «Марку» и «Артикул»).
  const [cols, setCols] = useState<'ask' | 'all'>('all')
  const [askFields, setAskFields] = useState<string[]>([])
  const [hadAsks, setHadAsks] = useState(false)

  // Сохранение: latest — таблица после последней правки (правки подряд не ждут перерисовки), pending — ещё не
  // отправленное, queue — запросы по очереди (следующий — после ответа на предыдущий, иначе старый мог бы затереть новый);
  // base — строки, какими их последний раз прислал сервер: от них считается, что изменил этот человек (tableDiff);
  // lost — строки неудачных сохранений: ответа не было, а сервер мог их и записать.
  const latest = useRef<MarkingFile | null>(null)
  const base = useRef<MarkingRow[]>([])
  const lost = useRef<ReadonlySet<number>>(new Set())
  const pending = useRef<Pending | null>(null)
  const timer = useRef(0)
  const queue = useRef<Promise<boolean>>(Promise.resolve(true))
  const [save, setSave] = useState<SaveState>({ state: 'idle' })
  // Когда заказ последний раз сохранён (ISO): из файла сервера, после своего сохранения — время ответа.
  const [savedAt, setSavedAt] = useState('')

  // Отмена и возврат правок: таблицы до и после правки; remarks — список замечаний до правки, только если правка его меняла.
  // ponytail: 100 пар таблиц в past — строки делят неизменённые объекты, память умеренная; больше — хранить разницу.
  const history = useRef<{ past: HistoryEntry[]; future: HistoryEntry[] }>({ past: [], future: [] })

  // Открытие файла и смена листа — история с чистого листа: снимки прежнего листа к новому не относятся.
  // keepCols — оценка по фото: выбор столбцов человека остаётся (переключатель пропал — все столбцы).
  function show(next: MarkingFile, keepCols = false) {
    // Открытое окошко держит индекс строки: другой мог её удалить.
    if (latest.current && rowsMoved(latest.current.rows, next.rows)) setEditing(null)
    latest.current = next; base.current = next.rows; lost.current = new Set(); setResult(next); setCheck(next.check); setCopied(null); setSavedAt(next.updatedAt)
    setActive(null); setSelection(null); setPicked(new Set()); setColFilters(NO_FILTERS); setFilterField(null); setToast(null); setAskTotal(decisionsIn(next)); setExpanded(new Set())
    history.current = { past: [], future: [] }
    window.clearTimeout(flashTimer.current); setFlash('')
    // Файл открывается со всеми столбцами; «только с вопросами» — по кнопке в нижней строке.
    const nextFields = initialFields(asksOf(next))
    const asked = askByField(asksOf(next)).length > 0
    setAskFields(nextFields); setHadAsks(asked)
    if (!keepCols) setCols('all')
    else if (!asked || nextFields.length >= next.fields.length) setCols('all')
  }

  useEffect(() => {
    let current = true
    markingApi.file(fileId)
      .then((next) => { if (current) { show(next); setLoadState('ready') } })
      .catch((reason: Error & { status?: number }) => {
        if (!current) return
        if (reason.status === 404) setLoadState('notFound')
        else { setError(errorMessage(reason)); setLoadState('error') }
      })
    return () => { current = false }
  }, [fileId])

  // Файл обрабатывается — перечитывать, пока ИИ не закончит: готовый открывается для обычной работы. Сбой — молча, до
  // следующего раза; заказ удалили — «Файл не найден».
  useEffect(() => {
    if (!processing) return
    let current = true
    const stop = pollParsing(() => markingApi.file(fileId).then((next) => { if (current && !next.parsing) show(next) }, (reason: Error & { status?: number }) => {
      if (current && reason.status === 404) { latest.current = null; setResult(null); setLoadState('notFound') }
    }))
    return () => { current = false; stop() }
  }, [fileId, processing])

  // Превью фото строк (sourceRow → data: URL) — отдельным запросом, таблица его не ждёт; заново — при смене листа.
  // Ошибка (старый сервер без адреса — 404) — просто без фото. photo — адрес полного фото в открытом окне.
  // photosLoading — ответ ещё не пришёл (ни фото, ни ошибки).
  const [photos, setPhotos] = useState<Record<string, string>>({})
  const [photosLoading, setPhotosLoading] = useState(true)
  const [photo, setPhoto] = useState('')
  // Идёт загрузка фото добавленной строки (номер строки файла).
  const [uploading, setUploading] = useState<number | null>(null)
  const sheet = result ? result.sheet : null
  useEffect(() => {
    setPhotos({}); setPhotosLoading(true)
    if (sheet === null) return
    let current = true
    markingApi.photos(fileId).then((next) => { if (current) setPhotos(next) }, () => {}).finally(() => { if (current) setPhotosLoading(false) })
    return () => { current = false }
  }, [fileId, sheet])
  const hasPhotos = Object.keys(photos).length > 0 || Boolean(result?.rows.some((row) => row.added))
  // Фото добавленной строки (в Excel её нет) загружает тот, кто сейчас может править строку.
  const photoEdit = (row: MarkingRow) => Boolean(row.added) && !readOnly && !row.locked

  // Отправить несохранённое сейчас и дождаться ответа; true — на сервере всё, что есть в таблице.
  function flush(): Promise<boolean> {
    window.clearTimeout(timer.current)
    queue.current = queue.current.then(async () => {
      let sent = false
      // Пока шёл запрос, могли появиться новые правки — досылаем и их.
      for (let body = pending.current; body; body = pending.current as Pending | null) {
        pending.current = null
        setSave({ state: 'saving' })
        const { changed, removed } = tableDiff(base.current, body.rows, lost.current)
        try {
          const saved = await markingApi.saveFile(fileId, body.sheet, body.rows, body.remarks, changed, removed)
          sent = true; lost.current = new Set()
          // Сервер прислал таблицу целиком: чужие правки, пересчитанные поля правила, статусы строк с числом кодов (строка,
          // возвращённая отменой удаления, для него новая: без статуса и кодов) — влить (mergeSaved). Не правка: без истории
          // и нового сохранения. Строк нет (старый сервер) — на сервере то, что отправили. stale — устарела ли проверка после
          // правки (старый сервер не шлёт — не трогаем); таблицу правили, пока шёл запрос, — принесёт следующий ответ.
          const current = latest.current
          if (current && current.sheet === body.sheet) {
            const was = marksReady(current, base.current)
            base.current = saved?.rows?.length ? saved.rows : body.rows
            // Удалили последнюю строку без решения — сервер открыл маркировки клиенту (закрывает он их, только когда кодов в заказе не
            // осталось вовсе), а в этом ответе этого нет. Готовность прежняя — не читаем: у открытого заказа, чьего клиента удалили,
            // она не сошлась бы с marksOpenedAt после каждого сохранения.
            const ready = marksReady(current, base.current)
            if (!client && !cargo && ready !== was && ready !== (current.marksOpenedAt !== null)) void syncOpened()
            const merged = mergeSaved(current, body.rows, base.current, removed)
            if (merged !== current) {
              // Строки другого человека появились или ушли — индексы сдвинулись.
              const moved = rowsMoved(current.rows, merged.rows)
              if (moved) dropRowRefs()
              const asks = moved ? decisionsIn(merged) - decisionsIn(current) : 0
              latest.current = merged; setResult(merged); setAskTotal((total) => Math.max(total + asks, decisionsIn(merged)))
              const newer = pending.current as Pending | null
              if (newer) pending.current = { ...newer, rows: merged.rows }
            }
          }
          const stale = saved?.stale
          if (stale !== undefined && pending.current === null) setCheck((prev) => (prev && Boolean(prev.stale) !== stale ? { ...prev, stale } : prev))
        } catch (reason) {
          // Не ушло — вернуть в очередь; более новая правка (если успела) важнее по строкам, замечания — какие есть.
          // Отказ сервера (4xx) — он точно ничего не записал.
          if (!((reason as SendError).status! < 500)) lost.current = new Set([...changed, ...removed])
          const newer = pending.current as Pending | null
          pending.current = newer ? { ...newer, remarks: newer.remarks ?? body.remarks } : body
          setSave({ state: 'error', message: errorMessage(reason) })
          return false
        }
      }
      if (sent) { setSave({ state: 'saved' }); setSavedAt(new Date().toISOString()) }
      return true
    })
    return queue.current
  }

  // Открыты ли клиенту маркировки и есть ли у него вход — с сервера, когда ответ на действие этого не несёт. Из файла — только
  // эти поля: несохранённые правки, выбор строк, фильтр, отмена и активная ячейка остаются. Ошибка — молча: само действие прошло.
  const openedRun = useRef(0)
  async function syncOpened(): Promise<void> {
    const run = ++openedRun.current, before = base.current
    const next = await markingApi.file(fileId).catch(() => null)
    if (!next || run !== openedRun.current) return
    // Пока читали, таблица сервера сменилась (сохранение, статусы) — ответ мог устареть.
    if (base.current !== before) return syncOpened()
    const current = latest.current
    if (!current || current.marksOpenedAt === next.marksOpenedAt && current.clientNoLogin === next.clientNoLogin) return
    latest.current = { ...current, marksOpenedAt: next.marksOpenedAt, clientNoLogin: next.clientNoLogin }; setResult(latest.current)
  }

  // Уход со страницы (другой файл, раздел) — несохранённое отправляется сразу, не дожидаясь паузы.
  useEffect(() => () => { if (pending.current) void flush() }, [])

  // Закрытие вкладки или обновление, пока правки не отправлены или не сохранились (ошибка — они ещё в очереди), — вопрос браузера.
  const unsaved = save.state === 'saving' || save.state === 'error'
  useEffect(() => {
    if (!unsaved) return
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [unsaved])

  // Уход внутри сайта (переход, «Назад/Вперёд», «Выйти»), когда правки не сохранились (ошибка), — сначала вопрос; «Уйти» —
  // то же самое уже без слушателя. Пока сохраняется, переход не держим: досылка при уходе (эффект выше). А выход — держим:
  // после него сессии нет и досылка не прошла бы; сохранилось — выходим, нет — тот же вопрос. Держим и переход по уведомлению
  // (refresh): страницу, в том числе этот же заказ, откроют заново и прочитают с сервера — правка должна дойти туда раньше.
  const leaveAsked = useRef(false)
  const beforeNavigate = useEvent(async (event: Event) => {
    const { proceed, logout, refresh } = (event as BeforeNavigate).detail
    const saving = save.state === 'saving'
    if (saving && !logout && !refresh) return
    event.preventDefault()
    // Окно уже открыто или выход ждёт сохранения — второго не нужно.
    if (leaveAsked.current) return
    leaveAsked.current = true
    const leave = saving && await flush() || await confirm({ title: 'Уйти без сохранения?', text: 'Последние правки не сохранились на сервере и пропадут.', action: 'Уйти', danger: true })
    leaveAsked.current = false
    if (!leave) return
    // Выход: несохранённое не досылаем — ответ 401 показал бы «Сессия завершена». Открыть заново (refresh, по уведомлению) —
    // тоже: досылка при уходе пришла бы позже, чем новая страница прочитает заказ, и её следующая правка затёрла бы эту.
    if (logout || refresh) pending.current = null
    window.removeEventListener(beforeNavigateEvent, beforeNavigate)
    proceed()
  })
  useEffect(() => {
    if (!unsaved) return
    window.addEventListener(beforeNavigateEvent, beforeNavigate)
    return () => window.removeEventListener(beforeNavigateEvent, beforeNavigate)
  }, [unsaved, beforeNavigate])

  // Правка таблицы: показать и отправить после паузы; remarks — новый список неразобранных замечаний (правка по замечанию).
  // Одно действие человека — один вызов change и одна запись истории; record = false — отмена или возврат. false — правка
  // не принята, ничего не изменилось.
  function change(next: MarkingFile, remarks?: MarkingRemark[], record = true): boolean {
    if (readOnly) return false
    // Идёт отправка на модерацию — правка ушла бы после неё (сервер ответит 409); статус, правило и отметка «нанесены»
    // заменят таблицу ответом.
    if (submitting || applying || staging || applyingRow !== null) { setError('Правка не внесена: дождитесь, пока закончится текущее действие, и повторите'); return false }
    if (blockedByCodes(next)) return false
    if (record && latest.current) {
      const { past } = history.current
      past.push({ from: next.rows, to: latest.current.rows, remarks: remarks !== undefined ? (check?.remarks ?? []) : undefined })
      if (past.length > 100) past.shift()
      history.current.future = []
    }
    // Тост «Заполнено…» — только о последней правке: его «Отменить» сняло бы уже не её.
    // Строки удалены или возвращены отменой — знаменатель «X из Y» сдвигается на решения, ушедшие или вернувшиеся с ними:
    // удалённый вопрос — не ответ.
    const moved = latest.current && latest.current.rows.length !== next.rows.length ? decisionsIn(next) - decisionsIn(latest.current) : 0
    latest.current = next; setResult(next); setToast(null); setCopied(null)
    // В остальном знаменатель только растёт: новые вопросы (пересчёт количеств) добавляют решений, ответы — нет.
    setAskTotal((total) => Math.max(total + moved, decisionsIn(next)))
    pending.current = { sheet: next.sheet, rows: next.rows, remarks: remarks ?? pending.current?.remarks }
    setSave({ state: 'saving' })
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void flush(), SAVE_DELAY)
    return true
  }

  // Действие меняет или удаляет строку с выданными кодами — не выполняется целиком: ошибка и true.
  function blockedByCodes(next: MarkingFile): boolean {
    const at = latest.current ? lockedChange(latest.current.rows, next.rows) : -1
    if (at >= 0) setError(moderated(latest.current!.rows[at]) ? MODERATED.replace('Строка', `Строка ${at + 1}`) : `Строка ${at + 1}: ${codesNote}`)
    return at >= 0
  }

  // Отмена (undo) и возврат (redo): шаг из одного стека, обратный ему — в другой; сохраняется как обычная правка. Меняются
  // только строки шага: списки полей, клиент, статусы, коды и чужие правки остаются как сейчас.
  function travel(from: HistoryEntry[], to: HistoryEntry[]) {
    if (readOnly || submitting || applying || staging || applyingRow !== null || !latest.current) return
    const entry = from[from.length - 1]
    if (!entry) return
    const next = { ...latest.current, rows: applyStep(latest.current.rows, entry) }
    if (blockedByCodes(next)) return
    from.pop()
    to.push({ from: entry.to, to: entry.from, remarks: entry.remarks !== undefined ? (check?.remarks ?? []) : undefined })
    if (entry.remarks !== undefined && check) setCheck({ ...check, remarks: entry.remarks })
    // Отмена или возврат удаления строк — индексы сдвинулись.
    if (next.rows.length !== latest.current.rows.length) dropRowRefs()
    change(next, entry.remarks, false)
  }
  // Строки ушли или вернулись — всё, что держит индекс строки, снимается: активная ячейка, окошко, выделение ячеек,
  // переход и подсветка.
  function dropRowRefs() {
    setActive(null); setEditing(null); setSelection(null); setTarget(null)
    window.clearTimeout(flashTimer.current); setFlash('')
  }
  const undo = () => travel(history.current.past, history.current.future)
  const redo = () => travel(history.current.future, history.current.past)

  // Другой лист — разбор заново на сервере. Сначала дослать правки прежнего листа: не сохранились — лист не меняем
  // (видна обычная ошибка сохранения). Пока идёт смена, таблицы нет — новых правок прежнего листа не появится.
  async function changeSheet(sheet: string) {
    setParsing(true); setError(''); setEditing(null)
    try {
      if (!(await flush())) return
      const next = await markingApi.changeSheet(fileId, sheet)
      checkRun.current++; setChecking(false)
      show(next); setSave({ state: 'idle' }); setNamesTried(false)
    } catch (reason) { setError(errorMessage(reason)) } finally { setParsing(false) }
  }

  // Выбор листа в списке — сначала подтверждение: таблица соберётся заново, правки и история пропадут, а с ними коды, статусы
  // строк и отправка на модерацию. Отказ — список вернётся сам (value — result.sheet).
  async function pickSheet(sheet: string) {
    const text = ['Таблица соберётся из файла заново: правки в ней, проверка и история отмен сбросятся.',
      result?.rows.some((row) => row.stage) && 'Статусы строк тоже удалятся.', // с кодами лист не сменить (sheetLock)
      result?.sent && 'Заказ снимется с модерации.'].filter(Boolean).join(' ')
    if (await confirm({ title: `Разобрать файл заново по листу «${sheet}»?`, text, action: 'Разобрать заново', danger: true })) void changeSheet(sheet)
  }

  // «Оценить по фото» — сервер смотрит фото строк (до ~4 минут) и сохраняет таблицу; как смена листа: сначала дослать
  // правки, пока идёт — таблицы нет (parsing), ответ — файл целиком с итогом ИИ. names — «Поставить наименования»:
  // так же, но ИИ по фото вписывает «Наименование» в пустые ячейки; сбой ИИ с продвижением — можно повторить.
  async function estimatePhotos(names = false) {
    const setBusy = names ? setNaming : setEstimating
    setParsing(true); setBusy(true); setError(''); setEditing(null)
    try {
      if (!(await flush())) return
      const before = latest.current?.rows.filter(blankName).length ?? 0
      const next = await (names ? markingApi.photoNames : markingApi.photoKinds)(fileId)
      show(next, true); setSave({ state: 'idle' }); setPhotoAi(next.ai)
      if (names && (!next.ai.error || next.rows.filter(blankName).length >= before)) setNamesTried(true)
    } catch (reason) { setError(errorMessage(reason)) } finally { setParsing(false); setBusy(false) }
  }

  // «Заполнить по правилу» (сотрудник): дослать правки, сервер считает столбцы правила; ответ — файл целиком.
  async function applyRules() {
    setApplying(true); setError(''); setEditing(null)
    try {
      if (!(await flush())) return
      const next = await markingApi.applyRules(fileId)
      show(next, true); setSave({ state: 'idle' })
    } catch (reason) { setError(errorMessage(reason)) } finally { setApplying(false) }
  }

  // Статус строк, просьбы изменить и добавить строки и ответы на них. Как «Заполнить по правилу»: дослать правки, ответ — файл
  // целиком (выбор строк и история отмен сбрасываются). true — получилось.
  async function runOrder(action: () => Promise<MarkingFile>, what: 'rows' | 'all' = 'rows'): Promise<boolean> {
    setStaging(what); setError(''); setEditing(null)
    try {
      if (!(await flush())) return false
      show(await action(), true); setSave({ state: 'idle' })
      return true
    } catch (reason) { setError(errorMessage(reason)); return false } finally { setStaging(null) }
  }
  // Статус строк (сотрудник): rows — выбранные галочками (sourceRow) или all — «Отправить на получение маркировки».
  const setStage = (body: { rows?: number[]; all?: boolean; stage: MarkingStage | ''; note?: string }) => runOrder(() => markingApi.setStages(fileId, body), body.all ? 'all' : 'rows')

  // «+» у того, кто правит заказ сам: пустая строка в конце таблицы, переход к ней.
  async function addRow() {
    if (!(await runOrder(() => markingApi.addRow(fileId)))) return
    const index = (latest.current?.rows.length ?? 0) - 1
    const key = latest.current?.fields.find((field) => latest.current?.rows[index]?.cells[field.key])?.key
    if (key) setTarget({ index, key, move: true })
  }

  // Статус отмеченных строк («Статус» в шапке), кроме «Получена» (у получивших коды она ничего не меняет): есть коды — они сотрутся,
  // сначала подтверждение. У «Отклонена…» предупреждение о кодах — в окне причины.
  async function pickStage(stage: 'processing' | '') {
    if (pickedCodes > 0 && !(await confirm({ title: `Сменить статус и стереть ${codesText(pickedCodes)}?`, text: eraseNote + closeNote, action: 'Стереть коды', danger: true }))) return
    void setStage({ rows: pickedRows(), stage })
  }

  // Правка одной ячейки человеком (текст или исключение по списку) — только в этой таблице.
  // Правка коробок, пар в коробке или итого пересчитывает соседнее количество (applyEdit → recountRow).
  function editCell(index: number, key: string, value: string) {
    const current = latest.current
    if (!current) return
    change({ ...current, rows: current.rows.map((row, rowIndex) => rowIndex !== index ? row : ruleEdit(current.rule, row, key, value.trim())) })
  }

  // Delete в поле сайта: значение пустое, ячейка — вопрос (clearToAsk, пересчёт количеств — как у правки); одна запись истории.
  function deleteCell(index: number, key: string) {
    const current = latest.current
    if (!current) return
    change({ ...current, rows: current.rows.map((row, rowIndex) => rowIndex !== index ? row : clearToAsk(row, key)) })
  }

  // Список поля после правки на сервере — в таблицу без истории и сохранения таблицы (списки хранит сервер).
  function setOptions(list: MarkingOptions) {
    const current = latest.current
    if (!current) return
    const next = { ...current, fields: current.fields.map((field) => field.key === list.field ? { ...field, options: list.options, added: list.added } : field) }
    latest.current = next; setResult(next)
  }

  // Значения списков из окошка ячейки (импортер, администратор; права проверяет сервер). Ошибка — в общей плашке.
  async function addOption(field: string, value: string): Promise<string | null> {
    setError('')
    try {
      const list = await markingApi.addOption(field, value)
      setOptions(list)
      return list.value ?? value
    } catch (reason) { setError(errorMessage(reason)); return null }
  }

  // Переименование: ячейки столбца со старым значением получают новое — обычной правкой (история, сохранение);
  // заказ только для чтения — change ничего не правит; строки с кодами закрыты — в них значение прежнее.
  async function renameOption(field: string, from: string, to: string): Promise<boolean> {
    setError('')
    try {
      const list = await markingApi.renameOption(field, from, to)
      setOptions(list)
      const current = latest.current
      const rows = current ? current.rows.filter((row) => !row.locked && row.cells[field]?.value === from).map((row) => row.sourceRow) : []
      if (current && rows.length > 0) change(applyToRows(current, field, rows, list.value ?? to))
      return true
    } catch (reason) { setError(errorMessage(reason)); return false }
  }

  // Удаление — с подтверждением; ячейки заказа не трогаем.
  async function removeOption(field: string, value: string): Promise<boolean> {
    if (!(await confirm({ title: `Удалить «${value}» из списка?`, action: 'Удалить', danger: true }))) return false
    setError('')
    try {
      setOptions(await markingApi.deleteOption(field, value))
      return true
    } catch (reason) { setError(errorMessage(reason)); return false }
  }

  // Окошко закрыто ответом — фокус обратно на ячейку; строка пропала из фильтра (узел отсоединён) — фокус не ставим.
  function closeEditor() {
    setEditing(null)
    if (anchor.current?.isConnected) anchor.current.focus()
  }

  // После ответа одной ячейке: отвечали на вопрос — сразу окошко следующего вопроса того же столбца, как F8 (по новой
  // таблице; столбец кончился — следующего), тоже на «Эта ячейка»; вопросов нет или ячейка не была вопросом — закрыть.
  // Стоит ручной фильтр (окошко фильтра) — следующий вопрос только среди видимых строк, по тому же порядку; видимых
  // вопросов не осталось — как без фильтра, а после последнего вопроса ручной фильтр не снимается.
  function afterAnswer(from: CellRef, wasAsk: boolean) {
    const table = latest.current
    const asks = table && asksOf(table)
    let at = wasAsk && asks ? stepAsk(asks, from, 1) : null
    if (at && table && asks && manualFilter) {
      // ponytail: stepAsk по кругу до видимого — O(вопросов × ячеек); на тысячах вопросов — один проход по видимым строкам.
      const seen = new Set<string>()
      let next: CellRef | null = at
      while (next && !visible(table.rows[next.index], filter) && !seen.has(`${next.index}|${next.key}`)) {
        seen.add(`${next.index}|${next.key}`)
        next = stepAsk(asks, next, 1)
      }
      if (next && visible(table.rows[next.index], filter)) at = next
    }
    if (at) {
      // Следующий вопрос в другом столбце — фильтр прежнего решения уже ни к чему.
      if (!manualFilter && colFilters[0]?.field !== at.key) setColFilters(NO_FILTERS)
      setTarget(at)
      return
    }
    closeEditor()
    // Ответили на последний вопрос — фильтр решения больше ничего не покажет («Показано 0»): снять, как после заполнения.
    if (wasAsk && !manualFilter) clearColFilter()
  }

  // F8 — следующий вопрос (dir 1), Shift+F8 — предыдущий (stepAsk): ячейка активная, выделена одна, окошко открыто.
  function stepQuestion(dir: 1 | -1) {
    const at = result ? stepAsk(asksOf(result), active, dir) : null
    if (at) setTarget(at)
  }

  // Строка target (или его выделения) в свёрнутой накладной — сначала развернуть её.
  // Открыть окошко ячейки target (flash — только подсветить её на FLASH_MS; move — только сделать активной и перевести
  // фокус, с select — ещё и выделить; иначе ячейка ещё и выделена — одна или target.select): строка скрыта фильтром строк — сначала показать все,
  // скрыта фильтрами столбцов — снять те, что её скрывают, столбец скрыт («С вопросами») — показать все столбцы (эффект повторится после перерисовки).
  // Прокрутка — так, чтобы ячейка не осталась под закреплёнными шапкой и столбцами (scroll-padding обёртки). Подсветка, а в строке нет ячейки поля (или поля нет в таблице), — ячейка номера строки.
  useEffect(() => {
    if (!target || !result) return
    const row = result.rows[target.index]
    if (row && !fitsRows(result, row, filter, remarkRowSet(check?.remarks ?? []))) { setFilter('all'); return }
    const fits = row ? colFilters.filter((item) => matchesColumnFilter(row, item)) : colFilters
    if (fits.length < colFilters.length) { setColFilters(fits); return }
    if (cols === 'ask' && !askFields.includes(target.key) && result.fields.some((field) => field.key === target.key)) { setCols('all'); return }
    const need = [target.index, ...target.select?.indexes ?? []]
    if (need.some((index) => folded.has(index))) {
      setClosed(new Set(bills.flatMap((bill) => closed.has(bill.id) && !need.some((index) => bill.indexes.includes(index)) ? [bill.id] : [])))
      return
    }
    // Строка за окном строк — сначала прокрутить к ней (эффект повторится, когда она отрисуется).
    const pos = shownPos.get(target.index)
    if (pos !== undefined && !drawn.includes(pos)) { scrollToPos(pos); return }
    const wrap = wrapRef.current
    // Ключи полей — латинские идентификаторы сервера, экранировать нечего (CSS.escape в jsdom нет).
    const cell = wrap?.querySelector<HTMLElement>(`[data-cell="${target.index}|${target.key}"]`)
    const button = cell ?? (target.flash ? wrap?.querySelector<HTMLElement>(`td.mk-row-no[data-row="${target.index}"]`) : null)
    setTarget(null)
    if (!wrap || !button) return
    const head = wrap.querySelector<HTMLElement>('th')
    // Закреплённые справа: «Код коробки» и «Коды» (если есть коды), «Статус», «Операции».
    const rightWidth = [...wrap.querySelectorAll<HTMLElement>('th.mk-box, th.mk-marks, th.mk-stage, th.mk-ops')].reduce((sum, head) => sum + head.offsetWidth, 0)
    const photoHead = wrap.querySelector<HTMLElement>('th.mk-photo')
    const article = wrap.querySelector<HTMLElement>('th.mk-article')
    // Под шапкой ещё полоса накладной (если строки по накладным).
    wrap.style.scrollPaddingTop = `${(head?.offsetHeight ?? 0) + (wrap.querySelector<HTMLElement>('td.mk-band')?.offsetHeight ?? 0)}px`
    // Закреплённая область слева — «№», «Фото» (если есть) и прилипший «Артикул»; сама ячейка артикула закреплена —
    // только «№» и «Фото», ячейка номера строки — ничего (она и есть закреплённая область). Справа — rightWidth.
    const pinned = button.closest('td.mk-article') !== null
    wrap.style.scrollPaddingLeft = cell ? `${(head?.offsetWidth ?? 0) + (photoHead?.offsetWidth ?? 0) + (article && !pinned ? article.offsetWidth : 0)}px` : '0px'
    wrap.style.scrollPaddingRight = cell && !pinned ? `${rightWidth}px` : '0px'
    button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    if (target.flash) {
      setFlash(cell ? `${target.index}|${target.key}` : `${target.index}`)
      window.clearTimeout(flashTimer.current)
      flashTimer.current = window.setTimeout(() => setFlash(''), FLASH_MS)
      return
    }
    const at = { index: target.index, key: target.key }
    anchor.current = button
    setActive(at)
    if (target.move) { if (target.select) setSelection(target.select); button.focus({ preventScroll: true }); return }
    setSelection(target.select ?? single(at))
    setEditing({ index: target.index, key: target.key, query: target.query })
  }, [target, result, filter, colFilters, check, cols, askFields, view, closed])

  // Замер окна строк: высота обёртки, высоты строки и полосы (нет их — прежние) и верхняя линия по прокрутке — с шагом в
  // половину OVERSCAN: прокрутка перерисовывает страницу раз в 10 строк, а запаса сверху и снизу хватает. Те же числа —
  // то же состояние (без перерисовки).
  function measureView() {
    const wrap = wrapRef.current
    if (!wrap) return
    const measured = lineSizes(wrap)
    const height = wrap.clientHeight, top = wrap.scrollTop
    const step = OVERSCAN / 2
    setView((prev) => {
      const rowH = measured.rowH || prev?.rowH || 0, bandH = measured.bandH || prev?.bandH || 0
      const first = rowH ? Math.floor(lineAt(top, bandPos, { rowH, bandH }) / step) * step : 0
      return prev && prev.height === height && prev.rowH === rowH && prev.bandH === bandH && prev.first === first ? prev : { height, rowH, bandH, first }
    })
  }
  // После каждой перерисовки (изменились строки, высота обёртки, обёртка появилась заново после разбора) и при смене
  // размера окна; прокрутка — в onScroll обёртки, раз в кадр.
  useLayoutEffect(() => measureView())
  const onResize = useEvent(measureView)
  useEffect(() => {
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize); cancelAnimationFrame(viewFrame.current) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Прокрутить обёртку так, чтобы строка pos (позиция среди линий) оказалась посередине, и сразу пересчитать окно.
  function scrollToPos(pos: number) {
    const wrap = wrapRef.current
    const sizes = view?.rowH ? view : wrap && lineSizes(wrap)
    if (wrap && sizes?.rowH) wrap.scrollTop = Math.max(0, lineTop(pos, bandPos, sizes) - (wrap.clientHeight - sizes.rowH) / 2)
    measureView()
  }

  // Группа замечаний разобрана — фокус на первую кнопку действия группы, вставшей на её место (разобрана последняя —
  // предыдущей); «Принять все» — на первую кнопку вкладки; групп не осталось — на «Проверить заново» в строке «Замечаний нет».
  // Иначе фокус ушёл бы на body.
  useEffect(() => {
    const at = focusAfter.current
    if (at === null) return
    focusAfter.current = null
    const card = remarksRef.current
    if (!card) return
    const items = card.querySelectorAll('.mk-check-actions')
    const item = at === 'head' || items.length === 0 ? null : items[Math.min(at, items.length - 1)]
    const next = item?.querySelector<HTMLElement>('button') ?? card.querySelector<HTMLElement>('button')
    next?.focus()
  })

  // F8 — следующий вопрос, Shift+F8 — предыдущий, откуда угодно (из поиска окошка тоже: оно закроется без ответа).
  // Ctrl+Z — отменить, Ctrl+Shift+Z — вернуть, если фокус не в поле ввода (там своя отмена текста); пока файл обрабатывается —
  // ничего. По event.code —
  // работает и на русской раскладке. Подписка одна (useEvent) — обработчик всегда со свежими result, active и check.
  const pageKey = useEvent((event: globalThis.KeyboardEvent) => {
    // Открыто окно поверх страницы (подтверждение, фото) — таблица под ним не должна меняться.
    if (parsing || processing || document.querySelector('[aria-modal="true"]')) return
    if (event.key === 'F8' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      // Фокус в другом поповере (замечание, меню «Ещё») — не открываем окошко поверх него.
      if (event.target instanceof Element && event.target.closest('.popover:not(.mk-pop-cell)')) return
      event.preventDefault()
      stepQuestion(event.shiftKey ? -1 : 1)
      return
    }
    if (event.target instanceof Element && event.target.closest('input:not(.mk-pick-box), textarea, select, [contenteditable]')) return
    if (event.code === 'KeyZ' && (event.ctrlKey || event.metaKey) && !event.altKey) {
      event.preventDefault()
      if (event.shiftKey) redo()
      else undo()
    }
  })
  useEffect(() => {
    document.addEventListener('keydown', pageKey)
    return () => document.removeEventListener('keydown', pageKey)
  }, [pageKey])

  // Сервер проверяет сохранённую таблицу — сначала дослать правки и дождаться ответа.
  async function runCheck() {
    if (!result) return
    const run = ++checkRun.current
    setChecking(true); setError('')
    try {
      // Прежний результат остаётся до ответа: строка «Замечаний нет» и кнопка с фокусом не исчезают на время проверки.
      if (!(await flush()) || run !== checkRun.current) return
      const checked = latest.current
      const next = await markingApi.checkFile(fileId)
      if (run !== checkRun.current) return
      // Таблицу правили, пока шла проверка, — сервер проверил прежние строки: итог сразу устарел.
      setCheck(latest.current === checked ? next : { ...next, stale: true })
      // Итог проверки — во вкладке «Замечания» (замечания или «Замечаний нет»).
      openSide('remarks')
      // Новая проверка — свежий список замечаний: отмена прежних правок возвращает только таблицу, не старые замечания.
      for (const entry of [...history.current.past, ...history.current.future]) entry.remarks = undefined
    } catch (reason) { if (run === checkRun.current) setError(errorMessage(reason)) } finally { if (run === checkRun.current) setChecking(false) }
  }

  // Замечания indexes (индексы в remarks — тех, что во вкладке) разобраны, next — таблица после этого (та же — «оставить как есть»).
  // Выбор по замечанию — только в его строках и только в этой таблице.
  // Одно действие — один change: вместе с таблицей сохраняется новый список неразобранных, отмена вернёт оба.
  // focus — куда перевести фокус после перерисовки (индекс разобранной группы или заголовок карточки).
  function resolveRemarks(indexes: number[], next: MarkingFile, focus: number | 'head') {
    if (!check || readOnly || submitting) return
    const drop = new Set(indexes.map((at) => remarks[at]))
    const left = check.remarks.filter((remark) => !drop.has(remark))
    if (!change(next, left)) return
    setCheck({ ...check, remarks: left, resolved: true })
    focusAfter.current = focus
  }

  // Принять предложения групп — все в одну таблицу и одну запись истории (какие можно — отбирает acceptable).
  function acceptRemarks(groups: RemarkGroup[], focus: number | 'head') {
    if (!latest.current) return
    let next = latest.current
    for (const group of groups) if (group.suggestion) next = applyToRows(next, group.field, openRows(group.rows), group.suggestion)
    resolveRemarks(groups.flatMap((group) => group.indexes), next, focus)
  }

  // Оставить строки группы как есть: замечания разобраны, таблица та же.
  function keepRemark(group: RemarkGroup, at: number) {
    if (latest.current) resolveRemarks(group.indexes, latest.current, at)
  }

  // Своё значение для строк группы; равное текущему — как «Оставить как есть»; пустое (текстовое поле) — ничего не делаем.
  function pickRemark(group: RemarkGroup, at: number, value: string) {
    const picked = value.trim()
    if (picked === group.value.trim()) { keepRemark(group, at); return }
    if (!latest.current || !picked) return
    resolveRemarks(group.indexes, applyToRows(latest.current, group.field, openRows(group.rows), picked), at)
  }

  // «Отправить на модерацию»: сервер проверяет сохранённую таблицу — сначала дослать правки. Отправлено — у клиента
  // заказ на странице только для чтения, «На модерации». Вернуть на правку можно только заказ без импортёра (free; такие —
  // созданные до выбора импортёра клиентом): возвращённый с доработки и заказ с выбранным при создании импортёром остаются
  // за своим импортёром. Импортёра успели отключить — сервер снимает закрепление; страница видит это, когда перечитает заказ
  // (после доработки — сразу, после первой отправки — при обновлении).
  // Коды выдаёт импортёр.
  async function submit() {
    setSubmitting(true); setError('')
    try {
      if (!(await flush())) return
      await markingApi.submitFile(fileId)
      // Ушли только строки на правке: что с ними и с остальными теперь — в файле с сервера.
      if (reworking) {
        const next = await markingApi.file(fileId).catch(() => null)
        if (next) { setEditing(null); show(next, true) }
        else setError('Строки отправлены на модерацию, но заказ не загрузился: обновите страницу')
        return
      }
      const current = latest.current
      // Отклонение строк отправка не снимает: оно уходит с правкой строки — статус приносит ответ сохранения (mergeSaved).
      const sent = current && { ...current, sent: true, free: current.free || client && current.returnedAt === null && current.importerId === null }
      if (sent) { latest.current = sent; setResult(sent) }
      setEditing(null)
      // Возвращённый с кодами заказ открывается с новой отправкой. Сотрудник правит заказ дальше — узнать лишь, не
      // открылись ли клиенту маркировки; клиенту — файл заново (коды и статусы строк): заказ у него только для чтения. Так же —
      // отозванный заказ со строкой на правке или с просьбой о ней: отправка правку закрывает, а в этом ответе строк нет.
      if (!client) void syncOpened()
      else if (current?.returnedAt || current?.rows.some((row) => row.edit)) markingApi.file(fileId).then(show, () => {})
    } catch (reason) { setError(errorMessage(reason)) } finally { setSubmitting(false) }
  }

  // «Скопировать для сайта» (сотрудник): вся таблица в буфер для вставки на m-ark.asia; на сервер ничего не уходит.
  async function copy() {
    if (!result) return
    setCopied(null); setError('')
    try {
      await navigator.clipboard.writeText(toClipboardText(result))
      setCopied(result.rows.length)
    } catch (reason) { setError(`Не удалось скопировать: ${errorMessage(reason)}`) }
  }

  // «Вернуть … на доработку» (импортер, администратор; свой заказ — «Вернуть на правку»): дослать правки, вернуть — и в
  // список заказов.
  async function returnToAuthor() {
    const text = [ownOrder ? 'Заказ снимется с модерации. Править его вы сможете и дальше.'
      : !isAdmin(user) && `Заказ останется за вами, но пока ${lowerFirst(author.nom)} не отправит его снова, вы сможете его только смотреть.`,
      hasMarks && (result?.clientOrder ? 'Выданные коды закроются до новой отправки.' : result?.marksOpenedAt && 'Маркировки закроются для клиента, пока заказ не отправят снова.')].filter(Boolean).join(' ') || undefined
    if (!(await confirm({ title: ownOrder ? 'Вернуть заказ на правку?' : `Вернуть заказ ${author === WHO.author ? 'автору' : author.dat} на доработку?`, text, action: 'Вернуть' }))) return
    setError('')
    try {
      if (!(await flush())) return
      await markingApi.returnFile(fileId)
      navigate(listPath())
    } catch (reason) { setError(errorMessage(reason)) }
  }

  // «Взять в работу» (импортер, свободный заказ): после — файл заново, режим правки включается. При отказе файл тоже
  // заново: взятый другим — плашка сменится; отозванный клиентом (404) — «Файл не найден», как после обновления страницы.
  async function take() {
    setTaking(true); setError('')
    let refused = ''
    try { await markingApi.takeFile(fileId) } catch (reason) { refused = errorMessage(reason) }
    try {
      show(await markingApi.file(fileId))
      setError(refused)
    } catch (reason) {
      if ((reason as { status?: number }).status === 404) { latest.current = null; setResult(null); setLoadState('notFound'); setError(refused) }
      else setError(refused || errorMessage(reason))
    } finally { setTaking(false) }
  }

  // «Вернуть на правку» (клиент, заказ на модерации, но никто не взял): после — файл заново, режим правки включается.
  // При отказе (импортер успел взять) файл тоже заново: плашка сменится на обычную. Отказ показывается, только если
  // заказ и правда остался на модерации: отозванный в другой вкладке уже у клиента — ошибки нет.
  async function withdraw() {
    setWithdrawing(true); setError('')
    let refused = ''
    try { await markingApi.withdrawFile(fileId) } catch (reason) { refused = errorMessage(reason) }
    try {
      const next = await markingApi.file(fileId)
      show(next)
      if (next.sent) setError(refused)
    } catch (reason) { setError(refused || errorMessage(reason)) } finally { setWithdrawing(false) }
  }

  // «Отказаться от заказа» (импортер, принявший заказ): после подтверждения дослать правки, освободить — и в список заказов.
  async function release() {
    if (!(await confirm({ title: 'Отказаться от заказа?', text: 'Заказ станет свободным: его сможет взять другой сотрудник. Ваши правки сохранятся.', action: 'Отказаться', danger: true }))) return
    setError('')
    try {
      if (!(await flush())) return
      await markingApi.releaseFile(fileId)
      navigate(listPath())
    } catch (reason) { setError(errorMessage(reason)) }
  }

  // Почему импортеру только просмотр ('' — не заблокирован или причина в другой плашке).
  const lockNote = !locked || !result ? '' : result.free ? 'Заказ свободен. Возьмите его в работу, чтобы править'
    : result.importerId === user.id ? `Заказ на доработке у ${author.gen}: только просмотр`
    : result.importerId !== null ? `Заказ ведёт ${result.importerName}: только просмотр`
    // Не на модерации, но импортёр держит его коды; возвращённый — под своей плашкой «Заказ возвращён на доработку».
    : result.returnedAt !== null ? '' : result.clientOrder ? `Заказ у ${author.gen}: только просмотр` : 'Заказ ведёт другой сотрудник: только просмотр'

  const status = loadState === 'loading' ? 'Загружаем…' : estimating ? 'Смотрим фото…' : naming ? 'Ставим наименования…' : parsing ? 'Разбираем файл…' : ''
  // Замечания про эти строки не в счёт (как вопросы, askless): владельцу в правке — про закрытые (про них он ничего не сделает),
  // сотруднику — про строки на правке у владельца (разбирает их он, без этого на модерацию не отправить).
  const closedRows = useMemo(() => {
    const rows = result ? result.rows.filter(askless(result)).map((row) => row.sourceRow) : []
    return rows.length > 0 ? new Set(rows) : null
  }, [result, reworking])
  const openRows = (rows: number[]) => closedRows ? rows.filter((row) => !closedRows.has(row)) : rows
  const allRemarks = check?.remarks ?? NO_REMARKS
  const remarks = useMemo(() => closedRows ? allRemarks.filter(({ rows }) => rows.length === 0 || rows.some((row) => !closedRows.has(row))) : allRemarks, [allRemarks, closedRows])
  const remarkRows = useMemo(() => remarkRowSet(remarks), [remarks])
  const cellRemarks = useMemo(() => remarkCells(remarks), [remarks])
  // Счётчики — один раз на правку (tableStats), а не на каждый щелчок и прокрутку.
  const stats = useMemo(() => result ? tableStats(result, asksOf(result), remarkRows) : null, [result, remarkRows])
  const counts = stats?.counts ?? null
  // «Проверить» и «Отправить на модерацию» держат только вопросы полей сайта: поля правила маркировок (rule) на сайт не
  // идут (а, например, документа для детской обуви в правиле нет). Решения, вкладка и F8 — по всем вопросам.
  const siteAskCount = stats?.siteAskCount ?? 0
  // Группы вопросов (поле + текст из файла) — для «Отвечать на вопросы», F8 и следующего решения; решения — пункты
  // вкладки «Вопросы» (cards; пункт правила — одно на все поля правила); askAll — сколько решений было при загрузке
  // (новые вопросы — правка — его увеличивают).
  const askList = stats?.askList ?? []
  const cards = stats?.cards ?? []
  const decisionsLeft = stats?.decisions ?? 0
  const askAll = Math.max(askTotal, decisionsLeft)

  // Главная кнопка — по этапу: есть вопросы полей сайта — «Отвечать на вопросы» (вместо «Проверить»); неразобранные
  // замечания — никакой; проверки не было или она устарела — «Проверить»; проверено и замечаний нет — клиенту «Отправить на модерацию»,
  // сотруднику, который ставит статусы строк, «Отправить на получение маркировки» (а «Проверить заново» — во вкладке «Замечания», не в шапке).
  // Проверка состоялась, если её провёл ИИ или (ИИ недоступен) только программа; после правки строк (stale) — не в счёт.
  const skipped = check?.ai?.skipped ?? 0, aiError = check?.ai?.error ?? ''
  const checkRan = Boolean(check && (check.checked > 0 || skipped > 0))
  const checkDone = checkRan && !check?.stale
  const checkedClean = checkDone && remarks.length === 0
  const checkPrimary = siteAskCount === 0 && remarks.length === 0 && !checkDone
  // Заказ готов к отправке на модерацию: вопросов сайта нет, проверено и чисто.
  const submitReady = siteAskCount === 0 && checkedClean
  // Плашка клиента над взятым в работу заказом; тон ok — маркировки получили все строки (шаг «На модерацию» пройден).
  const stageNote = clientStageNote(result?.rows ?? [])
  const marked = Boolean(result?.sent) && stageNote.tone === 'ok'
  // Плашка статуса заказа в шапке — та же, что в списке заказов (orderBadge), по таблице страницы.
  // Возврат на доработку клиенту чужого заказа (foreign) не показываем: он к нему не относится.
  const returnedAt = foreign ? null : result?.returnedAt ?? null
  // И черновиком такой заказ для него не бывает.
  // codeTurn — нанести и отправить коды сейчас должен именно этот человек (те же шаги называет «Ваш ход» в списке заказов).
  const { badge, codeTurn } = useMemo(() => {
    if (!result) return { badge: null, codeTurn: false }
    const order = { ...pageOrder(asksOf(result).rows, result.sent, returnedAt, remarks.length), parsing: result.parsing }
    // Коды строки ушли логистике целиком — нанесены и без отметки (отправлены, когда её ещё не было); так же считает список.
    const gone = (row: MarkingRow) => (row.marks ?? 0) > 0 && (result.codePath[row.sourceRow]?.shipped ?? 0) >= (row.marks ?? 0)
    const steps = orderSteps({
      ...order, ask: 0, createdBy: result.createdBy, clientId: result.clientId, importerId: result.importerId,
      marksOpened: result.marksOpenedAt !== null, clientNoLogin: !result.clientOrder && result.clientNoLogin, importerActs: result.importerActs,
      applied: result.rows.filter((row) => row.applied || gone(row)).length,
      shipped: result.rows.filter(gone).length,
      // ponytail: шагов импортёра из «Приёмки» страница заказа не знает — плашка в шапке их не учитывает; понадобится — отдавать их в файле с сервера
      // Ждущие приёмки у другого получателя (otherWaiting) — не ход клиента заказа.
      clientWaiting: result.rows.filter(({ sourceRow }) => (result.codePath[sourceRow]?.clientWaiting ?? 0) - (result.codePath[sourceRow]?.otherWaiting ?? 0) > 0).length,
      editAsked: result.rows.filter((row) => row.edit === 'asked').length, editOpen: result.rows.filter((row) => row.edit === 'open').length, rowsAsked: result.rowsAsked,
    }, user)
    return { badge: orderBadge(order, foreign, steps.length === 0), codeTurn: steps.some((step) => step.stage === 4 || step.stage === 5) }
  }, [result, returnedAt, remarks, foreign, user])
  // Сотрудник после проверки: «Наименование» (строки с пустым; столбца нет — старый сервер — не в счёт, как и строка с
  // кодами: она закрыта, вписать в неё нельзя, и строка на правке у владельца; сервер их тоже не считает), затем «Заполнить по
  // правилу» (rulesApplied) и вопросы столбцов правила (ruleAsks). Фото пустых строк: пока превью грузятся — считаем, что
  // фото есть (кнопка не мигает «Вписать» → «Поставить»); доступность — как у «Оценить по фото».
  const rulesApplied = result?.rulesApplied ?? true
  const ruleAsks = askList.reduce((n, group) => n + group.indexes.length, 0) - siteAskCount
  const emptyNames = useMemo(() => !client && result?.fields.some((field) => field.key === 'name')
    ? result.rows.flatMap((row, index) => blankName(row) && !row.locked && row.edit !== 'open' ? [index] : []) : [], [result, client])
  const namesDone = emptyNames.length === 0
  const namePhotos = !namesTried && Boolean(result?.hasSource && result.photoKinds) && emptyNames.some((index) => photosLoading || Boolean(photos[result?.rows[index].sourceRow ?? '']))
  const staffStep = client || !submitReady ? '' : emptyNames.length > 0 ? (namePhotos ? 'photos' : 'names') : !rulesApplied ? 'rules' : ''
  // Сотрудник прошёл все этапы «Вопросы → Проверка → Наименование → По правилу» — есть «Скопировать для сайта».
  const staffDone = !client && submitReady && namesDone && rulesApplied && ruleAsks === 0
  // ИИ проверил не всё (skipped) — остальное только программа: клиенту без технической ошибки; «можно отправить» —
  // только когда и правда можно (submitReady).
  const canSend = (note: string) => submitReady && !readOnly ? ` Заказ можно отправить: ${note}` : ''
  const checkWarn = !check ? '' : skipped > 0 && check.checked === 0
    ? (client ? `ИИ сейчас недоступен — таблицу проверила только программа.${canSend('модератор увидит, что ИИ его не проверял.')}`
      : `ИИ не проверял таблицу — проверила только программа${aiError ? `: ${aiError}` : ''}`)
    : skipped > 0
      ? (client ? `ИИ проверил не всю таблицу — остальное проверила только программа.${canSend('модератор увидит пометку.')}`
        : `ИИ проверил не всю таблицу, остальное — только программа${aiError ? `: ${aiError}` : ''}`)
      : aiError ? (client ? 'Проверка неполная: ИИ ответил не на всё' : `Проверка неполная: ${aiError}`) : ''
  // Столбцы «Код коробки» и «Коды» — когда хоть одной строке выданы коды.
  const hasMarks = Boolean(result?.rows.some((row) => (row.marks ?? 0) > 0))
  // Подготовка позади (pastPrep): у каждой строки маркировка или отказ и маркировки открыты (заказ вернули на правку — закрыты:
  // его снова отправляют на модерацию; логисту сервер отдаёт только его коды). Дальше шапка ведёт по кодам — нанесение и
  // отправка: путь, «Скачать коды» и кнопки шага; «Оценить по фото» и «Отправить на модерацию» в меню уже ни к чему, а
  // «Скопировать для сайта» — пункт меню. Отклонённая строка, открытая владельцу для правки, — снова подготовка.
  const pastPrep = hasMarks && Boolean(result && (cargo || result.marksOpenedAt !== null) && result.rows.every((row) => row.stage === 'received' || row.stage === 'rejected' && row.edit !== 'open'))
  // Сколько кодов строки ещё не ушло логистике.
  const left = (row: MarkingRow) => (row.marks ?? 0) - (result?.codePath[row.sourceRow]?.shipped ?? 0)
  // Все строки с кодами (индексы) — «Скачать коды» в шапке; из них тому, чей сейчас ход с кодами (codeTurn: в заказе, который
  // импортёр создал для клиента, — импортёру, а не клиенту; кнопки в строках у владельца заказа остаются), — что нанести и что
  // отправить (кнопки шага), логисту — что отправить импортёру. Для пути: у скольких строк коды нанесены (ушедшие целиком нанесены и
  // без отметки — так же считает список заказов) и у скольких ушли все.
  const coded = result ? result.rows.flatMap((row, index) => (row.marks ?? 0) > 0 ? [index] : []) : []
  // Отдаст ли сервер сами коды строки (requireMarkingCodes): импортёру, который заказ не ведёт, — только принятые им по накладным
  // (его склад, mine), логисту — пока импортёр не принял все его коды строки; остальным — любой.
  // ponytail: коды, которые ещё ждут приёмки импортёром, сервер тоже отдаёт, но склад их не знает; понадобятся до приёмки — брать его накладные
  const codesOpen = (row: MarkingRow) => {
    if (importer && !leads) return mine?.rows.has(row.sourceRow) ?? false
    const way = result?.codePath[row.sourceRow]
    return !cargo || way !== undefined && way.shipped > way.importer
  }
  const toApply = result && owner && codeTurn ? coded.filter((index) => !result.rows[index].applied && left(result.rows[index]) > 0) : []
  const toSend = result && owner && codeTurn ? coded.filter((index) => result.rows[index].applied && left(result.rows[index]) > 0) : []
  const cargoReady = result && cargo ? coded.filter((index) => (atCargo.get(result.rows[index].sourceRow) ?? 0) > 0) : []
  const sentCount = result ? coded.filter((index) => left(result.rows[index]) <= 0).length : 0
  const appliedCount = result ? coded.filter((index) => result.rows[index].applied || left(result.rows[index]) <= 0).length : 0
  // Все коды у клиента (путь пройден до конца): приняты по каждой строке. Переданные не клиенту заказа (recipient) — не у него.
  const allHanded = Boolean(result) && coded.every((index) => {
    const { sourceRow, marks } = result!.rows[index], way = result!.codePath[sourceRow]
    return way !== undefined && !way.recipient && way.handed >= (marks ?? 0)
  })
  // Шаг с кодами в шапке: пока он есть, главной кнопки подготовки нет, а «Проверить» — в меню. Сотруднику сначала —
  // недоделанный шаг подготовки (наименования, «Заполнить по правилу»: коды могли выдать и статусом строк).
  const codeStep = pastPrep && !staffStep && (toApply.length > 0 || toSend.length > 0)
  // Импортёр свои коды отправляет и без логистики — у него шаг называется «Отправить коды» (как в списке заказов); так же, без
  // «логистике», путь подписан всем в заказе, который импортёр создал для клиента (importerActs): он мог отправить коды и себе.
  const direct = importer || Boolean(result?.importerActs)
  // Пункты меню «⋯» (нет ни одного — меню нет). «Отправить на модерацию» — не клиенту (у клиента это главная кнопка):
  // владельцу заказа и администратору на неотправленном; «Вернуть … на доработку» — администратору и импортеру,
  // который ведёт отправленный заказ, пока ни один код не ушёл логистике; «Отказаться от заказа» — импортеру, принявшему
  // чужой заказ, — и пока тот на доработке (только просмотр: других пунктов нет). Файл обрабатывается — меню нет.
  const morePhoto = !client && !readOnly && !pastPrep && Boolean(result?.hasSource && result.photoKinds), moreCheck = !readOnly && !checkedClean && (!checkPrimary || codeStep)
  const moreSubmit = !client && !pastPrep && Boolean(result && !result.sent && (result.createdBy === user.id || isAdmin(user)))
  const moreCopy = staffDone && pastPrep && !readOnly
  const moreReturn = Boolean(result?.sent) && (importer && leads || isAdmin(user)) && shippedRows.size === 0
  // С отметкой «Коды нанесены» сервер заказ не вернёт (409) — пункт недоступен, с причиной.
  const anyApplied = Boolean(result?.rows.some((row) => row.applied))
  const ownOrder = result?.createdBy === user.id
  const moreRelease = importer && result !== null && result.importerId === user.id && result.createdBy !== user.id
  const moreAny = !processing && (morePhoto || moreCheck || moreSubmit || moreCopy || moreReturn || moreRelease)
  // Статусы строк ставят администратор и импортер, который ведёт заказ (свой — и до отправки); права проверяет сервер,
  // здесь — только показ. «Отправить на получение маркировки» — пока есть строка без кодов и не отклонённая (строку, открытую
  // владельцу для правки, он ещё не отправил — не в счёт). Они же отвечают на просьбы владельца изменить и добавить строки.
  const stageable = !client && !readOnly && user.role !== 'moderator' && Boolean(result && (result.sent || result.createdBy === user.id))
  const sendable = stageable && Boolean(result?.rows.some((row) => row.stage !== 'received' && row.stage !== 'rejected' && row.edit !== 'open'))
  // Правка строки с кодами или отклонённой в «Операциях»: владелец отправленного заказа просит (owner), сотрудник отвечает или меняет сам (staff);
  // editBlock — почему попросить или изменить нельзя.
  const editBy = asker ? 'owner' : stageable ? 'staff' : undefined
  // Отметку «Коды нанесены» снимает владелец кодов: сотруднику сервер строку с ней не откроет (409).
  const editBlock = (row: MarkingRow) => shippedRows.has(row.sourceRow) || (result?.codePath[row.sourceRow]?.shipped ?? 0) > 0 ? SHIPPED
    : !row.applied ? undefined : asker ? 'Сначала снимите отметку „Коды нанесены“' : 'Коды строки нанесены: сначала отметку нужно снять'
  const rowsAsked = result?.rowsAsked ?? 0
  // Импортёр: его коды и накладные клиенту — только у заказа с кодами. Кодов у него нет — на странице ничего не меняется.
  const needMine = importer && hasMarks
  useEffect(() => {
    if (!needMine) return
    loadMine()
    return () => { mineRun.current++ }
  }, [needMine, loadMine])
  // Накладные клиенту импортёр видит и отзывает в заказе, который создал сам, и в заказе, который ведёт другой импортёр-автор
  // (его заказ передали другому импортёру — свои накладные остались за ним). Заказ клиента он лишь обрабатывает: там — нет.
  const holds = (ownOrder || result?.importerId != null && result.importerId === result.createdBy) && mine !== null && mine.rows.size > 0
  // Вкладка «Передачи» — владельцу заказа с кодами (или тому, кто действует за него), логисту (его передачи с этим заказом) и импортёру, у которого есть коды
  // своего заказа (его накладные клиенту).
  const transfersTab = owner && hasMarks || cargo || holds
  // Вкладки «Вопросы» нет логисту и пока файл обрабатывается: на вопросы ещё отвечает ИИ.
  const asksTab = !cargo && !processing
  // Вкладки больше нет (статус строк сменили — маркировки закрылись) — «Вопросы»; нет и её — «Строка».
  const wanted = panelTab === 'transfers' && !transfersTab ? 'ask' : panelTab
  const panel = wanted === 'ask' && !asksTab ? 'row' : wanted
  // Накладные заказа видят его владелец и администратор (у него, если он не действует за клиента, вкладки нет — только полосы в таблице и статусы строк).
  const withBills = (owner || admin) && hasMarks
  const needTransfers = cargo || withBills
  useEffect(() => {
    if (!needTransfers) return
    loadTransfers()
    return () => { transfersRun.current++ }
  }, [needTransfers, loadTransfers])
  // Для карточек передач логиста: место строки в таблице (sourceRow → индекс).
  const rowIndex = useMemo(() => new Map(result?.rows.map((row, index) => [row.sourceRow, index])), [result])
  // Открытые отказы логистики по строкам — статус строки (владельцу и администратору) и «Отправить снова» в карточке
  // передачи (владельцу).
  const rejects = useMemo(() => withBills && transfers && result ? pendingRejects(transfers, result) : null, [withBills, transfers, result])
  // Группы строк по накладным — весь заказ, без фильтров; ни одной накладной — групп нет.
  const bills = useMemo(() => {
    const groups = withBills && transfers && result ? waybillGroups(result, transfers, rejects) : []
    return groups.some((group) => group.shipment) ? groups : []
  }, [withBills, transfers, result, rejects])
  const byBill = order === 'waybills' && bills.length > 0
  // Логист: строки заказа, ждущие его приёмки (позиция его передачи в состоянии sent).
  const waiting = useMemo(() => new Set(cargo && transfers ? transfers.flatMap((shipment) => shipment.items.flatMap((item) => itemState(item, shipment).status === 'sent' ? [item.sourceRow] : [])) : []), [cargo, transfers])
  // Есть хоть одна — импортёру не отправить ничего (сервер ответит 409).
  const orderWaits = waiting.size > 0
  // Логист: сколько кодов строки он принял — по всем накладным с ней.
  const takenCodes = useMemo(() => {
    const taken = new Map<number, number>()
    if (cargo && transfers) for (const shipment of transfers) for (const item of shipment.items) {
      if (itemState(item, shipment).status === 'accepted') taken.set(item.sourceRow, (taken.get(item.sourceRow) ?? 0) + item.count - (item.missing ?? 0))
    }
    return taken
  }, [cargo, transfers])
  // Владелец: накладная, где строка ждёт приёмки, — «Убрать из накладной»; таких несколько — самая новая (передачи — новые сверху).
  const recallBills = useMemo(() => {
    const bills = new Map<number, Shipment>()
    if (owner && transfers) for (const shipment of transfers) for (const item of shipment.items) {
      if (itemState(item, shipment).status === 'sent' && !bills.has(item.sourceRow)) bills.set(item.sourceRow, shipment)
    }
    return bills
  }, [owner, transfers])
  // Решение (пункт вкладки «Вопросы») открыто сейчас — в нём активная ячейка: подсветка во вкладке.
  const on = (item: PanelItem) => Boolean(active && item.groups.some((group) => group.field === active.key && group.indexes.includes(active.index)))
  // Решений полей сайта (без «Нет в правиле») — для «Ответить на N».
  const siteN = cards.reduce((n, card) => card.kind === 'rule' ? n : n + card.items.length, 0)
  // Почему пункт меню «⋯» недоступен: идёт оценка по фото или разбор листа (таблицы нет).
  const busyReason = estimating ? 'идёт оценка по фото' : naming ? 'ставим наименования' : parsing ? 'идёт разбор листа' : ''
  const askFirst = 'сначала ответьте на вопросы сайта'
  // Почему «Отправить на модерацию» в меню недоступна: условие готовности то же, что у главной кнопки клиента (submitReady).
  const submitReason = parsing ? busyReason : siteAskCount > 0 ? askFirst : remarks.length > 0 ? 'сначала разберите замечания' : !checkedClean ? 'сначала проверьте таблицу' : ''
  const groups = useMemo(() => result ? groupRemarks(result, remarks) : [], [result, remarks])
  const hinted = acceptable(groups)
  // Заказ с кодами, а в панели пусто (ни вопросов, ни замечаний) — она свёрнута сама, пока её не открыли: место — таблице.
  // Логисту (панель — его передачи) — как выбрано.
  const sideOff = sideHidden || pastPrep && !cargo && !sideOpened && decisionsLeft === 0 && remarks.length === 0
  // Показанная панель не схлопывается под руками, когда отвечают на последний вопрос или разбирают последнее замечание.
  useEffect(() => { if (result && !sideOff) setSideOpened(true) }, [result, sideOff])
  // Число строк вкладки фильтра.
  const rowsIn = (by: RowFilter) => stats?.rows[by] ?? 0
  const rowChip = ROW_CHIPS.find((chip) => chip.value === filter) ?? ROW_CHIPS[0]
  const remarkRowCount = rowsIn('remark')

  const editRow = result && editing ? result.rows[editing.index] : undefined
  const editField = result && editing ? result.fields.find((field) => field.key === editing.key) : undefined
  const editCellValue = editRow && editing ? editRow.cells[editing.key] : undefined
  const filterInfo = result && filterField ? result.fields.find((field) => field.key === filterField) : undefined
  // Активная ячейка (вкладка «Строка»): открытая, иначе последняя открывавшаяся.
  const current = editing ?? active
  const activeRow = result && current ? result.rows[current.index] : undefined
  // Что осталось сделать в строке активной ячейки (вкладка «Строка»).
  const todos = result && current ? rowTodos(result, current.index, remarks, (field) => SHORT_TITLES[field.key] ?? field.title) : []
  // Видимые строки и их позиции (описание — у выделения ниже); здесь — потому что от них зависят галочки строк.
  const visible = (row: MarkingRow, by: RowFilter) => result !== null && fitsRows(result, row, by, remarkRows) && colFilters.every((item) => matchesColumnFilter(row, item))
  const matched = useMemo(() => result ? result.rows.flatMap((row, index) => fitsRows(result, row, filter, remarkRows) && colFilters.every((item) => matchesColumnFilter(row, item)) ? [index] : []) : [], [result, filter, colFilters, remarkRows])
  // Строки свёрнутых накладных: на экране их нет, как скрытых фильтром.
  const folded = useMemo(() => new Set(byBill ? bills.flatMap((bill) => closed.has(bill.id) ? bill.indexes : []) : []), [byBill, bills, closed])
  // Линии таблицы сверху вниз: полоса накладной и её строки; накладная без подходящих фильтрам строк не рисуется.
  const lines = useMemo((): Line[] => {
    if (!byBill) return matched
    const fits = new Set(matched)
    return bills.flatMap((bill): Line[] => {
      const own = bill.indexes.filter((index) => fits.has(index))
      return own.length === 0 ? [] : [bill, ...own.filter((index) => !folded.has(index))]
    })
  }, [byBill, bills, matched, folded])
  const shown = useMemo(() => lines.filter((line) => typeof line === 'number'), [lines])
  const shownPos = useMemo(() => new Map(lines.flatMap((line, pos): [number, number][] => typeof line === 'number' ? [[line, pos]] : [])), [lines])
  // Позиции полос накладных среди линий.
  const bandPos = useMemo(() => lines.flatMap((line, pos) => typeof line === 'number' ? [] : [pos]), [lines])
  // Отмеченные галочками видимые строки (индексы в result.rows): спрятанные фильтром не считаются и не удаляются.
  const pickedIndexes = result ? shown.filter((index) => picked.has(result.rows[index].sourceRow)) : []
  // Они же номерами строк файла — для статуса строк.
  const pickedRows = () => result ? pickedIndexes.map((index) => result.rows[index].sourceRow) : []
  const allPicked = shown.length > 0 && pickedIndexes.length === shown.length
  // Галочки в «№» — пока заказ правят и, у заказа с доступными кодами, в режиме только чтения (скачать, нанести, отправить).
  const pickable = !readOnly || coded.some((index) => codesOpen(result!.rows[index]))
  // Выбранные строки с кодами; из них — ещё не нанесённые («Нанести») и нанесённые с неотправленным остатком («Отправить», left).
  const pickedMarked = result ? pickedIndexes.filter((index) => (result.rows[index].marks ?? 0) > 0) : []
  const pickedToApply = result ? pickedMarked.filter((index) => !result.rows[index].applied && left(result.rows[index]) > 0) : []
  const pickedToSend = result ? pickedMarked.filter((index) => result.rows[index].applied && left(result.rows[index]) > 0) : []
  // Статус выбранных строк: сколько кодов сотрётся и чем это кончится; коды хоть одной строки уже у логистики или отмечены
  // «Коды нанесены» — не сменить (stageBlock — почему).
  const pickedCodes = result ? pickedMarked.reduce((sum, index) => sum + (result.rows[index].marks ?? 0), 0) : 0
  const eraseNote = 'Коды сотрутся, новая выдача даст другие.'
  // Открытый клиенту заказ сервер закроет, только если кодов в нём не останется вовсе: стираются коды всех строк, где они есть. Окно
  // причины у «Отклонена…» об этом не говорит.
  const closeNote = result?.marksOpenedAt && pickedMarked.length === coded.length ? ` Других кодов в заказе нет: он закроется для ${viewer === WHO.author ? 'автора заказа' : viewer.gen}, пока у каждой строки снова не будет маркировки или отказа.` : ''
  const pickedShipped = result !== null && pickedIndexes.some((index) => shippedRows.has(result.rows[index].sourceRow))
  const stageBlock = pickedShipped ? SHIPPED : result && pickedMarked.some((index) => result.rows[index].applied) ? APPLIED : ''
  // Строка с кодами закрыта: среди выбранных есть такая — «Удалить» недоступна; есть в заказе — лист не сменить.
  const pickedLocked = result ? pickedIndexes.map((index) => result.rows[index]).find((row) => row.locked) : undefined
  const sheetLock = result?.rows.some((row) => row.locked) ? `Коды уже выданы: лист не сменить. ${unlockHow}` : undefined
  // Логист: выбранные строки, у которых есть его коды, ещё не отправленные импортёру.
  const pickedToImporter = result && cargo ? pickedMarked.filter((index) => (atCargo.get(result.rows[index].sourceRow) ?? 0) > 0) : []
  // Строки отмечены (selecting) — шапка про них, а не про весь заказ: «Выбрано: N строк» с крестиком, «Статус» и «Удалить», а
  // «Скачать коды», «Нанести коды» и «Отправить» — только с отмеченными строками (владельцу заказа — и когда ход с кодами не
  // его: как кнопки в строках; логисту — «Отправить импортёру»). Главной кнопки этапа тогда нет: она про весь заказ, а рядом с
  // «Выбрано» читалась бы как «для отмеченных». Ничего не отмечено — кнопки про все строки. Отдельной панели «Выбрано N» внизу
  // экрана (она повторяла кнопки шапки) с 2026-12-25 нет. Отмеченные строки, спрятанные фильтром или свёрнутой накладной
  // (pickedHidden), в действия не идут, но шапка и с ними одними остаётся «про отмеченные»: иначе те же кнопки молча стали бы
  // кнопками всего заказа.
  const pickedHidden = result ? result.rows.reduce((count, row) => count + (picked.has(row.sourceRow) ? 1 : 0), 0) - pickedIndexes.length : 0
  const selecting = pickable && pickedIndexes.length + pickedHidden > 0
  const codedNow = (selecting ? pickedMarked : pastPrep ? coded : []).filter((index) => codesOpen(result!.rows[index]))
  const applyNow = selecting ? (owner ? pickedToApply : []) : codeStep ? toApply : []
  const sendNow = selecting ? (owner ? pickedToSend : []) : codeStep ? toSend : []
  const cargoNow = selecting ? pickedToImporter : cargoReady
  // Логист: передачи и склад пришли (ready), ещё нет (loading) или загрузка упала (error) — от них статус строки.
  const cargoData = !cargo ? 'ready' : transfersError || stockState === 'error' ? 'error' : transfers === null || stockState === 'loading' ? 'loading' : 'ready'

  // Вопросы по столбцам (бейджи в заголовках).
  const askIn = stats?.askIn ?? new Map<string, number>()

  // Строки на экране (shown, индексы в result.rows, сверху вниз: по фильтрам строк и столбца — matched — без свёрнутых
  // накладных) и их позиции (shownPos: индекс → позиция среди линий); выделение — только по видимым (sel: строка ушла из фильтра после ответа или отмены — в выделении её нет;
  // кроме выделенного переключателем в окошке — withHidden);
  // выделенные строки; ячейка с tabIndex 0 (roving tabindex). visible, shown и shownPos — выше.
  const selIndexes = selection ? selection.withHidden ? selection.indexes : selection.indexes.filter((index) => shownPos.has(index)) : []
  const sel: Selection | null = selection && selIndexes.length > 0 ? { ...selection, indexes: selIndexes } : null
  const selected = new Set(sel?.indexes)
  const multi = (sel?.indexes.length ?? 0) > 1
  // Несколько ячеек выделено в таблице или решением — открытие окошка их не меняет; оставшиеся от переключателя в
  // окошке (withHidden) — снова «Эта ячейка».
  const ownMulti = multi && !sel?.withHidden

  // Выделено несколько ячеек столбца окошка — выбор значения в окошке заполняет их все. В поле правила заполнятся только
  // вопросы (fillCount — сколько ячеек реально заполнится).
  const selField = result && sel ? result.fields.find((field) => field.key === sel.key) : undefined
  const selCells = result && sel ? sel.indexes.flatMap((index) => result.rows[index].cells[sel.key] ?? []) : []
  const selAsks = selCells.filter((cell) => cell.status === 'ask').length
  const fillCount = !selField?.rule ? selCells.length
    : result && sel && editing ? sel.indexes.filter((index) => ruleFillable(result, index, sel.key, editing)).length : selAsks
  const fillMany = multi && Boolean(sel && editing && sel.key === editing.key)
  // Переключатель внизу окошка: эта ячейка (по умолчанию), с таким текстом, весь столбец; повторы не показываем. У поля
  // правила текста из файла нет — вместо него строки, которым подходит тот же ответ (sameByRule).
  // Выбранный — тот, чей набор строк точно совпадает с выделением в столбце окошка.
  const whereRule = Boolean(editing && result?.fields.some((field) => field.key === editing.key && field.rule))
  const ruleSame = whereRule && result && editing ? sameByRule(asksOf(result), editing) : null
  // Строка, вопросы которой не в счёт (сотрудник правит строку владельца), — ответ только в неё.
  const whereOne = !result || !editing || !editRow || askless(result)(editRow)
  const whereSame = whereOne ? [] : whereRule ? ruleSame?.indexes ?? [] : sameIndexes(asksOf(result), editing)
  const whereAll = !whereOne ? asksOf(result).rows.flatMap((row, index) => row.cells[editing.key] ? [index] : []) : []
  const where = editing ? [
    { value: 'one', label: whereRule ? 'Эта строка' : 'Эта ячейка', indexes: [editing.index] },
    ...whereSame.length > 1 ? [{ value: 'same', label: `${ruleSame?.label ?? 'С таким текстом'} · ${whereSame.length}`, indexes: whereSame }] : [],
    ...whereAll.length > Math.max(whereSame.length, 1) ? [{ value: 'all', label: `${whereRule ? 'Все строки' : 'Весь столбец'} · ${whereAll.length}`, indexes: whereAll }] : [],
  ] : []
  const whereOn = where.find((item) => sel?.key === editing?.key && item.indexes.length === sel?.indexes.length && item.indexes.every((index) => selected.has(index)))?.value ?? ''
  // Сколько заполнит выбор: выделение не из переключателя или (поле правила) часть его строк останется как есть.
  const showCount = fillMany && (!whereOn || (whereRule && fillCount < (sel?.indexes.length ?? 0)))
  function pickWhere(value: string) {
    const to = where.find((item) => item.value === value)
    if (to && editing) setSelection({ key: editing.key, indexes: to.indexes, anchor: editing.index, withHidden: true })
  }
  // Видимые столбцы (поля): «С вопросами» — только набор askFields. gaps — перед столбцом скрыты другие (двойная линия).
  // Массивы — useMemo: строки таблицы (memo) получают их как пропсы, правка ячейки их не меняет (result.fields тот же).
  const allFields = result?.fields
  const fields = useMemo(() => allFields ? allFields.filter((field) => cols === 'all' || askFields.includes(field.key)) : [], [allFields, cols, askFields])
  const fieldKeys = useMemo(() => new Set(fields.map((field) => field.key)), [fields])
  // Вопросы в скрытых столбцах: набор askFields от ответов не меняется, а пересчёт (правило, количества) может дать новые.
  const hiddenAsks = [...askIn].reduce((sum, [key, count]) => fieldKeys.has(key) ? sum : sum + count, 0)
  const gaps = useMemo(() => new Set(allFields ? fields.filter((field, i) => i > 0 && allFields.indexOf(field) > allFields.indexOf(fields[i - 1]) + 1).map((field) => field.key) : []), [allFields, fields])
  const tabCell = result ? tabStop(result, fields, shownPos, active) : ''
  // Видимые строки с ячейкой поля key — по ним идут стрелки, Shift и Ctrl+Пробел.
  const visibleIn = (key: string) => shown.filter((index) => result?.rows[index].cells[key])
  // Выделение в столбце key от якоря from до строки to по видимым строкам; якоря среди них нет — одна to.
  function span(key: string, from: number, to: number): Selection {
    const rows = visibleIn(key)
    const a = rows.indexOf(from), b = rows.indexOf(to)
    if (a < 0 || b < 0) return single({ index: to, key })
    return { key, indexes: rows.slice(Math.min(a, b), Math.max(a, b) + 1), anchor: from }
  }

  // Другой фильтр строк — выделение сжимается до активной ячейки (она скрыта — снимается): скрытые строки не остаются выделенными.
  function pickFilter(next: RowFilter) {
    setFilter(next)
    const row = active && result ? result.rows[active.index] : undefined
    setSelection(active && row && visible(row, next) ? single(active) : null)
  }

  // «С вопросами»: активная ячейка, выделение, окошко ячейки или фильтра в скрытом столбце снимаются — их ячеек больше
  // нет на экране.
  function pickCols(next: 'ask' | 'all') {
    setCols(next)
    if (next === 'all') return
    const hidden = (key?: string | null) => Boolean(key) && !askFields.includes(key as string)
    if (hidden(active?.key)) setActive(null)
    if (hidden(selection?.key)) setSelection(null)
    if (hidden(editing?.key)) setEditing(null)
    if (hidden(filterField)) setFilterField(null)
  }

  // Снять фильтры столбцов (field — только фильтр этого столбца, крестик его чипа): выделенными остаются только строки,
  // которые были видны, — скрытые ими выделенные строки не всплывают выделенными. Возвращает оставшиеся фильтры.
  function clearColFilter(field?: string) {
    if (selection && sel?.indexes.length !== selection.indexes.length) setSelection(sel)
    const left = field === undefined ? NO_FILTERS : colFilters.filter((item) => item.field !== field)
    setColFilters(left.length > 0 ? left : NO_FILTERS)
    return left
  }

  // Крестик чипа: после перерисовки фокус — на активную ячейку (скрыта фильтром строк, оставшимися фильтрами столбцов
  // или в свёрнутой накладной — не трогаем: переход к скрытой ячейке снял бы и их).
  function dropColFilter(field?: string) {
    const left = clearColFilter(field)
    const row = active && result ? result.rows[active.index] : undefined
    if (active && row && result && fitsRows(result, row, filter, remarkRows) && left.every((item) => matchesColumnFilter(row, item)) && !folded.has(active.index)) setTarget({ ...active, move: true })
  }

  // «Снять фильтр» в нижней строке: все фильтры столбцов и фильтр строк. Снят фильтр строк — выделение сжимается до активной
  // ячейки (без фильтров она видна, даже если выпала из прежних после ответа) и фокус переходит на неё.
  function dropFilters() {
    if (filter === 'all') { dropColFilter(); return }
    setColFilters(NO_FILTERS); setFilter('all')
    const on = active && result?.rows[active.index] ? active : null
    setSelection(on ? single(on) : null)
    if (on && !folded.has(on.index)) setTarget({ ...on, move: true })
  }

  // Подпись чипа фильтра столбца (и подсказка с полным текстом).
  const chipText = (item: ColFilter) => filterLabel(SHORT_TITLES[item.field] ?? result?.fields.find((field) => field.key === item.field)?.title ?? item.field, item)

  // Фильтры окошек на остальных столбцах (не field): с ними складывается фильтр столбца field. Фильтр решения не в счёт —
  // фильтр окошка его заменяет.
  const otherFilters = (field: string) => colFilters.filter((item) => item.manual && item.field !== field)
  // Строки (индексы в result.rows), видимые по фильтру строк и фильтрам остальных столбцов: по ним окошко фильтра
  // столбца field строит список значений и считает «Показать N», как в Excel.
  const filterRows = (table: MarkingFile, field: string) => {
    const others = otherFilters(field)
    return table.rows.flatMap((row, index) => fitsRows(table, row, filter, remarkRows) && others.every((item) => matchesColumnFilter(row, item)) ? [index] : [])
  }

  // «Показать N и выделить» в окошке фильтра: фильтр столбца — вместе с фильтрами окошек на других столбцах (прежний
  // фильтр этого столбца и фильтр решения заменяются); выделены подходящие видимые вопросы столбца (вопросов среди них
  // нет — все подходящие видимые ячейки), активная — первая, прокрутка к ней, окошко ячейки не открывается. Фильтр строк
  // остаётся. Фильтр без условий (все значения, без «только вопросы» и поиска) не ставится, прежний фильтр этого столбца
  // снимается: иначе он прятал бы строки без ячейки поля.
  function applyColFilter(next: ColFilter) {
    setFilterField(null)
    if (!result) return
    const rows = filterRows(result, next.field).filter((index) => matchesColumnFilter(result.rows[index], next))
    const asks = rows.filter((index) => result.rows[index].cells[next.field]?.status === 'ask')
    const chosen = asks.length > 0 ? asks : rows
    if (chosen.length === 0) return
    const others = otherFilters(next.field)
    setColFilters(next.values || next.contains || next.asksOnly ? [...others, next] : others); setEditing(null)
    setTarget({ index: chosen[0], key: next.field, move: true, select: { key: next.field, indexes: chosen, anchor: chosen[0] } })
  }

  // «Отмена» в окошке фильтра — фокус обратно на кнопку заголовка (Esc и щелчок мимо закрывают сам Popover).
  function cancelColFilter() {
    setFilterField(null)
    filterAnchor.current?.focus()
  }

  // Щелчок по ячейке: Shift — диапазон от якоря по видимым строкам столбца, Ctrl/⌘ — добавить или убрать ячейку (в другом
  // столбце — выделение заново), окошко они не открывают; обычный — ячейка активная и выделена одна, по уже активной —
  // открыть окошко (открыто — закрыть), выделение остаётся. Двойной щелчок — это два щелчка: выделить и открыть.
  function clickCell(event: MouseEvent<HTMLButtonElement>, at: { index: number; key: string }) {
    anchor.current = event.currentTarget
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      setEditing(null); setActive(at)
      if (sel?.key !== at.key) setSelection(single(at))
      else if (event.shiftKey) setSelection(span(at.key, sel.anchor, at.index))
      else {
        const indexes = sel.indexes.includes(at.index) ? sel.indexes.filter((index) => index !== at.index) : [...sel.indexes, at.index].sort((a, b) => a - b)
        setSelection(indexes.length > 0 ? { key: at.key, indexes, anchor: at.index } : single(at))
      }
      return
    }
    if (active?.index === at.index && active.key === at.key) {
      const open = editing?.index === at.index && editing.key === at.key
      if (!open && !ownMulti) setSelection(single(at))
      setEditing(open ? null : at)
      return
    }
    setActive(at); setSelection(single(at))
  }

  // Щелчок мимо — по пустому месту страницы: активная ячейка и выделение снимаются. Не считаются ячейка, кнопки, поля и
  // ссылки, боковая панель (она показывает активную строку) и окна. Окошки рисуются вне страницы, но их щелчки React
  // поднимает сюда — их отсекает contains.
  function clickAway(event: MouseEvent<HTMLElement>) {
    const { target } = event
    if ((!active && !selection) || !(target instanceof Element) || !event.currentTarget.contains(target)) return
    if (target.closest('button, a, input, select, textarea, label, .mk-side, .modal-backdrop') || target.closest('td')?.querySelector('.mk-cell')) return
    setActive(null); setEditing(null); setSelection(null)
  }

  // Окошко ячейки с клавиатуры (Enter, F2, печатный символ — query: с него начинается поиск или текст поля).
  function openCell(at: { index: number; key: string }, query?: string) {
    const button = wrapRef.current?.querySelector<HTMLElement>(`[data-cell="${at.index}|${at.key}"]`)
    if (!button) return
    anchor.current = button
    setActive(at)
    if (!ownMulti) setSelection(single(at))
    setEditing({ ...at, query })
  }

  // Ячейка, от которой идут клавиши таблицы, копирование и вставка: активная; она скрыта фильтром — ячейка с фокусом (её
  // дал tabStop). Фокус не на ячейке (поле окошка, кнопка шапки) — null.
  function cellAt(target: EventTarget): { index: number; key: string } | null {
    const own = target instanceof Element ? target.closest<HTMLElement>('.mk-cell') : null
    if (!own) return null
    const [ownIndex, ownKey] = (own.dataset.cell ?? '').split('|')
    return active && shownPos.has(active.index) && fieldKeys.has(active.key) ? { index: active.index, key: active.key } : { index: Number(ownIndex), key: ownKey }
  }

  // Ctrl+C на ячейке: значения выделенных видимых ячеек её столбца (не выделено — её одной) столбиком сверху вниз, как на
  // экране, — так они вставятся и в Excel. Выделен текст страницы — обычное копирование браузера.
  function tableCopy(event: ClipboardEvent<HTMLDivElement>) {
    const at = cellAt(event.target)
    if (!result || !at || window.getSelection()?.toString()) return
    const indexes = sel?.key === at.key ? sel.indexes.filter((index) => shownPos.has(index)).sort((a, b) => shownPos.get(a)! - shownPos.get(b)!) : [at.index]
    event.clipboardData.setData('text/plain', indexes.map((index) => (result.rows[index].cells[at.key]?.value ?? '').replace(/\s*[\r\n\t]+\s*/g, ' ')).join('\n'))
    event.preventDefault()
  }

  // Ctrl+V на ячейке — как ответ, набранный в окошке: одно значение — во все выделенные ячейки столбца, несколько (столбик
  // из программы или Excel) — вниз от первой выделенной по видимым строкам (pasteTargets). В столбец со списком — только
  // значения списка сайта: хоть одного нет — не вставляется ничего. Заказ только для чтения не меняется; вставка, задевшая
  // закрытую строку (коды, модерация), не выполняется целиком — ошибка с номером строки (change). Вся вставка — одна
  // запись истории. Тост — когда заполнено больше одной ячейки или не всё поместилось.
  function tablePaste(event: ClipboardEvent<HTMLDivElement>) {
    const at = cellAt(event.target)
    const current = latest.current
    if (!current || parsing || !at) return
    event.preventDefault()
    const field = current.fields.find((item) => item.key === at.key)
    const values = clipboardValues(event.clipboardData.getData('text/plain'))
    if (readOnly || !field || values.length === 0) return
    setError('')
    const { cells, extra } = pasteTargets(values, sel?.key === at.key ? sel.indexes : [at.index], visibleIn(at.key))
    if (field.options) {
      for (const [index, value] of cells) {
        const option = optionOf(field, value)
        if (option === undefined) { setError(`Не вставлено: значения «${value}» нет в списке поля «${field.title}»`); return }
        cells.set(index, option)
      }
    }
    // Одно значение в несколько ячеек поля правила — как заполнение из окошка (fillRule: активная и вопросы, посчитанное
    // правилом не затирается). Остальное — каждое значение в свою ячейку, как правка в окошке (editCell).
    const [first = ''] = cells.values()
    const { result: next, filled } = field.rule && values.length === 1
      ? fillRule(current, [...cells.keys()], at, () => first)
      : pasteCells(current, at.key, cells, (row, key, text) => ruleEdit(current.rule, row, key, text))
    if (filled === 0 || !change(next)) return
    if (filled > 1 || extra > 0) setToast({ id: Date.now(), filled, extra })
  }

  // Клавиши таблицы (фокус на ячейке; клавиши из окошка сюда не доходят — оно рисуется вне обёртки): ↑/↓ — соседняя
  // видимая строка (Shift — выделение от якоря), ←/→ — соседний столбец. Ctrl+Пробел — весь столбец по видимым строкам;
  // Enter, F2 — окошко; печатный символ — окошко с ним в поиске;
  // Esc (окошко закрыто) — выделение до активной; Delete —
  // очистить одну выделенную. Всё — от активной ячейки; она скрыта фильтром — от ячейки с фокусом (её дал tabStop).
  function tableKey(event: KeyboardEvent<HTMLDivElement>) {
    const at = cellAt(event.target)
    if (!result || parsing || !at) return
    const { key } = event
    const mod = event.ctrlKey || event.metaKey || event.altKey
    if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight') {
      const vertical = key === 'ArrowUp' || key === 'ArrowDown'
      if (mod || (event.shiftKey && !vertical)) return
      event.preventDefault()
      const step = key === 'ArrowDown' || key === 'ArrowRight' ? 1 : -1
      const rows = visibleIn(at.key)
      const pos = rows.indexOf(at.index)
      let to: { index: number; key: string } | undefined
      if (vertical) to = rows[pos + step] === undefined ? undefined : { index: rows[pos + step], key: at.key }
      else {
        const row = result.rows[at.index]
        // Только видимые столбцы: скрытые («С вопросами») стрелка перепрыгивает.
        const keys = fields.map((field) => field.key).filter((field) => field === at.key || row.cells[field])
        const next = keys[keys.indexOf(at.key) + step]
        to = next === undefined ? undefined : { index: at.index, key: next }
      }
      if (!to) return
      setSelection(event.shiftKey ? span(at.key, sel?.key === at.key ? sel.anchor : at.index, to.index) : single(to))
      setTarget({ ...to, move: true })
    } else if (key === ' ' && event.ctrlKey) {
      event.preventDefault()
      const rows = visibleIn(at.key)
      if (rows.length > 0) setSelection({ key: at.key, indexes: rows, anchor: at.index })
    } else if (key === ' ') {
      // Пробел — не печатный символ: без этого нативный щелчок кнопки открыл бы список активной ячейки.
      event.preventDefault()
    } else if ((key === 'Enter' || key === 'F2') && !mod) {
      event.preventDefault()
      openCell(at)
    } else if (key.length === 1 && key !== ' ' && !mod) {
      event.preventDefault()
      openCell(at, key)
    } else if (key === 'Escape') {
      if (!editing) setSelection(single(at))
    } else if (key === 'Delete' && !mod && !event.shiftKey) {
      if ((sel?.indexes.length ?? 1) > 1 || !result.rows[at.index]?.cells[at.key]?.value) return
      event.preventDefault()
      // Поле правила пересчитает сервер; поле сайта после очистки снова ждёт ответа (вопрос), а не «правка человека».
      if (result.fields.some((field) => field.key === at.key && field.rule)) editCell(at.index, at.key, '')
      else deleteCell(at.index, at.key)
    }
  }

  // Открыть решение (table — таблица, в которой оно найдено): фильтр столбца на его текст из файла (только вопросы);
  // у поля правила, вопроса количеств и добавленной вручную строки фильтра по тексту нет — прежний снимается, иначе ячейки решения были бы скрыты.
  // Фильтр строк скрывает ячейки решения — «Все». Выделены все ячейки решения, активная — первая, окошко открыто; one —
  // отвечали одной ячейке в строке one: выделена только одна, эта же строка, если она в решении.
  function openGroup(group: AskGroup, table: MarkingFile, one?: number) {
    const first = one !== undefined && group.indexes.includes(one) ? one : group.indexes[0]
    const reason = table.rows[first]?.cells[group.field]?.reason
    const byText = !table.rows[first]?.added && !table.fields.some((field) => field.key === group.field && field.rule) && reason !== 'boxes' && reason !== 'sizes'
    setColFilters(byText ? [{ field: group.field, by: 'source', values: new Set([sourceKey(group.text)]), asksOnly: true, texts: [group.text] }] : NO_FILTERS)
    if (group.indexes.some((index) => !fitsRows(table, table.rows[index], filter, remarkRows))) setFilter('all')
    setTarget({ index: first, key: group.field, select: one === undefined ? { key: group.field, indexes: group.indexes, anchor: first } : undefined })
  }

  // Заполнить выделенные ячейки значением, выбранным в окошке (несколько выделенных) — одна запись истории. Заполнять
  // нечего (всё уже с этим значением, в поле правила нет вопросов) — окошко закрывается. Потом — следующее решение
  // (по порядку вкладки «Вопросы», nextPanelGroup; заполняли не решение — nextGroup от поля активной ячейки), решений
  // нет — фильтр столбца снимается, окошко закрывается.
  function fillSelection(value: string) {
    const current = latest.current
    if (!current || !sel || !value.trim()) return
    const from = editing ?? active
    fillAll(current, selField?.rule && from ? fillRule(current, sel.indexes, from, () => value) : fillRows(current, sel.key, sel.indexes, value))
  }

  function fillAll(current: MarkingFile, { result: next, filled }: { result: MarkingFile; filled: number }) {
    if (!sel) return
    if (filled === 0) { closeEditor(); return }
    const from = editing ?? active
    const asked = askGroups(asksOf(current))
    const was = from ? asked.find((group) => group.field === from.key && group.indexes.includes(from.index)) : undefined
    if (!change(next)) { closeEditor(); return }
    setToast({ id: Date.now(), filled })
    // Окошко закрыть сейчас: следующее решение откроет новое (с подсветкой с чистого листа).
    setEditing(null)
    // Ручной фильтр столбца не трогаем: решение заменило бы его своим.
    if (manualFilter) { closeEditor(); return }
    // Столбец правила без вопросов (правило ещё не применяли) — дальше заполняют соседние столбцы, посторонний вопрос не открываем.
    if (!was && selField?.rule) { closeEditor(); return }
    // Решение — следующее по порядку вкладки (nextPanelGroup); заполняли не решение — nextGroup, как раньше.
    const left = askGroups(asksOf(next))
    const group = (was && nextPanelGroup(panelItems(current, asked), panelItems(next, left), was)) ??
      nextGroup(left, was ?? { key: '', field: from?.key ?? sel.key }, next.fields.map((field) => field.key))
    if (group) openGroup(group, next)
    else { setColFilters(NO_FILTERS); closeEditor() }
  }

  // «Отменить» в тосте: фильтр следующего решения скрыл бы откатанные ячейки — снять его, окошко закрыть.
  function undoFill() {
    setColFilters(NO_FILTERS)
    setEditing(null)
    undo()
  }

  // Ответ из окошка (щелчок по пункту, Enter, цифра, «Сохранить»): только в активную ячейку. Одна выделенная — после
  // вопроса следующий вопрос столбца; выделение в другом столбце — окошко закрывается, выделение остаётся. changed — ячейку править (без правки — не трогаем).
  // Вопрос в поле правила без ручного фильтра — дальше следующее решение по вкладке «Вопросы» (как fillSelection: то же
  // сочетание в следующем поле правила), а не следующий вопрос столбца.
  function answer(value: string, changed: boolean) {
    if (!editing || !editField || !editCellValue) return
    const before = latest.current
    if (changed) editCell(editing.index, editField.key, value)
    if (multi) { closeEditor(); return }
    const after = latest.current
    if (changed && editField.rule && editCellValue.status === 'ask' && !manualFilter && before && after) {
      const asked = askGroups(asksOf(before))
      const was = asked.find((group) => group.field === editing.key && group.indexes.includes(editing.index))
      const group = was && nextPanelGroup(panelItems(before, asked), panelItems(after, askGroups(asksOf(after))), was)
      if (group) { openGroup(group, after, editing.index); return }
    }
    afterAnswer(editing, editCellValue.status === 'ask')
  }

  // ТН ВЭД из строк «размер — код»: одной строке — как записано, нескольким — каждой по её размерам (textFor); открытой,
  // чьи размеры не читаются, — как записано.
  function saveLines(lines: SizeLine[]) {
    if (!result || !editing) return
    const own = result.rows[editing.index], text = linesText(lines)
    if (fillMany && sel) fillAll(result, fillRule(result, sel.indexes, editing, (row) => textFor(row, lines) || (row === own ? text : '')))
    else answer(text, text !== editCellValue?.value || editCellValue.status === 'ask')
  }

  // Обработчики строк — стабильные ссылки: строки (memo) не перерисовываются от каждой перерисовки страницы.
  const onCellClick = useEvent(clickCell)
  const onRowPhoto = useCallback((sourceRow: number) => setPhoto(markingApi.photoUrl(fileId, sourceRow)), [fileId])
  // Фото добавленной строки: после загрузки — превью заново.
  const onRowUpload = useEvent(async (sourceRow: number, photo: File) => {
    if (photo.size > PHOTO_LIMIT) { setError('Фото больше 10 МБ'); return }
    setUploading(sourceRow); setError('')
    try {
      await markingApi.uploadRowPhoto(fileId, sourceRow, photo)
      // По новому фото «Поставить наименования» снова может сработать.
      setNamesTried(false)
      setPhotos(await markingApi.photos(fileId))
      // Новое фото снимает отклонение строки заказа на доработке, а ответ загрузки пустой: статусы строк — с сервера, правки
      // таблицы не трогаем. Не прочиталось — молча: принесёт следующее сохранение.
      const next = await markingApi.file(fileId).catch(() => null), current = latest.current
      const merged = next && current && mergeStages(current, next.rows)
      if (merged && merged !== current) { latest.current = merged; setResult(merged) }
    } catch (reason) { setError(errorMessage(reason)) } finally { setUploading(null) }
  })
  // Правка строки с кодами: просьба владельца (ask, cancel), ответ сотрудника (allow, refuse — с причиной), правка без
  // просьбы (change — снять статус «Получена») и разрешение назад (close — владелец бросил открытую строку). У отклонённой
  // строки кодов нет: стирать нечего, а закрытая правка оставляет её отклонённой.
  const onRowEdit = useEvent(async (sourceRow: number, what: RowEditAction) => {
    if (what === 'refuse') { setRefusing(sourceRow); return }
    const rejected = result?.rows.some((row) => row.sourceRow === sourceRow && row.stage === 'rejected')
    if (what !== 'cancel' && !(await confirm({
      ask: { title: 'Попросить импортёра разрешить изменить строку?', text: rejected ? 'После разрешения исправьте её и отправьте на модерацию.' : 'После разрешения её коды сотрутся, новые выдадут после проверки.', action: 'Попросить' },
      allow: { title: 'Разрешить изменить строку?', text: rejected ? 'Владелец исправит её и отправит на модерацию.' : 'Её коды сотрутся.', action: 'Разрешить', danger: !rejected },
      change: { title: 'Изменить строку?', text: 'Её коды сотрутся, после правки их нужно выдать заново.', action: 'Изменить', danger: true },
      close: { title: 'Закрыть правку строки?', text: `Владелец больше не сможет её менять: строка ${rejected ? 'останется отклонённой' : 'вернётся на модерацию как есть'}.`, action: 'Закрыть правку', danger: true },
    }[what]))) return
    if (what === 'change') void setStage({ rows: [sourceRow], stage: '' })
    else void runOrder(() => what === 'ask' ? markingApi.askRowEdit(fileId, sourceRow) : what === 'cancel' ? markingApi.cancelRowEdit(fileId, sourceRow)
      : what === 'close' ? markingApi.closeRowEdit(fileId, sourceRow) : markingApi.decideRowEdit(fileId, sourceRow, true))
  })
  const onRowMarks = useCallback((index: number, sourceRow: number) => setMarksOf({ index, sourceRow }), [])
  const onRowClient = useCallback(() => { setClientError(''); setClientOpen(true) }, [])
  // Выбран клиент заказа: правка таблицы не нужна, в буфере мог остаться прежний — инструкция по вставке снимается.
  async function changeClient(picked: MarkingClient) {
    setClientBusy(true); setClientError('')
    try {
      await markingApi.setClient(fileId, picked.id)
      if (latest.current) { latest.current = { ...latest.current, clientId: picked.id, clientName: picked.name }; setResult(latest.current) }
      setCopied(null); setClientOpen(false)
      // Клиент может оказаться без входа, а заказ с готовыми маркировками — открыться.
      void syncOpened()
    } catch (reason) { setClientError(errorMessage(reason)) } finally { setClientBusy(false) }
  }
  const onRowPick = useCallback((sourceRow: number) => setPicked((prev) => {
    const next = new Set(prev)
    if (!next.delete(sourceRow)) next.add(sourceRow)
    return next
  }), [])
  // Корзина в строке (index — номер в таблице).
  const onRowDelete = useEvent((index: number, sourceRow: number) => { void deleteRows(new Set([sourceRow]), `Удалить строку ${index + 1}?`) })
  // Ответ на отметку «Коды нанесены» — файл целиком, но поменялась только отметка строк: без сброса show — выбор строк,
  // фильтр, активная ячейка и раскрытые группы остаются (после «Нанести» в той же панели — «Отправить»).
  function adoptApplied(next: MarkingFile) {
    // Пришёл свежий путь кодов — логистика могла тем временем принять или отклонить строки.
    void loadTransfers()
    if (latest.current && rowsMoved(latest.current.rows, next.rows)) dropRowRefs()
    latest.current = next; base.current = next.rows; setResult(next); setSavedAt(next.updatedAt)
  }
  // «Нанести» / «Снять отметку» (владелец заказа): после подтверждения — запрос, ответ сервера — файл целиком (у сотрудника,
  // действующего за клиента, — сначала дослать правки).
  const onRowApply = useEvent(async (index: number, sourceRow: number, applied: boolean) => {
    // Заголовок короткий (в одну строку), под ним — что изменится.
    if (!(await confirm(applied
      ? { title: `Коды строки ${index + 1} нанесены?`, text: 'Отметьте, когда коды наклеены на товар. После этого строку можно отправить.', action: 'Отметить' }
      : { title: `Снять отметку у строки ${index + 1}?`, text: 'Коды строки снова будут считаться ненанесёнными: отправить её не получится, пока не отметите снова.', action: 'Снять отметку' }))) return
    setApplyingRow(sourceRow); setError(''); setEditing(null)
    try { if (await flush()) adoptApplied(await markingApi.setApplied(fileId, sourceRow, applied)) } catch (reason) { setError(errorMessage(reason)) } finally { setApplyingRow(null) }
  })
  const onRowSend = useCallback((index: number, sourceRow: number, count: number) => setSendOf({ items: [{ index, sourceRow, count }] }), [])
  // «Убрать из накладной» (владелец, строка ждёт приёмки; shipment — накладная) и «Вернуть от импортёра» (логист, без
  // shipment): после подтверждения — запрос.
  const onRowRecall = useEvent(async (index: number, sourceRow: number, shipment?: Shipment) => {
    if (!(await confirm(shipment
      ? { title: `Убрать строку из накладной № ${shipment.id}?`, text: 'Коды вернутся на склад.', action: 'Убрать', danger: true }
      : { title: `Вернуть строку ${index + 1} от импортёра?`, text: 'Коды, которые ждут приёмки импортёром, снова будут у вас.', action: 'Вернуть', danger: true }))) return
    await runRecall(sourceRow, () => shipment ? shipmentsApi.recall(shipment.id, [{ fileId, sourceRow }]) : importerShipmentsApi.recall([{ fileId, sourceRow }]))
  })
  // «Отозвать накладную» (владелец, есть ждущие строки): отзываются все ждущие.
  // ponytail: в передачах заказа — только его строки: строки другого заказа в той же накладной (теперь таких не создают) останутся ждать; понадобятся — держать в orderShipments и их.
  async function recallBill(shipment: Shipment) {
    const rows = shipment.items.filter((item) => itemState(item, shipment).status === 'sent')
    if (!(await confirm({ title: `Отозвать накладную № ${shipment.id}?`, action: 'Отозвать', danger: true,
      text: rows.length < shipment.items.length ? 'Коды ждущих строк вернутся на склад. Принятые и отклонённые строки останутся.' : 'Коды вернутся на склад.' }))) return
    await runRecall(`bill${shipment.id}`, () => shipmentsApi.recall(shipment.id, rows.map(({ sourceRow }) => ({ fileId, sourceRow }))))
  }
  // Логист, карточка «Ждёт импортёра» — «Вернуть от импортёра»: коды всех её строк снова у него.
  async function recallSent(rows: CargoStockRow[]) {
    if (!(await confirm({ title: `Вернуть от импортёра строк: ${rows.length}?`, text: 'Коды, которые ждут приёмки импортёром, снова будут у вас.', action: 'Вернуть', danger: true }))) return
    await runRecall('importer', () => importerShipmentsApi.recall(rows.map(({ sourceRow }) => ({ fileId, sourceRow }))))
  }
  // После отзыва и отмены приёмки (и при ошибке: строку могли уже решить — 409) — передачи и заказ (reload: у импортёра — его
  // коды) заново.
  async function runRecall(what: number | string, action: () => Promise<unknown>, reload: () => Promise<void> = reloadOrder) {
    setRecalling(what); setError('')
    try { await action() } catch (reason) { setError(errorMessage(reason)) }
    await reload()
    setRecalling(null)
  }
  // Импортёр: его коды, накладные и путь кодов заново. Из файла — только путь кодов: импортёр может вести заказ, и его
  // несохранённые правки, выбор строк, фильтр и активная ячейка остаются.
  async function reloadMine() {
    const lists = loadMine(), run = mineRun.current
    try {
      const { codePath } = await markingApi.file(fileId)
      if (latest.current && run === mineRun.current) { latest.current = { ...latest.current, codePath }; setResult(latest.current) }
    } catch (reason) { if (run === mineRun.current) setError((was) => was || errorMessage(reason)) }
    await lists
  }
  // «Отозвать накладную» клиенту (импортёр, клиент её ещё не решил) — целиком. Накладная — на клиента: в накладной
  // логиста бывают два его заказа, тогда и клиенту она одна на оба, — коды другого заказа вернутся тоже.
  async function recallMine(shipment: ClientShipment) {
    const others = shipment.codeCount > shipment.items.reduce((sum, item) => sum + item.count, 0)
    if (!(await confirm({ title: `Отозвать накладную № ${shipment.id}?`, action: 'Отозвать', danger: true,
      text: `Коды вернутся к вам, их можно будет передать снова.${others ? ` В накладной есть и другие заказы: вернутся и их коды, всего ${codesText(shipment.codeCount)}.` : ''}` }))) return
    await runRecall(`bill${shipment.id}`, () => clientShipmentsApi.recall(shipment.id), reloadMine)
  }
  // «Нанести»: строки с кодами, ещё не нанесённые, — одним запросом; ответ сервера — файл целиком. what — чья кнопка ждёт
  // ответа: кнопка шапки про отмеченные строки (picked) или про все такие строки заказа (all).
  async function applyRows(indexes: number[], what: 'picked' | 'all') {
    if (!result) return
    const rows = indexes.map((index) => result.rows[index].sourceRow)
    if (!(await confirm({ title: `Коды нанесены у строк: ${rows.length}?`, text: 'Отметьте, когда коды наклеены на товар. После этого строки можно отправить.', action: 'Отметить' }))) return
    setApplyingRow(what); setError(''); setEditing(null)
    try { if (await flush()) adoptApplied(await markingApi.setAppliedRows(fileId, rows, true)) } catch (reason) { setError(errorMessage(reason)) } finally { setApplyingRow(null) }
  }
  // «Отправить» в шапке, когда строки отмечены: нанесённые отмеченные строки с остатком; остальные строки с кодами окно называет.
  function sendPicked() {
    if (!result) return
    setSendOf({
      items: pickedToSend.map((index) => ({ index, sourceRow: result.rows[index].sourceRow, count: left(result.rows[index]) })),
      unapplied: pickedToApply, shipped: pickedMarked.filter((index) => left(result.rows[index]) <= 0),
    })
  }
  // «Отправить снова» в карточке передачи: её строки с открытым отказом — целиком; не нанесённые окно называет. Таких
  // строк нет — undefined, кнопки нет.
  function resendOf(shipment: Shipment): TransferResend | undefined {
    const rows = result?.rows.flatMap((row, index) => rejects?.get(row.sourceRow)?.shipmentId === shipment.id ? [{ row, index }] : []) ?? []
    if (rows.length === 0) return undefined
    const ready = rows.filter(({ row }) => row.applied)
    const unapplied = rows.flatMap(({ row, index }) => row.applied ? [] : [index])
    return { ready: ready.length > 0, onResend: () => setSendOf({
      items: ready.map(({ row, index }) => ({ index, sourceRow: row.sourceRow, count: left(row) })), unapplied,
    }) }
  }
  // Строки отправили логистике (логист — импортёру) — окно закрыть, файл и передачи (у логиста и склад) перечитать
  // (статус и путь кодов строк; выбор снимает show).
  async function rowSent() {
    setSendOf(null); setError('')
    await reloadOrder()
  }
  // Передачи, склад логиста и заказ заново. Заказ без строк логиста сервер не отдаёт — 404: после его же решения
  // (decided — отклонил последнюю свою строку) — в список заказов, иначе — «Файл не найден». Обещание — когда
  // перечитано всё: заказ, передачи и склад. Сначала дослать правки (сотрудник, действующий за клиента): не сохранились — заказ
  // не перечитываем, они бы пропали. Таблицу правили, пока шёл ответ, — в нём правки нет: дослать и перечитать ещё раз.
  async function reloadOrder(decided = false) {
    const lists = Promise.all([loadTransfers(), cargo ? loadStock() : undefined])
    try {
      for (;;) {
        if (!(await flush())) { await lists; return }
        const before = latest.current
        const next = await markingApi.file(fileId)
        if (latest.current === before && !pending.current) { show(next, true); break }
      }
    } catch (reason) {
      if (cargo && (reason as { status?: number }).status === 404) {
        if (decided) { navigate(listPath()); return }
        latest.current = null; setResult(null); setLoadState('notFound')
      } else setError(errorMessage(reason))
    }
    await lists
  }
  // Главная кнопка шага в шапке: все нанесённые строки с остатком — логистике (владелец), все коды логиста — импортёру.
  const sendAll = () => result && setSendOf({ items: (cargo ? cargoReady : toSend).map((index) => {
    const row = result.rows[index]
    return { index, sourceRow: row.sourceRow, count: cargo ? atCargo.get(row.sourceRow) ?? 0 : left(row) }
  }), unapplied: toApply })
  // «Отправить импортёру» в шапке, когда строки отмечены (логист): отмеченные строки с его кодами, ещё не отправленными импортёру, — все такие
  // коды строки; остальные выбранные строки с кодами окно называет: уже отправлены.
  function sendPickedImporter() {
    if (!result) return
    setSendOf({
      items: pickedToImporter.map((index) => ({ index, sourceRow: result.rows[index].sourceRow, count: atCargo.get(result.rows[index].sourceRow) ?? 0 })),
      shipped: pickedMarked.filter((index) => !pickedToImporter.includes(index)),
    })
  }
  // «Отменить приёмку»: принятая строка снова ждёт решения. Можно, пока у логиста все коды строки,
  // принятые по всем накладным: из какой накладной ушли коды, склад не знает, а из-за одной такой строки сервер отклонит запрос.
  const undoable = (shipment: Shipment) => shipment.items.filter((item) => itemState(item, shipment).status === 'accepted'
    && item.count > (item.missing ?? 0) && (atCargo.get(item.sourceRow) ?? 0) >= (takenCodes.get(item.sourceRow) ?? 0))
  async function undoAccept(shipment: Shipment, items: ShipmentItem[]) {
    const one = items.length === 1
    if (!(await confirm({ title: one ? `Отменить приёмку строки ${(rowIndex.get(items[0].sourceRow) ?? items[0].sourceRow - 1) + 1}?` : `Отменить приёмку строк: ${items.length}?`,
      text: `${one ? 'Строка снова будет' : 'Строки снова будут'} ждать вашей приёмки.${items.some((item) => item.missing) ? ' Коды неприехавших коробок остались у клиента: чтобы принять и их, он должен отправить их снова.' : ''}`, action: 'Отменить приёмку', cancel: 'Не отменять' }))) return
    await runRecall(`undo${shipment.id}`, () => shipmentsApi.undo(shipment.id, items.map(({ sourceRow }) => ({ fileId, sourceRow }))))
  }
  // Карточка «Вернул импортёр» — «Отправить снова»: её строки со всеми кодами, которые сейчас у логиста.
  const resendReturned = (rows: CargoStockRow[]) => setSendOf({
    items: rows.map(({ sourceRow, atCargo }) => ({ index: rowIndex.get(sourceRow) ?? sourceRow - 1, sourceRow, count: atCargo })),
  })

  // Галочка «№» в шапке: отметить все видимые строки или снять их (отмеченные спрятанные фильтром не трогаем).
  function pickAllShown() {
    if (!result) return
    const next = new Set(picked)
    for (const index of shown) {
      if (allPicked) next.delete(result.rows[index].sourceRow)
      else next.add(result.rows[index].sourceRow)
    }
    setPicked(next)
  }

  // Удалить строки (drop — номера строк файла) — после подтверждения (title), одной правкой (отмена вернёт и строки, и
  // замечания); удалённые снимаются с отметки. Из замечаний проверки уходят удалённые строки; замечание без оставшихся
  // строк уходит целиком, без строк — остаётся. Статус строки сервер удаляет с ней при сохранении: отмена вернёт
  // строку уже без него — об этом в подтверждении. Строку с кодами не удалить (blockedByCodes). В отправленном заказе (reworking)
  // удаление не отменить: вернуть строку — это добавить её, а на это нужно разрешение. Удалили — true.
  async function deleteRows(drop: ReadonlySet<number>, title: string) {
    if (!result || drop.size === 0) return false
    const staged = result.rows.some((row) => drop.has(row.sourceRow) && Boolean(row.stage))
    // Не отменить и удаление строки с пометками сервера — добавленной (added) или с просьбой либо разрешением правки (edit):
    // вернувшаяся строка для сервера новая, без них (и без загруженного фото). История тогда очищается целиком: в прежних
    // её шагах удалённая строка ещё есть, отмена любого из них вернула бы её.
    const final = reworking || result.rows.some((row) => drop.has(row.sourceRow) && Boolean(row.added || row.edit))
    const text = final ? 'Строка уйдёт из этого заказа, вернуть её будет нельзя. В исходном Excel и на m-ark.asia ничего не изменится.' : staged
      ? 'Строки уйдут из этого заказа вместе со статусами. «Отменить правку» (Ctrl+Z) вернёт сами строки, но без статуса. В исходном Excel и на m-ark.asia ничего не изменится.'
      : 'Строки уйдут из этого заказа. В исходном Excel и на m-ark.asia ничего не изменится. Вернуть их можно кнопкой «Отменить правку» (Ctrl+Z).'
    if (!(await confirm({ title, text, action: 'Удалить', danger: true }))) return false
    const current = latest.current
    if (!current) return false
    const rows = current.rows.filter((row) => !drop.has(row.sourceRow))
    if (rows.length === 0 || rows.length === current.rows.length) return false
    const next = { ...current, rows }
    const remarks = check?.remarks.flatMap((remark) => {
      if (remark.rows.length === 0) return [remark]
      const left = remark.rows.filter((row) => !drop.has(row))
      return left.length === 0 ? [] : [left.length === remark.rows.length ? remark : { ...remark, rows: left }]
    })
    if (!change(next, remarks, !final)) return false
    if (final) history.current = { past: [], future: [] }
    dropRowRefs(); setPicked((prev) => new Set([...prev].filter((row) => !drop.has(row))))
    if (remarks) setCheck((prev) => prev && { ...prev, remarks })
    return true
  }

  // «Удалить» отмеченные видимые строки; удалили — выбор снят целиком.
  async function deletePicked() {
    if (!result) return
    const drop = new Set(pickedIndexes.map((index) => result.rows[index].sourceRow))
    if (await deleteRows(drop, `Удалить строк: ${drop.size}?`)) setPicked(new Set())
  }

  // Свернуть или развернуть накладную (pos — позиция её полосы). Свернули, прокрутив вглубь группы, — полоса остаётся под
  // шапкой, а не уезжает вверх вместе с убранными строками.
  function toggleBill(id: number, pos: number) {
    setClosed((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
    const wrap = wrapRef.current
    if (wrap && view?.rowH) wrap.scrollTop = Math.min(wrap.scrollTop, lineTop(pos, bandPos, view))
  }
  // Tab привёл на полосу, которую под шапкой закрыла следующая, — прокрутить к ней, иначе фокуса не видно.
  function revealBill(pos: number) {
    const wrap = wrapRef.current
    const next = bandPos.find((band) => band > pos)
    if (wrap && view?.rowH && next !== undefined && wrap.scrollTop > lineTop(next, bandPos, view) - view.bandH) wrap.scrollTop = lineTop(pos, bandPos, view)
  }

  // Окно строк (позиции среди линий from…to): до первого замера — первые FIRST_ROWS; обёртка без высоты (jsdom) —
  // все. Активная строка, строка с tabIndex 0 и полосы накладных рисуются всегда (фокус и Tab не теряются, когда их
  // прокрутили из окна; полосе, под которой прокрутили сотню строк, есть что держать под шапкой); пропуски между
  // нарисованными линиями — распорки той же высоты: в пропусках только строки, поэтому высота распорки — по rowH. Полоса
  // выше строки, так что fit по rowH — с запасом.
  // ponytail: в DOM все полосы заказа — их единицы; сотни накладных в заказе — оставлять только полосу над from.
  let from = 0, to = lines.length
  if (!view) to = Math.min(lines.length, FIRST_ROWS)
  else if (view.height > 0 && view.rowH > 0) {
    const fit = Math.ceil(view.height / view.rowH) + 1
    const top = Math.max(0, Math.min(view.first, lines.length - fit))
    from = Math.max(0, top - OVERSCAN)
    to = Math.min(lines.length, top + fit + OVERSCAN)
  }
  const rowH = view?.rowH ?? 0
  const tabAt = tabCell ? tabCell.split('|') : null
  const keep = [active ? shownPos.get(active.index) : undefined, tabAt ? shownPos.get(Number(tabAt[0])) : undefined, ...bandPos]
    .filter((pos): pos is number => pos !== undefined && (pos < from || pos >= to))
  const drawn = [...new Set([...keep, ...Array.from({ length: to - from }, (_, i) => from + i)])].sort((a, b) => a - b)
  // Столбец «Клиент» (клиент заказа, один на все строки) — сотруднику: клиенту и логисту он не нужен.
  const rowClient = client || cargo ? undefined : result?.clientName ?? ''
  // Клиента выбирают, пока сервер разрешает (repository.SetMarkingClient): не указан — всегда, другого — если заказ создал
  // не он сам, маркировки не открыты и коды не отправлены.
  const canPickClient = rowClient !== undefined && !readOnly && result !== null && (result.clientId === null
    || result.createdBy !== result.clientId && !result.marksOpenedAt && Object.keys(result.codePath).length === 0)
  // «№», «Статус», «Операции», «Фото», «Клиент», «Код коробки» и «Коды» (если выданы коды) и поля.
  const colCount = 3 + (hasPhotos ? 1 : 0) + (rowClient !== undefined ? 1 : 0) + (hasMarks ? 2 : 0) + fields.length
  // Корзина в строке недоступна, пока идёт действие, и у единственной строки (весь заказ удаляют в списке заказов).
  const delBusy = submitting || applying || parsing || checking || staging !== null || applyingRow !== null
  const onlyRow = result?.rows.length === 1
  // Накладная во вкладке «Передачи» логиста.
  const cargoCard = (shipment: Shipment) => {
    const items = undoable(shipment)
    return <TransferCard key={shipment.id} inView={shipment.id === billId} shipment={shipment}
      decide={{ busy: recalling, onAccept: () => { setError(''); setAccepting(shipment.id) }, onUndo: items.length > 0 ? () => void undoAccept(shipment, items) : undefined }} />
  }
  // Путь заказа. Подготовка: «Вопросы» у клиента пройдены, когда вопросов нет совсем; у сотрудника — когда нет вопросов сайта:
  // вопросы столбцов правила держат его остановку «По правилу». «Проверку» держат только вопросы сайта (замечания — её
  // подписью). Клиенту дальше «На модерацию» (пройдена, когда заказ отправлен и маркировки получили все строки);
  // сотруднику — «Наименование» (все вписаны) и «По правилу» (наименования есть, правило применено, вопросов
  // правила нет). Вопросов нет, проверка чистая — остановка не кнопка: вела бы в пустой список.
  // После подготовки (pastPrep) — путь кодов: нанесение и отправка, с числом строк; его видят все, кто видит заказ.
  const rowsDone = (done: number) => `${done} из ${coded.length} ${plural(coded.length, 'строки', 'строк', 'строк')}`
  const pathStops: PathItem[] = pastPrep ? [
    { title: 'Подготовка', stop: 'done' }, { title: 'Коды получены', stop: 'done' },
    { title: 'Нанесение', stop: appliedCount === coded.length ? 'done' : 'current', note: rowsDone(appliedCount) },
    { title: direct ? 'Отправка кодов' : 'Отправка логистике', stop: sentCount === coded.length ? 'done' : appliedCount === coded.length ? 'current' : 'ahead', note: rowsDone(sentCount) },
  ] : [
    { title: 'Вопросы', stop: (client ? askList.length : siteAskCount) > 0 ? 'current' : 'done', onClick: askList.length > 0 ? () => pickFilter('ask') : undefined },
    { title: 'Проверка', stop: siteAskCount > 0 ? 'ahead' : checkedClean ? 'done' : 'current', onClick: submitReady ? undefined : () => openSide('remarks'),
      note: checkDone && remarks.length > 0 ? `${remarks.length} ${plural(remarks.length, 'замечание', 'замечания', 'замечаний')}` : undefined },
    ...client ? [{ title: 'На модерацию', stop: marked ? 'done' : submitReady ? 'current' : 'ahead' } as const] : [
      { title: 'Наименование', stop: namesDone && (rulesApplied || submitReady) ? 'done' : submitReady ? 'current' : 'ahead' } as const,
      { title: 'По правилу', stop: namesDone && rulesApplied && ruleAsks === 0 ? 'done' : namesDone && submitReady ? 'current' : 'ahead' } as const,
    ],
  ]
  const spacer = (rows: number) => rows > 0 && rowH > 0 && <tr className="mk-spacer" aria-hidden="true"><td colSpan={colCount} style={{ height: rows * rowH }} /></tr>

  // «Снять выбор» в шапке: плашки больше нет — фокус на галочку шапки таблицы.
  function unpick() {
    unpicked.current = true
    wrapRef.current?.querySelector<HTMLElement>('thead .mk-pick-box')?.focus({ preventScroll: true })
    setPicked(new Set())
  }
  // Сначала срабатывает он (перехват), затем кнопка: одиночный щелчок сбрасывает признак, крестик ставит его снова.
  function guardUnpick(event: MouseEvent) {
    if (event.detail > 1 && unpicked.current) { event.preventDefault(); event.stopPropagation() } else unpicked.current = false
  }
  // Главная кнопка этапа: вопросы сайта — «Ответить»; проверки не было — «Проверить»; проверено и чисто —
  // клиенту «Отправить на модерацию», тому, кто ставит статусы строк (stageable), — «Отправить на получение
  // маркировки» (коды всем строкам, кроме получивших и отклонённых; таких не осталось — кнопки нет: маркировки
  // клиенту сервер открывает сам), а пока остались вопросы правила — «Ответить на N» (без значений правила маркировку не получить). Сотруднику перед
  // этим: пустые наименования — «Поставить наименования» (ИИ по фото) или «Вписать наименование» (к первой
  // пустой ячейке), затем «Заполнить по правилу». Неразобранные замечания — никакой. Все этапы пройдены (staffDone) —
  // перед ней ещё «Скопировать для сайта» (таблица в буфер для вставки на m-ark.asia); пока правки не
  // сохранены (unsaved) — недоступна: столбцы правила пересчитывает сервер, до его ответа в буфер ушли бы устаревшие.
  // Она про весь заказ: пока строки отмечены, её в шапке нет — кроме времени, когда её действие уже идёт (stageBusy): индикатор
  // хода пропадать не должен.
  const stageButton = result && !readOnly && !codeStep && (staffStep === 'photos' ? <Button icon={<CameraIcon />} onClick={() => void estimatePhotos(true)} loading={naming} loadingText="Ставим наименования…" disabled={parsing}>Поставить наименования</Button>
    : staffStep === 'names' ? <Button icon={<EditIcon />} onClick={() => setTarget({ index: emptyNames[0], key: 'name', move: true })} disabled={parsing}>Вписать наименование · {emptyNames.length}</Button>
    : staffStep === 'rules' ? <Button icon={<EditIcon />} onClick={() => void applyRules()} loading={applying} loadingText="Заполняем…" disabled={parsing}>Заполнить по правилу</Button>
    : askList.length > 0 && (siteAskCount > 0 || submitReady && !client) ? <Button className="with-icon" onClick={() => openGroup(cards[0]?.items[0]?.groups[0] ?? askList[0], result)} disabled={parsing}
    aria-keyshortcuts="F8" data-tip="Следующий вопрос — F8, предыдущий — Shift+F8">Ответить на {siteAskCount > 0 ? siteN : decisionsLeft}<ArrowRightIcon size={16} /></Button>
    : checkPrimary ? <Button icon={<ShieldIcon />} onClick={() => void runCheck()} loading={checking} loadingText="Проверяем…" disabled={parsing}>Проверить</Button>
    : submitReady && (client
      ? <Button icon={<ArrowRightIcon />} onClick={() => void submit()} loading={submitting} loadingText="Отправляем…" disabled={parsing}>Отправить на модерацию</Button>
      : sendable && <Button icon={<ArrowRightIcon />} onClick={() => void setStage({ all: true, stage: 'received' })} loading={staging === 'all'} loadingText="Получаем маркировки…"
        disabled={parsing || checking || staging !== null}>Отправить на получение маркировки</Button>))
  // Идёт действие именно этой кнопки (она сама показывает ход); проверка, запущенная из меню «⋯», — не оно.
  const stageBusy = Boolean(stageButton && stageButton.props.loading)
  // Шапка «с кнопкой шага»: за «Скачать коды» идёт кнопка — действия шире, и на экране уже 1300px путь у неё своей строкой
  // (MarkingPage.css). Считается по кнопкам всего заказа и от отметок строк не зависит: иначе шапка меняла бы высоту и таблица
  // уезжала бы из-под курсора на первом же щелчке по галочке.
  const stepHead = pastPrep && Boolean(codeStep || (cargo && cargoReady.length > 0) || stageButton)
  // Кнопки кодов в шапке. Коды — одним файлом Excel (строки, коды которых сервер отдаст, — codesOpen), а главная кнопка — шаг с кодами: «Нанести коды» и
  // «Отправить» (есть что наносить — отправка второстепенной кнопкой; те же шаги называет список заказов); логисту —
  // «Отправить импортёру». Без отмеченных строк — когда подготовка позади, про все строки заказа, шаг — владельцу заказа, когда
  // ход его (codeTurn); пока такой шаг есть, главной кнопки подготовки нет, а «Скопировать для сайта» — в меню «⋯». Строки
  // отмечены — те же кнопки про них (codedNow, applyNow, sendNow, cargoNow). Кнопки без дела нет.
  const codeButtons = result && <>
    {codedNow.length > 0 && <a className="secondary with-icon" href={markingApi.codesUrl(fileId, codedNow.map((index) => result.rows[index].sourceRow))} download><DownloadIcon size={16} />Скачать коды{selecting && ` · ${codedNow.length}`}</a>}
    {sendNow.length > 0 && <Button variant={applyNow.length > 0 ? 'secondary' : 'primary'} icon={<TruckIcon />} onClick={selecting ? sendPicked : sendAll} disabled={parsing}>{importer ? 'Отправить коды' : 'Отправить логистике'} · {sendNow.length}</Button>}
    {applyNow.length > 0 && <Button icon={<BarcodeIcon />} onClick={() => void applyRows(applyNow, selecting ? 'picked' : 'all')} loading={applyingRow === 'picked' || applyingRow === 'all'} loadingText="Отмечаем…" disabled={parsing || applyingRow !== null}>Нанести коды · {applyNow.length}</Button>}
    {cargo && cargoNow.length > 0 && <Button icon={<TruckIcon />} onClick={selecting ? sendPickedImporter : sendAll} disabled={orderWaits} data-tip={orderWaits ? ACCEPT_FIRST : undefined}>Отправить импортёру · {cargoNow.length}</Button>}
  </>

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="marking" onLogout={onLogout} />
    <section className="directory-page mk-page mk-file-page" onClick={clickAway}>
      {/* Шапка файла одной строкой: «Все заказы», название и лист; в центре путь файла; справа отмена и возврат, меню «⋯»
          и главная кнопка этапа. Узко — путь переносится второй строкой. */}
      <header className={stepHead ? 'mk-head mk-head-step' : 'mk-head'}>
        <div className="mk-head-file">
          <BackLink href={listPath()}>Все заказы</BackLink>
          {/* Что это — подписью сверху; название — без расширения Excel (полное имя файла — в подсказке). */}
          <div className="mk-head-title">
            <span className="mk-head-kind">Заказ на маркировку{cargo && result?.clientName && ` · ${result.clientName}`}{user.role === 'supplier' && result?.importerName && ` · импортёр ${result.importerName}`}</span>
            <h1 data-tip={result?.fileName}>{result ? result.fileName.replace(/\.(xlsx|xlsm|xls|csv)$/i, '') : 'Маркировки'}</h1>
          </div>
          {/* Лист — только если есть из чего выбрать и исходный Excel хранится (без него сервер заново не разберёт); отправленный
              заказ клиента лист меняет только администратор; в режиме «только чтение» выбора нет; у заказа есть коды — недоступен. */}
          {result && result.sheets.length > 1 && result.hasSource && (!result.sent || isAdmin(user)) && !readOnly && <span className="mk-sheet-pick" data-tip={sheetLock}>
            <select aria-label="Лист" value={result.sheet} disabled={parsing || checking || sheetLock !== undefined} aria-description={sheetLock}
              onChange={(event) => void pickSheet(event.target.value)}>
              {result.sheets.map((sheet) => <option key={sheet} value={sheet}>{sheet}</option>)}
            </select>
            <ChevronDownIcon size={14} />
          </span>}
        </div>
        {result && <>
          {/* Логисту пути нет; клиенту чужого заказа (foreign) подготовка не показывается — только путь кодов. */}
          {!cargo && (!foreign || pastPrep) && <MarkingPath stops={pathStops} disabled={parsing || processing}
            doneText={!pastPrep ? 'Подготовка пройдена' : allHanded ? 'Все коды у клиента' : direct ? 'Все коды отправлены' : 'Всё отправлено логистике'} />}
          {(!readOnly || moreAny || pastPrep || selecting) && <div className="mk-head-actions" onClickCapture={guardUnpick}>
            {/* Отмена и возврат. Стеки — в ref: каждая правка, отмена и возврат перерисовывают страницу (setResult), состояние кнопок свежее. */}
            {!readOnly && <span className="mk-history">
              <IconButton size="sm" label="Отменить правку" tooltip="Отменить (Ctrl+Z)" aria-keyshortcuts="Control+Z"
                disabled={parsing || history.current.past.length === 0} onClick={undo}><UndoIcon size={14} /></IconButton>
              <IconButton size="sm" label="Вернуть правку" tooltip="Вернуть (Ctrl+Shift+Z)" aria-keyshortcuts="Control+Shift+Z"
                disabled={parsing || history.current.future.length === 0} onClick={redo}><RedoIcon size={14} /></IconButton>
            </span>}
            {/* Занятость действий меню «⋯» (меню закрывается — там её не видно); «Проверить» главной кнопкой показывает её сама. */}
            {checking && !checkPrimary && <span className="mk-head-busy" role="status">Проверяем…</span>}
            {moreAny && <IconButton ref={morePop.anchor} size="sm" label="Ещё действия" aria-haspopup="menu" aria-expanded={morePop.open} onClick={morePop.toggle}><MoreIcon size={16} /></IconButton>}
            {/* Остальные действия по ходу работы с файлом: фото, проверка, отправка на модерацию; за чертой — возврат автору и отказ. Главная кнопка
                этапа здесь не повторяется. Недоступный пункт — с причиной под названием. */}
            {moreAny && <Menu anchor={morePop.anchor} open={morePop.open} onClose={morePop.close} align="end" width={300} label="Ещё действия" className="mk-more-menu">
              {/* Фото — из исходного Excel: без него оценивать нечего; администратор может выключить оценку. */}
              {morePhoto && <MenuItem icon={<CameraIcon size={16} />} onClick={() => void estimatePhotos()} disabled={parsing || checking}>
                {estimating ? 'Смотрим фото…' : moreText('Оценить по фото', parsing ? busyReason : checking ? 'идёт проверка' : '')}</MenuItem>}
              {/* «Проверить» не главная: есть неразобранные замечания (перепроверки во вкладке «Замечания» тогда нет) или
                  вопросы сайта. Проверено и чисто — «Проверить заново» во вкладке. */}
              {moreCheck && <MenuItem icon={<ShieldIcon size={16} />} onClick={() => void runCheck()} disabled={parsing || checking || siteAskCount > 0}>
                {checking ? 'Проверяем…' : moreText('Проверить', parsing ? busyReason : siteAskCount > 0 ? askFirst : '')}</MenuItem>}
              {moreSubmit && <MenuItem icon={<ArrowRightIcon size={16} />} onClick={() => void submit()} disabled={parsing || submitting || !submitReady}>
                {submitting ? 'Отправляем…' : moreText('Отправить на модерацию', submitReason)}</MenuItem>}
              {moreCopy && <MenuItem icon={<CopyIcon size={16} />} onClick={() => void copy()} disabled={parsing || unsaved}>
                {moreText('Скопировать для сайта', unsaved ? 'дождитесь сохранения правок' : '')}</MenuItem>}
              {(moreReturn || moreRelease) && <>
                {(morePhoto || moreCheck || moreCopy) && <hr />}
                {moreReturn && <MenuItem icon={<ArrowLeftIcon size={16} />} onClick={() => void returnToAuthor()} disabled={parsing || anyApplied}>{moreText(ownOrder ? 'Вернуть на правку' : `Вернуть ${author.dat} на доработку`, parsing ? busyReason : anyApplied ? 'есть строки с отметкой «Коды нанесены»' : '')}</MenuItem>}
                {moreRelease && <MenuItem danger icon={<CloseIcon size={16} />} onClick={() => void release()} disabled={parsing}>{moreText('Отказаться от заказа', parsing ? busyReason : '')}</MenuItem>}
              </>}
            </Menu>}
            {/* Отмеченные галочками строки: сколько их (крестик снимает выбор; пока заказ правят — «Удалить»: все строки заказа
                удалить нельзя, весь заказ удаляют в списке заказов) и «Статус» тому, кто ставит статусы строк (stageable). */}
            {selecting && result ? <div className="mk-head-picked" role="group" aria-label="Выбранные строки">
              <span className="chip mk-filter-chip">
                <span data-tip={pickedHidden > 0 ? 'Скрытые фильтром и свёрнутые строки в действия не идут' : undefined}>{pickedIndexes.length > 0
                  ? `Выбрано: ${rowsText(pickedIndexes.length)}${pickedHidden > 0 ? `, ещё ${pickedHidden} скрыто` : ''}` : `Выбранные строки скрыты: ${pickedHidden}`}</span>
                <IconButton size="xs" tone="ghost" label="Снять выбор" onClick={unpick}><CloseIcon size={14} /></IconButton>
              </span>
              {stageable && pickedIndexes.length > 0 && <>
                <Button ref={stagePop.anchor} variant="secondary" className="with-icon" aria-haspopup="menu" aria-expanded={stagePop.open} onClick={stagePop.toggle}
                  loading={staging === 'rows'} disabled={delBusy}>Статус<ChevronDownIcon size={14} /></Button>
                <Menu anchor={stagePop.anchor} open={stagePop.open} onClose={stagePop.close} align="end" label="Статус строк">
                  <MenuItem disabled={stageBlock !== ''} onClick={() => void pickStage('processing')}>{moreText('На обработке', stageBlock)}</MenuItem>
                  <MenuItem onClick={() => void setStage({ rows: pickedRows(), stage: 'received' })}>Получена</MenuItem>
                  <MenuItem disabled={stageBlock !== ''} onClick={() => setRejecting(true)}>{moreText('Отклонена…', stageBlock)}</MenuItem>
                  <hr />
                  <MenuItem disabled={stageBlock !== ''} onClick={() => void pickStage('')}>{moreText('Снять статус', stageBlock)}</MenuItem>
                </Menu>
              </>}
              {!readOnly && pickedIndexes.length > 0 && <Button variant="secondary" className="danger" icon={<TrashIcon size={16} />} onClick={() => void deletePicked()}
                disabled={delBusy || pickedLocked !== undefined || pickedIndexes.length === result.rows.length}
                data-tip={pickedShipped ? SHIPPED : pickedLocked ? noDeleteOf(pickedLocked) : pickedIndexes.length === result.rows.length ? 'В заказе должна остаться хотя бы одна строка' : undefined}>Удалить</Button>}
              {codeButtons}
            </div> : codeButtons}
            {(!selecting || stageBusy) && <>{!readOnly && !codeStep && staffDone && !pastPrep && <Button variant="secondary" icon={<CopyIcon />} onClick={() => void copy()} disabled={parsing || unsaved}
              data-tip={unsaved ? 'Дождитесь сохранения правок' : undefined}>Скопировать для сайта</Button>}
            {stageButton}</>}
          </div>}
        </>}
      </header>

      {status && <p className="mk-status-line" role="status">{status}</p>}
      {copied !== null && <div className="mk-copy-help" role="status">
        <p className="mk-copy-help-title">Скопировано строк: {copied}. Как вставить на m-ark.asia:</p>
        <ol>
          <li>Откройте «Маркировки» → «Заказы на маркировку», вкладка «Черновик».</li>
          <li>Щёлкните по строке, с которой начать. Ничего не выбрано — вставка начнётся с первого черновика.</li>
          <li>Нажмите Ctrl+V.</li>
        </ol>
        <small>Столбцы сайт находит по заголовкам. Строки ложатся сверху вниз: черновики ниже выбранной строки перезаписываются, недостающие сайт создаёт сам. {result?.clientName ? 'Фото' : 'Клиента и фото'} укажите на сайте.</small>
        <button type="button" className="icon-button ghost mk-copy-help-close" aria-label="Закрыть инструкцию" title="Закрыть" onClick={() => setCopied(null)}><CloseIcon /></button>
      </div>}
      {processing && <Alert tone="info">Файл обрабатывается: ИИ подбирает значения. Править заказ можно будет, когда он закончит</Alert>}
      {client && readOnly && !processing && (result?.free
        ? <Alert tone="info" action={<Button variant="secondary" size="sm" icon={<ArrowLeftIcon size={14} />} loading={withdrawing} onClick={() => void withdraw()}>Вернуть на правку</Button>}>Заказ отправлен на модерацию. Пока импортёр не взял его в работу, можно вернуть на правку</Alert>
        // Маркировки получены у всех строк — без плашки: это видно в шапке (статус и пройденный путь). В чужом заказе
        // (foreign) — только об отклонённых строках: модерация к нему не относится.
        : (foreign ? stageNote.tone === 'warn' : stageNote.tone !== 'ok') && <Alert tone={stageNote.tone}>{stageNote.text}</Alert>)}
      {lockNote && <Alert tone={result?.free ? 'warn' : 'info'} action={result?.free && <Button variant="secondary" size="sm" icon={<PlayIcon size={14} />} loading={taking} onClick={() => void take()}>Взять в работу</Button>}>{lockNote}</Alert>}
      {result && returnedAt !== null && !result.sent && !lockNote && <Alert tone="warn">Заказ возвращён на доработку</Alert>}
      {/* Просьба владельца отправленного заказа добавить строки: тому, кто ставит статусы строк, — ответить, владельцу — отозвать или
          закрыть сообщение об отказе. */}
      {stageable && rowsAsked > 0 && <Alert tone="warn" action={<>
        <Button variant="secondary" size="sm" icon={<CheckIcon size={14} />} disabled={delBusy} onClick={() => void runOrder(() => markingApi.decideRows(fileId, true))}>Разрешить</Button>
        <Button variant="secondary" size="sm" icon={<CloseIcon size={14} />} disabled={delBusy} onClick={() => setRefusing('rows')}>Отказать</Button>
      </>}>Владелец заказа просит добавить строк: {rowsAsked}</Alert>}
      {asker && rowsAsked > 0 && <Alert tone="info" action={<Button variant="secondary" size="sm" icon={<UndoIcon size={14} />} disabled={delBusy} onClick={() => void runOrder(() => markingApi.cancelRows(fileId))}>Отменить просьбу</Button>}>Вы попросили добавить строк: {rowsAsked}. Ждём ответа импортёра</Alert>}
      {asker && rowsAsked === 0 && result.rowsNote && <Alert tone="warn" action={<Button variant="secondary" size="sm" disabled={delBusy} onClick={() => void runOrder(() => markingApi.cancelRows(fileId))}>Понятно</Button>}>Импортёр отказал добавить строки: {result.rowsNote}</Alert>}
      {/* Отказ в правке строки — тоже плашкой: в статусе строки он только подсказкой, владелец его не заметит. */}
      {asker && result.rows.map((row, index) => row.edit === 'refused' && <Alert key={row.sourceRow} tone="warn" action={<Button variant="secondary" size="sm" disabled={delBusy} onClick={() => void runOrder(() => markingApi.cancelRowEdit(fileId, row.sourceRow))}>Понятно</Button>}>Импортёр отказал изменить строку {index + 1}: {row.editNote}</Alert>)}
      {loadState === 'notFound' && <Alert>Файл не найден: его удалили или ссылка неверная. Вернитесь к списку файлов.</Alert>}
      {error && <Alert onClose={loadState === 'error' ? undefined : () => setError('')}>{error}</Alert>}
      {/* Сбой ИИ при разборе — пока на вопросы не ответили (сервер присылает его до первой проверки). */}
      {result?.ai?.error && !processing && (askList.length > 0 || result.ai === photoAi) && <Alert tone="warn">ИИ не ответил: {result.ai.error}, нерешённое оставлено человеку</Alert>}
      {checkWarn && <Alert tone="warn">{checkWarn}</Alert>}
      {/* Без накладных таблица выглядит так, будто ничего не отправлено. Во вкладке «Передачи» ошибка своя — не повторяем. */}
      {withBills && transfersError && (sideOff || panel !== 'transfers') && <Alert action={<button type="button" className="button-link" onClick={() => void loadTransfers()}>Повторить</button>}>Не удалось загрузить накладные: {transfersError}</Alert>}

      {importer && mineError && <Alert action={<button type="button" className="button-link" onClick={() => void reloadMine()}>Повторить</button>}>Не удалось загрузить ваши коды: {mineError}</Alert>}

      {/* Пока идёт разбор другого листа — таблицы нет: ответы в прежнюю пропали бы. */}
      {result && counts && !parsing && <>
        {save.state === 'error' && <Alert action={<button type="button" className="button-link" onClick={() => void flush()}>Повторить</button>}>Не сохранено: {save.message}</Alert>}
        {/* Таблица (своя прокрутка) и боковая панель 300px (своя; скрывается в полосу с вкладками). */}
        <div className={sideOff ? 'mk-work mk-side-off' : 'mk-work'}>
        <div ref={wrapRef} className="dir-table-wrap mk-table-wrap" onKeyDown={tableKey} onCopy={tableCopy} onPaste={tablePaste} onScroll={(event) => {
          // Окно строк — по прокрутке, не чаще раза в кадр.
          if (!viewFrame.current) viewFrame.current = requestAnimationFrame(() => { viewFrame.current = 0; measureView() })
          // Ячейка окошка целиком ушла под закреплённые шапку или столбцы («№», «Фото» и «Артикул» слева, «Код коробки»,
          // «Коды», «Статус» и «Операции» справа) либо за край обёртки — закрываем, иначе окошко поедет за невидимой
          // ячейкой (под шапку сайта). Пока видна хоть частично — едет за ней.
          if (!editing || !anchor.current) return
          const wrap = event.currentTarget.getBoundingClientRect()
          const cell = anchor.current.getBoundingClientRect()
          // Закреплены ячейки шапки (th), а не thead — он уезжает со строками; угловые th («№» и «Фото», справа «Код коробки» или «Статус») стоят на месте.
          const corner = event.currentTarget.querySelector('th')?.getBoundingClientRect()
          const photoHead = event.currentTarget.querySelector('th.mk-photo')?.getBoundingClientRect()
          // Под шапкой закреплена ещё полоса накладной (если строки по накладным).
          const headBottom = (corner?.bottom ?? wrap.top) + (event.currentTarget.querySelector('td.mk-band')?.getBoundingClientRect().height ?? 0)
          const cornerRight = photoHead?.right ?? corner?.right ?? wrap.left
          // Справа закреплённая область начинается с «Кода коробки» (есть коды), иначе со «Статуса».
          const firstRight = event.currentTarget.querySelector('th.mk-box') ?? event.currentTarget.querySelector('th.mk-stage')
          const stickyLeft = Math.min(wrap.right, firstRight?.getBoundingClientRect().left ?? wrap.right)
          // Артикул уже прилип к «№» и «Фото» — закреплённая область до его правого края; до того он едет со всеми.
          const article = event.currentTarget.querySelector('th.mk-article')?.getBoundingClientRect()
          const stickyRight = article && article.left <= cornerRight + 1 ? article.right : cornerRight
          // Ячейка самого артикула закреплена — по горизонтали не уезжает.
          const pinned = anchor.current.closest('td.mk-article') !== null
          if (cell.bottom <= headBottom || cell.top >= wrap.bottom || (!pinned && (cell.right <= stickyRight || cell.left >= stickyLeft))) setEditing(null)
        }}>
          {/* mk-pin-article — столбец «Артикул» закреплён рядом с «№» и «Фото» (разделитель — справа от него); mk-has-photo —
              есть столбец «Фото» (закреплён, ширина --mk-photo-w); mk-filtered — строки отфильтрованы (номера строк другим цветом);
              mk-pick — галочки в «№» (не только чтение или есть коды); mk-has-marks — выданы коды: справа закреплены и «Код коробки» с «Кодами». Сетка: выделенные ячейки — aria-selected. */}
          <table role="grid" aria-label="Строки файла" aria-multiselectable="true" aria-rowcount={lines.length + 1} className={['sheet mk-table', fieldKeys.has('article') && 'mk-pin-article', hasPhotos && 'mk-has-photo', (filter !== 'all' || colFilters.length > 0) && 'mk-filtered', pickable && 'mk-pick', hasMarks && 'mk-has-marks', (recallBills.size > 0 || cargo && [...toImporter.values()].some((count) => count > 0)) && 'mk-has-recall', owner && editBy && hasMarks && 'mk-has-edit', result.rows.some(photoEdit) && 'mk-photo-edit'].filter(Boolean).join(' ')}>
            {/* «№», «Фото» (если у файла есть фото) и «Артикул» закреплены слева; справа — «Код коробки» и «Коды» (если
                выданы коды), «Статус» и «Операции»; скрытые столбцы («С вопросами») не рисуются,
                перед столбцом, у которого слева скрыты другие, — двойная линия (mk-gap-before). Строки в DOM — только окно:
                число строк и номер строки — aria-rowcount и aria-rowindex (шапка — 1). */}
            <thead><tr aria-rowindex={1}><th title="Номер строки">{pickable && <input type="checkbox" className="mk-pick-box" aria-label="Выбрать все показанные строки" disabled={shown.length === 0}
              checked={allPicked} ref={(element) => { if (element) element.indeterminate = pickedIndexes.length > 0 && !allPicked }} onChange={pickAllShown} />}№</th>
              {hasPhotos && <th className="mk-photo">Фото</th>}{rowClient !== undefined && <th>Клиент</th>}{fields.map((field) => {
              const short = SHORT_TITLES[field.key]
              // Полное название — подсказкой на тексте заголовка, а не на th: над кнопкой фильтра — только её подсказка.
              const count = askIn.get(field.key)
              const filtered = colFilters.some((item) => item.field === field.key)
              // Название, сколько вопросов в столбце, кнопка фильтра (активная — на столбце стоит фильтр).
              // Ширина столбца — не меньше самого длинного текста ячейки во всей таблице (mk-col-size, в символах): окно строк
              // меняет набор строк в DOM, а столбцы при прокрутке не прыгают.
              const chars = stats?.widths.get(field.key) ?? 0
              return <Fragment key={field.key}><th className={[field.key === 'article' && 'mk-article', gaps.has(field.key) && 'mk-gap-before'].filter(Boolean).join(' ') || undefined}>
                {chars > 0 && <span className={field.rule ? 'mk-col-size mk-col-size-rule' : 'mk-col-size'} aria-hidden="true" style={{ width: `${chars + 2}ch` }} />}
                <div className="mk-th-box">
                  <span className="mk-th" title={short ? field.title : undefined}>{short ?? field.title}</span>
                  {count ? <span className="count warn mk-col-ask">{count}<span className="sr-only"> {plural(count, 'вопрос', 'вопроса', 'вопросов')}</span></span> : null}
                  <IconButton size="xs" tone="ghost" className={filtered ? 'mk-col-filter active' : 'mk-col-filter'} label={`Фильтр: ${field.title}${filtered ? ' (включён)' : ''}`}
                    aria-haspopup="dialog" aria-expanded={filterField === field.key}
                    onClick={(event) => { filterAnchor.current = event.currentTarget; setFilterField((open) => open === field.key ? null : field.key) }}><FilterIcon size={14} /></IconButton>
                </div>
              </th></Fragment>
            })}{hasMarks && <><th className="mk-box">Код коробки</th><th className="mk-marks">Коды</th></>}<th className="mk-stage">Статус</th><th className="mk-ops" aria-label="Операции">{asker || !readOnly ? <div className="mk-th-box">
              {/* Правит заказ сам — новая строка сразу; владелец отправленного заказа — просьба, сколько строк добавить. */}
              <span className="mk-th">Операции</span>
              {asker ? <IconButton ref={addPop.anchor} size="xs" tone="ghost" label="Добавить строку" tooltip={rowsAsked > 0 ? 'Просьба уже отправлена' : undefined} disabled={delBusy || rowsAsked > 0}
                aria-haspopup="dialog" aria-expanded={addPop.open} onClick={addPop.toggle}><PlusIcon size={14} /></IconButton>
                : <IconButton size="xs" tone="ghost" label="Добавить строку" disabled={delBusy} onClick={() => void addRow()}><PlusIcon size={14} /></IconButton>}
            </div> : 'Операции'}</th></tr></thead>
            {/* Фильтр прячет строки, но индекс — исходный в result.rows (номер «Строка», окошко, data-cell). Рисуются только
                строки окна (drawn), между ними и по краям — распорки; строка — SheetRow в memo со своим срезом состояния; над
                строками накладной — её полоса. */}
            <tbody>{drawn.map((pos, at) => {
              const index = lines[pos]
              const gap = spacer(pos - (at === 0 ? 0 : drawn[at - 1] + 1))
              if (typeof index !== 'number') return <Fragment key={`waybill-${index.id}`}>
                {gap}
                {/* relatedTarget нет — вернулись в окно браузера, а не пришли по Tab: таблицу не двигаем. */}
                <tr aria-rowindex={pos + 2}><td className="mk-band" colSpan={colCount} onFocus={(event) => { if (event.relatedTarget) revealBill(pos) }}><WaybillBand group={index} open={!closed.has(index.id)} onToggle={() => toggleBill(index.id, pos)} /></td></tr>
              </Fragment>
              const own = (cell: CellRef | null) => cell?.index === index ? cell.key : null
              return <Fragment key={index}>
                {gap}
                <SheetRow row={result.rows[index]} index={index} pos={pos} fields={fields} gaps={gaps} hasPhotos={hasPhotos} clientName={rowClient} onClient={canPickClient ? onRowClient : undefined}
                  photo={photos[result.rows[index].sourceRow]} onUpload={photoEdit(result.rows[index]) ? onRowUpload : undefined} uploading={uploading === result.rows[index].sourceRow} remarks={cellRemarks}
                  flash={flash === `${index}` || flash.startsWith(`${index}|`) ? flash : ''}
                  activeKey={own(active)} openKey={own(editing)} selKey={sel && selected.has(index) ? sel.key : null}
                  tabKey={tabAt && Number(tabAt[0]) === index ? tabAt[1] : null} onCell={onCellClick} onPhoto={onRowPhoto}
                  picked={pickable && picked.has(result.rows[index].sourceRow)} onPick={pickable ? onRowPick : undefined}
                  sent={result.sent} remarkRows={remarkRows} path={result.codePath[result.rows[index].sourceRow]} reject={rejects?.get(result.rows[index].sourceRow)} hasMarks={hasMarks} codesOpen={codesOpen(result.rows[index])} onMarks={onRowMarks}
                  onDelete={readOnly ? undefined : onRowDelete} delBusy={delBusy} onlyRow={onlyRow} noDelete={noDeleteOf(result.rows[index])}
                  editBy={editBy} editBlock={editBlock(result.rows[index])} onEdit={onRowEdit}
                  fileId={fileId} owner={owner} direct={importer} applyingRow={applyingRow} onApply={onRowApply} onSend={onRowSend}
                  recallBill={recallBills.get(result.rows[index].sourceRow)} recalling={recalling} onRecall={onRowRecall}
                  cargo={cargo} waiting={waiting.has(result.rows[index].sourceRow)} orderWaits={orderWaits} atCargo={atCargo.get(result.rows[index].sourceRow) ?? 0}
                  toImporter={toImporter.get(result.rows[index].sourceRow) ?? 0} cargoData={cargoData} stockFailed={stockState === 'error'} returned={returned.get(result.rows[index].sourceRow)}
                  mine={mine?.rows.get(result.rows[index].sourceRow)} />
              </Fragment>
            })}{spacer(lines.length - (drawn.length > 0 ? drawn[drawn.length - 1] + 1 : 0))}</tbody>
          </table>
        </div>
        <aside className="mk-side" aria-label="Боковая панель">
          {/* Свёрнута — полоса с вертикальными вкладками: щелчок открывает панель на этой вкладке. */}
          {sideOff ? <div className="dir-seg mk-side-rail">
            {([
              ...!asksTab ? [] : [{ value: 'ask', label: 'Вопросы', count: decisionsLeft, tone: '', unit: plural(decisionsLeft, 'решение', 'решения', 'решений') }] as const,
              { value: 'row', label: 'Строка', count: 0, tone: '', unit: '' },
              ...cargo ? [] : [{ value: 'remarks', label: 'Замечания', count: groups.length, tone: ' warn', unit: plural(groups.length, 'замечание', 'замечания', 'замечаний') }] as const,
              ...transfersTab ? [{ value: 'transfers', label: 'Передачи', count: 0, tone: '', unit: '' }] as const : [],
            ] as const).map((tab) => <button key={tab.value} type="button" className={tab.value === panel ? 'active' : undefined}
              aria-label={`Показать панель: ${tab.label}${tab.count > 0 ? `, ${tab.count} ${tab.unit}` : ''}`}
              onClick={() => openSide(tab.value)}>
              {tab.label}{tab.count > 0 && <span className={`count${tab.tone}`}>{tab.count}</span>}
            </button>)}
          </div> : <>
          <Segmented role="tablist" label="Боковая панель" value={panel} onChange={setPanel} className={transfersTab && !cargo ? 'mk-side-tabs4' : undefined} options={[
            ...!asksTab ? [] : [{ value: 'ask' as const, label: 'Вопросы' }],
            { value: 'row', label: 'Строка' },
            ...cargo ? [] : [{ value: 'remarks' as const, label: 'Замечания', count: groups.length || undefined, countTone: 'warn' as const }],
            ...transfersTab ? [{ value: 'transfers' as const, label: 'Передачи' }] : [],
          ]} />
          {/* Решения карточками (panelItems): задание по полю или «Впишите значения по правилу»; щелчок по пункту — его ячейки выделены, окошко первой
              открыто (пункт правила — в первом поле правила). Открытое сейчас решение — то, где активная ячейка. */}
          {panel === 'ask' && <div className="mk-side-body" role="tabpanel" aria-label="Вопросы">
            {askAll > 0 && <div className="mk-side-progress">
              <p>Сделано <b>{askAll - decisionsLeft} из {askAll}</b> · осталось {decisionsLeft}</p>
              <ProgressBar value={askAll - decisionsLeft} max={askAll} label="Сделано" />
            </div>}
            {cards.length === 0 ? <p className="mk-side-empty">Вопросов нет</p> : <>
              {cards.map((card) => {
                // Открытое решение в свёрнутой части — карточка раскрыта (кнопки «Свернуть» тогда нет).
                const at = card.items.findIndex(on)
                const open = expanded.has(card.key) || at >= ASK_FOLD
                const toggle = () => setExpanded((prev) => {
                  const next = new Set(prev)
                  if (!next.delete(card.key)) next.add(card.key)
                  return next
                })
                return <section key={card.key} className="card mk-ask-card">
                  <h3><span className="status-dot warn" aria-hidden="true" /><span className="mk-ask-title">{card.title}</span></h3>
                  <p className="mk-ask-sub">{card.items.every((item) => item.qty) ? 'не сходится' : 'не заполнено'} в {card.rows} {plural(card.rows, 'строке', 'строках', 'строках')}</p>
                  {card.kind === 'rule' && <>
                    <p className="mk-ask-tags">{card.fields.map((key) => <span key={key} className="tag">{SHORT_TITLES[key] ?? result.fields.find((field) => field.key === key)?.title ?? key}</span>)}</p>
                    {card.items.some((item) => item.combo) && <p className="mk-ask-hint">Сочетаний верха и вида обуви нет в правиле — впишите значения вручную</p>}
                  </>}
                  <ul>{(open ? card.items : card.items.slice(0, ASK_FOLD)).map((item) => {
                    const n = item.count
                    // Одной фразой: «Выберите материал верха: в 2 строках в файле «кожа», не указано, какая кожа — выберите вариант»;
                    // у правила метка — значения и тексты сервера как есть, плюс число строк.
                    const text = [item.label, item.note].filter(Boolean)
                    const label = card.kind === 'rule' ? `${card.title}: ${text.join(', ')}, ${n} ${plural(n, 'строка', 'строки', 'строк')}` : `${card.title}: ${text.map(lowerFirst).join(', ')}`
                    return <li key={item.key}><button type="button" className="mk-ask-item" aria-label={label} aria-current={on(item) || undefined}
                      onClick={() => openGroup(item.groups[0], result)}>
                      <span className="mk-ask-item-top">
                        <span className="mk-ask-item-label">{item.label}</span>
                        {card.kind === 'rule' && <span className="mk-ask-n">{n}</span>}
                        <ChevronRightIcon size={14} />
                      </span>
                      {item.note && <span className="mk-ask-item-note">{item.note}</span>}
                    </button></li>
                  })}</ul>
                  {card.items.length > ASK_FOLD && (!open || at < ASK_FOLD) && <button type="button" className="button-link mk-ask-more" aria-expanded={open} onClick={toggle}>
                    {open ? <>Свернуть<ChevronUpIcon size={14} /></> : <>Ещё {card.items.length - ASK_FOLD}<ChevronDownIcon size={14} /></>}
                  </button>}
                  {/* Правило маркировок правят импортёр и администратор; несохранённое досылает уход со страницы (эффект с flush). */}
                  {card.kind === 'rule' && canMarkingRules(user) && <Link href={paths.markingRules} className="button-link mk-ask-rules">Открыть правило маркировок</Link>}
                </section>
              })}
              <p className="mk-ask-help">Щелчок по пункту выделяет его ячейки. Выбранное в окошке значение заполнит их все.</p>
            </>}
          </div>}
          {/* Строка активной ячейки: фото, наименование, все поля с тем, откуда значение. */}
          {panel === 'row' && <div className="mk-side-body" role="tabpanel" aria-label="Строка">
            {!current || !activeRow ? <p className="mk-side-empty">Выберите ячейку в таблице</p> : <>
              <p className="mk-side-title">Строка {current.index + 1}<small> · {activeRow.added ? 'добавлена вручную' : `в файле ${activeRow.sourceRow}`}</small></p>
              {photos[activeRow.sourceRow] && <button type="button" className="mk-side-photo" aria-label={`Открыть фото строки ${current.index + 1}`}
                onClick={() => setPhoto(markingApi.photoUrl(fileId, activeRow.sourceRow))}><img src={photos[activeRow.sourceRow]} alt="" /></button>}
              {(activeRow.cells.kind?.source.trim() || activeRow.cells.usage?.source.trim()) && <p className="mk-side-name">{activeRow.cells.kind?.source.trim() || activeRow.cells.usage?.source}</p>}
              {/* Строку отклонил сотрудник — причина текстом (в таблице — подсказкой статуса). */}
              {activeRow.stage === 'rejected' && <p className="mk-side-name">Отклонена: {activeRow.stageNote || 'причина не указана'}</p>}
              {/* Что не сделано в строке: щелчок открывает окошко ячейки (как F8); только чтение — просто текст; логисту и пока файл обрабатывается — нет. */}
              {!asksTab ? null : todos.length === 0 ? <div className="mk-check-ok"><span><CheckIcon size={16} />В этой строке всё заполнено</span></div> : <div className="mk-row-todo">
                <p>В этой строке осталось сделать: <b>{todos.length}</b></p>
                <ul>{todos.map((todo, at) => <li key={at}>{readOnly || reworking && activeRow.locked ? todo.text
                  : <Button variant="link" onClick={() => setTarget({ index: current.index, key: todo.field })}>{todo.text}</Button>}</li>)}</ul>
              </div>}
              <dl className="mk-row-fields">{result.fields.map((field) => {
                const cell = activeRow.cells[field.key]
                if (!cell) return null
                return <Fragment key={field.key}>
                  <dt>{SHORT_TITLES[field.key] ?? field.title}</dt>
                  <dd className={field.key === current.key ? 'active' : undefined}><span>{cell.value || <span className="dir-none">—</span>}</span><small>{cellOrigin(cell, activeRow.added)}</small></dd>
                </Fragment>
              })}</dl>
            </>}
          </div>}
          {/* Замечания проверки: группы с «Принять», «Другое», «Оставить»; проверено и чисто или устарело — «Проверить заново». */}
          {panel === 'remarks' && !cargo && <div ref={remarksRef} className="mk-side-body mk-check" role="tabpanel" aria-label="Замечания">
            {remarks.length > 0 ? <>
              <div className="mk-check-head">
                <h2>{groups.length} {plural(groups.length, 'группа', 'группы', 'групп')} · {remarkRowCount} {plural(remarkRowCount, 'строка', 'строки', 'строк')}</h2>
                {hinted.length > 0 && !readOnly && <Button size="sm" icon={<CheckIcon size={14} />} onClick={() => acceptRemarks(hinted, 'head')}>Принять все подсказки ({hinted.length})</Button>}
              </div>
              <ul>{groups.map((group, at) => <RemarkGroupItem key={group.key} result={result} group={group} readOnly={readOnly}
                onJump={(index) => setTarget({ index, key: group.field, flash: true })}
                onAccept={() => acceptRemarks([group], at)}
                onKeep={() => keepRemark(group, at)}
                onPick={(value) => pickRemark(group, at, value)} />)}</ul>
            </> : checkRan ? <>
              {/* Проверка была, но после неё таблицу изменили (stale) — та же строка с «Проверить заново». */}
              <div className="mk-check-ok" role="status">
                {checkDone ? <span><CheckIcon size={16} />Замечаний нет</span> : <span>После проверки таблицу изменили — проверьте её ещё раз</span>}
                {!readOnly && <Button variant="secondary" size="sm" icon={<ShieldIcon size={14} />} onClick={() => void runCheck()} loading={checking} loadingText="Проверяем…" disabled={parsing || siteAskCount > 0}
                  aria-describedby={siteAskCount > 0 ? recheckReason : undefined}>Проверить заново</Button>}
              </div>
              {/* Почему «Проверить заново» недоступна — словами, а не только серой кнопкой; вне role="status". */}
              {siteAskCount > 0 && !readOnly && <small id={recheckReason} className="mk-check-reason">Сначала ответьте на вопросы</small>}
            </> : <p className="mk-side-empty">Проверки ещё не было</p>}
          </div>}
          {/* Импортёр — его накладные клиенту. Владелец и логист — передачи логистике с кодами этого заказа: статус, логистика, даты, сколько кодов и каких строк, причина отказа.
              Импортёр, действующий за клиента, — и те и другие. */}
          {panel === 'transfers' && transfersTab && <div className="mk-side-body" role="tabpanel" aria-label="Передачи">
            {acts && result.clientNoLogin && <p className="mk-side-empty">Клиент {result.clientName} не входит в систему: коды наносите и отправляете вы</p>}
            {holds && (mine.bills.length === 0 ? !owner && <p className="mk-side-empty">Передач пока нет</p>
              : <ul className="mk-transfers">{mine.bills.map((shipment) => <TransferCard key={shipment.id} shipment={shipment}
                recall={{ busy: recalling ?? (mineError || null), onRecall: () => void recallMine(shipment) }} />)}</ul>)}
            {/* Ошибка — и поверх уже загруженного списка (не удалось перечитать после отправки), с повтором. */}
            {(owner || cargo) && <>{transfersError && <p className="mk-side-empty" role="alert">{transfersError} <Button variant="link" size="sm" onClick={loadTransfers}>Повторить</Button></p>}
            {!transfers ? !transfersError && <p className="mk-side-empty" role="status">Загружаем…</p>
              : transfers.length === 0 ? <p className="mk-side-empty">Передач пока нет</p>
              : owner ? <ul className="mk-transfers">{transfers.map((shipment) => <TransferCard key={shipment.id} shipment={shipment} resend={resendOf(shipment)} toBill={importer}
                recall={{ busy: recalling, onRecall: () => void recallBill(shipment) }} />)}</ul>
              // Логист: сверху — что ждёт его (накладные на приёмку, возвраты импортёра), ниже — что у импортёра и решённые
              // накладные. Одним массивом: решённая накладная переезжает вниз, а не создаётся заново (inView прокрутил бы ещё раз).
              : <ul className="mk-transfers">{[
                ...transfers.filter(hasWaiting).map(cargoCard),
                <ImporterCards key="importer" rows={stock} busy={recalling} orderWaits={orderWaits} onResend={resendReturned} onRecall={(rows) => void recallSent(rows)} />,
                ...transfers.filter((shipment) => !hasWaiting(shipment)).map(cargoCard),
              ]}</ul>}</>}
          </div>}
          {/* Внизу панели, вне прокрутки тела. */}
          <div className="mk-side-foot">
            <Button variant="link" className="with-icon" onClick={() => setSideHidden(true)}>Скрыть панель<ChevronRightIcon size={14} /></Button>
          </div>
          </>}
        </aside>
        </div>
        {/* Нижняя строка (под таблицей), всегда одна. Слева — управление: фильтр строк (кнопка со списком: подпись и число
            строк; зелёная, с образцом цвета — только при включённом фильтре), «Вид», фильтры столбцов (сжимаются с
            многоточием), сколько показано и «Снять фильтр». Справа — сведения: столбцы, исправленное автоматически,
            статус заказа, сохранение. */}
        <div className="mk-bottombar">
          <button ref={rowsPop.anchor} type="button" className={filter === 'all' ? 'chip-button mk-rows-button' : 'chip-button active mk-rows-button'} aria-haspopup="menu" aria-expanded={rowsPop.open}
            onClick={rowsPop.toggle}>
            {filter !== 'all' && rowSwatch(rowChip)}Строки: {rowChip.label} <span className="count">{rowsIn(filter)}</span><ChevronDownIcon size={14} />
          </button>
          {/* Фокус при открытии — на выбранном пункте (autoFocus), дальше Tab; Esc закрывает и возвращает фокус на кнопку. */}
          <Menu anchor={rowsPop.anchor} open={rowsPop.open} onClose={rowsPop.close} label="Строки" className="mk-rows-menu">
            {ROW_CHIPS.map((chip) => <MenuItem key={chip.value} role="menuitemradio" aria-checked={filter === chip.value} autoFocus={filter === chip.value}
              onClick={() => { pickFilter(chip.value); rowsPop.anchor.current?.focus({ preventScroll: true }) }}>
              {rowSwatch(chip)}{chip.label} <span className="count">{rowsIn(chip.value)}</span>
            </MenuItem>)}
          </Menu>
          {/* «Вид» — то, что нужно реже фильтра: порядок строк (тот же переключатель столбиком; только когда есть накладные)
              и цвета ячеек. Порядок выбран — окошко остаётся: таблица перестраивается под ним. */}
          <button ref={viewPop.anchor} type="button" className="chip-button mk-rows-button" aria-haspopup="dialog" aria-expanded={viewPop.open}
            onClick={viewPop.toggle}>Вид<ChevronDownIcon size={14} /></button>
          <Popover anchor={viewPop.anchor} open={viewPop.open} onClose={viewPop.close} role="dialog" label="Вид" className="mk-view">
            {bills.length > 0 && <>
              <p className="menu-label">Порядок строк</p>
              <Segmented role="radiogroup" label="Порядок строк" value={order} onChange={setOrder}
                options={[{ value: 'waybills', label: 'По накладным логистики' }, { value: 'file', label: 'Как в файле Excel' }]} />
              <hr />
            </>}
            <p className="menu-label">Цвета ячеек</p>
            <ul className="mk-legend">
              <li><span className="mk-swatch mk-ask" aria-hidden="true" />Вопрос: нужен ответ</li>
              <li><span className="mk-swatch mk-fixed" aria-hidden="true" />Человек или расчёт</li>
              <li><span className="mk-swatch mk-ai" aria-hidden="true" />ИИ</li>
              <li><span className="mk-swatch mk-by-rule" aria-hidden="true" />По правилу</li>
              <li><span className="mk-swatch" aria-hidden="true" />Из файла или словарь</li>
              <li><span className="mk-swatch mk-swatch-remark" aria-hidden="true"><InfoIcon size={12} /></span>Замечание проверки</li>
            </ul>
          </Popover>
          {/* Фильтры столбцов (решение или окошки в заголовках), чип на каждый: поле и условие; крестик — снять этот фильтр. */}
          {colFilters.map((item) => {
            const text = chipText(item)
            return <span key={item.field} className="chip mk-filter-chip">
              <span className="mk-filter-chip-text" data-tip={text}>{text}</span>
              <IconButton size="xs" tone="ghost" label="Снять фильтр столбца" onClick={() => dropColFilter(item.field)}><CloseIcon size={14} /></IconButton>
            </span>
          })}
          {(filter !== 'all' || colFilters.length > 0) && <span className="mk-bottombar-shown">
            Показано {matched.length} из {result.rows.length} {plural(result.rows.length, 'строки', 'строк', 'строк')}
            <Button variant="link" onClick={dropFilters}>Снять фильтр</Button>
          </span>}
          <span className="mk-bottombar-end">
            {/* Столбцы: вопросов не было или набор «С вопросами» — все столбцы файла — переключать нечего. */}
            {hadAsks && askFields.length < result.fields.length && <Button variant="link" size="sm" onClick={() => pickCols(cols === 'ask' ? 'all' : 'ask')}
              data-tip={cols === 'ask' && hiddenAsks > 0 ? `в скрытых столбцах ${hiddenAsks} ${plural(hiddenAsks, 'вопрос', 'вопроса', 'вопросов')}` : undefined}>
              {cols === 'ask' ? `Столбцы: ${askFields.length} с вопросами из ${result.fields.length}` : `Столбцы: все ${result.fields.length}`}</Button>}
            {counts.auto > 0 && <span className="mk-bottombar-auto">Исправлено автоматически: {counts.auto}</span>}
            {/* Справа внизу — статус заказа (как в списке, но только то, чего не видно по пути: «Черновик», «Нужно действие»,
                «Возвращён на доработку»; «На модерации» и «Маркировки получены» — по этапам) и до отправки — сохранение. Логисту
                ни того, ни другого: заказ он не ведёт и не правит. */}
            {!cargo && badge && badge.tone !== 'info' && badge.tone !== 'ok' && <span className={badge.tone ? `badge ${badge.tone}` : 'badge mk-draft'}>{badge.label}</span>}
            {(!result.sent || reworking) && !cargo && !foreign && <span className={save.state === 'error' ? 'mk-save error' : 'mk-save'} aria-live="polite">
              {save.state === 'saving' ? 'Сохраняем…' : save.state === 'error' ? 'Не сохранено' : savedAt ? <><CheckIcon size={14} />{savedAtText(savedAt)}</> : ''}
            </span>}
          </span>
        </div>
        {toast && <Toast key={toast.id} tone="ok" action={{ label: 'Отменить', onClick: undoFill }} onClose={() => setToast(null)}>
          {`${plural(toast.filled, 'Заполнена', 'Заполнены', 'Заполнено')} ${toast.filled} ${plural(toast.filled, 'ячейка', 'ячейки', 'ячеек')}${toast.extra ? `, не поместилось значений: ${toast.extra}` : ''}`}
        </Toast>}
      </>}

      {/* Ширина — в CSS (.mk-pop-cell): с ней окошко меряется уже при первом размещении. Какие ячейки заполнятся —
          задаёт выделение: выбор значения в окошке сразу заполняет все выделенные этого столбца. Вверху, под шапкой, —
          откуда значение (FxSource); только просмотр — окошко без правки: шапка и откуда значение. Строка с кодами закрыта
          целиком — у любой её ячейки такое же окошко и причина. Вопрос (ask) у строки с кодами — обычное окошко: подтвердить
          то же значение можно, другое остановит blockedByCodes; владельцу, пока он правит открытые ему строки, закрытые — только просмотр. */}
      {!parsing && result && editing && editRow && editField && editCellValue && (readOnly || editRow.locked && (reworking || editCellValue.status !== 'ask') ? <Popover key={`${editing.index}|${editing.key}`} anchor={anchor} open onClose={() => setEditing(null)} role="dialog" label={editField.title} className="mk-pop mk-pop-cell mk-pop-view">
        <p className="mk-pop-head"><b>{editField.title}</b><span>строка {editing.index + 1}</span></p>
        <FxSource field={editField} cell={editCellValue} sourceRow={editRow.sourceRow} added={editRow.added} linked={linkedSources(result, editRow, editField.key)}
          qty={QTY_KEYS.includes(editField.key) ? qtyCheck(editRow) : null} />
        {!readOnly && <p className="mk-pop-note">{moderated(editRow) ? MODERATED : upperFirst(codesNote)}</p>}
      </Popover> : <Popover key={`${editing.index}|${editing.key}`} anchor={anchor} open onClose={() => setEditing(null)} role="dialog" label={editField.title} className="mk-pop mk-pop-cell">
        <CellEditor field={editField} rows={`строка ${editing.index + 1}`} cell={editCellValue} row={editRow} many={fillMany} initialQuery={editing.query}
          source={<FxSource field={editField} cell={editCellValue} sourceRow={editRow.sourceRow} added={editRow.added} linked={linkedSources(result, editRow, editField.key)}
            qty={QTY_KEYS.includes(editField.key) ? qtyCheck(editRow) : null} />}
          rule={editField.rule ? {
            values: result.rule,
            rows: fillMany && sel ? sel.indexes.filter((index) => ruleFillable(result, index, sel.key, editing)).map((index) => result.rows[index]) : [editRow],
            saveLines,
          } : undefined}
          list={manageLists && editField.options ? {
            add: (value) => addOption(editField.key, value),
            rename: (from, to) => renameOption(editField.key, from, to),
            remove: (value) => removeOption(editField.key, value),
          } : undefined}
          // Список: без правки ячейку не трогаем.
          onPick={(value) => fillMany ? fillSelection(value) : answer(value, value !== editCellValue.value)}
          // Текст: без правки ячейку не трогаем; исключения — непустой ответ на вопрос (ask): подтверждение снимает вопрос;
          // и ряд одной коробки: сохранится на все коробки, как показано под полем.
          onSave={(value) => fillMany ? fillSelection(value) : answer(value, value.trim() !== editCellValue.value.trim() || (editCellValue.status === 'ask' && Boolean(value.trim())) ||
            (editField.key === 'sizes' && !editRow.locked && fullSizes(editRow, value) !== value))} />
        {/* Низ окошка: переключатель меняет выделение (окошко на месте; щелчок не забирает фокус у поиска или поля);
            своё выделение (Shift, Ctrl+Пробел) — ни один вариант не выбран, строка — сколько заполнит выбор. */}
        {(where.length > 1 || showCount) && <div className="mk-pop-foot" onMouseDown={(event) => event.preventDefault()}>
          {where.length > 1 && <p className="mk-pop-where">Куда поставить ответ</p>}
          {where.length > 1 && <Segmented role="radiogroup" label="Куда заполнить" value={whereOn} onChange={pickWhere} options={where} />}
          {showCount && <p className="mk-pop-note">{`Выбор заполнит ${fillCount} ${whereRule ? plural(fillCount, 'строку', 'строки', 'строк') : plural(fillCount, 'ячейку', 'ячейки', 'ячеек')}`}</p>}
        </div>}
      </Popover>)}
      {/* Окошко фильтра столбца — у кнопки в заголовке; список и «Показать N» — по строкам, видимым с фильтром строк и
          фильтрами остальных столбцов. */}
      {!parsing && result && filterInfo && <Popover key={filterInfo.key} anchor={filterAnchor} open onClose={() => setFilterField(null)} role="dialog" label={`Фильтр: ${filterInfo.title}`} className="mk-filter-pop">
        <ColumnFilterEditor result={result} field={filterInfo} initial={colFilters.find((item) => item.field === filterInfo.key) ?? null}
          rows={filterRows(result, filterInfo.key)} onApply={applyColFilter} onCancel={cancelColFilter} />
      </Popover>}
      {!parsing && result && asker && <Popover anchor={addPop.anchor} open={addPop.open} onClose={addPop.close} align="end" width={260} role="dialog" label="Добавить строки" className="mk-pop">
        <AskRows onAsk={(count) => { addPop.close(); void runOrder(() => markingApi.askRows(fileId, count)) }} />
      </Popover>}
      {photo && <PhotoLightbox photos={[photo]} startIndex={0} onClose={() => setPhoto('')} />}
      {clientOpen && result && <ClientDialog subtitle={result.fileName} action="Сохранить" current={result.clientId} admin={isAdmin(user)} busy={clientBusy} error={clientError}
        note={!result.clientOrder && marksReady({ ...result, clientId: 0 }, result.rows) ? 'Заказ сразу откроется клиенту, сменить его потом будет нельзя' : undefined}
        onCancel={() => setClientOpen(false)} onPick={(picked) => void changeClient(picked)} />}
      {marksOf && <MarksDialog fileId={fileId} index={marksOf.index} sourceRow={marksOf.sourceRow} onClose={() => setMarksOf(null)} />}
      {sendOf && result && <SendDialog fileId={fileId} {...sendOf} toImporter={cargo} importerId={result.importerId} acting={acts} direct={importer} bills={transfers} onClose={() => setSendOf(null)} onSent={() => void rowSent()} onStale={() => void reloadOrder()} />}
      {accepting !== null && transfers && <AcceptBillDialog bills={transfers} initialId={accepting} onDone={() => reloadOrder(true)} onChanged={reloadOrder}
        onClose={(reason) => { setAccepting(null); if (reason) setError(reason) }} />}
      {rejecting && <RejectDialog title={`Отклонить строк: ${pickedIndexes.length}`} text={pickedCodes > 0 ? `У строк ${codesText(pickedCodes)}. ${eraseNote}` : undefined} onCancel={() => setRejecting(false)}
        onReject={(note) => { setRejecting(false); void setStage({ rows: pickedRows(), stage: 'rejected', note }) }} />}
      {refusing !== null && <RejectDialog title={refusing === 'rows' ? 'Отказать в добавлении строк' : 'Отказать в правке'} action="Отказать" onCancel={() => setRefusing(null)}
        onReject={(note) => { setRefusing(null); void runOrder(() => refusing === 'rows' ? markingApi.decideRows(fileId, false, note) : markingApi.decideRowEdit(fileId, refusing, false, note)) }} />}
    </section>
  </main>
}

// Кнопки правки строки с кодами: владелец просит и отзывает просьбу, сотрудник разрешает, отказывает, меняет без просьбы
// или забирает разрешение у строки на правке (close).
type RowEditAction = 'ask' | 'cancel' | 'allow' | 'refuse' | 'change' | 'close'

type SheetRowProps = {
  row: MarkingRow
  // Индекс в result.rows (номер строки, data-cell) и позиция среди линий таблицы (aria-rowindex).
  index: number
  pos: number
  // Видимые столбцы и столбцы с двойной линией слева — одни и те же массивы, пока не сменился набор столбцов.
  fields: MarkingField[]
  gaps: ReadonlySet<string>
  hasPhotos: boolean
  photo?: string
  // Добавленная строка, которую можно править: загрузить или заменить фото (нет — только показ); uploading — идёт загрузка.
  onUpload?: (sourceRow: number, photo: File) => void | Promise<void>
  uploading: boolean
  // Клиент заказа — столбец «Клиент» ('' — не указан); нет — столбца нет. onClient — ячейка открывает выбор клиента, один
  // на весь заказ (нет — только чтение).
  clientName?: string
  onClient?: () => void
  // Замечания по ячейкам (`${sourceRow}|${key}` → тексты).
  remarks: ReadonlyMap<string, string[]>
  // Подсветка после перехода из замечания, если она в этой строке (`${index}` — номер строки, `${index}|${key}` — ячейка); иначе ''.
  flash: string
  // Ключи полей этой строки: активная ячейка, ячейка открытого окошка, столбец выделения (строка выделена), ячейка с tabIndex 0.
  activeKey: string | null
  openKey: string | null
  selKey: string | null
  tabKey: string | null
  onCell: (event: MouseEvent<HTMLButtonElement>, at: { index: number; key: string }) => void
  onPhoto: (sourceRow: number) => void
  // Строка отмечена галочкой; onPick — галочка в «№» (нет — только чтение без кодов, галочки нет).
  picked: boolean
  onPick?: (sourceRow: number) => void
  // Для столбца «Статус» (rowStage): заказ отправлен, строки с замечаниями проверки (тот же набор, пока замечания те же),
  // путь кодов строки (объект из codePath — тот же, пока файл не перечитан; нет — коды не отправлялись), открытый отказ
  // логистики (владельцу и администратору; объект тот же, пока не изменились файл и передачи).
  sent: boolean
  remarkRows: ReadonlySet<number>
  path?: CodePath
  reject?: RowReject
  // Столбцы «Код коробки» и «Коды» (закреплены справа, перед «Статусом»); onMarks — окошко кодов строки; codesOpen — сервер
  // отдаст коды строки (нет — только их число: ни окошка, ни «Скачать»).
  hasMarks: boolean
  codesOpen: boolean
  onMarks: (index: number, sourceRow: number) => void
  // «Операции», строка без кодов — корзина (onDelete; нет — только чтение, корзины нет); delBusy — идёт действие,
  // onlyRow — строка в заказе одна; строка с кодами закрыта (locked: клиенту число кодов не видно) — недоступна, причина —
  // noDelete (коды уже у логистики — «Коды строки уже отправлены»: статус «Получена» с такой строки не снять).
  onDelete?: (index: number, sourceRow: number) => void
  delBusy: boolean
  onlyRow: boolean
  noDelete: string
  // Правка строки с кодами или отклонённой: кто смотрит (owner — владелец отправленного заказа, staff — ставит статусы строк; нет — кнопок нет),
  // editBlock — почему попросить или изменить нельзя.
  editBy?: 'owner' | 'staff'
  editBlock?: string
  onEdit: (sourceRow: number, what: RowEditAction) => void | Promise<void>
  // «Операции», строка с кодами — значки без подписей (подсказка при наведении): «Скачать» (зелёный лист Excel), если codesOpen;
  // владельцу заказа (owner) — ещё флажок «Нанести» (onApply; нанесено — зелёный квадрат с галочкой; applyingRow — строка
  // либо 'picked' — выбранные, 'all' — кнопка шапки, отметка которых идёт сейчас, пока идёт — отметка недоступна у всех) и грузовик «Отправить»
  // (onSend; count — кодов к отправке).
  fileId: number
  owner: boolean
  // Импортёр отправляет не только логистике, но и себе в приёмку: подпись грузовика — без получателя.
  direct: boolean
  applyingRow: number | 'picked' | 'all' | null
  onApply: (index: number, sourceRow: number, applied: boolean) => void | Promise<void>
  onSend: (index: number, sourceRow: number, count: number) => void
  // Владелец: накладная, где строка ждёт приёмки (нет — кнопки «Убрать из накладной» нет); recalling — строка, у которой
  // это идёт сейчас, или отзыв всей накладной (пока идёт — недоступна у всех). Логисту — «Вернуть от импортёра», без накладной.
  recallBill?: Shipment
  recalling: number | string | null
  onRecall: (index: number, sourceRow: number, shipment?: Shipment) => void | Promise<void>
  // Логист (cargo): статус строки — cargoStage (waiting — строка ждёт его приёмки), в «Операциях» вместо «Нанести» и
  // «Отправить» логистике — «Отправить» импортёру (onSend; atCargo — его кодов строки, ещё не отправленных импортёру;
  // toImporter — отправленных импортёру и ещё не принятых им; orderWaits — в заказе есть ждущие строки: недоступна).
  cargo: boolean
  waiting: boolean
  orderWaits: boolean
  atCargo: number
  toImporter: number
  // Логист: передачи и склад пришли (ready), ещё нет (loading), загрузка упала (error); stockFailed — не пришёл склад.
  cargoData: 'loading' | 'error' | 'ready'
  stockFailed: boolean
  // Логист: коды строки, которые вернул импортёр и которые всё ещё у логиста.
  returned?: ReturnedCodes
  // Импортёр: его коды строки — от них статус «Вернул клиент» (importerStage).
  mine?: ImporterStockRow
}

// Статус строки у импортёра — обычный (rowStage); клиент вернул его коды — что и почему в подсказке, а если вернул все и
// у клиента ничего нет — «Вернул клиент».
function importerStage(stage: RowStage, mine?: ImporterStockRow): RowStage {
  if (!mine?.returned) return stage
  const all = !mine.clientWaiting && mine.handed === 0 && mine.returned.count >= mine.accepted + mine.circulated
  const base: RowStage = all ? { label: 'Вернул клиент', tone: 'error' } : stage
  return { ...base, tip: [base.tip, returnedText(mine.returned, 'Клиент')].filter(Boolean).join('. ') }
}

// Статус строки у логиста — по самому дальнему шагу: ждёт его приёмки — «Ждёт приёмки»; дальше по пути кодов ничего —
// «Отправлено импортёру», если часть его кодов ждёт приёмки импортёром (toImporter; не все — N/всего), иначе «Принято»;
// дальше — как у клиента (rowStage). «Из скольких» — из его кодов строки (path.shipped). Передач или склада ещё нет
// (data loading) — «…», загрузка упала — «Нет данных»: без них «Принято» могло бы оказаться неправдой. Импортёр вернул
// коды (returned) — что и почему в подсказке; вернул всю строку и дальше ничего не ушло — «Вернул импортёр».
function cargoStage(row: MarkingRow, sent: boolean, path: CodePath | undefined, waiting: boolean, toImporter: number, data: 'loading' | 'error' | 'ready', returned?: ReturnedCodes): RowStage {
  if (data === 'loading') return { label: '…', tone: '' }
  if (data === 'error') return { label: 'Нет данных', tone: '' }
  if (returned) {
    const all = !waiting && toImporter === 0 && path?.importer === 0 && returned.count >= path.shipped
    const stage: RowStage = all ? { label: 'Вернул импортёр', tone: 'error' } : cargoStage(row, sent, path, waiting, toImporter, data)
    return { ...stage, tip: [stage.tip, returnedText(returned)].filter(Boolean).join('. ') }
  }
  if (waiting) return { label: 'Ждёт приёмки', tone: 'warn' }
  if (!path) return rowStage(row, sent)
  if (path.importer === 0) {
    if (toImporter === 0) return { label: 'Принято', tone: 'ok' }
    return toImporter < path.shipped ? { label: `Отправлено импортёру ${toImporter}/${path.shipped}`, tone: 'info' } : { label: 'Отправлено импортёру', tone: 'ok' }
  }
  return rowStage({ ...row, marks: path.shipped, edit: undefined }, sent, undefined, path)
}

// Накладные, которыми ушли коды строки, и у кого они — к подсказке статуса. Коды у клиента или ждут его — накладная клиенту, иначе —
// импортёру; holder — пока хоть часть принятых им кодов не передана дальше.
function pathNote(path?: CodePath): string {
  if (!path) return ''
  const passed = path.handed + (path.clientWaiting ?? 0)
  // Логисту накладные клиенту не видны (clientBills нет) — у него остаётся номер его накладной импортёру.
  return [passed > 0 && path.clientBills ? upperFirst(billNote(path.clientBills, 'клиенту')) : path.importerBills && upperFirst(billNote(path.importerBills, 'импортёру')),
    path.importer > passed && path.holder && `У импортёра: ${path.holder}`].filter(Boolean).join('. ')
}

// Строка таблицы: перерисовывается, только когда меняется её строка или её срез активной ячейки, выделения и подсветки.
const SheetRow = memo(function SheetRow({ row, index, pos, fields, gaps, hasPhotos, photo, onUpload, uploading, clientName, onClient, remarks, flash, activeKey, openKey, selKey, tabKey, onCell, onPhoto, picked, onPick, sent, remarkRows, path, reject, hasMarks, codesOpen, onMarks, onDelete, delBusy, onlyRow, noDelete, editBy, editBlock, onEdit, fileId, owner, direct, applyingRow, onApply, onSend, recallBill, recalling, onRecall, cargo, waiting, orderWaits, atCargo, toImporter, cargoData, stockFailed, returned, mine }: SheetRowProps) {
  const stage = cargo ? cargoStage(row, sent, path, waiting, toImporter, cargoData, returned) : importerStage(rowStage(row, sent, remarkRows, path, reject, editBy === 'owner'), mine)
  const billsTip = pathNote(path)
  const tipOf = (tip?: string) => [tip, billsTip].filter(Boolean).join('. ') || undefined
  // Логисту — только его коды строки (строку могут поделить между логистами).
  const marks = cargo ? path?.shipped ?? 0 : row.marks ?? 0
  // Код коробки — номер строки (boxNo) и число коробок в 3 знака: 15271-002; нет номера, кодов или коробок — прочерк.
  const boxes = cellCount(row.cells.boxes)
  const boxCode = row.boxNo && marks > 0 && boxes >= 1 ? `${row.boxNo}-${String(boxes).padStart(3, '0')}` : null
  // «Отправить» логистике — только нанесённые коды и пока не все отправлены (иначе подсказка-причина).
  const shipped = path?.shipped ?? 0
  // Все коды уже у логистики — нанесены и без отметки: отправлены, когда её ещё не было.
  const applied = Boolean(row.applied) || shipped >= marks
  const sendBlock = shipped >= marks ? 'Коды строки уже отправлены' : !applied ? 'Сначала нанесите коды' : undefined
  // Сервер отметку у отправленной строки тоже не снимет (409) — кнопка недоступна сразу.
  const unapplyBlock = applied && shipped > 0 ? 'Коды строки уже отправлены: отметку не снять' : undefined
  const editButton = (what: RowEditAction, label: string, icon: ReactNode, block?: string) => <IconButton size="xs" tone="ghost" tabIndex={-1} label={label} tooltip={block}
    disabled={delBusy || block !== undefined} onClick={() => void onEdit(row.sourceRow, what)}>{icon}</IconButton>
  const asked = row.edit === 'asked'
  const editButtons = !editBy ? null
    : row.edit === 'open' ? editBy === 'staff' && editButton('close', `Закрыть правку строки ${index + 1}`, <BanIcon size={14} />)
    : !asked && marks === 0 && !(editBy === 'owner' && row.stage === 'rejected') ? null
    : asked && editBy === 'staff' ? <>
      {editButton('allow', `Разрешить изменить строку ${index + 1}`, <CheckIcon size={14} />, editBlock)}
      {editButton('refuse', `Отказать в правке строки ${index + 1}`, <CloseIcon size={14} />)}
    </>
    : asked ? editButton('cancel', `Отменить просьбу изменить строку ${index + 1}`, <UndoIcon size={14} />)
    : editBy === 'staff' ? editButton('change', `Изменить строку ${index + 1}`, <EditIcon size={14} />, editBlock)
    : editButton('ask', `Попросить изменить строку ${index + 1}`, <EditIcon size={14} />, editBlock)
  // Коды строки — кнопкой-ссылкой (окошко со списком), недоступные — числом; без кодов — прочерк. Не ячейки сетки: выделение сюда не ходит.
  const marksCell = hasMarks && <>
    <td className="mk-box">{boxCode ?? <span className="dir-none" aria-hidden="true">—</span>}</td>
    <td className="mk-marks">{marks > 0 ? !codesOpen ? `${marks} ${plural(marks, 'код', 'кода', 'кодов')}`
      : <button type="button" className="button-link" aria-label={`Коды маркировки строки ${index + 1}: ${marks} ${plural(marks, 'код', 'кода', 'кодов')}`}
        onClick={() => onMarks(index, row.sourceRow)}>{marks} {plural(marks, 'код', 'кода', 'кодов')}</button>
      : <span className="dir-none" aria-hidden="true">—</span>}</td>
  </>
  return <tr aria-rowindex={pos + 2} className={picked ? 'mk-picked' : undefined}>
    <td className={flash === `${index}` ? 'mk-row-no mk-flash' : 'mk-row-no'} data-row={index} title={row.added ? 'Добавлена вручную' : `Строка ${row.sourceRow} в файле`}>
      {onPick && <input type="checkbox" className="mk-pick-box" tabIndex={-1} aria-label={`Выбрать строку ${index + 1}`} checked={picked} onChange={() => onPick(row.sourceRow)} />}{index + 1}</td>
    {hasPhotos && <td className="mk-photo">{photo && <button type="button" className="mk-thumb" tabIndex={-1} aria-label={`Фото строки ${index + 1}`}
      onClick={() => onPhoto(row.sourceRow)}><img src={photo} alt="" /></button>}
      {onUpload && <FileButton variant="icon" className="xs ghost" accept="image/jpeg,image/png" title={photo ? 'Заменить фото' : 'Загрузить фото'} label={`${photo ? 'Заменить' : 'Загрузить'} фото строки ${index + 1}`} disabled={uploading}
        onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void onUpload(row.sourceRow, file) }}>
        {uploading ? <span className="spinner" aria-hidden="true" /> : <CameraIcon size={14} />}</FileButton>}</td>}
    {clientName !== undefined && <td className="mk-client" title={clientName || undefined}>
      {/* Клиент один на заказ — по Tab доступна только первая строка (первой линией может быть полоса накладной). */}
      {onClient ? <button type="button" aria-haspopup="dialog" tabIndex={pos <= 1 ? 0 : -1} aria-label={`Клиент заказа: ${clientName || 'не указан'}`} onClick={onClient}>
        {clientName || <span className="dir-none">выберите</span>}</button>
        : clientName || <span className="dir-none" aria-hidden="true">—</span>}</td>}
    {fields.map((field) => {
      const cell = row.cells[field.key]
      const pin = [field.key === 'article' && 'mk-article', gaps.has(field.key) && 'mk-gap-before'].filter(Boolean).join(' ')
      if (!cell) return <td key={field.key} className={pin || undefined} />
      const notes = remarks.get(`${row.sourceRow}|${field.key}`)
      // Тон — кто решил: вопрос и ИИ — по статусу; зелёный — только правка человека или расчёт (поле правила,
      // исправленное человеком, тоже); по правилу — свой; словарь и файл — без фона.
      const tone = cell.status === 'ask' || cell.status === 'ai' ? `mk-${cell.status}` : isGreenFix(cell) ? 'mk-fixed'
        : isByRule(cell) ? 'mk-by-rule' : ''
      // mk-rule — поля правила маркировок: длинные (ТН ВЭД по размерам, документ) обрезаются, целиком — в подсказке.
      return <Fragment key={field.key}><td className={[tone, pin, field.rule && 'mk-rule', notes && 'mk-has-remark', flash === `${index}|${field.key}` && 'mk-flash', activeKey === field.key && 'mk-active'].filter(Boolean).join(' ') || undefined}
        aria-selected={selKey === field.key}
        title={cell.status === 'fixed' && !isGreenFix(cell) ? cell.note || 'Исправлено автоматически' : undefined}>
        <button type="button" className="mk-cell" aria-haspopup="dialog" aria-expanded={openKey === field.key} data-cell={`${index}|${field.key}`} title={field.rule && cell.value ? cell.value : undefined}
          aria-label={`${field.title}, строка ${index + 1}: ${cell.value || 'не заполнено'}`} tabIndex={tabKey === field.key ? 0 : -1}
          onClick={(event) => onCell(event, { index, key: field.key })}>
          {/* Пустая: ждёт ответа — подсказка, что сделать; иначе просто прочерк. */}
          {cell.value || (cell.status === 'ask' ? <span className="dir-none">{field.options ? 'выберите' : 'укажите'}</span>
            : <span className="dir-none" aria-hidden="true">—</span>)}
        </button>
        {notes && <RemarkBadge texts={notes} label={`Замечание проверки: ${field.title}, строка ${index + 1}`} />}
      </td></Fragment>
    })}
    {marksCell}
    {/* Подсказка — только при наведении, поэтому диктору причина — описанием ячейки. */}
    {/* Имя получателя (path.recipient) любой длины — плашка в две строки, целиком — в подсказке. */}
    <td className="mk-stage" aria-description={tipOf(stage.tip)}><span className={stage.tone ? `badge ${stage.tone}` : 'badge'} data-tip={tipOf(stage.tip ?? (path?.recipient && stage.label))}>{path?.recipient ? <span className="mk-stage-to">{stage.label}</span> : stage.label}</span></td>
    <td className="mk-ops">{marks === 0 ? onDelete && <IconButton size="xs" tone="danger" className="ghost" tabIndex={-1} label={`Удалить строку ${index + 1}`}
      tooltip={row.locked ? noDelete : onlyRow ? 'В заказе должна остаться хотя бы одна строка' : undefined} disabled={delBusy || Boolean(row.locked) || onlyRow}
      onClick={() => onDelete(index, row.sourceRow)}><TrashIcon size={14} /></IconButton>
      : <>
        {codesOpen && <a className="icon-button xs ghost" href={markingApi.rowCodesUrl(fileId, row.sourceRow)} download tabIndex={-1}
          aria-label={`Скачать коды строки ${index + 1}`} data-tip={`Скачать коды строки ${index + 1}`}><DownloadIcon size={14} /></a>}
        {owner && <>
          <IconButton size="xs" tone="ghost" tabIndex={-1} aria-pressed={applied} loading={applyingRow === row.sourceRow} disabled={applyingRow !== null || unapplyBlock !== undefined}
            tooltip={unapplyBlock ?? (applied ? `Снять отметку «нанесены», строка ${index + 1}` : `Нанести коды строки ${index + 1}`)} label={`Коды строки ${index + 1} нанесены`}
            onClick={() => void onApply(index, row.sourceRow, !applied)}>{applied ? <BarcodeCheckIcon size={14} className="mk-flag on" /> : <BarcodeIcon size={14} className="mk-flag" />}</IconButton>
          <IconButton size="xs" tone="ghost" tabIndex={-1} label={`Отправить строку ${index + 1}${direct ? '' : ' логистике'}`} tooltip={sendBlock} disabled={sendBlock !== undefined}
            onClick={() => onSend(index, row.sourceRow, marks - shipped)}><TruckIcon size={14} /></IconButton>
          {recallBill && <IconButton size="xs" tone="ghost" tabIndex={-1} label={`Убрать строку ${index + 1} из накладной`}
            loading={recalling === row.sourceRow} disabled={recalling !== null} onClick={() => void onRecall(index, row.sourceRow, recallBill)}><UndoIcon size={14} /></IconButton>}
        </>}
        {cargo && <IconButton size="xs" tone="ghost" tabIndex={-1} label={`Отправить строку ${index + 1} импортёру`}
          tooltip={!orderWaits && atCargo > 0 ? undefined : stockFailed ? STOCK_FAILED : orderWaits ? ACCEPT_FIRST : 'Коды строки уже отправлены импортёру'} disabled={orderWaits || atCargo === 0}
          onClick={() => onSend(index, row.sourceRow, atCargo)}><TruckIcon size={14} /></IconButton>}
        {cargo && toImporter > 0 && <IconButton size="xs" tone="ghost" tabIndex={-1} label={`Вернуть строку ${index + 1} от импортёра`}
          loading={recalling === row.sourceRow} disabled={recalling !== null} onClick={() => void onRecall(index, row.sourceRow)}><UndoIcon size={14} /></IconButton>}
      </>}{editButtons}</td>
  </tr>
})

// Полоса над строками накладной — карточка отправки: кому ушли строки, номер и дата накладной, сколько строк и кодов,
// справа ход приёмки; у строк без накладной — сколько их и сколько вернула логистика. Вся полоса — кнопка: свернуть или
// развернуть группу.
function WaybillBand({ group, open, onToggle }: { group: WaybillGroup; open: boolean; onToggle: () => void }) {
  const { shipment, accepted, rejected } = group
  const total = group.indexes.length, noCodes = group.id === NO_CODES
  const title = shipment?.directId ? shipment.cargoName : shipment ? `Логистика «${shipment.cargoName}»` : noCodes ? 'Без кодов' : 'Ещё не отправлено'
  const deleted = shipment?.cargoDeleted ? ' · логистика удалена' : ''
  const bill = shipment ? `№ ${shipment.directId ?? shipment.id} от ${dateText(shipment.createdAt)}` : ''
  const rows = rowsText(total), codes = noCodes ? 'коды не выданы, отправить нельзя' : codesText(group.codes)
  const [tone, state] = accepted === 0 ? ['warn', 'Ждёт приёмки'] : accepted < total ? ['info', 'Принимается'] : ['ok', 'Принято']
  const returned = !shipment && rejected > 0 ? `Отклонено логистикой: ${rejected}` : ''
  return <button type="button" className="mk-band-toggle" aria-expanded={open} onClick={onToggle}
    aria-label={[title + deleted, bill && `накладная ${bill}`, rows, codes, shipment ? `${state} ${accepted} из ${total}` : returned].filter(Boolean).join(', ')}>
    <span className="mk-band-main">
      {open ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
      <span className={`mk-band-icon ${shipment ? 'ok' : noCodes ? '' : 'warn'}`}>{shipment ? <TruckIcon size={20} /> : noCodes ? <BarcodeIcon size={20} /> : <BoxIcon size={20} />}</span>
      <span className="mk-band-text">
        <span className="mk-band-title" data-tip={shipment ? title + deleted : undefined}><b>{title}</b>{deleted && <small>{deleted}</small>}</span>
        <span className="mk-band-info">{bill && `Накладная ${bill} · `}{rows}{noCodes ? ' · ' : ', '}{codes}</span>
      </span>
    </span>
    {shipment ? <span className="mk-band-side">
      <b className={tone}>{state}</b><span>{accepted} из {total}</span>
      <span className="progress"><span style={{ transform: `scaleX(${accepted / total})` }} /></span>
    </span> : returned && <span className="mk-band-side"><span className="badge error">{returned}</span></span>}
  </button>
}

// Окошко кодов маркировки строки (index — номер в таблице): коды грузятся при открытии, списком по порядку выдачи.
function MarksDialog({ fileId, index, sourceRow, onClose }: { fileId: number; index: number; sourceRow: number; onClose: () => void }) {
  const [codes, setCodes] = useState<string[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    markingApi.marks(fileId, sourceRow).then((next) => { if (current) setCodes(next) }, (reason) => { if (current) setError(errorMessage(reason)) })
    return () => { current = false }
  }, [fileId, sourceRow])
  return <Modal title={`Коды маркировки · строка ${index + 1}`} width={440} onClose={onClose}>
    {error ? <p className="mk-marks-note">{error}</p> : !codes ? <p className="mk-marks-note" role="status">Загружаем…</p>
      : codes.length === 0 ? <p className="mk-marks-note">Кодов нет</p>
      : <ol className="mk-marks-list" aria-label="Коды маркировки">{codes.map((code, at) => <li key={at}>{code}</li>)}</ol>}
  </Modal>
}

const time = (iso: string | null) => (iso && Date.parse(iso)) || 0

// Передачи заказа fileId (порядок сервера — новые сверху); в составе — только позиции этого заказа.
function orderShipments<T extends Bill>(shipments: T[], fileId: number): T[] {
  return shipments.flatMap((shipment) => {
    const items = shipment.items.filter((item) => item.fileId === fileId)
    return items.length > 0 ? [{ ...shipment, items }] : []
  })
}

// Открытые отказы логистики по строкам заказа (sourceRow): позиция передачи отклонена или приехала не вся (missing), у строки есть неотправленные коды и
// после отказа она не попала ни в одну более новую передачу. Подходящих отказов несколько — самый поздний.
function pendingRejects(shipments: Shipment[], file: MarkingFile): Map<number, RowReject> {
  const rows = new Map(file.rows.map((row) => [row.sourceRow, row]))
  // Когда строку отправляли последний раз.
  const lastSent = new Map<number, number>()
  for (const shipment of shipments) for (const item of shipment.items) lastSent.set(item.sourceRow, Math.max(lastSent.get(item.sourceRow) ?? 0, time(shipment.createdAt)))
  const found = new Map<number, RowReject & { at: number }>()
  for (const shipment of shipments) for (const item of shipment.items) {
    const state = itemState(item, shipment), row = rows.get(item.sourceRow)
    if (state.status !== 'rejected' && !item.missing || !row) continue
    const at = time(state.decidedAt ?? shipment.decidedAt ?? shipment.createdAt)
    if ((lastSent.get(item.sourceRow) ?? 0) > at || (found.get(item.sourceRow)?.at ?? -1) >= at) continue
    if ((row.marks ?? 0) - (file.codePath[item.sourceRow]?.shipped ?? 0) <= 0) continue
    found.set(item.sourceRow, { shipmentId: shipment.id, note: state.note.trim() || (state.bySystem ? shipment.note.trim() : ''), bySystem: state.bySystem, missing: missingText(item) || undefined, at })
  }
  return found
}

const scrollToCard = (card: HTMLElement | null) => card?.scrollIntoView?.({ block: 'nearest' })

const ITEM_STATE: Record<ShipmentStatus, string> = { sent: 'ждёт приёмки', accepted: 'принята', rejected: 'отклонена' }

const hasWaiting = (shipment: Shipment) => shipment.items.some((item) => itemState(item, shipment).status === 'sent')

// Накладная у логиста: busy — идущий запрос (recalling страницы: пока идёт — кнопки недоступны); onAccept — окно приёмки;
// onUndo — «Отменить приёмку», нет — отменять нечего.
type TransferDecide = { busy: number | string | null; onAccept: () => void; onUndo?: () => void }
// «Отозвать накладную» у владельца и у импортёра (накладная клиенту): busy — отзыв, который идёт сейчас (recalling страницы).
type TransferRecall = { busy: number | string | null; onRecall: () => void }
// «Отправить снова» у владельца: ready — у строк отказа есть нанесённые коды (иначе кнопка недоступна).
type TransferResend = { ready: boolean; onResend: () => void }

// Строка состава передачи: count — «120» или «108 из 120»; state — статус строки, когда у строк он разный; note — пояснение
// под строкой (причина отказа строки, что не приехало).
type TransferRow = { name: string; article: string; sizes: string; count: string; state?: ShipmentStatus; note?: string }

const goodsText = (count: number) => `${formatRuNumber(count)} ${plural(count, 'товар', 'товара', 'товаров')}`

// Состав передачи: свёрнут в «N товаров, M кодов», по нажатию — таблица «Товар / Размеры / Кодов» (строк больше одной — «Всего»).
// Раскрыт сразу, если у строк свой статус или пояснение: свёрнутым отказ строки и недостачу не видно. Размеры переносятся
// целыми парами («42-1» не рвётся по дефису).
function TransferItems({ rows, codes }: { rows: TransferRow[]; codes: number }) {
  return <details className="mk-transfer-items" open={rows.some((row) => row.state || row.note)}>
    <summary>{goodsText(rows.length)}, {codesText(codes)}</summary>
    <table>
      <thead><tr><th scope="col">Товар</th><th scope="col">Размеры</th><th scope="col" className="mk-transfer-n">Кодов</th></tr></thead>
      <tbody>{rows.map((row, at) => <Fragment key={at}>
        <tr>
          <th scope="row"><span>{row.name}</span>{row.article && <small>{row.article}</small>}{row.state && <small className={`mk-transfer-state ${row.state}`}>{ITEM_STATE[row.state] ?? row.state}</small>}</th>
          <td>{row.sizes.split(', ').map((pair, n) => <Fragment key={n}>{n > 0 && ', '}<span>{pair}</span></Fragment>)}</td>
          <td className="mk-transfer-n">{row.count}</td>
        </tr>
        {row.note && <tr className="mk-transfer-why"><td colSpan={3}>{row.note}</td></tr>}
      </Fragment>)}</tbody>
      {rows.length > 1 && <tfoot><tr><th scope="row" colSpan={2}>Всего</th><td className="mk-transfer-n">{formatRuNumber(codes)}</td></tr></tfoot>}
    </table>
  </details>
}

// Передача во вкладке «Передачи»: номер накладной и статус, под ними — кому, когда отправлена и решена (столбиком), причина отказа,
// состав (TransferItems), кнопки в ряд. Номер — как в полосе таблицы и в файле накладной: у передачи без логистики — номер из «Приёмки» (directId).
// Решения строк разные (приёмка по строкам) — у каждой строки её статус, у отклонённой — причина; приехало не всё — чего нет, всегда.
// Логисту (decide) — вместо логистики клиент, «Принять», пока есть ждущие строки, и «Отменить приёмку».
// Владельцу, пока отказ не закрыт (resend), — «Отправить снова», пока есть ждущие строки (recall) — «Отозвать накладную».
// inView — при появлении прокрутить к этой карточке. Накладная импортёра клиенту (ClientShipment) — вместо логистики клиент,
// накладной-файла у неё нет; отзыв (recall) — целиком. toBill — импортёру: передача без логистики — ссылка на её накладную в «Приёмке».
function TransferCard({ shipment, decide, resend, recall, inView, toBill }: { inView?: boolean; toBill?: boolean; shipment: Shipment | ClientShipment; decide?: TransferDecide; resend?: TransferResend; recall?: TransferRecall }) {
  const toCargo = 'cargoId' in shipment ? shipment : null
  const codes = shipment.items.reduce((sum, item) => sum + item.count, 0)
  const decided = shipment.status === 'sent' ? '' : dateTimeText(shipment.decidedAt)
  const note = shipment.status === 'rejected' ? shipment.note.trim() : ''
  const states = shipment.items.map((item) => itemState(item, shipment))
  const mixed = states.some((state) => state.status !== states[0].status)
  const pending = states.some((state) => state.status === 'sent')
  // Причина отказа строки — только когда решения строк разные: иначе она одна, над составом.
  const why = (state: (typeof states)[number]) => !mixed || state.status !== 'rejected' || !state.note.trim() ? ''
    : state.bySystem ? `Отклонила система: ${state.note.trim()}` : `Причина: «${state.note.trim()}»`
  return <li className="mk-transfer" ref={inView ? scrollToCard : undefined}>
    <div className="mk-transfer-head">
      <p className="mk-transfer-bill">Накладная № {toCargo?.directId ?? shipment.id}</p>
      <ShipmentBadge status={shipment.status} items={shipment.items} />
    </div>
    {decide ? <p className="mk-transfer-to">{shipment.clientName}</p>
      : toCargo ? <p className="mk-transfer-to">{toCargo.cargoName}{toCargo.cargoDeleted && <small> · логистика удалена</small>}</p>
      : 'clientDeleted' in shipment && <p className="mk-transfer-to">{shipment.clientName}{shipment.clientDeleted && <small> · клиент удалён</small>}</p>}
    <dl className="mk-transfer-time">
      <dt>Отправлено</dt><dd>{dateTimeText(shipment.createdAt)}</dd>
      {toCargo?.changedAt && <><dt>Изменено</dt><dd>{dateTimeText(toCargo.changedAt)}</dd></>}
      {decided && <><dt>{shipment.status === 'rejected' ? 'Отклонено' : 'Принято'}</dt><dd>{decided}</dd></>}
    </dl>
    {note && <p className="mk-transfer-note">{shipment.rejectedBySystem ? `Отклонила система: ${note}` : `Причина: «${note}»`}</p>}
    <TransferItems codes={codes} rows={shipment.items.map((item, at) => ({ name: item.name, article: item.article, sizes: item.sizes, count: itemCountText(item),
      state: mixed ? states[at].status : undefined, note: [why(states[at]), missingText(item)].filter(Boolean).join(' ') }))} />
    <div className="mk-transfer-acts">
      {decide && pending && <Button size="sm" icon={<CheckIcon size={14} />} aria-label={`Принять накладную № ${shipment.id}`} disabled={decide.busy !== null} onClick={decide.onAccept}>Принять</Button>}
      {decide?.onUndo && <Button size="sm" variant="secondary" icon={<UndoIcon size={14} />} aria-label={`Отменить приёмку накладной № ${shipment.id}`} loading={decide.busy === `undo${shipment.id}`} disabled={decide.busy !== null} onClick={decide.onUndo}>Отменить приёмку</Button>}
      {resend && <Button size="sm" variant="secondary" className="mk-transfer-go" icon={<RedoIcon size={14} />} disabled={!resend.ready} data-tip={resend.ready ? undefined : 'Сначала нанесите коды'} onClick={resend.onResend}>Отправить снова</Button>}
      {recall && pending && <Button size="sm" variant="secondary" icon={<UndoIcon size={14} />} aria-label={`Отозвать накладную № ${shipment.id}`} loading={recall.busy === `bill${shipment.id}`} disabled={recall.busy !== null} onClick={recall.onRecall}>Отозвать накладную</Button>}
      {toBill && toCargo?.directId && <Link className="secondary sm mk-transfer-go" href={paths.importerShipments({ id: toCargo.directId })}><ExternalIcon size={14} />Открыть в приёмке</Link>}
      {/* На кнопке — «Накладная»: полная подпись рядом с соседней кнопкой в панель не помещается; она — в подсказке и для скринридера. */}
      {toCargo && <a className="secondary sm mk-transfer-waybill" href={shipmentsApi.waybillUrl(shipment.id)} download aria-label="Скачать накладную" data-tip="Скачать накладную"><DownloadIcon size={14} />Накладная</a>}
    </div>
  </li>
}

// Почему вернули коды — без того, что вернули.
const returnedWhy = (codes: ReturnedCodes) => codes.bySystem ? returnedText(codes) : codes.note.trim() && `Причина: «${codes.note.trim()}»`

// Передачи логиста импортёру во вкладке «Передачи» — по его складу (rows — строки этого заказа), до трёх карточек: что импортёр
// вернул, что ждёт его приёмки и что он принял. busy — идущий запрос страницы (recalling);
// orderWaits — в заказе есть строки, ждущие приёмки: «Отправить снова» недоступна.
function ImporterCards({ rows, busy, orderWaits, onResend, onRecall }: { rows: CargoStockRow[]; busy: number | string | null; orderWaits: boolean; onResend: (rows: CargoStockRow[]) => void; onRecall: (rows: CargoStockRow[]) => void }) {
  const back = rows.flatMap((row) => row.returned ? [{ row, codes: row.returned }] : [])
  const sent = rows.filter((row) => row.sent > 0), accepted = rows.filter((row) => row.accepted > 0)
  // Под именем импортёра — и номера накладных ему (старый сервер их не отдаёт).
  const cardTime = (text: string, bills: (string | undefined)[]) => [text, listed(bills).length > 0 && billNote(listed(bills).join(', '))].filter(Boolean).join(' · ')
  // Причина у всех строк одна — один раз над строками, у строк — только неприехавшие коробки; разные — у каждой своя.
  const whys = [...new Set(back.map(({ codes }) => returnedWhy(codes)))]
  const backNote = (codes: ReturnedCodes) => whys.length > 1 ? returnedText(codes) : codes.boxes?.length && !codes.bySystem ? returnedText({ ...codes, note: '' }) : ''
  return <>
    {back.length > 0 && <ImporterCard badge={<ShipmentBadge status="rejected" label="Вернул импортёр" />} time={[...new Set(back.map(({ codes }) => `Возвращено ${dateTimeText(codes.at)}`))].join('; ')}
      why={whys.length === 1 ? whys[0] : ''} items={back.map(({ row, codes }) => ({ row, who: codes.importerName, count: codes.count, note: backNote(codes) }))}>
      <Button size="sm" icon={<RedoIcon size={14} />} disabled={busy !== null || orderWaits} data-tip={orderWaits ? ACCEPT_FIRST : undefined} onClick={() => onResend(back.map(({ row }) => row))}>Отправить снова</Button>
    </ImporterCard>}
    {sent.length > 0 && <ImporterCard badge={<ShipmentBadge status="sent" label="Ждёт импортёра" />} time={cardTime('Отправлено импортёру', sent.map((row) => row.sentBills))} items={sent.map((row) => ({ row, who: row.sentTo, count: row.sent }))}>
      <Button size="sm" variant="secondary" icon={<UndoIcon size={14} />} loading={busy === 'importer'} disabled={busy !== null} onClick={() => onRecall(sent)}>Вернуть от импортёра</Button>
    </ImporterCard>}
    {accepted.length > 0 && <ImporterCard badge={<ShipmentBadge status="accepted" />} time={cardTime('Принято импортёром', accepted.map((row) => row.acceptedBills))} items={accepted.map((row) => ({ row, who: row.acceptedBy, count: row.accepted }))} />}
  </>
}

// Карточка передачи импортёру: who — имя импортёра (старый сервер его не отдаёт), count — кодов строки, note — пояснение под ней.
function ImporterCard({ badge, time, why, items, children }: { badge: ReactNode; time: string; why?: string; items: { row: CargoStockRow; who?: string; count: number; note?: string }[]; children?: ReactNode }) {
  return <li className="mk-transfer">
    <div className="mk-transfer-head"><p className="mk-transfer-cargo">{[...new Set(items.map((item) => item.who || 'Импортёр'))].join(', ')}</p>{badge}</div>
    <p className="mk-transfer-time">{time}</p>
    {why && <p className="mk-transfer-note">{why}</p>}
    <TransferItems codes={items.reduce((sum, item) => sum + item.count, 0)}
      rows={items.map(({ row, count, note }) => ({ name: row.name, article: row.article, sizes: row.sizes, count: formatRuNumber(count), note }))} />
    <div className="mk-transfer-acts">{children}</div>
  </li>
}

// Окошко причины отказа (выбранных строк, передачи кодов у карго): причина обязательна, до 500 знаков.
// busy — запрос идёт, окно открыто до ответа: «Отклонить» с индикатором, отменить и отправить ещё раз нельзя. text — чем
// отказ кончится (нет — без пояснения). action — подпись кнопки.
export function RejectDialog({ title, text, action = 'Отклонить', busy, onCancel, onReject }: { title: string; text?: string; action?: string; busy?: boolean; onCancel: () => void; onReject: (note: string) => void }) {
  const [note, setNote] = useState('')
  const ready = note.trim() !== ''
  return <Modal title={title} width={440} onClose={onCancel}
    footer={<>
      <Button variant="secondary" icon={<CloseIcon />} disabled={busy} onClick={onCancel}>Отмена</Button>
      <Button type="submit" form="mk-reject-form" icon={<BanIcon />} disabled={!ready} loading={busy}>{action}</Button>
    </>}>
    {text && <p className="mk-marks-note">{text}</p>}
    <form id="mk-reject-form" onSubmit={(event) => { event.preventDefault(); if (ready && !busy) onReject(note.trim()) }}>
      <label>Причина
        <textarea value={note} maxLength={500} rows={3} required autoFocus onChange={(event) => setNote(event.target.value)} />
      </label>
    </form>
  </Modal>
}

// Окошко «+» у владельца отправленного заказа: сколько строк попросить добавить (1–200).
function AskRows({ onAsk }: { onAsk: (count: number) => void }) {
  const [text, setText] = useState('')
  const count = Number(text), ready = Number.isInteger(count) && count >= 1 && count <= 200
  return <form className="mk-add-rows" onSubmit={(event) => { event.preventDefault(); if (ready) onAsk(count) }}>
    <label>Сколько строк<input type="number" min={1} max={200} required autoFocus value={text} onChange={(event) => setText(event.target.value)} /></label>
    <Button type="submit" disabled={!ready}>Попросить</Button>
  </form>
}

// Пустое «Наименование» — как на сервере: после обрезки пробелов.
const blankName = (row: MarkingRow) => !row.cells.name?.value?.trim()

// Количества связаны: у одного — что в файле у остальных той же строки (названия — как в шапке таблицы); не количество и
// добавленная вручную строка (в файле её нет) — нет.
function linkedSources(result: MarkingResult, row: MarkingRow, key: string) {
  if (!QTY_KEYS.includes(key) || row.added) return undefined
  return result.fields.filter((field) => field.key !== key && QTY_KEYS.includes(field.key) && row.cells[field.key])
    .map((field) => ({ title: SHORT_TITLES[field.key] ?? field.title, source: row.cells[field.key].source, from: row.cells[field.key].from }))
}

// Ячейка с tabIndex 0 (roving tabindex, `${index}|${key}`): активная, если видна; иначе первая видимая ячейка таблицы
// (fields — видимые столбцы; shown — строки на экране: индекс → позиция, по порядку таблицы).
function tabStop(result: MarkingResult, fields: MarkingField[], shown: ReadonlyMap<number, number>, active: CellRef | null): string {
  if (active && shown.has(active.index) && fields.some((field) => field.key === active.key) && result.rows[active.index]?.cells[active.key]) return `${active.index}|${active.key}`
  for (const index of shown.keys()) {
    const field = fields.find((item) => result.rows[index].cells[item.key])
    if (field) return `${index}|${field.key}`
  }
  return ''
}

// Подпись чипа фильтра столбца (title — короткое название поля): «Верх: в файле “кожа” · вопросы»; 2–3 значения —
// через запятую, больше — «N значений»; «содержит “…”»; пустой текст — «(пусто)»; ни значений, ни условий — «все».
function filterLabel(title: string, filter: ColFilter) {
  const texts = filter.texts ?? []
  const quoted = texts.length > 3 ? `${texts.length} ${plural(texts.length, 'значение', 'значения', 'значений')}`
    : texts.map((text) => text.trim() ? `“${text.trim()}”` : '(пусто)').join(', ')
  const contains = filter.contains?.trim()
  const parts: string[] = []
  if (quoted || contains) parts.push(`${filter.by === 'source' ? 'в файле' : 'значение'} ${[quoted, contains && `содержит “${contains}”`].filter(Boolean).join(' ')}`)
  if (filter.asksOnly) parts.push('вопросы')
  return `${title}: ${parts.join(' · ') || 'все'}`
}

type FilterProps = {
  result: MarkingResult
  field: MarkingField
  // Фильтр этого столбца, если уже стоит: окошко открывается с его состоянием.
  initial: ColFilter | null
  // Строки, видимые по фильтру строк и фильтрам остальных столбцов (индексы в result.rows), — из них список значений
  // и «Показать N».
  rows: number[]
  onApply: (filter: ColFilter) => void
  onCancel: () => void
}

// Окошко фильтра столбца: по значению в таблице (по умолчанию) или тексту в файле, «Содержит…» (сужает список и само условие),
// «Только вопросы», список значений с галочками (число — вопросов или ячеек; сколько уже решено), «Показать N и выделить».
function ColumnFilterEditor({ result, field, initial, rows, onApply, onCancel }: FilterProps) {
  // Числа в окошке — по строкам фильтра строк (rows), как «Показать N».
  const asks = rows.filter((index) => result.rows[index].cells[field.key]?.status === 'ask').length
  const [by, setBy] = useState<'source' | 'value'>(initial?.by ?? 'value')
  const [query, setQuery] = useState(initial?.contains ?? '')
  // По умолчанию — только вопросы, если они в столбце есть.
  const [asksOnly, setAsksOnly] = useState(asks > 0 && (initial ? Boolean(initial.asksOnly) : true))
  // Отмеченные значения (ключи sourceKey); undefined — все, в том числе появившиеся потом. Прежний фильтр по
  // отдельным значениям (texts) — его отметки.
  const [checked, setChecked] = useState<ReadonlySet<string> | undefined>(initial?.texts ? initial.values : undefined)
  const all = filterOptions({ ...result, rows: rows.map((index) => result.rows[index]) }, field.key, by)
  const list = all.filter((option) => (!asksOnly || option.asks > 0) && option.key.includes(sourceKey(query)))
  const isOn = (key: string) => !checked || checked.has(key)
  const on = list.filter((option) => isOn(option.key))
  // Отмечено всё, что есть в столбце (фильтры других столбцов могли убрать из списка неотмеченное), — условия по
  // значениям нет, как «(Выделить все)» в Excel.
  const everyOn = all.every((option) => isOn(option.key))

  // Отметить или снять значения keys; отмечены все значения столбца — снова «все» (undefined).
  function toggle(keys: string[], value: boolean) {
    const next = new Set(checked ?? all.map((option) => option.key))
    for (const key of keys) {
      if (value) next.add(key)
      else next.delete(key)
    }
    setChecked(all.every((option) => next.has(option.key)) ? undefined : next)
  }

  const contains = query.trim()
  const filter: ColFilter = {
    field: field.key, by, asksOnly, contains: contains || undefined, manual: true,
    values: everyOn && !contains ? undefined : new Set(on.map((option) => option.key)),
    texts: on.length < list.length ? on.map((option) => option.text) : undefined,
  }
  const n = rows.filter((index) => matchesColumnFilter(result.rows[index], filter)).length

  return <>
    <Segmented role="radiogroup" label="Фильтровать по" value={by} onChange={(next) => { setBy(next); setChecked(undefined) }} options={[
      { value: 'value', label: 'Значение в таблице' }, { value: 'source', label: 'Текст в файле' },
    ]} />
    <SearchField value={query} onChange={setQuery} label="Содержит" placeholder="Содержит…" autoFocus autoComplete="off" />
    <label className="mk-filter-check"><input type="checkbox" checked={asksOnly} disabled={asks === 0}
      onChange={(event) => setAsksOnly(event.target.checked)} />Только вопросы · {asks}</label>
    <div className="mk-filter-list" role="group" aria-label="Значения">
      {list.length === 0 ? <p className="mk-pop-empty">{NOTHING_FOUND_SHORT}</p> : <>
        <label className="mk-filter-check"><input type="checkbox" checked={on.length === list.length}
          ref={(element) => { if (element) element.indeterminate = on.length > 0 && on.length < list.length }}
          onChange={() => toggle(list.map((option) => option.key), on.length < list.length)} />(Выделить все)</label>
        {list.map((option) => {
          const decided = option.cells - option.asks
          return <label key={option.key} className="mk-filter-check">
            <input type="checkbox" checked={isOn(option.key)} onChange={(event) => toggle([option.key], event.target.checked)} />
            <span className="mk-filter-text">{option.text.trim() ? `«${option.text.trim()}»` : '(пусто)'}</span>
            {/* Только вопросы — число вопросов, остальные ячейки с этим текстом уже решены; иначе число — все ячейки.
                Вопросов нет совсем — просто «решено». */}
            {decided > 0 && <small>{option.asks === 0 ? 'решено' : asksOnly ? `ещё ${decided} решено` : `${decided} решено`}</small>}
            <span className="mk-filter-n">{asksOnly ? option.asks : option.cells}</span>
          </label>
        })}
      </>}
    </div>
    <div className="mk-filter-foot">
      <Button variant="secondary" size="sm" icon={<CloseIcon size={14} />} onClick={onCancel}>Отмена</Button>
      <Button size="sm" icon={<FilterIcon size={14} />} disabled={n === 0} onClick={() => onApply(filter)}>Показать {n} и выделить</Button>
    </div>
  </>
}

// Откуда значение ячейки — для вкладки «Строка».
function cellOrigin(cell: MarkingCell, added = false) {
  if (cell.status === 'ask') return 'вопрос'
  if (cell.status === 'ai') return 'ИИ'
  if (cell.by === BY_HUMAN) return 'человек'
  if (isByRule(cell)) return 'по правилу'
  if (cell.by === BY_CALC) return 'расчёт'
  return cell.status === 'fixed' ? 'словарь' : added ? 'вручную' : 'из файла'
}

// Столбец файла из cell.from (сервер: «L «CTN 箱», клиент LS7721», «C (без заголовка)»): буква и остальное подписи.
// «по правилу», «по полу, …» и пусто (старые файлы) — null. Переносы строк и лишние пробелы заголовка Excel схлопываются.
function fileColumn(from?: string) {
  const match = from?.replace(/\s+/g, ' ').trim().match(/^([A-Z]{1,3})(?: (.+))?$/)
  return match ? { letter: match[1], title: match[2] ?? '' } : null
}

type QtyCheck = { ok: boolean; text: string }
// Сверка количеств строки для окошка ячейки: коробок × пар в коробке и итого пар («1 × 8 = 8» / «1 × 8 ≠ 9»).
// Какого-то числа нет — null.
function qtyCheck(row: MarkingRow): QtyCheck | null {
  const boxes = cellCount(row.cells.boxes), perBox = cellCount(row.cells.pairsPerBox), total = cellCount(row.cells.totalPairs)
  if (!boxes || !perBox || !total) return null
  const ok = boxes * perBox === total
  return { ok, text: `${boxes} × ${perBox} ${ok ? '=' : '≠'} ${total}` }
}

// Подпись пункта меню «⋯» и тихая строка под ней: почему недоступен или пояснение.
const moreText = (label: string, note: string) => <span className="mk-more-text">{label}{note && <small>{note}</small>}</span>

// Что в файле и почему — вверху окошка ячейки, по строке на поле: метка «в файле · J1 «Название столбца»» (буква
// столбца из from и строка файла), текст из файла, связанные количества, пояснение, кто из ИИ решил, что было до
// замены по фото.
function FxSource({ field, cell, linked, qty, sourceRow, added }: { added?: boolean; field: MarkingField; cell: MarkingCell; linked?: { title: string; source: string; from?: string }[]; qty?: QtyCheck | null; sourceRow: number }) {
  const from = cell.from?.trim()
  const byRule = field.rule || from?.startsWith('по правилу')
  const byGender = from?.startsWith('по полу')
  const col = fileColumn(from)
  // Подпись: слева — откуда (словами), справа — где (ячейка или строка файла, столбец).
  const where = col ? `ячейка ${col.letter}${sourceRow}${col.title ? ` · ${col.title}` : ''}` : `строка ${sourceRow}${from ? ` · ${from}` : ''}`
  const [label, at] = byRule ? [cell.by === BY_HUMAN ? 'Исправлено вручную' : 'По правилу', '']
    : byGender ? ['Определено по полу', from?.replace(/^по полу,?\s*/, '') ?? ''] : added ? ['Добавлена вручную', ''] : ['Из файла поставщика', where]
  // Столбец правила ещё пуст: одна подпись «По правилу» ничего не сообщает.
  if (byRule && !cell.value && !cell.source.trim() && !cell.note && !cell.was && !linked?.length && !qty) return null
  return <div className="mk-pop-source">
    <small className="mk-pop-from"><span>{label}</span>{at && <span className="mk-pop-at">{at}</span>}</small>
    {cell.source.trim() ? <span className="mk-pop-source-text">{cell.source}</span> : !byRule && !byGender && !added && !cell.note && <small>не указано</small>}
    {linked?.map((item) => {
      const column = fileColumn(item.from)
      const text = item.source.trim() || 'не указано'
      return <small key={item.title} className="mk-pop-linked"><span>{`${item.title}: `}<b>{text}</b></span>
        {column && <span className="mk-pop-at">{`${column.letter}${sourceRow}${column.title ? ` · ${column.title}` : ''}`}</span>}</small>
    })}
    {/* Итог сверки количеств: сходится — галочка и «=», нет — «≠» тоном предупреждения. */}
    {qty && <small className={qty.ok ? 'mk-pop-qty' : 'mk-pop-qty warn'}>{qty.ok && <CheckIcon size={14} />}{qty.text}</small>}
    {cell.note && <small>{cell.note}</small>}
    {cell.status === 'ai' && cell.by && <small>Решил ИИ: {cell.by}</small>}
    {cell.was && <small>ИИ заменил по фото, было: {cell.was}</small>}
  </div>
}

// Строк в подписи замечания; дальше — «… (N)».
const ROWS_SHOWN = 4

// Сервер шлёт строки файла (sourceRow) — показываем номера строк таблицы (с 1, index — в result.rows);
// строки нет в таблице — номер как есть, index -1.
const tableRows = (result: MarkingResult, rows: number[]) => rows.map((sourceRow) => {
  const index = result.rows.findIndex((row) => row.sourceRow === sourceRow)
  return { index, no: index >= 0 ? index + 1 : sourceRow }
})

// «Строка 5» / «Строки 90, 91, 92, 112… (14)».
function rowsLabel(result: MarkingResult, rows: number[]) {
  const head = tableRows(result, rows.slice(0, ROWS_SHOWN)).map(({ no }) => no).join(', ')
  return `${rows.length === 1 ? 'Строка' : 'Строки'} ${head}${rows.length > ROWS_SHOWN ? `… (${rows.length})` : ''}`
}

// Предложение группы, если оно меняет значение; совпадает с текущим — нет предложения.
const newSuggestion = (group: RemarkGroup) => group.suggestion && group.suggestion !== group.value ? group.suggestion : undefined

// Группы для «Принять все подсказки»: с предложением, меняющим значение, и без общих строк того же поля с группой,
// принятой раньше по порядку (две подсказки в одну ячейку — вторая затёрла бы первую; такая остаётся неразобранной).
function acceptable(groups: RemarkGroup[]) {
  const taken = new Set<string>()
  return groups.filter((group) => {
    if (!newSuggestion(group)) return false
    const cells = group.rows.map((row) => `${group.field}|${row}`)
    if (cells.some((cell) => taken.has(cell))) return false
    cells.forEach((cell) => taken.add(cell))
    return true
  })
}

type GroupProps = {
  result: MarkingResult
  group: RemarkGroup
  // Номер строки — прокрутить к ячейке поля в этой строке (index в result.rows; нет ячейки — к номеру строки) и подсветить.
  onJump: (index: number) => void
  onAccept: () => void
  onKeep: () => void
  onPick: (value: string) => void
  // Заказ только для чтения (клиент, отправлен на модерацию) — без действий.
  readOnly?: boolean
}

// Группа замечаний (одно поле, одно текущее значение, одно предложение): строки — ссылками, поле, первое пояснение
// (остальные — под «ещё N пояснений»); справа — «текущее → предложение» и принять, выбрать другое значение для всех
// строк группы (окошко) или оставить как есть.
function RemarkGroupItem({ result, group, onJump, onAccept, onKeep, onPick, readOnly }: GroupProps) {
  const pop = usePopover()
  const [expanded, setExpanded] = useState(false)
  const field = result.fields.find((item) => item.key === group.field) ?? { key: group.field, title: group.field }
  const label = rowsLabel(result, group.rows)
  const many = group.rows.length > 1
  // Предложение, совпадающее с текущим значением, — не предложение: принимать нечего.
  const hint = newSuggestion(group)
  const swap = hint ? `${group.value || 'не заполнено'} → ${hint}` : ''
  const more = group.texts.length - 1
  // Окошку — ячейка группы: текущее значение и предложение сверху списка; что в файле — у строк разное, не показываем.
  const cell: MarkingCell = { source: '', value: group.value, status: 'ok', options: hint ? [hint] : undefined }
  return <li>
    <div className="mk-check-text">
      <small>{many ? 'Строки' : 'Строка'} {tableRows(result, group.rows.slice(0, ROWS_SHOWN)).map(({ index, no }, at) => <Fragment key={at}>
        {at > 0 && ', '}
        {index >= 0 ? <button type="button" className="button-link" aria-label={`Показать строку ${no}`} onClick={() => onJump(index)}>{no}</button> : no}
      </Fragment>)}{group.rows.length > ROWS_SHOWN && `… (${group.rows.length})`} · {field.title}{group.byPhoto && ' · по фото'}</small>
      {(expanded ? group.texts : group.texts.slice(0, 1)).map((text) => <span key={text}>{text}</span>)}
      {more > 0 && <button type="button" className="button-link mk-check-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {`ещё ${more} ${plural(more, 'пояснение', 'пояснения', 'пояснений')} ${expanded ? '▾' : '▸'}`}
      </button>}
    </div>
    {/* Блок действий фиксированной ширины: кнопки на одном месте во всех группах, длинное «текущее → предложение» — с многоточием. */}
    {!readOnly && <div className="mk-check-side">
      {hint && <span className="mk-check-change" title={swap}>{swap}</span>}
      <div className="mk-check-actions">
        {hint && <Button size="sm" onClick={onAccept}>Принять</Button>}
        <Button ref={pop.anchor} variant="secondary" size="sm" aria-haspopup="dialog" aria-expanded={pop.open} onClick={pop.toggle}>{hint ? 'Другое ▾' : 'Изменить ▾'}</Button>
        <Button variant="secondary" size="sm" onClick={onKeep}>Оставить</Button>
      </div>
    </div>}
    <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} role="dialog" label={field.title} width={360} className="mk-pop">
      <CellEditor field={field} rows={label} cell={cell} row={result.rows.find((row) => row.sourceRow === group.rows[0])} many={many}
        onPick={(value) => { pop.close(); onPick(value) }}
        onSave={(value) => { pop.close(); onPick(value) }} />
    </Popover>
  </li>
}

// Значок замечания в ячейке (вне порядка Tab: с клавиатуры замечания — во вкладке «Замечания»): щелчок — тексты замечаний этой ячейки (повторный щелчок, Esc, щелчок мимо, прокрутка
// таблицы — закрыть: иначе окошко поехало бы за ячейкой под закреплённые шапку и столбцы).
function RemarkBadge({ texts, label }: { texts: string[]; label: string }) {
  const pop = usePopover()
  const { anchor, open, setOpen } = pop
  useEffect(() => {
    const wrap = open ? anchor.current?.closest('.mk-table-wrap') : null
    if (!wrap) return
    const close = () => setOpen(false)
    wrap.addEventListener('scroll', close)
    return () => wrap.removeEventListener('scroll', close)
  }, [anchor, open, setOpen])
  return <>
    <button ref={pop.anchor} type="button" className="mk-remark-badge" tabIndex={-1} aria-label={label} aria-haspopup="dialog" aria-expanded={pop.open} onClick={pop.toggle}>
      <InfoIcon size={12} />
    </button>
    <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} role="dialog" label="Замечание проверки" width={280} className="mk-remark-pop">
      {texts.map((text) => <p key={text}>{text}</p>)}
    </Popover>
  </>
}

// Без учёта регистра и ё/е — для поиска по списку.
const norm = (text: string) => text.toLowerCase().replace(/ё/g, 'е')

type EditorProps = {
  field: MarkingField
  // Подпись строк в шапке: «строка 5» (номер в таблице, с 1) или строки группы замечаний.
  rows: string
  cell: MarkingCell
  // Открытая строка и пойдёт ли ответ в другие строки — для подсказки под текстовым полем (cellHint).
  row?: MarkingRow
  many?: boolean
  // Окошко открыто печатным символом на ячейке: с него начинается поиск по списку (у текстового поля — новый текст).
  initialQuery?: string
  // Откуда значение (FxSource) — сразу под шапкой; нет — без него (окошко группы замечаний).
  source?: ReactNode
  // Выбор пункта (щелчок, Enter, цифра) и сохранение текста; куда пойдёт значение (одна ячейка или всё выделенное) —
  // решает родитель.
  onPick: (value: string) => void
  onSave: (value: string) => void
  // Поле правила: значения правила для готовых вариантов, строки, которым достанется ответ, и сохранение строк «размер — код» ТН ВЭД.
  rule?: { values?: MarkingRuleValues; rows: MarkingRow[]; saveLines: (lines: SizeLine[]) => void }
  // Управление списком поля (импортер, администратор): добавить значение (ответ — как оно записано в списке, null — не
  // вышло), переименовать и удалить добавленное (false — не вышло или передумали). Нет — только выбор из списка.
  list?: {
    add: (value: string) => Promise<string | null>
    rename: (from: string, to: string) => Promise<boolean>
    remove: (value: string) => Promise<boolean>
  }
}

// Пункты списка поля по запросу: все слова запроса входят в пункт (без учёта регистра и ё/е). Не список — пусто.
function listOptions(field: MarkingField, cell: MarkingCell, query: string) {
  const words = norm(query).split(/\s+/).filter(Boolean)
  return field.options ? selectOptions(cell.options, field.options).filter((option) => words.every((word) => norm(option).includes(word))) : []
}

// Под текстовым полем: как понято набранное и что в нём не так (cellHint), меняется при вводе. Экранный чтец читает это
// как описание поля (aria-describedby), без объявления на каждую букву. Сказать нечего — пустой блок (скрыт в CSS).
function CellHint({ id, field, lines }: { id: string; field: string; lines: HintLine[] }) {
  const box = useRef<HTMLDivElement>(null)
  const said = lines.map((line) => line.text).join('\n')
  // Высота окошка меняется, а Popover размещает его заново только при прокрутке и resize: открытое вверх наползло бы
  // на ячейку и ушло за низ экрана. Событие прокрутки самой подсказки — сигнал разместить (до отрисовки).
  useLayoutEffect(() => { box.current?.dispatchEvent(new Event('scroll')) }, [said])
  return <div ref={box} id={id} className={field === 'sizes' ? 'mk-pop-hint live' : 'mk-pop-hint'}>
    {lines.map(({ text, tone }, index) => <span key={index} className={tone && `mk-pop-qty ${tone}`}>{tone === 'ok' && <CheckIcon size={14} />}{text}</span>)}
  </div>
}

// Окошко ячейки: выбор из списка сайта (с поиском) или правка текста. Список: стрелки — по пунктам, Enter — выбрать;
// при вводе подсвечен первый найденный; цифры 1–9 при пустом поиске — N-й предложенный вариант.
function CellEditor({ field, rows, cell, row, many, initialQuery, source, onPick, onSave, rule, list: manage }: EditorProps) {
  const id = useId()
  const text = useRef<HTMLInputElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const renameText = useRef<HTMLInputElement>(null)
  // Ответ сервера приходит после перерисовок — выбор добавленного значения идёт через свежий onPick.
  const pick = useEvent(onPick)
  // Идёт запрос к списку (кнопки недоступны); renaming — добавленное значение, вместо которого строка с полем ввода.
  const [busy, setBusy] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [query, setQuery] = useState(initialQuery ?? '')
  // Набранное в текстовом поле — для подсказки (само поле неуправляемое); null — ещё не трогали, в поле значение ячейки.
  const [draft, setDraft] = useState(initialQuery ?? null)
  const hint = field.options ? [] : cellHint(field.key, draft ?? cell.value, row, many)
  // Что делать в окошке: у списка — выбрать (добавить своё — только кто управляет списком), у поля — что вписать.
  const help = field.options ? { text: manage && !field.fixed ? 'Выберите из списка или впишите своё — его можно добавить' : 'Выберите из списка', example: '' } : cellHelp(field.key)
  const choices = rule && row ? ruleChoices(rule.values, field.key, row) : []
  // ТН ВЭД — строками «размер — код» (SizeLinesEditor).
  const [lines] = useState(() => rule && row && field.key === 'tnved' ? openLines(row) : null)
  // Подсвеченный пункт списка. При открытии — текущее значение ячейки, если оно есть в списке (список прокручен к нему,
  // стрелки идут от него); иначе ничего — не первый пункт: Enter залил бы им всё выделенное. Открыто с текстом
  // поиска — первый найденный, как при вводе.
  const [hl, setHl] = useState<string | null>(() => {
    if (!field.options) return null
    if (initialQuery?.trim()) return listOptions(field, cell, initialQuery)[0] ?? null
    return cell.value && selectOptions(cell.options, field.options).includes(cell.value) ? cell.value : null
  })
  const words = norm(query).split(/\s+/).filter(Boolean)
  const options = listOptions(field, cell, query)
  const active = hl === null ? -1 : options.indexOf(hl)

  // Рамку подсвеченного пункта показываем только после стрелок; ввод в поиск её прячет.
  const [keyNav, setKeyNav] = useState(false)
  useEffect(() => {
    if (active >= 0) document.getElementById(`${id}-${active}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active, id])

  // При открытии — текущее значение посередине списка. Окошко размещает Popover в своём useLayoutEffect (после этого,
  // и список может ещё сжаться под --popover-max) — поэтому в следующем кадре, до отрисовки. Двигаем только список.
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      const box = list.current, item = active >= 0 ? document.getElementById(`${id}-${active}`) : null
      // Высота списка при открытии — его минимум: поиск сужает список, а окошко (открытое вверх) не уезжает от ячейки.
      if (box?.offsetHeight) box.style.minHeight = `${box.offsetHeight}px`
      if (!box || !item) return
      const at = item.getBoundingClientRect(), view = box.getBoundingClientRect()
      box.scrollTop += at.top - view.top - (box.clientHeight - at.height) / 2
    })
    return () => cancelAnimationFrame(frame)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Пустой запрос — предложенные отдельной группой сверху (подписи и черта — только для глаз, не пункты списка).
  const suggested = words.length ? 0 : new Set(cell.options ?? []).size
  const grouped = suggested > 0

  // Добавить набранное в список — если такого пункта ещё нет.
  const typed = query.trim()
  const canAdd = Boolean(manage) && typed !== '' && !options.some((option) => norm(option) === norm(typed))
  // Переименовать — только добавленные; удалить — любое значение, у закрытого поля (fixed) — только добавленные.
  const added = new Set(manage ? field.added ?? [] : [])
  const removable = (option: string) => Boolean(manage) && (!field.fixed || added.has(option))

  // Запрос к списку — кнопки недоступны; потом фокус в поиск (стрелки и Enter снова работают), неудачное
  // переименование — обратно в его поле.
  // Окошко закрыли (Esc, другая ячейка), пока ждали ответ, — значение остаётся в списке, но в ячейку не ставится
  // и фокус не трогаем: pick записал бы его в прежнее выделение и закрыл бы новое окошко.
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  async function run<T>(job: () => Promise<T>): Promise<T> {
    setBusy(true)
    try { return await job() } finally { setBusy(false) }
  }
  async function add() {
    if (!manage || busy) return
    const value = await run(() => manage.add(typed))
    if (!mounted.current) return
    search.current?.focus()
    if (value !== null) pick(value)
  }
  async function rename(from: string, to: string) {
    if (!manage || busy) return
    if (to.trim() !== from && !(await run(() => manage.rename(from, to.trim())))) { if (mounted.current) renameText.current?.focus(); return }
    if (!mounted.current) return
    setRenaming(null); search.current?.focus()
  }
  async function remove(value: string) {
    if (!manage || busy) return
    await run(() => manage.remove(value))
    if (mounted.current) search.current?.focus()
  }

  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setKeyNav(true)
      const next = options.length === 0 ? -1 : active < 0 ? (step > 0 ? 0 : options.length - 1) : (active + step + options.length) % options.length
      setHl(options[next] ?? null)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (options[active]) onPick(options[active])
      else if (options.length === 0 && canAdd) void add()
    } else if (/^[1-9]$/.test(event.key) && query === '' && !event.ctrlKey && !event.metaKey && !event.altKey && Number(event.key) <= suggested) {
      // Пока поиск пуст — цифра выбирает предложенный вариант; после первого символа цифры идут в текст поиска.
      event.preventDefault()
      onPick(options[Number(event.key) - 1])
    }
  }

  return <>
    <p className="mk-pop-head"><b>{field.title}</b><span>{rows}</span></p>
    {source}
    {help && <p id={`${id}-help`} className="mk-pop-help">{help.text}</p>}
    {field.options ? <>
      {/* Вид — как у SearchField (.dir-search), но без него: тот гасит Esc (preventDefault), и окошко бы не закрывалось. */}
      <label className="dir-search">
        <SearchIcon />
        <input ref={search} role="combobox" aria-expanded="true" aria-controls={`${id}-list`} aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined} aria-label="Поиск по списку" aria-describedby={`${id}-help`} placeholder="Поиск по списку"
          autoFocus autoComplete="off" value={query} onFocus={(event) => { const end = event.target.value.length; event.target.setSelectionRange(end, end) }}
          onChange={(event) => { const next = event.target.value; setQuery(next); setHl(next.trim() ? listOptions(field, cell, next)[0] ?? null : null); setKeyNav(false) }} onKeyDown={keys} />
      </label>
      {/* Щелчок по списку (пункту, подписи, отступу) не забирает фокус у поиска — стрелки и Esc продолжают работать. */}
      <div ref={list} id={`${id}-list`} role="listbox" aria-label={field.title} tabIndex={-1} className={keyNav ? 'mk-pop-list keys' : 'mk-pop-list'} onMouseDown={(event) => event.preventDefault()}>
        {options.length === 0 && <p className="mk-pop-empty">{NOTHING_FOUND_SHORT}</p>}
        {grouped && <p className="menu-label" aria-hidden="true">Предложенные</p>}
        {options.map((option, index) => <Fragment key={option}>
          {grouped && index === suggested && <><hr aria-hidden="true" /><p className="menu-label" aria-hidden="true">Весь список</p></>}
          {renaming === option
            // Переименование: своё поле ввода — щелчок по нему ставит курсор (у списка mousedown погашен).
            ? <div className="mk-pop-text mk-pop-rename" onMouseDown={(event) => event.stopPropagation()}>
              <input ref={renameText} autoFocus aria-label={`Новое название «${option}»`} defaultValue={option}
                onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void rename(option, event.currentTarget.value) } }} />
              <Button size="sm" icon={<SaveIcon size={14} />} loading={busy} onClick={() => void rename(option, renameText.current?.value ?? '')}>Сохранить</Button>
            </div>
            : removable(option)
              // Пункт с кнопками: кнопки рядом с пунктом, а не внутри (содержимое option экранный чтец не объявляет);
              // строка-обёртка выглядит как пункт.
              ? <div role="none" className={option === cell.value ? 'menu-item mk-pop-row active' : 'menu-item mk-pop-row'}>
                <div id={`${id}-${index}`} role="option" aria-selected={index === active} onClick={() => onPick(option)}>
                  {option}{option === cell.value && <CheckIcon size={16} />}
                </div>
                <span className="mk-pop-acts">
                  {added.has(option) && <IconButton size="xs" tone="ghost" label={`Переименовать «${option}»`} disabled={busy}
                    onClick={() => setRenaming(option)}><EditIcon size={14} /></IconButton>}
                  <IconButton size="xs" tone="danger" label={`Удалить «${option}»`} disabled={busy}
                    onClick={() => void remove(option)}><TrashIcon size={14} /></IconButton>
                </span>
              </div>
              : <div id={`${id}-${index}`} role="option" aria-selected={index === active}
                className={option === cell.value ? 'menu-item active' : 'menu-item'} onClick={() => onPick(option)}>
                {option}{option === cell.value && <CheckIcon size={16} />}
              </div>}
        </Fragment>)}
        {canAdd && <button type="button" className="menu-item" disabled={busy} onClick={() => void add()}>{`Добавить «${typed}» в список`}</button>}
      </div>
    </> : <>{rule && lines ? <SizeLinesEditor rows={rows} initial={lines} targets={many ? rule.rows : []} query={initialQuery}
      onSave={rule.saveLines} onClear={!many && cell.value && lines.some(({ code }) => code) ? () => onSave('') : undefined} /> : <><div className="mk-pop-text">
      <input ref={text} autoFocus aria-label={`${field.title}, ${rows.toLowerCase()}`} defaultValue={initialQuery ?? cell.value}
        aria-describedby={help ? `${id}-help ${id}-hint` : undefined} placeholder={help?.example} autoComplete="off"
        className={hint.some(({ tone }) => tone === 'warn') ? 'field-warn' : undefined} onChange={(event) => setDraft(event.target.value)}
        // Поле правила с частичным значением («…; 40–45: ?») дописывают, а набранный на ячейке символ продолжают — курсор
        // в конец, а не выделение всего текста.
        onFocus={(event) => { const input = event.target; if (initialQuery !== undefined || (field.rule && input.value)) input.setSelectionRange(input.value.length, input.value.length); else input.select() }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') { event.preventDefault(); onSave(event.currentTarget.value) }
        }} />
      <Button icon={<SaveIcon />} onClick={() => onSave(text.current?.value ?? '')}>Сохранить</Button>
    </div>
    <CellHint id={`${id}-hint`} field={field.key} lines={hint} /></>}
    {choices.length > 0 && <RuleChoices choices={choices} current={cell.value} onPick={onSave} />}
    {/* Вопрос в тексте (лишнее в артикуле) с вариантом сервера: щелчок — ответ вариантом; оставить как есть — «Сохранить». */}
    {cell.status === 'ask' && cell.options?.length ? <>
      <p className="menu-label">Предложенные</p>
      {cell.options.map((option) => <button key={option} type="button" className="menu-item" onClick={() => onSave(option)}>{option}</button>)}
    </> : null}
    </>}
  </>
}
