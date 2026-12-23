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
import { Act, Acting, Action, BillPage, DONE, DecisionBill, DecisionSide, acceptQuestion, focusLost } from './BillPage'
import { clientShipmentsApi } from './clientShipmentsApi'
import { ImporterStep, NEXT_LABELS, NextStep, importerStep, nextStep, progressState, stepAction } from './importerBill'
import { importerShipmentsApi } from './importerShipmentsApi'
import { PAGE_SIZE, Pager, createdText, percent } from './MarkingListPage'
import { orderMatches } from './markingList'
import { Bill, ShipmentStatus, itemState, shipmentsApi } from './shipmentsApi'
import { ShipmentBadge } from './stock/ShipmentBadge'
import { cargoLabel, filesText, importerLabel, reasonText, rowsText } from './stock/stockModel'
import '@/shared/styles/list-page.css'
import './MarkingListPage.css'

// who — отправитель накладной: столбец, поиск и подробности.
type SideBill = DecisionBill & { who: string }
// Вкладка: у клиента — статус накладной, у импортёра — его шаг с ней (importerStep).
type Status = ShipmentStatus | ImporterStep
const TABS: [Status, string][] = [['sent', 'Ждёт приёмки'], ['accepted', 'Принято'], ['rejected', 'Отклонено']]
const IMPORTER_TABS: [Status, string][] = [['sent', 'Принять'], ['circulate', 'Ввести в оборот'], ['handover', 'Передать клиенту'], ['done', 'Передано'], ['rejected', 'Отклонено']]

// К чему приходит накладная после действия — итог диктору (DONE).
const AFTER: Record<Action, ShipmentStatus | ImporterStep> = { sent: 'accepted', missing: 'accepted', reject: 'rejected', undo: 'sent', circulate: 'handover', handover: 'done' }

// Адрес: ?status=<вкладка из tabs>, ?id=<накладная> — её подробности; неверное значение — как без него.
function readAddress(search: string, tabs: [Status, string][]) {
  const query = new URLSearchParams(search)
  const id = /^\d+$/.test(query.get('id') ?? '') ? Number(query.get('id')) : null
  return { id, status: tabs.find(([value]) => value === query.get('status'))?.[0] }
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
    decision: { api: importerShipmentsApi, back: 'логистике', importer: true },
  },
  client: {
    section: 'acceptance', address: paths.acceptance, sender: ['Импортёр', 'импортёра'],
    load: () => clientShipmentsApi.shipments().then((bills) => bills.map((bill) => ({ ...bill, who: importerLabel(bill) }))),
    decision: { api: clientShipmentsApi, back: 'импортёру' },
  },
}

// «Приёмка»: накладные импортёру от логистики и клиенту от импортёра — таблица того же вида, что «Маркировки»
// (MarkingListPage). «Принять» принимает всю накладную; решать по частям — в её подробностях (?id=) на этой же странице.
// Импортёр здесь же вводит коды накладной в оборот и передаёт их клиенту: в строке одна кнопка — следующий шаг.
// Логисту — только подробности накладной, без ?id= — его «Маркировки». Другим ролям страница не открывается (App).
export function AcceptancePage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const side = SIDES[user.role]
  const { id } = readAddress(useSearch(), TABS)
  const toOrders = user.role === 'cargo' && id === null
  useEffect(() => {
    // Адрес уже другой — страницу закрывают, переходить незачем.
    if (toOrders && parseRoute(window.location.pathname)?.page === 'acceptance') navigate(paths.marking(), { replace: true })
  }, [toOrders])
  return side && !toOrders ? <SidePage side={side} user={user} onLogout={onLogout} /> : null
}

function SidePage({ side, user, onLogout }: { side: Side; user: User; onLogout: () => void }) {
  const { address, decision, sender: [column, sender] } = side
  const importer = Boolean(decision?.importer)
  const tabs = importer ? IMPORTER_TABS : TABS
  // null — ещё не пришли.
  const [items, setItems] = useState<SideBill[] | null>(null)
  const [loadError, setLoadError] = useState('')
  // Ошибка приёмки, отказа, ввода в оборот или передачи — тостом (на странице накладной её показывает BillPage).
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  // Что и с какой накладной сейчас идёт — из таблицы или со страницы накладной; на это время недоступны все кнопки.
  const [acting, setActing] = useState<Acting>(null)
  // Итог действия диктору в списке (на странице накладной — свой, BillPage).
  const [done, setDone] = useState('')
  const card = useRef<HTMLElement>(null)
  const ask = useConfirm()
  const { id, status } = readAddress(useSearch(), tabs)
  const tab = status ?? 'all'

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
  // Открыли другую накладную или вернулись в список — прежние ошибка и итог уже не к месту.
  useEffect(() => { setError(''); setDone('') }, [id])
  // Действие кончилось, нажатой кнопки в таблице больше нет — фокус на список.
  useEffect(() => {
    if (acting) return () => { if (focusLost()) card.current?.focus({ preventScroll: true }) }
  }, [acting])

  // После запроса — и при ошибке: накладную могли уже решить (409) — накладные перечитываются.
  const act: Act = async (id, kind, run) => {
    setActing({ id, kind }); setError(''); setDone('')
    let result = ''
    try {
      await run()
      result = DONE[AFTER[kind]]
    } catch (reason) {
      setError(errorMessage(reason))
    }
    await load()
    setDone(result); setActing(null)
  }

  async function next(bill: SideBill, step: NextStep) {
    if (!decision) return
    // Число кодов сервер сверяет со своим: накладную успели изменить или решить — 409.
    const { question, run } = step === 'sent' ? { question: acceptQuestion(bill), run: () => decision.api.accept(bill.id, bill.codeCount) } : stepAction(bill, step)
    if (await ask(question)) await act(bill.id, step, run)
  }

  const bills = items ?? []
  const statusOf = (bill: SideBill): Status | null => importer ? importerStep(bill) : bill.status
  // Кнопка в строке: у клиента — только «Принять».
  const nextOf = (bill: SideBill): NextStep | null => importer ? nextStep(importerStep(bill)) : bill.status === 'sent' ? 'sent' : null
  // Сервер отдаёт новые сверху; те, где ход за получателем, — первыми.
  const visible = [...bills.filter((bill) => nextOf(bill)), ...bills.filter((bill) => !nextOf(bill))]
    .filter((bill) => (tab === 'all' || statusOf(bill) === tab)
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
        acting={acting} act={act} error={error} setError={setError}>{failed}</BillPage>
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
      <p className="sr-only" role="status">{done}</p>
      {!items ? !loadError && <p className="loading-text">Загружаем…</p>
        : <section className="card mkl-card" aria-label="Накладные" ref={card} tabIndex={-1}>
          <div className="mkl-card-head">
            <Segmented role="radiogroup" label="Накладные" className="mkl-bill-tabs" value={tab} onChange={(value) => { navigate(address({ status: value === 'all' ? undefined : value }), { replace: true, search: true }); setPage(1) }} options={[
              { value: 'all', label: 'Все', count: bills.length },
              ...tabs.map(([value, label]) => {
                const own = bills.filter((bill) => statusOf(bill) === value)
                return { value, label, count: own.length, countTone: own.some(nextOf) ? 'warn' as const : undefined }
              }),
            ]} />
            <SearchField className="mkl-search" value={query} onChange={(value) => { setQuery(value); setPage(1) }} label="Поиск накладных" placeholder={`${column}, файл или номер накладной`} />
          </div>
          <div className="dir-table-wrap">
            <table className={`sheet dir-table tall mkl-table mkl-bills${shown.some(nextOf) ? ' mkl-bills-pin' : ''}${importer ? ' mkl-bills-steps' : ''}`} aria-label="Накладные">
              <thead><tr>
                <th className="mkl-num-col">№</th>
                <th className="mkl-client-col">{column}</th>
                <th className="mkl-file-col">Файл</th>
                <th className="mkl-codes-col">Кодов</th>
                <th className="mkl-stage-col">Принято</th>
                <th className="mkl-state-col">Статус</th>
                <th className="mkl-accept-col" aria-label={importer ? 'Действие' : 'Приёмка'} />
              </tr></thead>
              <tbody>
                {shown.length === 0 ? <EmptyRow colSpan={7}>{bills.length === 0 ? `Передач от ${sender} пока нет` : undefined}</EmptyRow>
                  : shown.map((bill) => {
                    const href = address({ id: bill.id, status })
                    const files = [...new Map(bill.items.map((item) => [item.fileId, item.fileName])).values()]
                    const accepted = acceptedCodes(bill)
                    const acceptedText = `Принято: ${formatRuNumber(accepted)} из ${formatRuNumber(bill.codeCount)} ${plural(bill.codeCount, 'кода', 'кодов', 'кодов')}`
                    const reason = bill.status === 'rejected' ? reasonText(bill) : ''
                    const state = progressState(bill.progress ?? [])
                    const tip = reason || state?.tip
                    const step = nextOf(bill)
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
                      {/* Причина отказа и что вернул клиент — подсказкой, диктору — текстом. */}
                      <td className="mkl-state-col"><span data-tip={tip || undefined}>
                        <ShipmentBadge status={state?.status ?? bill.status} items={bill.items} label={state?.label} />
                        {tip && <span className="sr-only">{reason ? `Причина: ${reason}` : tip}</span>}
                      </span></td>
                      {/* Щелчок по кнопке и рядом с ней не открывает накладную. */}
                      <td className="mkl-accept-col" onClick={(event) => event.stopPropagation()}>
                        {step && <Button size="sm" aria-label={`${NEXT_LABELS[step]} накладную № ${bill.id}`} loading={acting?.id === bill.id && acting.kind === step} disabled={acting !== null} onClick={() => void next(bill, step)}>{NEXT_LABELS[step]}</Button>}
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
