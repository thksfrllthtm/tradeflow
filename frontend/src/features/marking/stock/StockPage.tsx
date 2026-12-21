import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Toast } from '@/shared/components/Toast/Toast'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { Link } from '@/shared/router/Link'
import { User } from '@/shared/types/user'
import { ClientShipment } from '../clientShipmentsApi'
import { Shipment } from '../shipmentsApi'
import { CodePath } from './CodePath'
import { SendBar } from './SendBar'
import { StockFile, codesText, dateText, dateTimeText, fileMatches, filesText, rowsText, stockFiles, stockGroups, stockTotals, waitingText } from './stockModel'
import { FilePick, filePick, stockSelection, useStockSelection } from './stockSelection'
import { StockSide } from './stockSide'
import '@/shared/styles/list-page.css'
import './Stock.css'

type Data = Awaited<ReturnType<StockSide['load']>>

// Галочка «частично»: indeterminate задаётся только из кода.
const mixed = (on: boolean) => (element: HTMLInputElement | null) => { if (element) element.indeterminate = on }

// «Склад» стороны (side): накладные, которые ждут приёмки (side.recall), итоги по кодам, файлы во всю ширину группами
// (side.act.ready с галочками, side.act.waiting и side.act.done).
// Выбор (stockSelection) общий со страницей файла и сверяется с остатками после каждой загрузки; внизу — полоса
// отправки (SendBar), пока есть что отправить или виден итог отправки.
export function StockPage({ user, onLogout, side }: { user: User; onLogout: () => void; side: StockSide }) {
  const [data, setData] = useState<Data | null>(null)
  const [failed, setFailed] = useState(false)
  // Итог последней отправки: виден, пока не начат новый выбор; пропадает вместе со страницей.
  const [sent, setSent] = useState<Shipment | null>(null)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const selection = useStockSelection()
  const ask = useConfirm()
  // Накладная, которую сейчас отзывают (0 — нет), отозванная последней — диктору, и ошибка отзыва.
  const [recalling, setRecalling] = useState(0)
  const [recalled, setRecalled] = useState(0)
  const [error, setError] = useState('')
  const page = useRef<HTMLElement>(null)
  const alive = useRef(true)
  // Номер последнего запроса: ответ устаревшего (начат новый или страница закрыта) не трогает ни выбор, ни страницу —
  // иначе старые остатки сверкой убрали бы строку, отмеченную уже по свежим данным.
  const request = useRef(0)

  // Склад — от стороны склада. silent — тихое обновление после отправки: без заготовки
  // загрузки, прежние данные на месте до ответа; ошибка его — не ошибка страницы.
  const load = useCallback((silent = false) => {
    const id = ++request.current
    if (!silent) {
      setFailed(false)
      setData(null)
    }
    return side.load()
      .then((next) => {
        if (id !== request.current) return
        stockSelection.reconcile(next.rows)
        setData(next)
      })
      .catch(() => { if (id === request.current && !silent) setFailed(true) })
  }, [side])
  useEffect(() => {
    alive.current = true
    stockSelection.use(side.section)
    void load()
    return () => { alive.current = false; request.current++ }
  }, [load, side])

  const files = useMemo(() => stockFiles(data?.rows ?? []), [data])
  const totals = useMemo(() => stockTotals(files), [files])
  // В списке — файлы со строками, которые нужны странице (side.listed); итоги и подписи файлов — по всем строкам.
  const listed = useMemo(() => { const keep = side.listed; return keep ? files.filter((file) => file.rows.some(keep)) : files }, [files, side])
  const picks = useMemo(() => new Map(files.map((file) => [file.fileId, filePick(file, selection)])), [files, selection])
  const visible = listed.filter((file) => fileMatches(file, query))
  const groups = stockGroups(visible)

  useEffect(() => { if (Object.keys(selection).length > 0) setSent(null) }, [selection])

  // Отозвали — кнопки накладной больше нет: фокус не должен остаться на <body>.
  useEffect(() => {
    if (recalled && (!document.activeElement || document.activeElement === document.body)) page.current?.focus()
  }, [recalled])

  // После отзыва (и при ошибке: клиент мог уже решить — 409) — склад и накладные заново. Страницы уже нет — перечитывать
  // нечего (сверка задела бы выбор открытой сейчас страницы).
  async function recall(bill: ClientShipment) {
    if (!side.recall || !(await ask({ title: `Отозвать накладную № ${bill.id}?`, action: 'Отозвать', danger: true,
      text: `${bill.clientName}, ${codesText(bill.codeCount)}. Коды вернутся к вам, их можно будет передать снова.` }))) return
    setRecalling(bill.id); setRecalled(0); setError('')
    let done = 0
    try { await side.recall(bill.id); done = bill.id; setSent(null) } catch (reason) { setError(errorMessage(reason)) }
    if (!alive.current) return
    if (done) {
      // Накладной больше нет, даже если склад не перечитается. Передача с потерянным ответом могла быть этой же: проверка
      // по ключу нашла бы её операцию и показала бы «переданы» — ключ забывается.
      setData((prev) => prev && { ...prev, waiting: prev.waiting?.filter((one) => one.id !== done) })
      if (stockSelection.unconfirmedKey()) stockSelection.sent(side.section)
    }
    await load(true)
    setRecalling(0); setRecalled(done)
  }

  function clearSearch() {
    setQuery('')
    searchRef.current?.focus()
  }

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section={side.section} onLogout={onLogout} />
    <section className="directory-page stk-page" ref={page} tabIndex={side.recall && -1}>
      <PageHead title={side.title} subtitle={side.subtitle} />
      {side.recall && <p className="sr-only" role="status">{recalled ? `Накладная № ${recalled} отозвана` : ''}</p>}
      {!failed && data?.waiting && data.waiting.length > 0 && <WaitingBills bills={data.waiting} recalling={recalling} onRecall={(bill) => void recall(bill)} />}
      {failed ? <Alert action={<Button variant="secondary" size="sm" onClick={() => load()}>Повторить</Button>}>Не удалось загрузить склад</Alert>
        : !data ? <StockSkeleton />
        : listed.length === 0 ? <StockEmpty side={side} />
        : <>
          <div className="stk-layout">
            <section className="card stk-files" aria-label="Файлы">
              <div className="stk-files-head">
                <div className="stk-search-cell">
                  <SearchField className="stk-search" value={query} onChange={setQuery} inputRef={searchRef} label={side.search.label} placeholder={side.search.label} />
                </div>
                <CodePath counts={totals} variant="total" stops={side.stops} />
              </div>
              {visible.length === 0 ? <div className="stk-search-empty">
                  <p className="stk-search-empty-title">{side.search.missing(query.trim())}</p>
                  <p>{side.search.hint}</p>
                  <Button variant="secondary" onClick={clearSearch}>Очистить поиск</Button>
                </div>
                : <>
                  {groups.ready.length > 0 && <FileGroup side={side} files={groups.ready} picks={picks} selectable />}
                  {groups.waiting.length > 0 && <FileGroup side={side} files={groups.waiting} picks={picks} titles={side.act.waiting} />}
                  {groups.done.length > 0 && <FileGroup side={side} files={groups.done} picks={picks} />}
                </>}
            </section>
          </div>
        </>}
    </section>
    {!failed && data && <SendBar side={side} rows={data.rows} result={sent} onSent={(shipment) => { setSent(shipment); load(true) }} onStale={() => load(true)} />}
    {error && <Toast onClose={() => setError('')}>{error}</Toast>}
  </main>
}

// Накладные, которые ждут приёмки клиентом: номер, клиент, кодов, когда переданы; «Отозвать» — пока клиент не решил.
function WaitingBills({ bills, recalling, onRecall }: { bills: ClientShipment[]; recalling: number; onRecall: (bill: ClientShipment) => void }) {
  return <section className="card stk-files" aria-label="Ждут приёмки клиентом">
    <div className="stk-group-head"><h2>Ждут приёмки клиентом</h2><span>{formatRuNumber(bills.length)} {plural(bills.length, 'накладная', 'накладные', 'накладных')}</span></div>
    <ul className="stk-bills">
      {bills.map((bill) => <li key={bill.id}>
        <div>
          <span className="stk-file-name" title={bill.clientName}>№ {bill.id} · {bill.clientName}</span>
          <span className="stk-file-sub">{codesText(bill.codeCount)} · {dateTimeText(bill.createdAt)}</span>
        </div>
        <Button variant="secondary" size="sm" aria-label={`Отозвать накладную № ${bill.id}`} loading={recalling === bill.id} disabled={recalling !== 0} onClick={() => onRecall(bill)}>Отозвать</Button>
      </li>)}
    </ul>
  </section>
}

// Ширины столбцов — общие у таблиц групп и заготовки загрузки (Stock.css), путь кодов — ровно под итогами.
const Cols = () => <colgroup><col className="stk-col-check" /><col /><col className="stk-col-path" /><col className="stk-col-action" /></colgroup>

// Группа файлов. selectable — «Можно отправить»: галочка у файла и «Отметить все» (действует на показанные файлы группы);
// иначе «Отправлено полностью» (titles — свой заголовок и имя таблицы) — без галочек, действие «Открыть».
function FileGroup({ side, files, picks, selectable, titles = selectable ? side.act.ready : side.act.done }: { side: StockSide; files: StockFile[]; picks: Map<number, FilePick>; selectable?: boolean; titles?: [string, string] }) {
  const [title, label] = titles
  const states = files.map((file) => picks.get(file.fileId)?.state ?? 'none')
  const all = states.every((state) => state === 'whole')
  const some = states.some((state) => state !== 'none')
  const codes = files.reduce((sum, file) => sum + file.stock, 0)
  return <div className={selectable ? 'stk-group' : 'stk-group done'}>
    <div className="stk-group-head"><h2>{title}</h2><span>{filesText(files.length)}</span></div>
    {selectable && <div className="stk-check-all">
      <label><input type="checkbox" checked={all} ref={mixed(!all && some)} onChange={() => stockSelection.pickFiles(files, !all)} />Отметить все, {codesText(codes)}</label>
    </div>}
    <table className="stk-table" aria-label={label}>
      <Cols />
      <thead><tr>
        <th scope="col"><span className="sr-only">Выбор</span></th>
        <th scope="col"><span className="sr-only">Файл</span></th>
        <th scope="col"><span className="sr-only">Путь кодов</span></th>
        <th scope="col"><span className="sr-only">Действие</span></th>
      </tr></thead>
      <tbody>
        {files.map((file) => {
          const pick = picks.get(file.fileId) ?? { state: 'none', rows: 0, codes: 0 }
          const href = side.fileHref(file.fileId)
          const date = dateText(file.fileCreatedAt)
          const meta = [date, rowsText(file.rows.length)].filter(Boolean).join(', ')
          const rowsPart = date ? `, ${rowsText(file.rows.length)}` : rowsText(file.rows.length)
          const pickText = pick.state === 'whole' ? `Выбран целиком, ${codesText(pick.codes)}`
            : pick.state === 'partial' ? `${plural(pick.rows, 'Выбрана', 'Выбраны', 'Выбрано')} ${rowsText(pick.rows)}, ${codesText(pick.codes)}` : ''
          return <tr key={file.fileId} className={pick.state === 'none' ? undefined : 'stk-on'}>
            <td className="stk-check">
              {selectable && <input type="checkbox" aria-label={`Отметить файл ${file.fileName}`} checked={pick.state === 'whole'} ref={mixed(pick.state === 'partial')}
                onChange={() => stockSelection.pickFiles([file], pick.state !== 'whole')} />}
            </td>
            <th scope="row" className="stk-file">
              <Link className="stk-file-name" href={href} title={file.fileName}>{file.fileName}</Link>
              {/* Клиент заказа — своей строкой, подпись с датой и строками под ним та же. */}
              {file.clientName && <span className="stk-file-client" title={file.clientName}>{file.clientName}</span>}
              <span className="stk-file-sub">
                {/* Число строк диктору — сразу за датой (sr-only); видимое — в .stk-file-line, прячется целиком. */}
                <span className="stk-file-meta" title={meta}>{date}<span className="sr-only">{rowsPart}</span></span>
                {/* Подпись выбора — рядом с числом строк (Stock.css, .stk-file-line). */}
                <span className="stk-file-line">
                  {pickText && <span className="stk-picked" title={pickText}>{pickText}</span>}
                  <span className="stk-file-rows" title={meta} aria-hidden="true">{rowsPart}</span>
                </span>
                {file.waiting > 0 && <span className="stk-wait">{waitingText(file.waiting)}</span>}
                {/* Причина — у строки на странице файла. */}
                {file.returned > 0 && <span className="stk-wait error">Клиент вернул {codesText(file.returned)}</span>}
              </span>
            </th>
            <td><CodePath counts={file} stops={side.stops} /></td>
            <td><Link className="stk-action" href={href}>{selectable ? 'Выбрать строки' : 'Открыть'}</Link></td>
          </tr>
        })}
      </tbody>
    </table>
  </div>
}

// Склад пуст: где взять коды (side.empty).
function StockEmpty({ side }: { side: StockSide }) {
  return <section className="card stk-empty">
    <h2>{side.empty.title}</h2>
    <p>{side.empty.text}</p>
    <Link className="secondary stk-button-link" href={side.empty.href}>{side.empty.link}</Link>
  </section>
}

// Загрузка: заготовка той же раскладки серыми полосами; для диктора — «Загружаем склад…».
function StockSkeleton() {
  const rows = (count: number, check: boolean) => <table className="stk-table">
    <Cols />
    <tbody>{Array.from({ length: count }, (_, index) => <tr key={index}>
      <td className="stk-check">{check && <span className="stk-skel check" />}</td>
      <td className="stk-file"><span className="stk-skel name" /><span className="stk-skel sub" /></td>
      <td><div className="stk-path">{[0, 1, 2].map((stop) => <span key={stop} className="stk-skel cell" />)}</div></td>
      <td><span className="stk-skel cell" /></td>
    </tr>)}</tbody>
  </table>
  return <div className="stk-layout" aria-busy="true">
    <p className="sr-only" role="status">Загружаем склад…</p>
    <div className="card stk-files" aria-hidden="true">
      <div className="stk-files-head">
        <div className="stk-search-cell"><span className="stk-skel search" /></div>
        <div className="stk-path">{[0, 1, 2].map((stop) => <span key={stop} className="stk-skel-stop">
          <span className="stk-skel stop-title" /><span className="stk-skel stop-num" /><span className="stk-skel stop-caption" />
        </span>)}</div>
      </div>
      <div className="stk-group">
        <div className="stk-skel-head"><span className="stk-skel title" /><span className="stk-skel-check-all"><span className="stk-skel check" /><span className="stk-skel name" /></span></div>
        {rows(4, true)}
      </div>
      <div className="stk-group done">
        <div className="stk-skel-head"><span className="stk-skel title" /></div>
        {rows(2, false)}
      </div>
    </div>
  </div>
}
