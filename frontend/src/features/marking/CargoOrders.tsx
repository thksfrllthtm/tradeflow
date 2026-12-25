import { useEffect, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button } from '@/shared/components/Button/Button'
import { CheckIcon, RestoreIcon, TruckIcon } from '@/shared/components/icons'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { Toast } from '@/shared/components/Toast/Toast'
import { errorMessage } from '@/shared/lib/errorMessage'
import { Link } from '@/shared/router/Link'
import { navigate, pageOf, pageParam, paths, useQueryParams } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { AcceptBillDialog } from './AcceptBillDialog'
import { importerShipmentsApi } from './importerShipmentsApi'
import { markingApi } from './markingApi'
import { CARGO_STAGE_TITLES, CargoOrder, CargoTab, cargoAction, cargoMatches, cargoOrders, cargoStageDetails, cargoStages, cargoState, inCargoTab } from './markingList'
import { PAGE_SIZE, Pager, Stages, createdText, stageTitle } from './MarkingListPage'
import { SendDialog } from './SendDialog'
import { Shipment, shipmentsApi } from './shipmentsApi'
import { rowsText } from './stock/stockModel'
import '@/shared/styles/list-page.css'
import './MarkingListPage.css'
import './MarkingPage.css'

const TABS: { value: CargoTab; label: string; warn?: true }[] = [
  { value: 'take', label: 'Принять', warn: true }, { value: 'send', label: 'Отправить импортёру', warn: true },
  { value: 'gone', label: 'Отправлено' }, { value: 'rejected', label: 'Отклонено' }, { value: 'all', label: 'Все' },
]
// Пустая вкладка, когда заказы есть.
const EMPTY: Partial<Record<CargoTab, string>> = {
  take: 'Всё, что приехало, уже принято', send: 'Нет заказов, готовых к отправке',
  gone: 'Импортёру пока ничего не отправляли', rejected: 'Отклонённых накладных нет',
}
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

// «Маркировки» логиста: одна строка — один заказ с одной кнопкой следующего действия — «Принять» (AcceptBillDialog) или
// «Отправить» импортёру (SendDialog).
export function CargoOrders({ user, onLogout }: { user: User; onLogout: () => void }) {
  // null — ещё не пришли.
  const [orders, setOrders] = useState<CargoOrder[] | null>(null)
  const [loadError, setLoadError] = useState('')
  // Вкладка (?tab=), поиск (?q=) и страница (?page=) — в адресе: переживают обновление страницы. Вкладки в адресе нет
  // (её ещё не выбирали) — та, что подобрана при первой загрузке (auto).
  const [params, setParams] = useQueryParams()
  const [auto, setAuto] = useState<CargoTab>('all')
  const tab = TABS.find(({ value }) => value === params.get('tab'))?.value ?? auto
  const query = params.get('q') ?? ''
  const page = pageOf(params)
  // Заказ, накладные которого принимают (0 — нет), и заказ, который отправляют (строки — на момент открытия окна).
  const [accepting, setAccepting] = useState(0)
  const [sending, setSending] = useState<Pick<CargoOrder, 'fileId' | 'toSend' | 'file'> | null>(null)
  // fileId — принята накладная этого заказа: ждущих больше нет — тост предлагает отправить его импортёру.
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'error'; fileId?: number } | null>(null)

  // Показывается ответ только последнего запроса; прежний список, пока идёт новый, остаётся.
  const request = useRef(0)
  const opened = useRef(false)
  function load() {
    const current = ++request.current
    setLoadError('')
    return loadOrders().then((next) => {
      if (current !== request.current) return
      setOrders(next)
      // Вкладка подбирается один раз — при первой загрузке: первая, где есть что делать.
      if (!opened.current) setAuto((['take', 'send'] as const).find((value) => next.some((order) => inCargoTab(order, value))) ?? 'all')
      opened.current = true
    }, (reason) => { if (current === request.current) setLoadError(errorMessage(reason)) })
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
  const inTab = all.filter((order) => inCargoTab(order, tab))
  const visible = inTab.filter((order) => cargoMatches(order, query))
  const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  // Список стал короче — номер страницы мог выйти за край: показываем последнюю.
  const current = Math.min(page, pages)
  const offset = (current - 1) * PAGE_SIZE
  const shown = visible.slice(offset, offset + PAGE_SIZE)
  const now = new Date()
  const next = all.find((order) => order.fileId === toast?.fileId && order.waiting === 0 && order.toSend.length > 0)

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="marking" onLogout={onLogout} />
    <section className="directory-page mkl-page">
      <PageHead title="Маркировки" />
      {loadError && <Alert action={<Button variant="secondary" size="sm" icon={<RestoreIcon size={14} />} onClick={() => void load()}>Повторить</Button>}>{loadError}</Alert>}
      {!orders ? !loadError && <p className="loading-text">Загружаем…</p>
        : <section className="card mkl-card" aria-label="Заказы">
          <div className="mkl-card-head">
            <Segmented role="radiogroup" label="Заказы" className="mkl-bill-tabs" value={tab} onChange={(value) => setParams({ tab: value, page: '' })} options={TABS.map(({ value, label, warn }) => {
              const count = all.filter((order) => inCargoTab(order, value)).length
              return { value, label, count, countTone: warn && count > 0 ? 'warn' : undefined }
            })} />
            <SearchField className="mkl-search" value={query} onChange={(value) => setParams({ q: value, page: '' })} label="Поиск заказов" placeholder="Клиент, накладная или коробка" />
          </div>
          <div className="dir-table-wrap">
            <table className={`sheet dir-table tall mkl-table mkl-bills${shown.some((order) => cargoAction(order, tab)) ? ' mkl-bills-pin' : ''} mkl-cargo`}>
              <thead><tr>
                <th className="mkl-num-col">№</th>
                <th className="mkl-client-col">Клиент</th>
                <th className="mkl-file-col">Накладная</th>
                {CARGO_STAGE_TITLES.map((title) => <th key={title} className="mkl-stage-col">{stageTitle(title)}</th>)}
                <th className="mkl-state-col">Статус</th>
                <th className="mkl-accept-col" aria-label="Действие" />
              </tr></thead>
              <tbody>
                {shown.length === 0 ? <EmptyRow colSpan={9}>{all.length === 0 ? 'Передач от клиентов пока нет' : inTab.length === 0 ? EMPTY[tab] : undefined}</EmptyRow>
                  : shown.map((order, index) => {
                    // Заказ, где отклонено всё, сервер логисту не открывает — вместо него подробности накладной.
                    const href = order.file ? paths.marking(order.fileId) : paths.acceptance({ id: order.bills[0].id })
                    const bills = billsText(order)
                    const stages = { ...NO_STAGES, ...order.file, rows: order.rows }
                    const state = cargoState(order, tab)
                    const action = cargoAction(order, tab)
                    return <tr key={order.fileId} onClick={() => navigate(href)}>
                      <td className="mkl-num-col">{offset + index + 1}</td>
                      <td className="mkl-client-col">{order.client ? <span className="mkl-client">{order.client}</span> : <span className="dir-none">—</span>}</td>
                      <td className="mkl-file-col">
                        <Link className="mkl-name" href={href} data-tip={bills.tip} onClick={(event) => event.stopPropagation()}>{bills.text}</Link>
                        {order.senders.length > 0 && <span className="mkl-sub">от {order.senders.join(', ')}</span>}
                        <span className="mkl-sub">{rowsText(order.rows)} · {createdText(order.createdAt, now)}</span>
                      </td>
                      <Stages stages={cargoStages(stages)} details={cargoStageDetails(stages)} mine={action === 'take' ? [0] : action === 'send' ? [1] : undefined} />
                      <td className="mkl-state-col"><span className={`badge ${state.tone}`}>{state.label}</span></td>
                      {/* Щелчок по кнопке и рядом с ней не открывает заказ. */}
                      <td className="mkl-accept-col" onClick={(event) => event.stopPropagation()}>
                        {action === 'take' && <Button size="sm" icon={<CheckIcon size={14} />} aria-label={`Принять заказ: ${bills.label}`} onClick={() => openAccept(order.fileId)}>Принять</Button>}
                        {action === 'send' && <Button size="sm" icon={<TruckIcon size={14} />} aria-label={`Отправить заказ: ${bills.label}`} onClick={() => openSend(order)}>Отправить</Button>}
                      </td>
                    </tr>
                  })}
              </tbody>
            </table>
          </div>
          <div className="mkl-foot">
            <span className="mkl-shown">Показано <b>{shown.length}</b> из {visible.length}</span>
            <Pager page={current} pages={pages} onPage={(next) => setParams({ page: pageParam(next) })} />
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
