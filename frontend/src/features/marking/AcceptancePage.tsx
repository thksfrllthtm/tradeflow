import { useEffect, useMemo, useRef, useState } from 'react'
import { employeesApi } from '@/features/employees/employeesApi'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { Button } from '@/shared/components/Button/Button'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { ChevronRightIcon, RestoreIcon } from '@/shared/components/icons'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Toast } from '@/shared/components/Toast/Toast'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { Link } from '@/shared/router/Link'
import { idOf, navigate, pageOf, pageParam, parseRoute, paths, useQueryParams, useRefresh } from '@/shared/router/router'
import { Role, User, isAdmin } from '@/shared/types/user'
import { Act, Acting, Action, BillPage, DONE, DecisionBill, DecisionSide } from './BillPage'
import { ClientShipment, clientShipmentsApi } from './clientShipmentsApi'
import { STAGES, TURNS, billMatches, billStages, stageDetails } from './importerBill'
import { BILLS_VIEW, ImporterBills } from './ImporterBills'
import { importerShipmentsApi } from './importerShipmentsApi'
import { PAGE_SIZE, Pager, Stages, createdText } from './MarkingListPage'
import { listPath } from './markingList'
import { ShipmentStatus, shipmentsApi } from './shipmentsApi'
import { ShipmentBadge } from './stock/ShipmentBadge'
import { cargoLabel, importerLabel, reasonText, rowsText } from './stock/stockModel'
import '@/shared/styles/list-page.css'
import './MarkingListPage.css'

// who — отправитель накладной: столбец, поиск и подробности.
type SideBill = DecisionBill & { who: string }
// Плашки-фильтры клиента: накладная ждёт его приёмки («Ваш ход») или чем кончилась.
const STATUSES: ShipmentStatus[] = ['sent', 'accepted', 'rejected']

// К чему приходит накладная после действия — итог диктору (DONE).
const AFTER: Record<Action, keyof typeof DONE> = { sent: 'accepted', missing: 'accepted', reject: 'rejected', undo: 'sent', circulate: 'handover', handover: 'done', recall: 'recalled' }

// Чья «Приёмка»: пункт шапки, адрес, отправитель (столбец), загрузка.
// decision — решение по накладной; нет (логист) — решают в «Маркировках» (CargoOrders), здесь только подробности для просмотра.
type Side = {
  section: 'marking' | 'acceptance' | 'importerShipments'
  address: typeof paths.acceptance
  column: string
  load: () => Promise<SideBill[]>
  decision?: DecisionSide
}
// importerId — администратор действует за этого отключённого импортёра: запросы — с его id, решения по накладной
// (принять, отклонить, отменить приёмку) администратору закрыты.
const importerSide = (importerId?: number): Side => ({
  section: importerId ? 'marking' : 'importerShipments', address: paths.importerShipments, column: 'Логистика',
  load: () => importerShipmentsApi.shipments(importerId).then((bills) => bills.map((bill) => ({ ...bill, who: cargoLabel(bill) }))),
  decision: {
    api: importerId ? {
      ...importerShipmentsApi, undo: undefined,
      rows: (id) => importerShipmentsApi.rows(id, importerId),
      photoUrl: (id, fileId, sourceRow) => importerShipmentsApi.photoUrl(id, fileId, sourceRow, importerId),
    } : importerShipmentsApi,
    back: 'логистике', importer: true, importerId,
  },
})
const SIDES: Partial<Record<Role, Side>> = {
  cargo: {
    section: 'marking', address: paths.acceptance, column: 'Клиент',
    load: () => shipmentsApi.shipments().then((bills) => bills.map((bill) => ({ ...bill, who: bill.clientName }))),
  },
  importer: importerSide(),
  client: {
    section: 'acceptance', address: paths.acceptance, column: 'Импортёр',
    load: () => clientShipmentsApi.shipments().then((bills) => bills.map((bill) => ({ ...bill, who: importerLabel(bill) }))),
    decision: { api: clientShipmentsApi, back: 'импортёру' },
  },
}

// «Приёмка»: накладные импортёру от логистики — список «Где товар» (ImporterBills), клиенту от импортёра — таблица того же вида,
// что «Маркировки» (MarkingListPage): этап накладной ячейкой «число, полоска, процент», с шагом получателя — жёлтый. Кнопок в
// строках нет: шаг делают в накладной — строка открывает её подробности (?id=) на этой же странице; там же решают по частям, а
// импортёр вводит коды в оборот и передаёт клиенту.
// Логисту — только подробности накладной, без ?id= — его «Маркировки». Администратору — «Приёмка»
// отключённого импортёра (?importer=). Другим ролям страница не открывается (App).
export function AcceptancePage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [params] = useQueryParams()
  const id = idOf(params, 'id')
  const importerId = isAdmin(user) ? idOf(params, 'importer') : null
  const side = useMemo(() => importerId ? importerSide(importerId) : SIDES[user.role], [importerId, user.role])
  const toOrders = user.role === 'cargo' && id === null
  useEffect(() => {
    // Адрес уже другой — страницу закрывают, переходить незачем.
    if (toOrders && parseRoute(window.location.pathname)?.page === 'acceptance') navigate(paths.marking(), { replace: true })
  }, [toOrders])
  return side && !toOrders ? <SidePage key={importerId} side={side} user={user} onLogout={onLogout} /> : null
}

function SidePage({ side, user, onLogout }: { side: Side; user: User; onLogout: () => void }) {
  const { address, decision, column } = side
  const importer = Boolean(decision?.importer)
  const importerId = decision?.importerId
  // null — ещё не пришли.
  const [items, setItems] = useState<SideBill[] | null>(null)
  // Накладные импортёра клиенту: их номера — у переданных строк на странице накладной (BillPage); за отключённого импортёра
  // администратор там же отзывает ждущие.
  const [clientBills, setClientBills] = useState<ClientShipment[]>([])
  const [loadError, setLoadError] = useState('')
  // Ошибка действия, начатого в накладной: ушли в список раньше ответа — тостом здесь (на странице накладной её показывает BillPage).
  const [error, setError] = useState('')
  // Что и с какой накладной сейчас идёт: действие начинают на странице накладной, на это время недоступны все её кнопки.
  const [acting, setActing] = useState<Acting>(null)
  // Итог действия диктору в списке — когда ответ пришёл уже после ухода из накладной (на её странице — свой, BillPage).
  const [done, setDone] = useState('')
  // Свёрнутые группы и раскрытые накладные списка импортёра: переживают уход в накладную и возврат.
  const [view, setView] = useState(BILLS_VIEW)
  // Плашка клиента (?status=) или место импортёра (?place=), поиск (?q=) и страница (?page=) — в адресе: переживают обновление
  // страницы и возврат из накладной (here).
  const [params, setParams] = useQueryParams()
  const id = idOf(params, 'id')
  const status = importer ? undefined : STATUSES.find((value) => value === params.get('status'))
  const query = params.get('q') ?? ''
  const page = pageOf(params)
  const here = { importer: importerId, status, place: importer ? params.get('place') ?? '' : '', q: query, page }

  // Показывается ответ только последнего запроса; прежний список, пока идёт новый, остаётся.
  const request = useRef(0)
  const alive = useRef(true)
  async function load() {
    // Страницы уже нет — перечитывать незачем (ответ на решение мог прийти после ухода).
    if (!alive.current) return
    const current = ++request.current
    setLoadError('')
    const failed = (reason: unknown) => { if (current === request.current) setLoadError(errorMessage(reason)) }
    await Promise.all([
      side.load().then((next) => { if (current === request.current) setItems(next) }, failed),
      // Не пришли — страница работает без номеров и кнопок отзыва; об ошибке — только администратору: без кнопок ему не отозвать.
      importer && clientShipmentsApi.shipments(importerId).then((next) => { if (current === request.current) setClientBills(next) },
        (reason) => { if (current === request.current) setClientBills([]); if (importerId) failed(reason) }),
    ])
  }
  useEffect(() => {
    alive.current = true
    void load()
    return () => { alive.current = false; request.current++ }
  }, [])
  // За кого действует администратор: компания или имя; не нашлось — номер. Пусто — ещё не известно.
  const [actingFor, setActingFor] = useState('')
  useEffect(() => {
    if (!importerId) return
    employeesApi.list().catch(() => []).then((employees) => {
      const found = employees.find((one) => one.id === importerId), name = found?.company || found?.name
      if (alive.current) setActingFor(name ? `«${name}»` : `№ ${importerId}`)
    })
  }, [importerId])
  // Уведомление ведёт на уже открытую «Приёмку» (navigate с refresh): накладные перечитываются, как при открытии, — новой
  // накладной в прежнем списке нет («Накладная не найдена»). Идущее действие и его ошибка остаются.
  useRefresh(() => { setItems(null); void load() })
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
  const count = (value: ShipmentStatus) => bills.filter((bill) => bill.status === value).length
  // Принята последняя ждущая накладная — фильтр «Примите коды» снимается сам (как плашка «Ваш ход» в «Маркировках») и сам не
  // возвращается: выбор забывается и в адресе. На странице накладной адрес не трогаем — «Приёмка» вернёт в список.
  const stale = items !== null && id === null && status === 'sent' && count('sent') === 0
  useEffect(() => { if (stale) setParams({ status: '' }) }, [stale])
  const tab = status && !stale ? status : 'all'
  // Нажатая плашка оставляет накладные с этим статусом, повторное нажатие — снова все.
  const chip = (value: ShipmentStatus | 'all', label: string, total: number, warn = false) => <button key={value} type="button"
    className={`chip-button${warn ? ' warn' : ''}${tab === value ? ' active' : ''}`} aria-pressed={tab === value}
    onClick={() => setParams({ status: value === 'all' || value === tab ? '' : value, page: '' })}>
    {label}{total > 0 && `: ${formatRuNumber(total)}`}</button>
  // Сервер отдаёт новые сверху; ждущие приёмки — первыми.
  const visible = [...bills.filter((bill) => bill.status === 'sent'), ...bills.filter((bill) => bill.status !== 'sent')]
    .filter((bill) => (tab === 'all' || bill.status === tab) && billMatches(bill, query))
  const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  // Список стал короче — номер страницы мог выйти за край: показываем последнюю.
  const current = Math.min(page, pages)
  const offset = (current - 1) * PAGE_SIZE
  const shown = visible.slice(offset, offset + PAGE_SIZE)
  const now = new Date()

  const header = <AppHeader user={user} section={side.section} onLogout={onLogout} />
  // Что импортёр отключён, известно, когда сервер отдал его накладные: действующего он администратору не открывает.
  const messages = <>
    {actingFor && items && <Alert tone="info">Приёмка импортёра {actingFor}: он отключён, вы действуете за него</Alert>}
    {loadError && <Alert action={<Button variant="secondary" size="sm" icon={<RestoreIcon size={14} />} onClick={() => void load()}>Повторить</Button>}>{loadError}</Alert>}
  </>
  const toast = error && <Toast onClose={() => setError('')}>{error}</Toast>
  const search = (className: string) => <SearchField className={className} value={query} onChange={(value) => setParams({ q: value, page: '' })} label="Поиск накладных" placeholder={`${column}${importer ? ', клиент' : ''} или номер накладной`} />

  if (id !== null && items) {
    const bill = items.find((one) => one.id === id)
    const back = decision ? address(here) : listPath()
    return <main className="app-shell directory-shell">
      {header}
      {bill ? <BillPage key={id} bill={bill} kind={bill.direct ? bill.who : [column, bill.who].filter(Boolean).join(' · ')} back={back} decision={decision} clientBills={clientBills}
        acting={acting} act={act} error={error} setError={setError}>{messages}</BillPage>
        : <section className="directory-page">
          <PageHead title="Накладная не найдена" subtitle={actingFor ? 'Её нет среди накладных этого импортёра' : 'Её нет среди ваших накладных'} back={<BackLink href={back} search>{decision ? 'Приёмка' : 'Все заказы'}</BackLink>} />
          {messages}
        </section>}
      {!bill && toast}
    </main>
  }

  return <main className="app-shell directory-shell">
    {header}
    <section className="directory-page mkl-page">
      <PageHead title={decision ? 'Приёмка' : 'Маркировки'} actions={importer && items && search('mkl-head-search')} />
      {messages}
      <p className="sr-only" role="status">{done}</p>
      {!items ? !loadError && <p className="loading-text">Загружаем…</p>
        : importer ? <ImporterBills bills={items} view={view} onView={setView} importerId={importerId} /> : <section className="card mkl-card" aria-label="Накладные">
          <div className="mkl-card-head">
            {/* Какие накладные в таблице: все, ждущие приёмки («Ваш ход» — слова и цвет те же, что у плашек строк и жёлтых ячеек
                этапа) или уже решённые. */}
            <div className="mkl-turn" role="group" aria-label="Накладные">
              {chip('all', 'Все', bills.length)}
              <span className="mkl-turn-rule" aria-hidden="true" />
              {count('sent') === 0 ? <span className="mkl-turn-none">Здесь от вас ничего не нужно</span>
                : <><b>Ваш ход</b>{chip('sent', TURNS.sent, count('sent'), true)}</>}
              <span className="mkl-turn-rule" aria-hidden="true" />
              {chip('accepted', 'Принято', count('accepted'))}
              {chip('rejected', 'Отклонено', count('rejected'))}
            </div>
            {search('mkl-search')}
          </div>
          <div className="dir-table-wrap">
            <table className="sheet dir-table tall mkl-table mkl-bills mkl-inbox" aria-label="Накладные">
              <thead><tr>
                <th className="mkl-num-col">№</th>
                <th className="mkl-client-col">{column}</th>
                <th className="mkl-file-col">Накладная</th>
                <th className="mkl-codes-col">Кодов</th>
                <th className="mkl-stage-col">{STAGES[0]}</th>
                <th className="mkl-state-col">Статус</th>
                <th className="mkl-go-col" />
              </tr></thead>
              <tbody>
                {shown.length === 0 ? <EmptyRow colSpan={7}>{bills.length === 0 ? 'Передач от импортёра пока нет' : undefined}</EmptyRow>
                  : shown.map((bill, index) => {
                    const href = address({ ...here, id: bill.id })
                    const stages = billStages(bill, false)
                    const waiting = bill.status === 'sent'
                    const reason = bill.status === 'rejected' && reasonText(bill)
                    const note = reason && `Причина: ${reason}`
                    return <tr key={bill.id} onClick={() => navigate(href, { search: true })}>
                      <td className="mkl-num-col">{offset + index + 1}</td>
                      <td className="mkl-client-col">{bill.who ? <span className="mkl-client">{bill.who}</span> : <span className="dir-none">—</span>}</td>
                      <td className="mkl-file-col">
                        <Link className="mkl-name" href={href} search onClick={(event) => event.stopPropagation()}>№ {bill.id}</Link>
                        <span className="mkl-sub">{[rowsText(bill.items.length), createdText(bill.createdAt, now), bill.changedAt && `изменена ${createdText(bill.changedAt, now)}`].filter(Boolean).join(' · ')}</span>
                      </td>
                      <td className="mkl-codes-col">{formatRuNumber(bill.codeCount)}</td>
                      <Stages stages={stages} details={stageDetails(stages)} mine={waiting ? [0] : undefined} />
                      {/* Ход получателя — жёлтая плашка с шагом; иначе — статус. Под ней — причина отказа: длинная обрезана до двух
                          строк, целиком — в подсказке. */}
                      <td className="mkl-state-col">
                        {waiting ? <span className="badge warn" data-tip="Откройте накладную — шаг делается в ней">{TURNS.sent}</span>
                          : <ShipmentBadge status={bill.status} items={bill.items} />}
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
            <Pager page={current} pages={pages} onPage={(next) => setParams({ page: pageParam(next) })} />
          </div>
        </section>}
    </section>
    {toast}
  </main>
}
