import { Fragment, useEffect, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { Button } from '@/shared/components/Button/Button'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { ChevronRightIcon } from '@/shared/components/icons'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Toast } from '@/shared/components/Toast/Toast'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { Link } from '@/shared/router/Link'
import { navigate, parseRoute, paths, useSearch } from '@/shared/router/router'
import { Role, User } from '@/shared/types/user'
import { Act, Acting, Action, BillPage, DONE, DecisionBill, DecisionSide } from './BillPage'
import { clientShipmentsApi } from './clientShipmentsApi'
import { ImporterStep, NextStep, importerStep, nextStep, progressState } from './importerBill'
import { importerShipmentsApi } from './importerShipmentsApi'
import { PAGE_SIZE, Pager, Stages, createdText } from './MarkingListPage'
import { OrderStage, orderMatches } from './markingList'
import { Bill, ShipmentStatus, itemState, shipmentsApi } from './shipmentsApi'
import { ShipmentBadge } from './stock/ShipmentBadge'
import { cargoLabel, importerLabel, reasonText, rowsText } from './stock/stockModel'
import '@/shared/styles/list-page.css'
import './MarkingListPage.css'

// who — отправитель накладной: столбец, поиск и подробности.
type SideBill = DecisionBill & { who: string }
// Плашка-фильтр: у клиента — статус накладной, у импортёра — его шаг с ней (importerStep).
type Status = ShipmentStatus | ImporterStep
// Шаг получателя — теми же словами, что плашки «Ваш ход» и «Внимание» в «Маркировках»: и в плашке-фильтре, и в строке.
const TURNS: Record<NextStep, string> = { sent: 'Примите коды', circulate: 'Введите в оборот', handover: 'Передайте клиенту' }
// Этапы накладной — как последние этапы заказа в «Маркировках» (у клиента — только первый); TURN_STAGE — этап, где шаг получателя.
const STAGES = ['Принято', 'Введено в оборот', 'У клиента']
const TURN_STAGE: Record<NextStep, number> = { sent: 0, circulate: 1, handover: 2 }

// К чему приходит накладная после действия — итог диктору (DONE).
const AFTER: Record<Action, ShipmentStatus | ImporterStep> = { sent: 'accepted', missing: 'accepted', reject: 'rejected', undo: 'sent', circulate: 'handover', handover: 'done' }

// Адрес: ?status=<плашка из statuses>, ?id=<накладная> — её подробности; неверное значение — как без него.
function readAddress(search: string, statuses: Status[] = []) {
  const query = new URLSearchParams(search)
  const id = /^\d+$/.test(query.get('id') ?? '') ? Number(query.get('id')) : null
  return { id, status: statuses.find((value) => value === query.get('status')) }
}

// Принято кодов: по принятым строкам, без недостачи.
const acceptedCodes = (bill: Bill) => bill.items.reduce((sum, item) => itemState(item, bill).status === 'accepted' ? sum + item.count - (item.missing ?? 0) : sum, 0)

// Этапы накладной в кодах: принято получателем; у импортёра ещё — введено в оборот (вместе с уже переданным клиенту) и принято
// клиентом (по progress). Всего — кодов в накладной: неприехавшие коды до 100% не дают ни на одном этапе.
function billStages(bill: SideBill, importer: boolean): OrderStage[] {
  const rows = bill.progress ?? []
  const done = importer
    ? [acceptedCodes(bill), rows.reduce((sum, row) => sum + row.circulated + row.clientWaiting + row.handed, 0), rows.reduce((sum, row) => sum + row.handed, 0)]
    : [acceptedCodes(bill)]
  return done.map((count) => ({ done: Math.max(0, Math.min(count, bill.codeCount)), total: bill.codeCount }))
}

// Под статусом — то, без чего его не понять: причина отказа, что и почему вернул клиент (tip), а когда коды пора передать клиенту
// или они уже у него — чей это клиент.
function stateNote(bill: SideBill, step: Status | null, tip = '') {
  if (bill.status === 'rejected') {
    const reason = reasonText(bill)
    return reason && `Причина: ${reason}`
  }
  if (tip || (step !== 'handover' && step !== 'done')) return tip
  return [...new Set((bill.progress ?? []).flatMap((row) => row.clientName ? [row.clientName] : []))].join(', ')
}

// Чья «Приёмка»: пункт шапки, адрес, отправитель (столбец и «Передач от … пока нет»), загрузка.
// decision — решение по накладной; нет (логист) — решают в «Маркировках» (CargoOrders), здесь только подробности для просмотра.
// steps — шаги получателя по порядку (плашки «Ваш ход»), rest — чем накладная кончилась (остальные плашки); у логиста списка нет.
type Side = {
  section: 'marking' | 'acceptance' | 'importerShipments'
  address: typeof paths.acceptance
  sender: [column: string, genitive: string]
  load: () => Promise<SideBill[]>
  decision?: DecisionSide
  steps: NextStep[]
  rest: [Status, string][]
}
const SIDES: Partial<Record<Role, Side>> = {
  cargo: {
    section: 'marking', address: paths.acceptance, sender: ['Клиент', 'клиентов'],
    load: () => shipmentsApi.shipments().then((bills) => bills.map((bill) => ({ ...bill, who: bill.clientName }))),
    steps: [], rest: [],
  },
  importer: {
    section: 'importerShipments', address: paths.importerShipments, sender: ['Логистика', 'логистики'],
    load: () => importerShipmentsApi.shipments().then((bills) => bills.map((bill) => ({ ...bill, who: cargoLabel(bill) }))),
    decision: { api: importerShipmentsApi, back: 'логистике', importer: true },
    steps: ['sent', 'circulate', 'handover'], rest: [['done', 'Передано'], ['rejected', 'Отклонено']],
  },
  client: {
    section: 'acceptance', address: paths.acceptance, sender: ['Импортёр', 'импортёра'],
    load: () => clientShipmentsApi.shipments().then((bills) => bills.map((bill) => ({ ...bill, who: importerLabel(bill) }))),
    decision: { api: clientShipmentsApi, back: 'импортёру' },
    steps: ['sent'], rest: [['accepted', 'Принято'], ['rejected', 'Отклонено']],
  },
}

// «Приёмка»: накладные импортёру от логистики и клиенту от импортёра — таблица того же вида, что «Маркировки»
// (MarkingListPage): этапы накладной ячейками «число, полоска, процент», этап с шагом получателя — жёлтый. Кнопок в строках нет:
// «Статус» называет шаг («Примите коды», «Введите в оборот», «Передайте клиенту»), а делают его в накладной — строка открывает
// её подробности (?id=) на этой же странице; там же решают по частям, а импортёр вводит коды в оборот и передаёт клиенту.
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
  const { address, decision, sender: [column, sender], steps, rest } = side
  const importer = Boolean(decision?.importer)
  // null — ещё не пришли.
  const [items, setItems] = useState<SideBill[] | null>(null)
  const [loadError, setLoadError] = useState('')
  // Ошибка действия, начатого в накладной: ушли в список раньше ответа — тостом здесь (на странице накладной её показывает BillPage).
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  // Что и с какой накладной сейчас идёт: действие начинают на странице накладной, на это время недоступны все её кнопки.
  const [acting, setActing] = useState<Acting>(null)
  // Итог действия диктору в списке — когда ответ пришёл уже после ухода из накладной (на её странице — свой, BillPage).
  const [done, setDone] = useState('')
  const { id, status } = readAddress(useSearch(), [...steps, ...rest.map(([value]) => value)])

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

  // После запроса — и при ошибке: накладную могли уже решить (409) — накладные перечитываются.
  const act: Act = async (id, kind, run) => {
    setActing({ id, kind }); setError(''); setDone('')
    let result = ''
    try {
      await run()
      result = kind === 'undo' && items?.find((bill) => bill.id === id)?.direct ? 'Коды вернулись в заказ' : DONE[AFTER[kind]]
    } catch (reason) {
      setError(errorMessage(reason))
    }
    await load()
    setDone(result); setActing(null)
  }

  const bills = items ?? []
  const statusOf = (bill: SideBill): Status | null => importer ? importerStep(bill) : bill.status
  // Шаг получателя с накладной: у клиента — только принять; ход не его — null.
  const turnOf = (bill: SideBill): NextStep | null => importer ? nextStep(importerStep(bill)) : bill.status === 'sent' ? 'sent' : null
  const count = (value: Status) => bills.filter((bill) => statusOf(bill) === value).length
  // «Ваш ход» — шаги, с которыми есть накладные, по порядку работы.
  const turn = steps.filter((step) => count(step) > 0)
  // Сделана последняя накладная выбранного шага — фильтр снимается сам (как плашка «Ваш ход» в «Маркировках») и сам не
  // возвращается: выбор забывается и в адресе. На странице накладной адрес не трогаем — «Приёмка» вернёт в список.
  const stale = items !== null && id === null && steps.some((step) => step === status) && !turn.some((step) => step === status)
  useEffect(() => { if (stale) navigate(address(), { replace: true, search: true }) }, [stale])
  const tab = status && !stale ? status : 'all'
  // Нажатая плашка оставляет накладные с этим шагом или итогом, повторное нажатие — снова все.
  const chip = (value: Status | 'all', label: string, total: number, warn = false) => <button key={value} type="button"
    className={`chip-button${warn ? ' warn' : ''}${tab === value ? ' active' : ''}`} aria-pressed={tab === value}
    onClick={() => { navigate(address({ status: value === 'all' || value === tab ? undefined : value }), { replace: true, search: true }); setPage(1) }}>
    {label}{total > 0 && `: ${formatRuNumber(total)}`}</button>
  // Сервер отдаёт новые сверху; те, где ход за получателем, — первыми.
  const visible = [...bills.filter((bill) => turnOf(bill)), ...bills.filter((bill) => !turnOf(bill))]
    .filter((bill) => (tab === 'all' || statusOf(bill) === tab)
      && orderMatches({ clientName: bill.who, name: [`№ ${bill.id}`, ...bill.items.flatMap((item) => [item.fileName, item.article])].join('\n') }, query))
  const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  // Список стал короче — номер страницы мог выйти за край: показываем последнюю.
  const current = Math.min(page, pages)
  const offset = (current - 1) * PAGE_SIZE
  const shown = visible.slice(offset, offset + PAGE_SIZE)
  const now = new Date()
  const titles = importer ? STAGES : STAGES.slice(0, 1)

  const header = <AppHeader user={user} section={side.section} onLogout={onLogout} />
  const failed = loadError && <Alert action={<Button variant="secondary" size="sm" onClick={() => void load()}>Повторить</Button>}>{loadError}</Alert>
  const toast = error && <Toast onClose={() => setError('')}>{error}</Toast>

  if (id !== null && items) {
    const bill = items.find((one) => one.id === id)
    const back = decision ? address({ status }) : paths.marking()
    return <main className="app-shell directory-shell">
      {header}
      {bill ? <BillPage key={id} bill={bill} kind={bill.direct ? bill.who : [column, bill.who].filter(Boolean).join(' · ')} back={back} decision={decision}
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
        : <section className="card mkl-card" aria-label="Накладные">
          <div className="mkl-card-head">
            {/* Какие накладные в таблице: все, с шагом получателя («Ваш ход» — слова и цвет те же, что у плашек строк и жёлтых
                ячеек этапов) или уже законченные. */}
            <div className="mkl-turn" role="group" aria-label="Накладные">
              {chip('all', 'Все', bills.length)}
              <span className="mkl-turn-rule" aria-hidden="true" />
              {turn.length === 0 ? <span className="mkl-turn-none">Здесь от вас ничего не нужно</span> : <>
                <b>Ваш ход</b>
                {turn.map((step, index) => <Fragment key={step}>
                  {index > 0 && <ChevronRightIcon size={12} className="mkl-turn-next" />}
                  {chip(step, TURNS[step], count(step), true)}
                </Fragment>)}
              </>}
              <span className="mkl-turn-rule" aria-hidden="true" />
              {rest.map(([value, label]) => chip(value, label, count(value)))}
            </div>
            <SearchField className="mkl-search" value={query} onChange={(value) => { setQuery(value); setPage(1) }} label="Поиск накладных" placeholder={`${column} или номер накладной`} />
          </div>
          <div className="dir-table-wrap">
            <table className={`sheet dir-table tall mkl-table mkl-bills mkl-inbox${importer ? ' mkl-bills-steps' : ''}`} aria-label="Накладные">
              <thead><tr>
                <th className="mkl-num-col">№</th>
                <th className="mkl-client-col">{column}</th>
                <th className="mkl-file-col">Накладная</th>
                <th className="mkl-codes-col">Кодов</th>
                {titles.map((title) => <th key={title} className="mkl-stage-col">{title}</th>)}
                <th className="mkl-state-col">Статус</th>
                <th className="mkl-go-col" />
              </tr></thead>
              <tbody>
                {shown.length === 0 ? <EmptyRow colSpan={titles.length + 6}>{bills.length === 0 ? `Передач от ${sender} пока нет` : undefined}</EmptyRow>
                  : shown.map((bill, index) => {
                    const href = address({ id: bill.id, status })
                    const stages = billStages(bill, importer)
                    const details = stages.map((stage, at) => `${STAGES[at]}: ${formatRuNumber(stage.done)} из ${formatRuNumber(stage.total)} ${plural(stage.total, 'кода', 'кодов', 'кодов')}`)
                    const state = progressState(bill.progress ?? [])
                    const step = turnOf(bill)
                    const note = stateNote(bill, statusOf(bill), state?.tip)
                    return <tr key={bill.id} onClick={() => navigate(href, { search: true })}>
                      <td className="mkl-num-col">{offset + index + 1}</td>
                      <td className="mkl-client-col">{bill.who ? <span className="mkl-client">{bill.who}</span> : <span className="dir-none">—</span>}</td>
                      <td className="mkl-file-col">
                        <Link className="mkl-name" href={href} search onClick={(event) => event.stopPropagation()}>№ {bill.id}</Link>
                        <span className="mkl-sub">{[rowsText(bill.items.length), createdText(bill.createdAt, now), bill.changedAt && `изменена ${createdText(bill.changedAt, now)}`].filter(Boolean).join(' · ')}</span>
                      </td>
                      <td className="mkl-codes-col">{formatRuNumber(bill.codeCount)}</td>
                      <Stages stages={stages} details={details} mine={step ? [TURN_STAGE[step]] : undefined} />
                      {/* Ход получателя — жёлтая плашка с шагом; иначе — где накладная. Под ней — пояснение (stateNote): длинное
                          обрезано до двух строк, целиком — в подсказке. */}
                      <td className="mkl-state-col">
                        {step ? <span className="badge warn" data-tip="Откройте накладную — шаг делается в ней">{TURNS[step]}</span>
                          : <ShipmentBadge status={state?.status ?? bill.status} items={bill.items} label={state?.label} tone={state?.tone} />}
                        {note && <span className="mkl-sub mkl-state-note" data-tip={note}>{note}</span>}
                      </td>
                      <td className="mkl-go-col"><ChevronRightIcon /></td>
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
