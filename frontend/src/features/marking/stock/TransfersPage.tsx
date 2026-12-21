import { ComponentProps, MouseEvent, ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button } from '@/shared/components/Button/Button'
import { Toast } from '@/shared/components/Toast/Toast'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { Link } from '@/shared/router/Link'
import { navigate, paths, useSearch } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { RejectDialog } from '../MarkingPage'
import { MissingBoxesDialog } from '../MissingBoxesDialog'
import { ImporterShipment, importerShipmentsApi } from '../importerShipmentsApi'
import { Shipment, ShipmentItem, ShipmentStatus, itemState } from '../shipmentsApi'
import { ShipmentBadge, partialLabel } from './ShipmentBadge'
import { cargoLabel, codesText, dateTimeText, filesText, itemCountText, missingText, reasonText } from './stockModel'
import '@/shared/styles/list-page.css'
import '../MarkingStock.css'
import './Stock.css'

type Filter = 'all' | ShipmentStatus
type Section = ComponentProps<typeof AppHeader>['section']
// Что «Передачам» нужно от передачи.
type Transfer = Pick<Shipment, 'id' | 'status' | 'note' | 'rejectedBySystem' | 'codeCount' | 'createdAt' | 'decidedAt' | 'changedAt' | 'items'>

// Чем различаются «Передачи» сторон: шапка, адрес, кто на другой стороне, что загрузить и что сказать о передаче.
type Side<T extends Transfer, D extends { shipments: T[] }> = {
  section: Section
  title: string
  path: (query: { id?: number; status?: ShipmentStatus }) => string
  // Карточка «передач не было».
  empty: ReactNode
  // Столбец другой стороны и её имя у передачи.
  who: string
  label: (shipment: T) => string
  load: () => Promise<D>
  // Текст и действия в подробностях; reload — перечитать передачи, не показывая заготовку; error — ошибка решения по
  // этой передаче, onError — записать её ('' — снять).
  detail: (shipment: T, data: D, reload: () => Promise<void>, error: string, onError: (text: string) => void) => ReactNode
}

const FILTERS: { key: Filter; label: string; empty: string }[] = [
  { key: 'all', label: 'Все', empty: '' },
  { key: 'sent', label: 'Ждёт приёмки', empty: 'Передач, которые ждут приёмки, нет' },
  { key: 'rejected', label: 'Отклонено', empty: 'Отклонённых передач нет' },
  { key: 'accepted', label: 'Принято', empty: 'Принятых передач нет' },
]

// Адрес: ?id=<передача> — открыта эта, ?status=<sent|rejected|accepted> — фильтр; неверное значение — как без него.
function readAddress(search: string) {
  const query = new URLSearchParams(search)
  const id = /^\d+$/.test(query.get('id') ?? '') ? Number(query.get('id')) : null
  const status = query.get('status')
  const filter: Filter = FILTERS.some((one) => one.key === status && status !== 'all') ? status as Filter : 'all'
  return { id, filter }
}

const addressOf = (path: Side<Transfer, { shipments: Transfer[] }>['path'], id: number | null, filter: Filter) =>
  path({ id: id ?? undefined, status: filter === 'all' ? undefined : filter })

// Обычный клик без клавиш — переход внутри страницы; Ctrl/⌘ и средняя кнопка — новая вкладка, как у ссылки.
const plainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey

const IMPORTER_TEXT: Record<ShipmentStatus, string> = {
  sent: 'Примите передачу или отклоните её с причиной.',
  accepted: 'Коды у вас.',
  rejected: 'Коды вернулись логистике.',
}

// Импортёр: передачи, адресованные ему; ждущую — принять или отклонить с причиной.
const importerTransfers: Side<ImporterShipment, { shipments: ImporterShipment[] }> = {
  section: 'importerShipments',
  title: 'Передачи от логистики',
  path: paths.importerShipments,
  empty: <>
    <h2>Передач ещё не было</h2>
    <p>Здесь появятся коды, которые вам отправит логистика.</p>
  </>,
  who: 'Логистика',
  label: cargoLabel,
  load: () => importerShipmentsApi.shipments().then((shipments) => ({ shipments })),
  detail: (shipment, _, reload, error, onError) => <ImporterDecision shipment={shipment} reload={reload} error={error} setError={onError} />,
}

// «Передачи» импортёра — входящие от карго; ждущую он принимает или отклоняет.
export function ImporterShipmentsPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  return <TransfersView user={user} onLogout={onLogout} side={importerTransfers} />
}

// «Передачи»: фильтр по статусу, слева все передачи таблицей, справа — выбранная: путь во времени, причина отказа, что
// можно сделать и состав по файлам. Фильтр и выбор — в адресе (replace: «Назад» уводит туда, откуда пришли); передача
// из адреса, которой нет в списке, — «Передача не найдена».
function TransfersView<T extends Transfer, D extends { shipments: T[] }>({ user, onLogout, side }: { user: User; onLogout: () => void; side: Side<T, D> }) {
  const [data, setData] = useState<D | null>(null)
  const [failed, setFailed] = useState(false)
  // Ошибка решения по передаче id — здесь, а не в подробностях: логист мог забрать передачу целиком, и её больше нет.
  const [decideError, setDecideError] = useState<{ id: number; text: string } | null>(null)
  const request = useRef(0)
  const allRef = useRef<HTMLButtonElement>(null)
  const { id, filter: asked } = readAddress(useSearch())
  const { load: fetchData, path } = side

  // quiet — перечитать поверх показанного (после решения по передаче): без заготовки, сбой — остаётся прежнее.
  const load = useCallback((quiet = false) => {
    const current = ++request.current
    if (!quiet) {
      setFailed(false)
      setData(null)
    }
    return fetchData()
      .then((next) => { if (current === request.current) setData(next) })
      .catch(() => { if (!quiet && current === request.current) setFailed(true) })
  }, [fetchData])
  // Страницы уже нет — перечитывать незачем (ответ на решение импортёра мог прийти после ухода).
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    void load()
    return () => {
      alive.current = false
      request.current++
    }
  }, [load])
  const reload = useCallback(() => alive.current ? load(true) : Promise.resolve(), [load])

  const shipments = data?.shipments ?? []
  const found = id === null ? undefined : shipments.find((shipment) => shipment.id === id)
  // Передача из адреса важнее фильтра: не подходит под него — показаны все.
  const filter: Filter = found && asked !== 'all' && found.status !== asked ? 'all' : asked
  const list = filter === 'all' ? shipments : shipments.filter((shipment) => shipment.status === filter)
  const selected = id !== null ? found ?? null : list[0] ?? null

  useEffect(() => { if (filter !== asked) navigate(addressOf(path, id, filter), { replace: true, search: true }) }, [filter, asked, id, path])

  function choose(next: Filter) {
    const keep = found && (next === 'all' || found.status === next)
    navigate(addressOf(path, keep ? found.id : null, next), { replace: true, search: true })
  }

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section={side.section} onLogout={onLogout} />
    <section className="directory-page stk-page stk-tr-page">
      <header className="stk-tr-head">
        <h1>{side.title}</h1>
      </header>
      {failed ? <Alert action={<Button variant="secondary" size="sm" onClick={() => void load()}>Повторить</Button>}>Не удалось загрузить передачи</Alert>
        : !data ? <TransfersSkeleton />
        : shipments.length === 0 ? <section className="card stk-empty">{side.empty}</section>
        : <>
          <div className="stk-seg" role="group" aria-label="Статус передачи">
            {FILTERS.map((one) => <button key={one.key} ref={one.key === 'all' ? allRef : undefined} type="button" aria-pressed={one.key === filter} onClick={() => choose(one.key)}>
              {one.label} <span className="stk-seg-count">{formatRuNumber(one.key === 'all' ? shipments.length : shipments.filter((shipment) => shipment.status === one.key).length)}</span>
            </button>)}
          </div>
          <div className="stk-tr-layout">
            <section className="card stk-tr-list" aria-label="Список передач">
              {list.length === 0 ? <div className="stk-search-empty">
                  <p className="stk-search-empty-title">{FILTERS.find((one) => one.key === filter)?.empty}</p>
                  {/* Кнопка исчезнет вместе с сообщением — фокус на «Все», а не на body. */}
                  <Button variant="secondary" onClick={() => { choose('all'); allRef.current?.focus() }}>Показать все</Button>
                </div>
                : <TransferTable list={list} selected={selected} who={side.who} label={side.label} hrefOf={(shipment) => addressOf(path, shipment.id, filter)} />}
            </section>
            {/* Передачи из адреса нет — сказать об этом, даже если фильтр пуст; пустой фильтр без ?id= — справа ничего. */}
            {selected ? <TransferDetails key={selected.id} shipment={selected} label={side.label(selected)}>{side.detail(selected, data, reload, decideError?.id === selected.id ? decideError.text : '',
                (text) => setDecideError(text ? { id: selected.id, text } : null))}</TransferDetails>
              : id !== null && <section className="card stk-tr-detail" aria-label="Передача">
                <h2 className="stk-tr-title">Передача не найдена</h2>
                <p className="stk-tr-text">Её нет среди ваших передач. Выберите передачу из списка.</p>
              </section>}
          </div>
        </>}
      {data && decideError && !shipments.some((shipment) => shipment.id === decideError.id) && <Toast onClose={() => setDecideError(null)}>{decideError.text}</Toast>}
    </section>
  </main>
}

// Решение импортёра по передаче: текст, у ждущей — «Принять», «Отклонить» (с причиной) и «Приехало не всё» (окно коробок). После запроса — и при ошибке:
// передачу могли уже решить (409) — передачи перечитываются, а эта остаётся выбранной; импортёр за это время выбрал
// другую — адрес не трогаем. Окна закрываются только после ответа «готово»: при ошибке введённое остаётся в них.
// Передача решилась на глазах — кнопок больше нет: фокус на карточку, итог — диктору.
function ImporterDecision({ shipment, reload, error, setError }: { shipment: ImporterShipment; reload: () => Promise<void>; error: string; setError: (text: string) => void }) {
  const [busy, setBusy] = useState<'accept' | 'reject' | 'missing' | ''>('')
  const [rejecting, setRejecting] = useState(false)
  const [missing, setMissing] = useState(false)
  const [shown] = useState(shipment.status)
  const text = useRef<HTMLParagraphElement>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const decided = shown === 'sent' && shipment.status !== 'sent'
  // Передачу решили, пока окно открыто (409), — окна больше нет, ошибка — в плашке.
  const missingOpen = missing && shipment.status === 'sent'
  const partial = shipment.status === 'accepted' && partialLabel(shipment.status, shipment.items) !== null

  useEffect(() => {
    if (!decided) return
    const card = text.current?.closest<HTMLElement>('.stk-tr-detail')
    const active = document.activeElement
    // Фокус был на исчезнувшей кнопке или в карточке; ушёл в другое место — не отнимаем.
    if (card && (!active || active === document.body || !active.isConnected || card.contains(active))) card.focus()
  }, [decided])

  async function decide(kind: 'accept' | 'reject' | 'missing', action: () => Promise<unknown>) {
    setBusy(kind)
    setError('')
    try {
      await action()
      if (alive.current) { setRejecting(false); setMissing(false) }
    } catch (reason) {
      if (alive.current) setError(errorMessage(reason))
    }
    const { id } = readAddress(window.location.search)
    if (alive.current && (id === null || id === shipment.id)) navigate(paths.importerShipments({ id: shipment.id }), { replace: true, search: true })
    await reload()
    if (alive.current) setBusy('')
  }

  return <>
    <p className="stk-tr-text" ref={text}>{partial ? 'Принятые коды у вас, остальные вернулись логистике.' : IMPORTER_TEXT[shipment.status]}</p>
    <p className="sr-only" role="status">{decided ? (shipment.status === 'accepted' ? 'Передача принята' : 'Передача отклонена') : ''}</p>
    {shipment.status === 'sent' && <div className="mks-actions">
      <Button loading={busy === 'accept'} disabled={busy !== ''} onClick={() => void decide('accept', () => importerShipmentsApi.accept(shipment.id, shipment.codeCount))}>Принять</Button>
      <Button variant="secondary" loading={busy === 'reject'} disabled={busy !== ''} onClick={() => setRejecting(true)}>Отклонить</Button>
      <Button variant="secondary" disabled={busy !== ''} onClick={() => { setError(''); setMissing(true) }}>Приехало не всё</Button>
    </div>}
    {/* Передачу решили, пока окно открыто (409), — окна больше нет. */}
    {rejecting && shipment.status === 'sent' && <RejectDialog title="Отклонить передачу" busy={busy === 'reject'} onCancel={() => { if (!busy) setRejecting(false) }}
      onReject={(note) => void decide('reject', () => importerShipmentsApi.reject(shipment.id, note, shipment.codeCount))} />}
    {missingOpen && <MissingBoxesDialog title="Приехало не всё" shipmentId={shipment.id} rows={shipment.items} load={importerShipmentsApi.boxes} busy={busy !== ''} error={error} onClose={() => { setMissing(false); setError('') }}
      onAccept={(rows, note) => void decide('missing', () => importerShipmentsApi.accept(shipment.id, shipment.codeCount, rows, note))} />}
    {error && !missingOpen && <Toast onClose={() => setError('')}>{error}</Toast>}
  </>
}

// Таблица передач: строка целиком выбирает передачу (ссылка в «Отправлена» — для клавиатуры и новой вкладки);
// выбранная при открытии прокручивается в видимую часть списка.
function TransferTable<T extends Transfer>({ list, selected, who, label, hrefOf }: { list: T[]; selected: T | null; who: string; label: (shipment: T) => string; hrefOf: (shipment: T) => string }) {
  const selectedRow = useRef<HTMLTableRowElement>(null)
  useEffect(() => { selectedRow.current?.scrollIntoView?.({ block: 'nearest' }) }, [])
  const open = (shipment: T) => navigate(hrefOf(shipment), { replace: true, search: true })

  return <div className="stk-tr-scroll">
    <table className="stk-tr-table" aria-label="Передачи">
      <colgroup><col className="stk-tr-col-date" /><col className="stk-tr-col-cargo" /><col className="stk-tr-col-codes" /><col /><col className="stk-tr-col-status" /></colgroup>
      <thead><tr>
        <th scope="col">Отправлена</th>
        <th scope="col">{who}</th>
        <th scope="col" className="stk-num">Кодов</th>
        <th scope="col" className="stk-tr-from">Откуда</th>
        <th scope="col">Статус</th>
      </tr></thead>
      <tbody>
        {list.map((shipment) => {
          const on = shipment === selected
          const names = [...new Map(shipment.items.map((item) => [item.fileId, item.fileName])).values()]
          const note = shipment.status === 'rejected' ? reasonText(shipment) : ''
          const decided = dateTimeText(shipment.decidedAt)
          return <tr key={shipment.id} ref={on ? selectedRow : undefined} className={on ? 'stk-on' : undefined} aria-current={on ? 'true' : undefined}
            onClick={(event) => { if (!(event.target as Element).closest('a')) open(shipment) }}>
            <th scope="row">
              <Link className="stk-link" href={hrefOf(shipment)} onClick={(event) => { if (plainClick(event)) { event.preventDefault(); open(shipment) } }}>{dateTimeText(shipment.createdAt)}</Link>
            </th>
            <td><span className="stk-tr-cargo" title={label(shipment)}>{label(shipment)}</span></td>
            <td className="stk-num stk-tr-codes">{formatRuNumber(shipment.codeCount)}</td>
            <td className="stk-tr-from">
              {names.length === 1 ? <span className="stk-tr-cut" title={names[0]}>{names[0]}</span>
                : names.length > 1 && <span className="stk-tr-cut">{filesText(names.length)}</span>}
              {note ? <span className="stk-tr-cut stk-tr-note" title={note}>{note}</span>
                : names.length > 1 && <span className="stk-tr-cut stk-tr-sub" title={names.join('; ')}>{names.join('; ')}</span>}
            </td>
            <td>
              <ShipmentBadge status={shipment.status} items={shipment.items} />
              {decided && <span className="stk-tr-decided">{decided}</span>}
            </td>
          </tr>
        })}
      </tbody>
    </table>
  </div>
}

// Позиции по файлам в порядке позиций; одинаковые товары не объединяются.
function byFiles(items: ShipmentItem[]) {
  const files = new Map<number, { name: string; items: { item: ShipmentItem; index: number }[] }>()
  items.forEach((item, index) => {
    const file = files.get(item.fileId) ?? { name: item.fileName, items: [] }
    file.items.push({ item, index })
    files.set(item.fileId, file)
  })
  return [...files.entries()]
}

// Что не так с позицией передачи, решённой не целиком: приехало не всё или строку отклонили; отклонена вся передача — причина сверху.
function itemNote(item: ShipmentItem, shipment: Transfer) {
  const state = itemState(item, shipment)
  if (shipment.status === 'rejected' || state.status !== 'rejected') return missingText(item)
  const note = state.note.trim()
  return `Отклонено${!note ? '' : state.bySystem ? `. Отклонила система: ${note}` : `. Причина: «${note}»`}`
}

// Подробности: label — другая сторона, children — что сказать и что можно сделать (у каждой стороны своё).
function TransferDetails({ shipment, label, children }: { shipment: Transfer; label: string; children: ReactNode }) {
  const decided = shipment.status === 'sent' ? '' : dateTimeText(shipment.decidedAt)
  const changed = dateTimeText(shipment.changedAt ?? null)
  const note = shipment.status === 'rejected' ? shipment.note.trim() : ''
  return <section className="card stk-tr-detail" aria-label="Передача" tabIndex={0}>
    <ShipmentBadge status={shipment.status} items={shipment.items} />
    <h2 className="stk-tr-title">{codesText(shipment.codeCount)}, {label}</h2>
    <ol className="stk-tr-time">
      <li><span className="stk-tr-mark"><span className="stk-tr-dot" />{(changed || decided) && <span className="stk-tr-line" />}</span><span><b>Отправлена</b> {dateTimeText(shipment.createdAt)}</span></li>
      {changed && <li><span className="stk-tr-mark"><span className="stk-tr-dot" />{decided && <span className="stk-tr-line" />}</span><span><b>Изменена</b> {changed}</span></li>}
      {decided && <li><span className="stk-tr-mark"><span className={`stk-tr-dot ${shipment.status}`} /></span><span><b>{shipment.status === 'rejected' ? 'Отклонена' : 'Принята'}</b> {decided}</span></li>}
    </ol>
    {note && <div className="stk-tr-reason"><p className="stk-tr-reason-title">Причина отказа</p><p>{note}</p></div>}
    {children}
    <div className="stk-tr-items">
      <h3>Состав</h3>
      {byFiles(shipment.items).map(([fileId, file]) => <div key={fileId} className="stk-tr-file">
        <p className="stk-tr-file-name" title={file.name}>{file.name}</p>
        <table className="stk-tr-item-table" aria-label={`Состав: ${file.name}`}>
          <colgroup><col /><col className="stk-tr-col-sizes" /><col className="stk-tr-col-count" /></colgroup>
          <thead><tr><th scope="col">Товар</th><th scope="col">Размеры</th><th scope="col" className="stk-num">Кодов</th></tr></thead>
          <tbody>
            {file.items.map(({ item, index }) => {
              const remark = itemNote(item, shipment)
              return <tr key={index}>
              <th scope="row">
                <span className="stk-item-name" title={item.name}>{item.name}</span>
                {item.article && <span className="stk-item-article" title={item.article}>{item.article}</span>}
                {remark && <p className="stk-tr-note">{remark}</p>}
              </th>
              <td className="stk-tr-sizes">{item.sizes}</td>
              <td className="stk-num stk-tr-codes">{itemCountText(item)}</td>
            </tr>})}
          </tbody>
        </table>
      </div>)}
    </div>
  </section>
}

// Загрузка: заготовка той же раскладки; для диктора — «Загружаем передачи…».
function TransfersSkeleton() {
  return <div className="stk-tr-skeleton" aria-busy="true">
    <p className="sr-only" role="status">Загружаем передачи…</p>
    <span className="stk-skel seg" aria-hidden="true" />
    <div className="stk-tr-layout" aria-hidden="true">
      <div className="card stk-tr-list">
        <table className="stk-tr-table">
          <colgroup><col className="stk-tr-col-date" /><col className="stk-tr-col-cargo" /><col className="stk-tr-col-codes" /><col /><col className="stk-tr-col-status" /></colgroup>
          <thead><tr>{[0, 1, 2, 3, 4].map((cell) => <th key={cell} />)}</tr></thead>
          <tbody>{Array.from({ length: 6 }, (_, index) => <tr key={index}>
            <th><span className="stk-skel date" /></th>
            <td><span className="stk-skel cargo" /></td>
            <td><span className="stk-skel num" /></td>
            <td className="stk-tr-from"><span className="stk-skel file" /></td>
            <td><span className="stk-skel badge" /></td>
          </tr>)}</tbody>
        </table>
      </div>
      <div className="card stk-tr-detail">
        <span className="stk-skel badge" />
        <span className="stk-skel title" />
        <span className="stk-skel file" />
        <span className="stk-skel file" />
      </div>
    </div>
  </div>
}
