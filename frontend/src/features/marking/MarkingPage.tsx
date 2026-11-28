import { Fragment, KeyboardEvent, useEffect, useId, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button } from '@/shared/components/Button/Button'
import { DropZone } from '@/shared/components/DropZone/DropZone'
import { NOTHING_FOUND_SHORT } from '@/shared/components/EmptyState/EmptyState'
import { CheckIcon, DownloadIcon, SearchIcon } from '@/shared/components/icons'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { Popover } from '@/shared/components/Popover/Popover'
import { errorMessage } from '@/shared/lib/errorMessage'
import { plural } from '@/shared/lib/plural'
import { User } from '@/shared/types/user'
import { MarkingCell, MarkingField, MarkingResult, MarkingRow, markingApi } from './markingApi'
import { BY_HUMAN, applyDecision, countStatuses, sameCells, selectOptions, sourceCells } from './markingGroups'
import { markingStore } from './markingStore'
import '@/shared/components/SearchField/SearchField.css'
import '@/shared/styles/list-page.css'
import '@/shared/styles/steps.css'
import './MarkingPage.css'

type Stage = 'file' | 'table'

// Маркировки: Excel поставщика → таблица в порядке столбцов m-ark.asia со значениями из списков сайта.
// Два этапа: файл и таблица. Очевидное решили словарь и ИИ; остальное — щелчком по ячейке (окошко с выбором).
// Ответ по списку встаёт во все ячейки с той же ошибкой и запоминается на сервере.
export function MarkingPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [result, setResult] = useState<MarkingResult | null>(null)
  const [stage, setStage] = useState<Stage>('file')
  const [parsing, setParsing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')
  const [saveError, setSaveError] = useState('')
  // Открытое окошко ячейки (одно на страницу) и кнопка ячейки, к которой оно привязано.
  const [editing, setEditing] = useState<{ index: number; key: string } | null>(null)
  const anchor = useRef<HTMLElement | null>(null)

  // Восстановление после перехода из другого раздела; пока не восстановили, ничего не сохраняем
  // (иначе пустое состояние затрёт сохранённое).
  const [restored, setRestored] = useState(false)
  useEffect(() => {
    let current = true
    markingStore.load(user.id)
      .then((saved) => {
        if (!current || !saved) return
        setFile(saved.file); setResult(saved.result)
        if (saved.result) setStage('table')
      })
      .catch(() => undefined)
      .finally(() => { if (current) setRestored(true) })
    return () => { current = false }
  }, [user.id])
  useEffect(() => {
    if (!restored || parsing) return
    void markingStore.save(user.id, { file, result }).catch(() => undefined)
  }, [restored, parsing, file, result, user.id])

  // Новый файл — прежний результат убираем; смена листа — прежний остаётся, пока не придёт новый.
  async function parse(next: File, sheet?: string) {
    setFile(next); setParsing(true); setError(''); setEditing(null)
    if (!sheet) setResult(null)
    try {
      setResult(await markingApi.parse(next, sheet)); setStage('table')
    } catch (reason) { setError(errorMessage(reason)) } finally { setParsing(false) }
  }

  // Ответ по списку — во все ячейки поля с той же ошибкой (тот же текст из файла и то же значение).
  // Сервер запоминает по паре «поле + текст» без значения, поэтому remember — только когда ответ годится для всех
  // ячеек с этим текстом: с галочкой «Во все…» или ячейка с таким текстом одна. Пустой текст не запоминается.
  function decide(field: string, cell: MarkingCell, value: string, remember: boolean) {
    setResult((current) => current && applyDecision(current, field, cell.source, cell.value, value))
    if (!remember || !cell.source.trim()) return
    setSaveError('')
    markingApi.saveDecision(field, cell.source, value).catch((reason) => setSaveError(`Ответ не запомнен на будущее: ${errorMessage(reason)}`))
  }

  // Правка одной ячейки человеком (текст или исключение по списку) — только в этой таблице, на сервер не уходит.
  function editCell(index: number, key: string, value: string) {
    setResult((current) => current && { ...current, rows: current.rows.map((row, rowIndex) => rowIndex !== index ? row
      : { ...row, cells: { ...row.cells, [key]: { ...row.cells[key], value: value.trim(), status: 'fixed', by: BY_HUMAN } } }) })
  }

  // Окошко закрыто ответом — фокус обратно на ячейку.
  function closeEditor() {
    setEditing(null)
    anchor.current?.focus()
  }

  async function download() {
    if (!result) return
    setExporting(true); setError('')
    try { await markingApi.exportXlsx(result.fileName, result.rows) } catch (reason) { setError(errorMessage(reason)) } finally { setExporting(false) }
  }

  const status = !restored ? 'Загружаем…' : parsing ? 'Разбираем файл…' : ''
  const counts = result ? countStatuses(result) : null
  const askCount = counts?.ask ?? 0
  // Без результата — всегда «Файл».
  const shown: Stage = result ? stage : 'file'

  const rowCount = result ? `${result.rows.length} ${plural(result.rows.length, 'строка', 'строки', 'строк')}` : ''
  const subtitle = !result ? 'Excel поставщика → таблица для загрузки на m-ark.asia'
    : result.sheets.length > 1 ? `${result.fileName} · лист «${result.sheet}» · ${rowCount}` : `${result.fileName} · ${rowCount}`

  const steps: { value: Stage; label: string; available: boolean; done: boolean }[] = [
    { value: 'file', label: 'Файл', available: true, done: Boolean(result) },
    // Пока идёт разбор (смена листа) — к таблице не пускаем: ответы в прежний результат пропали бы.
    { value: 'table', label: 'Таблица', available: Boolean(result) && !parsing, done: false },
  ]

  const nav = <nav className="est-steps compact" aria-label="Этапы маркировки">
    {steps.map(({ value, label, available, done: finished }, index) => {
      const current = shown === value
      const done = finished && !current
      const warn = value === 'table' && askCount > 0
      return <button type="button" key={value} className={current ? 'active' : done ? 'done' : undefined} aria-current={current ? 'step' : undefined}
        onClick={() => { setStage(value); setEditing(null) }} disabled={!available} title={warn ? `Ждут ответа: ${askCount}` : label}>
        <span className="est-step-num">{done ? <CheckIcon size={14} /> : index + 1}</span><span className="est-step-label">{label}</span>
        {warn && <b className="count warn">{askCount}</b>}
      </button>
    })}
  </nav>

  const editRow = result && editing ? result.rows[editing.index] : undefined
  const editField = result && editing ? result.fields.find((field) => field.key === editing.key) : undefined
  const editCellValue = editRow && editing ? editRow.cells[editing.key] : undefined
  // До ответа: сколько ячеек с той же ошибкой и сколько всего с этим текстом из файла.
  const same = result && editField && editCellValue ? sameCells(result, editField.key, editCellValue.source, editCellValue.value) : 0
  const sources = result && editField && editCellValue ? sourceCells(result, editField.key, editCellValue.source) : 0

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="marking" onLogout={onLogout} />
    <section className="directory-page mk-page">
      <PageHead title="Маркировки" subtitle={subtitle} actions={<>
        {nav}
        {result && <Button variant={askCount > 0 ? 'secondary' : 'primary'} icon={<DownloadIcon size={16} />}
          title={askCount > 0 ? `Остались ячейки без ответа: ${askCount}` : undefined}
          onClick={() => void download()} loading={exporting} loadingText="Готовим…" disabled={parsing}>Скачать Excel</Button>}
      </>} />

      {status && <p className="mk-status-line" role="status">{status}</p>}
      {error && <Alert onClose={() => setError('')}>{error}</Alert>}
      {result?.ai?.error && <Alert tone="warn">ИИ не ответил: {result.ai.error}, нерешённое оставлено человеку</Alert>}
      {saveError && <Alert onClose={() => setSaveError('')}>{saveError}</Alert>}

      {shown === 'file' && <>
        {result && result.sheets.length > 1 && <div className="mk-bar">
          <label className="mk-sheet">Лист
            <select aria-label="Лист" value={result.sheet} disabled={parsing || !file}
              onChange={(event) => file && void parse(file, event.target.value)}>
              {result.sheets.map((sheet) => <option key={sheet} value={sheet}>{sheet}</option>)}
            </select>
          </label>
        </div>}
        {/* С файлом — та же большая зона: имя файла и подсказка, как заменить. */}
        <DropZone accept=".xlsx,.xls" label="Excel поставщика" onFile={(next) => void parse(next)} disabled={parsing || !restored}
          title={result ? result.fileName : 'Excel поставщика'}
          hint={result ? 'Перетащите другой файл .xlsx / .xls или нажмите, чтобы заменить' : 'Перетащите файл .xlsx / .xls или нажмите'}
          steps={result ? undefined : ['Словарь и ИИ подставят значения из списков m-ark.asia', 'Вы заполните в таблице ячейки, где программа не уверена', 'Скачаете готовую таблицу Excel']} />
      </>}

      {shown === 'table' && result && counts && <>
        <p className="mk-summary">Строк: {result.rows.length} · <span className="mk-key-fixed">исправлено: {counts.fixed}</span> · <span className="mk-key-ai">решил ИИ: {counts.ai}</span> · <span className="mk-key-ask">ждёт ответа: {counts.ask}</span></p>
        <div className="dir-table-wrap mk-table-wrap" onScroll={(event) => {
          // Ячейка окошка целиком ушла под закреплённые шапку или столбец «Строка» либо за край обёртки — закрываем,
          // иначе окошко поедет за невидимой ячейкой (под шапку сайта). Пока видна хоть частично — едет за ней.
          if (!editing || !anchor.current) return
          const wrap = event.currentTarget.getBoundingClientRect()
          const cell = anchor.current.getBoundingClientRect()
          // Закреплены ячейки шапки (th), а не thead — он уезжает со строками; угловая th стоит на месте.
          const corner = event.currentTarget.querySelector('th')?.getBoundingClientRect()
          const headBottom = corner?.bottom ?? wrap.top
          const stickyRight = corner?.right ?? wrap.left
          if (cell.bottom <= headBottom || cell.top >= wrap.bottom || cell.right <= stickyRight || cell.left >= wrap.right) setEditing(null)
        }}>
          <table className="dir-table mk-table">
            <thead><tr><th>Строка</th>{result.fields.map((field) => <th key={field.key}>{field.title}</th>)}</tr></thead>
            {/* ponytail: вся таблица перерисовывается на каждый щелчок и ответ — на сотнях строк незаметно; при тысячах — вынести строку в memo. */}
            <tbody>{result.rows.map((row, index) => <tr key={index}>
              <td className="mk-row-no">{row.sourceRow}</td>
              {result.fields.map((field) => {
                const cell = row.cells[field.key]
                if (!cell) return <td key={field.key} />
                const open = editing?.index === index && editing.key === field.key
                return <td key={field.key} className={cell.status !== 'ok' ? `mk-${cell.status}` : undefined}>
                  <button type="button" className="mk-cell" aria-haspopup="dialog" aria-expanded={open}
                    aria-label={`${field.title}, строка ${row.sourceRow}: ${cell.value || 'не заполнено'}`}
                    onClick={(event) => {
                      if (open) { setEditing(null); return }
                      anchor.current = event.currentTarget
                      setEditing({ index, key: field.key })
                    }}>
                    {cell.value || <span className="dir-none">{field.options ? 'выберите' : 'укажите'}</span>}
                  </button>
                </td>
              })}
            </tr>)}</tbody>
          </table>
        </div>
      </>}

      {shown === 'table' && editing && editRow && editField && editCellValue && <Popover key={`${editing.index}|${editing.key}`} anchor={anchor} open onClose={() => setEditing(null)} role="dialog" label={editField.title} width={360} className="mk-pop">
        <CellEditor field={editField} row={editRow} cell={editCellValue} same={same}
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

// Без учёта регистра и ё/е — для поиска по списку.
const norm = (text: string) => text.toLowerCase().replace(/ё/g, 'е')

type EditorProps = {
  field: MarkingField
  row: MarkingRow
  cell: MarkingCell
  // Сколько ячеек получит ответ по списку (та же ошибка).
  same: number
  // all — во все ячейки с той же ошибкой (галочка «Во все…» включена или её нет).
  onPick: (value: string, all: boolean) => void
  onSave: (value: string) => void
}

// Окошко ячейки: что было в файле и почему, выбор из списка сайта (с поиском) или правка текста.
// Список: стрелки — по пунктам, Enter — выбрать; при вводе активен первый найденный.
function CellEditor({ field, row, cell, same, onPick, onSave }: EditorProps) {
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
    <p className="mk-pop-head"><b>{field.title}</b><span>строка {row.sourceRow}</span></p>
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
      <input ref={text} autoFocus aria-label={`${field.title}, строка ${row.sourceRow} файла`} defaultValue={cell.value}
        onFocus={(event) => event.target.select()} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); onSave(event.currentTarget.value) } }} />
      <Button onClick={() => onSave(text.current?.value ?? '')}>Сохранить</Button>
    </div>}
  </>
}
