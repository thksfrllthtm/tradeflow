import { MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button } from '@/shared/components/Button/Button'
import { ArrowLeftIcon } from '@/shared/components/icons'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { Link } from '@/shared/router/Link'
import { navigate, paths, useSearch } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { Shipment, ShipmentItem, ShipmentStatus, StockRow, shipmentsApi } from '../shipmentsApi'
import { ShipmentBadge } from './ShipmentBadge'
import { RejectedNotice, cargoLabel, codesText, dateTimeText, filesText, rejectedState } from './stockModel'
import { stockSelection } from './stockSelection'
import '@/shared/styles/list-page.css'
import './Stock.css'

type Data = { shipments: Shipment[]; rows: StockRow[] }
type Filter = 'all' | ShipmentStatus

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

const addressOf = (id: number | null, filter: Filter) =>
  paths.markingStockTransfers({ id: id ?? undefined, status: filter === 'all' ? undefined : filter })

// Обычный клик без клавиш — переход внутри страницы; Ctrl/⌘ и средняя кнопка — новая вкладка, как у ссылки.
const plainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey

// «Передачи» клиента: фильтр по статусу, слева все передачи таблицей, справа — выбранная: путь во времени, причина
// отказа, что можно сделать и состав по файлам. Фильтр и выбор — в адресе (replace: «Назад» уводит туда, откуда
// пришли); передача из адреса, которой нет в списке клиента, — «Передача не найдена».
export function TransfersPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [data, setData] = useState<Data | null>(null)
  const [failed, setFailed] = useState(false)
  const request = useRef(0)
  const allRef = useRef<HTMLButtonElement>(null)
  const { id, filter: asked } = readAddress(useSearch())

  const load = useCallback(() => {
    const current = ++request.current
    setFailed(false)
    setData(null)
    Promise.all([shipmentsApi.shipments(), shipmentsApi.stock()])
      .then(([shipments, rows]) => { if (current === request.current) setData({ shipments, rows }) })
      .catch(() => { if (current === request.current) setFailed(true) })
  }, [])
  useEffect(() => {
    load()
    return () => { request.current++ }
  }, [load])

  const shipments = useMemo(() => data?.shipments ?? [], [data])
  const pending = useMemo(() => new Map(rejectedState(shipments, data?.rows ?? []).pending.map((notice) => [notice.shipment.id, notice])), [shipments, data])
  const found = id === null ? undefined : shipments.find((shipment) => shipment.id === id)
  // Передача из адреса важнее фильтра: не подходит под него — показаны все.
  const filter: Filter = found && asked !== 'all' && found.status !== asked ? 'all' : asked
  const list = filter === 'all' ? shipments : shipments.filter((shipment) => shipment.status === filter)
  const selected = id !== null ? found ?? null : list[0] ?? null

  useEffect(() => { if (filter !== asked) navigate(addressOf(id, filter), { replace: true, search: true }) }, [filter, asked, id])

  function choose(next: Filter) {
    const keep = found && (next === 'all' || found.status === next)
    navigate(addressOf(keep ? found.id : null, next), { replace: true, search: true })
  }

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="markingStock" onLogout={onLogout} />
    <section className="directory-page stk-page stk-tr-page">
      <header className="stk-tr-head">
        <Link className="stk-back" href={paths.markingStock}><ArrowLeftIcon size={14} />Склад</Link>
        <h1>Передачи</h1>
      </header>
      {failed ? <Alert action={<Button variant="secondary" size="sm" onClick={load}>Повторить</Button>}>Не удалось загрузить передачи</Alert>
        : !data ? <TransfersSkeleton />
        : shipments.length === 0 ? <section className="card stk-empty">
          <h2>Передач ещё не было</h2>
          <p>Отправьте коды карго, и здесь появится ответ: принято или отклонено.</p>
          <Link className="secondary stk-button-link" href={paths.markingStock}>Открыть «Склад»</Link>
        </section>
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
                : <TransferTable list={list} selected={selected} hrefOf={(shipment) => addressOf(shipment.id, filter)} />}
            </section>
            {/* Передачи из адреса нет — сказать об этом, даже если фильтр пуст; пустой фильтр без ?id= — справа ничего. */}
            {selected ? <TransferDetails key={selected.id} shipment={selected} notice={pending.get(selected.id)} />
              : id !== null && <section className="card stk-tr-detail" aria-label="Передача">
                <h2 className="stk-tr-title">Передача не найдена</h2>
                <p className="stk-tr-text">Её нет среди ваших передач. Выберите передачу из списка.</p>
              </section>}
          </div>
        </>}
    </section>
  </main>
}

// Таблица передач: строка целиком выбирает передачу (ссылка в «Отправлена» — для клавиатуры и новой вкладки);
// выбранная при открытии прокручивается в видимую часть списка.
function TransferTable({ list, selected, hrefOf }: { list: Shipment[]; selected: Shipment | null; hrefOf: (shipment: Shipment) => string }) {
  const selectedRow = useRef<HTMLTableRowElement>(null)
  useEffect(() => { selectedRow.current?.scrollIntoView?.({ block: 'nearest' }) }, [])
  const open = (shipment: Shipment) => navigate(hrefOf(shipment), { replace: true, search: true })

  return <div className="stk-tr-scroll">
    <table className="stk-tr-table" aria-label="Передачи">
      <colgroup><col className="stk-tr-col-date" /><col className="stk-tr-col-cargo" /><col className="stk-tr-col-codes" /><col /><col className="stk-tr-col-status" /></colgroup>
      <thead><tr>
        <th scope="col">Отправлена</th>
        <th scope="col">Карго</th>
        <th scope="col" className="stk-num">Кодов</th>
        <th scope="col" className="stk-tr-from">Откуда</th>
        <th scope="col">Статус</th>
      </tr></thead>
      <tbody>
        {list.map((shipment) => {
          const on = shipment === selected
          const names = [...new Map(shipment.items.map((item) => [item.fileId, item.fileName])).values()]
          const note = shipment.status === 'rejected' && shipment.note.trim() ? `«${shipment.note}»` : ''
          const decided = dateTimeText(shipment.decidedAt)
          return <tr key={shipment.id} ref={on ? selectedRow : undefined} className={on ? 'stk-on' : undefined} aria-current={on ? 'true' : undefined}
            onClick={(event) => { if (!(event.target as Element).closest('a')) open(shipment) }}>
            <th scope="row">
              <Link className="stk-link" href={hrefOf(shipment)} onClick={(event) => { if (plainClick(event)) { event.preventDefault(); open(shipment) } }}>{dateTimeText(shipment.createdAt)}</Link>
            </th>
            <td><span className="stk-tr-cargo" title={cargoLabel(shipment)}>{cargoLabel(shipment)}</span></td>
            <td className="stk-num stk-tr-codes">{formatRuNumber(shipment.codeCount)}</td>
            <td className="stk-tr-from">
              {names.length === 1 ? <span className="stk-tr-cut" title={names[0]}>{names[0]}</span>
                : names.length > 1 && <span className="stk-tr-cut">{filesText(names.length)}</span>}
              {note ? <span className="stk-tr-cut stk-tr-note" title={note}>{note}</span>
                : names.length > 1 && <span className="stk-tr-cut stk-tr-sub" title={names.join('; ')}>{names.join('; ')}</span>}
            </td>
            <td>
              <ShipmentBadge status={shipment.status} />
              {decided && <span className="stk-tr-decided">{decided}</span>}
            </td>
          </tr>
        })}
      </tbody>
    </table>
  </div>
}

// Что сказать о передаче и можно ли отправить её снова.
function detailText(shipment: Shipment, notice: RejectedNotice | undefined) {
  if (shipment.status === 'sent') return 'Карго примет или отклонит передачу. Отменить её нельзя.'
  if (shipment.status === 'accepted') return 'Коды у карго.'
  if (!notice) return 'Коды этой передачи уже отправлены снова или их больше нет на складе.'
  const other = shipment.rejectedBySystem || shipment.cargoDeleted
  const text = other ? 'Коды вернулись на склад, их можно отправить другому карго.' : 'Коды вернулись на склад, их можно отправить снова этому или другому карго.'
  if (notice.codes >= shipment.codeCount) return text
  const left = `Сейчас на складе ${formatRuNumber(notice.codes)} из ${formatRuNumber(shipment.codeCount)} ${plural(shipment.codeCount, 'кода', 'кодов', 'кодов')} этой передачи`
  return `${text} ${left} — снова ${plural(notice.codes, 'уйдёт только он', 'уйдут только они', 'уйдут только они')}.`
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

function TransferDetails({ shipment, notice }: { shipment: Shipment; notice: RejectedNotice | undefined }) {
  const decided = shipment.status === 'sent' ? '' : dateTimeText(shipment.decidedAt)
  const note = shipment.status === 'rejected' ? shipment.note.trim() : ''
  return <section className="card stk-tr-detail" aria-label="Передача" tabIndex={0}>
    <ShipmentBadge status={shipment.status} />
    <h2 className="stk-tr-title">{codesText(shipment.codeCount)}, {cargoLabel(shipment)}</h2>
    <ol className="stk-tr-time">
      <li><span className="stk-tr-mark"><span className="stk-tr-dot" />{decided && <span className="stk-tr-line" />}</span><span><b>Отправлена</b> {dateTimeText(shipment.createdAt)}</span></li>
      {decided && <li><span className="stk-tr-mark"><span className={`stk-tr-dot ${shipment.status}`} /></span><span><b>{shipment.status === 'rejected' ? 'Отклонена' : 'Принята'}</b> {decided}</span></li>}
    </ol>
    {note && <div className="stk-tr-reason"><p className="stk-tr-reason-title">Причина отказа</p><p>{note}</p></div>}
    <p className="stk-tr-text">{detailText(shipment, notice)}</p>
    {notice && <Button onClick={() => { stockSelection.add(notice.items); navigate(paths.markingStock) }}>Отправить снова</Button>}
    <div className="stk-tr-items">
      <h3>Состав</h3>
      {byFiles(shipment.items).map(([fileId, file]) => <div key={fileId} className="stk-tr-file">
        <p className="stk-tr-file-name" title={file.name}>{file.name}</p>
        <table className="stk-tr-item-table" aria-label={`Состав: ${file.name}`}>
          <colgroup><col /><col className="stk-tr-col-sizes" /><col className="stk-tr-col-count" /></colgroup>
          <thead><tr><th scope="col">Товар</th><th scope="col">Размеры</th><th scope="col" className="stk-num">Кодов</th></tr></thead>
          <tbody>
            {file.items.map(({ item, index }) => <tr key={index}>
              <th scope="row">
                <span className="stk-item-name" title={item.name}>{item.name}</span>
                {item.article && <span className="stk-item-article" title={item.article}>{item.article}</span>}
              </th>
              <td><span className="stk-tr-cut" title={item.sizes}>{item.sizes}</span></td>
              <td className="stk-num stk-tr-codes">{formatRuNumber(item.count)}</td>
            </tr>)}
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
