import { Fragment, KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { Button, IconButton } from '@/shared/components/Button/Button'
import { NOTHING_FOUND_SHORT } from '@/shared/components/EmptyState/EmptyState'
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon, DownloadIcon, InfoIcon, RedoIcon, SearchIcon, UndoIcon } from '@/shared/components/icons'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { PhotoLightbox } from '@/shared/components/PhotoLightbox/PhotoLightbox'
import { Popover, usePopover } from '@/shared/components/Popover/Popover'
import { Segmented, SegmentedOption } from '@/shared/components/Segmented/Segmented'
import { errorMessage } from '@/shared/lib/errorMessage'
import { plural } from '@/shared/lib/plural'
import { paths } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { MarkingCell, MarkingCheck, MarkingField, MarkingFile, MarkingRemark, MarkingResult, MarkingRow, markingApi } from './markingApi'
import { BY_HUMAN, MarkingScope, RemarkGroup, RowFilter, applyDecision, applyEdit, applyToRows, askByField, countStatuses, groupRemarks, isGreenFix, mergeRuleCells, nextAsk, remarkCells, remarkRowSet, rowMatches, sameCells, scopeRows, selectOptions, sourceCells, sourceKey, toClipboardText } from './markingGroups'
import '@/shared/components/SearchField/SearchField.css'
import '@/shared/styles/list-page.css'
import './MarkingPage.css'

// Пауза после последней правки до сохранения на сервер: несколько правок подряд — один запрос.
const SAVE_DELAY = 800

// Короткие заголовки таблицы — столбцы уже; полное название — в подсказке заголовка, окошке и подписях ячеек.
const SHORT_TITLES: Record<string, string> = {
  child: 'Детская', gender: 'Пол', usage: 'Назначение', boxes: 'Коробок', pairsPerBox: 'Пар в коробке',
  document: 'Документ', producer: 'Производитель', kpved: 'КП ВЭД', tnved: 'ТН ВЭД',
}
// Связанные поля количеств: окошко одного показывает, что в файле у остальных.
const QTY_KEYS = ['sizes', 'boxes', 'pairsPerBox', 'totalPairs']

// Закладка «Робот m-ark»: на m-ark.asia подгружает скрипт робота с нашего сайта (v — мимо кеша браузера).
const robotBookmark = () =>
  `javascript:(()=>{const s=document.createElement('script');s.src='${window.location.origin}/m-ark-robot.js?v='+Date.now();document.body.appendChild(s)})()`

// sheet — лист таблицы в момент правки: опоздавшее сохранение прежнего листа сервер отклонит (409), а не затрёт новый разбор.
type Pending = { sheet: string; rows: MarkingRow[]; remarks?: MarkingRemark[] }
type SaveState = { state: 'idle' | 'saving' | 'saved' } | { state: 'error'; message: string }
// Ячейка таблицы (индекс строки в result.rows) и область ответа, с которой открыть окошко.
type CellRef = { index: number; key: string; scope?: MarkingScope }
// Куда перейти программно: окошко ячейки или (flash — номер строки в замечании) только прокрутка и подсветка.
type Target = CellRef & { flash?: boolean }
// Свёрнута ли карточка замечаний — между открытиями страницы.
const REMARKS_COLLAPSED = 'marking.remarksCollapsed'
// Сколько держится подсветка ячейки после перехода из замечания.
const FLASH_MS = 2000
// Запомненное этой правкой решение («С таким же текстом»); prevRemembered — что запомнили для пары раньше на этой
// странице (null — ничего). При сомнении отзываем, а не записываем: решение, запомненное до открытия страницы,
// отмена удаляет, а не восстанавливает.
type Decision = { field: string; source: string; value: string; prevRemembered: string | null }
type HistoryEntry = { file: MarkingFile; remarks?: MarkingRemark[]; decision?: Decision }
// Ключ запомненного решения — как на сервере: поле + нормализованный текст.
const rememberKey = (field: string, source: string) => `${field}\u0000${sourceKey(source)}`

// Файл маркировок: таблица в порядке столбцов m-ark.asia со значениями из списков сайта, хранится на сервере.
// Очевидное решили словарь и ИИ; остальное — щелчком по ячейке (окошко с выбором и областью ответа: ячейка, тот же
// текст — запоминается на сервере, незаполненные, весь столбец). Каждая правка таблицы сохраняется (с паузой SAVE_DELAY).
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
  // Скопировано для «робота m-ark» — показываем инструкцию и закладку.
  const [robotCopied, setRobotCopied] = useState(false)
  // Открытое окошко ячейки (одно на страницу) и кнопка ячейки, к которой оно привязано.
  const [editing, setEditing] = useState<CellRef | null>(null)
  const anchor = useRef<HTMLElement | null>(null)
  // Ячейка, окошко которой открыть программно (вопрос, бейдж столбца), — эффект ниже после перерисовки;
  // lastCell — последняя открывавшаяся: «Следующий вопрос» идёт от неё, когда окошко закрыто.
  const [target, setTarget] = useState<Target | null>(null)
  const lastCell = useRef<CellRef | null>(null)
  // Подсвеченная ячейка (`${index}|${key}`) после перехода из замечания; снимается через FLASH_MS.
  const [flash, setFlash] = useState('')
  const flashTimer = useRef(0)
  useEffect(() => () => window.clearTimeout(flashTimer.current), [])
  const wrapRef = useRef<HTMLDivElement>(null)
  // Куда перевести фокус после разбора группы замечаний (группа исчезла): индекс группы, вставшей на её место, или
  // 'head' — заголовок карточки. Эффект ниже после перерисовки.
  const focusAfter = useRef<number | 'head' | null>(null)
  const checkRef = useRef<HTMLElement>(null)
  const checkOkRef = useRef<HTMLDivElement>(null)
  const [filter, setFilter] = useState<RowFilter>('all')
  // localStorage недоступен (приватный режим, запрет) — просто развёрнута и не запоминается.
  const [remarksCollapsed, setRemarksCollapsed] = useState(() => { try { return localStorage.getItem(REMARKS_COLLAPSED) === '1' } catch { return false } })
  const hintId = useId()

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
  function show(next: MarkingFile) {
    latest.current = next; setResult(next); setCheck(next.check)
    history.current = { past: [], future: [] }
    window.clearTimeout(flashTimer.current); setFlash('')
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
            if (merged !== current) { latest.current = merged; setResult(merged) }
          }
        } catch (reason) {
          // Не ушло — вернуть в очередь; более новая правка (если успела) важнее по строкам, замечания — какие есть.
          const newer = pending.current as Pending | null
          pending.current = newer ? { ...newer, remarks: newer.remarks ?? body.remarks } : body
          setSave({ state: 'error', message: errorMessage(reason) })
          return false
        }
      }
      if (sent) setSave({ state: 'saved' })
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
    latest.current = next; setResult(next); setCopied(null)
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
    setParsing(true); setError(''); setEditing(null); setCopied(null)
    try {
      if (!(await flush())) return
      const next = await markingApi.changeSheet(fileId, sheet)
      checkRun.current++; setChecking(false)
      show(next); setSave({ state: 'idle' })
    } catch (reason) { setError(errorMessage(reason)) } finally { setParsing(false) }
  }

  // «Оценить по фото» — сервер смотрит фото строк (до ~4 минут) и сохраняет таблицу; как смена листа: сначала дослать
  // правки, пока идёт — таблицы нет (parsing), ответ — файл целиком с итогом ИИ.
  async function estimatePhotos() {
    setParsing(true); setEstimating(true); setError(''); setEditing(null); setCopied(null)
    try {
      if (!(await flush())) return
      const next = await markingApi.photoKinds(fileId)
      show(next); setSave({ state: 'idle' })
    } catch (reason) { setError(errorMessage(reason)) } finally { setParsing(false); setEstimating(false) }
  }

  // Ответ «с таким же текстом» — во все ячейки поля с той же ошибкой (тот же текст из файла и то же значение).
  // Сервер запоминает по паре «поле + текст» без значения, поэтому remember — только когда ответ годится для всех
  // ячеек с этим текстом: такая же ошибка не одна или ячейка с таким текстом одна. Пустой текст не запоминается.
  function decide(field: string, cell: MarkingCell, value: string, remember: boolean) {
    if (!latest.current) return
    change(applyDecision(latest.current, field, cell.source, cell.value, value))
    if (!remember || !cell.source.trim()) return
    const key = rememberKey(field, cell.source)
    const prevRemembered = remembered.current.get(key) ?? null
    remembered.current.set(key, value)
    const { past } = history.current
    const last = past[past.length - 1]
    if (last) last.decision = { field, source: cell.source, value, prevRemembered }
    sendDecision(() => markingApi.saveDecision(field, cell.source, value), 'Ответ не запомнен на будущее')
  }

  // Правка одной ячейки человеком (текст или исключение по списку) — только в этой таблице, в решения не уходит.
  // Правка коробок, пар в коробке или итого пересчитывает соседнее количество (applyEdit → recountRow).
  function editCell(index: number, key: string, value: string) {
    const current = latest.current
    if (!current) return
    change({ ...current, rows: current.rows.map((row, rowIndex) => rowIndex !== index ? row : applyEdit(row, key, value.trim())) })
  }

  // Окошко закрыто ответом — фокус обратно на ячейку; строка пропала из фильтра (узел отсоединён) — фокус не ставим.
  function closeEditor() {
    setEditing(null)
    if (anchor.current?.isConnected) anchor.current.focus()
  }

  // Ответ «все незаполненные» или «весь столбец» — через applyToRows (пересчёт количеств в каждой строке); не запоминается.
  // Пустой ответ на много ячеек не применяется: стёр бы весь столбец одним Enter.
  function fill(index: number, key: string, scope: MarkingScope, value: string) {
    const current = latest.current
    if (!current || !value.trim()) return
    change(applyToRows(current, key, scopeRows(current, key, index, scope), value.trim()))
  }

  // После ответа: отвечали на вопрос — сразу окошко следующего (по новой таблице); вопросов нет или ячейка не была вопросом — закрыть.
  function afterAnswer(from: CellRef, wasAsk: boolean) {
    const at = wasAsk && latest.current ? nextAsk(latest.current, from) : null
    if (at) setTarget(at)
    else closeEditor()
  }

  function nextQuestion() {
    if (result) setTarget(nextAsk(result, editing ?? lastCell.current))
  }

  // Открыть окошко ячейки target (flash — только подсветить её на FLASH_MS): строка скрыта фильтром — сначала показать
  // все (эффект повторится после перерисовки). Прокрутка — так, чтобы ячейка не осталась под закреплёнными шапкой и
  // столбцами (scroll-padding обёртки). Подсветка, а в строке нет ячейки поля (или поля нет в таблице), — ячейка номера строки.
  useEffect(() => {
    if (!target || !result) return
    const row = result.rows[target.index]
    if (row && !rowMatches(row, filter, remarkRowSet(check?.remarks ?? []))) { setFilter('all'); return }
    const wrap = wrapRef.current
    // Ключи полей — латинские идентификаторы сервера, экранировать нечего (CSS.escape в jsdom нет).
    const cell = wrap?.querySelector<HTMLElement>(`[data-cell="${target.index}|${target.key}"]`)
    const button = cell ?? (target.flash ? wrap?.querySelector<HTMLElement>(`td.mk-row-no[data-row="${target.index}"]`) : null)
    setTarget(null)
    if (!wrap || !button) return
    const head = wrap.querySelector<HTMLElement>('th')
    const article = wrap.querySelector<HTMLElement>('th.mk-article')
    wrap.style.scrollPaddingTop = `${head?.offsetHeight ?? 0}px`
    // Закреплённая область — «Строка» и прилипший «Артикул»; сама ячейка артикула закреплена — только «Строка»,
    // ячейка номера строки — ничего (она и есть закреплённая область).
    const pinned = button.closest('td.mk-article') !== null
    wrap.style.scrollPaddingLeft = cell ? `${(head?.offsetWidth ?? 0) + (article && !pinned ? article.offsetWidth : 0)}px` : '0px'
    button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    if (target.flash) {
      setFlash(cell ? `${target.index}|${target.key}` : `${target.index}`)
      window.clearTimeout(flashTimer.current)
      flashTimer.current = window.setTimeout(() => setFlash(''), FLASH_MS)
      return
    }
    anchor.current = button
    lastCell.current = target
    setEditing(target)
  }, [target, result, filter, check])

  // Группа замечаний разобрана — фокус на первую кнопку действия группы, вставшей на её место (разобрана последняя —
  // предыдущей); «Принять все» — на заголовок карточки; групп не осталось — на «Проверить заново» в строке «Замечаний нет».
  // Иначе фокус ушёл бы на body.
  useEffect(() => {
    const at = focusAfter.current
    if (at === null) return
    focusAfter.current = null
    const card = checkRef.current ?? checkOkRef.current
    if (!card) return
    const items = card.querySelectorAll('.mk-check-actions')
    const item = at === 'head' || items.length === 0 ? null : items[Math.min(at, items.length - 1)]
    const next = item?.querySelector<HTMLElement>('button') ?? card.querySelector<HTMLElement>('.mk-check-toggle') ?? card.querySelector<HTMLElement>('button')
    next?.focus()
  })

  // N — следующий вопрос, Ctrl+Z — отменить, Ctrl+Shift+Z — вернуть, если фокус не в поле ввода (там своя отмена текста).
  // По event.code — работает и на русской раскладке. Слушатель на каждую перерисовку — со свежими result, editing и check.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (parsing || (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]'))) return
      if (event.code === 'KeyZ' && (event.ctrlKey || event.metaKey) && !event.altKey) {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
        return
      }
      if (event.code !== 'KeyN' || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
      event.preventDefault()
      nextQuestion()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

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

  function toggleRemarks() {
    const next = !remarksCollapsed
    setRemarksCollapsed(next)
    try { localStorage.setItem(REMARKS_COLLAPSED, next ? '1' : '0') } catch { /* не запомнится — не страшно */ }
  }

  async function copy() {
    if (!result) return
    setCopied(null); setError('')
    try {
      await navigator.clipboard.writeText(toClipboardText(result))
      setCopied(result.rows.length)
    } catch (reason) { setError(`Не удалось скопировать: ${errorMessage(reason)}`); return }
    markingApi.markExported(fileId).catch((reason) => setError(`Не удалось отметить выгрузку: ${errorMessage(reason)}`))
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
  const counts = result ? countStatuses(result) : null
  const askCount = counts?.ask ?? 0
  // «Проверить» и «Скопировать для сайта» держат только вопросы полей сайта: поля правила маркировок (rule) на сайт не
  // идут (а, например, документа для детской обуви в правиле нет). Чипы, вкладка и «Следующий вопрос» — по всем вопросам.
  const siteKeys = result ? result.fields.filter((field) => !field.rule).map((field) => field.key) : []
  const siteAsks = result ? result.rows.map((row) => siteKeys.filter((key) => row.cells[key]?.status === 'ask').length) : []
  const siteAskCount = siteAsks.reduce((sum, n) => sum + n, 0)
  const siteAskRows = siteAsks.filter((n) => n > 0).length

  const remarks = check?.remarks ?? []
  // Главная кнопка — по этапу: вопросы или неразобранные замечания — никакой; проверки не было — «Проверить»;
  // проверено и замечаний нет — «Скопировать для сайта» (а «Проверить заново» — в строке «Замечаний нет», не в шапке).
  const checkedClean = Boolean(check && check.checked > 0) && remarks.length === 0
  const checkPrimary = siteAskCount === 0 && remarks.length === 0 && (!check || check.checked === 0)
  const copyPrimary = siteAskCount === 0 && checkedClean
  const groups = result ? groupRemarks(result, remarks) : []
  const hinted = acceptable(groups)
  const remarkRows = remarkRowSet(remarks)
  const cellRemarks = remarkCells(remarks)
  // Число строк вкладки фильтра.
  const rowsIn = (by: RowFilter) => result ? result.rows.filter((row) => rowMatches(row, by, remarkRows)).length : 0
  const askRows = rowsIn('ask')
  const remarkRowCount = rowsIn('remark')

  const editRow = result && editing ? result.rows[editing.index] : undefined
  const editField = result && editing ? result.fields.find((field) => field.key === editing.key) : undefined
  const editCellValue = editRow && editing ? editRow.cells[editing.key] : undefined
  // Количества связаны: в окошке одного — что в файле у остальных той же строки (названия — как в шапке таблицы).
  const linked = result && editRow && editing && QTY_KEYS.includes(editing.key)
    ? result.fields.filter((field) => field.key !== editing.key && QTY_KEYS.includes(field.key) && editRow.cells[field.key])
      .map((field) => ({ title: SHORT_TITLES[field.key] ?? field.title, source: editRow.cells[field.key].source, from: editRow.cells[field.key].from }))
    : undefined
  // До ответа: сколько ячеек с той же ошибкой и сколько всего с этим текстом из файла.
  const same = result && editField && editCellValue ? sameCells(result, editField.key, editCellValue.source, editCellValue.value) : 0
  const sources = result && editField && editCellValue ? sourceCells(result, editField.key, editCellValue.source) : 0
  // Сервер запоминает по паре «поле + текст» без значения — только когда ответ годится для всех ячеек с этим текстом.
  const remember = same > 1 || sources === 1
  const emptyRows = result && editing ? scopeRows(result, editing.key, editing.index, 'empty').length : 0
  const columnRows = result && editing ? scopeRows(result, editing.key, editing.index, 'all').length : 0

  // Вопросы по столбцам (чипы и бейджи в заголовках).
  const asks = result ? askByField(result) : []
  const askIn = new Map(asks.map((ask) => [ask.key, ask.count]))

  // Бейдж столбца: первый пустой вопрос — с областью «все незаполненные»; пустых нет — первый вопрос, область по умолчанию.
  function fillColumn(key: string) {
    if (!result) return
    const index = result.rows.findIndex((row) => row.cells[key]?.status === 'ask' && !row.cells[key].value.trim())
    if (index >= 0) { setTarget({ index, key, scope: 'empty' }); return }
    setTarget(nextAsk(result, null, key))
  }

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="marking" onLogout={onLogout} />
    <section className="directory-page mk-page mk-file-page">
      <PageHead title={result?.fileName ?? 'Маркировки'} back={<BackLink href={paths.marking()}>Все файлы</BackLink>} actions={result && <>
        {/* Лист — только если есть из чего выбрать и исходный Excel хранится (без него сервер заново не разберёт). */}
        {result.sheets.length > 1 && result.hasSource && <label className="mk-sheet">Лист
          <select aria-label="Лист" value={result.sheet} disabled={parsing || checking} onChange={(event) => void changeSheet(event.target.value)}>
            {result.sheets.map((sheet) => <option key={sheet} value={sheet}>{sheet}</option>)}
          </select>
        </label>}
        {/* Причина недоступности — текстом, а не только подсказкой при наведении. */}
        {siteAskCount > 0 && <span id={hintId} className="mk-actions-hint">
          Чтобы проверить и скопировать, ответьте на {siteAskCount} {plural(siteAskCount, 'вопрос', 'вопроса', 'вопросов')} в {siteAskRows} {plural(siteAskRows, 'строке', 'строках', 'строках')}
        </span>}
        {!checkedClean && <Button variant={checkPrimary ? 'primary' : 'secondary'} aria-describedby={siteAskCount > 0 ? hintId : undefined}
          onClick={() => void runCheck()} loading={checking} loadingText="Проверяем…" disabled={parsing || siteAskCount > 0}>Проверить</Button>}
        <Button variant={copyPrimary ? 'primary' : 'secondary'} aria-describedby={siteAskCount > 0 ? hintId : undefined}
          onClick={() => void copy()} disabled={parsing || siteAskCount > 0}>Скопировать для сайта</Button>
        <Button variant="secondary" onClick={() => void copyRobot()} disabled={parsing}>Скопировать для робота</Button>
        {/* Фото — из исходного Excel: без него оценивать нечего; администратор может выключить оценку. */}
        {result.hasSource && result.photoKinds && <Button variant="secondary" onClick={() => void estimatePhotos()}
          loading={estimating} loadingText="Смотрим фото…" disabled={parsing || checking}>Оценить по фото</Button>}
        <Button variant="secondary" icon={<DownloadIcon size={16} />}
          title={askCount > 0 ? `Остались ячейки без ответа: ${askCount}` : undefined}
          onClick={() => void download()} loading={exporting} loadingText="Готовим…" disabled={parsing}>Скачать Excel</Button>
      </>} />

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
        {/* Фильтр строк (вкладки с числом строк — он же итог), переход по вопросам и вопросы по столбцам (щелчок — окошко
            первого вопроса столбца); справа — отмена, возврат и сохранена ли таблица. */}
        <div className="mk-toolbar">
          <Segmented role="radiogroup" label="Строки" value={filter} onChange={setFilter} options={[
            { value: 'all', label: 'Все', count: rowsIn('all') },
            // Точка — цвет фона ячеек этой вкладки.
            { value: 'ask', label: <><span className="mk-dot mk-dot-ask" aria-hidden="true" />С вопросами</>, count: askRows, countTone: 'warn' },
            { value: 'fixed', label: <><span className="mk-dot mk-dot-fixed" aria-hidden="true" />Правки человека</>, count: rowsIn('fixed') },
            { value: 'ai', label: <><span className="mk-dot mk-dot-ai" aria-hidden="true" />ИИ</>, count: rowsIn('ai') },
            { value: 'replaced', label: <><span className="mk-dot mk-dot-ai" aria-hidden="true" />ИИ заменил</>, count: rowsIn('replaced') },
            { value: 'remark', label: 'С замечаниями', count: remarkRowCount },
          ]} />
          {askCount > 0 && <Button variant="secondary" size="sm" aria-keyshortcuts="N" data-tip="Следующий вопрос (N)" onClick={nextQuestion}>Следующий вопрос →</Button>}
          {asks.map(({ key, count }) => {
            const field = result.fields.find((item) => item.key === key)
            const title = field?.title ?? key
            return <button key={key} type="button" className="chip-button warn" title={`Вопросы в столбце «${title}»`}
              onClick={() => setTarget(nextAsk(result, null, key))}>{SHORT_TITLES[key] ?? title} · {count}</button>
          })}
          <span className="mk-toolbar-end">
            {/* Исправления словарём — без фона, как их ячейки; мелко. */}
            {counts.auto > 0 && <span className="mk-summary-auto">исправлено автоматически: {counts.auto}</span>}
            {/* Стеки — в ref: каждая правка, отмена и возврат перерисовывают страницу (setResult), состояние кнопок свежее. */}
            <span className="mk-history">
              <IconButton size="sm" label="Отменить правку" tooltip="Отменить (Ctrl+Z)" aria-keyshortcuts="Control+Z"
                disabled={parsing || history.current.past.length === 0} onClick={undo}><UndoIcon size={14} /></IconButton>
              <IconButton size="sm" label="Вернуть правку" tooltip="Вернуть (Ctrl+Shift+Z)" aria-keyshortcuts="Control+Shift+Z"
                disabled={parsing || history.current.future.length === 0} onClick={redo}><RedoIcon size={14} /></IconButton>
            </span>
            {(save.state === 'saving' || save.state === 'saved') && <span className="mk-save" aria-live="polite">{save.state === 'saving' ? 'Сохраняем…' : 'Сохранено'}</span>}
          </span>
        </div>
        {save.state === 'error' && <Alert action={<button type="button" className="button-link" onClick={() => void flush()}>Повторить</button>}>Не сохранено: {save.message}</Alert>}
        {/* Проверено, замечаний нет (или все разобраны) — одна строка вместо карточки; до проверки — ничего. */}
        {checkedClean && <div ref={checkOkRef} className="mk-check-ok" role="status">
          <span><CheckIcon size={16} />Замечаний нет</span>
          <Button variant="secondary" size="sm" aria-describedby={siteAskCount > 0 ? hintId : undefined}
            onClick={() => void runCheck()} loading={checking} loadingText="Проверяем…" disabled={parsing || siteAskCount > 0}>Проверить заново</Button>
        </div>}
        {check && remarks.length > 0 && <section ref={checkRef} className="card card-pad mk-check" aria-label="Замечания проверки">
          <div className="mk-check-head">
            <h2><button type="button" className="mk-check-toggle" aria-expanded={!remarksCollapsed} onClick={toggleRemarks}>
              Замечания · {groups.length} {plural(groups.length, 'группа', 'группы', 'групп')} · {remarkRowCount} {plural(remarkRowCount, 'строка', 'строки', 'строк')}{remarksCollapsed ? <ChevronRightIcon size={14} /> : <ChevronDownIcon size={14} />}
            </button></h2>
            {!remarksCollapsed && hinted.length > 0 && <Button size="sm" onClick={() => acceptRemarks(hinted, 'head')}>Принять все подсказки ({hinted.length})</Button>}
          </div>
          {!remarksCollapsed && <ul>{groups.map((group, at) => <RemarkGroupItem key={group.key} result={result} group={group}
            onJump={(index) => setTarget({ index, key: group.field, flash: true })}
            onAccept={() => acceptRemarks([group], at)}
            onKeep={() => keepRemark(group, at)}
            onPick={(value) => pickRemark(group, at, value)} />)}</ul>}
        </section>}
        <div ref={wrapRef} className="dir-table-wrap mk-table-wrap" onScroll={(event) => {
          // Ячейка окошка целиком ушла под закреплённые шапку или столбцы «Строка» и «Артикул» либо за край обёртки — закрываем,
          // иначе окошко поедет за невидимой ячейкой (под шапку сайта). Пока видна хоть частично — едет за ней.
          if (!editing || !anchor.current) return
          const wrap = event.currentTarget.getBoundingClientRect()
          const cell = anchor.current.getBoundingClientRect()
          // Закреплены ячейки шапки (th), а не thead — он уезжает со строками; угловая th стоит на месте.
          const corner = event.currentTarget.querySelector('th')?.getBoundingClientRect()
          const headBottom = corner?.bottom ?? wrap.top
          const cornerRight = corner?.right ?? wrap.left
          // Артикул уже прилип к «Строке» — закреплённая область до его правого края; до того он едет со всеми.
          const article = event.currentTarget.querySelector('th.mk-article')?.getBoundingClientRect()
          const stickyRight = article && article.left <= cornerRight + 1 ? article.right : cornerRight
          // Ячейка самого артикула закреплена — по горизонтали не уезжает.
          const pinned = anchor.current.closest('td.mk-article') !== null
          if (cell.bottom <= headBottom || cell.top >= wrap.bottom || (!pinned && (cell.right <= stickyRight || cell.left >= wrap.right))) setEditing(null)
        }}>
          {/* mk-pin-article — столбец «Артикул» закреплён рядом со «Строкой» (разделитель — справа от него). */}
          <table className={result.fields.some((field) => field.key === 'article') ? 'dir-table mk-table mk-pin-article' : 'dir-table mk-table'}>
            {/* «Фото» (если у файла есть фото) не закреплён: уезжает под «Строку», «Артикул» прилипает к ней, как без фото. */}
            <thead><tr><th title="Номер строки">№</th>{hasPhotos && <th>Фото</th>}{result.fields.map((field) => {
              const short = SHORT_TITLES[field.key]
              // Полное название — подсказкой на тексте заголовка, а не на th: над бейджем — только его data-tip.
              const name = <span className="mk-th" title={short ? field.title : undefined}>{short ?? field.title}</span>
              const count = askIn.get(field.key)
              return <th key={field.key} className={field.key === 'article' ? 'mk-article' : undefined}>
                {count ? <div className="mk-th-ask">{name}
                  <button type="button" className="count warn mk-col-ask" data-tip="Заполнить столбец…" aria-label={`Заполнить столбец «${field.title}»: вопросов ${count}`}
                    onClick={() => fillColumn(field.key)}>{count}</button>
                </div> : name}
              </th>
            })}</tr></thead>
            {/* ponytail: вся таблица перерисовывается на каждый щелчок и ответ — на сотнях строк незаметно; при тысячах — вынести строку в memo. */}
            {/* Фильтр прячет строки, но индекс — исходный в result.rows (номер «Строка», окошко, data-cell). */}
            <tbody>{result.rows.map((row, index) => rowMatches(row, filter, remarkRows) && <tr key={index}>
              <td className={flash === `${index}` ? 'mk-row-no mk-flash' : 'mk-row-no'} data-row={index} title={`Строка ${row.sourceRow} в файле`}>{index + 1}</td>
              {hasPhotos && <td className="mk-photo">{photos[row.sourceRow] && <button type="button" className="mk-thumb" aria-label={`Фото строки ${index + 1}`}
                onClick={() => setPhoto(markingApi.photoUrl(fileId, row.sourceRow))}><img src={photos[row.sourceRow]} alt="" /></button>}</td>}
              {result.fields.map((field) => {
                const cell = row.cells[field.key]
                const pin = field.key === 'article' ? 'mk-article' : ''
                if (!cell) return <td key={field.key} className={pin || undefined} />
                const open = editing?.index === index && editing.key === field.key
                const notes = cellRemarks.get(`${row.sourceRow}|${field.key}`)
                // Зелёный фон — только правка человека или расчёт; исправленное словарём или сервером — без фона, с подсказкой.
                const tone = cell.status === 'fixed' ? (isGreenFix(cell) ? 'mk-fixed' : '') : cell.status !== 'ok' ? `mk-${cell.status}` : ''
                // mk-rule — поля правила маркировок: длинные (ТН ВЭД по размерам, документ) обрезаются, целиком — в подсказке.
                return <td key={field.key} className={[tone, pin, field.rule && 'mk-rule', notes && 'mk-has-remark', flash === `${index}|${field.key}` && 'mk-flash'].filter(Boolean).join(' ') || undefined}
                  title={cell.status === 'fixed' && !tone ? cell.note || 'Исправлено автоматически' : undefined}>
                  <button type="button" className="mk-cell" aria-haspopup="dialog" aria-expanded={open} data-cell={`${index}|${field.key}`} title={field.rule && cell.value ? cell.value : undefined}
                    aria-label={`${field.title}, строка ${index + 1}: ${cell.value || 'не заполнено'}`}
                    onClick={(event) => {
                      if (open) { setEditing(null); return }
                      anchor.current = event.currentTarget
                      lastCell.current = { index, key: field.key }
                      setEditing({ index, key: field.key })
                    }}>
                    {/* Пустая: ждёт ответа — подсказка, что сделать; иначе просто прочерк. */}
                    {cell.value || (cell.status === 'ask' ? <span className="dir-none">{field.options ? 'выберите' : 'укажите'}</span>
                      : <span className="dir-none" aria-hidden="true">—</span>)}
                  </button>
                  {notes && <RemarkBadge texts={notes} label={`Замечание проверки: ${field.title}, строка ${index + 1}`} />}
                </td>
              })}
            </tr>)}</tbody>
          </table>
        </div>
      </>}

      {/* В ключе и область: бейдж столбца на уже открытой ячейке открывает окошко заново с «все незаполненные». */}
      {/* Ширина — в CSS (.mk-pop-cell): с ней окошко меряется уже при первом размещении. */}
      {!parsing && editing && editRow && editField && editCellValue && <Popover key={`${editing.index}|${editing.key}|${editing.scope ?? ''}`} anchor={anchor} open onClose={() => setEditing(null)} role="dialog" label={editField.title} className="mk-pop mk-pop-cell">
        <CellEditor field={editField} rows={`строка ${editing.index + 1}`} cell={editCellValue} linked={linked} same={same} empty={emptyRows} all={columnRows} remember={remember} scope={editing.scope}
          onPick={(value, scope) => {
            // Незаполненные и весь столбец — всегда (другие ячейки могут отличаться); «эта ячейка» — исключение, не запоминается.
            if (scope === 'empty' || scope === 'all') fill(editing.index, editField.key, scope, value)
            else if (value !== editCellValue.value) {
              if (scope === 'same') decide(editField.key, editCellValue, value, remember)
              else editCell(editing.index, editField.key, value)
            }
            afterAnswer(editing, editCellValue.status === 'ask')
          }}
          onSave={(value, scope) => {
            // Без правки ячейку не трогаем; исключение — непустой ответ на вопрос (ask): подтверждение снимает вопрос.
            // Пустой ответ на незаполненные или весь столбец — ничего не применяем, только закрываем.
            const unchanged = value.trim() === editCellValue.value.trim()
            if ((scope === 'empty' || scope === 'all') && !value.trim()) { closeEditor(); return }
            if (scope === 'empty' || scope === 'all') fill(editing.index, editField.key, scope, value)
            else if (!unchanged || (editCellValue.status === 'ask' && value.trim())) editCell(editing.index, editField.key, value)
            afterAnswer(editing, editCellValue.status === 'ask')
          }} />
      </Popover>}
      {photo && <PhotoLightbox photos={[photo]} startIndex={0} onClose={() => setPhoto('')} />}
    </section>
  </main>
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
      <CellEditor field={field} rows={label} noScope cell={cell} same={0} empty={0} all={0} remember={false}
        onPick={(value) => { pop.close(); onPick(value) }}
        onSave={(value) => { pop.close(); onPick(value) }} />
    </Popover>
  </li>
}

// Значок замечания в ячейке: щелчок — тексты замечаний этой ячейки (повторный щелчок, Esc, щелчок мимо, прокрутка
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
    <button ref={pop.anchor} type="button" className="mk-remark-badge" aria-label={label} aria-haspopup="dialog" aria-expanded={pop.open} onClick={pop.toggle}>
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
  // Окошко группы замечаний: без области ответа и без «что в файле» (у строк группы оно разное).
  noScope?: boolean
  cell: MarkingCell
  // Что в файле у связанных полей той же строки (количества) — строками под текстом из файла.
  linked?: { title: string; source: string; from?: string }[]
  // Сколько ячеек получит ответ: та же ошибка, незаполненные (вместе с открытой), весь столбец.
  same: number
  empty: number
  all: number
  // Ответ «с таким же текстом» запомнится на сервере для следующих файлов.
  remember: boolean
  // Область при открытии (бейдж столбца — «все незаполненные»); нет — по ячейке.
  scope?: MarkingScope
  onPick: (value: string, scope: MarkingScope) => void
  onSave: (value: string, scope: MarkingScope) => void
}

// Окошко ячейки: что было в файле и почему, выбор из списка сайта (с поиском) или правка текста.
// Список: стрелки — по пунктам, Enter — выбрать; при вводе активен первый найденный.
function CellEditor({ field, rows, noScope, cell, linked, same, empty, all, remember, scope: initial, onPick, onSave }: EditorProps) {
  const id = useId()
  const text = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  // При открытии под стрелками — текущее значение ячейки: список прокручен к нему, стрелки идут от него.
  const [active, setActive] = useState(() => field.options && cell.value ? selectOptions(cell.options, field.options).indexOf(cell.value) : -1)
  // «С таким же текстом» — только у списка и непустого текста из файла (по нему сервер запоминает ответ).
  const bySource = Boolean(field.options && cell.source.trim())
  // Вариант «Куда» показываем, только если он отличается от «Ячейки»: такой же текст — есть ещё такие ячейки или ответ
  // запомнится на будущее; пустые — есть пустые кроме открытой (empty — вместе с ней); весь столбец — в нём не одна строка
  // и поле не правила маркировок (затёр бы посчитанное правилом в других строках).
  const shown: Record<MarkingScope, boolean> = { cell: true, same: bySource && (same > 1 || remember), empty: empty > 1, all: all > 1 && !field.rule }
  const scopes = ([
    { value: 'cell', label: 'Ячейка' },
    { value: 'same', label: 'Такой же текст', count: same },
    { value: 'empty', label: 'Пустые', count: empty - (cell.value.trim() ? 1 : 0) },
    { value: 'all', label: 'Весь столбец', count: all },
  ] satisfies SegmentedOption<MarkingScope>[]).filter((option) => shown[option.value])
  // По умолчанию — область бейджа столбца; у вопроса со списком: в файле пусто — все незаполненные, такая же ошибка
  // ещё есть — с таким же текстом, иначе ячейка; не вопрос или текст — ячейка. Вариант скрыт — ячейка.
  const [scope, setScope] = useState<MarkingScope>(() => {
    const wanted = initial ?? (cell.status !== 'ask' || !field.options ? 'cell' : !cell.source.trim() ? 'empty' : same > 1 || remember ? 'same' : 'cell')
    return shown[wanted] ? wanted : 'cell'
  })
  const pick = (value: string) => onPick(value, scope)
  const words = norm(query).split(/\s+/).filter(Boolean)
  const options = field.options ? selectOptions(cell.options, field.options).filter((option) => words.every((word) => norm(option).includes(word))) : []

  // Рамку активного пункта показываем только после стрелок; ввод в поиск её прячет. Мышь активный пункт не меняет.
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

  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setKeyNav(true)
      setActive((index) => options.length === 0 ? -1 : index < 0 ? (step > 0 ? 0 : options.length - 1) : (index + step + options.length) % options.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (options[active]) pick(options[active])
    }
  }

  // Пустой запрос — предложенные отдельной группой сверху (подписи и черта — только для глаз, не пункты списка).
  const suggested = words.length ? 0 : new Set(cell.options ?? []).size
  const grouped = suggested > 0

  // Откуда значение (from — от сервера, у старых файлов нет): столбец файла, «по правилу» или «по полу, C «Наименование»».
  const from = cell.from?.trim()
  const byRule = field.rule || from?.startsWith('по правилу')
  const byGender = from?.startsWith('по полу')
  const label = byRule ? (cell.by === BY_HUMAN ? 'Исправлено вручную' : 'По правилу') : byGender ? `Определено ${from}` : from ? `В файле · ${from}` : 'В файле'

  return <>
    <p className="mk-pop-head"><b>{field.title}</b><span>{rows}</span></p>
    {!noScope && <div className="mk-pop-source">
      {cell.source.trim() ? <><small>{label}</small><span className="mk-pop-source-text">{cell.source}</span></>
        : byRule || byGender ? <small>{label}</small> : from ? <small>{cell.note ? label : `${label}: не указано`}</small> : !cell.note && <small>В файле не указано</small>}
      {linked?.map(({ title, source, from }) => <small key={title}>{title}{from && ` (${from})`}: {source.trim() || 'не указано'}</small>)}
      {cell.note && <small>{cell.note}</small>}
      {cell.status === 'ai' && cell.by && <small>Решил ИИ: {cell.by}</small>}
      {cell.was && <small>ИИ заменил по фото, было: {cell.was}</small>}
    </div>}
    {field.options ? <>
      {/* Вид — как у SearchField (.dir-search), но без него: тот гасит Esc (preventDefault), и окошко бы не закрывалось. */}
      <label className="dir-search">
        <SearchIcon />
        <input role="combobox" aria-expanded="true" aria-controls={`${id}-list`} aria-autocomplete="list"
          aria-activedescendant={active >= 0 && options[active] ? `${id}-${active}` : undefined} aria-label="Поиск по списку" placeholder="Поиск по списку"
          autoFocus autoComplete="off" value={query} onChange={(event) => { setQuery(event.target.value); setActive(event.target.value.trim() ? 0 : -1); setKeyNav(false) }} onKeyDown={keys} />
      </label>
      {/* Щелчок по списку (пункту, подписи, отступу) не забирает фокус у поиска — стрелки и Esc продолжают работать. */}
      <div ref={list} id={`${id}-list`} role="listbox" aria-label={field.title} tabIndex={-1} className={keyNav ? 'mk-pop-list keys' : 'mk-pop-list'} onMouseDown={(event) => event.preventDefault()}>
        {options.length === 0 && <p className="mk-pop-empty">{NOTHING_FOUND_SHORT}</p>}
        {grouped && <p className="menu-label" aria-hidden="true">Предложенные</p>}
        {options.map((option, index) => <Fragment key={option}>
          {grouped && index === suggested && <><hr aria-hidden="true" /><p className="menu-label" aria-hidden="true">Весь список</p></>}
          <div id={`${id}-${index}`} role="option" aria-selected={index === active}
            className={option === cell.value ? 'menu-item active' : 'menu-item'} onClick={() => pick(option)}>
            {option}{option === cell.value && <CheckIcon size={16} />}
          </div>
        </Fragment>)}
      </div>
    </> : <div className="mk-pop-text">
      <input ref={text} autoFocus aria-label={`${field.title}, ${rows.toLowerCase()}`} defaultValue={cell.value}
        // Поле правила с частичным значением («…; 40–45: ?») дописывают — курсор в конец, а не выделение всего текста.
        onFocus={(event) => { const input = event.target; if (field.rule && input.value) input.setSelectionRange(input.value.length, input.value.length); else input.select() }} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); onSave(event.currentTarget.value, scope) } }} />
      <Button onClick={() => onSave(text.current?.value ?? '', scope)}>Сохранить</Button>
    </div>}
    {/* Куда встанет ответ; кроме ячейки вариантов нет — не показываем. Щелчок мышью не забирает фокус у поиска или поля —
        стрелки, Enter и Esc работают дальше; с клавиатуры — Tab до переключателя. */}
    {!noScope && scopes.length > 1 && <div className="mk-pop-foot mk-pop-scope" onMouseDown={(event) => event.preventDefault()}>
      <Segmented role="radiogroup" label="Куда" options={scopes} value={scope} onChange={setScope} />
      {scope === 'same' && remember && <small>ответ запомнится для следующих файлов</small>}
    </div>}
  </>
}
