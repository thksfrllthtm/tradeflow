import { useEffect, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { Button } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { ProgressBar } from '@/shared/components/ProgressBar/ProgressBar'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { Toast } from '@/shared/components/Toast/Toast'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { Link } from '@/shared/router/Link'
import { navigate, parseRoute, paths, useSearch } from '@/shared/router/router'
import { Role, User } from '@/shared/types/user'
import { BillPage, DecisionSide } from './BillPage'
import { clientShipmentsApi } from './clientShipmentsApi'
import { importerShipmentsApi } from './importerShipmentsApi'
import { PAGE_SIZE, Pager, createdText, percent } from './MarkingListPage'
import { orderMatches } from './markingList'
import { Bill, ShipmentStatus, itemState, shipmentsApi } from './shipmentsApi'
import { ShipmentBadge } from './stock/ShipmentBadge'
import { cargoLabel, codesText, filesText, importerLabel, reasonText, rowsText } from './stock/stockModel'
import '@/shared/styles/list-page.css'
import './MarkingListPage.css'

// who — отправитель накладной: столбец, поиск и подробности.
type SideBill = Bill & { who: string }
type Tab = 'all' | ShipmentStatus

// Адрес: ?status=<sent|accepted|rejected> — вкладка, ?id=<накладная> — её подробности; неверное значение — как без него.
function readAddress(search: string) {
  const query = new URLSearchParams(search)
  const id = /^\d+$/.test(query.get('id') ?? '') ? Number(query.get('id')) : null
  const status = ['sent', 'accepted', 'rejected'].includes(query.get('status') ?? '') ? query.get('status') as ShipmentStatus : undefined
  return { id, status }
}

// Принято кодов: по принятым строкам, без недостачи.
const acceptedCodes = (bill: Bill) => bill.items.reduce((sum, item) => itemState(item, bill).status === 'accepted' ? sum + item.count - (item.missing ?? 0) : sum, 0)

// Чья «Приёмка»: пункт шапки, адрес, отправитель (столбец и «Передач от … пока нет»), загрузка.
// decision — решение по накладной; нет (логист) — решают в «Маркировках» (CargoOrders), здесь только подробности для просмотра.
type Side = {
  section: 'marking' | 'acceptance' | 'importerShipments'
  address: typeof paths.acceptance
  sender: [column: string, genitive: string]
  load: () => Promise<SideBill[]>
  decision?: DecisionSide
}
const SIDES: Partial<Record<Role, Side>> = {
  cargo: {
    section: 'marking', address: paths.acceptance, sender: ['Клиент', 'клиентов'],
    load: () => shipmentsApi.shipments().then((bills) => bills.map((bill) => ({ ...bill, who: bill.clientName }))),
  },
  importer: {
    section: 'importerShipments', address: paths.importerShipments, sender: ['Логистика', 'логистики'],
    load: () => importerShipmentsApi.shipments().then((bills) => bills.map((bill) => ({ ...bill, who: cargoLabel(bill) }))),
    decision: { api: importerShipmentsApi, back: 'логистике' },
  },
  client: {
    section: 'acceptance', address: paths.acceptance, sender: ['Импортёр', 'импортёра'],
    load: () => clientShipmentsApi.shipments().then((bills) => bills.map((bill) => ({ ...bill, who: importerLabel(bill) }))),
    decision: { api: clientShipmentsApi, back: 'импортёру' },
  },
}

// «Приёмка»: накладные импортёру от логистики и клиенту от импортёра — таблица того же вида, что «Маркировки»
// (MarkingListPage). «Принять» принимает всю накладную; решать по частям — в её подробностях (?id=) на этой же странице.
// Логисту — только подробности накладной, без ?id= — его «Маркировки». Другим ролям страница не открывается (App).
export function AcceptancePage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const side = SIDES[user.role]
  const { id } = readAddress(useSearch())
  const toOrders = user.role === 'cargo' && id === null
  useEffect(() => {
    // Адрес уже другой — страницу закрывают, переходить незачем.
    if (toOrders && parseRoute(window.location.pathname)?.page === 'acceptance') navigate(paths.marking(), { replace: true })
  }, [toOrders])
  return side && !toOrders ? <SidePage side={side} user={user} onLogout={onLogout} /> : null
}

function SidePage({ side, user, onLogout }: { side: Side; user: User; onLogout: () => void }) {
  const { address, decision, sender: [column, sender] } = side
  // null — ещё не пришли.
  const [items, setItems] = useState<SideBill[] | null>(null)
  const [loadError, setLoadError] = useState('')
  // Ошибка приёмки или отказа — тостом (на странице накладной её показывает BillPage).
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  // Накладная, которую сейчас принимают из таблицы (0 — нет).
  const [accepting, setAccepting] = useState(0)
  const ask = useConfirm()
  const { id, status } = readAddress(useSearch())
  const tab: Tab = status ?? 'all'

  // Показывается ответ только последнего запроса; прежний список, пока идёт новый, остаётся.
  const request = useRef(0)
  const alive = useRef(true)
  function load() {
    // Страницы уже нет — перечитывать незачем (ответ на решение мог прийти после ухода).
    if (!alive.current) return Promise.resolve()
    const current = ++request.current
    setLoadError('')
    return side.load().then((next) => { if (current === request.current) setItems(next) },
      (reason) => { if (current === request.current) setLoadError(errorMessage(reason)) })
  }
  useEffect(() => {
    alive.current = true
    void load()
    return () => { alive.current = false; request.current++ }
  }, [])
  // Открыли другую накладную или вернулись в список — прежняя ошибка уже не к месту.
  useEffect(() => { setError('') }, [id])

  async function accept(bill: Bill) {
    if (!decision) return
    if (!(await ask({ title: `Принять накладную № ${bill.id}?`, action: 'Принять',
      text: `${rowsText(bill.items.length)}, ${codesText(bill.codeCount)}. Если приехало не всё — откройте накладную.` }))) return
    setAccepting(bill.id); setError('')
    try {
      // Число кодов сервер сверяет со своим: накладную успели изменить или решить — 409.
      await decision.api.accept(bill.id, bill.codeCount)
    } catch (reason) {
      setError(errorMessage(reason))
    }
    await load()
    setAccepting(0)
  }

  const bills = items ?? []
  const count = (value: ShipmentStatus) => bills.filter((bill) => bill.status === value).length
  // Сервер отдаёт новые сверху; ждущие приёмки — первыми.
  const visible = [...bills.filter((bill) => bill.status === 'sent'), ...bills.filter((bill) => bill.status !== 'sent')]
    .filter((bill) => (tab === 'all' || bill.status === tab)
      && orderMatches({ clientName: bill.who, name: [`№ ${bill.id}`, ...bill.items.flatMap((item) => [item.fileName, item.article])].join('\n') }, query))
  const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  // Список стал короче — номер страницы мог выйти за край: показываем последнюю.
  const current = Math.min(page, pages)
  const shown = visible.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)
  const now = new Date()

  const header = <AppHeader user={user} section={side.section} onLogout={onLogout} />
  const failed = loadError && <Alert action={<Button variant="secondary" size="sm" onClick={() => void load()}>Повторить</Button>}>{loadError}</Alert>
  const toast = error && <Toast onClose={() => setError('')}>{error}</Toast>

  if (id !== null && items) {
    const bill = items.find((one) => one.id === id)
    const back = decision ? address({ status }) : paths.marking()
    return <main className="app-shell directory-shell">
      {header}
      {bill ? <BillPage key={id} bill={bill} kind={[column, bill.who].filter(Boolean).join(' · ')} back={back} decision={decision}
        locked={accepting !== 0} reload={load} error={error} setError={setError}>{failed}</BillPage>
        : <section className="directory-page">
          <PageHead title="Накладная не найдена" subtitle="Её нет среди ваших накладных" back={<BackLink href={back} search>{decision ? 'Приёмка' : 'Все заказы'}</BackLink>} />
          {failed}
        </section>}
      {!bill && toast}
    </main>
  }

  return <main className="app-shell directory-shell">
    {header}
    <section className="directory-page mkl-page">
      <PageHead title={decision ? 'Приёмка' : 'Маркировки'} />
      {failed}
      {!items ? !loadError && <p className="loading-text">Загружаем…</p>
        : <section className="card mkl-card" aria-label="Накладные">
          <div className="mkl-card-head">
            <Segmented role="radiogroup" label="Накладные" className="mkl-bill-tabs" value={tab} onChange={(value) => { navigate(address({ status: value === 'all' ? undefined : value }), { replace: true, search: true }); setPage(1) }} options={[
              { value: 'all', label: 'Все', count: bills.length },
              { value: 'sent', label: 'Ждёт приёмки', count: count('sent'), countTone: count('sent') > 0 ? 'warn' : undefined },
              { value: 'accepted', label: 'Принято', count: count('accepted') },
              { value: 'rejected', label: 'Отклонено', count: count('rejected') },
            ]} />
            <SearchField className="mkl-search" value={query} onChange={(value) => { setQuery(value); setPage(1) }} label="Поиск накладных" placeholder={`${column}, файл или номер накладной`} />
          </div>
          <div className="dir-table-wrap">
            <table className={`sheet dir-table tall mkl-table mkl-bills${shown.some((bill) => bill.status === 'sent') ? ' mkl-bills-pin' : ''}`} aria-label="Накладные">
              <thead><tr>
                <th className="mkl-num-col">№</th>
                <th className="mkl-client-col">{column}</th>
                <th className="mkl-file-col">Файл</th>
                <th className="mkl-codes-col">Кодов</th>
                <th className="mkl-stage-col">Принято</th>
                <th className="mkl-state-col">Статус</th>
                <th className="mkl-accept-col" aria-label="Приёмка" />
              </tr></thead>
              <tbody>
                {shown.length === 0 ? <EmptyRow colSpan={7}>{bills.length === 0 ? `Передач от ${sender} пока нет` : undefined}</EmptyRow>
                  : shown.map((bill) => {
                    const href = address({ id: bill.id, status })
                    const files = [...new Map(bill.items.map((item) => [item.fileId, item.fileName])).values()]
                    const accepted = acceptedCodes(bill)
                    const acceptedText = `Принято: ${formatRuNumber(accepted)} из ${formatRuNumber(bill.codeCount)} ${plural(bill.codeCount, 'кода', 'кодов', 'кодов')}`
                    const reason = bill.status === 'rejected' ? reasonText(bill) : ''
                    return <tr key={bill.id} onClick={() => navigate(href, { search: true })}>
                      <td className="mkl-num-col">{bill.id}</td>
                      <td className="mkl-client-col">{bill.who ? <span className="mkl-client">{bill.who}</span> : <span className="dir-none">—</span>}</td>
                      <td className="mkl-file-col">
                        <Link className="mkl-name" href={href} search data-tip={files.length > 1 ? files.join('; ') : undefined} onClick={(event) => event.stopPropagation()}>{files.length === 1 ? files[0] : filesText(files.length)}</Link>
                        <span className="mkl-sub">{[rowsText(bill.items.length), createdText(bill.createdAt, now), bill.changedAt && `изменена ${createdText(bill.changedAt, now)}`].filter(Boolean).join(' · ')}</span>
                      </td>
                      <td className="mkl-codes-col">{formatRuNumber(bill.codeCount)}</td>
                      <td className="mkl-stage-col">
                        <b className="mkl-stage-done">{formatRuNumber(accepted)}</b>
                        <ProgressBar value={accepted} max={bill.codeCount} label={acceptedText} tip={acceptedText} tone="ok" />
                        <span className="mkl-stage-pct">{percent(accepted, bill.codeCount)}%</span>
                      </td>
                      {/* Причина отказа — подсказкой, диктору — текстом. */}
                      <td className="mkl-state-col"><span data-tip={reason || undefined}>
                        <ShipmentBadge status={bill.status} items={bill.items} />
                        {reason && <span className="sr-only">Причина: {reason}</span>}
                      </span></td>
                      {/* Щелчок по кнопке и рядом с ней не открывает накладную. */}
                      <td className="mkl-accept-col" onClick={(event) => event.stopPropagation()}>
                        {bill.status === 'sent' && <Button size="sm" aria-label={`Принять накладную № ${bill.id}`} loading={accepting === bill.id} disabled={accepting !== 0} onClick={() => void accept(bill)}>Принять</Button>}
                      </td>
                    </tr>
                  })}
              </tbody>
            </table>
          </div>
          <div className="mkl-foot">
            <span className="mkl-shown">Показано <b>{shown.length}</b> из {visible.length}</span>
            <Pager page={current} pages={pages} onPage={setPage} />
          </div>
        </section>}
    </section>
    {toast}
  </main>
}
