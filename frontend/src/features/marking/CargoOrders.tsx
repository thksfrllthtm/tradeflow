import { Fragment, useEffect, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button, IconButton } from '@/shared/components/Button/Button'
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, RestoreIcon, TruckIcon } from '@/shared/components/icons'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Toast } from '@/shared/components/Toast/Toast'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { Link } from '@/shared/router/Link'
import { navigate, pageOf, pageParam, paths, useQueryParams } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { AcceptBillDialog } from './AcceptBillDialog'
import { importerShipmentsApi } from './importerShipmentsApi'
import { markingApi } from './markingApi'
import { CARGO_STAGE_TITLES, CargoOrder, CargoPlace, cargoAction, cargoGroupPage, cargoGroups, cargoMatches, cargoOrders, cargoPath, cargoRows, cargoStageDetails, cargoStages, cargoStep, cargoStrip, daysText } from './markingList'
import { PAGE_SIZE, Pager, Stages, createdText, stageTitle } from './MarkingListPage'
import { SendDialog } from './SendDialog'
import { Shipment, shipmentsApi } from './shipmentsApi'
import { rowsText } from './stock/stockModel'
import '@/shared/styles/list-page.css'
import './MarkingListPage.css'
import './MarkingPage.css'

// Группы, свёрнутые при открытии страницы: от логиста там ничего не ждут.
const CLOSED: CargoPlace[] = ['client', 'rejected']
const COLUMNS = 12
// Этапы заказа без файла (все строки отклонены).
const NO_STAGES = { accepted: 0, acceptedPart: 0, importer: 0, importerPart: 0, circulated: 0, circulatedPart: 0, handed: 0, handedPart: 0 }

const loadOrders = () => Promise.all([markingApi.files(), shipmentsApi.shipments(), importerShipmentsApi.stock()])
  .then(([files, shipments, stock]) => cargoOrders(files, shipments, stock))

// Накладные заказа — заголовок строки: «№ 90, № 88»; больше трёх — первые три «и ещё N», все — подсказкой; label — для
// подписей кнопок. Накладных нет — только если заказы и накладные (разные запросы, loadOrders) разошлись на миг.
function billsText({ bills }: CargoOrder): { text: string; label: string; tip?: string } {
  if (bills.length === 0) return { text: 'Без накладной', label: 'без накладной' }
  const numbers = bills.map((bill) => `№\u00A0${bill.id}`)
  const all = numbers.join(', '), more = numbers.length > 3
  const text = more ? `${numbers.slice(0, 3).join(', ')} и ещё ${numbers.length - 3}` : all
  return { text, label: `${numbers.length > 1 ? 'накладные' : 'накладная'} ${text}`, tip: more ? all : undefined }
}

// «Маркировки» логиста: полоса «Где товар» (сколько кодов в каждом месте) и заказы группами по этим местам. Строка — один
// заказ с одной кнопкой следующего действия — «Принять» (AcceptBillDialog) или «Отправить» импортёру (SendDialog);
// уголок слева раскрывает его путь и строки.
export function CargoOrders({ user, onLogout }: { user: User; onLogout: () => void }) {
  // null — ещё не пришли.
  const [orders, setOrders] = useState<CargoOrder[] | null>(null)
  const [loadError, setLoadError] = useState('')
  // Место (?place= — сегмент полосы; пусто — все), поиск (?q=) и страница (?page=) — в адресе: переживают обновление страницы.
  const [params, setParams] = useQueryParams()
  const query = params.get('q') ?? ''
  // Свёрнутые группы и раскрытые заказы (fileId).
  const [closed, setClosed] = useState<ReadonlySet<CargoPlace>>(() => new Set(CLOSED))
  const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set())
  // Заказ, накладные которого принимают (0 — нет), и заказ, который отправляют (строки — на момент открытия окна).
  const [accepting, setAccepting] = useState(0)
  const [sending, setSending] = useState<Pick<CargoOrder, 'fileId' | 'toSend' | 'file'> | null>(null)
  // fileId — принята накладная этого заказа: ждущих больше нет — тост предлагает отправить его импортёру.
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'error'; fileId?: number } | null>(null)

  // Показывается ответ только последнего запроса; прежний список, пока идёт новый, остаётся.
  const request = useRef(0)
  function load() {
    const current = ++request.current
    setLoadError('')
    return loadOrders().then((next) => { if (current === request.current) setOrders(next) }, (reason) => { if (current === request.current) setLoadError(errorMessage(reason)) })
  }
  useEffect(() => {
    void load()
    return () => { request.current++ }
  }, [])

  function openAccept(fileId: number) { setToast(null); setAccepting(fileId) }
  function openSend({ fileId, toSend, file }: CargoOrder) { setToast(null); setSending({ fileId, toSend, file }) }

  async function decided(bill: Shipment, result: 'accepted' | 'rejected') {
    await load()
    setToast({ text: `Накладная № ${bill.id} ${result === 'accepted' ? 'принята' : 'отклонена'}`, tone: 'ok', fileId: result === 'accepted' ? accepting : undefined })
  }
  async function sent() {
    setSending(null)
    await load()
    setToast({ text: 'Отправлено импортёру', tone: 'ok' })
  }

  const all = orders ?? []
  const now = new Date()
  const strip = cargoStrip(all, now)
  const place = strip.find((one) => one.place === params.get('place'))?.place
  // Место — заказы с кодами в нём (как считает полоса), а не одна группа: заказ со склада, ждущий приёмки остальных строк, тоже здесь.
  const visible = all.filter((order) => (!place || order.at[place] > 0) && cargoMatches(order, query))
  // Выбрано место или идёт поиск — группы раскрыты все: найденное не должно прятаться в свёрнутой.
  const allOpen = place !== undefined || query.trim() !== ''
  const list = cargoGroups(visible, allOpen ? new Set() : closed, pageOf(params), PAGE_SIZE)
  // Заголовок группы после щелчка остаётся перед глазами: открывается страница, где он теперь стоит.
  function toggleGroup(group: CargoPlace) {
    const next = toggled(closed, group)
    setClosed(next)
    setParams({ page: pageParam(cargoGroupPage(visible, next, group, PAGE_SIZE)) })
  }
  const next = all.find((order) => order.fileId === toast?.fileId && order.waiting === 0 && order.toSend.length > 0)

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="marking" onLogout={onLogout} />
    <section className="directory-page mkl-page">
      <PageHead title="Маркировки" actions={orders && <SearchField className="mkl-head-search" value={query} onChange={(value) => setParams({ q: value, page: '' })} label="Поиск заказов" placeholder="Клиент, накладная или коробка" />} />
      {loadError && <Alert action={<Button variant="secondary" size="sm" icon={<RestoreIcon size={14} />} onClick={() => void load()}>Повторить</Button>}>{loadError}</Alert>}
      {!orders ? !loadError && <p className="loading-text">Загружаем…</p>
        : <section className="card mkl-card" aria-label="Заказы">
          <div className="mkl-places" role="group" aria-label="Где товар">
            {strip.map((one, index) => <button key={one.place} type="button" className={one.mine ? 'mkl-place mine' : 'mkl-place'} aria-pressed={one.place === place}
              onClick={() => setParams({ place: one.place === place ? '' : one.place, page: '' })}>
              <span className="mkl-place-text">
                <span className="mkl-place-title">{one.title}</span>
                <span className="mkl-place-codes"><b>{formatRuNumber(one.codes)}</b> {one.unit}</span>
                <span className={one.tone ? `mkl-place-sub ${one.tone}` : 'mkl-place-sub'}>{one.sub}</span>
              </span>
              {index < strip.length - 1 && <ChevronRightIcon />}
            </button>)}
          </div>
          <div className="dir-table-wrap">
            <table className={`sheet dir-table tall mkl-table mkl-bills${list.groups.some((group) => group.orders.some(cargoAction)) ? ' mkl-bills-pin' : ''} mkl-cargo`}>
              <thead><tr>
                <th className="mkl-open-col" aria-label="Строки заказа" />
                <th className="mkl-num-col">№</th>
                <th className="mkl-client-col">Клиент</th>
                <th className="mkl-file-col">Накладная</th>
                <th className="mkl-codes-col">Кодов</th>
                <th className="mkl-importer-col">Импортёр</th>
                {CARGO_STAGE_TITLES.map((title) => <th key={title} className="mkl-stage-col">{stageTitle(title)}</th>)}
                <th className="mkl-step-col">На этом шаге</th>
                <th className="mkl-accept-col" aria-label="Действие" />
              </tr></thead>
              <tbody>
                {list.total === 0 ? <EmptyRow colSpan={COLUMNS}>{all.length === 0 ? 'Передач от клиентов пока нет' : query.trim() ? undefined : 'Здесь заказов нет'}</EmptyRow>
                  : list.groups.map((group) => <Fragment key={group.place}>
                    <tr className="mkl-group"><td colSpan={COLUMNS}>
                      {/* Группы раскрыты поиском или выбранным местом — сворачивать нечего: кнопка — просто заголовок. */}
                      <button type="button" aria-expanded={group.open} disabled={allOpen} onClick={() => toggleGroup(group.place)}>
                        {!allOpen && (group.open ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />)}{group.title}
                      </button>
                      <span className={group.place === 'take' || group.place === 'stock' ? 'count warn' : 'count'}>{group.count}</span>
                    </td></tr>
                    {group.orders.map((order, index) => {
                      // Заказ, где отклонено всё, сервер логисту не открывает — вместо него подробности накладной.
                      const href = order.file ? paths.marking(order.fileId) : paths.acceptance({ id: order.bills[0].id })
                      const bills = billsText(order)
                      const stages = { ...NO_STAGES, ...order.file, rows: order.rows }
                      const step = cargoStep(order, now)
                      const action = cargoAction(order)
                      const open = opened.has(order.fileId)
                      return <Fragment key={order.fileId}>
                        <tr onClick={() => navigate(href)}>
                          {/* Щелчок по уголку, кнопке действия и рядом с ними не открывает заказ. */}
                          <td className="mkl-open-col" onClick={(event) => event.stopPropagation()}>
                            <IconButton size="sm" tone="ghost" label={`Строки заказа: ${bills.label}`} aria-expanded={open} onClick={() => setOpened(toggled(opened, order.fileId))}>
                              {open ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
                            </IconButton>
                          </td>
                          <td className="mkl-num-col">{group.from + index}</td>
                          <td className="mkl-client-col">{order.client ? <span className="mkl-client">{order.client}</span> : <span className="dir-none">—</span>}</td>
                          <td className="mkl-file-col">
                            <Link className="mkl-name" href={href} data-tip={bills.tip} onClick={(event) => event.stopPropagation()}>{bills.text}</Link>
                            {order.senders.length > 0 && <span className="mkl-sub">от {order.senders.join(', ')}</span>}
                            <span className="mkl-sub">{rowsText(order.rows)} · {createdText(order.createdAt, now)}</span>
                          </td>
                          <td className="mkl-codes-col">{formatRuNumber(order.codes)}</td>
                          <td className="mkl-importer-col">{order.importers.length > 0 ? <span className="mkl-client">{order.importers.join(', ')}</span> : <span className="dir-none">—</span>}</td>
                          <Stages stages={cargoStages(stages)} details={cargoStageDetails(stages)} mine={action === 'take' ? [0] : action === 'send' ? [1] : undefined} />
                          <td className="mkl-step-col">
                            {step.days !== null && <b className={step.slow ? 'mkl-days slow' : 'mkl-days'}>{daysText(step.days)}</b>}
                            <span className={step.tone ? `mkl-step-note ${step.tone}` : 'mkl-step-note'}>{step.note}</span>
                          </td>
                          <td className="mkl-accept-col" onClick={(event) => event.stopPropagation()}>
                            {action === 'take' && <Button variant="secondary" size="sm" className="mkl-act" icon={<CheckIcon size={14} />} aria-label={`Принять заказ: ${bills.label}`} onClick={() => openAccept(order.fileId)}>Принять</Button>}
                            {action === 'send' && <Button variant="secondary" size="sm" className="mkl-act" icon={<TruckIcon size={14} />} aria-label={`Отправить заказ: ${bills.label}`} onClick={() => openSend(order)}>Отправить</Button>}
                          </td>
                        </tr>
                        {open && <tr className="mkl-details"><td colSpan={COLUMNS}><OrderDetails order={order} href={href} label={bills.label} now={now} /></td></tr>}
                      </Fragment>
                    })}
                  </Fragment>)}
              </tbody>
            </table>
          </div>
          <div className="mkl-foot">
            <span className="mkl-shown">Показано <b>{list.shown}</b> из {list.total}</span>
            <Pager page={list.page} pages={list.pages} onPage={(next) => setParams({ page: pageParam(next) })} />
          </div>
        </section>}
    </section>
    {accepting !== 0 && <AcceptBillDialog key={accepting} bills={all.find((order) => order.fileId === accepting)?.bills ?? []} onDone={decided} onChanged={load}
      onClose={(error) => { setAccepting(0); if (error) setToast({ text: error, tone: 'error' }) }} />}
    {sending && <SendDialog fileId={sending.fileId} items={sending.toSend} toImporter importerId={sending.file?.importerId}
      onClose={() => setSending(null)} onSent={() => void sent()} onStale={() => void load()} />}
    {toast && <Toast tone={toast.tone} onClose={() => setToast(null)} action={next && { label: 'Отправить импортёру', onClick: () => openSend(next) }}>{toast.text}</Toast>}
  </main>
}

// Набор без значения, если оно в нём было, иначе — с ним.
function toggled<T>(set: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(set)
  if (!next.delete(value)) next.add(value)
  return next
}

// Раскрытый заказ: его путь и строки — где коды каждой сейчас и с какого числа.
function OrderDetails({ order, href, label, now }: { order: CargoOrder; href: string; label: string; now: Date }) {
  return <>
    <div className="mkl-path">
      <b>Путь заказа</b>
      <ol aria-label="Путь заказа">
        {cargoPath(order).map((step, index) => <li key={step.label}>
          {index > 0 && <ChevronRightIcon size={12} />}
          <span className={step.tone ? `chip ${step.tone}` : 'chip'}>{step.label}{step.at && <time dateTime={step.at}>{createdText(step.at, now)}</time>}</span>
        </li>)}
      </ol>
      <Link href={href}>Открыть заказ</Link>
    </div>
    <div className="mkl-lines">
      <table aria-label={`Строки заказа: ${label}`}>
        <thead><tr>
          <th className="mkl-line-num">№</th>
          <th className="mkl-line-article">Артикул</th>
          <th>Товар</th>
          <th className="mkl-line-box">Коробка</th>
          <th className="mkl-line-codes">Кодов</th>
          <th className="mkl-line-where">Где сейчас</th>
          <th className="mkl-line-since">С какого числа</th>
        </tr></thead>
        <tbody>
          {cargoRows(order).map((row, index) => <tr key={row.sourceRow}>
            <td className="mkl-line-num">{index + 1}</td>
            <td className="mkl-line-article">{row.article || <span className="dir-none">—</span>}</td>
            <td>{row.name || <span className="dir-none">—</span>}{row.sizes && <span className="mkl-sub">{row.sizes}</span>}</td>
            <td className="mkl-line-box">{row.boxCode || <span className="dir-none">—</span>}</td>
            <td className="mkl-line-codes">{formatRuNumber(row.codes)}</td>
            <td className="mkl-line-where">
              {row.parts.length === 0 ? <span className="dir-none">—</span> : row.parts.map((part) => <div key={part.label}>
                <span className={`badge ${part.tone}`}>{part.label}{row.parts.length > 1 && `: ${formatRuNumber(part.count)}`}</span>
                {part.note && <span className={part.tone === 'error' ? 'mkl-step-note error' : 'mkl-step-note'}>{part.note}</span>}
              </div>)}
            </td>
            <td className="mkl-line-since">{row.since ? createdText(row.since, now) : <span className="dir-none">—</span>}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
  </>
}
