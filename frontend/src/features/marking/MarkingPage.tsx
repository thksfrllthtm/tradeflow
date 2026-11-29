import { Fragment, KeyboardEvent, useEffect, useId, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { Button } from '@/shared/components/Button/Button'
import { NOTHING_FOUND_SHORT } from '@/shared/components/EmptyState/EmptyState'
import { CheckIcon, DownloadIcon, SearchIcon } from '@/shared/components/icons'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { Popover } from '@/shared/components/Popover/Popover'
import { errorMessage } from '@/shared/lib/errorMessage'
import { plural } from '@/shared/lib/plural'
import { paths } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { MarkingCell, MarkingCheck, MarkingField, MarkingFile, MarkingRemark, MarkingResult, MarkingRow, markingApi } from './markingApi'
import { applyDecision, applyEdit, applyToRows, countStatuses, sameCells, selectOptions, sourceCells, toClipboardText } from './markingGroups'
import '@/shared/components/SearchField/SearchField.css'
import '@/shared/styles/list-page.css'
import './MarkingPage.css'

// Пауза после последней правки до сохранения на сервер: несколько правок подряд — один запрос.
const SAVE_DELAY = 800

// Короткие заголовки таблицы — столбцы уже; полное название — в подсказке заголовка, окошке и подписях ячеек.
const SHORT_TITLES: Record<string, string> = { child: 'Детская', gender: 'Пол', usage: 'Назначение', boxes: 'Коробок', pairsPerBox: 'Пар в коробке' }

// sheet — лист таблицы в момент правки: опоздавшее сохранение прежнего листа сервер отклонит (409), а не затрёт новый разбор.
type Pending = { sheet: string; rows: MarkingRow[]; remarks?: MarkingRemark[] }
type SaveState = { state: 'idle' | 'saving' | 'saved' } | { state: 'error'; message: string }

// Файл маркировок: таблица в порядке столбцов m-ark.asia со значениями из списков сайта, хранится на сервере.
// Очевидное решили словарь и ИИ; остальное — щелчком по ячейке (окошко с выбором). Ответ по списку встаёт во все
// ячейки с той же ошибкой и запоминается на сервере. Каждая правка таблицы сохраняется (с паузой SAVE_DELAY).
export function MarkingPage({ user, fileId, onLogout }: { user: User; fileId: number; onLogout: () => void }) {
  const [result, setResult] = useState<MarkingFile | null>(null)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'notFound' | 'error'>('loading')
  const [parsing, setParsing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')
  const [saveError, setSaveError] = useState('')
  // Замечания проверки — до смены листа; номер запуска отсекает ответ, пришедший после неё.
  const [checking, setChecking] = useState(false)
  // resolved — человек разобрал хотя бы одно замечание (пустой список — «разобраны», а не «нет»).
  const [check, setCheck] = useState<(MarkingCheck & { resolved?: boolean }) | null>(null)
  const checkRun = useRef(0)
  const [copied, setCopied] = useState('')
  // Открытое окошко ячейки (одно на страницу) и кнопка ячейки, к которой оно привязано.
  const [editing, setEditing] = useState<{ index: number; key: string } | null>(null)
  const anchor = useRef<HTMLElement | null>(null)

  // Сохранение: latest — таблица после последней правки (правки подряд не ждут перерисовки), pending — ещё не
  // отправленное, queue — запросы по очереди (следующий — после ответа на предыдущий, иначе старый мог бы затереть новый).
  const latest = useRef<MarkingFile | null>(null)
  const pending = useRef<Pending | null>(null)
  const timer = useRef(0)
  const queue = useRef<Promise<boolean>>(Promise.resolve(true))
  const [save, setSave] = useState<SaveState>({ state: 'idle' })

  function show(next: MarkingFile) {
    latest.current = next; setResult(next); setCheck(next.check)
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
          await markingApi.saveFile(fileId, body.sheet, body.rows, body.remarks)
          sent = true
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
  function change(next: MarkingFile, remarks?: MarkingRemark[]) {
    latest.current = next; setResult(next); setCopied('')
    pending.current = { sheet: next.sheet, rows: next.rows, remarks: remarks ?? pending.current?.remarks }
    setSave({ state: 'saving' })
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void flush(), SAVE_DELAY)
  }

  // Другой лист — разбор заново на сервере. Сначала дослать правки прежнего листа: не сохранились — лист не меняем
  // (видна обычная ошибка сохранения). Пока идёт смена, таблицы нет — новых правок прежнего листа не появится.
  async function changeSheet(sheet: string) {
    setParsing(true); setError(''); setEditing(null); setCopied('')
    try {
      if (!(await flush())) return
      const next = await markingApi.changeSheet(fileId, sheet)
      checkRun.current++; setChecking(false)
      show(next); setSave({ state: 'idle' })
    } catch (reason) { setError(errorMessage(reason)) } finally { setParsing(false) }
  }

  // Ответ по списку — во все ячейки поля с той же ошибкой (тот же текст из файла и то же значение).
  // Сервер запоминает по паре «поле + текст» без значения, поэтому remember — только когда ответ годится для всех
  // ячеек с этим текстом: с галочкой «Во все…» или ячейка с таким текстом одна. Пустой текст не запоминается.
  function decide(field: string, cell: MarkingCell, value: string, remember: boolean) {
    if (!latest.current) return
    change(applyDecision(latest.current, field, cell.source, cell.value, value))
    if (!remember || !cell.source.trim()) return
    setSaveError('')
    markingApi.saveDecision(field, cell.source, value).catch((reason) => setSaveError(`Ответ не запомнен на будущее: ${errorMessage(reason)}`))
  }

  // Правка одной ячейки человеком (текст или исключение по списку) — только в этой таблице, в решения не уходит.
  // Правка коробок, пар в коробке или итого пересчитывает соседнее количество (applyEdit → recountRow).
  function editCell(index: number, key: string, value: string) {
    const current = latest.current
    if (!current) return
    change({ ...current, rows: current.rows.map((row, rowIndex) => rowIndex !== index ? row : applyEdit(row, key, value.trim())) })
  }

  // Окошко закрыто ответом — фокус обратно на ячейку.
  function closeEditor() {
    setEditing(null)
    anchor.current?.focus()
  }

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
      if (!(await flush()) || run !== checkRun.current) return
      setCheck(null)
      const next = await markingApi.checkFile(fileId)
      if (run === checkRun.current) setCheck(next)
    } catch (reason) { if (run === checkRun.current) setError(errorMessage(reason)) } finally { if (run === checkRun.current) setChecking(false) }
  }

  // Выбор по замечанию — только в строках замечания и только в этой таблице: в решения не уходит (не правило на будущее).
  // Замечание разобрано — вместе с таблицей сохраняется новый список неразобранных.
  function fixRemark(index: number, remark: MarkingRemark, value: string) {
    if (!latest.current || !check) return
    const remarks = check.remarks.filter((_, at) => at !== index)
    setCheck({ ...check, remarks, resolved: true })
    change(applyToRows(latest.current, remark.field, remark.rows, value), remarks)
  }

  async function copy() {
    if (!result) return
    setCopied(''); setError('')
    try {
      await navigator.clipboard.writeText(toClipboardText(result))
      setCopied(`Скопировано строк: ${result.rows.length}. На сайте: обновите страницу (F5) и не щёлкайте по ячейкам → нажмите «Черновик» над таблицей → Tab 6 раз, пока вокруг таблицы не появится голубая рамка → Ctrl+V. Вставка идёт сверху вниз: уже имеющиеся черновики перезаписываются, недостающие сайт создаёт сам.`)
    } catch (reason) { setError(`Не удалось скопировать: ${errorMessage(reason)}`); return }
    markingApi.markExported(fileId).catch((reason) => setError(`Не удалось отметить выгрузку: ${errorMessage(reason)}`))
  }

  const status = loadState === 'loading' ? 'Загружаем…' : parsing ? 'Разбираем файл…' : copied
  const counts = result ? countStatuses(result) : null
  const askCount = counts?.ask ?? 0

  const rowCount = result ? `${result.rows.length} ${plural(result.rows.length, 'строка', 'строки', 'строк')}` : ''
  const subtitle = result ? (result.sheet ? `лист «${result.sheet}» · ${rowCount}` : rowCount) : undefined

  const editRow = result && editing ? result.rows[editing.index] : undefined
  const editField = result && editing ? result.fields.find((field) => field.key === editing.key) : undefined
  const editCellValue = editRow && editing ? editRow.cells[editing.key] : undefined
  // До ответа: сколько ячеек с той же ошибкой и сколько всего с этим текстом из файла.
  const same = result && editField && editCellValue ? sameCells(result, editField.key, editCellValue.source, editCellValue.value) : 0
  const sources = result && editField && editCellValue ? sourceCells(result, editField.key, editCellValue.source) : 0

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="marking" onLogout={onLogout} />
    <section className="directory-page mk-page">
      <PageHead title={result?.fileName ?? 'Маркировки'} subtitle={subtitle} back={<BackLink href={paths.marking()}>Все файлы</BackLink>} actions={result && <>
        {/* Лист — только если есть из чего выбрать и исходный Excel хранится (без него сервер заново не разберёт). */}
        {result.sheets.length > 1 && result.hasSource && <label className="mk-sheet">Лист
          <select aria-label="Лист" value={result.sheet} disabled={parsing || checking} onChange={(event) => void changeSheet(event.target.value)}>
            {result.sheets.map((sheet) => <option key={sheet} value={sheet}>{sheet}</option>)}
          </select>
        </label>}
        <Button variant="secondary" title={askCount > 0 ? 'Сначала ответьте на вопросы' : undefined}
          onClick={() => void runCheck()} loading={checking} loadingText="Проверяем…" disabled={parsing || askCount > 0}>Проверить</Button>
        <Button variant="secondary" title={askCount > 0 ? 'Сначала ответьте на вопросы' : undefined}
          onClick={() => void copy()} disabled={parsing || askCount > 0}>Скопировать для сайта</Button>
        <Button variant={askCount > 0 ? 'secondary' : 'primary'} icon={<DownloadIcon size={16} />}
          title={askCount > 0 ? `Остались ячейки без ответа: ${askCount}` : undefined}
          onClick={() => void download()} loading={exporting} loadingText="Готовим…" disabled={parsing}>Скачать Excel</Button>
      </>} />

      {status && <p className="mk-status-line" role="status">{status}</p>}
      {loadState === 'notFound' && <Alert>Файл не найден: его удалили или ссылка неверная. Вернитесь к списку файлов.</Alert>}
      {error && <Alert onClose={loadState === 'error' ? undefined : () => setError('')}>{error}</Alert>}
      {result?.ai?.error && <Alert tone="warn">ИИ не ответил: {result.ai.error}, нерешённое оставлено человеку</Alert>}
      {saveError && <Alert onClose={() => setSaveError('')}>{saveError}</Alert>}
      {check?.ai?.error && <Alert tone="warn">Проверка неполная: {check.ai.error}</Alert>}

      {/* Пока идёт разбор другого листа — таблицы нет: ответы в прежнюю пропали бы. */}
      {result && counts && !parsing && <>
        <div className="mk-summary-line">
          <p className="mk-summary">Строк: {result.rows.length} · <span className="mk-key-fixed">исправлено: {counts.fixed}</span> · <span className="mk-key-ai">решил ИИ: {counts.ai}</span> · <span className="mk-key-ask">ждёт ответа: {counts.ask}</span></p>
          {(save.state === 'saving' || save.state === 'saved') && <span className="mk-save" aria-live="polite">{save.state === 'saving' ? 'Сохраняем…' : 'Сохранено'}</span>}
        </div>
        {save.state === 'error' && <Alert action={<button type="button" className="button-link" onClick={() => void flush()}>Повторить</button>}>Не сохранено: {save.message}</Alert>}
        {check && <section className="card card-pad mk-check" aria-label="Замечания проверки">
          <h2>Замечания проверки</h2>
          {check.remarks.length === 0 ? <p>{check.resolved ? 'Замечания разобраны' : check.checked === 0 ? 'Проверка не выполнена' : `Замечаний нет. Проверено сочетаний: ${check.checked}`}</p>
            : <ul>{check.remarks.map((remark, index) => <RemarkItem key={index} result={result} remark={remark} onPick={(value) => fixRemark(index, remark, value)} />)}</ul>}
        </section>}
        <div className="dir-table-wrap mk-table-wrap" onScroll={(event) => {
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
            <thead><tr><th>Строка</th>{result.fields.map((field) => {
              const short = SHORT_TITLES[field.key]
              return <th key={field.key} className={field.key === 'article' ? 'mk-article' : undefined} title={short ? field.title : undefined}><span className="mk-th">{short ?? field.title}</span></th>
            })}</tr></thead>
            {/* ponytail: вся таблица перерисовывается на каждый щелчок и ответ — на сотнях строк незаметно; при тысячах — вынести строку в memo. */}
            <tbody>{result.rows.map((row, index) => <tr key={index}>
              <td className="mk-row-no" title={`Строка ${row.sourceRow} в файле`}>{index + 1}</td>
              {result.fields.map((field) => {
                const cell = row.cells[field.key]
                const pin = field.key === 'article' ? 'mk-article' : ''
                if (!cell) return <td key={field.key} className={pin || undefined} />
                const open = editing?.index === index && editing.key === field.key
                return <td key={field.key} className={[cell.status !== 'ok' ? `mk-${cell.status}` : '', pin].filter(Boolean).join(' ') || undefined}>
                  <button type="button" className="mk-cell" aria-haspopup="dialog" aria-expanded={open}
                    aria-label={`${field.title}, строка ${index + 1}: ${cell.value || 'не заполнено'}`}
                    onClick={(event) => {
                      if (open) { setEditing(null); return }
                      anchor.current = event.currentTarget
                      setEditing({ index, key: field.key })
                    }}>
                    {/* Пустая: ждёт ответа — подсказка, что сделать; иначе просто прочерк. */}
                    {cell.value || (cell.status === 'ask' ? <span className="dir-none">{field.options ? 'выберите' : 'укажите'}</span>
                      : <span className="dir-none" aria-hidden="true">—</span>)}
                  </button>
                </td>
              })}
            </tr>)}</tbody>
          </table>
        </div>
      </>}

      {!parsing && editing && editRow && editField && editCellValue && <Popover key={`${editing.index}|${editing.key}`} anchor={anchor} open onClose={() => setEditing(null)} role="dialog" label={editField.title} width={360} className="mk-pop">
        <CellEditor field={editField} rowNo={editing.index + 1} cell={editCellValue} same={same}
          onPick={(value, all) => {
            // Без галочки «Во все…» — исключение: только эта ячейка, не запоминается.
            if (value !== editCellValue.value) {
              if (all) decide(editField.key, editCellValue, value, same > 1 || sources === 1)
              else editCell(editing.index, editField.key, value)
            }
            closeEditor()
          }}
          onSave={(value) => {
            // Без правки ячейку не трогаем; исключение — непустой ответ на вопрос (ask): подтверждение снимает вопрос.
            const unchanged = value.trim() === editCellValue.value.trim()
            if (!unchanged || (editCellValue.status === 'ask' && value.trim())) editCell(editing.index, editField.key, value)
            closeEditor()
          }} />
      </Popover>}
    </section>
  </main>
}

// «Строки 5, 6, 7»; больше пяти — первые пять и «и ещё N». Сервер шлёт строки файла (sourceRow) — показываем номера
// строк таблицы (с 1); строки нет в таблице — номер как есть.
function rowsLabel(result: MarkingResult, rows: number[]) {
  const head = rows.slice(0, 5).map((sourceRow) => {
    const index = result.rows.findIndex((row) => row.sourceRow === sourceRow)
    return index >= 0 ? index + 1 : sourceRow
  }).join(', ')
  return `${rows.length === 1 ? 'Строка' : 'Строки'} ${head}${rows.length > 5 ? ` и ещё ${rows.length - 5}` : ''}`
}

// Замечание проверки: строки, поле, что смущает; справа — выбор значения (сейчас — значение первой из строк).
function RemarkItem({ result, remark, onPick }: { result: MarkingResult; remark: MarkingRemark; onPick: (value: string) => void }) {
  const field = result.fields.find((item) => item.key === remark.field)
  const title = field?.title ?? remark.field
  const current = result.rows.find((row) => row.sourceRow === remark.rows[0])?.cells[remark.field]?.value ?? ''
  const options = selectOptions(remark.suggestion ? [remark.suggestion] : [], field?.options)
  const label = rowsLabel(result, remark.rows)
  return <li>
    <div className="mk-check-text">
      <small>{label} · {title}{remark.byPhoto && ' · по фото'}</small>
      <span>{remark.text}</span>
    </div>
    {remark.suggestion && remark.suggestion !== current && <small className="mk-check-hint">предлагает: {remark.suggestion}</small>}
    <select aria-label={`${title}, ${label.toLowerCase()}`} value={current} onChange={(event) => { if (event.target.value !== current) onPick(event.target.value) }}>
      {/* Текущего значения нет в списке (пусто или текст) — показываем его, чтобы выбранным было именно оно. */}
      {!options.includes(current) && <option value={current}>{current || 'не заполнено'}</option>}
      {options.map((option) => <option key={option} value={option}>{option}</option>)}
    </select>
  </li>
}

// Без учёта регистра и ё/е — для поиска по списку.
const norm = (text: string) => text.toLowerCase().replace(/ё/g, 'е')

type EditorProps = {
  field: MarkingField
  // Номер строки в таблице (с 1).
  rowNo: number
  cell: MarkingCell
  // Сколько ячеек получит ответ по списку (та же ошибка).
  same: number
  // all — во все ячейки с той же ошибкой (галочка «Во все…» включена или её нет).
  onPick: (value: string, all: boolean) => void
  onSave: (value: string) => void
}

// Окошко ячейки: что было в файле и почему, выбор из списка сайта (с поиском) или правка текста.
// Список: стрелки — по пунктам, Enter — выбрать; при вводе активен первый найденный.
function CellEditor({ field, rowNo, cell, same, onPick, onSave }: EditorProps) {
  const id = useId()
  const text = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  // При открытии под стрелками — текущее значение ячейки: список прокручен к нему, стрелки идут от него.
  const [active, setActive] = useState(() => field.options && cell.value ? selectOptions(cell.options, field.options).indexOf(cell.value) : -1)
  const [all, setAll] = useState(true)
  const pick = (value: string) => onPick(value, all || same <= 1)
  const words = norm(query).split(/\s+/).filter(Boolean)
  const options = field.options ? selectOptions(cell.options, field.options).filter((option) => words.every((word) => norm(option).includes(word))) : []

  // К пункту прокручиваем только при ходе стрелками: подсветка от наведения мыши список не двигает.
  const byMouse = useRef(false)
  useEffect(() => {
    if (byMouse.current) { byMouse.current = false; return }
    if (active >= 0) document.getElementById(`${id}-${active}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active, id])

  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((index) => options.length === 0 ? -1 : index < 0 ? (step > 0 ? 0 : options.length - 1) : (index + step + options.length) % options.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (options[active]) pick(options[active])
    }
  }

  // Пустой запрос — предложенные отдельной группой сверху (подписи и черта — только для глаз, не пункты списка).
  const suggested = words.length ? 0 : new Set(cell.options ?? []).size
  const grouped = suggested > 0

  return <>
    <p className="mk-pop-head"><b>{field.title}</b><span>строка {rowNo}</span></p>
    <div className="mk-pop-source">
      {cell.source.trim() ? <><small>В файле</small><span className="mk-pop-source-text">{cell.source}</span></> : !cell.note && <small>В файле не указано</small>}
      {cell.note && <small>{cell.note}</small>}
      {cell.status === 'ai' && cell.by && <small>Решил ИИ: {cell.by}</small>}
    </div>
    {field.options ? <>
      {/* Вид — как у SearchField (.dir-search), но без него: тот гасит Esc (preventDefault), и окошко бы не закрывалось. */}
      <label className="dir-search">
        <SearchIcon />
        <input role="combobox" aria-expanded="true" aria-controls={`${id}-list`} aria-autocomplete="list"
          aria-activedescendant={active >= 0 && options[active] ? `${id}-${active}` : undefined} aria-label="Поиск по списку" placeholder="Поиск по списку"
          autoFocus autoComplete="off" value={query} onChange={(event) => { setQuery(event.target.value); setActive(event.target.value.trim() ? 0 : -1) }} onKeyDown={keys} />
      </label>
      {/* Щелчок по списку (пункту, подписи, отступу) не забирает фокус у поиска — стрелки и Esc продолжают работать. */}
      <div id={`${id}-list`} role="listbox" aria-label={field.title} tabIndex={-1} className="mk-pop-list" onMouseDown={(event) => event.preventDefault()}>
        {options.length === 0 && <p className="mk-pop-empty">{NOTHING_FOUND_SHORT}</p>}
        {grouped && <p className="menu-label" aria-hidden="true">Предложенные</p>}
        {options.map((option, index) => <Fragment key={option}>
          {grouped && index === suggested && <><hr aria-hidden="true" /><p className="menu-label" aria-hidden="true">Весь список</p></>}
          <div id={`${id}-${index}`} role="option" aria-selected={index === active}
            className={option === cell.value ? 'menu-item active' : 'menu-item'}
            onMouseEnter={() => { if (index !== active) { byMouse.current = true; setActive(index) } }} onClick={() => pick(option)}>
            {option}{option === cell.value && <CheckIcon size={16} />}
          </div>
        </Fragment>)}
      </div>
      {same > 1 && <label className="mk-pop-foot"><input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} />
        Во все {same} {plural(same, 'строку', 'строки', 'строк')}{cell.source.trim() ? ' с таким же текстом' : ', где в файле не указано'}</label>}
    </> : <div className="mk-pop-text">
      <input ref={text} autoFocus aria-label={`${field.title}, строка ${rowNo}`} defaultValue={cell.value}
        onFocus={(event) => event.target.select()} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); onSave(event.currentTarget.value) } }} />
      <Button onClick={() => onSave(text.current?.value ?? '')}>Сохранить</Button>
    </div>}
  </>
}
