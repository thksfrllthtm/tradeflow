import { Fragment, KeyboardEvent, MouseEvent, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button, IconButton } from '@/shared/components/Button/Button'
import { NOTHING_FOUND_SHORT } from '@/shared/components/EmptyState/EmptyState'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, ChevronUpIcon, CloseIcon, DownloadIcon, FilterIcon, InfoIcon, MoreIcon, RedoIcon, SearchIcon, UndoIcon } from '@/shared/components/icons'
import { PhotoLightbox } from '@/shared/components/PhotoLightbox/PhotoLightbox'
import { Menu, MenuItem, Popover, usePopover } from '@/shared/components/Popover/Popover'
import { ProgressBar } from '@/shared/components/ProgressBar/ProgressBar'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { Toast } from '@/shared/components/Toast/Toast'
import { errorMessage } from '@/shared/lib/errorMessage'
import { plural } from '@/shared/lib/plural'
import { Link } from '@/shared/router/Link'
import { paths } from '@/shared/router/router'
import { User, isAdmin } from '@/shared/types/user'
import { MarkingCell, MarkingCheck, MarkingField, MarkingFile, MarkingRemark, MarkingResult, MarkingRow, markingApi } from './markingApi'
import { AskGroup, BY_CALC, count as cellCount, BY_HUMAN, BY_MEMORY, ColumnFilter, RemarkGroup, RowFilter, applyEdit, applyToRows, askByField, askGroups, canRemember, clearToAsk, countDecisions, countStatuses, fillRows, filterOptions, groupRemarks, humanValues, initialFields, isByRule, isGreenFix, matchesColumnFilter, mergeRuleCells, nextGroup, nextPanelGroup, PanelItem, panelItems, remarkCells, remarkRowSet, rowMatches, selectOptions, sourceKey, stepAsk, toClipboardText } from './markingGroups'
import { MarkingPath, PathItem } from './MarkingPath'
import '@/shared/styles/list-page.css'
import './MarkingPage.css'

// Пауза после последней правки до сохранения на сервер: несколько правок подряд — один запрос.
const SAVE_DELAY = 800

// Короткие заголовки таблицы — столбцы уже; полное название — в подсказке заголовка, окошке и подписях ячеек.
const SHORT_TITLES: Record<string, string> = {
  child: 'Детская', gender: 'Пол', usage: 'Назначение', boxes: 'Коробок', pairsPerBox: 'Пар в коробке',
  document: 'Документ', producer: 'Производитель', kpved: 'КП ВЭД', tnved: 'ТН ВЭД',
}
// Связанные поля количеств: строка fx одного показывает, что в файле у остальных.
const QTY_KEYS = ['sizes', 'boxes', 'pairsPerBox', 'totalPairs']

// Закладка «Робот m-ark»: на m-ark.asia подгружает скрипт робота с нашего сайта (v — мимо кеша браузера).
const robotBookmark = () =>
  `javascript:(()=>{const s=document.createElement('script');s.src='${window.location.origin}/m-ark-robot.js?v='+Date.now();document.body.appendChild(s)})()`

// sheet — лист таблицы в момент правки: опоздавшее сохранение прежнего листа сервер отклонит (409), а не затрёт новый разбор.
type Pending = { sheet: string; rows: MarkingRow[]; remarks?: MarkingRemark[] }
type SaveState = { state: 'idle' | 'saving' | 'saved' } | { state: 'error'; message: string }
// Ячейка таблицы (индекс строки в result.rows); query — начальный текст поиска или поля (окошко открыто печатным
// символом на ячейке).
type CellRef = { index: number; key: string; query?: string }
// Выделение — строки одного столбца key (индексы в result.rows); anchor — строка, от которой тянут Shift.
type Selection = { key: string; indexes: number[]; anchor: number }
// Куда перейти программно: окошко ячейки; flash — только прокрутка и подсветка (номер строки в замечании);
// move — сделать активной, прокрутить и перевести на неё фокус, без окошка (стрелки); select — выделение вместо
// одной этой ячейки (решение целиком).
type Target = CellRef & { flash?: boolean; move?: boolean; select?: Selection }
// Фильтр столбца и что нужно для подписи чипа: texts — отмеченные значения (как написаны в файле или таблице), если
// отмечены не все из списка окошка фильтра; нет — фильтр не по отдельным значениям. manual — поставлен окошком фильтра
// (не фильтр решения из openGroup).
type ColFilter = ColumnFilter & { texts?: string[]; manual?: boolean }
const single = (cell: { index: number; key: string }): Selection => ({ key: cell.key, indexes: [cell.index], anchor: cell.index })
// Вкладка боковой панели.
type Panel = 'ask' | 'row' | 'remarks'
// Фишки фильтра строк в нижней строке; swatch — образец цвета ячеек этого вида (как в легенде), '' — пустой квадрат.
const ROW_CHIPS: { value: RowFilter; label: string; swatch: string }[] = [
  { value: 'all', label: 'Все', swatch: '' }, { value: 'ask', label: 'С вопросами', swatch: 'mk-ask' },
  { value: 'remark', label: 'С замечаниями', swatch: 'mk-swatch-remark' }, { value: 'fixed', label: 'Правки человека', swatch: 'mk-fixed' },
  { value: 'ai', label: 'ИИ', swatch: 'mk-ai' }, { value: 'replaced', label: 'ИИ заменил', swatch: 'mk-ai' },
]
// Сколько держится подсветка ячейки после перехода из замечания.
const FLASH_MS = 2000
// Запомненное этой правкой решение («С таким же текстом»); prevRemembered — что запомнили для пары раньше на этой
// странице (null — ничего). При сомнении отзываем, а не записываем: решение, запомненное до открытия страницы,
// отмена удаляет, а не восстанавливает.
type Decision = { field: string; source: string; value: string; prevRemembered: string | null }
type HistoryEntry = { file: MarkingFile; remarks?: MarkingRemark[]; decision?: Decision }
// Ключ запомненного решения — как на сервере: поле + нормализованный текст.
const rememberKey = (field: string, source: string) => `${field}\u0000${sourceKey(source)}`
// Пустой список замечаний — один на страницу: от него зависят useMemo (новый [] на каждую перерисовку пересчитывал бы их).
const NO_REMARKS: MarkingRemark[] = []
// Окно строк таблицы: рисуются строки в обёртке и OVERSCAN сверху и снизу; до первого замера — первые FIRST_ROWS.
const OVERSCAN = 20
const FIRST_ROWS = 60
// Боковая панель свёрнута — запоминается между открытиями страницы.
const SIDE_HIDDEN_KEY = 'marking.sideHidden'
// Окно строк: height — высота обёртки, rowH — высота строки (первой отрисованной), first — позиция среди видимых строк
// верхней строки под шапкой (по прокрутке обёртки). height или rowH 0 (jsdom, скрытая обёртка) — рисуются все строки.
type RowView = { height: number; rowH: number; first: number }
const ROW_FILTERS: RowFilter[] = ['all', 'ask', 'fixed', 'ai', 'replaced', 'remark']

// Стабильная ссылка на функцию, которая пересоздаётся на каждую перерисовку: вызывается всегда свежая версия, а строки
// в memo не перерисовываются и слушатели не переподписываются.
function useEvent<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn)
  useLayoutEffect(() => { ref.current = fn })
  return useCallback((...args: A) => ref.current(...args), [])
}

// Решений во вкладке «Вопросы» (пунктов панели) в таблице.
const decisionsIn = (table: MarkingResult) => countDecisions(panelItems(table, askGroups(table)))
// Свёрнутая карточка вкладки «Вопросы» показывает столько пунктов.
const ASK_FOLD = 4

// Счётчики таблицы — на правку (result) и список замечаний, а не на каждую перерисовку: группы вопросов (askGroups),
// карточки вкладки «Вопросы» и число решений в них (cards, decisions), вопросы по
// столбцам (askIn; каждая ячейка-вопрос — ровно в одном решении), вопросы полей сайта, статусы ячеек, строки фильтров
// (rows) и самый длинный текст ячейки столбца в символах (widths — ширина столбца не зависит от окна строк).
function tableStats(result: MarkingResult, remarkRows: ReadonlySet<number>) {
  const askList = askGroups(result)
  const askIn = new Map<string, number>()
  for (const group of askList) askIn.set(group.field, (askIn.get(group.field) ?? 0) + group.indexes.length)
  const rule = new Set(result.fields.filter((field) => field.rule).map((field) => field.key))
  let siteAskCount = 0
  for (const [key, count] of askIn) if (!rule.has(key)) siteAskCount += count
  const rows = Object.fromEntries(ROW_FILTERS.map((filter) => [filter, 0])) as Record<RowFilter, number>
  const widths = new Map<string, number>()
  for (const row of result.rows) {
    for (const filter of ROW_FILTERS) if (rowMatches(row, filter, remarkRows)) rows[filter]++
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
// Очевидное решили словарь и ИИ; остальное — решениями: выделение ячеек столбца, значение из окошка ячейки, Ctrl+Enter
// заполняет выделенное (ответ можно запомнить на сервере). Каждая правка таблицы сохраняется (с паузой SAVE_DELAY).
export function MarkingPage({ user, fileId, onLogout }: { user: User; fileId: number; onLogout: () => void }) {
  const [result, setResult] = useState<MarkingFile | null>(null)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'notFound' | 'error'>('loading')
  const [parsing, setParsing] = useState(false)
  // Идёт «Оценить по фото» (вместе с parsing — таблица и правки недоступны).
  const [estimating, setEstimating] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')
  // Ошибка запоминания или отзыва решения; retry — тот же запрос заново (через очередь decisions).
  const [decisionError, setDecisionError] = useState<{ message: string; retry: () => void } | null>(null)
  // Замечания проверки — до смены листа; номер запуска отсекает ответ, пришедший после неё.
  const [checking, setChecking] = useState(false)
  // resolved — человек разобрал хотя бы одно замечание (пустой список — «разобраны», а не «нет»).
  const [check, setCheck] = useState<(MarkingCheck & { resolved?: boolean }) | null>(null)
  const checkRun = useRef(0)
  // Сколько строк скопировано для сайта — показываем инструкцию вставки; сбрасывается при правке таблицы.
  const [copied, setCopied] = useState<number | null>(null)
  // Скопировано, но правки не досланы — «выгружено» не отмечено; ставится по «Повторить» или повторному копированию.
  const [markPending, setMarkPending] = useState(false)
  // Таблицу изменили, пока скопированное ждало отметки «выгружено»: в буфере устаревшее — скопировать заново.
  const [copyStale, setCopyStale] = useState(false)
  // Скопировано для «робота m-ark» — показываем инструкцию и закладку.
  const [robotCopied, setRobotCopied] = useState(false)
  // Открытое окошко ячейки (одно на страницу) и кнопка ячейки, к которой оно привязано.
  const [editing, setEditing] = useState<CellRef | null>(null)
  const anchor = useRef<HTMLElement | null>(null)
  // Ячейка, окошко которой открыть программно (вопрос, решение, F8) или куда перейти стрелкой, — эффект ниже
  // после перерисовки; active — активная ячейка: её показывают строка fx и вкладка «Строка», от неё идут стрелки и F8;
  // selection — выделенные ячейки (в одном столбце).
  const [target, setTarget] = useState<Target | null>(null)
  const [active, setActive] = useState<CellRef | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  // Решений (пунктов вкладки «Вопросы») при открытии файла или смене листа — знаменатель «Решено X из Y».
  const [askTotal, setAskTotal] = useState(0)
  const [panel, setPanel] = useState<Panel>('ask')
  // Панель свёрнута в полосу с кнопкой — таблица во всю ширину.
  const [sideHidden, setSideHidden] = useState(() => { try { return localStorage.getItem(SIDE_HIDDEN_KEY) === '1' } catch { return false } })
  useEffect(() => { try { localStorage.setItem(SIDE_HIDDEN_KEY, sideHidden ? '1' : '0') } catch { /* без сохранения */ } }, [sideHidden])
  // Развёрнутые карточки вкладки «Вопросы» (ключи карточек); сбрасываются при смене листа.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const legendPop = usePopover()
  // Меню «⋯» в шапке файла.
  const morePop = usePopover()
  // Строка fx развёрнута: по строке на поле, с полными названиями столбцов файла. Не запоминается.
  const [fxOpen, setFxOpen] = useState(false)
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
  // Фильтр столбца (решение или окошко фильтра в заголовке; один столбец) — вместе с фильтром строк.
  const [colFilter, setColFilter] = useState<ColFilter | null>(null)
  // Открытое окошко фильтра — ключ столбца; кнопка заголовка, к которой оно привязано.
  const [filterField, setFilterField] = useState<string | null>(null)
  const filterAnchor = useRef<HTMLButtonElement | null>(null)
  // Подсвеченный пункт списка (или набранный текст) в окошке столбца key — значение для нижней полосы и Ctrl+Enter.
  // Действует, пока выделение в том же столбце; закрытие окошка его не сбрасывает, заполнение — сбрасывает.
  const [pick, setPick] = useState<{ key: string; value: string } | null>(null)
  // Галочка «Запомнить» снята для этого выделения (`столбец|индексы` — по содержимому); другое выделение — снова включена.
  const [rememberOff, setRememberOff] = useState<string | null>(null)
  // Тост «Заполнено N ячеек» с «Отменить»; id — новый тост заново запускает таймер.
  const [toast, setToast] = useState<{ id: number; filled: number } | null>(null)
  // Столбцы таблицы: «С вопросами» — набор askFields (initialFields при открытии файла, смене листа и оценке по фото;
  // ответы его не меняют), «Все столбцы». Копирование, робот и Excel берут все столбцы. hadAsks — в тот момент были
  // вопросы (без них переключатель не показываем: «С вопросами» оставил бы только «Марку» и «Артикул»).
  const [cols, setCols] = useState<'ask' | 'all'>('all')
  const [askFields, setAskFields] = useState<string[]>([])
  const [hadAsks, setHadAsks] = useState(false)
  // Правки человека (change) по счёту: копирование сверяет, не правили ли таблицу, пока шла досылка. Влитые сервером
  // поля правила (mergeRuleCells) — не правка.
  const edits = useRef(0)

  // Сохранение: latest — таблица после последней правки (правки подряд не ждут перерисовки), pending — ещё не
  // отправленное, queue — запросы по очереди (следующий — после ответа на предыдущий, иначе старый мог бы затереть новый).
  const latest = useRef<MarkingFile | null>(null)
  const pending = useRef<Pending | null>(null)
  const timer = useRef(0)
  const queue = useRef<Promise<boolean>>(Promise.resolve(true))
  const [save, setSave] = useState<SaveState>({ state: 'idle' })
  // Запросы к запомненным решениям — тоже по очереди: «отменить → вернуть» не придут на сервер в обратном порядке.
  const decisions = useRef<Promise<void>>(Promise.resolve())
  // Запомненное на этой странице: rememberKey → значение. Смена листа не сбрасывает, другой файл — новая страница.
  const remembered = useRef(new Map<string, string>())

  // Отмена и возврат правок: снимки таблицы до правки; remarks — список замечаний до правки, только если правка его меняла.
  // ponytail: 100 снимков таблицы в past — строки делят неизменённые объекты, память умеренная; больше — хранить разницу.
  const history = useRef<{ past: HistoryEntry[]; future: HistoryEntry[] }>({ past: [], future: [] })

  // Открытие файла и смена листа — история с чистого листа: снимки прежнего листа к новому не относятся.
  // keepCols — оценка по фото: выбор столбцов человека остаётся (переключатель пропал — все столбцы).
  function show(next: MarkingFile, keepCols = false) {
    latest.current = next; setResult(next); setCheck(next.check)
    setActive(null); setSelection(null); setColFilter(null); setFilterField(null); setPick(null); setToast(null); setAskTotal(decisionsIn(next)); setExpanded(new Set())
    history.current = { past: [], future: [] }
    window.clearTimeout(flashTimer.current); setFlash('')
    // Вопросов нет — сразу все столбцы: файл без вопросов не открывается урезанным.
    const nextFields = initialFields(next)
    const asked = askByField(next).length > 0
    setAskFields(nextFields); setHadAsks(asked)
    if (!keepCols) setCols(asked ? 'ask' : 'all')
    else if (!asked || nextFields.length >= next.fields.length) setCols('all')
  }

  // Сразу после загрузки — ответ создания (с итогом ИИ, в GET его нет), без лишнего GET. В ref — потому что StrictMode
  // запускает эффект дважды, а забрать ответ можно только раз.
  const created = useRef<MarkingFile | undefined>(undefined)
  useEffect(() => {
    if (created.current?.id !== fileId) created.current = markingApi.takeCreated(fileId)
    if (created.current) { show(created.current); setLoadState('ready'); return }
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

  // Превью фото строк (sourceRow → data: URL) — отдельным запросом, таблица его не ждёт; заново — при смене листа.
  // Ошибка (старый сервер без адреса — 404) — просто без фото. photo — адрес полного фото в открытом окне.
  const [photos, setPhotos] = useState<Record<string, string>>({})
  const [photo, setPhoto] = useState('')
  const sheet = result ? result.sheet : null
  useEffect(() => {
    setPhotos({})
    if (sheet === null) return
    let current = true
    markingApi.photos(fileId).then((next) => { if (current) setPhotos(next) }, () => {})
    return () => { current = false }
  }, [fileId, sheet])
  const hasPhotos = Object.keys(photos).length > 0

  // Отправить несохранённое сейчас и дождаться ответа; true — на сервере всё, что есть в таблице.
  function flush(): Promise<boolean> {
    window.clearTimeout(timer.current)
    queue.current = queue.current.then(async () => {
      let sent = false
      // Пока шёл запрос, могли появиться новые правки — досылаем и их.
      for (let body = pending.current; body; body = pending.current as Pending | null) {
        pending.current = null
        setSave({ state: 'saving' })
        try {
          const saved = await markingApi.saveFile(fileId, body.sheet, body.rows, body.remarks)
          sent = true
          // Сервер пересчитал поля правила маркировок — влить их (не правка: без истории и нового сохранения). Пока шёл
          // запрос, таблицу правили — пропускаем: свежее принесёт ответ на следующее сохранение.
          const current = latest.current
          if (saved && current && pending.current === null && current.sheet === body.sheet) {
            const merged = mergeRuleCells(current, saved)
            if (merged !== current) { latest.current = merged; setResult(merged); setAskTotal((total) => Math.max(total, decisionsIn(merged))) }
          }
        } catch (reason) {
          // Не ушло — вернуть в очередь; более новая правка (если успела) важнее по строкам, замечания — какие есть.
          const newer = pending.current as Pending | null
          pending.current = newer ? { ...newer, remarks: newer.remarks ?? body.remarks } : body
          setSave({ state: 'error', message: errorMessage(reason) })
          return false
        }
      }
      // Всё дослано — прежнее «изменили после копирования» к следующим ошибкам сохранения не относится.
      if (sent) { setSave({ state: 'saved' }); setCopyStale(false) }
      return true
    })
    return queue.current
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

  // Правка таблицы: показать и отправить после паузы; remarks — новый список неразобранных замечаний (правка по замечанию).
  // Одно действие человека — один вызов change и одна запись истории; record = false — отмена или возврат.
  function change(next: MarkingFile, remarks?: MarkingRemark[], record = true) {
    if (record && latest.current) {
      const { past } = history.current
      past.push({ file: latest.current, remarks: remarks !== undefined ? (check?.remarks ?? []) : undefined })
      if (past.length > 100) past.shift()
      history.current.future = []
    }
    // Тост «Заполнено…» — только о последней правке: его «Отменить» сняло бы уже не её.
    latest.current = next; setResult(next); setCopied(null); setToast(null); setMarkPending(false)
    edits.current++
    if (markPending) setCopyStale(true)
    // Знаменатель «X из Y решений» только растёт: новые вопросы (пересчёт количеств) добавляют решений, ответы — нет.
    setAskTotal((total) => Math.max(total, decisionsIn(next)))
    pending.current = { sheet: next.sheet, rows: next.rows, remarks: remarks ?? pending.current?.remarks }
    setSave({ state: 'saving' })
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void flush(), SAVE_DELAY)
  }

  // Отмена (undo) и возврат (redo): запись из одного стека, текущее состояние — в другой; сохраняется как обычная правка.
  // Запомненное правкой решение («С таким же текстом») едет вместе с записью: отмена возвращает запомненное раньше на
  // этой странице (не было — забывает), возврат запоминает снова. Таблица и remembered меняются сразу, от ответа сервера не зависят.
  function travel(from: HistoryEntry[], to: HistoryEntry[], back: boolean) {
    if (!latest.current) return
    const entry = from.pop()
    if (!entry) return
    to.push({ file: latest.current, remarks: entry.remarks !== undefined ? (check?.remarks ?? []) : undefined, decision: entry.decision })
    if (entry.remarks !== undefined && check) setCheck({ ...check, remarks: entry.remarks })
    change(entry.file, entry.remarks, false)
    if (!entry.decision) return
    const { field, source, value, prevRemembered } = entry.decision
    const key = rememberKey(field, source)
    if (!back) {
      remembered.current.set(key, value)
      sendDecision(() => markingApi.saveDecision(field, source, value), 'Ответ не запомнен на будущее')
    } else if (prevRemembered !== null) {
      remembered.current.set(key, prevRemembered)
      sendDecision(() => markingApi.saveDecision(field, source, prevRemembered), 'Не удалось отозвать запомненный ответ')
    } else {
      remembered.current.delete(key)
      sendDecision(() => markingApi.deleteDecision(field, source), 'Не удалось отозвать запомненный ответ')
    }
  }
  const undo = () => travel(history.current.past, history.current.future, true)
  const redo = () => travel(history.current.future, history.current.past, false)

  // Запрос к решениям — в очередь decisions. Ошибка — предупреждение с «Повторить» (тот же запрос в ту же очередь),
  // новая ошибка заменяет прежнюю; успех запроса убирает его же предупреждение.
  function sendDecision(send: () => Promise<void>, message: string) {
    const run = () => {
      decisions.current = decisions.current.then(send).then(
        () => setDecisionError((current) => (current?.retry === run ? null : current)),
        (reason) => {
          const detail = errorMessage(reason)
          setDecisionError({ message: detail ? `${message}: ${detail}` : message, retry: run })
        })
    }
    run()
  }

  // Другой лист — разбор заново на сервере. Сначала дослать правки прежнего листа: не сохранились — лист не меняем
  // (видна обычная ошибка сохранения). Пока идёт смена, таблицы нет — новых правок прежнего листа не появится.
  async function changeSheet(sheet: string) {
    setParsing(true); setError(''); setEditing(null); setCopied(null); setMarkPending(false); setCopyStale(false)
    try {
      if (!(await flush())) return
      const next = await markingApi.changeSheet(fileId, sheet)
      checkRun.current++; setChecking(false)
      show(next); setSave({ state: 'idle' })
    } catch (reason) { setError(errorMessage(reason)) } finally { setParsing(false) }
  }

  // Выбор листа в списке — сначала подтверждение: таблица соберётся заново, правки и история пропадут. Отказ — список
  // вернётся сам (value — result.sheet).
  async function pickSheet(sheet: string) {
    if (await confirm({ title: `Разобрать файл заново по листу «${sheet}»?`, text: 'Таблица соберётся из файла заново: правки в ней, проверка и история отмен сбросятся.', action: 'Разобрать заново', danger: true })) void changeSheet(sheet)
  }

  // «Оценить по фото» — сервер смотрит фото строк (до ~4 минут) и сохраняет таблицу; как смена листа: сначала дослать
  // правки, пока идёт — таблицы нет (parsing), ответ — файл целиком с итогом ИИ.
  async function estimatePhotos() {
    setParsing(true); setEstimating(true); setError(''); setEditing(null); setCopied(null); setMarkPending(false); setCopyStale(false)
    try {
      if (!(await flush())) return
      const next = await markingApi.photoKinds(fileId)
      show(next, true); setSave({ state: 'idle' })
    } catch (reason) { setError(errorMessage(reason)) } finally { setParsing(false); setEstimating(false) }
  }

  // Запомнить ответ value для пары «поле + текст из файла» на следующие файлы — сразу после правки (change), которая
  // его поставила: решение едет в её записи истории, отмена его отзывает. Годится ли ответ — решает canRemember.
  function remember(field: string, source: string, value: string) {
    if (!source.trim()) return
    const key = rememberKey(field, source)
    const prevRemembered = remembered.current.get(key) ?? null
    remembered.current.set(key, value)
    const { past } = history.current
    const last = past[past.length - 1]
    if (last) last.decision = { field, source, value, prevRemembered }
    sendDecision(() => markingApi.saveDecision(field, source, value), 'Ответ не запомнен на будущее')
  }

  // Правка одной ячейки человеком (текст или исключение по списку) — только в этой таблице, в решения не уходит.
  // Правка коробок, пар в коробке или итого пересчитывает соседнее количество (applyEdit → recountRow).
  function editCell(index: number, key: string, value: string) {
    const current = latest.current
    if (!current) return
    change({ ...current, rows: current.rows.map((row, rowIndex) => rowIndex !== index ? row : applyEdit(row, key, value.trim())) })
  }

  // Delete в поле сайта: значение пустое, ячейка — вопрос (clearToAsk, пересчёт количеств — как у правки); одна запись истории.
  function deleteCell(index: number, key: string) {
    const current = latest.current
    if (!current) return
    change({ ...current, rows: current.rows.map((row, rowIndex) => rowIndex !== index ? row : clearToAsk(row, key)) })
  }

  // Окошко закрыто ответом — фокус обратно на ячейку; строка пропала из фильтра (узел отсоединён) — фокус не ставим.
  function closeEditor() {
    setEditing(null)
    if (anchor.current?.isConnected) anchor.current.focus()
  }

  // После ответа: отвечали на вопрос — сразу окошко следующего вопроса того же столбца, как F8 (по новой таблице; столбец
  // кончился — следующего; он в решении из нескольких ячеек — решение целиком, openGroup); вопросов нет или ячейка не
  // была вопросом — закрыть.
  // Стоит ручной фильтр (окошко фильтра) — следующий вопрос только среди видимых строк, по тому же порядку; видимых
  // вопросов не осталось — как без фильтра, а после последнего вопроса ручной фильтр не снимается.
  function afterAnswer(from: CellRef, wasAsk: boolean) {
    const table = latest.current
    let at = wasAsk && table ? stepAsk(table, from, 1) : null
    let keepFilter = false
    if (at && table && colFilter?.manual) {
      // ponytail: stepAsk по кругу до видимого — O(вопросов × ячеек); на тысячах вопросов — один проход по видимым строкам.
      const seen = new Set<string>()
      let next: CellRef | null = at
      while (next && !visible(table.rows[next.index], filter) && !seen.has(`${next.index}|${next.key}`)) {
        seen.add(`${next.index}|${next.key}`)
        next = stepAsk(table, next, 1)
      }
      if (next && visible(table.rows[next.index], filter)) { at = next; keepFilter = true }
    }
    if (at && table) {
      const group = askGroups(table).find((item) => item.field === at.key && item.indexes.includes(at.index))
      // Видимый вопрос под ручным фильтром — фильтр решением не заменяем: только переход к ячейке.
      if (group && group.indexes.length > 1 && !keepFilter) openGroup(group, table)
      else setTarget(at)
      return
    }
    closeEditor()
    // Ответили на последний вопрос — фильтр решения больше ничего не покажет («Показано 0»): снять, как после заполнения.
    if (wasAsk && !colFilter?.manual) clearColFilter()
  }

  // F8 — следующий вопрос (dir 1), Shift+F8 — предыдущий (stepAsk): ячейка активная, выделена одна, окошко открыто.
  function stepQuestion(dir: 1 | -1) {
    const at = result ? stepAsk(result, active, dir) : null
    if (at) setTarget(at)
  }

  // Открыть окошко ячейки target (flash — только подсветить её на FLASH_MS; move — только сделать активной и перевести
  // фокус, с select — ещё и выделить; иначе ячейка ещё и выделена — одна или target.select): строка скрыта фильтром строк — сначала показать все,
  // скрыта фильтром столбца — снять его, столбец скрыт («С вопросами») — показать все столбцы (эффект повторится после перерисовки).
  // Прокрутка — так, чтобы ячейка не осталась под закреплёнными шапкой и столбцами (scroll-padding обёртки). Подсветка, а в строке нет ячейки поля (или поля нет в таблице), — ячейка номера строки.
  useEffect(() => {
    if (!target || !result) return
    const row = result.rows[target.index]
    if (row && !rowMatches(row, filter, remarkRowSet(check?.remarks ?? []))) { setFilter('all'); return }
    if (row && colFilter && !matchesColumnFilter(row, colFilter)) { setColFilter(null); return }
    if (cols === 'ask' && !askFields.includes(target.key) && result.fields.some((field) => field.key === target.key)) { setCols('all'); return }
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
    const photoHead = wrap.querySelector<HTMLElement>('th.mk-photo')
    const article = wrap.querySelector<HTMLElement>('th.mk-article')
    wrap.style.scrollPaddingTop = `${head?.offsetHeight ?? 0}px`
    // Закреплённая область — «№», «Фото» (если есть) и прилипший «Артикул»; сама ячейка артикула закреплена — только
    // «№» и «Фото», ячейка номера строки — ничего (она и есть закреплённая область).
    const pinned = button.closest('td.mk-article') !== null
    wrap.style.scrollPaddingLeft = cell ? `${(head?.offsetWidth ?? 0) + (photoHead?.offsetWidth ?? 0) + (article && !pinned ? article.offsetWidth : 0)}px` : '0px'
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
  }, [target, result, filter, colFilter, check, cols, askFields, view])

  // Замер окна строк: высота обёртки, высота строки (нет строк — прежняя) и верхняя строка по прокрутке — с шагом в
  // половину OVERSCAN: прокрутка перерисовывает страницу раз в 10 строк, а запаса сверху и снизу хватает. Те же числа —
  // то же состояние (без перерисовки).
  function measureView() {
    const wrap = wrapRef.current
    if (!wrap) return
    const measured = wrap.querySelector('tbody > tr[aria-rowindex]')?.getBoundingClientRect().height ?? 0
    const height = wrap.clientHeight, top = wrap.scrollTop
    const step = OVERSCAN / 2
    setView((prev) => {
      const rowH = measured || prev?.rowH || 0
      const first = rowH ? Math.floor(top / rowH / step) * step : 0
      return prev && prev.height === height && prev.rowH === rowH && prev.first === first ? prev : { height, rowH, first }
    })
  }
  // После каждой перерисовки (изменились строки, высота обёртки, обёртка появилась заново после разбора) и при смене
  // размера окна; прокрутка — в onScroll обёртки, раз в кадр.
  useLayoutEffect(() => measureView())
  useEffect(() => {
    const onResize = () => measureView()
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize); cancelAnimationFrame(viewFrame.current) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Прокрутить обёртку так, чтобы строка pos (позиция среди видимых строк) оказалась посередине, и сразу пересчитать окно.
  function scrollToPos(pos: number) {
    const wrap = wrapRef.current
    const rowH = view?.rowH || wrap?.querySelector('tbody > tr[aria-rowindex]')?.getBoundingClientRect().height || 0
    if (wrap && rowH) wrap.scrollTop = Math.max(0, pos * rowH - (wrap.clientHeight - rowH) / 2)
    measureView()
  }

  // Выделение ушло в другой столбец (или снято) — подсветка прежнего столбца больше не значение полосы. Подсветку,
  // уже поставленную окошком нового столбца (эффект окошка — раньше этого), не трогаем.
  const selKey = selection?.key
  useEffect(() => { setPick((value) => value && value.key !== selKey ? null : value) }, [selKey])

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
  // Ctrl+Z — отменить, Ctrl+Shift+Z — вернуть, если фокус не в поле ввода (там своя отмена текста). По event.code —
  // работает и на русской раскладке. Подписка одна (useEvent) — обработчик всегда со свежими result, active и check.
  const pageKey = useEvent((event: globalThis.KeyboardEvent) => {
    // Открыто окно поверх страницы (подтверждение, фото) — таблица под ним не должна меняться.
    if (parsing || document.querySelector('[aria-modal="true"]')) return
    if (event.key === 'F8' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      // Фокус в другом поповере (замечание, меню «Ещё») — не открываем окошко поверх него.
      if (event.target instanceof Element && event.target.closest('.popover:not(.mk-pop-cell)')) return
      event.preventDefault()
      stepQuestion(event.shiftKey ? -1 : 1)
      return
    }
    if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return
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

  // Excel собирает сервер из сохранённой таблицы — сначала дослать правки.
  async function download() {
    if (!result) return
    setExporting(true); setError('')
    try { if (await flush()) await markingApi.exportFile(fileId) } catch (reason) { setError(errorMessage(reason)) } finally { setExporting(false) }
  }

  // Сервер проверяет сохранённую таблицу — сначала дослать правки и дождаться ответа.
  async function runCheck() {
    if (!result) return
    const run = ++checkRun.current
    setChecking(true); setError('')
    try {
      // Прежний результат остаётся до ответа: строка «Замечаний нет» и кнопка с фокусом не исчезают на время проверки.
      if (!(await flush()) || run !== checkRun.current) return
      const next = await markingApi.checkFile(fileId)
      if (run !== checkRun.current) return
      setCheck(next)
      // Итог проверки — во вкладке «Замечания» (замечания или «Замечаний нет»).
      setPanel('remarks'); setSideHidden(false)
      // Новая проверка — свежий список замечаний: отмена прежних правок возвращает только таблицу, не старые замечания.
      for (const entry of [...history.current.past, ...history.current.future]) entry.remarks = undefined
    } catch (reason) { if (run === checkRun.current) setError(errorMessage(reason)) } finally { if (run === checkRun.current) setChecking(false) }
  }

  // Замечания indexes (индексы в check.remarks) разобраны, next — таблица после этого (та же — «оставить как есть»).
  // Выбор по замечанию — только в его строках и только в этой таблице: в решения не уходит (не правило на будущее).
  // Одно действие — один change: вместе с таблицей сохраняется новый список неразобранных, отмена вернёт оба.
  // focus — куда перевести фокус после перерисовки (индекс разобранной группы или заголовок карточки).
  function resolveRemarks(indexes: number[], next: MarkingFile, focus: number | 'head') {
    if (!check) return
    const drop = new Set(indexes)
    const remarks = check.remarks.filter((_, at) => !drop.has(at))
    setCheck({ ...check, remarks, resolved: true })
    change(next, remarks)
    focusAfter.current = focus
  }

  // Принять предложения групп — все в одну таблицу и одну запись истории (какие можно — отбирает acceptable).
  function acceptRemarks(groups: RemarkGroup[], focus: number | 'head') {
    if (!latest.current) return
    let next = latest.current
    for (const group of groups) if (group.suggestion) next = applyToRows(next, group.field, group.rows, group.suggestion)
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
    resolveRemarks(group.indexes, applyToRows(latest.current, group.field, group.rows, picked), at)
  }

  async function copy() {
    if (!result) return
    setCopied(null); setError(''); setCopyStale(false)
    const before = edits.current
    try {
      await navigator.clipboard.writeText(toClipboardText(result))
      setCopied(result.rows.length)
    } catch (reason) { setError(`Не удалось скопировать: ${errorMessage(reason)}`); return }
    // Досылка — после записи в буфер (буфер требует свежего жеста пользователя), но до отметки «выгружено».
    const sent = await flush()
    // Пока копировали и досылали, таблицу поправили — в буфере устаревшее, не отмечаем. Досылка упала — фраза на её
    // плашке (copyStale); прошла — плашки нет, говорим отдельным сообщением.
    if (edits.current !== before) {
      if (sent) setError('Таблицу изменили во время копирования — скопируйте заново.')
      else setCopyStale(true)
      return
    }
    if (!sent) { setMarkPending(true); return }
    markExported()
  }

  function markExported() {
    setMarkPending(false)
    markingApi.markExported(fileId).catch((reason) => setError(`Не удалось отметить выгрузку: ${errorMessage(reason)}`))
  }

  // «Повторить» на плашке ошибки сохранения: дослать правки, а если копирование ждало досылки — отметить «выгружено».
  async function retrySave() {
    if ((await flush()) && markPending) markExported()
  }

  // Данные «робота m-ark» сервер собирает из сохранённой таблицы — сначала дослать правки. Не заполненное робот покажет сам.
  async function copyRobot() {
    setRobotCopied(false); setError('')
    try {
      if (!(await flush())) return
      await navigator.clipboard.writeText(JSON.stringify(await markingApi.robotData(fileId)))
      setRobotCopied(true)
    } catch (reason) { setError(`Не удалось скопировать: ${errorMessage(reason)}`) }
  }

  const status = loadState === 'loading' ? 'Загружаем…' : estimating ? 'Смотрим фото…' : parsing ? 'Разбираем файл…' : ''
  const remarks = check?.remarks ?? NO_REMARKS
  const remarkRows = useMemo(() => remarkRowSet(remarks), [remarks])
  const cellRemarks = useMemo(() => remarkCells(remarks), [remarks])
  // Счётчики — один раз на правку (tableStats), а не на каждый щелчок и прокрутку.
  const stats = useMemo(() => result ? tableStats(result, remarkRows) : null, [result, remarkRows])
  const counts = stats?.counts ?? null
  const askCount = counts?.ask ?? 0
  // «Проверить» и «Скопировать для сайта» держат только вопросы полей сайта: поля правила маркировок (rule) на сайт не
  // идут (а, например, документа для детской обуви в правиле нет). Решения, вкладка и F8 — по всем вопросам.
  const siteAskCount = stats?.siteAskCount ?? 0
  // Группы вопросов (поле + текст из файла) — для «Отвечать на вопросы», F8 и следующего решения; решения — пункты
  // вкладки «Вопросы» (cards; пункт правила — одно на все поля правила); askAll — сколько решений было при загрузке
  // (новые вопросы — правка — его увеличивают).
  const askList = stats?.askList ?? []
  const cards = stats?.cards ?? []
  const decisionsLeft = stats?.decisions ?? 0
  const askAll = Math.max(askTotal, decisionsLeft)

  // Главная кнопка — по этапу: есть вопросы полей сайта — «Отвечать на вопросы» (вместо «Проверить» и «Скопировать»);
  // неразобранные замечания — никакой; проверки не было — «Проверить»; проверено и замечаний нет — «Скопировать для
  // сайта» (а «Проверить заново» — во вкладке «Замечания», не в шапке).
  const checkedClean = Boolean(check && check.checked > 0) && remarks.length === 0
  const checkPrimary = siteAskCount === 0 && remarks.length === 0 && (!check || check.checked === 0)
  const copyPrimary = siteAskCount === 0 && checkedClean
  // Решение (пункт вкладки «Вопросы») открыто сейчас — в нём активная ячейка: подсветка во вкладке и в пути шапки.
  const on = (item: PanelItem) => Boolean(active && item.groups.some((group) => group.field === active.key && group.indexes.includes(active.index)))
  // Решения в пути шапки: поля сайта — «site», «Нет в правиле» — «rule».
  const pathItems: PathItem[] = cards.flatMap((card) => card.items.map((item): PathItem => ({
    key: item.key, kind: card.kind === 'rule' ? 'rule' : 'site', current: on(item),
    tip: card.kind === 'rule' ? `Нет в правиле · ${item.label} · ${item.count} ${plural(item.count, 'строка', 'строки', 'строк')}`
      : `${card.title} · ${item.label} · ${item.count} ${plural(item.count, 'ячейка', 'ячейки', 'ячеек')}`,
  })))
  const siteN = pathItems.filter((item) => item.kind === 'site').length
  const ruleN = pathItems.length - siteN
  // Почему пункт меню «⋯» недоступен: идёт оценка по фото или разбор листа (таблицы нет).
  const busyReason = estimating ? 'идёт оценка по фото' : parsing ? 'идёт разбор листа' : ''
  const askFirst = 'сначала ответьте на вопросы сайта'
  const groups = useMemo(() => result ? groupRemarks(result, remarks) : [], [result, remarks])
  const hinted = acceptable(groups)
  // Число строк вкладки фильтра.
  const rowsIn = (by: RowFilter) => stats?.rows[by] ?? 0
  const remarkRowCount = rowsIn('remark')

  const editRow = result && editing ? result.rows[editing.index] : undefined
  const editField = result && editing ? result.fields.find((field) => field.key === editing.key) : undefined
  const editCellValue = editRow && editing ? editRow.cells[editing.key] : undefined
  const filterInfo = result && filterField ? result.fields.find((field) => field.key === filterField) : undefined
  // Активная ячейка (строка fx, вкладка «Строка»): открытая, иначе последняя открывавшаяся.
  const current = editing ?? active
  const activeRow = result && current ? result.rows[current.index] : undefined
  const activeField = result && current ? result.fields.find((field) => field.key === current.key) : undefined
  const activeCell = activeRow && current ? activeRow.cells[current.key] : undefined

  // Вопросы по столбцам (бейджи в заголовках).
  const askIn = stats?.askIn ?? new Map<string, number>()

  // Видимые строки по фильтрам строк и столбца (индексы в result.rows) и их позиции (shownPos: индекс → позиция среди
  // видимых); выделение — только по видимым (sel: строка ушла из фильтра после ответа или отмены — в выделении её нет);
  // выделенные строки; ячейка с tabIndex 0 (roving tabindex).
  const visible = (row: MarkingRow, by: RowFilter) => rowMatches(row, by, remarkRows) && (!colFilter || matchesColumnFilter(row, colFilter))
  const shown = useMemo(() => result ? result.rows.flatMap((row, index) => rowMatches(row, filter, remarkRows) && (!colFilter || matchesColumnFilter(row, colFilter)) ? [index] : []) : [], [result, filter, colFilter, remarkRows])
  const shownPos = useMemo(() => new Map(shown.map((index, pos) => [index, pos])), [shown])
  const selIndexes = selection ? selection.indexes.filter((index) => shownPos.has(index)) : []
  const sel: Selection | null = selection && selIndexes.length > 0 ? { ...selection, indexes: selIndexes } : null
  const selected = new Set(sel?.indexes)
  const multi = (sel?.indexes.length ?? 0) > 1

  // Нижняя полоса: выделено несколько ячеек или одна ячейка-вопрос, ответ на которую можно запомнить. В поле правила
  // заполнятся только вопросы (fillCount — сколько ячеек реально заполнится); значение — подсвеченное в окошке столбца.
  const selField = result && sel ? result.fields.find((field) => field.key === sel.key) : undefined
  const selCells = result && sel ? sel.indexes.flatMap((index) => result.rows[index].cells[sel.key] ?? []) : []
  const selAsks = selCells.filter((cell) => cell.status === 'ask').length
  const fillCount = selField?.rule ? selAsks : selCells.length
  const memo = result && sel && selField?.options && !selField.rule ? canRemember(result, sel.key, sel.indexes) : null
  const bar = Boolean(sel && selField && (multi || (selAsks === 1 && memo?.ok)))
  const pickValue = pick && sel && pick.key === sel.key ? pick.value : ''
  const selSig = sel ? `${sel.key}|${[...sel.indexes].sort((a, b) => a - b).join(',')}` : ''
  const rememberOn = rememberOff !== selSig
  // Запомнится ли ответ: галочка видна и включена.
  const willRemember = bar && memo?.ok === true && rememberOn
  // Текст из файла у всех выделенных один — его показываем в полосе.
  const selSource = selCells.length > 0 && new Set(selCells.map((cell) => sourceKey(cell.source))).size === 1 ? selCells[0].source.trim() : null
  // У галочки «Запомнить» — не блокируя: в других ячейках с этим текстом человек уже поставил другое значение.
  const humans = willRemember && result && sel ? humanValues(result, sel.key, sel.indexes, pickValue) : []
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

  // Снять фильтр столбца (крестик чипа): выделенными остаются только строки, которые были видны, — скрытые им
  // выделенные строки не всплывают выделенными.
  function clearColFilter() {
    if (selection && sel?.indexes.length !== selection.indexes.length) setSelection(sel)
    setColFilter(null)
  }

  // Крестик чипа: после перерисовки фокус — на активную ячейку (скрыта фильтром строк — не трогаем).
  function dropColFilter() {
    clearColFilter()
    const row = active && result ? result.rows[active.index] : undefined
    if (active && row && rowMatches(row, filter, remarkRows)) setTarget({ ...active, move: true })
  }

  // «Снять фильтр» в нижней строке: фильтр столбца и фильтр строк. Снят фильтр строк — выделение сжимается до активной
  // ячейки (без фильтров она видна, даже если выпала из прежних после ответа) и фокус переходит на неё.
  function dropFilters() {
    if (filter === 'all') { dropColFilter(); return }
    setColFilter(null); setFilter('all')
    const on = active && result?.rows[active.index] ? active : null
    setSelection(on ? single(on) : null)
    if (on) setTarget({ ...on, move: true })
  }

  // Фишки фильтра строк — как Segmented: одна остановка Tab (выбранная), стрелки, Home и End выбирают и переводят фокус.
  function chipKey(event: KeyboardEvent<HTMLButtonElement>) {
    const index = ROW_CHIPS.findIndex((chip) => chip.value === filter)
    const n = ROW_CHIPS.length
    const next = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? ROW_CHIPS[(index + 1) % n]
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? ROW_CHIPS[(index - 1 + n) % n]
      : event.key === 'Home' ? ROW_CHIPS[0] : event.key === 'End' ? ROW_CHIPS[n - 1] : undefined
    if (!next) return
    event.preventDefault()
    pickFilter(next.value)
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-value="${next.value}"]`)?.focus()
  }

  // Подпись чипа фильтра столбца (и подсказка с полным текстом).
  const chipText = result && colFilter ? filterLabel(SHORT_TITLES[colFilter.field] ?? result.fields.find((field) => field.key === colFilter.field)?.title ?? colFilter.field, colFilter) : ''

  // «Показать N и выделить» в окошке фильтра: фильтр столбца (прежний, на любом столбце, заменяется); выделены
  // подходящие видимые вопросы столбца (вопросов среди них нет — все подходящие видимые ячейки), активная — первая,
  // прокрутка к ней, окошко ячейки не открывается. Фильтр строк остаётся. Фильтр без условий (все значения, без «только
  // вопросы» и поиска) не ставится, прежний снимается: иначе он прятал бы строки без ячейки поля.
  function applyColFilter(next: ColFilter) {
    setFilterField(null)
    if (!result) return
    const rows = result.rows.flatMap((row, index) => rowMatches(row, filter, remarkRows) && matchesColumnFilter(row, next) ? [index] : [])
    const asks = rows.filter((index) => result.rows[index].cells[next.field]?.status === 'ask')
    const chosen = asks.length > 0 ? asks : rows
    if (chosen.length === 0) return
    setColFilter(next.values || next.contains || next.asksOnly ? next : null); setEditing(null)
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
      setEditing(editing?.index === at.index && editing.key === at.key ? null : at)
      return
    }
    setActive(at); setSelection(single(at))
  }

  // Окошко ячейки с клавиатуры (Enter, F2, печатный символ — query: с него начинается поиск или текст поля).
  function openCell(at: { index: number; key: string }, query?: string) {
    const button = wrapRef.current?.querySelector<HTMLElement>(`[data-cell="${at.index}|${at.key}"]`)
    if (!button) return
    anchor.current = button
    setActive(at)
    if (!sel) setSelection(single(at))
    setEditing({ ...at, query })
  }

  // Клавиши таблицы (фокус на ячейке; клавиши из окошка сюда не доходят — оно рисуется вне обёртки): ↑/↓ — соседняя
  // видимая строка (Shift — выделение от якоря), ←/→ — соседний столбец. Ctrl+Пробел — весь столбец по видимым строкам;
  // Enter, F2 — окошко; Ctrl+Enter — заполнить выделенное (как кнопка полосы); печатный символ — окошко с ним в поиске;
  // Esc (окошко закрыто) — выделение до активной; Delete —
  // очистить одну выделенную. Всё — от активной ячейки; она скрыта фильтром — от ячейки с фокусом (её дал tabStop).
  function tableKey(event: KeyboardEvent<HTMLDivElement>) {
    const own = event.target instanceof Element ? event.target.closest<HTMLElement>('.mk-cell') : null
    if (!result || parsing || !own) return
    const [ownIndex, ownKey] = (own.dataset.cell ?? '').split('|')
    const at = active && shownPos.has(active.index) && fieldKeys.has(active.key) ? { index: active.index, key: active.key } : { index: Number(ownIndex), key: ownKey }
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
    } else if (key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey) {
      event.preventDefault()
      fillSelection()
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
  // у поля правила и вопроса количеств фильтра по тексту нет — прежний снимается, иначе ячейки решения были бы скрыты.
  // Фильтр строк скрывает ячейки решения — «Все». Выделены все ячейки решения, активная — первая, окошко открыто.
  function openGroup(group: AskGroup, table: MarkingResult) {
    const first = group.indexes[0]
    const reason = table.rows[first]?.cells[group.field]?.reason
    const byText = !table.fields.some((field) => field.key === group.field && field.rule) && reason !== 'boxes' && reason !== 'sizes'
    setColFilter(byText ? { field: group.field, by: 'source', values: new Set([sourceKey(group.text)]), asksOnly: true, texts: [group.text] } : null)
    if (group.indexes.some((index) => !rowMatches(table.rows[index], filter, remarkRows))) setFilter('all')
    setTarget({ index: first, key: group.field, select: { key: group.field, indexes: group.indexes, anchor: first } })
  }

  // Заполнить видимые выделенные ячейки подсвеченным значением (Ctrl+Enter, кнопка полосы) — одна запись истории; при
  // включённой галочке ответ запоминается (текст из файла — первой выделенной ячейки). Потом — следующее решение
  // (по порядку вкладки «Вопросы», nextPanelGroup; заполняли не решение — nextGroup от поля активной ячейки), решений
  // нет — фильтр столбца снимается, окошко закрывается.
  function fillSelection() {
    const current = latest.current
    if (!current || !bar || !sel || !pickValue.trim()) return
    const { result: next, filled } = fillRows(current, sel.key, sel.indexes, pickValue)
    if (filled === 0) return
    const source = current.rows[sel.indexes[0]].cells[sel.key]?.source ?? ''
    const from = editing ?? active
    const asked = askGroups(current)
    const was = from ? asked.find((group) => group.field === from.key && group.indexes.includes(from.index)) : undefined
    change(next)
    if (willRemember) remember(sel.key, source, pickValue.trim())
    // Снятая галочка — только на это заполнение: те же ячейки, выделенные снова, — галочка включена.
    setRememberOff(null)
    setPick(null)
    setToast({ id: Date.now(), filled })
    // Окошко закрыть сейчас: следующее решение откроет новое (с подсветкой с чистого листа).
    setEditing(null)
    // Решение — следующее по порядку вкладки (nextPanelGroup); заполняли не решение — nextGroup, как раньше.
    const left = askGroups(next)
    const group = (was && nextPanelGroup(panelItems(current, asked), panelItems(next, left), was)) ??
      nextGroup(left, was ?? { key: '', field: from?.key ?? sel.key }, next.fields.map((field) => field.key))
    if (group) openGroup(group, next)
    else { setColFilter(null); closeEditor() }
  }

  // «Отменить» в тосте: фильтр следующего решения скрыл бы откатанные ячейки — снять его, окошко закрыть.
  function undoFill() {
    setColFilter(null)
    setEditing(null)
    undo()
  }

  // Ответ из окошка (щелчок по пункту, Enter, цифра, «Сохранить»): только в активную ячейку. Одна выделенная — при
  // включённой галочке полосы ответ ещё и запоминается, после вопроса — следующий вопрос столбца; несколько выделенных —
  // окошко закрывается, выделение остаётся. changed — ячейку править (без правки — не трогаем).
  // Вопрос в поле правила без ручного фильтра — дальше следующее решение по вкладке «Вопросы» (как fillSelection: то же
  // сочетание в следующем поле правила), а не следующий вопрос столбца.
  function answer(value: string, changed: boolean) {
    if (!editing || !editField || !editCellValue) return
    const before = latest.current
    if (changed) editCell(editing.index, editField.key, value)
    if (multi) { closeEditor(); return }
    if (changed && willRemember && sel?.indexes[0] === editing.index && sel.key === editing.key) remember(editField.key, editCellValue.source, value.trim())
    const after = latest.current
    if (changed && editField.rule && editCellValue.status === 'ask' && !colFilter?.manual && before && after) {
      const asked = askGroups(before)
      const was = asked.find((group) => group.field === editing.key && group.indexes.includes(editing.index))
      const group = was && nextPanelGroup(panelItems(before, asked), panelItems(after, askGroups(after)), was)
      if (group) { openGroup(group, after); return }
    }
    afterAnswer(editing, editCellValue.status === 'ask')
  }

  // Обработчики строк — стабильные ссылки: строки (memo) не перерисовываются от каждой перерисовки страницы.
  const onCellClick = useEvent(clickCell)
  const onRowPhoto = useCallback((sourceRow: number) => setPhoto(markingApi.photoUrl(fileId, sourceRow)), [fileId])

  // Окно строк (позиции среди видимых строк from…to): до первого замера — первые FIRST_ROWS; обёртка без высоты (jsdom) —
  // все. Активная строка и строка с tabIndex 0 рисуются всегда (фокус и Tab не теряются, когда их прокрутили из окна);
  // пропуски между нарисованными строками — распорки той же высоты.
  let from = 0, to = shown.length
  if (!view) to = Math.min(shown.length, FIRST_ROWS)
  else if (view.height > 0 && view.rowH > 0) {
    const fit = Math.ceil(view.height / view.rowH) + 1
    const top = Math.max(0, Math.min(view.first, shown.length - fit))
    from = Math.max(0, top - OVERSCAN)
    to = Math.min(shown.length, top + fit + OVERSCAN)
  }
  const rowH = view?.rowH ?? 0
  const tabAt = tabCell ? tabCell.split('|') : null
  const keep = [active ? shownPos.get(active.index) : undefined, tabAt ? shownPos.get(Number(tabAt[0])) : undefined]
    .filter((pos): pos is number => pos !== undefined && (pos < from || pos >= to))
  const drawn = [...new Set([...keep, ...Array.from({ length: to - from }, (_, i) => from + i)])].sort((a, b) => a - b)
  const colCount = 1 + (hasPhotos ? 1 : 0) + fields.length
  const spacer = (rows: number) => rows > 0 && rowH > 0 && <tr className="mk-spacer" aria-hidden="true"><td colSpan={colCount} style={{ height: rows * rowH }} /></tr>

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="marking" onLogout={onLogout} />
    <section className="directory-page mk-page mk-file-page">
      {/* Шапка файла одной строкой: «Все файлы», название и лист; в центре путь файла; справа отмена и возврат, меню «⋯»
          и главная кнопка этапа. Узко — путь переносится второй строкой. */}
      <header className="mk-head">
        <div className="mk-head-file">
          <Link href={paths.marking()} className="icon-button sm" aria-label="Все файлы" data-tip="Все файлы"><ArrowLeftIcon size={16} /></Link>
          <h1 data-tip={result?.fileName}>{result?.fileName ?? 'Маркировки'}</h1>
          {/* Лист — только если есть из чего выбрать и исходный Excel хранится (без него сервер заново не разберёт). */}
          {result && result.sheets.length > 1 && result.hasSource && <span className="mk-sheet-pick">
            <select aria-label="Лист" value={result.sheet} disabled={parsing || checking}
              onChange={(event) => void pickSheet(event.target.value)}>
              {result.sheets.map((sheet) => <option key={sheet} value={sheet}>{sheet}</option>)}
            </select>
            <ChevronDownIcon size={14} />
          </span>}
        </div>
        {result && <>
          <MarkingPath asks={siteAskCount > 0 ? 'current' : 'done'} check={siteAskCount > 0 ? 'ahead' : checkedClean ? 'done' : 'current'} site={copyPrimary ? 'current' : 'ahead'}
            checkNote={check && check.checked > 0 ? (remarks.length === 0 ? 'замечаний нет' : `${remarks.length} ${plural(remarks.length, 'замечание', 'замечания', 'замечаний')}`) : ''}
            solved={askAll - decisionsLeft} items={pathItems}
            note={siteN > 0 ? `${siteN} мешают проверке${ruleN > 0 ? ` · ${ruleN} по правилу, можно позже` : ''}` : ruleN > 0 ? `${ruleN} по правилу — нужны роботу и Excel` : ''}
            disabled={parsing} onAsks={() => pickFilter('ask')} onCheck={() => { setPanel('remarks'); setSideHidden(false) }}
            onItem={(key) => { const item = cards.flatMap((card) => card.items).find((at) => at.key === key); if (item) openGroup(item.groups[0], result) }} />
          <div className="mk-head-actions">
            {/* Отмена и возврат. Стеки — в ref: каждая правка, отмена и возврат перерисовывают страницу (setResult), состояние кнопок свежее. */}
            <span className="mk-history">
              <IconButton size="sm" label="Отменить правку" tooltip="Отменить (Ctrl+Z)" aria-keyshortcuts="Control+Z"
                disabled={parsing || history.current.past.length === 0} onClick={undo}><UndoIcon size={14} /></IconButton>
              <IconButton size="sm" label="Вернуть правку" tooltip="Вернуть (Ctrl+Shift+Z)" aria-keyshortcuts="Control+Shift+Z"
                disabled={parsing || history.current.future.length === 0} onClick={redo}><RedoIcon size={14} /></IconButton>
            </span>
            {/* Занятость действий меню «⋯» (меню закрывается — там её не видно); «Проверить» главной кнопкой показывает её сама. */}
            {(exporting || (checking && !checkPrimary)) && <span className="mk-head-busy" role="status">{exporting ? 'Готовим Excel…' : 'Проверяем…'}</span>}
            <IconButton ref={morePop.anchor} size="sm" label="Ещё действия" aria-haspopup="menu" aria-expanded={morePop.open} onClick={morePop.toggle}><MoreIcon size={16} /></IconButton>
            {/* Остальные действия; главная кнопка этапа здесь не повторяется. Недоступный пункт — с причиной под названием. */}
            <Menu anchor={morePop.anchor} open={morePop.open} onClose={morePop.close} align="end" width={280} label="Ещё действия" className="mk-more-menu">
              {/* Фото — из исходного Excel: без него оценивать нечего; администратор может выключить оценку. */}
              {result.hasSource && result.photoKinds && <MenuItem onClick={() => void estimatePhotos()} disabled={parsing || checking}>
                {estimating ? 'Смотрим фото…' : moreText('Оценить по фото', parsing ? busyReason : checking ? 'идёт проверка' : '')}</MenuItem>}
              <MenuItem icon={<DownloadIcon size={16} />} onClick={() => void download()} disabled={parsing || exporting}>
                {exporting ? 'Готовим…' : moreText('Скачать Excel', parsing ? busyReason : askCount > 0 ? `Остались ячейки без ответа: ${askCount}` : '')}</MenuItem>
              <MenuItem onClick={() => void copyRobot()} disabled={parsing}>{moreText('Скопировать для робота', parsing ? busyReason : '')}</MenuItem>
              {/* «Проверить» не главная: есть неразобранные замечания (перепроверки во вкладке «Замечания» тогда нет) или
                  вопросы сайта. Проверено и чисто — «Проверить заново» во вкладке. */}
              {!checkPrimary && !checkedClean && <MenuItem onClick={() => void runCheck()} disabled={parsing || checking || siteAskCount > 0}>
                {checking ? 'Проверяем…' : moreText('Проверить', parsing ? busyReason : siteAskCount > 0 ? askFirst : '')}</MenuItem>}
              {!copyPrimary && <MenuItem onClick={() => void copy()} disabled={parsing || siteAskCount > 0}>
                {moreText('Скопировать для сайта', parsing ? busyReason : siteAskCount > 0 ? askFirst : '')}</MenuItem>}
            </Menu>
            {/* Главная кнопка этапа: вопросы сайта — «Ответить»; проверки не было — «Проверить»; проверено и чисто —
                «Скопировать для сайта»; неразобранные замечания — никакой. */}
            {siteAskCount > 0 && askList.length > 0 ? <Button variant={bar ? 'secondary' : 'primary'} className="with-icon" onClick={() => openGroup(cards[0]?.items[0]?.groups[0] ?? askList[0], result)} disabled={parsing}
              aria-keyshortcuts="F8" data-tip="Следующий вопрос — F8, предыдущий — Shift+F8">Ответить на {siteN}<ArrowRightIcon size={16} /></Button>
              : checkPrimary ? <Button onClick={() => void runCheck()} loading={checking} loadingText="Проверяем…" disabled={parsing}>Проверить</Button>
              : copyPrimary && <Button onClick={() => void copy()} disabled={parsing}>Скопировать для сайта</Button>}
          </div>
        </>}
      </header>

      {status && <p className="mk-status-line" role="status">{status}</p>}
      {copied !== null && <div className="mk-copy-help" role="status">
        <p className="mk-copy-help-title">Скопировано строк: {copied}. Как вставить на m-ark.asia:</p>
        <ol>
          <li>Обновите страницу (F5) и не щёлкайте по ячейкам.</li>
          <li>Нажмите «Черновик» над таблицей.</li>
          <li>Нажмите Tab 6 раз, пока вокруг таблицы не появится голубая рамка.</li>
          <li>Нажмите Ctrl+V.</li>
        </ol>
        <small>Вставка идёт сверху вниз: уже имеющиеся черновики перезаписываются, недостающие сайт создаёт сам.</small>
        <button type="button" className="icon-button ghost mk-copy-help-close" aria-label="Закрыть инструкцию" title="Закрыть" onClick={() => setCopied(null)}><CloseIcon /></button>
      </div>}
      {robotCopied && <div className="mk-copy-help" role="status">
        <p className="mk-copy-help-title">Скопировано для робота. Как заполнить на m-ark.asia:</p>
        <ol>
          <li>Сначала вставьте строки на m-ark.asia, как обычно («Скопировать для сайта» и Ctrl+V).</li>
          <li>На странице черновиков m-ark.asia нажмите закладку «Робот m-ark».</li>
          <li>В окне робота нажмите Ctrl+V, затем «Заполнить».</li>
        </ol>
        {/* React 19 не рендерит javascript: в href — ставим через ref; щелчок здесь ничего не запускает, ссылку перетаскивают в закладки. */}
        <small>Закладки ещё нет? Перетащите эту ссылку на панель закладок браузера: <a ref={(link) => link?.setAttribute('href', robotBookmark())}
          title="Перетащите на панель закладок" onClick={(event) => event.preventDefault()}>Робот m-ark</a></small>
        <button type="button" className="icon-button ghost mk-copy-help-close" aria-label="Закрыть инструкцию для робота" title="Закрыть" onClick={() => setRobotCopied(false)}><CloseIcon /></button>
      </div>}
      {loadState === 'notFound' && <Alert>Файл не найден: его удалили или ссылка неверная. Вернитесь к списку файлов.</Alert>}
      {error && <Alert onClose={loadState === 'error' ? undefined : () => setError('')}>{error}</Alert>}
      {result?.ai?.error && <Alert tone="warn">ИИ не ответил: {result.ai.error}, нерешённое оставлено человеку</Alert>}
      {decisionError && <Alert onClose={() => setDecisionError(null)}
        action={<button type="button" className="button-link" onClick={decisionError.retry}>Повторить</button>}>{decisionError.message}</Alert>}
      {check?.ai?.error && <Alert tone="warn">Проверка неполная: {check.ai.error}</Alert>}

      {/* Пока идёт разбор другого листа — таблицы нет: ответы в прежнюю пропали бы. */}
      {result && counts && !parsing && <>
        {save.state === 'error' && <Alert action={<button type="button" className="button-link" onClick={() => void retrySave()}>Повторить</button>}>Не сохранено: {save.message}{copyStale ? '. Таблицу изменили после копирования — скопируйте заново.' : markPending && '. Скопированное не отмечено «выгружено».'}</Alert>}
        {/* Строка fx над таблицей, во всю ширину — активная ячейка: поле и строка, значение, откуда оно. Свёрнута — одна
            строка с многоточием в конце; развёрнута — по строке на поле. */}
        <div className={fxOpen ? 'mk-fx open' : 'mk-fx'} aria-label="Активная ячейка" role="group">
          {current && activeRow && activeField && activeCell ? <>
            <span className="mk-fx-cell"><b>{SHORT_TITLES[activeField.key] ?? activeField.title}</b> · строка {current.index + 1}</span>
            <span className="mk-fx-label" aria-hidden="true">fx</span>
            <b className="mk-fx-value">{activeCell.value || <span className="dir-none">{activeCell.status === 'ask' ? (activeField.options ? 'выберите' : 'укажите') : '—'}</span>}</b>
            <FxSource field={activeField} cell={activeCell} sourceRow={activeRow.sourceRow} linked={linkedSources(result, activeRow, activeField.key)}
              qty={QTY_KEYS.includes(activeField.key) ? qtyCheck(activeRow) : null} open={fxOpen} />
            <IconButton size="sm" tone="ghost" className="mk-fx-toggle" label={fxOpen ? 'Свернуть' : 'Развернуть'} aria-expanded={fxOpen}
              onClick={() => setFxOpen(!fxOpen)}>{fxOpen ? <ChevronUpIcon size={14} /> : <ChevronDownIcon size={14} />}</IconButton>
          </> : <span className="dir-none">Выберите ячейку</span>}
        </div>
        {/* Таблица (своя прокрутка) и боковая панель 300px (своя; скрывается в полосу с вкладками). */}
        <div className={sideHidden ? 'mk-work mk-side-off' : 'mk-work'}>
        <div ref={wrapRef} className="dir-table-wrap mk-table-wrap" onKeyDown={tableKey} onScroll={(event) => {
          // Окно строк — по прокрутке, не чаще раза в кадр.
          if (!viewFrame.current) viewFrame.current = requestAnimationFrame(() => { viewFrame.current = 0; measureView() })
          // Ячейка окошка целиком ушла под закреплённые шапку или столбцы «№», «Фото» и «Артикул» либо за край обёртки — закрываем,
          // иначе окошко поедет за невидимой ячейкой (под шапку сайта). Пока видна хоть частично — едет за ней.
          if (!editing || !anchor.current) return
          const wrap = event.currentTarget.getBoundingClientRect()
          const cell = anchor.current.getBoundingClientRect()
          // Закреплены ячейки шапки (th), а не thead — он уезжает со строками; угловые th («№» и «Фото») стоят на месте.
          const corner = event.currentTarget.querySelector('th')?.getBoundingClientRect()
          const photoHead = event.currentTarget.querySelector('th.mk-photo')?.getBoundingClientRect()
          const headBottom = corner?.bottom ?? wrap.top
          const cornerRight = photoHead?.right ?? corner?.right ?? wrap.left
          // Артикул уже прилип к «№» и «Фото» — закреплённая область до его правого края; до того он едет со всеми.
          const article = event.currentTarget.querySelector('th.mk-article')?.getBoundingClientRect()
          const stickyRight = article && article.left <= cornerRight + 1 ? article.right : cornerRight
          // Ячейка самого артикула закреплена — по горизонтали не уезжает.
          const pinned = anchor.current.closest('td.mk-article') !== null
          if (cell.bottom <= headBottom || cell.top >= wrap.bottom || (!pinned && (cell.right <= stickyRight || cell.left >= wrap.right))) setEditing(null)
        }}>
          {/* mk-pin-article — столбец «Артикул» закреплён рядом с «№» и «Фото» (разделитель — справа от него); mk-has-photo —
              есть столбец «Фото» (закреплён, ширина --mk-photo-w); mk-filtered — строки отфильтрованы (номера строк другим цветом). Сетка: выделенные ячейки — aria-selected. */}
          <table role="grid" aria-label="Строки файла" aria-multiselectable="true" aria-rowcount={shown.length + 1} className={['sheet mk-table', fieldKeys.has('article') && 'mk-pin-article', hasPhotos && 'mk-has-photo', (filter !== 'all' || colFilter) && 'mk-filtered'].filter(Boolean).join(' ')}>
            {/* «№», «Фото» (если у файла есть фото) и «Артикул» закреплены; скрытые столбцы («С вопросами») не рисуются,
                перед столбцом, у которого слева скрыты другие, — двойная линия (mk-gap-before). Строки в DOM — только окно:
                число строк и номер строки — aria-rowcount и aria-rowindex (шапка — 1). */}
            <thead><tr aria-rowindex={1}><th title="Номер строки">№</th>{hasPhotos && <th className="mk-photo">Фото</th>}{fields.map((field) => {
              const short = SHORT_TITLES[field.key]
              // Полное название — подсказкой на тексте заголовка, а не на th: над кнопкой фильтра — только её подсказка.
              const count = askIn.get(field.key)
              const filtered = colFilter?.field === field.key
              // Название, сколько вопросов в столбце, кнопка фильтра (активная — на столбце стоит фильтр).
              // Ширина столбца — не меньше самого длинного текста ячейки во всей таблице (mk-col-size, в символах): окно строк
              // меняет набор строк в DOM, а столбцы при прокрутке не прыгают.
              const chars = stats?.widths.get(field.key) ?? 0
              return <th key={field.key} className={[field.key === 'article' && 'mk-article', gaps.has(field.key) && 'mk-gap-before'].filter(Boolean).join(' ') || undefined}>
                {chars > 0 && <span className={field.rule ? 'mk-col-size mk-col-size-rule' : 'mk-col-size'} aria-hidden="true" style={{ width: `${chars + 2}ch` }} />}
                <div className="mk-th-box">
                  <span className="mk-th" title={short ? field.title : undefined}>{short ?? field.title}</span>
                  {count ? <span className="count warn mk-col-ask">{count}<span className="sr-only"> {plural(count, 'вопрос', 'вопроса', 'вопросов')}</span></span> : null}
                  <IconButton size="xs" tone="ghost" className={filtered ? 'mk-col-filter active' : 'mk-col-filter'} label={`Фильтр: ${field.title}${filtered ? ' (включён)' : ''}`}
                    aria-haspopup="dialog" aria-expanded={filterField === field.key}
                    onClick={(event) => { filterAnchor.current = event.currentTarget; setFilterField((open) => open === field.key ? null : field.key) }}><FilterIcon size={14} /></IconButton>
                </div>
              </th>
            })}</tr></thead>
            {/* Фильтр прячет строки, но индекс — исходный в result.rows (номер «Строка», окошко, data-cell). Рисуются только
                строки окна (drawn), между ними и по краям — распорки; строка — SheetRow в memo со своим срезом состояния. */}
            <tbody>{drawn.map((pos, at) => {
              const index = shown[pos]
              const own = (cell: CellRef | null) => cell?.index === index ? cell.key : null
              return <Fragment key={index}>
                {spacer(pos - (at === 0 ? 0 : drawn[at - 1] + 1))}
                <SheetRow row={result.rows[index]} index={index} pos={pos} fields={fields} gaps={gaps} hasPhotos={hasPhotos}
                  photo={photos[result.rows[index].sourceRow]} remarks={cellRemarks}
                  flash={flash === `${index}` || flash.startsWith(`${index}|`) ? flash : ''}
                  activeKey={own(active)} openKey={own(editing)} selKey={sel && selected.has(index) ? sel.key : null}
                  tabKey={tabAt && Number(tabAt[0]) === index ? tabAt[1] : null} onCell={onCellClick} onPhoto={onRowPhoto} />
              </Fragment>
            })}{spacer(shown.length - (drawn.length > 0 ? drawn[drawn.length - 1] + 1 : 0))}</tbody>
          </table>
        </div>
        <aside className="mk-side" aria-label="Боковая панель">
          {/* Свёрнута — полоса с вертикальными вкладками: щелчок открывает панель на этой вкладке. */}
          {sideHidden ? <div className="dir-seg mk-side-rail">
            {([
              { value: 'ask', label: 'Вопросы', count: decisionsLeft, tone: '', unit: plural(decisionsLeft, 'решение', 'решения', 'решений') },
              { value: 'row', label: 'Строка', count: 0, tone: '', unit: '' },
              { value: 'remarks', label: 'Замечания', count: groups.length, tone: ' warn', unit: plural(groups.length, 'замечание', 'замечания', 'замечаний') },
            ] as const).map((tab) => <button key={tab.value} type="button" className={tab.value === panel ? 'active' : undefined}
              aria-label={`Показать панель: ${tab.label}${tab.count > 0 ? `, ${tab.count} ${tab.unit}` : ''}`}
              onClick={() => { setPanel(tab.value); setSideHidden(false) }}>
              {tab.label}{tab.count > 0 && <span className={`count${tab.tone}`}>{tab.count}</span>}
            </button>)}
          </div> : <>
          <Segmented role="tablist" label="Боковая панель" value={panel} onChange={setPanel} options={[
            { value: 'ask', label: 'Вопросы' },
            { value: 'row', label: 'Строка' },
            { value: 'remarks', label: 'Замечания', count: groups.length || undefined, countTone: 'warn' },
          ]} />
          {/* Решения карточками (panelItems): поле или «Нет в правиле»; щелчок по пункту — его ячейки выделены, окошко первой
              открыто (пункт правила — в первом поле правила). Открытое сейчас решение — то, где активная ячейка. */}
          {panel === 'ask' && <div className="mk-side-body" role="tabpanel" aria-label="Вопросы">
            {askAll > 0 && <div className="mk-side-progress">
              <p>Решено <b>{askAll - decisionsLeft} из {askAll}</b></p>
              <ProgressBar value={askAll - decisionsLeft} max={askAll} label="Решено" />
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
                  <h3><span className="status-dot warn" aria-hidden="true" /><span className="mk-ask-title">{card.title}</span>
                    <small>{card.rows} {plural(card.rows, 'строка', 'строки', 'строк')}</small></h3>
                  {card.kind === 'rule' && <>
                    <p className="mk-ask-tags">{card.fields.map((key) => <span key={key} className="tag">{SHORT_TITLES[key] ?? result.fields.find((field) => field.key === key)?.title ?? key}</span>)}</p>
                    {card.items.some((item) => item.combo) && <p className="mk-ask-hint">Сочетаний верха и вида обуви нет в правиле — впишите значения вручную</p>}
                  </>}
                  <ul>{(open ? card.items : card.items.slice(0, ASK_FOLD)).map((item) => {
                    const n = item.count
                    const text = [item.label, item.note].filter(Boolean).join(', ')
                    const label = card.kind === 'rule' ? `Нет в правиле: ${text}, ${n} ${plural(n, 'строка', 'строки', 'строк')}`
                      : `${card.title}: ${text}, ${n} ${plural(n, 'ячейка', 'ячейки', 'ячеек')}`
                    return <li key={item.key}><button type="button" className="mk-ask-item" aria-label={label} aria-current={on(item) || undefined}
                      onClick={() => openGroup(item.groups[0], result)}>
                      <span className="mk-ask-item-top">
                        <span className="mk-ask-item-label">{item.label}</span>
                        {!item.qty && <span className="mk-ask-n">{n}</span>}
                        <ChevronRightIcon size={14} />
                      </span>
                      {item.note && <span className="mk-ask-item-note">{item.note}</span>}
                    </button></li>
                  })}</ul>
                  {card.items.length > ASK_FOLD && (!open || at < ASK_FOLD) && <button type="button" className="button-link mk-ask-more" aria-expanded={open} onClick={toggle}>
                    {open ? <>Свернуть<ChevronUpIcon size={14} /></> : <>Ещё {card.items.length - ASK_FOLD}<ChevronDownIcon size={14} /></>}
                  </button>}
                  {/* Правило маркировок правит администратор; несохранённое досылает уход со страницы (эффект с flush). */}
                  {card.kind === 'rule' && isAdmin(user) && <Link href={paths.markingRules} className="button-link mk-ask-rules">Открыть правило маркировок</Link>}
                </section>
              })}
              <p className="mk-ask-help">Щелчок по пункту выделяет его ячейки. Дальше — выбрать значение и Ctrl+Enter.</p>
            </>}
          </div>}
          {/* Строка активной ячейки: фото, наименование, все поля с тем, откуда значение. */}
          {panel === 'row' && <div className="mk-side-body" role="tabpanel" aria-label="Строка">
            {!current || !activeRow ? <p className="mk-side-empty">Выберите ячейку в таблице</p> : <>
              <p className="mk-side-title">Строка {current.index + 1}<small> · в файле {activeRow.sourceRow}</small></p>
              {photos[activeRow.sourceRow] && <button type="button" className="mk-side-photo" aria-label={`Открыть фото строки ${current.index + 1}`}
                onClick={() => setPhoto(markingApi.photoUrl(fileId, activeRow.sourceRow))}><img src={photos[activeRow.sourceRow]} alt="" /></button>}
              {(activeRow.cells.kind?.source.trim() || activeRow.cells.usage?.source.trim()) && <p className="mk-side-name">{activeRow.cells.kind?.source.trim() || activeRow.cells.usage?.source}</p>}
              <dl className="mk-row-fields">{result.fields.map((field) => {
                const cell = activeRow.cells[field.key]
                if (!cell) return null
                return <Fragment key={field.key}>
                  <dt>{SHORT_TITLES[field.key] ?? field.title}</dt>
                  <dd className={field.key === current.key ? 'active' : undefined}><span>{cell.value || <span className="dir-none">—</span>}</span><small>{cellOrigin(cell)}</small></dd>
                </Fragment>
              })}</dl>
            </>}
          </div>}
          {/* Замечания проверки: группы с «Принять», «Другое», «Оставить»; проверено и чисто — «Проверить заново». */}
          {panel === 'remarks' && <div ref={remarksRef} className="mk-side-body mk-check" role="tabpanel" aria-label="Замечания">
            {remarks.length > 0 ? <>
              <div className="mk-check-head">
                <h2>{groups.length} {plural(groups.length, 'группа', 'группы', 'групп')} · {remarkRowCount} {plural(remarkRowCount, 'строка', 'строки', 'строк')}</h2>
                {hinted.length > 0 && <Button size="sm" onClick={() => acceptRemarks(hinted, 'head')}>Принять все подсказки ({hinted.length})</Button>}
              </div>
              <ul>{groups.map((group, at) => <RemarkGroupItem key={group.key} result={result} group={group}
                onJump={(index) => setTarget({ index, key: group.field, flash: true })}
                onAccept={() => acceptRemarks([group], at)}
                onKeep={() => keepRemark(group, at)}
                onPick={(value) => pickRemark(group, at, value)} />)}</ul>
            </> : checkedClean ? <>
              <div className="mk-check-ok" role="status">
                <span><CheckIcon size={16} />Замечаний нет</span>
                <Button variant="secondary" size="sm" onClick={() => void runCheck()} loading={checking} loadingText="Проверяем…" disabled={parsing || siteAskCount > 0}
                  aria-describedby={siteAskCount > 0 ? recheckReason : undefined}>Проверить заново</Button>
              </div>
              {/* Почему «Проверить заново» недоступна — словами, а не только серой кнопкой; вне role="status". */}
              {siteAskCount > 0 && <small id={recheckReason} className="mk-check-reason">Сначала ответьте на вопросы</small>}
            </> : <p className="mk-side-empty">Проверки ещё не было</p>}
          </div>}
          {/* Внизу панели, вне прокрутки тела. */}
          <div className="mk-side-foot">
            <Button variant="link" className="with-icon" onClick={() => setSideHidden(true)}>Скрыть панель<ChevronRightIcon size={14} /></Button>
          </div>
          </>}
        </aside>
        </div>
        {/* Нижняя полоса: что заполнится (текст из файла → значение · сколько ячеек), запомнить ли, «Заполнить». */}
        {bar && sel && selField && <div className="mk-fillbar" role="group" aria-label="Заполнение выделенного">
          <span className="mk-fillbar-what">
            {selSource !== null && <span>{selSource ? `“${selSource}”` : '(пусто)'}</span>}
            <ArrowRightIcon size={14} />
            {pickValue.trim() ? <b>{pickValue.trim()}</b> : <span className="dir-none">выберите значение</span>}
            <span>· {selField.rule
              ? `${plural(fillCount, 'заполнится', 'заполнятся', 'заполнятся')} ${fillCount} ${plural(fillCount, 'вопрос', 'вопроса', 'вопросов')} из ${sel.indexes.length} ${plural(sel.indexes.length, 'выделенной', 'выделенных', 'выделенных')}`
              : `${fillCount} ${plural(fillCount, 'ячейка', 'ячейки', 'ячеек')}`}</span>
          </span>
          {memo?.ok && <label className="mk-fillbar-remember"><input type="checkbox" checked={rememberOn}
            onChange={(event) => setRememberOff(event.target.checked ? null : selSig)} />Запомнить для следующих файлов</label>}
          {humans.length > 0 && <small className="mk-fillbar-note">{humans.map(({ value, count }) =>
            `в ${count} ${plural(count, 'ячейке', 'ячейках', 'ячейках')} с этим текстом уже стоит “${value}”`).join('; ')}</small>}
          {memo && !memo.ok && <small className="mk-fillbar-note">не запомнится: {memo.reason}</small>}
          <Button size="sm" onClick={fillSelection} disabled={!pickValue.trim() || fillCount === 0}
            aria-keyshortcuts="Control+Enter">Заполнить {fillCount} · Ctrl+Enter</Button>
        </div>}
        {/* Нижняя строка (под полосой заполнения): фильтр строк фишками с образцом цвета и числом строк, легенда цветов;
            справа — столбцы, фильтр столбца, сколько показано и «Снять фильтр», исправленное автоматически, сохранение. */}
        <div className="mk-bottombar">
          <span className="mk-bottombar-label" aria-hidden="true">Показать строки:</span>
          <span className="mk-row-chips" role="radiogroup" aria-label="Строки">
            {ROW_CHIPS.map((chip) => <button key={chip.value} type="button" role="radio" aria-checked={filter === chip.value} data-value={chip.value}
              tabIndex={chip.value === filter ? 0 : -1} className={filter === chip.value ? 'chip-button active' : 'chip-button'}
              onClick={() => pickFilter(chip.value)} onKeyDown={chipKey}>
              <span className={chip.swatch ? `mk-swatch ${chip.swatch}` : 'mk-swatch'} aria-hidden="true">{chip.value === 'remark' && <InfoIcon size={12} />}</span>
              {chip.label}<span className="count">{rowsIn(chip.value)}</span>
            </button>)}
          </span>
          <IconButton ref={legendPop.anchor} size="sm" tone="ghost" label="Легенда цветов" aria-haspopup="dialog" aria-expanded={legendPop.open}
            onClick={legendPop.toggle}><InfoIcon size={16} /></IconButton>
          <Popover anchor={legendPop.anchor} open={legendPop.open} onClose={legendPop.close} role="dialog" label="Легенда цветов" className="mk-legend">
            <ul>
              <li><span className="mk-swatch mk-ask" aria-hidden="true" />Вопрос: нужен ответ</li>
              <li><span className="mk-swatch mk-fixed" aria-hidden="true" />Человек или расчёт</li>
              <li><span className="mk-swatch mk-memo" aria-hidden="true">Аа</span>Из памяти решений</li>
              <li><span className="mk-swatch mk-ai" aria-hidden="true" />ИИ</li>
              <li><span className="mk-swatch mk-by-rule" aria-hidden="true" />По правилу</li>
              <li><span className="mk-swatch" aria-hidden="true" />Из файла или словарь</li>
              <li><span className="mk-swatch mk-swatch-remark" aria-hidden="true"><InfoIcon size={12} /></span>Замечание проверки</li>
            </ul>
          </Popover>
          <span className="mk-bottombar-end">
            {/* Столбцы: вопросов не было или набор «С вопросами» — все столбцы файла — переключать нечего. */}
            {hadAsks && askFields.length < result.fields.length && <Button variant="link" size="sm" onClick={() => pickCols(cols === 'ask' ? 'all' : 'ask')}
              data-tip={cols === 'ask' && hiddenAsks > 0 ? `в скрытых столбцах ${hiddenAsks} ${plural(hiddenAsks, 'вопрос', 'вопроса', 'вопросов')}` : undefined}>
              {cols === 'ask' ? `Столбцы: ${askFields.length} с вопросами из ${result.fields.length}` : `Столбцы: все ${result.fields.length}`}</Button>}
            {/* Фильтр столбца (решение): поле, текст из файла, только вопросы; крестик — снять. */}
            {colFilter && <span className="chip mk-filter-chip">
              <span className="mk-filter-chip-text" data-tip={chipText}>{chipText}</span>
              <IconButton size="xs" tone="ghost" label="Снять фильтр столбца" onClick={dropColFilter}><CloseIcon size={14} /></IconButton>
            </span>}
            {(filter !== 'all' || colFilter) && <span className="mk-bottombar-shown">
              Показано {shown.length} из {result.rows.length} {plural(result.rows.length, 'строки', 'строк', 'строк')}
              <Button variant="link" onClick={dropFilters}>Снять фильтр</Button>
            </span>}
            {counts.auto > 0 && <span>Исправлено автоматически: {counts.auto}</span>}
            {(save.state === 'saving' || save.state === 'saved') && <span className="mk-save" aria-live="polite">{save.state === 'saving' ? 'Сохраняем…' : 'Сохранено'}</span>}
          </span>
        </div>
        {toast && <Toast key={toast.id} tone="ok" action={{ label: 'Отменить', onClick: undoFill }} onClose={() => setToast(null)}>
          {`${plural(toast.filled, 'Заполнена', 'Заполнены', 'Заполнено')} ${toast.filled} ${plural(toast.filled, 'ячейка', 'ячейки', 'ячеек')}`}
        </Toast>}
      </>}

      {/* Ширина — в CSS (.mk-pop-cell): с ней окошко меряется уже при первом размещении. Какие ячейки заполнятся —
          задаёт выделение: в окошке только выбор значения. */}
      {!parsing && editing && editRow && editField && editCellValue && <Popover key={`${editing.index}|${editing.key}`} anchor={anchor} open onClose={() => setEditing(null)} role="dialog" label={editField.title} className="mk-pop mk-pop-cell">
        <CellEditor field={editField} rows={`строка ${editing.index + 1}`} cell={editCellValue} initialQuery={editing.query} multi={multi}
          onHighlight={(value) => setPick(value === null ? null : { key: editing.key, value })} onFill={bar ? fillSelection : undefined}
          // Список: без правки ячейку не трогаем.
          onPick={(value) => answer(value, value !== editCellValue.value)}
          // Текст: без правки ячейку не трогаем; исключение — непустой ответ на вопрос (ask): подтверждение снимает вопрос.
          onSave={(value) => answer(value, value.trim() !== editCellValue.value.trim() || (editCellValue.status === 'ask' && Boolean(value.trim())))} />
      </Popover>}
      {/* Окошко фильтра столбца — у кнопки в заголовке; «Показать N» считает строки вместе с фильтром строк. */}
      {!parsing && result && filterInfo && <Popover key={filterInfo.key} anchor={filterAnchor} open onClose={() => setFilterField(null)} role="dialog" label={`Фильтр: ${filterInfo.title}`} className="mk-filter-pop">
        <ColumnFilterEditor result={result} field={filterInfo} initial={colFilter?.field === filterInfo.key ? colFilter : null}
          rows={result.rows.flatMap((row, index) => rowMatches(row, filter, remarkRows) ? [index] : [])} onApply={applyColFilter} onCancel={cancelColFilter} />
      </Popover>}
      {photo && <PhotoLightbox photos={[photo]} startIndex={0} onClose={() => setPhoto('')} />}
    </section>
  </main>
}

type SheetRowProps = {
  row: MarkingRow
  // Индекс в result.rows (номер строки, data-cell) и позиция среди видимых строк (aria-rowindex).
  index: number
  pos: number
  // Видимые столбцы и столбцы с двойной линией слева — одни и те же массивы, пока не сменился набор столбцов.
  fields: MarkingField[]
  gaps: ReadonlySet<string>
  hasPhotos: boolean
  photo?: string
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
}

// Строка таблицы: перерисовывается, только когда меняется её строка или её срез активной ячейки, выделения и подсветки.
const SheetRow = memo(function SheetRow({ row, index, pos, fields, gaps, hasPhotos, photo, remarks, flash, activeKey, openKey, selKey, tabKey, onCell, onPhoto }: SheetRowProps) {
  return <tr aria-rowindex={pos + 2}>
    <td className={flash === `${index}` ? 'mk-row-no mk-flash' : 'mk-row-no'} data-row={index} title={`Строка ${row.sourceRow} в файле`}>{index + 1}</td>
    {hasPhotos && <td className="mk-photo">{photo && <button type="button" className="mk-thumb" tabIndex={-1} aria-label={`Фото строки ${index + 1}`}
      onClick={() => onPhoto(row.sourceRow)}><img src={photo} alt="" /></button>}</td>}
    {fields.map((field) => {
      const cell = row.cells[field.key]
      const pin = [field.key === 'article' && 'mk-article', gaps.has(field.key) && 'mk-gap-before'].filter(Boolean).join(' ')
      if (!cell) return <td key={field.key} className={pin || undefined} />
      const notes = remarks.get(`${row.sourceRow}|${field.key}`)
      // Тон — кто решил: вопрос и ИИ — по статусу; зелёный — только правка человека или расчёт (поле правила,
      // исправленное человеком, тоже); из памяти решений и по правилу — свои; словарь и файл — без фона.
      const tone = cell.status === 'ask' || cell.status === 'ai' ? `mk-${cell.status}` : isGreenFix(cell) ? 'mk-fixed'
        : cell.by === BY_MEMORY ? 'mk-memo' : isByRule(cell) ? 'mk-by-rule' : ''
      // mk-rule — поля правила маркировок: длинные (ТН ВЭД по размерам, документ) обрезаются, целиком — в подсказке.
      return <td key={field.key} className={[tone, pin, field.rule && 'mk-rule', notes && 'mk-has-remark', flash === `${index}|${field.key}` && 'mk-flash', activeKey === field.key && 'mk-active'].filter(Boolean).join(' ') || undefined}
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
      </td>
    })}
  </tr>
})

// Количества связаны: у одного — что в файле у остальных той же строки (названия — как в шапке таблицы); не количество — нет.
function linkedSources(result: MarkingResult, row: MarkingRow, key: string) {
  if (!QTY_KEYS.includes(key)) return undefined
  return result.fields.filter((field) => field.key !== key && QTY_KEYS.includes(field.key) && row.cells[field.key])
    .map((field) => ({ title: SHORT_TITLES[field.key] ?? field.title, source: row.cells[field.key].source, from: row.cells[field.key].from }))
}

// Ячейка с tabIndex 0 (roving tabindex, `${index}|${key}`): активная, если видна; иначе первая видимая ячейка таблицы
// (fields — видимые столбцы; shown — видимые строки: индекс → позиция, по порядку таблицы).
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
  // Строки, видимые по фильтру строк (индексы в result.rows), — из них считается «Показать N».
  rows: number[]
  onApply: (filter: ColFilter) => void
  onCancel: () => void
}

// Окошко фильтра столбца: по тексту в файле или значению в таблице, «Содержит…» (сужает список и само условие),
// «Только вопросы», список значений с галочками (число — вопросов или ячеек; сколько уже решено), «Показать N и выделить».
function ColumnFilterEditor({ result, field, initial, rows, onApply, onCancel }: FilterProps) {
  // Числа в окошке — по строкам фильтра строк (rows), как «Показать N».
  const asks = rows.filter((index) => result.rows[index].cells[field.key]?.status === 'ask').length
  const [by, setBy] = useState<'source' | 'value'>(initial?.by ?? 'source')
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
    values: checked === undefined && !contains ? undefined : new Set(on.map((option) => option.key)),
    texts: on.length < list.length ? on.map((option) => option.text) : undefined,
  }
  const n = rows.filter((index) => matchesColumnFilter(result.rows[index], filter)).length

  return <>
    <Segmented role="radiogroup" label="Фильтровать по" value={by} onChange={(next) => { setBy(next); setChecked(undefined) }} options={[
      { value: 'source', label: 'Текст в файле' }, { value: 'value', label: 'Значение в таблице' },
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
      <Button variant="secondary" size="sm" onClick={onCancel}>Отмена</Button>
      <Button size="sm" disabled={n === 0} onClick={() => onApply(filter)}>Показать {n} и выделить</Button>
    </div>
  </>
}

// Откуда значение ячейки — для вкладки «Строка».
function cellOrigin(cell: MarkingCell) {
  if (cell.status === 'ask') return 'вопрос'
  if (cell.status === 'ai') return 'ИИ'
  if (cell.by === BY_HUMAN) return 'человек'
  if (cell.by === BY_MEMORY) return 'из памяти'
  if (isByRule(cell)) return 'по правилу'
  if (cell.by === BY_CALC) return 'расчёт'
  return cell.status === 'fixed' ? 'словарь' : 'из файла'
}

// Столбец файла из cell.from (сервер: «L «CTN 箱», клиент LS7721», «C (без заголовка)»): буква и остальное подписи.
// «по правилу», «по полу, …» и пусто (старые файлы) — null. Переносы строк и лишние пробелы заголовка Excel схлопываются.
function fileColumn(from?: string) {
  const match = from?.replace(/\s+/g, ' ').trim().match(/^([A-Z]{1,3})(?: (.+))?$/)
  return match ? { letter: match[1], title: match[2] ?? '' } : null
}

type QtyCheck = { ok: boolean; text: string }
// Сверка количеств строки для строки fx: коробок × пар в коробке и итого пар («1 × 8 = 8» / «1 × 8 ≠ 9»).
// Какого-то числа нет — null.
function qtyCheck(row: MarkingRow): QtyCheck | null {
  const boxes = cellCount(row.cells.boxes), perBox = cellCount(row.cells.pairsPerBox), total = cellCount(row.cells.totalPairs)
  if (!boxes || !perBox || !total) return null
  const ok = boxes * perBox === total
  return { ok, text: `${boxes} × ${perBox} ${ok ? '=' : '≠'} ${total}` }
}

// Подпись пункта меню «⋯» и тихая строка под ней: почему недоступен или пояснение.
const moreText = (label: string, note: string) => <span className="mk-more-text">{label}{note && <small>{note}</small>}</span>

// Что в файле и почему — в строке fx: метка «в файле · J1» (буква столбца из from и строка файла; название столбца —
// в подсказке), текст из файла, связанные количества «K1 Коробок 1», пояснение, кто из ИИ решил, что было до замены
// по фото. Свёрнуто — в строку; open — по строке на поле, с полными названиями столбцов файла.
function FxSource({ field, cell, linked, qty, sourceRow, open }: { field: MarkingField; cell: MarkingCell; linked?: { title: string; source: string; from?: string }[]; qty?: QtyCheck | null; sourceRow: number; open: boolean }) {
  const from = cell.from?.trim()
  const byRule = field.rule || from?.startsWith('по правилу')
  const byGender = from?.startsWith('по полу')
  const col = fileColumn(from)
  const where = col ? `${col.letter}${sourceRow}${open && col.title ? ` ${col.title}` : ''}` : `строка ${sourceRow}${from ? ` · ${from}` : ''}`
  const label = byRule ? (cell.by === BY_HUMAN ? 'Исправлено вручную' : 'По правилу') : byGender ? `Определено ${from}` : `в файле · ${where}`
  return <div className="mk-fx-source">
    <small className="mk-fx-from" data-tip={!open && !byRule && !byGender && col?.title ? col.title : undefined}>{label}</small>
    {cell.source.trim() ? <span className="mk-pop-source-text">{cell.source}</span> : !byRule && !byGender && !cell.note && <small>не указано</small>}
    {linked?.map((item) => {
      const column = fileColumn(item.from)
      const text = item.source.trim() || 'не указано'
      const at = column ? `${column.letter}${sourceRow}` : ''
      return <small key={item.title} data-tip={!open && column?.title ? column.title : undefined}>
        {open ? `${item.title}${at ? ` · в файле ${at}${column?.title ? ` ${column.title}` : ''}` : ''}: ${text}` : `${at ? `${at} ` : ''}${item.title} ${text}`}
      </small>
    })}
    {/* Итог сверки количеств: сходится — галочка и «=», нет — «≠» тоном предупреждения. */}
    {qty && <small className={qty.ok ? 'mk-fx-qty' : 'mk-fx-qty warn'}>{qty.ok && <CheckIcon size={14} />}{qty.text}</small>}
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
}

// Группа замечаний (одно поле, одно текущее значение, одно предложение): строки — ссылками, поле, первое пояснение
// (остальные — под «ещё N пояснений»); справа — «текущее → предложение» и принять, выбрать другое значение для всех
// строк группы (окошко) или оставить как есть.
function RemarkGroupItem({ result, group, onJump, onAccept, onKeep, onPick }: GroupProps) {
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
    <div className="mk-check-side">
      {hint && <span className="mk-check-change" title={swap}>{swap}</span>}
      <div className="mk-check-actions">
        {hint && <Button size="sm" onClick={onAccept}>Принять</Button>}
        <Button ref={pop.anchor} variant="secondary" size="sm" aria-haspopup="dialog" aria-expanded={pop.open} onClick={pop.toggle}>{hint ? 'Другое ▾' : 'Изменить ▾'}</Button>
        <Button variant="secondary" size="sm" onClick={onKeep}>Оставить</Button>
      </div>
    </div>
    <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} role="dialog" label={field.title} width={360} className="mk-pop">
      <CellEditor field={field} rows={label} cell={cell}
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
  // Окошко открыто печатным символом на ячейке: с него начинается поиск по списку (у текстового поля — новый текст).
  initialQuery?: string
  // Выделено несколько ячеек: щелчок по пункту и цифра только подсвечивают значение (его заполнит Ctrl+Enter),
  // Enter — значение в активную ячейку.
  multi?: boolean
  // Подсвеченный пункт списка или текст поля (null — ничего) — при открытии и при каждой смене.
  onHighlight?: (value: string | null) => void
  // Ctrl+Enter — заполнить выделенное; нет — Ctrl+Enter как Enter.
  onFill?: () => void
  onPick: (value: string) => void
  onSave: (value: string) => void
}

// Пункты списка поля по запросу: все слова запроса входят в пункт (без учёта регистра и ё/е). Не список — пусто.
function listOptions(field: MarkingField, cell: MarkingCell, query: string) {
  const words = norm(query).split(/\s+/).filter(Boolean)
  return field.options ? selectOptions(cell.options, field.options).filter((option) => words.every((word) => norm(option).includes(word))) : []
}

// Окошко ячейки: выбор из списка сайта (с поиском) или правка текста. Список: стрелки — по пунктам, Enter — выбрать;
// при вводе подсвечен первый найденный; цифры 1–9 при пустом поиске — N-й предложенный вариант.
function CellEditor({ field, rows, cell, initialQuery, multi, onHighlight, onFill, onPick, onSave }: EditorProps) {
  const id = useId()
  const text = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState(initialQuery ?? '')
  // Подсвеченное значение. При открытии — текущее значение ячейки, если оно есть в списке (список прокручен к нему,
  // стрелки идут от него); иначе ничего — не первый пункт: Ctrl+Enter залил бы им всё выделенное. Открыто с текстом
  // поиска — первый найденный, как при вводе. У текстового поля — текст в поле.
  const [hl, setHl] = useState<string | null>(() => {
    if (!field.options) return initialQuery ?? cell.value
    if (initialQuery?.trim()) return listOptions(field, cell, initialQuery)[0] ?? null
    return cell.value && selectOptions(cell.options, field.options).includes(cell.value) ? cell.value : null
  })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { onHighlight?.(hl) }, [hl])
  const words = norm(query).split(/\s+/).filter(Boolean)
  const options = listOptions(field, cell, query)
  const active = hl === null ? -1 : options.indexOf(hl)

  // Рамку подсвеченного пункта показываем только после стрелок (и подсветки щелчком или цифрой при нескольких
  // выделенных); ввод в поиск её прячет.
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

  // Щелчок по пункту или цифра: одна выделенная — ответ; несколько — только подсветить (заполнит Ctrl+Enter).
  function choose(option: string) {
    if (!multi) { onPick(option); return }
    setHl(option); setKeyNav(true)
  }

  const fillKey = (event: KeyboardEvent<HTMLInputElement>) => event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey && onFill !== undefined

  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (fillKey(event)) {
      event.preventDefault()
      onFill?.()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setKeyNav(true)
      const next = options.length === 0 ? -1 : active < 0 ? (step > 0 ? 0 : options.length - 1) : (active + step + options.length) % options.length
      setHl(options[next] ?? null)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (options[active]) onPick(options[active])
    } else if (/^[1-9]$/.test(event.key) && query === '' && !event.ctrlKey && !event.metaKey && !event.altKey && Number(event.key) <= suggested) {
      // Пока поиск пуст — цифра выбирает предложенный вариант; после первого символа цифры идут в текст поиска.
      event.preventDefault()
      choose(options[Number(event.key) - 1])
    }
  }

  return <>
    <p className="mk-pop-head"><b>{field.title}</b><span>{rows}</span></p>
    {field.options ? <>
      {/* Вид — как у SearchField (.dir-search), но без него: тот гасит Esc (preventDefault), и окошко бы не закрывалось. */}
      <label className="dir-search">
        <SearchIcon />
        <input role="combobox" aria-expanded="true" aria-controls={`${id}-list`} aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined} aria-label="Поиск по списку" placeholder="Поиск по списку"
          autoFocus autoComplete="off" value={query} onFocus={(event) => { const end = event.target.value.length; event.target.setSelectionRange(end, end) }}
          onChange={(event) => { const next = event.target.value; setQuery(next); setHl(next.trim() ? listOptions(field, cell, next)[0] ?? null : null); setKeyNav(false) }} onKeyDown={keys} />
      </label>
      {/* Щелчок по списку (пункту, подписи, отступу) не забирает фокус у поиска — стрелки и Esc продолжают работать. */}
      <div ref={list} id={`${id}-list`} role="listbox" aria-label={field.title} tabIndex={-1} className={keyNav ? 'mk-pop-list keys' : 'mk-pop-list'} onMouseDown={(event) => event.preventDefault()}>
        {options.length === 0 && <p className="mk-pop-empty">{NOTHING_FOUND_SHORT}</p>}
        {grouped && <p className="menu-label" aria-hidden="true">Предложенные</p>}
        {options.map((option, index) => <Fragment key={option}>
          {grouped && index === suggested && <><hr aria-hidden="true" /><p className="menu-label" aria-hidden="true">Весь список</p></>}
          <div id={`${id}-${index}`} role="option" aria-selected={index === active}
            className={option === cell.value ? 'menu-item active' : 'menu-item'} onClick={() => choose(option)}>
            {option}{option === cell.value && <CheckIcon size={16} />}
          </div>
        </Fragment>)}
      </div>
    </> : <div className="mk-pop-text">
      <input ref={text} autoFocus aria-label={`${field.title}, ${rows.toLowerCase()}`} defaultValue={initialQuery ?? cell.value}
        // Поле правила с частичным значением («…; 40–45: ?») дописывают, а набранный на ячейке символ продолжают — курсор
        // в конец, а не выделение всего текста.
        onFocus={(event) => { const input = event.target; if (initialQuery !== undefined || (field.rule && input.value)) input.setSelectionRange(input.value.length, input.value.length); else input.select() }}
        onChange={(event) => setHl(event.target.value)}
        onKeyDown={(event) => {
          if (fillKey(event)) { event.preventDefault(); onFill?.() } else if (event.key === 'Enter') { event.preventDefault(); onSave(event.currentTarget.value) }
        }} />
      <Button onClick={() => onSave(text.current?.value ?? '')}>Сохранить</Button>
    </div>}
  </>
}
