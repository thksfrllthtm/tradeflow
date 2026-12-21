import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button } from '@/shared/components/Button/Button'
import { ArrowLeftIcon } from '@/shared/components/icons'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { Link } from '@/shared/router/Link'
import { User } from '@/shared/types/user'
import { SHORT_TITLES } from '../MarkingPage'
import { MarkingField, MarkingRow } from '../markingApi'
import { Shipment } from '../shipmentsApi'
import { CodePath } from './CodePath'
import { SendBar } from './SendBar'
import { SideRow, codesText, dateText, returnedText, rowMatches, rowsText, stockKey, waitingText } from './stockModel'
import { acceptCount, countError, stockSelection, useStockReveal, useStockSelection } from './stockSelection'
import { StockOrder, StockSide } from './stockSide'
import '@/shared/styles/list-page.css'
import './Stock.css'

// Строка файла на складе: строка заказа (столбцы), её номер в заказе и коды строки.
type Line = { row: MarkingRow; no: number; item: SideRow; key: string }
// rows — весь склад: выбор сверяется со всеми строками, а не только с этим файлом.
type Data = { file: StockOrder; rows: SideRow[] }
type Load = 'loading' | 'error' | 'missing' | 'ready'

// Наименование и артикул — в закреплённом «Товаре», не в столбцах заказа.
const ITEM_KEYS = new Set(['name', 'article'])
// Количества — по правому краю.
const NUMERIC_KEYS = new Set(['boxes', 'pairsPerBox', 'totalPairs'])

// Галочка «частично»: indeterminate задаётся только из кода.
const mixed = (on: boolean) => (element: HTMLInputElement | null) => { if (element) element.indeterminate = on }

// Файл склада стороны (side): строки заказа, у которых есть коды, — в порядке заказа; закреплены слева галочка, № и «Товар», справа —
// путь кодов строки и «Отправить» (сколько кодов). Выбор — общий со «Складом» (stockSelection), сверяется с остатками
// всего склада после каждой загрузки. Внизу — полоса отправки (SendBar), как на «Складе».
export function StockFilePage({ user, fileId, onLogout, side }: { user: User; fileId: number; onLogout: () => void; side: StockSide }) {
  const [data, setData] = useState<Data | null>(null)
  const [load, setLoad] = useState<Load>('loading')
  const [query, setQuery] = useState('')
  // Итог последней отправки: виден, пока не начат новый выбор; пропадает вместе со страницей.
  const [sent, setSent] = useState<Shipment | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const selection = useStockSelection()
  const reveal = useStockReveal()
  // Номер последнего запроса: ответ устаревшего (начат новый или страница закрыта) не трогает ни выбор, ни страницу —
  // иначе старые остатки сверкой убрали бы строку, отмеченную уже по свежим данным.
  const request = useRef(0)

  // silent — тихое обновление после отправки: без заготовки загрузки, ошибка его — не ошибка страницы.
  const fetchFile = useCallback((silent = false) => {
    const id = ++request.current
    if (!silent) setLoad('loading')
    side.loadFile(fileId)
      .then(({ file, rows }) => {
        if (id !== request.current) return
        stockSelection.reconcile(rows)
        setData({ file, rows })
        setLoad('ready')
      })
      .catch((reason: Error & { status?: number }) => { if (id === request.current && !silent) setLoad(reason.status === 404 ? 'missing' : 'error') })
  }, [fileId, side])
  useEffect(() => {
    stockSelection.use(side.section)
    fetchFile()
    return () => { request.current++ }
  }, [fetchFile, side])

  // Все строки файла на складе — для пути и числа строк в заголовке; показаны — те, что нужны странице (side.listed).
  const fileLines = useMemo<Line[]>(() => {
    if (!data) return []
    const byRow = new Map(data.rows.filter((row) => row.fileId === fileId).map((row) => [row.sourceRow, row]))
    return data.file.rows.flatMap((row, index) => {
      const item = byRow.get(row.sourceRow)
      return item ? [{ row, no: index + 1, item, key: stockKey(item) }] : []
    })
  }, [data, fileId])
  const lines = useMemo(() => { const listed = side.listed; return listed ? fileLines.filter((line) => listed(line.item)) : fileLines }, [fileLines, side])
  const fields = useMemo(() => (data?.file.fields ?? []).filter((field) => !ITEM_KEYS.has(field.key)), [data])
  const counts = useMemo(() => fileLines.reduce((sum, { item }) => ({ stock: sum.stock + item.stock, sent: sum.sent + item.sent, accepted: sum.accepted + item.accepted }), { stock: 0, sent: 0, accepted: 0 }), [fileLines])
  const waiting = fileLines.reduce((sum, { item }) => sum + (item.waiting ?? 0), 0)
  const shown = useMemo(() => lines.filter((line) => rowMatches(line.item, query)), [lines, query])

  // Общая галочка — только показанные строки с остатком.
  const free = shown.filter((line) => line.item.stock > 0)
  const picked = free.filter((line) => line.key in selection).length
  const all = free.length > 0 && picked === free.length
  const freeCodes = free.reduce((sum, line) => sum + line.item.stock, 0)
  const searching = query.trim() !== ''

  function clearSearch() {
    setQuery('')
    searchRef.current?.focus()
  }

  useEffect(() => { if (Object.keys(selection).length > 0) setSent(null) }, [selection])

  // «Показать ошибку»: строка этого файла — очистить поиск (она может быть скрыта), затем курсор в её поле
  // (прокрутка к нему — сама при фокусе, отступ прокрутки не даёт спрятаться под шапкой таблицы).
  useEffect(() => {
    if (!reveal?.startsWith(`${fileId}:`) || load === 'loading') return
    // Файл не загрузился или строки в нём нет — показывать нечего, флаг снят.
    if (load !== 'ready' || !lines.some((line) => line.key === reveal)) { stockSelection.reveal(null); return }
    if (query !== '') { setQuery(''); return }
    stockSelection.reveal(null)
    document.getElementById(countId(reveal))?.focus()
  }, [reveal, load, lines, query, fileId])

  // Ушли со страницы, не дойдя до строки, — флаг снят. Проверка — после размонтирования: повторное монтирование
  // (StrictMode) флаг не снимает, а страница другого файла, ради которой он поставлен, его не трогает.
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      queueMicrotask(() => { if (!mounted.current && stockSelection.revealed()?.startsWith(`${fileId}:`)) stockSelection.reveal(null) })
    }
  }, [fileId])

  const file = data?.file
  const nothing = load === 'missing' ? 'Файл не найден: его удалили или ссылка неверная.' : load === 'ready' && lines.length === 0 ? side.act.emptyFile[0] : ''
  const example = lines[0]?.item.article

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section={side.section} onLogout={onLogout} />
    <section className="directory-page stk-page stk-file-page">
      <header className="stk-file-head">
        <Link className="stk-back" href={side.home}><ArrowLeftIcon size={14} />{side.title}</Link>
        {load === 'ready' && file && lines.length > 0 && <div className="stk-file-title">
          <div className="stk-file-title-text">
            <h1 title={file.fileName}>{file.fileName}</h1>
            <span className="stk-file-title-meta">{[file.clientName, dateText(file.createdAt), rowsText(fileLines.length), waitingText(waiting)].filter(Boolean).join(', ')}</span>
          </div>
          <CodePath counts={counts} variant="head" stops={side.stops} />
        </div>}
      </header>
      {load === 'loading' ? <FileSkeleton />
        : load === 'error' ? <Alert action={<Button variant="secondary" size="sm" onClick={() => fetchFile()}>Повторить</Button>}>Не удалось загрузить файл</Alert>
        : nothing ? <section className="card stk-empty">
          <p>{nothing} <Link className="stk-link" href={side.home}>{side.act.emptyFile[1]}</Link></p>
        </section>
        : <section className="card stk-file-card">
          <div className="stk-file-tools">
            <SearchField className="stk-search" value={query} onChange={setQuery} inputRef={searchRef} label="Найти по наименованию или артикулу" placeholder="Найти по наименованию или артикулу" />
            {shown.length > 0 && free.length > 0 && <label className="stk-file-check-all">
              <input type="checkbox" checked={all} ref={mixed(!all && picked > 0)} onChange={() => stockSelection.pickRows(free.map((line) => line.item), !all)} />
              {searching ? 'Отметить найденные' : side.act.checkAll}, {codesText(freeCodes)}
            </label>}
          </div>
          {shown.length === 0 ? <div className="stk-search-empty">
              <p className="stk-search-empty-title">По запросу «{query.trim()}» строк нет</p>
              <p>{example ? `Ищите по наименованию или артикулу, например ${example}.` : 'Ищите по наименованию или артикулу.'}</p>
              <Button variant="secondary" onClick={clearSearch}>Очистить поиск</Button>
            </div>
            : <div className="stk-file-scroll" tabIndex={0} role="region" aria-label="Таблица строк, прокручивается вбок">
              <table className="stk-file-table" aria-label="Строки файла">
                <thead><tr>
                  <th scope="col" className="stk-pin stk-pin-check"><span className="sr-only">Выбор</span></th>
                  <th scope="col" className="stk-pin stk-pin-no">№</th>
                  <th scope="col" className="stk-pin stk-pin-item">Товар</th>
                  {fields.map((field) => {
                    const short = SHORT_TITLES[field.key]
                    return <th key={field.key} scope="col" className={NUMERIC_KEYS.has(field.key) ? 'stk-num' : undefined} title={short ? field.title : undefined}>{short ?? field.title}</th>
                  })}
                  <th scope="col" className="stk-pin stk-pin-path"><span className="stk-path-heads">{side.stops.map((stop) => <span key={stop.key}>{stop.head}</span>)}</span></th>
                  <th scope="col" className="stk-pin stk-pin-send">{side.act.column}</th>
                </tr></thead>
                <tbody>
                  {shown.map((line) => <FileRow key={line.key} line={line} fields={fields} side={side} value={selection[line.key]} />)}
                </tbody>
              </table>
            </div>}
        </section>}
    </section>
    {load === 'ready' && data && <SendBar side={side} rows={data.rows} fileId={fileId} result={sent} onSent={(shipment) => { setSent(shipment); fetchFile(true) }} onStale={() => fetchFile(true)} />}
  </main>
}

// id поля количества строки — по нему «Показать ошибку» ставит курсор.
const countId = (key: string) => `stk-count-${key.replace(':', '-')}`

// Строка таблицы. value — количество из выбора (нет — строка не выбрана): ввод в одной строке перерисовывает только её.
const FileRow = memo(function FileRow({ line, fields, side, value }: { line: Line; fields: MarkingField[]; side: StockSide; value: string | undefined }) {
  const { row, no, item, key } = line
  const on = value !== undefined
  const label = [item.name, item.article].filter(Boolean).join(' ')
  const error = on ? countError(value, item.stock, side.act.only) : ''
  // Сколько кодов строки ждёт приёмки клиентом; что и почему он вернул — подсказкой, диктору — описанием ячейки.
  const waiting = waitingText(item.waiting)
  const returned = item.returned ? returnedText(item.returned, 'Клиент') : undefined
  const errorId = `stk-count-error-${item.fileId}-${item.sourceRow}`
  return <tr className={on ? 'stk-on' : undefined}>
    <td className="stk-pin stk-pin-check">
      {item.stock > 0 && <input type="checkbox" checked={on} aria-label={label ? `Отметить строку ${no}: ${label}` : `Отметить строку ${no}`}
        onChange={(event) => stockSelection.pickRows([item], event.target.checked)} />}
    </td>
    <td className="stk-pin stk-pin-no">{no}</td>
    <th scope="row" className="stk-pin stk-pin-item">
      <span className="stk-item-name" title={item.name || undefined}>{item.name || '—'}</span>
      {item.article && <span className="stk-item-article" title={item.article}>{item.article}</span>}
    </th>
    {fields.map((field) => <td key={field.key} className={NUMERIC_KEYS.has(field.key) ? 'stk-num' : undefined}>{row.cells[field.key]?.value}</td>)}
    <td className="stk-pin stk-pin-path"><CodePath counts={item} variant="cell" stops={side.stops} /></td>
    <td className="stk-pin stk-pin-send" aria-description={returned}>
      {item.stock === 0 ? !waiting && <span className="stk-none">{side.act.none}</span>
        : on && <div className="stk-send">
          <span className="stk-send-row">
            <input id={countId(key)} type="text" inputMode="numeric" autoComplete="off" className="stk-count" value={value}
              aria-label={`Сколько кодов ${side.act.verb.toLowerCase()}: ${label || `строка ${no}`}`} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
              onChange={(event) => {
                const next = acceptCount(event.target.value, value)
                if (next !== value) stockSelection.setCount(key, next)
              }} />
            <span className="stk-of">из {formatRuNumber(item.stock)}</span>
          </span>
          {error && <span id={errorId} className="stk-count-error">{error}</span>}
        </div>}
      {waiting && <span className="stk-wait">{waiting}</span>}
      {returned && <span className="badge error" data-tip={returned}>Вернул клиент</span>}
    </td>
  </tr>
})

// Загрузка: заготовка той же раскладки серыми полосами; для диктора — «Загружаем файл…».
function FileSkeleton() {
  return <div className="stk-file-skeleton" aria-busy="true">
    <p className="sr-only" role="status">Загружаем файл…</p>
    <div aria-hidden="true">
      <div className="stk-file-title"><span className="stk-skel title" /><span className="stk-skel cell" /></div>
      <div className="card stk-file-card">
        <div className="stk-file-tools"><span className="stk-skel search" /><span className="stk-skel name" /></div>
        {Array.from({ length: 8 }, (_, index) => <div key={index} className="stk-skel-line">
          <span className="stk-skel check" /><span className="stk-skel name" /><span className="stk-skel cell" /><span className="stk-skel cell" /><span className="stk-skel cell" />
        </div>)}
      </div>
    </div>
  </div>
}
